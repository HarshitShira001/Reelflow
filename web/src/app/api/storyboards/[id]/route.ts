import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getStoryboard } from "@/lib/storyboards";

/**
 * S05 — GET /api/storyboards/:id
 * Retrieve full storyboard with PlanV2 content and hashes (owner-scoped).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: storyboardId } = await params;

    const storyboard = await getStoryboard({
      ownerId: session.user.id,
      storyboardId,
    });

    return NextResponse.json(
      {
        data: storyboard,
        meta: { requestId },
      },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
