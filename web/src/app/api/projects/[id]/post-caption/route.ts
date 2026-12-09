import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { generatePostCaption } from "@/lib/publishing";

/**
 * U01 POST /api/projects/:id/post-caption
 * AI assistant for post-caption and hashtag generation.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;
  const { id: projectId } = await params;

  try {
    const body = await req.json().catch(() => ({}));
    const { videoId, expectedOutputHash, instruction } = body;

    if (!videoId || typeof videoId !== "string") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "videoId is required." },
        requestId
      );
    }

    if (!expectedOutputHash || typeof expectedOutputHash !== "string") {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "expectedOutputHash is required." },
        requestId
      );
    }

    const result = await generatePostCaption({
      ownerId: session.user.id,
      projectId,
      videoId,
      expectedOutputHash,
      instruction,
    });

    return NextResponse.json(
      { data: result, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}

