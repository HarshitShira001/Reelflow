import { NextRequest } from "next/server";
import {
  assertAllowedFields,
  authenticateRequest,
  domainErrorResponse,
  executeIdempotentMutation,
} from "@/lib/api-utils";
import { retryJob } from "@/lib/jobs";

/**
 * G04 — POST /api/jobs/:id/retry
 * Safe failed stage retry, creating a new execution attempt with immutable inputs.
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
    assertAllowedFields(body, new Set(["expectedRevision", "acknowledgePossibleProviderRepeat"]));

    if (typeof body.expectedRevision !== "number") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision number is required." };
    }
    const expectedRevision = body.expectedRevision;
    const acknowledgePossibleProviderRepeat = Boolean(body.acknowledgePossibleProviderRepeat);

    return await executeIdempotentMutation({
      req,
      ownerId: session.user.id,
      scope: `POST /api/jobs/${jobId}/retry`,
      requestId,
      body,
      status: 202,
      handler: async () => {
        const retryResult = await retryJob({
          ownerId: session.user.id,
          jobId,
          expectedRevision,
          acknowledgePossibleProviderRepeat,
        });
        return {
          data: {
            jobId: retryResult.jobId,
            resource: { kind: "job", id: retryResult.jobId },
            state: retryResult.state,
            attempt: retryResult.attempt,
            statusUrl: `/api/jobs/${retryResult.jobId}`,
          },
          resourceIds: [jobId],
        };
      },
    });
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

