import IdeaBrainstormingScreen from "@/components/IdeaBrainstormingScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Idea & Brainstorming — ReelFlow",
  description: "Formulate your concept, select target audience, and draft your explainer script.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function IdeaPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/idea`);
  return <IdeaBrainstormingScreen projectId={id} />;
}
