import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";
import { createStoryboardRevision } from "@/lib/revisions";

/**
 * S08 — POST /api/projects/:id/revisions
 * Conversational storyboard revision request.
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
    const allowedFields = new Set(["source", "expectedDraftRevision", "instruction", "sceneId"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    if (!body.source || typeof body.source !== "object") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "source object with kind, id, and hash is required." },
        requestId
      );
    }

    if (body.source.kind !== "storyboard" && body.source.kind !== "video") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "source.kind must be 'storyboard' or 'video'." },
        requestId
      );
    }

    if (typeof body.source.id !== "string" || !body.source.id.trim()) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "source.id string is required." },
        requestId
      );
    }

    if (typeof body.source.hash !== "string" || !body.source.hash.trim()) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "source.hash string is required." },
        requestId
      );
    }

    if (typeof body.expectedDraftRevision !== "number") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "expectedDraftRevision number is required." },
        requestId
      );
    }

    if (typeof body.instruction !== "string" || body.instruction.trim().length === 0) {
      return domainErrorResponse(
        { status: 400, code: "VALIDATION_FAILED", message: "instruction string (1..4000 characters) is required." },
        requestId
      );
    }

    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = `POST /api/projects/${projectId}/revisions`;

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

    const result = await createStoryboardRevision({
      ownerId: session.user.id,
      projectId,
      source: body.source,
      expectedDraftRevision: body.expectedDraftRevision,
      instruction: body.instruction,
      sceneId: body.sceneId,
    });

    const isVideoResult = result.resultKind === "video";
    const responsePayload = {
      data: {
        jobId: result.jobId,
        resource: {
          kind: result.resultKind,
          id: isVideoResult ? result.candidateVideoId! : result.candidateStoryboardId,
        },
        resultKind: result.resultKind,
        state: isVideoResult ? "queued" : "succeeded",
        statusUrl: `/api/jobs/${result.jobId}`,
        requiresStoryApproval: result.requiresStoryApproval,
        returnToStoryboard: result.returnToStoryboard ?? false,
        candidate: {
          storyboardId: result.candidateStoryboardId,
          videoId: result.candidateVideoId,
          changeSummary: result.changeSummary,
          changedSceneIds: result.changedSceneIds,
          requiresApply: !isVideoResult,
          storyboard: result.candidate,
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
        resourceIds: [result.candidateVideoId || result.candidateStoryboardId, result.jobId].filter(Boolean) as string[],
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
