import StoryboardReviewScreen from "@/components/StoryboardReviewScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Storyboard Review — ReelFlow",
  description: "Review and refine scenes, durations, narration text, and visual generation prompts.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function StoryboardPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/storyboard`);
  return <StoryboardReviewScreen projectId={id} />;
}
