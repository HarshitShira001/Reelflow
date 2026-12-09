import { NextRequest } from "next/server";
import { handleStoryboardDraftTransfer } from "@/lib/api-utils";

/**
 * S06 — POST /api/projects/:id/draft/apply
 * Apply a generated candidate storyboard to the project's draft editablePlan.
 * Idempotency-Key (K) supported.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleStoryboardDraftTransfer(req, id, "apply");
}
