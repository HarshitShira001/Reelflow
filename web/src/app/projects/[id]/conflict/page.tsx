import PlanningRecoveryScreen from "@/components/PlanningRecoveryScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Planning & Saving Recovery — ReelFlow",
  description: "Resolve revision conflicts between local edits and server updates.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ConflictRecoveryPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/conflict`);
  return <PlanningRecoveryScreen projectId={id} />;
}
