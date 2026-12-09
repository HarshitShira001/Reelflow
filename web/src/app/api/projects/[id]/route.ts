import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getProject, updateProject, deleteProject } from "@/lib/projects";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";

/**
 * P03 — GET /api/projects/:id
 * Get a single project by ID (owner-scoped).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id } = await params;

    const projectView = await getProject({
      ownerId: session.user.id,
      projectId: id,
    });

    return NextResponse.json(
      { data: projectView, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

/**
 * P04 — PATCH /api/projects/:id
 * Rename a project or select a video (CAS with expectedRevision).
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));

    // Reject unknown fields
    const allowedFields = new Set(["expectedRevision", "title", "selectedVideoId"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    const projectView = await updateProject({
      ownerId: session.user.id,
      projectId: id,
      expectedRevision: body.expectedRevision,
      title: body.title,
      selectedVideoId: body.selectedVideoId,
    });

    return NextResponse.json(
      { data: projectView, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

/**
 * P05 — DELETE /api/projects/:id
 * Soft-delete a project (tombstone + cleanup job).
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));

    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = `DELETE /api/projects/${id}`;

    const idempCheck = await checkIdempotency({
      ownerId: session.user.id,
      scope,
      idempotencyKey,
      requestBody: body,
    });

    if (idempCheck.replayed) {
      const replayBody = idempCheck.body as { data?: { statusUrl?: string } } | null;
      return NextResponse.json(idempCheck.body, {
        status: idempCheck.status,
        headers: {
          "Cache-Control": "private, no-store",
          "Idempotency-Replayed": "true",
          ...(replayBody?.data?.statusUrl ? { Location: replayBody.data.statusUrl } : {}),
        },
      });
    }

    const result = await deleteProject({
      ownerId: session.user.id,
      projectId: id,
      expectedRevision: body.expectedRevision,
      confirm: body.confirm,
    });

    const responsePayload = {
      data: result,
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
        resourceIds: [id],
        projectId: id,
      });
    }

    return NextResponse.json(responsePayload, {
      status: 202,
      headers: {
        "Cache-Control": "private, no-store",
        Location: result.statusUrl,
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
