import { NextRequest, NextResponse } from "next/server";
import {
  authenticateRequest,
  domainErrorResponse,
  executeIdempotentMutation,
} from "@/lib/api-utils";
import { getPublishIntent, replacePublishIntent } from "@/lib/publishing";

/**
 * U04 GET /api/publish-intents/:id
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;
  const { id } = await params;

  try {
    const intent = await getPublishIntent(session.user.id, id);
    if (!intent) {
      return domainErrorResponse(
        { status: 404, code: "NOT_FOUND", message: "Publish intent not found." },
        requestId
      );
    }

    return NextResponse.json(
      { data: intent, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

/**
 * U05 PATCH /api/publish-intents/:id
 * Full replacement of a publish intent payload with CAS revision check.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;
  const { id } = await params;

  try {
    const body = await req.json().catch(() => ({}));
    const {
      expectedRevision,
      payload,
      mode,
      schedule,
      confirm,
      simulateFailurePhase,
    } = body;

    return await executeIdempotentMutation({
      req,
      ownerId: session.user.id,
      scope: `PATCH /api/publish-intents/${id}`,
      requestId,
      body,
      handler: async () => {
        const result = await replacePublishIntent({
          ownerId: session.user.id,
          intentId: id,
          expectedRevision,
          payload,
          mode,
          schedule,
          confirm,
          simulateFailurePhase,
        });
        return {
          data: result,
          projectId: result.projectId,
          resourceIds: [result.id],
        };
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

