import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";
import { regenerateVideo } from "@/lib/videos";

/**
 * G05 — POST /api/videos/:id/regenerate
 * Re-render video using identical approved immutable inputs (preserves previous video!).
 * Supported: Idempotency-Key (K).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: videoId } = await params;
    const body = await req.json().catch(() => ({}));

    // Reject unknown mutation fields
    const allowedFields = new Set(["expectedRenderSpecHash"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          {
            status: 422,
            code: "VALIDATION_FAILED",
            message: `Unknown field: ${key}`,
          },
          requestId
        );
      }
    }

    if (
      typeof body.expectedRenderSpecHash !== "string" ||
      body.expectedRenderSpecHash.length !== 64
    ) {
      return domainErrorResponse(
        {
          status: 422,
          code: "VALIDATION_FAILED",
          message: "expectedRenderSpecHash 64-character SHA-256 is required.",
        },
        requestId
      );
    }

    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = `POST /api/videos/${videoId}/regenerate`;

    const idempCheck = await checkIdempotency({
      ownerId: session.user.id,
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

    const result = await regenerateVideo({
      ownerId: session.user.id,
      videoId,
      expectedRenderSpecHash: body.expectedRenderSpecHash,
    });

    const responsePayload = {
      data: {
        jobId: result.jobId,
        resource: { kind: "video", id: result.videoId },
        state: result.state,
        statusUrl: `/api/jobs/${result.jobId}`,
      },
      meta: { requestId },
    };

    if (idempotencyKey && idempCheck.requestHash) {
      await saveCommandReceipt({
        ownerId: session.user.id,
        scope,
        idempotencyKey,
        requestHash: idempCheck.requestHash,
        responseStatus: 202,
        responseBody: responsePayload,
        resourceIds: [result.jobId, result.videoId],
      });
    }

    return NextResponse.json(responsePayload, {
      status: 202,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

