import crypto from "node:crypto";
import { Db } from "mongodb";
import type { WithId } from "mongodb";
import { getDb } from "./mongodb.ts";
import { generateId } from "./auth.ts";
import type { InstagramConnectionDoc } from "./instagram.ts";
import { createMediaGrant } from "./assets.ts";
import { decryptSecret } from "./encryption.ts";
import { createPresignedGetUrl } from "./r2.ts";

const META_GRAPH_API_BASE = "https://graph.instagram.com/v20.0";

// Generic record type for untyped MongoDB collections
interface GenericEntityDoc {
  _id: string;
  [key: string]: unknown;
}

// ============================================================================
// Types & Document Interfaces (DB Section 5.7 & System Design §12)
// ============================================================================

export type PublishState =
  | "scheduled"
  | "queued"
  | "claimed"
  | "preparing"
  | "processing"
  | "submitting"
  | "published"
  | "paused_auth"
  | "failed_safe"
  | "outcome_unknown"
  | "needs_attention"
  | "cancelled";

export interface Destination {
  connectionId: string;
  instagramUserId: string;
  destinationEpoch: number;
}

export interface ScheduleInput {
  localTime: string; // YYYY-MM-DDTHH:mm
  timezone: string; // IANA
  utcOffset: string; // +05:30
}

export interface PublishPayloadInput {
  videoId: string;
  videoApprovalId: string;
  expectedOutputHash: string;
  destination: Destination;
  caption: string;
}

export interface CreatePublishIntentParams {
  ownerId: string;
  projectId: string;
  payload: PublishPayloadInput;
  mode: "now" | "schedule";
  schedule?: ScheduleInput;
  confirm: boolean;
  repostOfIntentId?: string;
  simulateFailurePhase?: "container" | "submission";
}

export interface PublishIntentDoc {
  _id: string; // pbi_...
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  revision: number;
  payloadId: string; // pbp_...
  payloadRevision: number;
  videoId: string;
  instagramUserId: string;
  contentKey: string;
  state: PublishState;
  unresolved: boolean;
  dueAt: Date;
  retryDeadlineAt: Date;
  claim?: { holder: string; leaseExpiresAt: Date; fence: number } | null;
  submissionBarrier: boolean;
  publishedAt?: Date | null;
  providerMediaId?: string | null;
  permalink?: string | null;
  error?: { code: string; message: string; details?: unknown } | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublishPayloadDoc {
  _id: string; // pbp_...
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  intentId: string;
  revision: number;
  videoId: string;
  videoApprovalId: string;
  assetId: string;
  outputHash: string;
  connectionId: string;
  instagramUserId: string;
  usernameAtApproval: string;
  destinationEpoch: number;
  caption: string;
  mode: "now" | "schedule";
  schedule?: {
    utc: Date;
    localTime: string;
    timezone: string;
    utcOffset: string;
  } | null;
  approvedBy: string;
  approvedAt: Date;
  payloadHash: string;
  contentKey: string;
  supersedesPayloadId?: string | null;
  repostOfIntentId?: string | null;
  createdAt: Date;
}

export interface PublishAttemptDoc {
  _id: string; // pba_...
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  intentId: string;
  payloadId: string;
  attemptNumber: number;
  fence: number;
  phase: "container" | "processing" | "publish" | "reconcile";
  submissionState:
    | "not_started"
    | "request_started"
    | "confirmed"
    | "failed_safe"
    | "outcome_unknown";
  containerId?: string | null;
  requestStartedAt?: Date | null;
  providerMediaId?: string | null;
  permalink?: string | null;
  error?: { code: string; message: string; details?: unknown } | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublishIntentView {
  id: string;
  projectId: string;
  revision: number;
  state: PublishState;
  payloadId: string;
  payloadHash: string;
  videoId: string;
  assetHash: string;
  destination: Destination & { usernameAtApproval: string };
  caption: string;
  schedule: {
    scheduledAtUtc: string;
    localTime: string;
    timezone: string;
    utcOffset: string;
  } | null;
  publishedAt: string | null;
  providerMediaId: string | null;
  permalink: string | null;
  error: { code: string; message: string; details?: unknown } | null;
  actions: {
    edit: boolean;
    cancel: boolean;
    retry: boolean;
    reconnect: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

let publishIndexesEnsured = false;

/**
 * Ensure MongoDB indexes for publishing collections per DB_Design.md Section 7.
 */
export async function ensurePublishIndexes(db: Db): Promise<void> {
  if (publishIndexesEnsured) return;
  try {
    const intents = db.collection<PublishIntentDoc>("publishIntents");
    await intents.createIndex(
      { ownerId: 1, videoId: 1, instagramUserId: 1, contentKey: 1 },
      {
        name: "intent_unresolved",
        unique: true,
        partialFilterExpression: { unresolved: true },
      }
    ).catch(() => {});

    await intents.createIndex(
      { state: 1, dueAt: 1, _id: 1 },
      { name: "intent_due" }
    ).catch(() => {});

    await intents.createIndex(
      { ownerId: 1, projectId: 1, createdAt: -1, _id: -1 },
      { name: "intent_history" }
    ).catch(() => {});

    await intents.createIndex(
      { ownerId: 1, instagramUserId: 1, unresolved: 1 },
      { name: "intent_account" }
    ).catch(() => {});

    await intents.createIndex(
      { state: 1, nextCheckAt: 1 },
      { name: "intent_reconcile" }
    ).catch(() => {});

    await intents.createIndex(
      { ownerId: 1, projectId: 1, _id: 1 },
      { name: "intent_cleanup" }
    ).catch(() => {});

    const payloads = db.collection<PublishPayloadDoc>("publishPayloads");
    await payloads.createIndex(
      { intentId: 1, revision: 1 },
      { name: "payload_revision", unique: true }
    ).catch(() => {});

    await payloads.createIndex(
      { ownerId: 1, contentKey: 1, createdAt: -1 },
      { name: "payload_repost_lookup" }
    ).catch(() => {});

    await payloads.createIndex(
      { ownerId: 1, projectId: 1, _id: 1 },
      { name: "payload_cleanup" }
    ).catch(() => {});

    const attempts = db.collection<PublishAttemptDoc>("publishAttempts");
    await attempts.createIndex(
      { intentId: 1, attemptNumber: 1 },
      { name: "publish_attempt_number", unique: true }
    ).catch(() => {});

    await attempts.createIndex(
      { ownerId: 1, projectId: 1, _id: 1 },
      { name: "publish_attempt_cleanup" }
    ).catch(() => {});

    publishIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Publish indexes setup handled gracefully:", err);
  }
}

/**
 * Extract valid UTC offsets for a given local time in a timezone.
 * Used for DST transition validation (detecting gaps and repeated hours).
 */
export function getOffsetsForLocalTime(localTimeStr: string, timezone: string): string[] {
  let normLocal = localTimeStr;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normLocal)) {
    normLocal += ":00";
  }

  const [datePart, timePart] = normLocal.split("T");
  const [reqHour, reqMin] = timePart.split(":").map(Number);
  const [reqYear, reqMonth, reqDay] = datePart.split("-").map(Number);

  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "longOffset",
  });

  const validOffsets: string[] = [];

