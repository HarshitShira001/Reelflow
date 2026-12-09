import ForgotPasswordScreen from "@/components/ForgotPasswordScreen";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Access & Recovery — ReelFlow",
  description: "Account recovery and administrator support for ReelFlow.",
};

export default function ForgotPasswordPage() {
  return <ForgotPasswordScreen />;
}
