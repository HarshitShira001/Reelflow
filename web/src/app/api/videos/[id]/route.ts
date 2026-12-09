import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getVideoById } from "@/lib/videos";

/**
 * V02 — GET /api/videos/:id
 * Retrieve status, QA, specs, and asset references of a video (owner-isolated).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: videoId } = await params;

    const video = await getVideoById({
      ownerId: session.user.id,
      videoId,
    });

    return NextResponse.json(
      {
        data: video,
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

