import { NextRequest, NextResponse } from "next/server";
import { signUpUser } from "@/lib/auth";
import { domainErrorResponse, setSessionCookie } from "@/lib/api-utils";
import crypto from "node:crypto";

export async function POST(req: NextRequest) {
  const requestId = "req_" + crypto.randomBytes(8).toString("hex");

  try {
    const body = await req.json().catch(() => ({}));
    const { fullName, email, password, confirmPassword } = body;

    if (confirmPassword !== undefined && password !== confirmPassword) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "Passwords do not match." },
        requestId
      );
    }

    const { sessionView, token } = await signUpUser({
      fullName,
      email,
      password,
    });

    const response = NextResponse.json(sessionView, { status: 201 });
    setSessionCookie(response, token);

    return response;
  } catch (err: unknown) {
    return domainErrorResponse(err, requestId);
  }
}
