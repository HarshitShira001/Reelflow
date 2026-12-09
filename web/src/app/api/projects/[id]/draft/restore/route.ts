import { NextRequest } from "next/server";
import { handleStoryboardDraftTransfer } from "@/lib/api-utils";

/**
 * S07 — POST /api/projects/:id/draft/restore
 * Restore an earlier storyboard snapshot into the working draft.
 * Idempotency-Key (K) supported.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleStoryboardDraftTransfer(req, id, "restore");
}
