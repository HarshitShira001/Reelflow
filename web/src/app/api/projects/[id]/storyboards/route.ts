import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import {
  generateStoryboard,
  listProjectStoryboards,
} from "@/lib/storyboards";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";

/**
 * S04 — GET /api/projects/:id/storyboards
 * List storyboard summaries for this project (owner-scoped).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: projectId } = await params;
    const url = new URL(req.url);
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? parseInt(limitParam, 10) : 20;

    const result = await listProjectStoryboards({
      ownerId: session.user.id,
      projectId,
      limit,
    });

    return NextResponse.json(
      {
        data: result.storyboards,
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
 * S03 — POST /api/projects/:id/storyboards
 * Generate an educational storyboard for the draft topic/notes.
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
    const allowedFields = new Set(["expectedDraftRevision"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = `POST /api/projects/${projectId}/storyboards`;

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

    const result = await generateStoryboard({
      ownerId: session.user.id,
      projectId,
      expectedDraftRevision: body.expectedDraftRevision,
    });

    const responsePayload = {
      data: {
        jobId: result.jobId,
        storyboardId: result.storyboardId,
        requiresApply: result.requiresApply,
        storyboard: result.storyboard,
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
        responseStatus: 201,
        responseBody: responsePayload,
        resourceIds: [result.storyboardId, result.jobId],
      });
    }

    return NextResponse.json(responsePayload, {
      status: 201,
      headers: {
        "Cache-Control": "private, no-store",
        Location: `/api/storyboards/${result.storyboardId}`,
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
