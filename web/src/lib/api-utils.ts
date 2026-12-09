import { NextRequest, NextResponse } from "next/server";
import { validateSession, SESSION_COOKIE_NAME } from "@/lib/auth";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";
import { applyStoryboardToDraft } from "@/lib/storyboards";
import crypto from "node:crypto";

/**
 * Resolve the public origin (scheme + host) for the incoming request,
 * honoring explicit app URL env vars and reverse-proxy forwarding headers.
 */
export function getPublicOrigin(req: NextRequest): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (configured) return configured;

  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedHost) {
    return `${forwardedProto || "https"}://${forwardedHost}`;
  }

  const host = req.headers.get("host")?.trim();
  if (host) {
    const isLocalHost = host.startsWith("localhost") || host.startsWith("127.0.0.1");
    const proto = forwardedProto || (isLocalHost ? "http" : "https");
    return `${proto}://${host}`;
  }

  return req.nextUrl.origin;
}

/**
 * Shared helper to authenticate a request and return session + requestId.
 * Returns a structured error response if authentication fails.
 */
export async function authenticateRequest(
  req: NextRequest
): Promise<
  | { ok: true; session: NonNullable<Awaited<ReturnType<typeof validateSession>>>; token: string; requestId: string }
  | { ok: false; response: NextResponse }
> {
  const requestId = "req_" + crypto.randomBytes(8).toString("hex");

  const tokenCookie = req.cookies.get(SESSION_COOKIE_NAME);
  const authHeader = req.headers.get("authorization");
  const token =
    tokenCookie?.value ||
    (authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : "");

  if (!token) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "No active session found. Please sign in.",
            requestId,
            retryable: false,
          },
        },
        { status: 401, headers: { "Cache-Control": "private, no-store" } }
      ),
    };
  }

  const session = await validateSession(token);
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: "SESSION_EXPIRED",
            message: "Session has expired or access was revoked. Please sign in again.",
            requestId,
            retryable: false,
          },
        },
        { status: 401, headers: { "Cache-Control": "private, no-store" } }
      ),
    };
  }

  return { ok: true, session, token, requestId };
}

/**
 * Build a domain-error JSON response from a thrown domain error object.
 */
export function domainErrorResponse(
  err: unknown,
  requestId: string
): NextResponse {
  const errorObj = err as {
    status?: number;
    code?: string;
    message?: string;
    details?: unknown;
    fieldErrors?: unknown;
  };
  const status = errorObj.status || 500;
  const code = errorObj.code || "INTERNAL_ERROR";
  const message = errorObj.message || "An unexpected error occurred.";

  const body: Record<string, unknown> = {
    error: {
      code,
      message,
      requestId,
      retryable: status >= 500,
    },
  };

  if (errorObj.details) {
    (body.error as Record<string, unknown>).details = errorObj.details;
  }
  if (errorObj.fieldErrors) {
    (body.error as Record<string, unknown>).fieldErrors = errorObj.fieldErrors;
  }

  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * Throw a standardized 422 VALIDATION_FAILED domain error if body contains keys outside `allowedFields`.
 */
export function assertAllowedFields(
  body: Record<string, unknown>,
  allowedFields: Set<string>
): void {
  for (const key of Object.keys(body)) {
    if (!allowedFields.has(key)) {
      throw {
        status: 422,
        code: "VALIDATION_FAILED",
        message: `Unknown field: ${key}`,
      };
    }
  }
}

/**
 * Attach the authenticated session cookie to a NextResponse.
 */
export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 7 * 24 * 60 * 60,
  });
}

/**
 * Execute a mutating route handler with Idempotency-Key replay and receipt persistence.
 */
export async function executeIdempotentMutation<T>(params: {
  req: NextRequest;
  ownerId: string;
  scope: string;
  requestId: string;
  body: unknown;
  status?: number;
  handler: () => Promise<{
    data: T;
    projectId?: string;
    resourceIds?: string[];
    status?: number;
  }>;
}): Promise<NextResponse> {
  const { req, ownerId, scope, requestId, body } = params;
  const idempotencyKey = req.headers.get("idempotency-key");

  let requestHash: string | undefined;
  if (idempotencyKey) {
    const idempCheck = await checkIdempotency({
      ownerId,
      scope,
      idempotencyKey,
      requestBody: body,
    });
    if (idempCheck.replayed) {
      return NextResponse.json(idempCheck.body, {
        status: idempCheck.status,
        headers: {
          "Cache-Control": "private, no-store",
          "Idempotency-Replayed": "true",
        },
      });
    }
    requestHash = idempCheck.requestHash;
  }

  const outcome = await params.handler();
  const responseStatus = outcome.status ?? params.status ?? 200;
  const responsePayload = {
    data: outcome.data,
    meta: { requestId },
  };

  if (idempotencyKey && requestHash) {
    await saveCommandReceipt({
      ownerId,
      projectId: outcome.projectId,
      scope,
      idempotencyKey,
      requestHash,
      responseStatus,
      responseBody: responsePayload,
      resourceIds: outcome.resourceIds || [],
    });
  }

  return NextResponse.json(responsePayload, {
    status: responseStatus,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * Shared handler for S06 (apply) and S07 (restore) storyboard-to-draft mutations.
 */
export async function handleStoryboardDraftTransfer(
  req: NextRequest,
  projectId: string,
  action: "apply" | "restore"
): Promise<NextResponse> {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    assertAllowedFields(body, new Set(["expectedDraftRevision", "storyboardId", "expectedContentHash"]));

    if (body.expectedDraftRevision === undefined || body.expectedDraftRevision === null) {
      throw { status: 422, code: "VALIDATION_FAILED", message: "expectedDraftRevision is required." };
    }
    if (!body.storyboardId || typeof body.storyboardId !== "string") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "storyboardId is required." };
    }
    if (!body.expectedContentHash || typeof body.expectedContentHash !== "string") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "expectedContentHash is required." };
    }

    const storyboardId = body.storyboardId;
    const expectedContentHash = body.expectedContentHash;
    const expectedDraftRevision = body.expectedDraftRevision as number;

    return await executeIdempotentMutation({
      req,
      ownerId: session.user.id,
      scope: `POST /api/projects/${projectId}/draft/${action}`,
      requestId,
      body,
      handler: async () => {
        const draftView = await applyStoryboardToDraft({
          ownerId: session.user.id,
          projectId,
          expectedDraftRevision,
          storyboardId,
          expectedContentHash,
        });
        return {
          data: draftView,
          projectId,
          resourceIds: [storyboardId],
        };
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
