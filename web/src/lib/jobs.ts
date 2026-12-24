import { Db } from "mongodb";
import { getDb } from "./mongodb.ts";
import { generateId } from "./auth.ts";
import { inngest } from "./inngest/client.ts";
import type { ProjectDoc } from "./projects.ts";

// ============================================================================
// Types & Document Interfaces (System Design §5, §8; API Design §4.3, §7)
// ============================================================================

export type JobType =
  | "brainstorm"
  | "storyboard"
  | "revision"
  | "generation"
  | "video"
  | "caption_render"
  | "voice_change"
  | "post_caption"
  | "cleanup";

export type JobState =
  | "queued"
  | "running"
  | "cancel_requested"
  | "cancelled"
  | "succeeded"
  | "needs_input"
  | "failed";

export type JobStage =
  | "queued"
  | "planning"
  | "speech"
  | "compile"
  | "render"
  | "validate"
  | "finalize"
  | "cleanup";

export interface JobProgress {
  completedScenes: number | null;
  totalScenes: number | null;
  renderPercent: number | null;
  overallPercent?: number | null;
  currentScene?: number | null;
  currentSceneTitle?: string | null;
  renderedFrames?: number | null;
  totalFrames?: number | null;
  statusDetail?: string | null;
  stageStartedAt?: Record<string, string> | null;
  stageDurationsMs?: Record<string, number> | null;
}

export interface JobError {
  code: string;
  message: string;
  retryable: boolean;
  correlationId?: string;
  details?: Record<string, unknown>;
}

export interface JobActions {
  cancel: boolean;
  retry: boolean;
  regenerate: boolean;
}

