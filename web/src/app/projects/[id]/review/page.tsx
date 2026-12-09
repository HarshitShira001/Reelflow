import VideoReviewCaptionsScreen from "@/components/VideoReviewCaptionsScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Video Review & Captions — ReelFlow",
  description: "Educational explainer video preview and synchronized caption editor.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ReviewPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/review`);
  return <VideoReviewCaptionsScreen projectId={id} />;
}
