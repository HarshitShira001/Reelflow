import SignInScreen from "@/components/SignInScreen";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign In — ReelFlow",
  description: "Sign in to your private ReelFlow workspace and explainer engine.",
};

export default function SignInPage() {
  return <SignInScreen />;
}
