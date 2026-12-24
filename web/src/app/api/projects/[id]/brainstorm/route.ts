import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, domainErrorResponse } from "@/lib/api-utils";
import { getDb } from "@/lib/mongodb";
import { generateId } from "@/lib/auth";
import type { ProjectDoc } from "@/lib/projects";

export interface BrainstormSuggestion {
  id: string;
  domain: string;
  title: string;
  angle: string;
  takeaway: string;
  fullTopic: string;
  durationSeconds: number;
}

/**
 * Intelligent domain fallback when Gemini API is rate-limited or unreachable
 */
function generateFallbackSuggestions(query: string): BrainstormSuggestion[] {
  const q = query.trim();
  const lower = q.toLowerCase();

  if (lower.includes("quantum") || lower.includes("physics")) {
    return [
      {
        id: "sug_1",
        domain: "Quantum Physics · 75s",
        title: "Quantum Entanglement & Teleportation",
        angle: "Spooky action at a distance and Bell state measurements",
        takeaway: "State transfer occurs instantaneously without moving physical matter.",
        fullTopic: "How quantum entanglement enables quantum teleportation of qubit states across space using entangled photon pairs.",
        durationSeconds: 75,
      },
      {
        id: "sug_2",
        domain: "Optics · 60s",
        title: "Wave-Particle Duality in Double Slit",
        angle: "Observer effect and interference patterns",
        takeaway: "Individual particles create interference waves until measured.",
        fullTopic: "The double-slit experiment: how electrons behave as both particles and probability waves when observed.",
        durationSeconds: 60,
      },
      {
        id: "sug_3",
        domain: "Astrophysics · 85s",
        title: "Hawking Radiation & Black Hole Decay",
        angle: "Quantum fluctuations at the event horizon",
        takeaway: "Virtual particle pair separation causes black holes to slowly evaporate.",
        fullTopic: "Why black holes aren't completely black: how quantum vacuum fluctuations at the event horizon produce Hawking radiation.",
        durationSeconds: 85,
      },
    ];
  }

  if (lower.includes("bio") || lower.includes("cell") || lower.includes("immune") || lower.includes("heart")) {
    return [
      {
        id: "sug_1",
        domain: "Immunology · 75s",
        title: "How T-Cells Hunt Viruses",
        angle: "MHC presentation and targeted cytotoxicity",
        takeaway: "Cellular security scans internal protein fragments to destroy infected cells.",
        fullTopic: "How cytotoxic T-cells recognize viral peptides presented on MHC-1 molecules and trigger apoptosis.",
        durationSeconds: 75,
      },
      {
        id: "sug_2",
        domain: "Biochemistry · 60s",
        title: "ATP Synthase: The Cellular Motor",
        angle: "Proton gradient rotary mechanics",
        takeaway: "Mitochondria convert electrochemical flow into mechanical rotation to synthesize ATP.",
        fullTopic: "The molecular turbine of life: how ATP synthase rotates using proton gradients to generate cellular energy.",
        durationSeconds: 60,
      },
      {
        id: "sug_3",
        domain: "Physiology · 70s",
        title: "The Cardiac Conduction System",
        angle: "SA node electrical propagation",
        takeaway: "Coordinated depolarization creates the rhythmic synchronized heartbeat.",
        fullTopic: "How electrical impulses from the sinoatrial node travel through the bundle of His to coordinate heart ventricles.",
        durationSeconds: 70,
      },
    ];
  }

  return [
    {
      id: "sug_1",
      domain: `${q ? q.slice(0, 18) : "Science"} · 75s`,
      title: `${q ? `Mechanism of ${q}` : "Why leaves change color"}`,
      angle: "Underlying physical and chemical mechanisms explained step-by-step",
      takeaway: "Core principles broken down into simple, intuitive visual steps.",
      fullTopic: `${q ? `A clear educational explanation of ${q}: exploring the underlying mechanisms, key components, and practical real-world significance.` : "Why leaves change color: chlorophyll breakdown, carotenoids, and seasonal anthocyanin adaptation in deciduous trees."}`,
      durationSeconds: 75,
    },
    {
      id: "sug_2",
      domain: `${q ? q.slice(0, 18) : "Economics"} · 60s`,
      title: `${q ? `The Core Intuition of ${q}` : "How compound interest grows"}`,
      angle: "Intuitive analogy and dynamic visual comparison",
      takeaway: "Clear mental models replace complex memorization.",
      fullTopic: `${q ? `Understanding ${q} through visual intuition: why it matters, how it behaves, and common misconceptions beginners have.` : "How compound interest grows: visualizing exponential acceleration over 20-30 year horizons using tangible principal-to-dividend curves."}`,
      durationSeconds: 60,
    },
    {
      id: "sug_3",
      domain: `${q ? q.slice(0, 18) : "Geology"} · 90s`,
      title: `${q ? `Deep Dive: Inside ${q}` : "What causes earthquakes"}`,
      angle: "System-level interactions and structural flows",
      takeaway: "How interconnected parts produce observable phenomena.",
      fullTopic: `${q ? `Step-by-step breakdown of ${q}: examining the fundamental forces, internal cycles, and observable results in action.` : "What causes earthquakes: tectonic plate slip, hypocenters, and seismic P/S wave propagation with anatomical earth diagrams."}`,
      durationSeconds: 90,
    },
  ];
}

