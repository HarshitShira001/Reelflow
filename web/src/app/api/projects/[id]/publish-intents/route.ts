import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getProjectPublishIntents } from "@/lib/publishing";

/**
 * U03 GET /api/projects/:id/publish-intents
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;
  const { id: projectId } = await params;

  try {
    const searchParams = req.nextUrl.searchParams;
    const limitParam = searchParams.get("limit");
    const cursor = searchParams.get("cursor") || undefined;
    const limit = limitParam ? parseInt(limitParam, 10) : 20;

    const result = await getProjectPublishIntents({
      ownerId: session.user.id,
      projectId,
      limit,
      cursor,
    });

    return NextResponse.json(
      {
        data: result.data,
        pagination: {
          nextCursor: result.nextCursor,
          hasMore: result.hasMore,
        },
        meta: { requestId },
      },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

