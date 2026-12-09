import { NextResponse } from "next/server";
import { isInstagramEnabled } from "@/lib/instagram";
import crypto from "node:crypto";

/**
 * P11 GET /api/capabilities
 * Return platform capabilities, limits, and integration status per API Design §4 line 185.
 */
export async function GET() {
  const requestId = "req_" + crypto.randomBytes(8).toString("hex");

  return NextResponse.json(
    {
      data: {
        planSchemaVersion: 2,
        components: [
          { id: "script-generation", version: "2.0.0" },
          { id: "voice-synthesis", version: "2.0.0" },
          { id: "remotion-renderer", version: "4.0.0" },
          { id: "instagram-publisher", version: "1.0.0" },
        ],
        limits: {
          minSeconds: 60,
          maxSeconds: 90,
          fps: 30,
          width: 1080,
          height: 1920,
          postCaptionMaxCharacters: 2200,
        },
        instagramEnabled: isInstagramEnabled(),
      },
      meta: { requestId },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=60",
      },
    }
  );
}