/**
 * Call Gemini Flash model for creative educational suggestions
 */
async function callGeminiBrainstorm(prompt: string): Promise<BrainstormSuggestion[] | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "mock-gemini-key") return null;

  const { fetchGeminiGenerateContent } = await import("@/lib/gemini");

  const systemInstructions =
    "You are an expert educational video director for ReelFlow, producing 60-90 second vertical explainers with filmic clarity. " +
    "Given the user's topic query, generate 3 distinct, specific, high-interest educational video topics. " +
    "Focus on concrete mechanisms rather than broad historical overviews. " +
    "Respond ONLY with a valid JSON array matching this exact format, with no markdown code blocks:\n" +
    JSON.stringify([
      {
        id: "sug_1",
        domain: "Physics · 75s",
        title: "Short Compelling Title (under 35 chars)",
        angle: "Specific angle or mechanism (under 50 chars)",
        takeaway: "Key takeaway lesson (under 75 chars)",
        fullTopic: "A complete 1-2 sentence topic ready to paste directly into the script generator.",
        durationSeconds: 75,
      },
    ]);

  try {
    const res = await fetchGeminiGenerateContent({
      label: "brainstorm",
      apiKey,
      defaultModel: "gemini-3.5-flash-lite",
      primaryTimeoutMs: 5500,
      fallbackTimeoutMs: 7500,
      request: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: `${systemInstructions}\n\nUser Query: "${prompt}"` }],
          },
        ],
        generationConfig: {
          temperature: 0.7,
          responseMimeType: "application/json",
        },
        }),
      },
    });

    if (!res) return null;

    const data = await res.json();
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!rawText) return null;

    // Clean potential markdown wrap
    const cleaned = rawText.replace(/^```json\s*/, "").replace(/\s*```$/, "").trim();
    const parsed = JSON.parse(cleaned);

    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.slice(0, 4).map((item, idx) => ({
        id: `sug_${idx + 1}`,
        domain: String(item.domain || "Explainer · 75s"),
        title: String(item.title || "Educational Concept"),
        angle: String(item.angle || "Fundamental mechanism"),
        takeaway: String(item.takeaway || "Clear conceptual understanding"),
        fullTopic: String(item.fullTopic || item.title || prompt),
        durationSeconds: Number(item.durationSeconds) || 75,
      }));
    }
  } catch (err) {
    console.warn("Notice: Gemini brainstorm fallback engaged gracefully:", err);
  }

  return null;
}

/**
 * S02 — POST /api/projects/:id/brainstorm
 * Generate educational video topic suggestions via Gemini AI.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { session, requestId } = auth;

  try {
    const { id: projectId } = await params;
    const body = await req.json().catch(() => ({}));

    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "prompt is required." },
        requestId
      );
    }

    if ([...prompt].length > 2000) {
      return domainErrorResponse(
        { status: 422, code: "VALIDATION_FAILED", message: "prompt must be 2,000 characters or fewer." },
        requestId
      );
    }

    const db = await getDb();
    const project = await db.collection<ProjectDoc>("projects").findOne({
      _id: projectId,
      ownerId: session.user.id,
      deletedAt: null,
    });

    if (!project) {
      return domainErrorResponse(
        { status: 404, code: "NOT_FOUND", message: "Project not found." },
        requestId
      );
    }

    // Call Gemini with intelligent fallback
    let suggestions = await callGeminiBrainstorm(prompt);
    if (!suggestions || suggestions.length === 0) {
      suggestions = generateFallbackSuggestions(prompt);
    }

    // Persist brainstorm job in jobs collection as per DB specification
    const jobId = generateId("job");
    const now = new Date();

    await db.collection<{ _id: string; [key: string]: unknown }>("jobs").insertOne({
      _id: jobId,
      schemaVersion: 1,
      ownerId: session.user.id,
      projectId,
      type: "brainstorm",
      state: "succeeded",
      stage: "finalize",
      revision: 1,
      attempt: 1,
      progress: { completedScenes: null, totalScenes: null, renderPercent: null },
      result: { kind: "ideas", suggestions },
      error: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: now,
    }).catch(() => {});

    return NextResponse.json(
      {
        data: {
          jobId,
          suggestions,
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