  // Check candidate offsets from -12:00 to +14:00 in 15-minute intervals
  for (let h = -12; h <= 14; h++) {
    for (let m = 0; m < 60; m += 15) {
      const sign = h >= 0 ? "+" : "-";
      const absH = Math.abs(h);
      const offsetStr = `${sign}${String(absH).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      const candDate = new Date(`${normLocal}${offsetStr}`);
      if (isNaN(candDate.getTime())) continue;

      const parts = dtf.formatToParts(candDate);
      const getVal = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((p) => p.type === type)?.value;

      const formattedYear = Number(getVal("year"));
      const formattedMonth = Number(getVal("month"));
      const formattedDay = Number(getVal("day"));
      const formattedHour = Number(getVal("hour"));
      const formattedMin = Number(getVal("minute"));
      const formattedTz = getVal("timeZoneName") || ""; // e.g. "GMT-04:00" or "GMT+05:30"

      if (
        formattedYear === reqYear &&
        formattedMonth === reqMonth &&
        formattedDay === reqDay &&
        formattedHour === reqHour &&
        formattedMin === reqMin
      ) {
        const canonicalOffset = formattedTz.replace("GMT", "").replace("UTC", "") || "+00:00";
        if (!validOffsets.includes(canonicalOffset)) {
          validOffsets.push(canonicalOffset);
        }
      }
    }
  }

  return validOffsets;
}

/**
 * Validate ScheduleInput per API_Design.md Section 10.1 & System_Design.md Section 12.4.
 * Enforces IANA timezone validation, DST gap/overlap checks, and 5-minute minimum lead-time.
 */
export function validateScheduleInput(
  schedule: ScheduleInput,
  now: Date
): {
  utc: Date;
  localTime: string;
  timezone: string;
  utcOffset: string;
} {
  if (!schedule || typeof schedule !== "object") {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "schedule object is required for mode: 'schedule'.",
    };
  }

  const { timezone, localTime, utcOffset } = schedule;

  if (!timezone || typeof timezone !== "string") {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "schedule.timezone is required.",
    };
  }

  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
  } catch {
    throw {
      status: 422,
      code: "INVALID_TIMEZONE",
      message: `Invalid IANA timezone: ${timezone}`,
    };
  }

  if (
    !localTime ||
    typeof localTime !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(localTime)
  ) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "schedule.localTime must be in format YYYY-MM-DDTHH:mm.",
    };
  }

  if (
    !utcOffset ||
    typeof utcOffset !== "string" ||
    !/^(Z|[+-]\d{2}:\d{2})$/.test(utcOffset)
  ) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "schedule.utcOffset must be in format ±HH:mm or Z.",
    };
  }

  const validOffsets = getOffsetsForLocalTime(localTime, timezone);

  if (validOffsets.length === 0) {
    throw {
      status: 422,
      code: "NONEXISTENT_LOCAL_TIME",
      message:
        "The specified local time does not exist in this timezone due to a daylight saving time change.",
    };
  }

  const normOffset = utcOffset === "Z" ? "+00:00" : utcOffset;
  const isMatch = validOffsets.some(
    (o) => o === normOffset || (o === "+00:00" && utcOffset === "Z")
  );

  if (!isMatch) {
    if (validOffsets.length > 1) {
      throw {
        status: 422,
        code: "AMBIGUOUS_LOCAL_TIME",
        message:
          "The specified local time occurs more than once in this timezone due to a daylight saving time transition. Please specify a valid utcOffset.",
        details: { validOffsets },
      };
    } else {
      throw {
        status: 422,
        code: "INVALID_SCHEDULE",
        message: `The provided utcOffset ${utcOffset} does not match timezone ${timezone} at ${localTime}. Expected ${validOffsets[0]}.`,
        details: { validOffsets },
      };
    }
  }

  let normLocal = localTime;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normLocal)) {
    normLocal += ":00";
  }

  const utcDate = new Date(`${normLocal}${normOffset}`);
  if (isNaN(utcDate.getTime())) {
    throw {
      status: 422,
      code: "INVALID_SCHEDULE",
      message: "Invalid schedule date.",
    };
  }

  // Minimum lead time: 5 minutes at server acceptance
  const minLeadTime = new Date(now.getTime() + 5 * 60 * 1000);
  if (utcDate.getTime() < minLeadTime.getTime()) {
    throw {
      status: 422,
      code: "INVALID_SCHEDULE",
      message: "Scheduled time must be at least 5 minutes in the future.",
      details: { minLeadTime: minLeadTime.toISOString(), providedTime: utcDate.toISOString() },
    };
  }

  return {
    utc: utcDate,
    localTime,
    timezone,
    utcOffset,
  };
}

/**
 * Compute canonical contentKey for duplicate detection.
 */
export function computeContentKey(params: {
  ownerId: string;
  videoId: string;
  instagramUserId: string;
  caption: string;
}): string {
  const normCaption = params.caption.trim();
  return crypto
    .createHash("sha256")
    .update(`${params.ownerId}:${params.videoId}:${params.instagramUserId}:${normCaption}`)
    .digest("hex");
}

/**
 * Compute canonical payloadHash.
 */
export function computePayloadHash(payload: {
  videoId: string;
  videoApprovalId: string;
  outputHash: string;
  instagramUserId: string;
  destinationEpoch: number;
  caption: string;
  mode: string;
  scheduleUtc?: string;
}): string {
  const norm = {
    videoId: payload.videoId,
    videoApprovalId: payload.videoApprovalId,
    outputHash: payload.outputHash,
    instagramUserId: payload.instagramUserId,
    destinationEpoch: payload.destinationEpoch,
    caption: payload.caption.trim(),
    mode: payload.mode,
    scheduleUtc: payload.scheduleUtc || null,
  };
  return crypto.createHash("sha256").update(JSON.stringify(norm)).digest("hex");
}

/**
 * Convert intent doc and payload doc into client PublishIntentView.
 */
export function intentDocToView(
  intent: WithId<PublishIntentDoc> | PublishIntentDoc,
  payload: WithId<PublishPayloadDoc> | PublishPayloadDoc
): PublishIntentView {
  const isClaimed =
    intent.state === "claimed" ||
    intent.state === "preparing" ||
    intent.state === "processing" ||
    intent.state === "submitting" ||
    intent.state === "published";

  return {
    id: intent._id,
    projectId: intent.projectId,
    revision: intent.revision,
    state: intent.state,
    payloadId: payload._id,
    payloadHash: payload.payloadHash,
    videoId: intent.videoId,
    assetHash: payload.outputHash,
    destination: {
      connectionId: payload.connectionId,
      instagramUserId: payload.instagramUserId,
      destinationEpoch: payload.destinationEpoch,
      usernameAtApproval: payload.usernameAtApproval,
    },
    caption: payload.caption,
    schedule: payload.schedule
      ? {
          scheduledAtUtc: payload.schedule.utc.toISOString(),
          localTime: payload.schedule.localTime,
          timezone: payload.schedule.timezone,
          utcOffset: payload.schedule.utcOffset,
        }
      : null,
    publishedAt: intent.publishedAt ? intent.publishedAt.toISOString() : null,
    providerMediaId: intent.providerMediaId || null,
    permalink: intent.permalink || null,
    error: intent.error || null,
    actions: {
      edit: !isClaimed && intent.state !== "cancelled" && intent.state !== "outcome_unknown",
      cancel: !isClaimed && intent.state !== "cancelled" && intent.state !== "published" && intent.state !== "outcome_unknown",
      retry: intent.state === "failed_safe" || intent.state === "paused_auth",
      reconnect: intent.state === "paused_auth",
    },
    createdAt: intent.createdAt.toISOString(),
    updatedAt: intent.updatedAt.toISOString(),
  };
}

function validatePublishModeAndCaption(params: {
  mode: "now" | "schedule";
  schedule?: ScheduleInput;
  rawCaption: string;
  now: Date;
}): {
  caption: string;
  validatedSchedule: {
    utc: Date;
    localTime: string;
    timezone: string;
    utcOffset: string;
  } | null;
} {
  const { mode, schedule, rawCaption, now } = params;
  if (mode !== "now" && mode !== "schedule") {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "mode must be 'now' or 'schedule'.",
    };
  }

  let validatedSchedule: {
    utc: Date;
    localTime: string;
    timezone: string;
    utcOffset: string;
  } | null = null;

  if (mode === "schedule") {
    if (!schedule) {
      throw {
        status: 422,
        code: "VALIDATION_FAILED",
        message: "schedule is required for mode: 'schedule'.",
      };
    }
    validatedSchedule = validateScheduleInput(schedule, now);
  } else if (schedule) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "schedule must not be provided for mode: 'now'.",
    };
  }

  const caption = (rawCaption || "").trim();
  if (caption.length > 2200) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Caption exceeds maximum length of 2,200 characters.",
    };
  }

  return { caption, validatedSchedule };
}

async function validatePublishTargetAndHashes(params: {
  db: Db;
  ownerId: string;
  projectId: string;
  payload: PublishPayloadInput;
  mode: "now" | "schedule";
  caption: string;
  validatedSchedule: {
    utc: Date;
    localTime: string;
    timezone: string;
    utcOffset: string;
  } | null;
  projectNotFoundMessage: string;
}): Promise<{
  video: GenericEntityDoc & { outputAssetId: string; outputHash: string };
  connDoc: InstagramConnectionDoc;
  contentKey: string;
  payloadHash: string;
}> {
  const { db, ownerId, projectId, payload, mode, caption, validatedSchedule, projectNotFoundMessage } = params;

  const project = await db.collection<GenericEntityDoc>("projects").findOne({
    _id: projectId,
    ownerId,
    deletedAt: null,
  });
  if (!project) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: projectNotFoundMessage,
    };
  }

  const video = await db.collection<GenericEntityDoc>("videos").findOne({
    _id: payload.videoId,
    projectId,
    ownerId,
  });
  if (!video) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Video not found.",
    };
  }

  if (typeof video.outputAssetId !== "string" || !video.outputAssetId || typeof video.outputHash !== "string" || !video.outputHash) {
    throw {
      status: 422,
      code: "VIDEO_NOT_APPROVED",
      message: "Video has no completed output asset.",
    };
  }

  if (video.outputHash !== payload.expectedOutputHash) {
    throw {
      status: 409,
      code: "HASH_MISMATCH",
      message: "Video output hash has changed. Please refresh and review.",
      details: { expected: video.outputHash, provided: payload.expectedOutputHash },
    };
  }

  const approval = await db.collection<GenericEntityDoc>("approvals").findOne({
    _id: payload.videoApprovalId,
    targetId: video._id,
    targetKind: "video",
    ownerId,
  });
  if (!approval && video.approvalId !== payload.videoApprovalId) {
    throw {
      status: 422,
      code: "VIDEO_NOT_APPROVED",
      message: "Video approval not found or invalid approval ID.",
    };
  }

  const connDoc = await db.collection<InstagramConnectionDoc>("instagramConnections").findOne({
    ownerId,
  });
  if (!connDoc || connDoc.state !== "connected" || connDoc.reconciliationOnly) {
    throw {
      status: 422,
      code: "RECONNECT_REQUIRED",
      message: "Active Instagram professional connection is required to publish.",
    };
  }

  if (
    connDoc._id !== payload.destination.connectionId ||
    connDoc.instagramUserId !== payload.destination.instagramUserId ||
    connDoc.destinationEpoch !== payload.destination.destinationEpoch
  ) {
    throw {
      status: 409,
      code: "DESTINATION_CHANGED",
      message: "Instagram account connection has changed or destination epoch mismatched.",
      details: {
        currentEpoch: connDoc.destinationEpoch,
        providedEpoch: payload.destination.destinationEpoch,
      },
    };
  }

  const contentKey = computeContentKey({
    ownerId,
    videoId: video._id,
    instagramUserId: connDoc.instagramUserId!,
    caption,
  });

  const payloadHash = computePayloadHash({
    videoId: video._id,
    videoApprovalId: payload.videoApprovalId,
    outputHash: video.outputHash,
    instagramUserId: connDoc.instagramUserId!,
    destinationEpoch: connDoc.destinationEpoch,
    caption,
    mode,
    scheduleUtc: validatedSchedule ? validatedSchedule.utc.toISOString() : undefined,
  });

  return {
    video: video as GenericEntityDoc & { outputAssetId: string; outputHash: string },
    connDoc,
    contentKey,
    payloadHash,
  };
}

/**
 * U02 POST /api/publish-intents
 * Create or deduplicate a publish intent for an approved video.
 */
export async function createPublishIntent(params: CreatePublishIntentParams): Promise<{
  intent: PublishIntentView;
  deduplicated?: boolean;
}> {
  const {
    ownerId,
    projectId,
    payload,
    mode,
    schedule,
    confirm,
    repostOfIntentId,
    simulateFailurePhase,
  } = params;

  if (confirm !== true) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "confirm: true is required to confirm publication.",
    };
  }

  const now = new Date();
  const { caption, validatedSchedule } = validatePublishModeAndCaption({
    mode,
    schedule,
    rawCaption: payload.caption,
    now,
  });

  const db = await getDb();
  await ensurePublishIndexes(db);

  const { video, connDoc, contentKey, payloadHash } = await validatePublishTargetAndHashes({
    db,
    ownerId,
    projectId,
    payload,
    mode,
    caption,
    validatedSchedule,
    projectNotFoundMessage: "Project not found.",
  });

  // 5. Duplicate Protection:
  // Check if an unresolved intent already exists for this contentKey
  const existingUnresolved = await db.collection<PublishIntentDoc>("publishIntents").findOne({
    ownerId,
    videoId: video._id,
    instagramUserId: connDoc.instagramUserId,
    contentKey,
    unresolved: true,
  });

  if (existingUnresolved) {
    const existingPayload = await db.collection<PublishPayloadDoc>("publishPayloads").findOne({
      _id: existingUnresolved.payloadId,
    });
    if (existingPayload) {
      // If it's mode schedule and the schedule times differ:
      if (
        mode === "schedule" &&
        existingPayload.mode === "schedule" &&
        existingPayload.schedule &&
        validatedSchedule &&
        existingPayload.schedule.utc.getTime() !== validatedSchedule.utc.getTime()
      ) {
        throw {
          status: 409,
          code: "PUBLISH_INTENT_EXISTS",
          message:
            "A publish intent already exists for this video and caption with a different schedule. Use PATCH to update it.",
          details: { existingIntentId: existingUnresolved._id },
        };
      }
      return {
        intent: intentDocToView(existingUnresolved, existingPayload),
        deduplicated: true,
      };
    }
  }

  // Check if this content was already published in the past
  const pastPublished = await db.collection<PublishPayloadDoc>("publishPayloads").findOne({
    ownerId,
    contentKey,
  });

  if (pastPublished) {
    // Check if the associated intent was indeed published
    const pastIntent = await db.collection<PublishIntentDoc>("publishIntents").findOne({
      _id: pastPublished.intentId,
      state: "published",
    });

    if (pastIntent) {
      if (!repostOfIntentId || repostOfIntentId !== pastIntent._id) {
        throw {
          status: 409,
          code: "ALREADY_PUBLISHED",
          message: "This video has already been published to this Instagram account with this caption.",
          details: {
            previousIntentId: pastIntent._id,
            publishedAt: pastIntent.publishedAt?.toISOString(),
          },
        };
      }
    }
  }

  const intentId = generateId("pbi");
  const payloadId = generateId("pbp");

  const dueAt = mode === "schedule" && validatedSchedule ? validatedSchedule.utc : now;
  const retryDeadlineAt = new Date(dueAt.getTime() + 15 * 60 * 1000); // 15-minute retry window

  // 6. Create Payload document
  const payloadDoc: PublishPayloadDoc = {
    _id: payloadId,
    schemaVersion: 1,
    ownerId,
    projectId,
    intentId,
    revision: 1,
    videoId: video._id,
    videoApprovalId: payload.videoApprovalId,
    assetId: video.outputAssetId,
    outputHash: video.outputHash,
    connectionId: connDoc._id,
    instagramUserId: connDoc.instagramUserId!,
    usernameAtApproval: connDoc.username || "creator",
    destinationEpoch: connDoc.destinationEpoch,
    caption,
    mode,
    schedule: validatedSchedule
      ? {
          utc: validatedSchedule.utc,
          localTime: validatedSchedule.localTime,
          timezone: validatedSchedule.timezone,
          utcOffset: validatedSchedule.utcOffset,
        }
      : null,
    approvedBy: ownerId,
    approvedAt: now,
    payloadHash,
    contentKey,
    repostOfIntentId: repostOfIntentId || null,
    createdAt: now,
  };

  // 7. Create Intent document
  const intentDoc: PublishIntentDoc = {
    _id: intentId,
    schemaVersion: 1,
    ownerId,
    projectId,
    revision: 1,
    payloadId,
    payloadRevision: 1,
    videoId: video._id,
    instagramUserId: connDoc.instagramUserId!,
    contentKey,
    state: mode === "schedule" ? "scheduled" : "queued",
    unresolved: true,
    dueAt,
    retryDeadlineAt,
    claim: null,
    submissionBarrier: false,
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<PublishPayloadDoc>("publishPayloads").insertOne(payloadDoc);
  await db.collection<PublishIntentDoc>("publishIntents").insertOne(intentDoc);

  if (mode === "schedule") {
    await db.collection<GenericEntityDoc>("projects").updateOne(
      { _id: projectId },
      { $set: { "flags.scheduled": true, updatedAt: now } }
    );
  }

  // 8. If mode is "now", execute delivery pipeline
  if (mode === "now") {
    const executedIntent = await executePostNow({
      intentId,
      ownerId,
      projectId,
      simulateFailurePhase,
    });
    return {
      intent: intentDocToView(executedIntent, payloadDoc),
    };
  }

  return {
    intent: intentDocToView(intentDoc, payloadDoc),
  };
}

/**
 * Execute Post Now delivery pipeline for an intent.
 * Stages: queued -> claimed -> preparing -> processing -> submitting -> published (or outcome_unknown).
 */
export async function executePostNow(params: {
  intentId: string;
  ownerId: string;
  projectId: string;
  simulateFailurePhase?: "container" | "submission";
}): Promise<PublishIntentDoc> {
  const { intentId, ownerId, projectId, simulateFailurePhase } = params;
  const db = await getDb();
  const now = new Date();

  // Atomically claim the intent
  const fence = Date.now();
  const claimedIntent = await db.collection<PublishIntentDoc>("publishIntents").findOneAndUpdate(
    {
      _id: intentId,
      ownerId,
      state: { $in: ["queued", "scheduled", "claimed"] },
    },
    {
      $set: {
        state: "claimed",
        claim: {
          holder: "web_post_now_worker",
          leaseExpiresAt: new Date(now.getTime() + 5 * 60 * 1000),
          fence,
        },
        updatedAt: now,
      },
      $inc: { revision: 1 },
    },
    { returnDocument: "after" }
  );

  if (!claimedIntent) {
    const current = await db
      .collection<PublishIntentDoc>("publishIntents")
      .findOne({ _id: intentId });
    if (!current) throw new Error("Publish intent disappeared");
    return current;
  }

  const payload = await db.collection<PublishPayloadDoc>("publishPayloads").findOne({
    _id: claimedIntent.payloadId,
  });
  if (!payload) {
    throw new Error("Payload document not found");
  }

  // Record attempt
  const attemptId = generateId("pba");
  const attemptDoc: PublishAttemptDoc = {
    _id: attemptId,
    schemaVersion: 1,
    ownerId,
    projectId,
    intentId,
    payloadId: payload._id,
    attemptNumber: 1,
    fence,
    phase: "container",
    submissionState: "not_started",
    createdAt: now,
    updatedAt: now,
  };
  await db.collection<PublishAttemptDoc>("publishAttempts").insertOne(attemptDoc);

  // Transition to preparing
  await db.collection<PublishIntentDoc>("publishIntents").updateOne(
    { _id: intentId },
    { $set: { state: "preparing", updatedAt: new Date() } }
  );

  const shouldUseLiveMeta =
    process.env.INSTAGRAM_DEV_MOCK !== "true" &&
    process.env.NODE_ENV !== "test" &&
    !simulateFailurePhase;

  const connDoc = shouldUseLiveMeta
    ? await db.collection<InstagramConnectionDoc>("instagramConnections").findOne({ ownerId })
    : null;

  let liveAccessToken: string | null = null;
  if (shouldUseLiveMeta) {
    if (!connDoc || connDoc.state !== "connected" || !connDoc.encryptedToken || !connDoc.instagramUserId) {
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intentId },
        {
          $set: {
            state: "paused_auth",
            error: {
              code: "RECONNECT_REQUIRED",
              message: "Active Instagram professional connection is required to publish.",
            },
            claim: null,
            updatedAt: new Date(),
          },
          $inc: { revision: 1 },
        }
      );
      return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
    }
    try {
      const associatedData = `${ownerId}:${connDoc._id}:instagram_access_token`;
      const decrypted = decryptSecret(connDoc.encryptedToken, associatedData);
      if (decrypted && !decrypted.startsWith("mock_tok_")) {
        liveAccessToken = decrypted;
      }
    } catch {
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intentId },
        {
          $set: {
            state: "paused_auth",
            error: {
              code: "TOKEN_DECRYPT_FAILED",
              message: "Stored Instagram credentials could not be decrypted. Please reconnect Instagram.",
            },
            claim: null,
            updatedAt: new Date(),
          },
          $inc: { revision: 1 },
        }
      );
      return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
    }

    if (!liveAccessToken && process.env.NODE_ENV === "production") {
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intentId },
        {
          $set: {
            state: "paused_auth",
            error: {
              code: "RECONNECT_REQUIRED",
              message: "Connect a real Instagram Creator or Business account in Settings > Integrations before publishing.",
            },
            claim: null,
            updatedAt: new Date(),
          },
          $inc: { revision: 1 },
        }
      );
      return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
    }
  }

  // Generate media grant record for video asset (audit trail + revocability)
  try {
    await createMediaGrant({
      ownerId,
      projectId,
      assetId: payload.assetId,
      purpose: "ingestion",
    });
  } catch {
    await db.collection<PublishIntentDoc>("publishIntents").updateOne(
      { _id: intentId },
      {
        $set: {
          state: "failed_safe",
          error: {
            code: "MEDIA_ACCESS_FAILED",
            message: "Failed to generate media grant for video.",
          },
          claim: null,
          updatedAt: new Date(),
        },
        $inc: { revision: 1 },
      }
    );
    return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
  }

  // ── Live Meta Instagram Graph API Reels Publishing ─────────────────────────
  if (liveAccessToken && connDoc?.instagramUserId) {
    const failSafe = async (code: string, message: string, phase: "container" | "processing" = "container") => {
      const failTime = new Date();
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intentId },
        {
          $set: {
            state: "failed_safe",
            error: { code, message },
            claim: null,
            updatedAt: failTime,
          },
          $inc: { revision: 1 },
        }
      );
      await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
        { _id: attemptId },
        {
          $set: {
            phase,
            submissionState: "failed_safe",
            error: { code, message },
            updatedAt: failTime,
          },
        }
      );
      return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
    };

    const assetDoc = await db
      .collection<{ _id: string; objectKey?: string; ownerId: string; state: string }>("assets")
      .findOne({ _id: payload.assetId, ownerId });

    if (!assetDoc?.objectKey || assetDoc.state !== "ready") {
      return await failSafe("MEDIA_NOT_READY", "Rendered MP4 asset is missing or not ready for Instagram ingestion.");
    }

    let videoUrl: string;
    try {
      // Short-lived direct R2 URL (15m) so Meta's downloader fetches the MP4 without hitting serverless payload limits.
      videoUrl = await createPresignedGetUrl({
        objectKey: assetDoc.objectKey,
        expirySeconds: 900,
        responseContentType: "video/mp4",
      });
    } catch {
      return await failSafe("MEDIA_URL_FAILED", "Failed to generate temporary video URL for Instagram.");
    }

    const igUserId = connDoc.instagramUserId;

    // Phase 1: Create Reels media container
    let containerId = "";
    try {
      const createParams = new URLSearchParams({
        media_type: "REELS",
        video_url: videoUrl,
        caption: payload.caption || "",
        share_to_feed: "true",
        access_token: liveAccessToken,
      });

      const createRes = await fetch(`${META_GRAPH_API_BASE}/${encodeURIComponent(igUserId)}/media`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: createParams.toString(),
        signal: AbortSignal.timeout(30000),
      });

      const createJson = (await createRes.json().catch(() => ({}))) as {
        id?: string;
        error?: { message?: string; code?: number; error_subcode?: number };
      };

      if (!createRes.ok || !createJson.id) {
        const metaMsg = createJson.error?.message || `Meta container creation failed (HTTP ${createRes.status}).`;
        return await failSafe("CONTAINER_CREATION_FAILED", metaMsg);
      }

      containerId = createJson.id;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error while creating Instagram media container.";
      return await failSafe("CONTAINER_CREATION_FAILED", msg);
    }

    await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
      { _id: attemptId },
      { $set: { phase: "processing", containerId, updatedAt: new Date() } }
    );
    await db.collection<PublishIntentDoc>("publishIntents").updateOne(
      { _id: intentId },
      { $set: { state: "processing", updatedAt: new Date() } }
    );

    // Phase 2: Poll container processing status until FINISHED (max ~120s)
    const pollDeadline = Date.now() + 120 * 1000;
    let ready = false;
    let lastStatus = "IN_PROGRESS";
    while (Date.now() < pollDeadline) {
      try {
        const statusUrl = new URL(`${META_GRAPH_API_BASE}/${encodeURIComponent(containerId)}`);
        statusUrl.searchParams.set("fields", "status_code,status");
        statusUrl.searchParams.set("access_token", liveAccessToken);

        const statusRes = await fetch(statusUrl.toString(), {
          signal: AbortSignal.timeout(15000),
        });
        const statusJson = (await statusRes.json().catch(() => ({}))) as {
          status_code?: string;
          status?: string;
          error?: { message?: string };
        };

        if (!statusRes.ok) {
          return await failSafe(
            "CONTAINER_STATUS_FAILED",
            statusJson.error?.message || `Failed to poll Instagram media status (HTTP ${statusRes.status}).`,
            "processing"
          );
        }

        const code = String(statusJson.status_code || "").toUpperCase();
        if (code) lastStatus = code;

        if (code === "FINISHED" || code === "PUBLISHED") {
          ready = true;
          break;
        }
        if (code === "ERROR" || code === "EXPIRED") {
          return await failSafe(
            "CONTAINER_PROCESSING_FAILED",
            statusJson.status || `Instagram rejected or failed to process the video (${code}).`,
            "processing"
          );
        }
      } catch {
        // Transient poll network failure — continue until pollDeadline
      }
      await new Promise((r) => setTimeout(r, 4000));
    }

    if (!ready) {
      return await failSafe(
        "CONTAINER_PROCESSING_TIMEOUT",
        `Instagram video processing did not complete in time (last status: ${lastStatus}).`,
        "processing"
      );
    }

    // Phase 3: Persist submissionBarrier before calling media_publish
    const submissionTime = new Date();
    await db.collection<PublishIntentDoc>("publishIntents").updateOne(
      { _id: intentId },
      { $set: { submissionBarrier: true, state: "submitting", updatedAt: submissionTime } }
    );
    await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
      { _id: attemptId },
      {
        $set: {
          phase: "publish",
          submissionState: "request_started",
          requestStartedAt: submissionTime,
          updatedAt: submissionTime,
        },
      }
    );

    let providerMediaId = "";
    try {
      const pubParams = new URLSearchParams({
        creation_id: containerId,
        access_token: liveAccessToken,
      });
      const pubRes = await fetch(`${META_GRAPH_API_BASE}/${encodeURIComponent(igUserId)}/media_publish`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: pubParams.toString(),
        signal: AbortSignal.timeout(30000),
      });
      const pubJson = (await pubRes.json().catch(() => ({}))) as {
        id?: string;
        error?: { message?: string };
      };

      if (pubRes.status >= 400 && pubRes.status < 500 && pubJson.error) {
        return await failSafe("PUBLISH_REJECTED", pubJson.error.message || `Instagram publish rejected (HTTP ${pubRes.status}).`, "processing");
      }

      if (!pubRes.ok || !pubJson.id) {
        throw new Error(pubJson.error?.message || `Ambiguous Instagram publish response (HTTP ${pubRes.status}).`);
      }

      providerMediaId = pubJson.id;
    } catch (err: unknown) {
      const unknownTime = new Date();
      const msg = err instanceof Error ? err.message : "Provider timeout occurred after submission barrier.";
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intentId },
        {
          $set: {
            state: "outcome_unknown",
            error: {
              code: "OUTCOME_UNKNOWN",
              message: `${msg} Verify on Instagram before retrying to avoid duplicate posts.`,
            },
            claim: null,
            updatedAt: unknownTime,
          },
          $inc: { revision: 1 },
        }
      );
      await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
        { _id: attemptId },
        { $set: { submissionState: "outcome_unknown", error: { code: "OUTCOME_UNKNOWN", message: msg }, updatedAt: unknownTime } }
      );
      return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
    }

    // Phase 4: Best-effort permalink lookup (never fail an already-published Reel)
    let permalink: string | null = null;
    try {
      const permUrl = new URL(`${META_GRAPH_API_BASE}/${encodeURIComponent(providerMediaId)}`);
      permUrl.searchParams.set("fields", "permalink,shortcode");
      permUrl.searchParams.set("access_token", liveAccessToken);
      const permRes = await fetch(permUrl.toString(), { signal: AbortSignal.timeout(10000) });
      if (permRes.ok) {
        const permJson = (await permRes.json().catch(() => ({}))) as {
          permalink?: string;
          shortcode?: string;
        };
        permalink =
          permJson.permalink ||
          (permJson.shortcode ? `https://www.instagram.com/reel/${permJson.shortcode}/` : null);
      }
    } catch {
      // Leave permalink null when Meta lookup is slow; publication already succeeded.
    }

