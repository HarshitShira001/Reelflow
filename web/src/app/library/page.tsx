import LibraryScreen from "@/components/LibraryScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Library States — ReelFlow",
  description: "Browse narrator voice models, audio tracks, and studio media assets.",
};

export default async function LibraryPage() {
  await requireAuth("/library");
  return <LibraryScreen />;
}
