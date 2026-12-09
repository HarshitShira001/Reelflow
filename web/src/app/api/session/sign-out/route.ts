import { NextRequest, NextResponse } from "next/server";
import { signOutUser, SESSION_COOKIE_NAME } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (process.env.NODE_ENV === "production" && !origin) {
    return NextResponse.json(
      { error: { code: "ORIGIN_REQUIRED", message: "Origin header is required." } },
      { status: 400 }
    );
  }

  const tokenCookie = req.cookies.get(SESSION_COOKIE_NAME);
  const authHeader = req.headers.get("authorization");
  const token = tokenCookie?.value || (authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : "");

  if (token) {
    await signOutUser(token);
  }

  const response = new NextResponse(null, { status: 204 });
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  return response;
}