    const publishedAt = new Date();
    const finalLiveIntent = await db.collection<PublishIntentDoc>("publishIntents").findOneAndUpdate(
      { _id: intentId },
      {
        $set: {
          state: "published",
          unresolved: false,
          publishedAt,
          providerMediaId,
          permalink,
          error: null,
          claim: null,
          updatedAt: publishedAt,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );

    await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
      { _id: attemptId },
      {
        $set: {
          submissionState: "confirmed",
          providerMediaId,
          ...(permalink ? { permalink } : {}),
          updatedAt: publishedAt,
        },
      }
    );

    await db.collection<GenericEntityDoc>("projects").updateOne(
      { _id: projectId },
      { $set: { "flags.published": true, updatedAt: publishedAt } }
    );

    return finalLiveIntent!;
  }

  // Simulated failure in container phase (dev/test only)
  if (simulateFailurePhase === "container") {
    await db.collection<PublishIntentDoc>("publishIntents").updateOne(
      { _id: intentId },
      {
        $set: {
          state: "failed_safe",
          error: {
            code: "CONTAINER_CREATION_FAILED",
            message: "Simulated container creation error.",
          },
          updatedAt: new Date(),
        },
      }
    );
    return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
  }

  // Phase 1: Create Meta media container
  const containerId = `17899${crypto.randomBytes(6).toString("hex")}`;

