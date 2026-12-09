import { NextRequest } from "next/server";
import {
  assertAllowedFields,
  authenticateRequest,
  domainErrorResponse,
  executeIdempotentMutation,
} from "@/lib/api-utils";
import { cancelJob } from "@/lib/jobs";

/**
 * G03 — POST /api/jobs/:id/cancel
 * Persist cancellation request under CAS expectedRevision.
 * Queued jobs cancel immediately; running jobs transition to cancel_requested.
 * Supported: Idempotency-Key (K).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: jobId } = await params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    assertAllowedFields(body, new Set(["expectedRevision"]));

    if (typeof body.expectedRevision !== "number") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision number is required." };
    }
    const expectedRevision = body.expectedRevision;

    return await executeIdempotentMutation({
      req,
      ownerId: session.user.id,
      scope: `POST /api/jobs/${jobId}/cancel`,
      requestId,
      body,
      handler: async () => {
        const jobView = await cancelJob({
          ownerId: session.user.id,
          jobId,
          expectedRevision,
        });
        return {
          data: jobView,
          projectId: jobView.projectId,
          resourceIds: [jobId, jobView.projectId],
        };
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

