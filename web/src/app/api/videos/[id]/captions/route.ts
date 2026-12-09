import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getVideoCaptions, applyVideoCaptionOverrides, type CaptionOverride } from "@/lib/captions";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";

const SCOPE_V04 = "PATCH /api/videos/:id/captions";

/**
 * V03 — GET /api/videos/:id/captions
 * Returns synthetic caption data for a ready_for_review or approved video.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: videoId } = await params;
    const captions = await getVideoCaptions({
      ownerId: session.user.id,
      videoId,
    });

    return NextResponse.json(
      { data: captions, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

/**
 * V04 — PATCH /api/videos/:id/captions  (K = Idempotency-Key)
 * Apply caption display text overrides.
 * Creates a NEW video + job — previous version is preserved.
 *
 * Request: { expectedRenderSpecHash, overrides: [...] }
 * Response: 202 AcceptedOperation with new jobId + videoId
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  const idempotencyKey = req.headers.get("Idempotency-Key");

  try {
    const { id: videoId } = await params;

    let body: Record<string, unknown> = {};
    try {
      body = await req.json();
    } catch {
      return domainErrorResponse(
        { status: 400, code: "MALFORMED_JSON", message: "Request body must be valid JSON." },
        requestId
      );
    }

    // Idempotency check
    const idem = await checkIdempotency({
      ownerId: session.user.id,
      scope: SCOPE_V04,
      idempotencyKey,
      requestBody: body,
    });
    if (idem.replayed) {
      return NextResponse.json(idem.body, {
        status: idem.status,
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    // Validate input
    const { expectedRenderSpecHash, overrides } = body as {
      expectedRenderSpecHash?: string;
      overrides?: unknown;
    };

    if (!expectedRenderSpecHash || typeof expectedRenderSpecHash !== "string") {
      return domainErrorResponse(
        {
          status: 422,
          code: "VALIDATION_FAILED",
          message: "expectedRenderSpecHash is required.",
          fieldErrors: [{ path: "expectedRenderSpecHash", code: "REQUIRED" }],
        },
        requestId
      );
    }

    if (!Array.isArray(overrides)) {
      return domainErrorResponse(
        {
          status: 422,
          code: "VALIDATION_FAILED",
          message: "overrides must be an array.",
          fieldErrors: [{ path: "overrides", code: "REQUIRED" }],
        },
        requestId
      );
    }

    const result = await applyVideoCaptionOverrides({
      ownerId: session.user.id,
      videoId,
      expectedRenderSpecHash,
      overrides: overrides as CaptionOverride[],
    });

    const responseBody = {
      data: {
        jobId: result.jobId,
        videoId: result.videoId,
        state: result.state,
        parentVideoId: videoId,
      },
      meta: { requestId },
    };

    await saveCommandReceipt({
      ownerId: session.user.id,
      scope: SCOPE_V04,
      idempotencyKey,
      requestHash: idem.replayed ? undefined : idem.requestHash,
      responseStatus: 202,
      responseBody,
      resourceIds: [result.videoId, result.jobId],
    });

    return NextResponse.json(responseBody, {
      status: 202,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

