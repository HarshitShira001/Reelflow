import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { listProjects, createProject } from "@/lib/projects";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";

/**
 * P01 — GET /api/projects
 * List the authenticated user's projects with pagination and optional filter.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const url = new URL(req.url);
    const limitParam = url.searchParams.get("limit");
    const cursor = url.searchParams.get("cursor") || undefined;
    const filter = url.searchParams.get("filter") || "all";

    const limit = limitParam ? parseInt(limitParam, 10) : undefined;

    const result = await listProjects({
      ownerId: session.user.id,
      limit,
      cursor,
      filter,
    });

    return NextResponse.json(
      {
        data: result.data,
        page: result.page,
        meta: { requestId },
      },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

/**
 * P02 — POST /api/projects
 * Create a new project for the authenticated user.
 * Idempotency-Key header is expected but not enforced yet (command receipts are F07+).
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const body = await req.json().catch(() => ({}));

    // Reject unknown fields
    const allowedFields = new Set(["title"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = "POST /api/projects";

    const idempCheck = await checkIdempotency({
      ownerId: session.user.id,
      scope,
      idempotencyKey,
      requestBody: body,
    });

    if (idempCheck.replayed) {
      const replayBody = idempCheck.body as { data?: { id?: string } } | null;
      return NextResponse.json(idempCheck.body, {
        status: idempCheck.status,
        headers: {
          "Cache-Control": "private, no-store",
          "Idempotency-Replayed": "true",
          ...(replayBody?.data?.id ? { Location: `/api/projects/${replayBody.data.id}` } : {}),
        },
      });
    }

    const projectView = await createProject({
      ownerId: session.user.id,
      title: body.title,
    });

    const responsePayload = {
      data: projectView,
      meta: { requestId },
    };

    if (idempotencyKey && idempCheck.requestHash) {
      await saveCommandReceipt({
        ownerId: session.user.id,
        scope,
        idempotencyKey,
        requestHash: idempCheck.requestHash,
        responseStatus: 201,
        responseBody: responsePayload,
        resourceIds: [projectView.id],
        projectId: projectView.id,
      });
    }

    return NextResponse.json(responsePayload, {
      status: 201,
      headers: {
        "Cache-Control": "private, no-store",
        Location: `/api/projects/${projectView.id}`,
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
