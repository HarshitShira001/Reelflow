import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/require-auth";

export const dynamic = "force-dynamic";

export default async function CreatePage() {
  await requireAuth("/create");
  redirect("/projects/new/idea");
}
