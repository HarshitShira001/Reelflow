import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";
import { approveAndGenerateVideo } from "@/lib/revisions";

/**
 * G01 — POST /api/projects/:id/generations
 * Atomically approve storyboard and enqueue video generation job.
 * Idempotency-Key (K) supported.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: projectId } = await params;
    const body = await req.json().catch(() => ({}));

    // Reject unknown fields
    const allowedFields = new Set(["expectedDraftRevision", "expectedContentHash", "approve"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    if (typeof body.expectedDraftRevision !== "number") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "expectedDraftRevision number is required." },
        requestId
      );
    }

    if (typeof body.expectedContentHash !== "string" || body.expectedContentHash.length !== 64) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "expectedContentHash 64-character SHA-256 is required." },
        requestId
      );
    }

    if (body.approve !== true) {
      return domainErrorResponse(
        { status: 400, code: "VALIDATION_FAILED", message: "approve: true is required to proceed with generation." },
        requestId
      );
    }

    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = `POST /api/projects/${projectId}/generations`;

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

    const result = await approveAndGenerateVideo({
      ownerId: session.user.id,
      projectId,
      expectedDraftRevision: body.expectedDraftRevision,
      expectedContentHash: body.expectedContentHash,
      approve: true,
    });

    const responsePayload = {
      data: {
        jobId: result.jobId,
        resource: { kind: "video", id: result.videoId },
        state: "queued",
        statusUrl: `/api/jobs/${result.jobId}`,
        approval: {
          id: result.approvalId,
          kind: "story",
          subjectId: result.storyboardId,
        },
      },
      meta: { requestId },
    };

    if (idempotencyKey && idempCheck.requestHash) {
      await saveCommandReceipt({
        ownerId: session.user.id,
        projectId,
        scope,
        idempotencyKey,
        requestHash: idempCheck.requestHash,
        responseStatus: 202,
        responseBody: responsePayload,
        resourceIds: [result.jobId, result.videoId, result.approvalId],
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
