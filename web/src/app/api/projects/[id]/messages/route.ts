import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { listProjectMessages } from "@/lib/revisions";

/**
 * S01 — GET /api/projects/:id/messages
 * List conversational messages for the project (owner-isolated).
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
    const url = new URL(req.url);
    const conversationId = url.searchParams.get("conversationId");
    const limitParam = url.searchParams.get("limit");
    const cursor = url.searchParams.get("cursor");

    const limit = limitParam ? parseInt(limitParam, 10) : 20;

    const result = await listProjectMessages({
      ownerId: session.user.id,
      projectId,
      conversationId,
      limit,
      cursor,
    });

    return NextResponse.json(
      {
        data: result.messages,
        page: result.page,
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
