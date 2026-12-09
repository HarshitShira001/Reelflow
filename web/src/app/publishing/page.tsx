import PublishingStatusScreen from "@/components/PublishingStatusScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Publishing Status & Management — ReelFlow",
  description: "Monitor scheduled reels, active publishing jobs, and delivery metrics.",
};

export default async function PublishingPage() {
  await requireAuth("/publishing");
  return <PublishingStatusScreen />;
}
