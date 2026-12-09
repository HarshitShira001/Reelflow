import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

export const SESSION_COOKIE_NAME = "session_token";

/**
 * Public routes that do not require authentication.
 */
const PUBLIC_PREFIXES = [
  "/sign-in",
  "/sign-up",
  "/forgot-password",
  "/api/session",
  "/api/media",
  "/api/internal",
  "/api/inngest",
  "/api/capabilities",
  "/api/health",
  "/api/instagram/callback",
  "/favicon.ico",
];

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // 1. Allow static files, Next.js internal chunks, and images
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api/session/sign-in") ||
    pathname.startsWith("/api/session/sign-up") ||
    pathname.startsWith("/api/session/sign-out") ||
    pathname.includes(".")
  ) {
    return NextResponse.next();
  }

  const isPublic =
    pathname === "/" ||
    PUBLIC_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
    );

  const tokenCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  // 2. Protect private routes: Inaccessible anonymously
  if (!isPublic && !tokenCookie) {
    // If it's an API route, return 401 unauthenticated response
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "No active session found. Please sign in.",
            retryable: false,
          },
        },
        {
          status: 401,
          headers: { "Cache-Control": "private, no-store" },
        }
      );
    }

    // For page routes: redirect to /sign-in with return destination
    const signInUrl = new URL("/sign-in", request.url);
    const returnPath = pathname + search;
    if (returnPath && returnPath !== "/" && returnPath !== "/dashboard") {
      signInUrl.searchParams.set("from", returnPath);
    }
    return NextResponse.redirect(signInUrl);
  }

  // 3. If authenticated user visits auth pages (/sign-in, /sign-up), redirect to dashboard
  if ((pathname === "/sign-in" || pathname === "/sign-up") && tokenCookie) {
    const isExplicitSignOut = request.nextUrl.searchParams.get("action") === "sign-out";
    const isExpired = request.nextUrl.searchParams.get("reason") === "expired";
    if (isExplicitSignOut || isExpired) {
      const response = NextResponse.next();
      response.cookies.set({
        name: SESSION_COOKIE_NAME,
        value: "",
        maxAge: 0,
        path: "/",
      });
      return response;
    }
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     */
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
