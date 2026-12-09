import { NextRequest } from "next/server";
import {
  authenticateRequest,
  domainErrorResponse,
  executeIdempotentMutation,
} from "@/lib/api-utils";
import { retryPublishIntent } from "@/lib/publishing";

/**
 * U07 POST /api/publish-intents/:id/retry
 * Safe retry for intents in failed_safe or paused_auth states within 15-minute window.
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
    const allowSimulation =
      process.env.NODE_ENV !== "production" || process.env.INSTAGRAM_DEV_MOCK === "true";
    return await executeIdempotentMutation({
      req,
      ownerId: session.user.id,
      scope: `POST /api/publish-intents/${id}/retry`,
      requestId,
      body,
      handler: async () => {
        const result = await retryPublishIntent({
          ownerId: session.user.id,
          intentId: id,
          expectedRevision: body.expectedRevision,
          confirm: body.confirm,
          simulateFailurePhase: allowSimulation ? body.simulateFailurePhase : undefined,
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
