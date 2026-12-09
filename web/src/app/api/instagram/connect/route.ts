import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse, getPublicOrigin } from "@/lib/api-utils";
import { createInstagramConnectUrl } from "@/lib/instagram";

/**
 * I01 POST /api/instagram/connect
 * Initiate OAuth 2.0 authorization for professional Creator/Business Instagram account.
 * Contract: { returnProjectId?: string }
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, token, requestId } = auth;

  try {
    const origin = req.headers.get("origin") || getPublicOrigin(req);
    if (!origin) {
      return domainErrorResponse(
        {
          status: 400,
          code: "VALIDATION_FAILED",
          message: "Origin header is required.",
        },
        requestId
      );
    }

    const body = await req.json().catch(() => ({}));

    // Reject unknown properties
    const allowedKeys = new Set(["returnProjectId"]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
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

    const returnProjectId = typeof body.returnProjectId === "string" ? body.returnProjectId.trim() : undefined;

    const connectResult = await createInstagramConnectUrl({
      ownerId: session.user.id,
      sessionToken: token,
      returnProjectId,
      redirectOrigin: origin,
    });

    return NextResponse.json(
      {
        data: connectResult,
        meta: { requestId },
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "private, no-store",
        },
      }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

