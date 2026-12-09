import GenerationErrorScreen from "@/components/GenerationErrorScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Generation Recovery — ReelFlow",
  description: "Diagnose rendering failures, review traceback logs, and trigger fallback GPU rendering.",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ErrorRecoveryPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}/error`);
  return <GenerationErrorScreen projectId={id} />;
}
