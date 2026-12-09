import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getDraft, updateDraft } from "@/lib/projects";

/**
 * P06 — GET /api/projects/:id/draft
 * Retrieve current project idea draft (owner-scoped).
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

    const draftView = await getDraft({
      ownerId: session.user.id,
      projectId: id,
    });

    return NextResponse.json(
      { data: draftView, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

/**
 * P07 — PATCH /api/projects/:id/draft
 * Autosave / update idea draft with CAS conflict detection.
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

    // Reject unknown top-level fields
    const allowedTopLevel = new Set(["expectedRevision", "changes"]);
    for (const key of Object.keys(body)) {
      if (!allowedTopLevel.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    if (!body.changes || typeof body.changes !== "object" || Array.isArray(body.changes)) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "changes must be an object." },
        requestId
      );
    }

    // Reject unknown change fields
    const allowedChangeFields = new Set([
      "topic",
      "audience",
      "notes",
      "voicePreset",
      "editablePlan",
    ]);
    for (const key of Object.keys(body.changes)) {
      if (!allowedChangeFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field in changes: ${key}` },
          requestId
        );
      }
    }

    const draftView = await updateDraft({
      ownerId: session.user.id,
      projectId: id,
      expectedRevision: body.expectedRevision,
      changes: body.changes,
    });

    return NextResponse.json(
      { data: draftView, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
