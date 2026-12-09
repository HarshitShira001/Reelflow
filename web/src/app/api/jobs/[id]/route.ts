import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getJobById } from "@/lib/jobs";

/**
 * G02 — GET /api/jobs/:id
 * Retrieve status of a generation, planning, or cleanup job (owner-isolated).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: jobId } = await params;

    const job = await getJobById({
      ownerId: session.user.id,
      jobId,
    });

    return NextResponse.json(
      {
        data: job,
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
