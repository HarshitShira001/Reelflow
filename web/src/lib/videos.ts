import { Db } from "mongodb";
import type { Filter } from "mongodb";
import { getDb } from "./mongodb.ts";
import { generateId } from "./auth.ts";
import type { ProjectDoc } from "./projects.ts";
import type { JobDoc } from "./jobs.ts";
import { enqueueOutboxEvent, dispatchOutboxEvent, ensureJobAndOutboxIndexes } from "./jobs.ts";

// ============================================================================
// Types & Document Interfaces (API Design §4.3, §8; System Design §5.1)
// ============================================================================

export interface VideoDoc {
  _id: string; // vid_...
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  storyboardId: string;
  storyApprovalId: string;
  parentVideoId?: string | null;
  renderSpec: Record<string, unknown>;
  renderSpecHash: string;
  state: "building" | "validating" | "ready_for_review" | "approved" | "failed";
  timelineAssetId?: string;
  outputAssetId?: string | null;
  outputHash?: string | null;
  durationSeconds?: number | null;
  width: 1080;
  height: 1920;
  fps: 30;
  resolvedVoice: {
    preset: string;
    label: string;
    accent: string;
    testOnly: boolean;
    provider?: string;
    model?: string;
  };
  qa?: {
    passed: boolean;
    checks: Record<string, boolean>;
  } | null;
  approvalId?: string | null;
  rendererBuildId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface VideoView {
  id: string;
  projectId: string;
  storyboardId: string;
  parentVideoId: string | null;
  state: "building" | "validating" | "ready_for_review" | "approved" | "failed";
  renderSpecHash: string;
  outputHash: string | null;
  outputAssetId: string | null;
  durationSeconds: number | null;
  width: 1080;
  height: 1920;
  fps: 30;
  voice: {
    preset: string;
    label: string;
    accent: string;
    testOnly: boolean;
  };
  qa: {
    passed: boolean;
    checks: Record<string, boolean>;
  } | null;
  approvalId: string | null;
  createdAt: string;
}

// ============================================================================
// Index Management
// ============================================================================

let videoIndexesEnsured = false;

export async function ensureVideoIndexes(db: Db): Promise<void> {
  if (videoIndexesEnsured) return;
  try {
    const videos = db.collection<VideoDoc>("videos");
    // System Design §5.2: (ownerId, projectId, createdAt desc, _id desc)
    await videos
      .createIndex(
        { ownerId: 1, projectId: 1, createdAt: -1, _id: -1 },
        { name: "video_owner_project_created" }
      )
      .catch(() => {});

    await videos
      .createIndex(
        { ownerId: 1, _id: 1 },
        { name: "video_owner_id" }
      )
      .catch(() => {});

    videoIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: video index setup:", err);
  }
}

// ============================================================================
// Converters
// ============================================================================

export function videoDocToView(doc: VideoDoc): VideoView {
  return {
    id: doc._id,
    projectId: doc.projectId,
    storyboardId: doc.storyboardId,
    parentVideoId: doc.parentVideoId || null,
    state: doc.state,
    renderSpecHash: doc.renderSpecHash,
    outputHash: doc.outputHash || null,
    outputAssetId: doc.outputAssetId || null,
    durationSeconds: doc.durationSeconds ?? null,
    width: 1080,
    height: 1920,
    fps: 30,
    voice: {
      preset: doc.resolvedVoice?.preset || "daniel-test",
      label: doc.resolvedVoice?.label || "Daniel (Educational)",
      accent: doc.resolvedVoice?.accent || "Neutral",
      testOnly: Boolean(doc.resolvedVoice?.testOnly),
    },
    qa: doc.qa || null,
    approvalId: doc.approvalId || null,
    createdAt: doc.createdAt.toISOString(),
  };
}

// ============================================================================
// Video Queries (V01, V02)
// ============================================================================

/**
 * V02 — GET /api/videos/:id
 * Retrieve status, QA, and asset references of a video (owner-isolated).
 */
export async function getVideoById(params: {
  ownerId: string;
  videoId: string;
}): Promise<VideoView> {
  const { ownerId, videoId } = params;
  const db = await getDb();
  await ensureVideoIndexes(db);

  const video = await db.collection<VideoDoc>("videos").findOne({
    _id: videoId,
    ownerId,
  });

  if (!video) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  // Check project tombstone
  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: video.projectId,
    ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  return videoDocToView(video);
}

/**
 * V01 — GET /api/projects/:id/videos
 * List all video versions for a project (owner-isolated, retains previous versions).
 */
export async function listProjectVideos(params: {
  ownerId: string;
  projectId: string;
  limit?: number;
  cursor?: string | null;
}): Promise<{
  data: VideoView[];
  meta: { hasMore: boolean; nextCursor: string | null };
}> {
  const { ownerId, projectId, limit = 20, cursor } = params;
  const safeLimit = Math.min(Math.max(1, limit), 50);

  const db = await getDb();
  await ensureVideoIndexes(db);

  // Verify project ownership and not deleted
  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: projectId,
    ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  const query: Filter<VideoDoc> = {
    ownerId,
    projectId,
  };

  if (cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      if (decoded.createdAt && decoded.id) {
        query.$or = [
          { createdAt: { $lt: new Date(decoded.createdAt) } },
          {
            createdAt: new Date(decoded.createdAt),
            _id: { $lt: decoded.id },
          },
        ];
      }
    } catch {
      throw { status: 400, code: "INVALID_CURSOR", message: "Malformed pagination cursor." };
    }
  }

