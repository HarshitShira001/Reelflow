import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import {
  getInstagramConnection,
  disconnectInstagramConnection,
} from "@/lib/instagram";
import { checkIdempotency, saveCommandReceipt } from "@/lib/idempotency";

/**
 * I03 GET /api/instagram/connection
 * Return current user's Instagram ConnectionView or null.
 * Never exposes secrets, tokens, or app credentials.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const connection = await getInstagramConnection(session.user.id);
    return NextResponse.json(
      {
        data: connection,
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

/**
 * I04 DELETE /api/instagram/connection
 * Disconnect Instagram account with CAS checking, intent pausing, and Idempotency-Key support.
 * Contract: { expectedRevision: number, confirmPausePending: true }
 */
export async function DELETE(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const body = await req.json().catch(() => ({}));

    // Idempotency check
    const idempotencyKey = req.headers.get("idempotency-key");
    const scope = "DELETE /api/instagram/connection";
    const idempotency = await checkIdempotency({
      ownerId: session.user.id,
      scope,
      idempotencyKey,
      requestBody: body,
    });

    if (idempotency.replayed) {
      return NextResponse.json(idempotency.body, {
        status: idempotency.status,
        headers: {
          "Idempotency-Replayed": "true",
          "Cache-Control": "private, no-store",
        },
      });
    }

    // Validate request fields
    const allowedKeys = new Set(["expectedRevision", "confirmPausePending"]);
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

    if (typeof body.expectedRevision !== "number") {
      return domainErrorResponse(
        {
          status: 422,
          code: "VALIDATION_FAILED",
          message: "expectedRevision number is required.",
        },
        requestId
      );
    }

    if (body.confirmPausePending !== true) {
      return domainErrorResponse(
        {
          status: 422,
          code: "VALIDATION_FAILED",
          message: "confirmPausePending: true is required to confirm pausing any pending deliveries.",
        },
        requestId
      );
    }

    const result = await disconnectInstagramConnection({
      ownerId: session.user.id,
      expectedRevision: body.expectedRevision,
      confirmPausePending: body.confirmPausePending,
    });

    const responsePayload = {
      data: result,
      meta: { requestId },
    };

    if (idempotencyKey) {
      await saveCommandReceipt({
        ownerId: session.user.id,
        scope,
        idempotencyKey,
        requestHash: idempotency.requestHash,
        responseStatus: 200,
        responseBody: responsePayload,
        resourceIds: [result.connection.id],
      });
    }

    return NextResponse.json(responsePayload, {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

