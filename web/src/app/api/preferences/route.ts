import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getPreferences, updatePreferences } from "@/lib/preferences";

/**
 * P08 — GET /api/preferences
 * Retrieve current user's preferences (timezone, defaultVoicePreset, revision).
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const preferences = await getPreferences(session.user.id);
    return NextResponse.json(
      {
        data: preferences,
        meta: { requestId },
      },
      {
        status: 200,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

/**
 * P09 — PATCH /api/preferences
 * Update user's preferences with CAS revision check.
 * Request body: { expectedRevision: number, timezone?: string, defaultVoicePreset?: string }
 */
export async function PATCH(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const body = await req.json().catch(() => ({}));

    // Reject unknown fields
    const allowedFields = new Set(["expectedRevision", "timezone", "defaultVoicePreset"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    if (typeof body.expectedRevision !== "number") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision number is required." },
        requestId
      );
    }

    if (body.timezone === undefined && body.defaultVoicePreset === undefined) {
      return domainErrorResponse(
        {
          status: 422,
          code: "VALIDATION_FAILED",
          message: "At least one of timezone or defaultVoicePreset must be provided.",
        },
        requestId
      );
    }

    const updated = await updatePreferences({
      ownerId: session.user.id,
      expectedRevision: body.expectedRevision,
      timezone: body.timezone,
      defaultVoicePreset: body.defaultVoicePreset,
    });

    return NextResponse.json(
      {
        data: updated,
        meta: { requestId },
      },
      {
        status: 200,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

