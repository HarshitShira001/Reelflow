import PersonalSettingsScreen from "@/components/PersonalSettingsScreen";
import { requireAuth } from "@/lib/require-auth";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Personal Settings — ReelFlow",
  description: "User profile, default voice model, timezone, and studio theme preferences.",
};

export default async function SettingsPage() {
  await requireAuth("/settings");
  return <PersonalSettingsScreen />;
}
