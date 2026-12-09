import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/require-auth";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ProjectIndexPage({ params }: PageProps) {
  const { id } = await params;
  await requireAuth(`/projects/${id}`);
  redirect(`/projects/${id}/generating`);
}
