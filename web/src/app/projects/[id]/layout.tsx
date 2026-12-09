// Each project page calls requireAuth() and fetches data client-side;
// the layout wrapper itself has no dynamic content, so we don't force
// all segments to bypass the Next.js cache.
export default function ProjectLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

