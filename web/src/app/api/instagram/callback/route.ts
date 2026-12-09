import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, getPublicOrigin } from "@/lib/api-utils";
import { handleInstagramOAuthCallback } from "@/lib/instagram";

/**
 * I02 GET /api/instagram/callback
 * Secure OAuth 2.0 callback endpoint.
 * Validates session-bound single-use state, exchanges code for long-lived credentials,
 * verifies Creator/Business eligibility, and issues 303 redirect to server-generated relative return route.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  const searchParams = req.nextUrl.searchParams;

  const code = searchParams.get("code") || undefined;
  const state = searchParams.get("state") || undefined;
  const error = searchParams.get("error") || undefined;
  const errorReason = searchParams.get("error_reason") || undefined;
  const errorDescription = searchParams.get("error_description") || undefined;

  const publicOrigin = getPublicOrigin(req);

  // If user session lost or unauthenticated, redirect to sign-in with return hint
  if (!auth.ok) {
    const signInUrl = new URL("/sign-in", publicOrigin);
    signInUrl.searchParams.set("returnTo", "/settings/integrations");
    return NextResponse.redirect(signInUrl, { status: 303 });
  }

  const { session, token } = auth;

  const result = await handleInstagramOAuthCallback({
    code,
    state,
    error,
    errorReason,
    errorDescription,
    sessionToken: token,
    ownerId: session.user.id,
    redirectOrigin: publicOrigin,
  });

  // Determine base return destination (project export or personal settings integrations)
  const basePath = result.returnProjectId
    ? `/projects/${result.returnProjectId}/export`
    : "/settings/integrations";

  const returnUrl = new URL(basePath, publicOrigin);
  returnUrl.searchParams.set("status", result.outcome);

  if (result.account?.username) {
    returnUrl.searchParams.set("username", result.account.username);
  }
  if (result.account?.account_type) {
    returnUrl.searchParams.set("account_type", result.account.account_type);
  }

  return NextResponse.redirect(returnUrl, {
    status: 303,
    headers: {
      "Cache-Control": "private, no-store",
    },
  });
}

