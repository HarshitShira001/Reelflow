import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { validateSession, SESSION_COOKIE_NAME } from "./auth";

/**
 * Server-side auth guard for protected pages.
 * Call at the top of any server component page that requires authentication.
 * Redirects unauthenticated users to /sign-in with a return URL.
 * Redirects expired sessions to /sign-in?reason=expired.
 *
 * Usage:
 *   export default async function DashboardPage() {
 *     await requireAuth("/dashboard");
 *     return <DashboardScreen />;
 *   }
 */
export async function requireAuth(currentPath?: string): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    const query = new URLSearchParams();
    if (currentPath && currentPath !== "/" && currentPath !== "/dashboard") {
      query.set("from", currentPath);
    }
    const qs = query.toString();
    // redirect() throws internally — no code runs after it
    redirect(qs ? `/sign-in?${qs}` : "/sign-in");
  }

  try {
    const session = await validateSession(token);
    if (!session) {
      const query = new URLSearchParams({ reason: "expired" });
      if (currentPath && currentPath !== "/" && currentPath !== "/dashboard") {
        query.set("from", currentPath);
      }
      redirect(`/sign-in?${query.toString()}`);
    }
  } catch (err: unknown) {
    if (
      err &&
      typeof err === "object" &&
      "digest" in err &&
      typeof (err as { digest: unknown }).digest === "string" &&
      (err as { digest: string }).digest.startsWith("NEXT_REDIRECT")
    ) {
      throw err;
    }
    console.warn("requireAuth session validation notice:", err);
  }
}

/**
 * Server-side check: redirect authenticated users away from auth pages.
 * Call at the top of /sign-in and /sign-up pages.
 */
export async function redirectIfAuthenticated(
  destination: string = "/dashboard"
): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token) {
    redirect(destination);
  }
}