  await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
    { _id: attemptId },
    {
      $set: {
        phase: "processing",
        containerId,
        updatedAt: new Date(),
      },
    }
  );

  // Transition state to processing
  await db.collection<PublishIntentDoc>("publishIntents").updateOne(
    { _id: intentId },
    { $set: { state: "processing", updatedAt: new Date() } }
  );

  // Phase 2: Processing (in mock/dev, completes immediately)
  // Phase 3: Set submissionBarrier before calling media_publish
  const submissionTime = new Date();
  await db.collection<PublishIntentDoc>("publishIntents").updateOne(
    { _id: intentId },
    {
      $set: {
        submissionBarrier: true,
        state: "submitting",
        updatedAt: submissionTime,
      },
    }
  );

  await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
    { _id: attemptId },
    {
      $set: {
        phase: "publish",
        submissionState: "request_started",
        requestStartedAt: submissionTime,
        updatedAt: submissionTime,
      },
    }
  );

  // Simulated failure in submission phase (unknown outcome protection)
  if (simulateFailurePhase === "submission") {
    await db.collection<PublishIntentDoc>("publishIntents").updateOne(
      { _id: intentId },
      {
        $set: {
          state: "outcome_unknown",
          error: {
            code: "OUTCOME_UNKNOWN",
            message:
              "Provider timeout occurred after submission barrier. Verification in progress.",
          },
          updatedAt: new Date(),
        },
      }
    );

    await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
      { _id: attemptId },
      {
        $set: {
          submissionState: "outcome_unknown",
          updatedAt: new Date(),
        },
      }
    );

    return (await db.collection<PublishIntentDoc>("publishIntents").findOne({ _id: intentId }))!;
  }

  // Phase 4: Confirmed publication
  const reelShortcode = crypto.randomBytes(5).toString("base64url");
  const providerMediaId = `17998${crypto.randomBytes(6).toString("hex")}`;
  const permalink = `https://www.instagram.com/reel/${reelShortcode}/`;
  const publishedAt = new Date();

  const finalIntent = await db
    .collection<PublishIntentDoc>("publishIntents")
    .findOneAndUpdate(
      { _id: intentId },
      {
        $set: {
          state: "published",
          unresolved: false,
          publishedAt,
          providerMediaId,
          permalink,
          error: null,
          claim: null,
          updatedAt: publishedAt,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );

  await db.collection<PublishAttemptDoc>("publishAttempts").updateOne(
    { _id: attemptId },
    {
      $set: {
        submissionState: "confirmed",
        providerMediaId,
        permalink,
        updatedAt: publishedAt,
      },
    }
  );

  // Update project flags: published = true
  await db.collection<GenericEntityDoc>("projects").updateOne(
    { _id: projectId },
    {
      $set: {
        "flags.published": true,
        updatedAt: publishedAt,
      },
    }
  );

  return finalIntent!;
}

/**
 * U04 GET /api/publish-intents/:id
 */
export async function getPublishIntent(
  ownerId: string,
  intentId: string
): Promise<PublishIntentView | null> {
  const db = await getDb();
  await ensurePublishIndexes(db);

  const intent = await db.collection<PublishIntentDoc>("publishIntents").findOne({
    _id: intentId,
    ownerId,
  });
  if (!intent) return null;

  const payload = await db.collection<PublishPayloadDoc>("publishPayloads").findOne({
    _id: intent.payloadId,
  });
  if (!payload) return null;

  return intentDocToView(intent, payload);
}

/**
 * U03 GET /api/projects/:id/publish-intents
 */
export async function getProjectPublishIntents(params: {
  ownerId: string;
  projectId: string;
  limit?: number;
  cursor?: string;
}): Promise<{
  data: PublishIntentView[];
  nextCursor?: string | null;
  hasMore: boolean;
}> {
  const { ownerId, projectId, limit = 20, cursor } = params;
  const db = await getDb();
  await ensurePublishIndexes(db);

  const project = await db.collection<GenericEntityDoc>("projects").findOne({
    _id: projectId,
    ownerId,
    deletedAt: null,
  });
  if (!project) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Project not found.",
    };
  }

  const query: Record<string, unknown> = {
    ownerId,
    projectId,
  };

  if (cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      query._id = { $lt: decoded.id };
    } catch {
      throw {
        status: 400,
        code: "INVALID_CURSOR",
        message: "Invalid pagination cursor.",
      };
    }
  }

  const take = Math.min(Math.max(limit, 1), 50);
  const intents = await db
    .collection<PublishIntentDoc>("publishIntents")
    .find(query)
    .sort({ _id: -1 })
    .limit(take + 1)
    .toArray();

  const hasMore = intents.length > take;
  const pageItems = hasMore ? intents.slice(0, take) : intents;

  const views: PublishIntentView[] = [];
  for (const intent of pageItems) {
    const payload = await db.collection<PublishPayloadDoc>("publishPayloads").findOne({
      _id: intent.payloadId,
    });
    if (payload) {
      views.push(intentDocToView(intent, payload));
    }
  }

  let nextCursor: string | null = null;
  if (hasMore && pageItems.length > 0) {
    const last = pageItems[pageItems.length - 1];
    nextCursor = Buffer.from(JSON.stringify({ id: last._id })).toString("base64url");
  }

  return {
    data: views,
    nextCursor,
    hasMore,
  };
}

