/**
 * F15 — Caption service (V03, V04)
 *
 * Captions are derived synthetically from each scene's narration text since
 * we have no real speech-alignment pipeline. The service returns one caption
 * per scene whose span covers the full narration string, with word-offset
 * approximations for startFrame/endFrame.
 *
 * V04 PATCH overrides create a **new VideoDoc + job** (never in-place edits).
 * Previous video is retained per version lineage rules.
 */

import crypto from "node:crypto";
import { getDb } from "./mongodb";
import { generateId } from "./auth";
import { VideoDoc } from "./videos";
import { JobDoc, enqueueOutboxEvent, dispatchOutboxEvent, ensureJobAndOutboxIndexes } from "./jobs";
import { ProjectDoc } from "./projects";
import { ensureVideoIndexes } from "./videos";

// ============================================================================
// Types
// ============================================================================

export interface CaptionEntry {
  id: string;
  sourceStart: number;   // half-open Unicode code-point offset
  sourceEnd: number;     // exclusive
  text: string;          // display text (may differ from narration after override)
  startFrame: number;    // 30 fps local-scene frame
  endFrame: number;
}

export interface SceneCaptions {
  sceneId: string;
  speechFingerprint: string;
  captions: CaptionEntry[];
}

export interface CaptionsResponse {
  videoId: string;
  renderSpecHash: string;
  scenes: SceneCaptions[];
}

export interface CaptionOverride {
  sceneId: string;
  speechFingerprint: string;
  sourceStart: number;
  sourceEnd: number;
  displayText: string;
}

// ============================================================================
// Synthetic caption generation from renderSpec narration
// ============================================================================

function fingerprintNarration(narration: string): string {
  return crypto.createHash("sha256").update(narration ?? "").digest("hex").slice(0, 16);
}

/**
 * Derive synthetic captions from a renderSpec scene narration.
 * Splits narration into ~1 caption per ~12 words, assigns frame ranges
 * proportionally to total scene duration at 30fps.
 */
function deriveCaptions(
  sceneId: string,
  narration: string,
  sceneDurationSeconds: number,
): SceneCaptions {
  const fp = fingerprintNarration(narration);
  const text = (narration ?? "").trim();
  const totalFrames = Math.round(sceneDurationSeconds * 30);
  const codePoints = [...text]; // proper Unicode code-point array
  const totalCp = codePoints.length;

  if (!text) {
    return {
      sceneId,
      speechFingerprint: fp,
      captions: [
        {
          id: `cap_${sceneId}_0`,
          sourceStart: 0,
          sourceEnd: 0,
          text: "",
          startFrame: 0,
          endFrame: totalFrames,
        },
      ],
    };
  }

  // Split by sentence-ish boundaries (~12 words per chunk)
  const words = text.split(/\s+/);
  const chunkSize = Math.max(8, Math.ceil(words.length / Math.max(1, Math.ceil(words.length / 12))));
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += chunkSize) {
    chunks.push(words.slice(i, i + chunkSize).join(" "));
  }

  const captions: CaptionEntry[] = [];
  let cpOffset = 0;
  chunks.forEach((chunk, idx) => {
    const chunkCp = [...chunk].length;
    const srcStart = cpOffset;
    const srcEnd = cpOffset + chunkCp;
    const startFrame = Math.round((idx / chunks.length) * totalFrames);
    const endFrame = Math.round(((idx + 1) / chunks.length) * totalFrames);
    captions.push({
      id: `cap_${sceneId}_${idx}`,
      sourceStart: srcStart,
      sourceEnd: Math.min(srcEnd, totalCp),
      text: chunk,
      startFrame,
      endFrame: Math.min(endFrame, totalFrames),
    });
    cpOffset = srcEnd + 1; // +1 for the space between chunks
  });

  return { sceneId, speechFingerprint: fp, captions };
}

// ============================================================================
// V03 — GET /api/videos/:id/captions
// ============================================================================

