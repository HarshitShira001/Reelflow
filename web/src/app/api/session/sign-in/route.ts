import { NextRequest, NextResponse } from "next/server";
import {
  signInUser,
  normalizeEmail,
  checkRateLimit,
  recordFailedAttempt,
  clearFailedAttempts,
} from "@/lib/auth";
import { domainErrorResponse, setSessionCookie } from "@/lib/api-utils";
import crypto from "node:crypto";

const WINDOW_15_MIN_MS = 15 * 60 * 1000;
const MAX_FAILED_PER_EMAIL = 5;
const MAX_FAILED_PER_IP = 30;

export async function POST(req: NextRequest) {
  const requestId = "req_" + crypto.randomBytes(8).toString("hex");

  try {
    const body = await req.json().catch(() => ({}));
    const { email, password } = body;
    const normalized = normalizeEmail(email || "");

    const forwarded = req.headers.get("x-forwarded-for");
    const ip =
      req.headers.get("cf-connecting-ip")?.trim() ||
      req.headers.get("x-real-ip")?.trim() ||
      (forwarded ? forwarded.split(",")[0].trim() : "") ||
      "unknown";

    // 1. Check IP rate limit (30 failed attempts per 15 min)
    const ipCheck = await checkRateLimit({
      subject: `ip:${ip}`,
      action: "sign_in_ip",
      maxAttempts: MAX_FAILED_PER_IP,
      windowMs: WINDOW_15_MIN_MS,
    });
    if (!ipCheck.allowed) {
      return NextResponse.json(
        {
          error: {
            code: "TOO_MANY_REQUESTS",
            message: "Too many failed sign-in attempts from this network. Please try again later.",
            requestId,
            retryable: true,
            retryAfter: ipCheck.retryAfterSeconds,
          },
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(ipCheck.retryAfterSeconds),
          },
        }
      );
    }

    // 2. Check normalized email rate limit (5 failed attempts per 15 min)
    if (normalized) {
      const emailCheck = await checkRateLimit({
        subject: `email:${normalized}`,
        action: "sign_in_email",
        maxAttempts: MAX_FAILED_PER_EMAIL,
        windowMs: WINDOW_15_MIN_MS,
      });
      if (!emailCheck.allowed) {
        return NextResponse.json(
          {
            error: {
              code: "TOO_MANY_REQUESTS",
              message: "Too many failed sign-in attempts for this account. Please try again later.",
              requestId,
              retryable: true,
              retryAfter: emailCheck.retryAfterSeconds,
            },
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(emailCheck.retryAfterSeconds),
            },
          }
        );
      }
    }

    // 3. Attempt sign in
    let result;
    try {
      result = await signInUser({ email, password });
    } catch (authErr) {
      // Record failed attempts on failure
      if (normalized) {
        await recordFailedAttempt({
          subject: `email:${normalized}`,
          action: "sign_in_email",
          windowMs: WINDOW_15_MIN_MS,
        });
      }
      await recordFailedAttempt({
        subject: `ip:${ip}`,
        action: "sign_in_ip",
        windowMs: WINDOW_15_MIN_MS,
      });
      throw authErr;
    }

    // 4. On successful login, clear email failed count
    if (normalized) {
      await clearFailedAttempts({
        subject: `email:${normalized}`,
        action: "sign_in_email",
      });
    }

    const { sessionView, token } = result;
    const response = NextResponse.json(sessionView, { status: 200 });
    setSessionCookie(response, token);

    return response;
  } catch (err: unknown) {
    return domainErrorResponse(err, requestId);
  }
}
