import { NextRequest, NextResponse } from "next/server";
import { verifyMediaGrant } from "@/lib/assets";
import { downloadObject } from "@/lib/r2";

/**
 * Development-mode media gateway: GET|HEAD /api/media/[token]
 *
 * In production this is replaced by a Cloudflare Worker with an R2 binding
 * (System_Design §10.1 / §2.2). This Next.js route provides the same contract
 * for local development and integration tests.
 *
 * Contract (mirrors what the Cloudflare Worker must implement):
 * - Accepts one byte range (Range: bytes=start-end or bytes=start-)
 * - Returns 200/206 with Content-Length, Content-Type, Accept-Ranges, Content-Range
 * - Returns 416 for malformed/multiple/unsatisfiable ranges
 * - Returns generic 404 for expired/revoked/unknown grants
 * - Returns Content-Disposition: attachment for download, inline for preview
 * - Referrer-Policy: no-referrer
 * - Cache-Control: private, no-store
 * - Authorization is rechecked on every request
 * - No grant URLs in logs
 */

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  return handleMediaRequest(req, await params, "GET");
}

export async function HEAD(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  return handleMediaRequest(req, await params, "HEAD");
}

async function handleMediaRequest(
  req: NextRequest,
  params: { token: string },
  method: "GET" | "HEAD"
) {
  const NOT_FOUND_RESPONSE = new NextResponse(null, {
    status: 404,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });

  const { token } = params;
  if (!token || typeof token !== "string" || token.length < 10) {
    return NOT_FOUND_RESPONSE;
  }

  let grantInfo: {
    objectKey: string;
    contentType: string;
    bytes: number;
    disposition: "inline" | "attachment";
    sha256: string;
  };

  try {
    grantInfo = await verifyMediaGrant({ rawToken: token, method });
  } catch {
    // Always generic 404 — never reveal grant existence
    return NOT_FOUND_RESPONSE;
  }

  // Parse Range header (only one range supported per spec)
  const rangeHeader = req.headers.get("range");
  let rangeStart = 0;
  let rangeEnd = grantInfo.bytes - 1;
  let isRangeRequest = false;

  if (rangeHeader) {
    // Must be exactly one "bytes=start-[end]" form
    const rangeMatch = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
    if (!rangeMatch) {
      // Malformed or multiple ranges → 416
      return new NextResponse(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${grantInfo.bytes}`,
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    }

    rangeStart = parseInt(rangeMatch[1], 10);
    rangeEnd = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : grantInfo.bytes - 1;

    // Validate range bounds
    if (
      rangeStart > rangeEnd ||
      rangeStart >= grantInfo.bytes ||
      rangeEnd >= grantInfo.bytes
    ) {
      return new NextResponse(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${grantInfo.bytes}`,
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    }

    isRangeRequest = true;
  }

  // Download from R2 (dev mode: full object then slice for range)
  let bodyBuffer: Buffer | null = null;

  if (method === "GET") {
    try {
      const result = await downloadObject({
        objectKey: grantInfo.objectKey,
        expectedSha256: grantInfo.sha256,
      });
      bodyBuffer = result.body;

      if (isRangeRequest) {
        bodyBuffer = bodyBuffer.slice(rangeStart, rangeEnd + 1);
      }
    } catch (err: unknown) {
      console.warn("Media gateway R2 stream failed:", err instanceof Error ? err.message : err);
      return NOT_FOUND_RESPONSE;
    }
  }

  const contentLength = isRangeRequest ? rangeEnd - rangeStart + 1 : grantInfo.bytes;
  const statusCode = isRangeRequest ? 206 : 200;

  const filename = grantInfo.objectKey.split("/").pop() ?? "asset";
  const contentDisposition =
    grantInfo.disposition === "attachment"
      ? `attachment; filename="${filename}"`
      : "inline";

  const headers: Record<string, string> = {
    "Content-Type": grantInfo.contentType,
    "Content-Length": String(contentLength),
    "Accept-Ranges": "bytes",
    "Content-Disposition": contentDisposition,
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  };

  if (isRangeRequest) {
    headers["Content-Range"] = `bytes ${rangeStart}-${rangeEnd}/${grantInfo.bytes}`;
  }

  if (method === "HEAD") {
    return new NextResponse(null, { status: statusCode, headers });
  }

  return new NextResponse(bodyBuffer ? new Uint8Array(bodyBuffer) : null, { status: statusCode, headers });
}
