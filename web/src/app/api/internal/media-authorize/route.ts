import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { verifyMediaGrant } from "@/lib/assets";

/**
 * POST /api/internal/media-authorize
 *
 * Internal endpoint called by the Cloudflare Worker (gateway) to verify a
 * media grant token before streaming from R2.
 *
 * Authentication: HMAC-SHA256 service signature over method+path+body+timestamp+nonce.
 * This is NOT a user-session endpoint. Ordinary sessions cannot call it.
 *
 * Per API_Design §14:
 *   Authentication: Service HMAC over method/path/body digest/timestamp/nonce; ≤30s clock skew; reject reused nonce.
 *   Body: {token, method:'GET'|'HEAD', range?:string}
 *   Response: 200 {objectKey, contentType, bytes, disposition} or generic 404
 *
 * Security invariants:
 * - Public CORS is denied (internal route)
 * - Credentials restricted to this route
 * - Raw media tokens must not appear in logs
 * - The grant's owner is loaded from persistence; client-supplied ownerId is never trusted
 */

const MEDIA_SERVICE_SECRET = process.env.MEDIA_SERVICE_SECRET || "";
const NONCE_WINDOW_MS = 30_000; // 30s nonce replay window

// In-memory nonce store for development. In production, use Redis/Cloudflare KV.
// Nonces expire after 60s to prevent memory growth.
const usedNonces = new Map<string, number>(); // nonce → expiry timestamp
const NONCE_EXPIRY_MS = 60_000;

function cleanExpiredNonces(): void {
  const now = Date.now();
  for (const [nonce, expiry] of usedNonces.entries()) {
    if (now > expiry) usedNonces.delete(nonce);
  }
}

/**
 * Verify HMAC service signature.
 *
 * The gateway signs: `${method}\n${path}\n${bodyDigest}\n${timestamp}\n${nonce}`
 * using HMAC-SHA256 with the shared MEDIA_SERVICE_SECRET.
 */
function verifyServiceSignature(params: {
  signature: string;
  method: string;
  path: string;
  bodyDigest: string;
  timestamp: string;
  nonce: string;
}): boolean {
  if (!MEDIA_SERVICE_SECRET) return false;

  const message = `${params.method}\n${params.path}\n${params.bodyDigest}\n${params.timestamp}\n${params.nonce}`;
  const expected = crypto
    .createHmac("sha256", MEDIA_SERVICE_SECRET)
    .update(message)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(params.signature, "hex"),
      Buffer.from(expected, "hex")
    );
  } catch {
    return false;
  }
}

const GENERIC_FORBIDDEN = NextResponse.json(
  { error: { code: "NOT_FOUND", message: "Not found." } },
  {
    status: 404,
    headers: {
      "Cache-Control": "private, no-store",
      "Access-Control-Allow-Origin": "null", // deny CORS
    },
  }
);

export async function POST(req: NextRequest) {
  // Deny public CORS
  const origin = req.headers.get("origin");
  if (origin && origin.trim() !== "" && origin !== "null") {
    return GENERIC_FORBIDDEN;
  }

  // Require service authentication in production
  const isProd = process.env.NODE_ENV === "production";

  if (isProd && !MEDIA_SERVICE_SECRET) {
    console.error("MEDIA_SERVICE_SECRET is not configured.");
    return GENERIC_FORBIDDEN;
  }

  if (isProd) {
    // Verify HMAC signature
    const signature = req.headers.get("x-service-signature") || "";
    const timestamp = req.headers.get("x-service-timestamp") || "";
    const nonce = req.headers.get("x-service-nonce") || "";

    if (!signature || !timestamp || !nonce) {
      return GENERIC_FORBIDDEN;
    }

    // Clock skew check
    const tsMs = parseInt(timestamp, 10);
    if (isNaN(tsMs) || Math.abs(Date.now() - tsMs) > NONCE_WINDOW_MS) {
      return GENERIC_FORBIDDEN;
    }

    // Nonce replay check
    cleanExpiredNonces();
    if (usedNonces.has(nonce)) {
      return GENERIC_FORBIDDEN;
    }

    // Read body for digest
    const rawBody = await req.text();
    const bodyDigest = crypto.createHash("sha256").update(rawBody).digest("hex");

    const isValid = verifyServiceSignature({
      signature,
      method: "POST",
      path: req.nextUrl.pathname,
      bodyDigest,
      timestamp,
      nonce,
    });

    if (!isValid) {
      return GENERIC_FORBIDDEN;
    }

    // Record nonce
    usedNonces.set(nonce, Date.now() + NONCE_EXPIRY_MS);

    // Parse body
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return GENERIC_FORBIDDEN;
    }

    return handleAuthorization(body);
  } else {
    // Development: skip HMAC, parse body directly
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return GENERIC_FORBIDDEN;
    }
    return handleAuthorization(body);
  }
}

async function handleAuthorization(body: Record<string, unknown>) {
  const rawToken = body.token;
  const method = body.method;

  if (typeof rawToken !== "string" || rawToken.length < 10) {
    return GENERIC_FORBIDDEN;
  }

  if (method !== "GET" && method !== "HEAD") {
    return GENERIC_FORBIDDEN;
  }

  try {
    const result = await verifyMediaGrant({
      rawToken,
      method: method as "GET" | "HEAD",
    });

    // Return objectKey and metadata for the gateway to use when streaming
    // Never return the token or any credentials
    return NextResponse.json(
      {
        objectKey: result.objectKey,
        contentType: result.contentType,
        bytes: result.bytes,
        disposition: result.disposition,
        // sha256 omitted — internal use only
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "private, no-store",
          "Access-Control-Allow-Origin": "null",
        },
      }
    );
  } catch {
    // Always generic 404 — never reveal grant details
    return GENERIC_FORBIDDEN;
  }
}