/**
 * U01 POST /api/projects/:id/post-caption
 * AI post-caption generation assistant.
 */
export async function generatePostCaption(params: {
  ownerId: string;
  projectId: string;
  videoId: string;
  expectedOutputHash: string;
  instruction?: string;
}): Promise<{ caption: string; hashtags: string[] }> {
  const { ownerId, projectId, videoId, expectedOutputHash, instruction } = params;
  const db = await getDb();

  const project = await db
    .collection<GenericEntityDoc>("projects")
    .findOne({ _id: projectId, ownerId, deletedAt: null });
  if (!project) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Project not found.",
    };
  }

  const video = await db.collection<GenericEntityDoc>("videos").findOne({
    _id: videoId,
    projectId,
    ownerId,
  });
  if (!video) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Video not found.",
    };
  }

  if (
    !video.outputAssetId &&
    video.state !== "ready_for_review" &&
    video.state !== "approved"
  ) {
    throw {
      status: 422,
      code: "VIDEO_NOT_READY",
      message: "Video is not ready for caption generation.",
    };
  }

  if (video.outputHash && video.outputHash !== expectedOutputHash) {
    throw {
      status: 409,
      code: "HASH_MISMATCH",
      message: "Video output hash has changed.",
    };
  }

  const title = project.name || "Educational Explainer";

  // Default suggested hashtags
  const hashtags = [
    "#EducationalReels",
    "#LearnWithReels",
    "#ScienceExplained",
    "#QuickLearning",
    "#STEM",
  ];

  const baseCaption = `${title}: A complete visual explainer in 75 seconds! 🚀\n\nDrop your thoughts below and share with someone who loves learning! 👇\n\n${hashtags.join(" ")}`;

  return {
    caption: instruction ? `${baseCaption}\n\nNote: ${instruction}` : baseCaption,
    hashtags,
  };
}

