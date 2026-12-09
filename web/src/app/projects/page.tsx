import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/require-auth";

export default async function ProjectsPage() {
  await requireAuth("/projects");
  redirect("/dashboard");
}
