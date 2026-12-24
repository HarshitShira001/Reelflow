import crypto from "node:crypto";
import { getDb } from "./mongodb";
import {
  PlanV2,
  SceneV2,
  StoryboardDoc,
  StoryboardView,
  computePlanContentHash,
  computeStoryHash,
  estimatePlanDuration,
  validatePlanV2,
  repairPlan,
  storyboardDocToView,
} from "./storyboards";
import {
  DraftDoc,
  ProjectDoc,
} from "./projects";
import { generateId } from "./auth";

// ============================================================================
// Types & Document Interfaces (DB Section 5.2, 5.3, 5.4)
// ============================================================================

export interface MessageDoc {
  _id: string;
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  conversationId: string;
  sequence: number;
  role: "user" | "assistant";
  text: string;
  sourceStoryboardId: string | null;
  sourceVideoId: string | null;
  jobId: string | null;
  messageKey: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MessageView {
  id: string;
  conversationId: string;
  sequence: number;
  role: "user" | "assistant";
  text: string;
  sourceStoryboardId: string | null;
  sourceVideoId: string | null;
  jobId: string | null;
  createdAt: string;
}

export interface ApprovalDoc {
  _id: string;
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  kind: "story" | "video";
  subjectId: string;
  subjectHash: string;
  approvedBy: string;
  approvedAt: Date;
  inheritedFromApprovalId?: string | null;
  reason: "explicit" | "visual_inheritance" | "voice_change_confirmation";
  createdAt: Date;
  updatedAt: Date;
}

export interface ApprovalView {
  id: string;
  projectId: string;
  kind: "story" | "video";
  subjectId: string;
  subjectHash: string;
  approvedBy: string;
  approvedAt: string;
  reason: "explicit" | "visual_inheritance" | "voice_change_confirmation";
}

export {
  type JobDoc,
  type JobType,
  type JobState,
  type JobStage,
  type JobProgress,
  type JobError,
  type JobActions,
  jobDocToView,
  getJobById,
  cancelJob,
  retryJob,
} from "./jobs";
import {
  JobDoc,
  enqueueOutboxEvent,
  dispatchOutboxEvent,
  ensureJobAndOutboxIndexes,
} from "./jobs";
export {
  type VideoDoc,
  type VideoView,
  videoDocToView,
  getVideoById,
  listProjectVideos,
  regenerateVideo,
} from "./videos";
import { VideoDoc } from "./videos";

export function messageDocToView(doc: MessageDoc): MessageView {
  return {
    id: doc._id,
    conversationId: doc.conversationId,
    sequence: doc.sequence,
    role: doc.role,
    text: doc.text,
    sourceStoryboardId: doc.sourceStoryboardId,
    sourceVideoId: doc.sourceVideoId,
    jobId: doc.jobId,
    createdAt: doc.createdAt.toISOString(),
  };
}

// ============================================================================
// Semantic Diff Engine
// ============================================================================

export function diffPlans(
  oldPlan: PlanV2,
  newPlan: PlanV2,
  instruction?: string,
  targetSceneId?: string
): { changedSceneIds: string[]; changeSummary: string } {
  const changedSceneIds: string[] = [];
  const sceneDescriptions: string[] = [];

  const oldMap = new Map(oldPlan.scenes.map((s) => [s.id, s]));

  for (let i = 0; i < newPlan.scenes.length; i++) {
    const newScene = newPlan.scenes[i];
    const oldScene =
      oldMap.get(newScene.id) ||
      oldMap.get(newScene.id.replace(/-/g, "_")) ||
      oldMap.get(newScene.id.replace(/_/g, "-")) ||
      oldPlan.scenes[i];

    if (!oldScene) {
      changedSceneIds.push(newScene.id);
      sceneDescriptions.push(`Added scene ${i + 1} (${newScene.title})`);
      continue;
    }

    const narrationChanged = oldScene.narration.trim() !== newScene.narration.trim();
    const titleChanged = oldScene.title !== newScene.title;
    const visualChanged =
      oldScene.visual.component !== newScene.visual.component ||
      JSON.stringify(oldScene.visual.data) !== JSON.stringify(newScene.visual.data);
    const eventsChanged = JSON.stringify(oldScene.events) !== JSON.stringify(newScene.events);

    if (narrationChanged || titleChanged || visualChanged || eventsChanged) {
      changedSceneIds.push(newScene.id);
      const parts: string[] = [];
      if (narrationChanged) parts.push("refined narration");
      if (titleChanged) parts.push("updated title");
      if (visualChanged) parts.push("modified diagram visual");
      if (eventsChanged && !visualChanged) parts.push("adjusted animation cues");
      sceneDescriptions.push(`Scene ${i + 1}: ${parts.join(", ")}`);
    }
  }

  // Check for deleted scenes
  for (const oldScene of oldPlan.scenes) {
    if (!newPlan.scenes.some((s) => s.id === oldScene.id)) {
      changedSceneIds.push(oldScene.id);
      sceneDescriptions.push(`Removed scene (${oldScene.title})`);
    }
  }

  // If no scene difference detected but targetSceneId was explicitly provided
  if (changedSceneIds.length === 0 && targetSceneId) {
    changedSceneIds.push(targetSceneId);
    sceneDescriptions.push(`Refined targeted scene per user instruction`);
  }

  let changeSummary = "";
  if (sceneDescriptions.length > 0) {
    changeSummary = sceneDescriptions.join("; ");
  } else if (oldPlan.title !== newPlan.title) {
    changeSummary = `Updated plan title to "${newPlan.title}"`;
  } else {
    changeSummary = instruction
      ? `Applied revision: "${instruction.slice(0, 100)}"`
      : "Refined script phrasing and visual pacing.";
  }

  if (changeSummary.length > 2000) {
    changeSummary = changeSummary.slice(0, 1997) + "...";
  }

  return { changedSceneIds, changeSummary };
}

// ============================================================================
// S01 — List Project Conversation Messages
// ============================================================================

export async function listProjectMessages(params: {
  ownerId: string;
  projectId: string;
  conversationId?: string | null;
  limit?: number;
  cursor?: string | null;
}): Promise<{ messages: MessageView[]; page: { nextCursor: string | null; hasMore: boolean } }> {
  const { ownerId, projectId, conversationId, limit = 20, cursor } = params;
  const db = await getDb();

  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: projectId,
    ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  const convId = conversationId || project.conversationId;
  if (conversationId && conversationId !== project.conversationId) {
    throw { status: 404, code: "NOT_FOUND", message: "Conversation not found for this project." };
  }

  const query: Record<string, unknown> = {
    projectId,
    ownerId,
    conversationId: convId,
  };

  if (cursor) {
    const cursorSeq = parseInt(cursor, 10);
    if (!isNaN(cursorSeq)) {
      query.sequence = { $gt: cursorSeq };
    }
  }

  const safeLimit = Math.max(1, Math.min(50, limit));
  const docs = await db
    .collection<MessageDoc>("messages")
    .find(query)
    .sort({ sequence: 1, _id: 1 })
    .limit(safeLimit + 1)
    .toArray();

  const hasMore = docs.length > safeLimit;
  const items = hasMore ? docs.slice(0, safeLimit) : docs;
  const nextCursor = hasMore && items.length > 0 ? String(items[items.length - 1].sequence) : null;

  return {
    messages: items.map(messageDocToView),
    page: { nextCursor, hasMore },
  };
}

// ============================================================================
// S08 — Conversational Storyboard Revision Backend
// ============================================================================

export interface StoryboardRevisionResult {
  jobId: string;
  candidateStoryboardId: string;
  candidateVideoId?: string;
  resultKind: "storyboard" | "video";
  requiresStoryApproval: boolean;
  returnToStoryboard?: boolean;
  candidate?: StoryboardView;
  changedSceneIds: string[];
  changeSummary: string;
}

export async function createStoryboardRevision(params: {
  ownerId: string;
  projectId: string;
  source: {
    kind: "storyboard" | "video";
    id: string;
    hash: string;
  };
  expectedDraftRevision: number;
  instruction: string;
  sceneId?: string;
}): Promise<StoryboardRevisionResult> {
  const { ownerId, projectId, source, expectedDraftRevision, instruction, sceneId } = params;

  if (typeof instruction !== "string" || instruction.trim().length === 0 || instruction.length > 4000) {
    throw {
      status: 400,
      code: "VALIDATION_FAILED",
      message: "Instruction must be between 1 and 4000 characters.",
    };
  }

  if (!source || (source.kind !== "storyboard" && source.kind !== "video")) {
    throw {
      status: 422,
      code: "UNSUPPORTED_KIND",
      message: "source.kind must be 'storyboard' or 'video'.",
    };
  }

  const db = await getDb();
  const projects = db.collection<ProjectDoc>("projects");

  const project = await projects.findOne({
    _id: projectId,
    ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  if (project.activeJobId) {
    throw {
      status: 409,
      code: "PROJECT_BUSY",
      message: "Another generation or revision job is currently running on this project.",
    };
  }

  const draft = await db.collection<DraftDoc>("drafts").findOne({
    projectId,
    ownerId,
  });

  if (!draft) {
    throw { status: 404, code: "NOT_FOUND", message: "Draft not found." };
  }

  if (draft.revision !== expectedDraftRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "This draft changed in another tab.",
      details: {
        currentRevision: draft.revision,
        reloadUrl: `/api/projects/${projectId}/draft`,
      },
    };
  }

  let sourcePlan: PlanV2;
  let sourceVideo: VideoDoc | null = null;
  let sourceStoryboard: StoryboardDoc | null = null;

  if (source.kind === "storyboard") {
    sourceStoryboard = await db.collection<StoryboardDoc>("storyboards").findOne({
      _id: source.id,
      projectId,
      ownerId,
    });

    if (!sourceStoryboard) {
      throw { status: 404, code: "NOT_FOUND", message: "Source storyboard not found." };
    }

    const draftPlanHash = draft.editablePlan ? computePlanContentHash(draft.editablePlan) : null;
    const isHashValid =
      sourceStoryboard.contentHash === source.hash ||
      draft.contentHash === source.hash ||
      (draftPlanHash !== null && draftPlanHash === source.hash);

    if (!isHashValid) {
      throw {
        status: 409,
        code: "SOURCE_CHANGED",
        message: "The source storyboard content has changed since this revision was requested.",
      };
    }

    sourcePlan = draft.editablePlan && draft.editablePlan.scenes?.length > 0
      ? draft.editablePlan
      : sourceStoryboard.content;
  } else {
    sourceVideo = await db.collection<VideoDoc>("videos").findOne({
      _id: source.id,
      projectId,
      ownerId,
    });

    if (!sourceVideo) {
      throw { status: 404, code: "NOT_FOUND", message: "Source video not found." };
    }

    if (sourceVideo.renderSpecHash !== source.hash) {
      throw {
        status: 409,
        code: "SOURCE_CHANGED",
        message: "The source video render specification has changed since this revision was requested.",
      };
    }

    if (sourceVideo.storyboardId) {
      sourceStoryboard = await db.collection<StoryboardDoc>("storyboards").findOne({
        _id: sourceVideo.storyboardId,
        projectId,
        ownerId,
      });
    }

    if (sourceStoryboard?.content) {
      sourcePlan = sourceStoryboard.content;
    } else if (sourceVideo.renderSpec?.plan && typeof sourceVideo.renderSpec.plan === "object") {
      sourcePlan = sourceVideo.renderSpec.plan as PlanV2;
    } else if (draft.editablePlan) {
      sourcePlan = draft.editablePlan;
    } else {
      throw { status: 404, code: "NOT_FOUND", message: "Source storyboard plan not found." };
    }
  }

  if (sceneId) {
    const sceneExists = sourcePlan.scenes.some((s) => s.id === sceneId);
    if (!sceneExists) {
      throw {
        status: 422,
        code: "INVALID_SCENE",
        message: `Scene ID "${sceneId}" does not exist in the source.`,
      };
    }
  }

  const jobId = generateId("job");
  const userMsgId = generateId("msg");
  const asstMsgId = generateId("msg");
  const candidateStoryboardId = generateId("stb");
  const now = new Date();

  // Atomically claim project activeJobId slot
  const claim = await projects.updateOne(
    { _id: projectId, ownerId, activeJobId: null },
    { $set: { activeJobId: jobId, updatedAt: now } }
  );

  if (claim.matchedCount === 0) {
    throw {
      status: 409,
      code: "PROJECT_BUSY",
      message: "Another generation or revision job is currently running on this project.",
    };
  }

  // Atomically increment conversation sequence for user + assistant messages
  const conv = await db.collection<{ _id: string; ownerId: string; nextSequence?: number }>("conversations").findOneAndUpdate(
    { _id: project.conversationId, ownerId },
    { $inc: { nextSequence: 2 } },
    { returnDocument: "before" }
  );
  const userSeq = conv?.nextSequence ? Number(conv.nextSequence) : 1;
  const asstSeq = userSeq + 1;

  // Persist user message
  await db.collection<MessageDoc>("messages").insertOne({
    _id: userMsgId,
    schemaVersion: 1,
    ownerId,
    projectId,
    conversationId: project.conversationId,
    sequence: userSeq,
    role: "user",
    text: instruction.trim(),
    sourceStoryboardId: source.kind === "storyboard" ? source.id : null,
    sourceVideoId: source.kind === "video" ? source.id : null,
    jobId,
    messageKey: `user_rev_${jobId}`,
    createdAt: now,
    updatedAt: now,
  });

  // Create running job record
  await db.collection<JobDoc>("jobs").insertOne({
    _id: jobId,
    schemaVersion: 1,
    ownerId,
    projectId,
    type: source.kind === "video" ? "video" : "storyboard",
    state: "running",
    stage: "planning",
    revision: 1,
    attempt: 1,
    activeSlot: true,
    progress: { completedScenes: null, totalScenes: sourcePlan.scenes.length, renderPercent: null },
    result: null,
    error: null,
    actions: { cancel: false, retry: false, regenerate: false },
    createdAt: now,
    updatedAt: now,
  });

  try {
    // Generate revision using Gemini or domain fallback
    let revisedRawPlan: Record<string, unknown> | null = null;
    let providerName: "gemini" | "fallback" = "fallback";

    if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "mock-gemini-key") {
      try {
        const { fetchGeminiGenerateContent } = await import("@/lib/gemini");
        const prompt = `You are an educational video script revision assistant for ReelFlow.
The user wants to revise an existing educational explainer storyboard.
Target Audience: ${sourcePlan.audience || "Curious adult learners"}
Learning Objective: ${sourcePlan.learningObjective}
${sceneId ? `Target Scene to revise: "${sceneId}"` : "Target: revise whole storyboard or relevant scenes"}

User Instruction: "${instruction.trim()}"

Current Storyboard JSON:
${JSON.stringify(sourcePlan, null, 2)}

Requirements:
- Preserve schemaVersion: 2, language: "en", voicePreset: "${sourcePlan.voicePreset}"
- If the user asks for more scenes or a specific scene count (e.g. 5, 6, 7 scenes), produce exactly that number of scenes (between 3 and 10).
- Total video duration should be calibrated for 50s to 1:30 min (50-90s) total. Total narration across scenes: 140-195 words (20-35 words per scene).
- Each scene must have: id, title, kicker, narration (plain text, 20-40 words), visual (component, version: 1, data), events (cue: { phrase, occurrence: 1, offsetMs: 0 }, action, targetId), sourceIds.
- visual.component can be: cinematic, flow, process, concept, stats, takeaway, comparison, diagram, chart, timeline.
- Every scene must include visual.data.searchQuery (2-4 visual keywords for background motion media).
- Event cues must be exact verbatim substrings in that scene's narration text.
- If targetSceneId was provided, focus edits on that scene while keeping story continuity.
- If the instruction is purely about visual styling, diagram elements, layout, labels, colors, or sizing, and does NOT request speech/script/narration changes, preserve all scene narration texts exactly as-is.
Return ONLY valid raw JSON matching PlanV2 schema. No markdown formatting, no code fences.`;

        const res = await fetchGeminiGenerateContent({
          label: "revision",
          defaultModel: "gemini-3.5-flash",
          primaryTimeoutMs: 18000,
          fallbackTimeoutMs: 22000,
          request: {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [
                {
                  role: "user",
                  parts: [{ text: prompt }],
                },
              ],
              generationConfig: {
                temperature: 0.3,
                maxOutputTokens: 4096,
                responseMimeType: "application/json",
              },
            }),
          },
        });

        if (res) {
          const json = await res.json();
          const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (rawText) {
            const cleanJson = rawText.replace(/^```json\s*/i, "").replace(/^```\s*/, "").replace(/\s*```$/, "").trim();
            revisedRawPlan = JSON.parse(cleanJson);
            providerName = "gemini";
          }
        }
      } catch (geminiErr) {
        console.warn("Gemini revision failed, falling back to deterministic revision engine:", geminiErr);
      }
    }

    if (!revisedRawPlan) {
      // Deterministic educational revision engine
      const fallbackPlan = JSON.parse(JSON.stringify(sourcePlan)) as PlanV2;
      const lowerInst = instruction.toLowerCase();

      // Check if user requested expanding/adding scenes (e.g. "create more scenes 6 to 7")
      const countMatch = lowerInst.match(/\b([4-9]|10)\b/);
      const isSceneCountRequest =
        (lowerInst.includes("more scenes") ||
          lowerInst.includes("add scene") ||
          lowerInst.includes("create") ||
          lowerInst.includes("expand") ||
          lowerInst.includes("scenes")) &&
        countMatch !== null;

      if (isSceneCountRequest && countMatch) {
        const targetCount = Math.min(10, Math.max(3, parseInt(countMatch[1], 10)));
        const currentCount = fallbackPlan.scenes.length;

        if (targetCount > currentCount) {
          const topic = sourcePlan.title || "this topic";
          for (let i = currentCount; i < targetCount; i++) {
            const sceneNum = i + 1;
            const newSceneId = `scene-${sceneNum}`;
            const isLast = sceneNum === targetCount;

            const newScene: SceneV2 = {
              id: newSceneId,
              title: isLast ? `Summary & Next Steps` : `Stage ${sceneNum}: Key Mechanism`,
              kicker: isLast ? "Takeaway" : `Step ${sceneNum}`,
              narration: isLast
                ? `To wrap up, understanding ${topic.toLowerCase()} gives us complete clarity on how each phase interconnects.`
                : `Next, the core process develops further as key factors interact to sustain continuous output.`,
              pronunciation: [],
              visual: {
                component: isLast ? "takeaway" : "cinematic",
                version: 1,
                data: {
                  searchQuery: `${topic} mechanism science technology`,
                  headline: isLast ? "Key Takeaway" : `Stage ${sceneNum}`,
                  labels: isLast ? ["Core Summary", topic] : undefined,
                },
              },
              events: [
                {
                  id: `evt-${sceneNum}-1`,
                  cue: { phrase: isLast ? "wrap" : "Next", occurrence: 1, offsetMs: 0 },
                  action: "reveal",
                  targetId: isLast ? "takeaway-card" : "cinematic-hero",
                  durationMs: 400,
                },
              ],
              sourceIds: [],
            };

            // Insert before the last takeaway scene if one exists, otherwise append
            if (fallbackPlan.scenes.length >= 2 && fallbackPlan.scenes[fallbackPlan.scenes.length - 1].visual.component === "takeaway" && !isLast) {
              fallbackPlan.scenes.splice(fallbackPlan.scenes.length - 1, 0, newScene);
            } else {
              fallbackPlan.scenes.push(newScene);
            }
          }
        }
      } else {
        const targetScene = sceneId
          ? fallbackPlan.scenes.find((s: SceneV2) => s.id === sceneId)
          : fallbackPlan.scenes[Math.min(1, fallbackPlan.scenes.length - 1)];

        if (targetScene) {
          const isVisualInstruction =
            (lowerInst.includes("visual") ||
              lowerInst.includes("diagram") ||
              lowerInst.includes("label") ||
              lowerInst.includes("color") ||
              lowerInst.includes("layout") ||
              lowerInst.includes("size") ||
              lowerInst.includes("larger") ||
              lowerInst.includes("smaller") ||
              lowerInst.includes("font") ||
              lowerInst.includes("style") ||
              lowerInst.includes("theme") ||
              lowerInst.includes("dark") ||
              lowerInst.includes("light") ||
              lowerInst.includes("ui") ||
              lowerInst.includes("border") ||
              lowerInst.includes("contrast") ||
              lowerInst.includes("icon") ||
              lowerInst.includes("illustration")) &&
            !lowerInst.includes("narration") &&
            !lowerInst.includes("script") &&
            !lowerInst.includes("audio") &&
            !lowerInst.includes("voice") &&
            !lowerInst.includes("spoken") &&
            !lowerInst.includes("say") &&
            !lowerInst.includes("speak") &&
            !lowerInst.includes("words") &&
            !lowerInst.includes("shorten") &&
            !lowerInst.includes("simplify") &&
            !lowerInst.includes("detail") &&
            !lowerInst.includes("explain");

          if (isVisualInstruction) {
            if (!targetScene.visual) {
              targetScene.visual = { component: "diagram", version: 1, data: {} };
            }
            if (!targetScene.visual.data) {
              targetScene.visual.data = {};
            }
            if (lowerInst.includes("label") || lowerInst.includes("size") || lowerInst.includes("larger")) {
              targetScene.visual.data.labelSize = "large";
              targetScene.visual.data.scale = 1.3;
            }
            if (lowerInst.includes("color") || lowerInst.includes("theme") || lowerInst.includes("contrast")) {
              targetScene.visual.data.theme = lowerInst.includes("dark") ? "dark" : "high-contrast";
            }
            targetScene.visual.data.layout = "expanded";
          } else if (lowerInst.includes("shorten") || lowerInst.includes("concise") || lowerInst.includes("punchier")) {
            const sentences = targetScene.narration.split(/(?<=[.!?])\s+/);
            if (sentences.length > 1) {
              targetScene.narration = sentences.slice(0, -1).join(" ") + " [pause 300ms]";
            } else {
              targetScene.narration = targetScene.narration.replace(/,\s+which\s+is\s+critical/gi, "");
            }
          } else if (lowerInst.includes("simplify") || lowerInst.includes("beginner") || lowerInst.includes("clear")) {
            targetScene.narration =
              `To make this simpler, imagine it like a cycle flowing naturally through each stage. ` +
              targetScene.narration +
              ` [pause 400ms]`;
            targetScene.kicker = "Simplified View";
          } else if (lowerInst.includes("detail") || lowerInst.includes("explain") || lowerInst.includes("more")) {
            targetScene.narration =
              targetScene.narration +
              ` In particular, each step ensures maximum efficiency as the reaction progresses. [pause 400ms]`;
          } else {
            targetScene.narration =
              targetScene.narration + ` As we observe, this fundamental balance drives the entire system. [pause 300ms]`;
          }

          if (targetScene.events && targetScene.events.length > 0) {
            const firstWord = targetScene.narration.trim().split(/\s+/)[0] || "To";
            targetScene.events[0].cue.phrase = firstWord;
          }
        }
      }

      revisedRawPlan = fallbackPlan as unknown as Record<string, unknown>;
    }

    // Repair and validate revised plan
    const repairedPlan = repairPlan(revisedRawPlan, {
      topic: sourcePlan.title,
      audience: sourcePlan.audience,
      voicePreset: sourcePlan.voicePreset,
    });

    // Preserve original scene IDs if only hyphens vs underscores differed
    for (let i = 0; i < repairedPlan.scenes.length; i++) {
      const orig = sourcePlan.scenes[i];
      if (orig && repairedPlan.scenes[i].id.replace(/-/g, "_") === orig.id.replace(/-/g, "_")) {
        repairedPlan.scenes[i].id = orig.id;
      }
    }

    const validation = validatePlanV2(repairedPlan);

    // Compute semantic diff
    const { changedSceneIds, changeSummary } = diffPlans(sourcePlan, repairedPlan, instruction, sceneId);

    const contentHash = computePlanContentHash(repairedPlan);
    const storyHash = computeStoryHash(repairedPlan);
    const estimatedDurationSeconds = estimatePlanDuration(repairedPlan);

    // Trusted semantic diff classification: detect whether narration/speech changed
    const oldMap = new Map(sourcePlan.scenes.map((s) => [s.id, s]));
    const hasSpokenChanges =
      repairedPlan.title.trim() !== sourcePlan.title.trim() ||
      repairedPlan.voicePreset !== sourcePlan.voicePreset ||
      repairedPlan.scenes.length !== sourcePlan.scenes.length ||
      repairedPlan.scenes.some((ns, idx) => {
        const os =
          oldMap.get(ns.id) ||
          oldMap.get(ns.id.replace(/-/g, "_")) ||
          oldMap.get(ns.id.replace(/_/g, "-")) ||
          sourcePlan.scenes[idx];
        if (!os) return true;
        if (os.narration.trim() !== ns.narration.trim()) return true;
        return false;
      });

    const isVisualOnlyVideoRevision = source.kind === "video" && !hasSpokenChanges;

    // Persist candidate storyboard document
    const candidateDoc: StoryboardDoc = {
      _id: candidateStoryboardId,
      schemaVersion: 1,
      ownerId,
      projectId,
      parentId: source.kind === "storyboard" ? source.id : (sourceVideo?.storyboardId || source.id),
      sourceDraftRevision: expectedDraftRevision,
      content: repairedPlan,
      contentHash,
      storyHash,
      canonicalizationVersion: 1,
      state: isVisualOnlyVideoRevision ? "approved" : "review_ready",
      estimatedDurationSeconds,
      changeSummary,
      changedSceneIds,
      warnings: validation.warnings,
      plannerConfig: {
        provider: providerName,
        model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
        promptVersion: "1.0",
      },
      createdByJobId: jobId,
      createdAt: now,
      updatedAt: now,
    };

    await db.collection<StoryboardDoc>("storyboards").insertOne(candidateDoc);

    // ── Branch A: Visual-only Video Revision ──────────────────────────────────
    // Inherits prior story approval, creates new VideoDoc with parentVideoId lineage, enqueues render
    if (isVisualOnlyVideoRevision) {
      const approvalId = generateId("app");
      const inheritedApproval: ApprovalDoc = {
        _id: approvalId,
        schemaVersion: 1,
        ownerId,
        projectId,
        kind: "story",
        subjectId: candidateStoryboardId,
        subjectHash: storyHash,
        approvedBy: ownerId,
        approvedAt: now,
        inheritedFromApprovalId: sourceVideo?.storyApprovalId || null,
        reason: "visual_inheritance",
        createdAt: now,
        updatedAt: now,
      };
      await db.collection<ApprovalDoc>("approvals").insertOne(inheritedApproval);

      const newVideoId = generateId("vid");
      const newRenderSpec = {
        ...(sourceVideo?.renderSpec || {}),
        storyboardId: candidateStoryboardId,
        storyHash,
        plan: repairedPlan,
        scenes: repairedPlan.scenes,
      };
      const newRenderSpecHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(newRenderSpec))
        .digest("hex");

      const newVideoDoc: VideoDoc = {
        _id: newVideoId,
        schemaVersion: 1,
        ownerId,
        projectId,
        storyboardId: candidateStoryboardId,
        storyApprovalId: approvalId,
        parentVideoId: sourceVideo!._id, // Previous video preserved; lineage recorded!
        renderSpec: newRenderSpec,
        renderSpecHash: newRenderSpecHash,
        state: "building",
        resolvedVoice: sourceVideo?.resolvedVoice ?? {
          preset: sourcePlan.voicePreset || "daniel",
          label: "Daniel (Educational)",
          accent: "Neutral",
          testOnly: false,
        },
        width: 1080,
        height: 1920,
        fps: 30,
        rendererBuildId: sourceVideo?.rendererBuildId || "build_v1",
        createdAt: now,
        updatedAt: now,
      };
      await db.collection<VideoDoc>("videos").insertOne(newVideoDoc);

      await db.collection<JobDoc>("jobs").updateOne(
        { _id: jobId, ownerId },
        {
          $set: {
            type: "video",
            state: "queued",
            stage: "compile", // speech audio is preserved / reused!
            activeSlot: true,
            progress: {
              completedScenes: 0,
              totalScenes: repairedPlan.scenes.length,
              renderPercent: null,
              overallPercent: 0,
              currentScene: null,
              currentSceneTitle: null,
              renderedFrames: null,
              totalFrames: null,
              statusDetail: "Queued for visual revision render...",
              stageStartedAt: { queued: now.toISOString() },
              stageDurationsMs: {},
            },
            result: {
              kind: "video",
              videoId: newVideoId,
              storyboardId: candidateStoryboardId,
              inheritedApprovalId: approvalId,
            },
            actions: { cancel: true, retry: false, regenerate: false },
            deadlineAt: new Date(now.getTime() + 15 * 60 * 1000),
            updatedAt: now,
          },
        }
      );

      await projects.updateOne(
        { _id: projectId, ownerId },
        {
          $set: {
            activeJobId: jobId,
            selectedVideoId: newVideoId,
            updatedAt: now,
          },
          $inc: { contentRevision: 1 },
        }
      );

      const asstText = `Visual changes applied: ${changeSummary}. Reusing spoken audio and rendering new video version.`;
      await db.collection<MessageDoc>("messages").insertOne({
        _id: asstMsgId,
        schemaVersion: 1,
        ownerId,
        projectId,
        conversationId: project.conversationId,
        sequence: asstSeq,
        role: "assistant",
        text: asstText,
        sourceStoryboardId: null,
        sourceVideoId: newVideoId,
        jobId,
        messageKey: `asst_rev_${jobId}`,
        createdAt: now,
        updatedAt: now,
      });

      await enqueueOutboxEvent({
        aggregateId: jobId,
        aggregateType: "job",
        eventType: "video.generation.requested",
        payload: {
          jobId,
          projectId,
          ownerId,
          videoId: newVideoId,
          renderSpecHash: newRenderSpecHash,
        },
      });

      return {
        jobId,
        candidateStoryboardId,
        candidateVideoId: newVideoId,
        resultKind: "video",
        requiresStoryApproval: false,
        returnToStoryboard: false,
        candidate: storyboardDocToView(candidateDoc),
        changedSceneIds,
        changeSummary,
      };
    }

    // ── Branch B/C: Storyboard Revision (from video spoken change or storyboard) ──
    const isVideoSource = source.kind === "video";
    const asstText = isVideoSource
      ? `I've updated the storyboard based on your request: ${changeSummary}. Because spoken audio was modified, please review and approve the storyboard before rerendering.`
      : changeSummary
        ? `I've updated the storyboard based on your request: ${changeSummary}`
        : `I've revised the storyboard according to your instructions.`;

    await db.collection<MessageDoc>("messages").insertOne({
      _id: asstMsgId,
      schemaVersion: 1,
      ownerId,
      projectId,
      conversationId: project.conversationId,
      sequence: asstSeq,
      role: "assistant",
      text: asstText,
      sourceStoryboardId: candidateStoryboardId,
      sourceVideoId: null,
      jobId,
      messageKey: `asst_rev_${jobId}`,
      createdAt: now,
      updatedAt: now,
    });

    await db.collection<JobDoc>("jobs").updateOne(
      { _id: jobId, ownerId },
      {
        $set: {
          type: "storyboard",
          state: "succeeded",
          stage: "planning",
          activeSlot: null,
          result: {
            kind: "storyboard",
            storyboardId: candidateStoryboardId,
            requiresApply: true,
            ...(isVideoSource ? { requiresStoryApproval: true, returnToStoryboard: true } : {}),
            changedSceneIds,
            changeSummary,
          },
          updatedAt: now,
          finishedAt: now,
        },
      }
    );

    // Release project slot
    await projects.updateOne(
      { _id: projectId, ownerId },
      { $set: { activeJobId: null, updatedAt: now } }
    );

    return {
      jobId,
      candidateStoryboardId,
      resultKind: "storyboard",
      requiresStoryApproval: true,
      returnToStoryboard: isVideoSource,
      candidate: storyboardDocToView(candidateDoc),
      changedSceneIds,
      changeSummary,
    };
  } catch (err) {
    // Release project slot on failure
    await projects.updateOne(
      { _id: projectId, ownerId, activeJobId: jobId },
      { $set: { activeJobId: null, updatedAt: new Date() } }
    );

    await db.collection<JobDoc>("jobs").updateOne(
      { _id: jobId, ownerId },
      {
        $set: {
          state: "failed",
          stage: "planning",
          activeSlot: null,
          error: {
            code: "REVISION_FAILED",
            message: err instanceof Error ? err.message : "Storyboard revision failed.",
            retryable: true,
          },
          updatedAt: new Date(),
          finishedAt: new Date(),
        },
      }
    );

    throw err;
  }
}

// ============================================================================
// G01 — Approve Storyboard & Enqueue Video Generation
// ============================================================================

export async function approveAndGenerateVideo(params: {
  ownerId: string;
  projectId: string;
  expectedDraftRevision: number;
  expectedContentHash: string;
  approve: boolean;
}): Promise<{
  jobId: string;
  videoId: string;
  approvalId: string;
  storyboardId: string;
}> {
  const { ownerId, projectId, expectedDraftRevision, expectedContentHash, approve } = params;

  if (approve !== true) {
    throw {
      status: 400,
      code: "VALIDATION_FAILED",
      message: "Explicit approval (approve: true) is required to start video generation.",
    };
  }

  const db = await getDb();
  const projects = db.collection<ProjectDoc>("projects");

  const project = await projects.findOne({
    _id: projectId,
    ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  if (project.activeJobId) {
    throw {
      status: 409,
      code: "PROJECT_BUSY",
      message: "Another generation or revision job is currently in progress on this project.",
    };
  }

  const draft = await db.collection<DraftDoc>("drafts").findOne({
    projectId,
    ownerId,
  });

  if (!draft) {
    throw { status: 404, code: "NOT_FOUND", message: "Draft not found." };
  }

  if (draft.revision !== expectedDraftRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "This draft changed in another tab.",
      details: {
        currentRevision: draft.revision,
        reloadUrl: `/api/projects/${projectId}/draft`,
      },
    };
  }

  if (draft.contentHash !== expectedContentHash) {
    throw {
      status: 409,
      code: "HASH_MISMATCH",
      message: "Draft content hash does not match expected hash. Reload the draft before approving.",
    };
  }

  if (!draft.editablePlan || !draft.editablePlan.scenes || draft.editablePlan.scenes.length < 3) {
    // editablePlan is missing — fall back to the current storyboard's content
    // (this happens when draft/apply was not called after storyboard generation)
    if (project.currentStoryboardId) {
      const fallbackStb = await db.collection<StoryboardDoc>("storyboards").findOne({
        _id: project.currentStoryboardId,
        projectId,
        ownerId,
      });
      if (fallbackStb?.content?.scenes && fallbackStb.content.scenes.length >= 3) {
        // Patch the draft's editablePlan with the storyboard content in-place
        await db.collection<DraftDoc>("drafts").updateOne(
          { projectId, ownerId },
          {
            $set: {
              editablePlan: fallbackStb.content as unknown as DraftDoc["editablePlan"],
              contentHash: computePlanContentHash(fallbackStb.content),
              sourceStoryboardId: fallbackStb._id,
              updatedAt: new Date(),
            },
          }
        );
        // Reload draft with the patched plan
        const refreshed = await db.collection<DraftDoc>("drafts").findOne({ projectId, ownerId });
        if (refreshed) {
          Object.assign(draft, refreshed);
        }
      }
    }
  }

  if (!draft.editablePlan || !draft.editablePlan.scenes || draft.editablePlan.scenes.length < 3) {
    throw {
      status: 422,
      code: "INVALID_DRAFT",
      message: "Draft plan must have at least 3 scenes to approve for generation.",
    };
  }

  // Validate semantic plan
  const validation = validatePlanV2(draft.editablePlan);
  if (!validation.valid) {
    throw {
      status: 422,
      code: "INVALID_DRAFT",
      message: `Draft plan failed semantic validation: ${validation.issues.map((e) => e.message).join("; ")}`,
      details: { errors: validation.issues },
    };
  }

  // Check voice preset
  const allowedVoices = ["indian-english-male", "indian-english-female", "arjun", "priya", "daniel", "daniel-test"];
  if (!allowedVoices.includes(draft.voicePreset)) {
    throw {
      status: 422,
      code: "VOICE_UNAVAILABLE",
      message: `Selected voice preset "${draft.voicePreset}" is not available.`,
    };
  }

  const now = new Date();
  const plan = draft.editablePlan;
  const contentHash = computePlanContentHash(plan);
  const storyHash = computeStoryHash(plan);
  const estimatedDurationSeconds = estimatePlanDuration(plan);

  // Find or create immutable approved storyboard record
  let storyboardDoc: StoryboardDoc | null = null;
  if (draft.sourceStoryboardId) {
    storyboardDoc = await db.collection<StoryboardDoc>("storyboards").findOne({
      _id: draft.sourceStoryboardId,
      projectId,
      ownerId,
      contentHash,
    });
  }

  let storyboardId: string;
  if (storyboardDoc) {
    storyboardId = storyboardDoc._id;
    await db.collection<StoryboardDoc>("storyboards").updateOne(
      { _id: storyboardId },
      { $set: { state: "approved", updatedAt: now } }
    );
  } else {
    storyboardId = generateId("stb");
    const newDoc: StoryboardDoc = {
      _id: storyboardId,
      schemaVersion: 1,
      ownerId,
      projectId,
      parentId: null,
      sourceDraftRevision: draft.revision,
      content: plan,
      contentHash,
      storyHash,
      canonicalizationVersion: 1,
      state: "approved",
      estimatedDurationSeconds,
      changeSummary: "Approved working draft for video generation",
      changedSceneIds: [],
      warnings: validation.warnings,
      plannerConfig: {
        provider: "gemini",
        model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
        promptVersion: "1.0",
      },
      createdByJobId: generateId("job"),
      createdAt: now,
      updatedAt: now,
    };
    await db.collection<StoryboardDoc>("storyboards").insertOne(newDoc);
    storyboardDoc = newDoc;
  }

  const approvalId = generateId("app");
  const videoId = generateId("vid");
  const jobId = generateId("job");

  // Create immutable ApprovalDoc
  const approvalDoc: ApprovalDoc = {
    _id: approvalId,
    schemaVersion: 1,
    ownerId,
    projectId,
    kind: "story",
    subjectId: storyboardId,
    subjectHash: storyHash,
    approvedBy: ownerId,
    approvedAt: now,
    reason: "explicit",
    createdAt: now,
    updatedAt: now,
  };
  await db.collection<ApprovalDoc>("approvals").insertOne(approvalDoc);

  // Construct renderSpec and renderSpecHash
  const renderSpec = {
    schemaVersion: 2,
    storyboardId,
    storyHash,
    voiceConfig: {
      preset: draft.voicePreset,
      label: draft.voicePreset === "daniel" ? "Daniel (Educational)" : draft.voicePreset,
      accent: "Neutral",
      provider: "elevenlabs",
      model: "eleven_multilingual_v2",
      testOnly: draft.voicePreset === "daniel" || draft.voicePreset === "daniel-test",
    },
    visualOverrides: [],
    captionOverrides: [],
    compilerVersion: "1.0",
    registryVersion: "1.0",
    rendererBuildId: "build_v1",
    fontVersion: "1.0",
  };
  const renderSpecHash = crypto.createHash("sha256").update(JSON.stringify(renderSpec)).digest("hex");

  // Create VideoDoc in videos collection
  const videoDoc: VideoDoc = {
    _id: videoId,
    schemaVersion: 1,
    ownerId,
    projectId,
    storyboardId,
    storyApprovalId: approvalId,
    renderSpec,
    renderSpecHash,
    state: "building",
    resolvedVoice: renderSpec.voiceConfig,
    width: 1080,
    height: 1920,
    fps: 30,
    rendererBuildId: "build_v1",
    createdAt: now,
    updatedAt: now,
  };
  await db.collection<VideoDoc>("videos").insertOne(videoDoc);

  await ensureJobAndOutboxIndexes(db);

  // Create generation job record in jobs collection
  const jobDoc: JobDoc = {
    _id: jobId,
    schemaVersion: 1,
    ownerId,
    projectId,
    type: "video",
    state: "queued",
    stage: "speech",
    revision: 1,
    attempt: 1,
    activeSlot: true,
    progress: {
      completedScenes: 0,
      totalScenes: plan.scenes.length,
      renderPercent: null,
      overallPercent: 0,
      currentScene: null,
      currentSceneTitle: null,
      renderedFrames: null,
      totalFrames: null,
      statusDetail: "Queued for video generation...",
      stageStartedAt: { queued: now.toISOString() },
      stageDurationsMs: {},
    },
    result: { kind: "video", videoId },
    error: null,
    actions: { cancel: true, retry: false, regenerate: false },
    deadlineAt: new Date(now.getTime() + 15 * 60 * 1000), // 15-minute SLA
    createdAt: now,
    updatedAt: now,
  };
  await db.collection<JobDoc>("jobs").insertOne(jobDoc);

  // Update project state atomically
  await projects.updateOne(
    { _id: projectId, ownerId },
    {
      $set: {
        activeJobId: jobId,
        currentStoryboardId: storyboardId,
        selectedVideoId: videoId,
        "flags.drafts": false,
        updatedAt: now,
      },
      $inc: { contentRevision: 1 },
    }
  );

  // Enqueue outbox event for durable Inngest workflow (System Design §8.1)
  const outboxDoc = await enqueueOutboxEvent({
    aggregateId: jobId,
    aggregateType: "job",
    eventType: "video.generation.requested",
    payload: {
      jobId,
      projectId,
      ownerId,
      attempt: 1,
    },
  });

  // Non-blocking immediate dispatch attempt (latency optimization per System Design §8.1)
  dispatchOutboxEvent(outboxDoc.eventId).catch((err) => {
    console.warn("Immediate outbox dispatch notice:", err?.message || err);
  });

  return {
    jobId,
    videoId,
    approvalId,
    storyboardId,
  };
}