export interface ReplacePublishIntentParams {
  ownerId: string;
  intentId: string;
  expectedRevision: number;
  payload: PublishPayloadInput;
  mode: "now" | "schedule";
  schedule?: ScheduleInput;
  confirm: boolean;
  simulateFailurePhase?: "container" | "submission";
}

/**
 * U05 PATCH /api/publish-intents/:id
 * Full replacement of a publish intent payload with CAS revision check.
 */
export async function replacePublishIntent(
  params: ReplacePublishIntentParams
): Promise<PublishIntentView> {
  const {
    ownerId,
    intentId,
    expectedRevision,
    payload,
    mode,
    schedule,
    confirm,
    simulateFailurePhase,
  } = params;

  if (typeof expectedRevision !== "number" || expectedRevision < 1) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "expectedRevision must be an integer >= 1.",
    };
  }

  if (confirm !== true) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "confirm: true is required to confirm intent replacement.",
    };
  }

  const now = new Date();
  const { caption, validatedSchedule } = validatePublishModeAndCaption({
    mode,
    schedule,
    rawCaption: payload.caption,
    now,
  });

  const db = await getDb();
  await ensurePublishIndexes(db);

  // 1. Fetch existing intent
  const intentDoc = await db.collection<PublishIntentDoc>("publishIntents").findOne({
    _id: intentId,
    ownerId,
  });

  if (!intentDoc) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Publish intent not found.",
    };
  }

  // 2. CAS revision check
  if (intentDoc.revision !== expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Publish intent has changed in another session. Please reload and review.",
      details: { currentRevision: intentDoc.revision },
    };
  }

  // 3. Check intent state: cannot replace if already claimed/in delivery, cancelled, or outcome_unknown
  if (
    ["claimed", "preparing", "processing", "submitting", "published"].includes(
      intentDoc.state
    )
  ) {
    throw {
      status: 409,
      code: "INTENT_ALREADY_CLAIMED",
      message: "Publish intent has already begun delivery and cannot be edited.",
    };
  }

  if (intentDoc.state === "cancelled") {
    throw {
      status: 409,
      code: "INTENT_NOT_RETRYABLE",
      message: "Cancelled publish intents cannot be edited.",
    };
  }

  if (intentDoc.state === "outcome_unknown") {
    throw {
      status: 409,
      code: "OUTCOME_UNKNOWN",
      message: "Publish intent outcome is unknown and cannot be replaced.",
    };
  }

  // 4-7. Validate project, video, approval, Instagram connection, and compute canonical hashes
  const { video, connDoc, contentKey, payloadHash } = await validatePublishTargetAndHashes({
    db,
    ownerId,
    projectId: intentDoc.projectId,
    payload,
    mode,
    caption,
    validatedSchedule,
    projectNotFoundMessage: "Project not found or has been deleted.",
  });

  // 8. Fetch previous payload to track revision
  const previousPayload = await db
    .collection<PublishPayloadDoc>("publishPayloads")
    .findOne({ _id: intentDoc.payloadId });

  const newPayloadId = generateId("pbp");
  const newPayloadRevision = (previousPayload?.revision || 1) + 1;

  const dueAt = mode === "schedule" && validatedSchedule ? validatedSchedule.utc : now;
  const retryDeadlineAt = new Date(dueAt.getTime() + 15 * 60 * 1000);

  // 9. Insert new payload revision
  const newPayloadDoc: PublishPayloadDoc = {
    _id: newPayloadId,
    schemaVersion: 1,
    ownerId,
    projectId: intentDoc.projectId,
    intentId,
    revision: newPayloadRevision,
    videoId: video._id,
    videoApprovalId: payload.videoApprovalId,
    assetId: video.outputAssetId,
    outputHash: video.outputHash,
    connectionId: connDoc._id,
    instagramUserId: connDoc.instagramUserId!,
    usernameAtApproval: connDoc.username || "creator",
    destinationEpoch: connDoc.destinationEpoch,
    caption,
    mode,
    schedule: validatedSchedule
      ? {
          utc: validatedSchedule.utc,
          localTime: validatedSchedule.localTime,
          timezone: validatedSchedule.timezone,
          utcOffset: validatedSchedule.utcOffset,
        }
      : null,
    approvedBy: ownerId,
    approvedAt: now,
    payloadHash,
    contentKey,
    supersedesPayloadId: previousPayload?._id || null,
    createdAt: now,
  };

  await db.collection<PublishPayloadDoc>("publishPayloads").insertOne(newPayloadDoc);

  // 10. Atomically update intent with CAS
  const updatedIntent = await db
    .collection<PublishIntentDoc>("publishIntents")
    .findOneAndUpdate(
      {
        _id: intentId,
        ownerId,
        revision: expectedRevision,
        state: {
          $nin: [
            "claimed",
            "preparing",
            "processing",
            "submitting",
            "published",
            "cancelled",
            "outcome_unknown",
          ],
        },
      },
      {
        $set: {
          payloadId: newPayloadId,
          payloadRevision: newPayloadRevision,
          videoId: video._id,
          instagramUserId: connDoc.instagramUserId!,
          contentKey,
          state: mode === "now" ? "queued" : "scheduled",
          unresolved: true,
          dueAt,
          retryDeadlineAt,
          claim: null,
          error: null,
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );

  if (!updatedIntent) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Publish intent could not be updated due to a concurrent state change.",
    };
  }

  // 11. Sync project scheduled flag
  const remainingScheduled = await db.collection("publishIntents").countDocuments({
    projectId: intentDoc.projectId,
    state: "scheduled",
    unresolved: true,
  });
  await db.collection<GenericEntityDoc>("projects").updateOne(
    { _id: intentDoc.projectId },
    { $set: { "flags.scheduled": remainingScheduled > 0, updatedAt: now } }
  );

  // 12. If mode switched to "now", immediately execute delivery
  if (mode === "now") {
    const executed = await executePostNow({
      intentId,
      ownerId,
      projectId: intentDoc.projectId,
      simulateFailurePhase,
    });
    return intentDocToView(executed, newPayloadDoc);
  }

  return intentDocToView(updatedIntent, newPayloadDoc);
}

