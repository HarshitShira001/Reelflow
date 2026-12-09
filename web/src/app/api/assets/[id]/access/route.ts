import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse, getPublicOrigin } from "@/lib/api-utils";
import { createMediaGrant, type MediaGrantPurpose } from "@/lib/assets";

/**
 * V06 — POST /api/assets/[id]/access
 *
 * Creates a short-lived revocable media access grant for a private R2 asset.
 * Returns a gateway bearer URL valid for the purpose (preview: 10 min, download: 10 min).
 *
 * The caller must own the asset through an undeleted project.
 * Raw R2 keys, credentials and alignment download URLs are never returned.
 *
 * Per API_Design §8 V06:
 *   Request: { purpose: 'preview' | 'download' }
 *   Response: { url, expiresAt, contentType, bytes }
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  const { id: assetId } = await params;

  if (!assetId || typeof assetId !== "string" || !assetId.startsWith("ast_")) {
    return domainErrorResponse(
      { status: 404, code: "NOT_FOUND", message: "Asset not found." },
      requestId
    );
  }

  try {
    let body: Record<string, unknown> = {};
    try {
      body = await req.json();
    } catch {
      return domainErrorResponse(
        { status: 400, code: "MALFORMED_JSON", message: "Request body must be valid JSON." },
        requestId
      );
    }

    // Reject unknown fields (allow optional mode for client backwards compatibility)
    const allowedFields = new Set(["purpose", "mode"]);
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        return domainErrorResponse(
          { status: 422, code: "VALIDATION_FAILED", message: `Unknown field: ${key}` },
          requestId
        );
      }
    }

    let purpose = body.purpose;
    if (purpose === "export") {
      purpose = "download";
    }
    if (purpose !== "preview" && purpose !== "download") {
      return domainErrorResponse(
        {
          status: 422,
          code: "VALIDATION_FAILED",
          message: "purpose must be 'preview' or 'download'.",
          fieldErrors: [{ path: "purpose", code: "INVALID_VALUE", message: "Must be 'preview' or 'download'." }],
        },
        requestId
      );
    }

    // createMediaGrant verifies ownership and that asset is in ready state.
    // projectId is loaded from the asset record internally.
    const { token, expiresAt, contentType, bytes } = await createMediaGrant({
      ownerId: session.user.id,
      assetId,
      purpose: purpose as MediaGrantPurpose,
    });

    // Build the gateway URL. Honors explicit MEDIA_GATEWAY_URL (e.g. Cloudflare Worker)
    // and otherwise derives the origin from the incoming request/app URL.
    const rawGateway = (process.env.MEDIA_GATEWAY_URL || "").trim();
    const gatewayBase = rawGateway
      ? rawGateway.replace(/\/+$/, "").replace(/\/api\/media$/, "")
      : getPublicOrigin(req);

    const gatewayUrl = `${gatewayBase}/api/media/${token}`;

    const responseBody = {
      data: {
        url: gatewayUrl,
        expiresAt: expiresAt.toISOString(),
        contentType,
        bytes,
      },
      meta: { requestId },
    };

    return NextResponse.json(responseBody, {
      status: 200,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
