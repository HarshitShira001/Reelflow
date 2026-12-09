import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";

export interface VoiceView {
  preset: string;
  label: string;
  accent: string;
  description: string;
  tag: string;
  testOnly: boolean;
  duration: string;
  sampleUrl: string;
}

const VOICES_CATALOG: VoiceView[] = [
  {
    preset: "indian-english-male",
    label: "Arjun",
    accent: "Indian English · Male",
    description: "Warm, grounded, conversational tone ideal for STEM, history, and scientific explainers with natural pauses.",
    tag: "Docu-Warm",
    testOnly: false,
    duration: "0:08",
    sampleUrl: "/voices/indian-english-male.mp3",
  },
  {
    preset: "indian-english-female",
    label: "Priya",
    accent: "Indian English · Female",
    description: "Clear, engaging, articulate cadence tailored for conceptual lessons, mathematical proofs, and step-by-step guides.",
    tag: "Articulate",
    testOnly: false,
    duration: "0:10",
    sampleUrl: "/voices/indian-english-female.mp3",
  },
  {
    preset: "daniel-test",
    label: "Daniel",
    accent: "British English · Male",
    description: "Clear British voice utilized for end-to-end rendering and QA validation benchmarks.",
    tag: "Test Voice",
    testOnly: true,
    duration: "0:07",
    sampleUrl: "/voices/daniel-test.mp3",
  },
];

/**
 * P10 — GET /api/voices
 * Return available configured voice presets and sample URLs.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { requestId } = auth;

  try {
    return NextResponse.json(
      {
        data: {
          voices: VOICES_CATALOG,
          defaultPreset: "indian-english-male",
        },
        meta: { requestId },
      },
      {
        status: 200,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  } catch (err) {
    return domainErrorResponse(err, requestId);
  }
}
