import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { isInstagramEnabled } from "@/lib/instagram";
import { isR2Configured } from "@/lib/r2";
import crypto from "node:crypto";

export const dynamic = "force-dynamic";

/**
 * GET /api/health
 * Health check & deployment readiness endpoint.
 * Verifies process uptime, database connectivity, storage adapter readiness, and integration state.
 */
export async function GET() {
  const requestId = "req_" + crypto.randomBytes(8).toString("hex");
  const timestamp = new Date().toISOString();

  let dbStatus = "disconnected";
  let dbLatencyMs = -1;
  let healthy = true;

  try {
    const t0 = Date.now();
    const db = await getDb();
    await db.command({ ping: 1 });
    dbLatencyMs = Date.now() - t0;
    dbStatus = "connected";
  } catch (err: unknown) {
    dbStatus = "error: " + (err instanceof Error ? err.message : "connection failed");
    healthy = false;
  }

  const storageStatus = isR2Configured() ? "ready" : "unconfigured";

  const inngestStatus =
    (process.env.NODE_ENV !== "production" && process.env.INNGEST_DEV === "1") ||
    Boolean(process.env.INNGEST_EVENT_KEY && process.env.INNGEST_SIGNING_KEY)
      ? "ready"
      : "unconfigured";

  const payload = {
    status: healthy ? "ok" : "degraded",
    timestamp,
    uptimeSeconds: Math.floor(process.uptime()),
    version: "1.0.0",
    services: {
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
      },
      storage: {
        status: storageStatus,
      },
      inngest: {
        status: inngestStatus,
      },
      instagram: {
        enabled: isInstagramEnabled(),
      },
    },
    meta: {
      requestId,
    },
  };

  return NextResponse.json(payload, {
    status: healthy ? 200 : 503,
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  });
}