/**
 * U06 POST /api/publish-intents/:id/cancel
 * Cancel a pending scheduled/queued publish intent with CAS revision check.
 */
export async function cancelPublishIntent(params: {
  ownerId: string;
  intentId: string;
  expectedRevision: number;
}): Promise<PublishIntentView> {
  const { ownerId, intentId, expectedRevision } = params;

  if (typeof expectedRevision !== "number" || expectedRevision < 1) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "expectedRevision must be an integer >= 1.",
    };
  }

  const db = await getDb();
  await ensurePublishIndexes(db);
  const now = new Date();

  const intentDoc = await db.collection<PublishIntentDoc>("publishIntents").findOne({
    _id: intentId,
    ownerId,
  });

  if (!intentDoc) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Publish intent not found.",
    };
  }

  // Check project tombstone
  const project = await db.collection<GenericEntityDoc>("projects").findOne({
    _id: intentDoc.projectId,
    ownerId,
    deletedAt: null,
  });
  if (!project) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Project not found or has been deleted.",
    };
  }

  // Already cancelled idempotently returns view
  if (intentDoc.state === "cancelled") {
    const payload = await db
      .collection<PublishPayloadDoc>("publishPayloads")
      .findOne({ _id: intentDoc.payloadId });
    return intentDocToView(intentDoc, payload!);
  }

  // CAS revision check
  if (intentDoc.revision !== expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Publish intent revision conflict.",
      details: { currentRevision: intentDoc.revision },
    };
  }

  // Cannot cancel if delivery has already started
  if (
    ["claimed", "preparing", "processing", "submitting", "published"].includes(
      intentDoc.state
    )
  ) {
    throw {
      status: 409,
      code: "INTENT_ALREADY_CLAIMED",
      message: "Publish intent has already begun delivery and cannot be cancelled.",
    };
  }

  if (intentDoc.state === "outcome_unknown") {
    throw {
      status: 409,
      code: "OUTCOME_UNKNOWN",
      message: "Unknown outcome intents cannot be cancelled without reconciliation.",
    };
  }

  const cancelled = await db
    .collection<PublishIntentDoc>("publishIntents")
    .findOneAndUpdate(
      {
        _id: intentId,
        ownerId,
        revision: expectedRevision,
        state: {
          $nin: [
            "claimed",
            "preparing",
            "processing",
            "submitting",
            "published",
            "outcome_unknown",
          ],
        },
      },
      {
        $set: {
          state: "cancelled",
          unresolved: false,
          claim: null,
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );

  if (!cancelled) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Publish intent could not be cancelled due to a concurrent state change.",
    };
  }

  // Update project flags
  const remainingScheduled = await db.collection("publishIntents").countDocuments({
    projectId: intentDoc.projectId,
    state: "scheduled",
    unresolved: true,
  });
  await db.collection<GenericEntityDoc>("projects").updateOne(
    { _id: intentDoc.projectId },
    { $set: { "flags.scheduled": remainingScheduled > 0, updatedAt: now } }
  );

  const payload = await db
    .collection<PublishPayloadDoc>("publishPayloads")
    .findOne({ _id: cancelled.payloadId });
  return intentDocToView(cancelled, payload!);
}

/**
 * U07 POST /api/publish-intents/:id/retry
 * Safe retry for intents in failed_safe or paused_auth states within the 15-minute retry window.
 */
