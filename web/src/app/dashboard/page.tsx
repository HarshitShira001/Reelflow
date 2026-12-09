import DashboardScreen from "@/components/DashboardScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "My Videos (Dashboard) — ReelFlow",
  description: "Manage your educational video explainers, drafts, rendering jobs, and publications.",
};

export default async function DashboardPage() {
  await requireAuth("/dashboard");
  return <DashboardScreen />;
}
