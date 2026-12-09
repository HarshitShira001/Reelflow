import { NextRequest } from "next/server";
import {
  authenticateRequest,
  domainErrorResponse,
  executeIdempotentMutation,
} from "@/lib/api-utils";
import { cancelPublishIntent } from "@/lib/publishing";

/**
 * U06 POST /api/publish-intents/:id/cancel
 * Cancel a pending scheduled/queued publish intent with CAS revision check.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;
  const { id } = await params;

  try {
    const body = await req.json().catch(() => ({}));
    return await executeIdempotentMutation({
      req,
      ownerId: session.user.id,
      scope: `POST /api/publish-intents/${id}/cancel`,
      requestId,
      body,
      handler: async () => {
        const result = await cancelPublishIntent({
          ownerId: session.user.id,
          intentId: id,
          expectedRevision: body.expectedRevision,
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
