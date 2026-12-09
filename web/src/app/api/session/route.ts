import { NextRequest, NextResponse } from "next/server";
import { validateSession, SESSION_COOKIE_NAME } from "@/lib/auth";
import crypto from "node:crypto";

export async function GET(req: NextRequest) {
  const requestId = "req_" + crypto.randomBytes(8).toString("hex");

  const tokenCookie = req.cookies.get(SESSION_COOKIE_NAME);
  const authHeader = req.headers.get("authorization");
  const token = tokenCookie?.value || (authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : "");

  if (!token) {
    return NextResponse.json(
      {
        error: {
          code: "UNAUTHENTICATED",
          message: "No active session found. Please sign in.",
          requestId,
          retryable: false,
        },
      },
      { status: 401 }
    );
  }

  const sessionView = await validateSession(token);
  if (!sessionView) {
    return NextResponse.json(
      {
        error: {
          code: "SESSION_EXPIRED",
          message: "Session has expired or access was revoked. Please sign in again.",
          requestId,
          retryable: false,
        },
      },
      { status: 401 }
    );
  }

  return NextResponse.json(sessionView, {
    status: 200,
    headers: {
      "Cache-Control": "private, no-store",
    },
  });
}
