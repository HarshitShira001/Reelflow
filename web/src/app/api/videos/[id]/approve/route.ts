import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { approveVideo } from "@/lib/video-approvals";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";

const SCOPE_V05 = "POST /api/videos/:id/approve";

/**
 * V05 — POST /api/videos/:id/approve  (K = Idempotency-Key)
 *
 * Approves the exact bytes shown in the player.
 * Request: { expectedOutputHash, expectedRenderSpecHash, approve: true }
 * Response: 200 ApprovalView
 */
export async function POST(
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
      scope: SCOPE_V05,
      idempotencyKey,
      requestBody: body,
    });
    if (idem.replayed) {
      return NextResponse.json(idem.body, {
        status: idem.status,
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    // Validate
    const { expectedOutputHash, expectedRenderSpecHash, approve } = body as {
      expectedOutputHash?: string;
      expectedRenderSpecHash?: string;
      approve?: unknown;
    };

    const fieldErrors: { path: string; code: string; message?: string }[] = [];

    if (!expectedOutputHash || typeof expectedOutputHash !== "string") {
      fieldErrors.push({ path: "expectedOutputHash", code: "REQUIRED", message: "Required string." });
    }
    if (!expectedRenderSpecHash || typeof expectedRenderSpecHash !== "string") {
      fieldErrors.push({ path: "expectedRenderSpecHash", code: "REQUIRED", message: "Required string." });
    }
    if (approve !== true) {
      fieldErrors.push({ path: "approve", code: "MUST_BE_TRUE", message: "Must be true to confirm approval." });
    }

    if (fieldErrors.length > 0) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "Validation failed.", fieldErrors },
        requestId
      );
    }

    const approvalView = await approveVideo({
      ownerId: session.user.id,
      videoId,
      expectedOutputHash: expectedOutputHash!,
      expectedRenderSpecHash: expectedRenderSpecHash!,
    });

    const responseBody = { data: approvalView, meta: { requestId } };

    await saveCommandReceipt({
      ownerId: session.user.id,
      scope: SCOPE_V05,
      idempotencyKey,
      requestHash: idem.replayed ? undefined : idem.requestHash,
      responseStatus: 200,
      responseBody,
      resourceIds: [approvalView.id, videoId],
    });

    return NextResponse.json(responseBody, {
      status: 200,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

