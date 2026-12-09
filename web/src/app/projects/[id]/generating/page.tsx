import GeneratingVideosScreen from "@/components/GeneratingVideosScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Generating Videos — ReelFlow",
  description: "Live rendering status, stage tracker, and video synthesis pipeline.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function GeneratingPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/generating`);
  return <GeneratingVideosScreen projectId={id} />;
}
