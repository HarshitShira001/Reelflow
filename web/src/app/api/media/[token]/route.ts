import { NextRequest, NextResponse } from "next/server";
import { verifyMediaGrant } from "@/lib/assets";
import { createPresignedGetUrl, isR2MockMode, openObjectStream } from "@/lib/r2";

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

  const filename = grantInfo.objectKey.split("/").pop() ?? "asset";
  const contentDisposition =
    grantInfo.disposition === "attachment"
      ? `attachment; filename="${filename}"`
      : "inline";

  // In production R2 mode, redirect authorized requests straight to a short-lived
  // Cloudflare R2 presigned URL so browsers stream native byte ranges at edge speed
  // without stalling behind Vercel serverless payload limits or per-chunk DB lookups.
  // Callers requesting explicit proxy streaming (x-reelflow-proxy: 1) or dev mock mode
  // continue streaming through Next.js.
  if (!isR2MockMode() && req.headers.get("x-reelflow-proxy") !== "1") {
    try {
      const signedUrl = await createPresignedGetUrl({
        objectKey: grantInfo.objectKey,
        expirySeconds: 300,
        responseContentDisposition: contentDisposition,
        responseContentType: grantInfo.contentType,
      });
      return new NextResponse(null, {
        status: 302,
        headers: {
          Location: signedUrl,
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    } catch (err: unknown) {
      console.warn(
        "Media gateway R2 redirect failed, falling back to stream:",
        err instanceof Error ? err.message : err
      );
    }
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

    // Cap single 206 chunk length so open-ended requests ("bytes=0-") and large ranges
    // stay within serverless gateway response limits while remaining valid HTTP 206.
    const MAX_MEDIA_RANGE_BYTES = 2 * 1024 * 1024;
    if (rangeEnd - rangeStart + 1 > MAX_MEDIA_RANGE_BYTES) {
      rangeEnd = Math.min(grantInfo.bytes - 1, rangeStart + MAX_MEDIA_RANGE_BYTES - 1);
    }

    isRangeRequest = true;
  }

  // Stream object or bounded range from R2 without buffering entire MP4s in memory
  let bodyStream: ReadableStream<Uint8Array> | null = null;

  if (method === "GET") {
    try {
      const result = await openObjectStream({
        objectKey: grantInfo.objectKey,
        range: isRangeRequest ? { start: rangeStart, end: rangeEnd } : undefined,
        expectedSha256: grantInfo.sha256,
      });
      bodyStream = result.stream;
    } catch (err: unknown) {
      console.warn("Media gateway R2 stream failed:", err instanceof Error ? err.message : err);
      return NOT_FOUND_RESPONSE;
    }
  }

  const contentLength = isRangeRequest ? rangeEnd - rangeStart + 1 : grantInfo.bytes;
  const statusCode = isRangeRequest ? 206 : 200;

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

  return new NextResponse(bodyStream, { status: statusCode, headers });
}
