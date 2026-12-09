import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { listProjectVideos } from "@/lib/videos";

/**
 * V01 — GET /api/projects/:id/videos
 * List all video versions for a project (owner-isolated, cursor paginated).
 * Retains complete history of previous versions.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: projectId } = await params;
    const { searchParams } = new URL(req.url);

    const limitParam = searchParams.get("limit");
    const limit = limitParam ? parseInt(limitParam, 10) : 20;
    const cursor = searchParams.get("cursor");

    const result = await listProjectVideos({
      ownerId: session.user.id,
      projectId,
      limit,
      cursor,
    });

    return NextResponse.json(
      {
        data: result.data,
        meta: {
          requestId,
          hasMore: result.meta.hasMore,
          nextCursor: result.meta.nextCursor,
        },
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