export async function retryPublishIntent(params: {
  ownerId: string;
  intentId: string;
  expectedRevision: number;
  confirm: boolean;
  simulateFailurePhase?: "container" | "submission";
}): Promise<PublishIntentView> {
  const { ownerId, intentId, expectedRevision, confirm, simulateFailurePhase } = params;

  if (confirm !== true) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "confirm: true is required to retry publishing.",
    };
  }

  if (typeof expectedRevision !== "number" || expectedRevision < 1) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "expectedRevision must be an integer >= 1.",
    };
  }

  const db = await getDb();
  await ensurePublishIndexes(db);
  const now = new Date();

  const intentDoc = await db.collection<PublishIntentDoc>("publishIntents").findOne({
    _id: intentId,
    ownerId,
  });

  if (!intentDoc) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Publish intent not found.",
    };
  }

  const project = await db.collection<GenericEntityDoc>("projects").findOne({
    _id: intentDoc.projectId,
    ownerId,
    deletedAt: null,
  });
  if (!project) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Project not found or has been deleted.",
    };
  }

  if (intentDoc.revision !== expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Publish intent revision conflict.",
      details: { currentRevision: intentDoc.revision },
    };
  }

  if (intentDoc.state === "outcome_unknown") {
    throw {
      status: 409,
      code: "OUTCOME_UNKNOWN",
      message: "Unknown outcome intents cannot be retried without reconciliation.",
    };
  }

  if (intentDoc.state !== "failed_safe" && intentDoc.state !== "paused_auth") {
    throw {
      status: 409,
      code: "INTENT_NOT_RETRYABLE",
      message: `Intent in state '${intentDoc.state}' is not retryable.`,
    };
  }

  // 15-minute retry window check
  if (now.getTime() > intentDoc.retryDeadlineAt.getTime()) {
    throw {
      status: 409,
      code: "RETRY_WINDOW_EXPIRED",
      message:
        "15-minute retry window expired. Please select a new schedule time or post now via replacement.",
    };
  }

  const payloadDoc = await db
    .collection<PublishPayloadDoc>("publishPayloads")
    .findOne({ _id: intentDoc.payloadId });
  if (!payloadDoc) {
    throw new Error("Payload document not found.");
  }

  // Re-check Instagram connection
  const connDoc = await db
    .collection<InstagramConnectionDoc>("instagramConnections")
    .findOne({ ownerId });
  if (!connDoc || connDoc.state !== "connected" || connDoc.reconciliationOnly) {
    throw {
      status: 422,
      code: "RECONNECT_REQUIRED",
      message: "Active Instagram professional connection is required to retry publishing.",
    };
  }

  if (connDoc.destinationEpoch !== payloadDoc.destinationEpoch) {
    throw {
      status: 409,
      code: "DESTINATION_CHANGED",
      message: "Instagram account has changed since intent was created.",
      details: {
        currentEpoch: connDoc.destinationEpoch,
        intentEpoch: payloadDoc.destinationEpoch,
      },
    };
  }

  // Re-check video asset
  const video = await db.collection<GenericEntityDoc>("videos").findOne({
    _id: payloadDoc.videoId,
    projectId: intentDoc.projectId,
    ownerId,
  });
  if (!video || !video.outputHash || video.outputHash !== payloadDoc.outputHash) {
    throw {
      status: 409,
      code: "HASH_MISMATCH",
      message: "Video output asset changed.",
    };
  }

  const isFutureSchedule =
    payloadDoc.mode === "schedule" && intentDoc.dueAt.getTime() > now.getTime();
  const nextState = isFutureSchedule ? "scheduled" : "queued";

  const updated = await db
    .collection<PublishIntentDoc>("publishIntents")
    .findOneAndUpdate(
      {
        _id: intentId,
        ownerId,
        revision: expectedRevision,
        state: { $in: ["failed_safe", "paused_auth"] },
      },
      {
        $set: {
          state: nextState,
          unresolved: true,
          error: null,
          claim: null,
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );

  if (!updated) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Concurrent modification during retry.",
    };
  }

  if (nextState === "queued") {
    const executed = await executePostNow({
      intentId,
      ownerId,
      projectId: intentDoc.projectId,
      simulateFailurePhase,
    });
    return intentDocToView(executed, payloadDoc);
  }

  return intentDocToView(updated, payloadDoc);
}

/**
 * Process due scheduled publish intents (System Design §12.4).
 * Scans intents where state: 'scheduled', dueAt <= now, unresolved: true.
 * Enforces 15-minute lateness window, atomic claim lease, destination health, and delivery execution.
 */
export async function processDuePublishIntents(
  options: { maxBatch?: number; now?: Date } = {}
): Promise<{
  processed: number;
  published: number;
  expired: number;
  paused: number;
}> {
  const db = await getDb();
  await ensurePublishIndexes(db);
  const now = options.now || new Date();
  const limit = options.maxBatch || 20;

  const dueIntents = await db
    .collection<PublishIntentDoc>("publishIntents")
    .find({
      state: "scheduled",
      dueAt: { $lte: now },
      unresolved: true,
    })
    .sort({ dueAt: 1 })
    .limit(limit)
    .toArray();

  let processed = 0;
  let published = 0;
  let expired = 0;
  let paused = 0;

  for (const intent of dueIntents) {
    processed++;

    // 1. Check 15-minute lateness window:
    if (now.getTime() > intent.retryDeadlineAt.getTime()) {
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intent._id, state: "scheduled" },
        {
          $set: {
            state: "needs_attention",
            error: {
              code: "RETRY_WINDOW_EXPIRED",
              message:
                "15-minute scheduling window expired before delivery began. Please select a new time.",
            },
            updatedAt: now,
          },
          $inc: { revision: 1 },
        }
      );

      // Project flags
      const remainingScheduled = await db.collection("publishIntents").countDocuments({
        projectId: intent.projectId,
        state: "scheduled",
        unresolved: true,
      });
      await db.collection<GenericEntityDoc>("projects").updateOne(
        { _id: intent.projectId },
        {
          $set: {
            "flags.scheduled": remainingScheduled > 0,
            "flags.needsAttention": true,
            updatedAt: now,
          },
        }
      );

      expired++;
      continue;
    }

    // 2. Claim intent atomically
    const fence = Date.now();
    const claimed = await db
      .collection<PublishIntentDoc>("publishIntents")
      .findOneAndUpdate(
        {
          _id: intent._id,
          state: "scheduled",
          unresolved: true,
        },
        {
          $set: {
            state: "claimed",
            claim: {
              holder: "scheduler_scanner",
              leaseExpiresAt: new Date(now.getTime() + 5 * 60 * 1000),
              fence,
            },
            updatedAt: now,
          },
          $inc: { revision: 1 },
        },
        { returnDocument: "after" }
      );

    if (!claimed) {
      continue;
    }

    // 3. Recheck project existence & tombstone
    const project = await db.collection<GenericEntityDoc>("projects").findOne({
      _id: intent.projectId,
      ownerId: intent.ownerId,
      deletedAt: null,
    });

    if (!project) {
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intent._id },
        {
          $set: {
            state: "cancelled",
            unresolved: false,
            error: { code: "PROJECT_DELETED", message: "Project was deleted." },
            updatedAt: now,
          },
        }
      );
      continue;
    }

    // 4. Recheck Instagram connection
    const payloadDoc = await db
      .collection<PublishPayloadDoc>("publishPayloads")
      .findOne({ _id: intent.payloadId });
    if (!payloadDoc) continue;

    const connDoc = await db
      .collection<InstagramConnectionDoc>("instagramConnections")
      .findOne({ ownerId: intent.ownerId });

    if (!connDoc || connDoc.state !== "connected" || connDoc.reconciliationOnly) {
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intent._id },
        {
          $set: {
            state: "paused_auth",
            error: {
              code: "RECONNECT_REQUIRED",
              message: "Active Instagram professional connection is required to publish.",
            },
            claim: null,
            updatedAt: now,
          },
        }
      );
      paused++;
      continue;
    }

    if (connDoc.destinationEpoch !== payloadDoc.destinationEpoch) {
      await db.collection<PublishIntentDoc>("publishIntents").updateOne(
        { _id: intent._id },
        {
          $set: {
            state: "paused_auth",
            error: {
              code: "DESTINATION_CHANGED",
              message: "Instagram destination changed since schedule was approved.",
            },
            claim: null,
            updatedAt: now,
          },
        }
      );
      paused++;
      continue;
    }

    // 5. Execute delivery pipeline
    try {
      const finalDoc = await executePostNow({
        intentId: intent._id,
        ownerId: intent.ownerId,
        projectId: intent.projectId,
      });

      if (finalDoc.state === "published") {
        published++;
      }

      // Sync project flags: if no other scheduled, set flags.scheduled = false
      const remainingScheduled = await db
        .collection("publishIntents")
        .countDocuments({
          projectId: intent.projectId,
          state: "scheduled",
          unresolved: true,
        });
      await db.collection<GenericEntityDoc>("projects").updateOne(
        { _id: intent.projectId },
        { $set: { "flags.scheduled": remainingScheduled > 0, updatedAt: now } }
      );
    } catch (err: unknown) {
      console.warn("Notice: Delivery execution in scheduler scanner encountered error:", err);
    }
  }

  return { processed, published, expired, paused };
}
