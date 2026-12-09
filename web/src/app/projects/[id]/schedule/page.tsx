import ScheduleReviewScreen from "@/components/ScheduleReviewScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Schedule Review — ReelFlow",
  description: "Schedule Instagram Reels with date, time picker, and caption preview.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function SchedulePage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/schedule`);
  return <ScheduleReviewScreen projectId={id} />;
}
