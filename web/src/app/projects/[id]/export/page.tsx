import PublishExportScreen from "@/components/PublishExportScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Publish & Export — ReelFlow",
  description: "Export resolution selector, MP4 download, and social publishing launcher.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ExportPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/export`);
  return <PublishExportScreen projectId={id} />;
}