export async function getVideoCaptions(params: {
  ownerId: string;
  videoId: string;
}): Promise<CaptionsResponse> {
  const { ownerId, videoId } = params;
  const db = await getDb();
  await ensureVideoIndexes(db);

  const video = await db.collection<VideoDoc>("videos").findOne({ _id: videoId, ownerId });
  if (!video) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  // V03: only allowed when video is ready_for_review or approved
  if (video.state !== "ready_for_review" && video.state !== "approved") {
    throw {
      status: 422,
      code: "VIDEO_NOT_READY",
      message: "Video is not yet ready for review. Wait for generation to complete.",
    };
  }

  // Verify project not tombstoned
  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: video.projectId,
    ownerId,
    deletedAt: null,
  });
  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  // Derive synthetic captions from renderSpec scenes
  const renderSpec = video.renderSpec as {
    scenes?: Array<Record<string, unknown>>;
    plan?: { scenes?: Array<Record<string, unknown>> };
    storyboardId?: string;
    captionOverrides?: Array<{ sceneId: string; sourceStart: number; sourceEnd: number; displayText: string }>;
  } | undefined;
  let scenes: Array<Record<string, unknown>> = Array.isArray(renderSpec?.scenes)
    ? renderSpec.scenes
    : Array.isArray(renderSpec?.plan?.scenes)
    ? renderSpec.plan.scenes
    : [];

  // If scenes are not embedded directly on renderSpec, load them from the storyboard
  if (scenes.length === 0 && (video.storyboardId || renderSpec?.storyboardId)) {
    const stbId = video.storyboardId || renderSpec?.storyboardId;
    const storyboard = await db.collection<{ _id: string; content?: { scenes?: Array<Record<string, unknown>> } }>("storyboards").findOne({ _id: stbId });
    if (storyboard?.content?.scenes && Array.isArray(storyboard.content.scenes)) {
      scenes = storyboard.content.scenes;
    }
  }

  const sceneDuration =
    typeof video.durationSeconds === "number" && scenes.length > 0
      ? video.durationSeconds / scenes.length
      : 10;

  const sceneCaptions: SceneCaptions[] = scenes.map((scene, idx: number) => {
    const sceneId = String(scene.id ?? scene.sceneId ?? `scene_${idx + 1}`);
    const narration = String(scene.narration ?? scene.voiceText ?? scene.scriptText ?? "");
    const dur = typeof scene.durationSeconds === "number" ? scene.durationSeconds : sceneDuration;
    return deriveCaptions(sceneId, narration, dur);
  });

  // If renderSpec has no scenes, return a single synthetic scene
  if (sceneCaptions.length === 0) {
    sceneCaptions.push(
      deriveCaptions("scene_1", "Video content", video.durationSeconds ?? 10)
    );
  }

  // Apply any stored caption overrides in renderSpec (F16 rerendered captions)
  if (Array.isArray(renderSpec?.captionOverrides)) {
    for (const ov of renderSpec.captionOverrides) {
      const sc = sceneCaptions.find((s) => s.sceneId === ov.sceneId);
      if (sc && Array.isArray(sc.captions)) {
        for (const cap of sc.captions) {
          if (cap.sourceStart === ov.sourceStart && cap.sourceEnd === ov.sourceEnd) {
            cap.text = ov.displayText;
          }
        }
      }
    }
  }

  return {
    videoId,
    renderSpecHash: video.renderSpecHash,
    scenes: sceneCaptions,
  };
}

// ============================================================================
// V04 — PATCH /api/videos/:id/captions  (K = Idempotency-Key required)
// Creates a NEW video+job; previous version is preserved.
// ============================================================================

function validateOverride(
  override: CaptionOverride,
  sceneCaptions: SceneCaptions
): void {
  // Fingerprint must match
  if (override.speechFingerprint !== sceneCaptions.speechFingerprint) {
    throw {
      status: 409,
      code: "SOURCE_CHANGED",
      message: `Speech fingerprint mismatch for scene ${override.sceneId}. The video may have changed.`,
    };
  }

  // Caption span must be valid
  const text = sceneCaptions.captions
    .map((c) => c.text)
    .join(" ");
  const totalCp = [...text].length;

  if (
    typeof override.sourceStart !== "number" ||
    typeof override.sourceEnd !== "number" ||
    override.sourceStart < 0 ||
    override.sourceEnd < override.sourceStart ||
    override.sourceEnd > totalCp + 200 // lenient: new display text can be longer
  ) {
    throw {
      status: 422,
      code: "INVALID_SPAN",
      message: `Invalid sourceStart/sourceEnd span for scene ${override.sceneId}.`,
    };
  }

  // Display text length check
  if (!override.displayText || [...override.displayText].length > 200) {
    throw {
      status: 422,
      code: "INVALID_SPAN",
      message: "displayText must be non-empty and at most 200 code points.",
    };
  }
}

