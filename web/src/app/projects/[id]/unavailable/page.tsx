import ProjectUnavailableScreen from "@/components/ProjectUnavailableScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Project Unavailable — ReelFlow",
  description: "Deleted project or invalid identifier in workspace.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function UnavailablePage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/unavailable`);
  return <ProjectUnavailableScreen projectId={id} />;
}
