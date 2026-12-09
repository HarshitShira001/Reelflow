import AuthScreen from "@/components/AuthScreen";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Create Account — ReelFlow",
  description: "Create your ReelFlow account to start making educational explainer videos.",
};

export default function SignUpPage() {
  return <AuthScreen initialMode="create" />;
}
