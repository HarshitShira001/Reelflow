import InstagramConnectionScreen from "@/components/InstagramConnectionScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Instagram Connection — ReelFlow",
  description: "Instagram OAuth / Graph API account connection and permission verification.",
};

export default async function IntegrationsPage() {
  await requireAuth("/settings/integrations");
  return <InstagramConnectionScreen />;
}
