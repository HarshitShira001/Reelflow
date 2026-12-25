import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { createPublishIntent } from "@/lib/publishing";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";

export const maxDuration = 300;

/**
 * U02 POST /api/publish-intents
 * Create a publish intent for an approved video (Post now or Schedule).
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = "POST /api/publish-intents";
    const body = await req.json().catch(() => ({}));

    // If Idempotency-Key provided, check cache
    let idempCheck: Awaited<ReturnType<typeof checkIdempotency>> | null = null;
    if (idempotencyKey) {
      idempCheck = await checkIdempotency({
        ownerId: session.user.id,
        scope,
        idempotencyKey,
        requestBody: body,
      });

      if (idempCheck.replayed) {
        return NextResponse.json(idempCheck.body, {
          status: idempCheck.status,
          headers: {
            "Idempotency-Replayed": "true",
            "Cache-Control": "private, no-store",
          },
        });
      }
    }

    const { projectId, payload, mode, schedule, confirm, repostOfIntentId, simulateFailurePhase } = body;
    const allowSimulation =
      process.env.NODE_ENV !== "production" || process.env.INSTAGRAM_DEV_MOCK === "true";

    if (!projectId || typeof projectId !== "string") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "projectId is required." },
        requestId
      );
    }

    if (!payload || typeof payload !== "object") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "payload object is required." },
        requestId
      );
    }

    const result = await createPublishIntent({
      ownerId: session.user.id,
      projectId,
      payload,
      mode: mode || "now",
      schedule,
      confirm: confirm === true,
      repostOfIntentId,
      simulateFailurePhase: allowSimulation ? simulateFailurePhase : undefined,
    });

    const statusCode = result.deduplicated ? 200 : 201;
    const responsePayload = {
      data: result.intent,
      meta: {
        requestId,
        ...(result.deduplicated ? { deduplicated: true } : {}),
      },
    };

    if (idempotencyKey && idempCheck?.requestHash) {
      await saveCommandReceipt({
        ownerId: session.user.id,
        scope,
        idempotencyKey,
        requestHash: idempCheck.requestHash,
        responseStatus: statusCode,
        responseBody: responsePayload,
        resourceIds: [result.intent.id],
        projectId,
      });
    }

    return NextResponse.json(responsePayload, {
      status: statusCode,
      headers: {
        Location: `/api/publish-intents/${result.intent.id}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