export async function applyVideoCaptionOverrides(params: {
  ownerId: string;
  videoId: string;
  expectedRenderSpecHash: string;
  overrides: CaptionOverride[];
}): Promise<{ jobId: string; videoId: string; state: string }> {
  const { ownerId, videoId, expectedRenderSpecHash, overrides } = params;

  if (!Array.isArray(overrides) || overrides.length === 0) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "overrides must be a non-empty array.",
    };
  }

  if (overrides.length > 100) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Maximum 100 overrides per video.",
    };
  }

  const db = await getDb();
  await ensureVideoIndexes(db);
  await ensureJobAndOutboxIndexes(db);

  const video = await db.collection<VideoDoc>("videos").findOne({ _id: videoId, ownerId });
  if (!video) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: video.projectId,
    ownerId,
    deletedAt: null,
  });
  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found or deleted." };
  }

  if (project.activeJobId) {
    throw {
      status: 409,
      code: "PROJECT_BUSY",
      message: "Another generation or revision job is currently in progress on this project.",
    };
  }

  // CAS hash check
  if (video.renderSpecHash !== expectedRenderSpecHash) {
    throw {
      status: 409,
      code: "SOURCE_CHANGED",
      message: "Render specification has changed. Reload the video before editing captions.",
    };
  }

  // Get current captions to validate overrides
  const captionsResp = await getVideoCaptions({ ownerId, videoId });
  const sceneMap = new Map(captionsResp.scenes.map((s) => [s.sceneId, s]));

  // Validate each override
  for (const override of overrides) {
    const scene = sceneMap.get(override.sceneId);
    if (!scene) {
      throw {
        status: 422,
        code: "INVALID_SPAN",
        message: `Unknown sceneId: ${override.sceneId}`,
      };
    }
    validateOverride(override, scene);
  }

  // Check for overlapping spans within a scene
  const spansByScene = new Map<string, { start: number; end: number }[]>();
  for (const o of overrides) {
    if (!spansByScene.has(o.sceneId)) spansByScene.set(o.sceneId, []);
    spansByScene.get(o.sceneId)!.push({ start: o.sourceStart, end: o.sourceEnd });
  }
  for (const [, spans] of spansByScene) {
    spans.sort((a, b) => a.start - b.start);
    for (let i = 1; i < spans.length; i++) {
      if (spans[i].start < spans[i - 1].end) {
        throw {
          status: 422,
          code: "INVALID_SPAN",
          message: "Caption overrides must not have overlapping spans within a scene.",
        };
      }
    }
  }

  // Caption meaning change check: very rough heuristic —
  // if displayText changes word count by more than 40% it is likely semantic
  for (const override of overrides) {
    const scene = sceneMap.get(override.sceneId)!;
    const originalCaption = scene.captions.find(
      (c) => c.sourceStart === override.sourceStart && c.sourceEnd === override.sourceEnd
    );
    if (originalCaption) {
      const origWords = originalCaption.text.split(/\s+/).filter(Boolean).length;
      const newWords = override.displayText.split(/\s+/).filter(Boolean).length;
      if (origWords > 0 && Math.abs(newWords - origWords) / origWords > 0.5) {
        throw {
          status: 422,
          code: "CAPTION_MEANING_CHANGE",
          message:
            "The caption change appears to significantly alter the spoken meaning. " +
            "Return to the storyboard to revise the narration instead.",
          details: { sceneId: override.sceneId, sourceStart: override.sourceStart },
        };
      }
    }
  }

  const now = new Date();
  const newVideoId = generateId("vid");
  const newJobId = generateId("job");

  // Build new renderSpec with caption overrides embedded
  const newRenderSpec = {
    ...(video.renderSpec ?? {}),
    captionOverrides: overrides,
  };
  const newRenderSpecHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(newRenderSpec))
    .digest("hex");

  // Create new VideoDoc (lineage preserved via parentVideoId)
  const newVideo: VideoDoc = {
    _id: newVideoId,
    schemaVersion: 1,
    ownerId,
    projectId: video.projectId,
    storyboardId: video.storyboardId,
    storyApprovalId: video.storyApprovalId,
    parentVideoId: video._id,
    renderSpec: newRenderSpec,
    renderSpecHash: newRenderSpecHash,
    state: "building",
    resolvedVoice: video.resolvedVoice,
    width: 1080,
    height: 1920,
    fps: 30,
    rendererBuildId: video.rendererBuildId || "build_v1",
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<VideoDoc>("videos").insertOne(newVideo);

  const jobDoc: JobDoc = {
    _id: newJobId,
    schemaVersion: 1,
    ownerId,
    projectId: video.projectId,
    type: "video",
    state: "queued",
    stage: "speech",
    revision: 1,
    attempt: 1,
    activeSlot: true,
    progress: {
      completedScenes: 0,
      totalScenes: null,
      renderPercent: null,
      overallPercent: 0,
      currentScene: null,
      currentSceneTitle: null,
      renderedFrames: null,
      totalFrames: null,
      statusDetail: "Queued for caption re-render...",
      stageStartedAt: { queued: now.toISOString() },
      stageDurationsMs: {},
    },
    result: { kind: "video", videoId: newVideoId },
    error: null,
    actions: { cancel: true, retry: false, regenerate: false },
    deadlineAt: new Date(now.getTime() + 15 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<JobDoc>("jobs").insertOne(jobDoc);

  await db.collection<ProjectDoc>("projects").updateOne(
    { _id: video.projectId, ownerId },
    {
      $set: { activeJobId: newJobId, selectedVideoId: newVideoId, updatedAt: now },
      $inc: { contentRevision: 1 },
    }
  );

  const outboxDoc = await enqueueOutboxEvent({
    aggregateId: newJobId,
    aggregateType: "job",
    eventType: "video.generation.requested",
    payload: {
      jobId: newJobId,
      projectId: video.projectId,
      ownerId,
      videoId: newVideoId,
      attempt: 1,
      captionOverrides: overrides,
    },
  });

  dispatchOutboxEvent(outboxDoc.eventId).catch((err) => {
    console.warn("Caption override outbox dispatch notice:", err?.message || err);
  });

  return { jobId: newJobId, videoId: newVideoId, state: "queued" };
}