export interface JobDoc {
  _id: string;
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  type: JobType;
  state: JobState;
  stage: JobStage;
  revision: number;
  attempt: number;
  activeSlot?: boolean | null; // For partial index { ownerId: 1, projectId: 1, activeSlot: 1 } where activeSlot: true
  progress: JobProgress;
  result: Record<string, unknown> | null;
  error: JobError | null;
  inputRequest?: Record<string, unknown> | null;
  actions: JobActions;
  deadlineAt?: Date;
  finishedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface JobView {
  id: string;
  projectId: string;
  type: JobType;
  state: JobState;
  stage: JobStage;
  revision: number;
  attempt: number;
  progress: JobProgress;
  result: Record<string, unknown> | null;
  error: JobError | null;
  inputRequest: Record<string, unknown> | null;
  actions: JobActions;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface OutboxDoc {
  _id: string;
  schemaVersion: 1;
  eventId: string;
  aggregateId: string;
  aggregateType: "job" | "publish_intent";
  eventType: string;
  payload: Record<string, unknown>;
  state: "pending" | "sent" | "failed";
  leaseExpiresAt?: Date | null;
  attempt: number;
  createdAt: Date;
  updatedAt: Date;
  sentAt?: Date | null;
  lastError?: string | null;
}

// ============================================================================
// Index Management
// ============================================================================

let jobIndexesEnsured = false;

export async function ensureJobAndOutboxIndexes(db: Db): Promise<void> {
  if (jobIndexesEnsured) return;
  try {
    const jobs = db.collection<JobDoc>("jobs");
    // System Design §5.2: unique (ownerId, projectId, activeSlot) where activeSlot: true
    await jobs
      .createIndex(
        { ownerId: 1, projectId: 1, activeSlot: 1 },
        {
          name: "job_active_slot_unique",
          unique: true,
          partialFilterExpression: { activeSlot: true },
        }
      )
      .catch(() => {});

    await jobs
      .createIndex(
        { ownerId: 1, projectId: 1, createdAt: -1, _id: -1 },
        { name: "job_owner_project_created" }
      )
      .catch(() => {});

    await jobs
      .createIndex(
        { state: 1, deadlineAt: 1 },
        { name: "job_state_recovery" }
      )
      .catch(() => {});

    const outbox = db.collection<OutboxDoc>("outbox");
    // System Design §5.2: unique eventId; (state, createdAt, leaseExpiresAt)
    await outbox
      .createIndex(
        { eventId: 1 },
        { name: "outbox_event_id_unique", unique: true }
      )
      .catch(() => {});

    await outbox
      .createIndex(
        { state: 1, createdAt: 1, leaseExpiresAt: 1 },
        { name: "outbox_state_lease" }
      )
      .catch(() => {});

    jobIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Job & outbox index setup handled gracefully:", err);
  }
}

// ============================================================================
// Converters
// ============================================================================

export function jobDocToView(doc: JobDoc): JobView {
  return {
    id: doc._id,
    projectId: doc.projectId,
    type: doc.type,
    state: doc.state,
    stage: doc.stage,
    revision: doc.revision,
    attempt: doc.attempt,
    progress: doc.progress || {
      completedScenes: null,
      totalScenes: null,
      renderPercent: null,
    },
    result: doc.result ?? null,
    error: doc.error ?? null,
    inputRequest: doc.inputRequest ?? null,
    actions: doc.actions || { cancel: false, retry: false, regenerate: false },
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    finishedAt: doc.finishedAt ? doc.finishedAt.toISOString() : null,
  };
}

// ============================================================================
// Outbox Service (System Design §8.1)
// ============================================================================

export async function enqueueOutboxEvent(params: {
  aggregateId: string;
  aggregateType?: "job" | "publish_intent";
  eventType: string;
  payload: Record<string, unknown>;
  eventId?: string;
}): Promise<OutboxDoc> {
  const db = await getDb();
  await ensureJobAndOutboxIndexes(db);

  const eventId = params.eventId || generateId("evt");
  const now = new Date();

  const doc: OutboxDoc = {
    _id: generateId("out"),
    schemaVersion: 1,
    eventId,
    aggregateId: params.aggregateId,
    aggregateType: params.aggregateType || "job",
    eventType: params.eventType,
    payload: {
      ...params.payload,
      eventId,
    },
    state: "pending",
    leaseExpiresAt: null,
    attempt: 0,
    createdAt: now,
    updatedAt: now,
    sentAt: null,
  };

  await db.collection<OutboxDoc>("outbox").insertOne(doc);
  return doc;
}

export async function dispatchOutboxEvent(eventId: string): Promise<boolean> {
  const db = await getDb();
  const outbox = db.collection<OutboxDoc>("outbox");

  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + 60 * 1000); // 60s lease

  // Atomically claim lease on pending outbox record
  const record = await outbox.findOneAndUpdate(
    {
      eventId,
      state: "pending",
      $or: [
        { leaseExpiresAt: null },
        { leaseExpiresAt: { $lt: now } },
      ],
    },
    {
      $set: {
        leaseExpiresAt,
        updatedAt: now,
      },
      $inc: { attempt: 1 },
    },
    { returnDocument: "after" }
  );

  if (!record) {
    return false;
  }

  try {
    // Send event to Inngest with stable deduplication ID
    await inngest.send({
      id: record.eventId,
      name: record.eventType,
      data: record.payload,
    });

    await outbox.updateOne(
      { _id: record._id },
      {
        $set: {
          state: "sent",
          sentAt: new Date(),
          leaseExpiresAt: null,
          updatedAt: new Date(),
        },
      }
    );
    return true;
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn(`[Outbox] Dispatch failed for event ${eventId}:`, errMsg);
    await outbox.updateOne(
      { _id: record._id },
      {
        $set: {
          lastError: errMsg,
          leaseExpiresAt: null, // release lease so sweeper can retry
          updatedAt: new Date(),
        },
      }
    );
    return false;
  }
}

export async function dispatchPendingOutboxEvents(limit = 10): Promise<number> {
  const db = await getDb();
  const outbox = db.collection<OutboxDoc>("outbox");
  const now = new Date();

  const candidates = await outbox
    .find({
      state: "pending",
      $or: [
        { leaseExpiresAt: null },
        { leaseExpiresAt: { $lt: now } },
      ],
    })
    .sort({ createdAt: 1 })
    .limit(limit)
    .toArray();

  let sentCount = 0;
  for (const doc of candidates) {
    const success = await dispatchOutboxEvent(doc.eventId);
    if (success) sentCount++;
  }

  return sentCount;
}

// ============================================================================
// Job Queries & Lifecycle (API Design §7, System Design §8)
// ============================================================================

/**
 * G02 — GET /api/jobs/:id
 * Retrieve status of a job (owner-isolated, checks project tombstone per API Design line 227).
 */
export async function getJobById(params: {
  ownerId: string;
  jobId: string;
}): Promise<JobView> {
  const { ownerId, jobId } = params;
  const db = await getDb();
  await ensureJobAndOutboxIndexes(db);

  const job = await db.collection<JobDoc>("jobs").findOne({
    _id: jobId,
    ownerId,
  });

  if (!job) {
    throw { status: 404, code: "NOT_FOUND", message: "Job not found." };
  }

  // After project deletion, G02 exposes only the owning cleanup job's minimal status;
  // other project jobs return 404 (API Design line 227).
  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: job.projectId,
    ownerId,
  });

  if (!project || (project.deletedAt && job.type !== "cleanup")) {
    throw { status: 404, code: "NOT_FOUND", message: "Job not found." };
  }

  return jobDocToView(job);
}

