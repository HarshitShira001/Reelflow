import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { processDuePublishIntents } from "@/lib/publishing";

function hasValidCronSecret(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return false;
  const provided = authHeader.slice(7);
  try {
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(secret));
  } catch {
    return false;
  }
}

/**
 * Internal / Cron route to trigger the publish scheduler scan.
 * Scans due publish intents, enforces 15-minute lateness window, claims and delivers.
 */
export async function POST(req: NextRequest) {
  let requestId = "req_" + crypto.randomBytes(8).toString("hex");
  const isCron = hasValidCronSecret(req);
  if (!isCron) {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;
    requestId = auth.requestId;
  }

  try {
    const body = await req.json().catch(() => ({}));
    const { maxBatch, simulatedNow } = body;
    const allowSimulation = process.env.NODE_ENV !== "production";

    const result = await processDuePublishIntents({
      maxBatch,
      now: allowSimulation && simulatedNow ? new Date(simulatedNow) : undefined,
    });

    return NextResponse.json(
      { data: result, meta: { requestId } },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