  const videos = await db
    .collection<VideoDoc>("videos")
    .find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(safeLimit + 1)
    .toArray();

  const hasMore = videos.length > safeLimit;
  const pageItems = hasMore ? videos.slice(0, safeLimit) : videos;

  let nextCursor: string | null = null;
  if (hasMore && pageItems.length > 0) {
    const last = pageItems[pageItems.length - 1];
    nextCursor = Buffer.from(
      JSON.stringify({ createdAt: last.createdAt.toISOString(), id: last._id }),
      "utf8"
    ).toString("base64url");
  }

  return {
    data: pageItems.map(videoDocToView),
    meta: { hasMore, nextCursor },
  };
}

// ============================================================================
// Video Regeneration (G05) — Preserves Previous Version
// ============================================================================

/**
 * G05 — POST /api/videos/:id/regenerate
 * Re-render video using identical approved immutable inputs (preserves previous video!).
 */
export async function regenerateVideo(params: {
  ownerId: string;
  videoId: string;
  expectedRenderSpecHash: string;
}): Promise<{
  jobId: string;
  videoId: string;
  state: string;
}> {
  const { ownerId, videoId, expectedRenderSpecHash } = params;
  const db = await getDb();
  await ensureVideoIndexes(db);
  await ensureJobAndOutboxIndexes(db);

  const sourceVideo = await db.collection<VideoDoc>("videos").findOne({
    _id: videoId,
    ownerId,
  });

  if (!sourceVideo) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: sourceVideo.projectId,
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
  if (sourceVideo.renderSpecHash !== expectedRenderSpecHash) {
    throw {
      status: 409,
      code: "SOURCE_CHANGED",
      message: "Render specification has changed. Reload the video before regenerating.",
    };
  }

  const now = new Date();
  const newVideoId = generateId("vid");
  const newJobId = generateId("job");

  // Create new VideoDoc with parentVideoId = sourceVideo._id (lineage preserved!)
  const newVideo: VideoDoc = {
    _id: newVideoId,
    schemaVersion: 1,
    ownerId,
    projectId: sourceVideo.projectId,
    storyboardId: sourceVideo.storyboardId,
    storyApprovalId: sourceVideo.storyApprovalId,
    parentVideoId: sourceVideo._id, // Linage to previous version!
    renderSpec: sourceVideo.renderSpec,
    renderSpecHash: sourceVideo.renderSpecHash,
    state: "building",
    resolvedVoice: sourceVideo.resolvedVoice,
    width: 1080,
    height: 1920,
    fps: 30,
    rendererBuildId: sourceVideo.rendererBuildId || "build_v1",
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<VideoDoc>("videos").insertOne(newVideo);

  // Create new generation job
  const jobDoc: JobDoc = {
    _id: newJobId,
    schemaVersion: 1,
    ownerId,
    projectId: sourceVideo.projectId,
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
      statusDetail: "Queued for video regeneration...",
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

  // Claim project active slot
  await db.collection<ProjectDoc>("projects").updateOne(
    { _id: sourceVideo.projectId, ownerId },
    {
      $set: {
        activeJobId: newJobId,
        selectedVideoId: newVideoId,
        updatedAt: now,
      },
      $inc: { contentRevision: 1 },
    }
  );

  // Enqueue outbox event
  const outboxDoc = await enqueueOutboxEvent({
    aggregateId: newJobId,
    aggregateType: "job",
    eventType: "video.generation.requested",
    payload: {
      jobId: newJobId,
      projectId: sourceVideo.projectId,
      ownerId,
      videoId: newVideoId,
      attempt: 1,
    },
  });

  dispatchOutboxEvent(outboxDoc.eventId).catch((err) => {
    console.warn("Regenerate outbox dispatch notice:", err?.message || err);
  });

  return {
    jobId: newJobId,
    videoId: newVideoId,
    state: "queued",
  };
}