/**
 * G03 — POST /api/jobs/:id/cancel
 * Persist cancellation request (CAS on expectedRevision).
 * Queued jobs cancel immediately; running jobs transition to cancel_requested.
 */
export async function cancelJob(params: {
  ownerId: string;
  jobId: string;
  expectedRevision: number;
}): Promise<JobView> {
  const { ownerId, jobId, expectedRevision } = params;
  const db = await getDb();
  const jobs = db.collection<JobDoc>("jobs");
  const projects = db.collection<ProjectDoc>("projects");

  const job = await jobs.findOne({ _id: jobId, ownerId });
  if (!job) {
    throw { status: 404, code: "NOT_FOUND", message: "Job not found." };
  }

  // Cleanup jobs cannot be cancelled by users
  if (job.type === "cleanup") {
    throw {
      status: 409,
      code: "JOB_TERMINAL",
      message: "Cleanup jobs cannot be cancelled.",
    };
  }

  // Terminal state check
  if (job.state === "succeeded" || job.state === "cancelled") {
    throw {
      status: 409,
      code: "JOB_TERMINAL",
      message: "Job has already reached a terminal state and cannot be cancelled.",
    };
  }

  if (job.state === "failed") {
    throw {
      status: 409,
      code: "JOB_TERMINAL",
      message: "Job has failed and cannot be cancelled.",
    };
  }

  // CAS revision check
  if (job.revision !== expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: `Job revision mismatch. Expected ${expectedRevision}, but found ${job.revision}.`,
      details: { currentRevision: job.revision },
    };
  }

  const now = new Date();

  // If queued: cancel immediately and release active slot
  if (job.state === "queued") {
    const updatedJob = await jobs.findOneAndUpdate(
      { _id: jobId, revision: expectedRevision },
      {
        $set: {
          state: "cancelled",
          activeSlot: null,
          finishedAt: now,
          actions: { cancel: false, retry: false, regenerate: false },
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );

    if (!updatedJob) {
      throw {
        status: 409,
        code: "REVISION_CONFLICT",
        message: "Job revision conflict during cancellation.",
      };
    }

    // Conditionally release project active slot if it still points to this job
    await projects.updateOne(
      { _id: job.projectId, activeJobId: jobId },
      { $set: { activeJobId: null, updatedAt: now } }
    );

    return jobDocToView(updatedJob);
  }

  // If running: request cancellation
  if (job.state === "running") {
    const updatedJob = await jobs.findOneAndUpdate(
      { _id: jobId, revision: expectedRevision },
      {
        $set: {
          state: "cancel_requested",
          actions: { cancel: false, retry: false, regenerate: false },
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );

    if (!updatedJob) {
      throw {
        status: 409,
        code: "REVISION_CONFLICT",
        message: "Job revision conflict during cancellation.",
      };
    }

    return jobDocToView(updatedJob);
  }

  // If already cancel_requested, return current state
  return jobDocToView(job);
}

/**
 * G04 — POST /api/jobs/:id/retry
 * Safe failed stage retry with immutable inputs and CAS check.
 */
export async function retryJob(params: {
  ownerId: string;
  jobId: string;
  expectedRevision: number;
  acknowledgePossibleProviderRepeat?: boolean;
}): Promise<{ jobId: string; state: string; attempt: number }> {
  const { ownerId, jobId, expectedRevision, acknowledgePossibleProviderRepeat } = params;
  const db = await getDb();
  const jobs = db.collection<JobDoc>("jobs");
  const projects = db.collection<ProjectDoc>("projects");

  const job = await jobs.findOne({ _id: jobId, ownerId });
  if (!job) {
    throw { status: 404, code: "NOT_FOUND", message: "Job not found." };
  }

  // Only failed jobs can be retried
  if (job.state !== "failed") {
    throw {
      status: 409,
      code: "JOB_NOT_RETRYABLE",
      message: `Job cannot be retried from state '${job.state}'. Only failed jobs can be retried.`,
    };
  }

  // CAS revision check
  if (job.revision !== expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: `Job revision mismatch. Expected ${expectedRevision}, but found ${job.revision}.`,
      details: { currentRevision: job.revision },
    };
  }

  // Ambiguous speech provider call requires explicit acknowledgment (System Design §8.3, API Design §7)
  if (
    job.error?.code === "PROVIDER_OUTCOME_UNKNOWN" &&
    acknowledgePossibleProviderRepeat !== true
  ) {
    throw {
      status: 409,
      code: "REPEAT_ACK_REQUIRED",
      message:
        "Speech provider outcome was ambiguous; please acknowledge potential repeated provider usage to retry.",
    };
  }

  // Check if project is busy with another job
  const project = await projects.findOne({
    _id: job.projectId,
    ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found or deleted." };
  }

  if (project.activeJobId && project.activeJobId !== jobId) {
    throw {
      status: 409,
      code: "PROJECT_BUSY",
      message: "Another generation or revision job is currently in progress on this project.",
    };
  }

  const now = new Date();
  const newAttempt = job.attempt + 1;

  // Atomically update job to queued with incremented attempt and revision
  const updatedJob = await jobs.findOneAndUpdate(
    { _id: jobId, revision: expectedRevision, state: "failed" },
    {
      $set: {
        state: "queued",
        stage: "speech",
        activeSlot: true,
        error: null,
        progress: {
          completedScenes: 0,
          totalScenes: job.progress?.totalScenes ?? null,
          renderPercent: null,
          overallPercent: 0,
          currentScene: null,
          currentSceneTitle: null,
          renderedFrames: null,
          totalFrames: null,
          statusDetail: "Queued for retry...",
          stageStartedAt: { queued: now.toISOString() },
          stageDurationsMs: {},
        },
        actions: { cancel: true, retry: false, regenerate: false },
        deadlineAt: new Date(now.getTime() + 15 * 60 * 1000), // 15-minute SLA
        finishedAt: null,
        updatedAt: now,
      },
      $inc: {
        attempt: 1,
        revision: 1,
      },
    },
    { returnDocument: "after" }
  );

  if (!updatedJob) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Job failed CAS check during retry.",
    };
  }

  // Re-claim project activeJobId slot
  await projects.updateOne(
    { _id: job.projectId, ownerId },
    { $set: { activeJobId: jobId, updatedAt: now } }
  );

  // Enqueue Outbox event
  const outboxDoc = await enqueueOutboxEvent({
    aggregateId: jobId,
    aggregateType: "job",
    eventType: "video.generation.requested",
    payload: {
      jobId,
      projectId: job.projectId,
      ownerId,
      attempt: newAttempt,
    },
  });

  // Attempt non-blocking immediate dispatch
  dispatchOutboxEvent(outboxDoc.eventId).catch((err) => {
    console.warn("Immediate retry outbox dispatch notice:", err?.message || err);
  });

  return {
    jobId,
    state: "queued",
    attempt: newAttempt,
  };
}

/**
 * Conditionally release the project's active job slot if held by this job.
 * System Design §8.4: "Terminal transitions clear the active slot conditionally so an old worker cannot release a newer job's lock."
 */
export async function releaseJobActiveSlot(projectId: string, jobId: string): Promise<void> {
  const db = await getDb();
  await db.collection<ProjectDoc>("projects").updateOne(
    { _id: projectId, activeJobId: jobId },
    { $set: { activeJobId: null, updatedAt: new Date() } }
  );

  await db.collection<JobDoc>("jobs").updateOne(
    { _id: jobId },
    { $set: { activeSlot: null, updatedAt: new Date() } }
  );
}

/**
 * Update job progress and stage.
 */
export async function updateJobProgress(params: {
  jobId: string;
  stage?: JobStage;
  progress?: Partial<JobProgress>;
  stageStartedAtUpdate?: Record<string, string>;
  stageDurationsMsUpdate?: Record<string, number>;
  state?: JobState;
}): Promise<void> {
  const { jobId, stage, progress, stageStartedAtUpdate, stageDurationsMsUpdate, state } = params;
  const db = await getDb();

  const updateFields: Record<string, unknown> = { updatedAt: new Date() };
  if (stage) updateFields.stage = stage;
  if (state) updateFields.state = state;
  if (progress) {
    if (progress.completedScenes !== undefined) {
      updateFields["progress.completedScenes"] = progress.completedScenes;
    }
    if (progress.totalScenes !== undefined) {
      updateFields["progress.totalScenes"] = progress.totalScenes;
    }
    if (progress.renderPercent !== undefined) {
      updateFields["progress.renderPercent"] = progress.renderPercent;
    }
    if (progress.overallPercent !== undefined) {
      updateFields["progress.overallPercent"] = progress.overallPercent;
    }
    if (progress.currentScene !== undefined) {
      updateFields["progress.currentScene"] = progress.currentScene;
    }
    if (progress.currentSceneTitle !== undefined) {
      updateFields["progress.currentSceneTitle"] = progress.currentSceneTitle;
    }
    if (progress.renderedFrames !== undefined) {
      updateFields["progress.renderedFrames"] = progress.renderedFrames;
    }
    if (progress.totalFrames !== undefined) {
      updateFields["progress.totalFrames"] = progress.totalFrames;
    }
    if (progress.statusDetail !== undefined) {
      updateFields["progress.statusDetail"] = progress.statusDetail;
    }
    if (progress.stageStartedAt !== undefined) {
      updateFields["progress.stageStartedAt"] = progress.stageStartedAt;
    }
    if (progress.stageDurationsMs !== undefined) {
      updateFields["progress.stageDurationsMs"] = progress.stageDurationsMs;
    }
  }
  if (stageStartedAtUpdate) {
    for (const [k, v] of Object.entries(stageStartedAtUpdate)) {
      updateFields[`progress.stageStartedAt.${k}`] = v;
    }
  }
  if (stageDurationsMsUpdate) {
    for (const [k, v] of Object.entries(stageDurationsMsUpdate)) {
      updateFields[`progress.stageDurationsMs.${k}`] = v;
    }
  }

  await db.collection<JobDoc>("jobs").updateOne(
    { _id: jobId },
    {
      $set: updateFields,
      $inc: { revision: 1 },
    }
  );
}

/**
 * Mark a job as failed and release project active slot conditionally.
 */
export async function failJob(params: {
  jobId: string;
  projectId: string;
  error: JobError;
}): Promise<void> {
  const { jobId, projectId, error } = params;
  const db = await getDb();
  const now = new Date();

  await db.collection<JobDoc>("jobs").updateOne(
    { _id: jobId },
    {
      $set: {
        state: "failed",
        error,
        activeSlot: null,
        actions: { cancel: false, retry: error.retryable, regenerate: false },
        finishedAt: now,
        updatedAt: now,
      },
      $inc: { revision: 1 },
    }
  );

  await releaseJobActiveSlot(projectId, jobId);
}

/**
 * Mark a job as cancelled and release project active slot conditionally.
 */
export async function markJobCancelled(params: {
  jobId: string;
  projectId: string;
}): Promise<void> {
  const { jobId, projectId } = params;
  const db = await getDb();
  const now = new Date();

  await db.collection<JobDoc>("jobs").updateOne(
    { _id: jobId },
    {
      $set: {
        state: "cancelled",
        activeSlot: null,
        actions: { cancel: false, retry: false, regenerate: false },
        finishedAt: now,
        updatedAt: now,
      },
      $inc: { revision: 1 },
    }
  );

  await releaseJobActiveSlot(projectId, jobId);
}

/**
 * Mark a job as succeeded and update project pointers.
 */
export async function completeJob(params: {
  jobId: string;
  projectId: string;
  videoId?: string;
  result?: Record<string, unknown>;
}): Promise<void> {
  const { jobId, projectId, videoId, result } = params;
  const db = await getDb();
  const now = new Date();

  await db.collection<JobDoc>("jobs").updateOne(
    { _id: jobId },
    {
      $set: {
        state: "succeeded",
        stage: "finalize",
        activeSlot: null,
        "progress.overallPercent": 100,
        "progress.renderPercent": 100,
        "progress.statusDetail": "Video ready for review",
        result: result || { kind: "video", ...(videoId ? { videoId } : {}) },
        actions: { cancel: false, retry: false, regenerate: true },
        finishedAt: now,
        updatedAt: now,
      },
      $inc: { revision: 1 },
    }
  );

  // Update project: release activeJobId conditionally, set selected and latestReadyVideoId
  await db.collection<ProjectDoc>("projects").updateOne(
    { _id: projectId, activeJobId: jobId },
    {
      $set: {
        activeJobId: null,
        ...(videoId ? { selectedVideoId: videoId, latestReadyVideoId: videoId } : {}),
        "flags.ready": true,
        updatedAt: now,
      },
    }
  );
}

