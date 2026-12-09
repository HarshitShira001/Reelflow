import crypto from "node:crypto";
import type { Db, Filter } from "mongodb";
import { getDb, getClient } from "./mongodb.ts";
import { generateId } from "./auth.ts";
import type { PreferencesDoc } from "./preferences.ts";
import type { PlanV2 } from "./storyboards.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProjectDoc {
  _id: string;
  schemaVersion: number;
  ownerId: string;
  title: string;
  revision: number;
  draftRevision: number;
  conversationId: string;
  currentStoryboardId: string | null;
  latestReadyVideoId: string | null;
  selectedVideoId: string | null;
  activeJobId: string | null;
  deletedAt: Date | null;
  flags: {
    drafts: boolean;
    ready: boolean;
    scheduled: boolean;
    published: boolean;
    needsAttention: boolean;
  };
  contentRevision: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DraftDoc {
  _id: string;
  schemaVersion: number;
  ownerId: string;
  projectId: string;
  revision: number;
  topic: string;
  audience: string;
  notes: string;
  voicePreset: string;
  editablePlan: PlanV2 | null;
  sourceStoryboardId: string | null;
  planStale: boolean;
  contentHash: string;
  canonicalizationVersion: number;
  validationIssues: Array<{ path: string; code: string; message: string }>;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConversationDoc {
  _id: string;
  schemaVersion: number;
  ownerId: string;
  projectId: string;
  kind: "project";
  nextSequence: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectView {
  id: string;
  title: string;
  revision: number;
  draftRevision: number;
  conversationId: string;
  currentStoryboardId: string | null;
  latestReadyVideoId: string | null;
  selectedVideoId: string | null;
  activeJobId: string | null;
  flags: {
    drafts: boolean;
    ready: boolean;
    scheduled: boolean;
    published: boolean;
    needsAttention: boolean;
  };
  createdAt: string;
  updatedAt: string;
  topic?: string | null;
  learningObjective?: string | null;
  durationSeconds?: number | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_TITLE = "Untitled video";
const MAX_TITLE_LENGTH = 100;
const MIN_TITLE_LENGTH = 1;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 50;
const MIN_PAGE_LIMIT = 1;
const CURSOR_MAX_LENGTH = 2048;
const CURSOR_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// HMAC key for cursor signing — derived from env (or dev-only fallback outside production)
function getCursorSecret(): string {
  if (process.env.CURSOR_SECRET) return process.env.CURSOR_SECRET;
  if (process.env.NODE_ENV === "production") {
    throw new Error("CURSOR_SECRET environment variable is required in production.");
  }
  return "reelflow-cursor-secret-dev-only";
}

const VALID_FILTERS = ["all", "drafts", "ready", "scheduled", "published", "needs_attention"] as const;
type ProjectFilter = (typeof VALID_FILTERS)[number];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function projectDocToView(
  doc: ProjectDoc,
  extra?: {
    topic?: string | null;
    learningObjective?: string | null;
    durationSeconds?: number | null;
  }
): ProjectView {
  return {
    id: doc._id,
    title: doc.title,
    revision: doc.revision,
    draftRevision: doc.draftRevision,
    conversationId: doc.conversationId,
    currentStoryboardId: doc.currentStoryboardId,
    latestReadyVideoId: doc.latestReadyVideoId,
    selectedVideoId: doc.selectedVideoId,
    activeJobId: doc.activeJobId,
    flags: doc.flags,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    topic: extra?.topic ?? null,
    learningObjective: extra?.learningObjective ?? null,
    durationSeconds: extra?.durationSeconds ?? null,
  };
}

/**
 * Compute SHA-256 of an empty canonical draft for initial contentHash.
 */
function computeEmptyDraftHash(voicePreset: string = "daniel-test"): string {
  const canonical = JSON.stringify({
    canonicalizationVersion: 1,
    topic: "",
    audience: "",
    notes: "",
    voicePreset,
    editablePlan: null,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Validate title: trimmed, 1–100 Unicode code points.
 */
function validateTitle(title: unknown): string {
  if (title !== undefined && title !== null && typeof title !== "string") {
    throw { status: 422, code: "VALIDATION_FAILED", message: "Title must be a string." };
  }
  const trimmed = typeof title === "string" ? title.trim() : "";
  if (!trimmed) return DEFAULT_TITLE;
  const codePointLength = [...trimmed].length;
  if (codePointLength < MIN_TITLE_LENGTH || codePointLength > MAX_TITLE_LENGTH) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: `Title must be between ${MIN_TITLE_LENGTH} and ${MAX_TITLE_LENGTH} characters.`,
      fieldErrors: [{ path: "title", code: "LENGTH_OUT_OF_RANGE", message: `Use 1–${MAX_TITLE_LENGTH} characters.` }],
    };
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Cursor utilities — HMAC-signed, owner-bound, filter-bound, expiring
// ---------------------------------------------------------------------------

interface CursorPayload {
  ownerId: string;
  filter: ProjectFilter;
  updatedAt: string; // ISO
  id: string;
  exp: number; // epoch ms
}

function signCursor(payload: CursorPayload): string {
  const json = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", getCursorSecret()).update(json).digest("hex");
  const raw = json + "." + sig;
  return Buffer.from(raw).toString("base64url");
}

function verifyCursor(encoded: string, ownerId: string, filter: ProjectFilter): CursorPayload {
  if (encoded.length > CURSOR_MAX_LENGTH) {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor is too long." };
  }

  let raw: string;
  try {
    raw = Buffer.from(encoded, "base64url").toString("utf-8");
  } catch {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor is malformed." };
  }

  const dotIdx = raw.lastIndexOf(".");
  if (dotIdx === -1) {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor is malformed." };
  }

  const jsonPart = raw.substring(0, dotIdx);
  const sigPart = raw.substring(dotIdx + 1);

  const expectedSig = crypto.createHmac("sha256", getCursorSecret()).update(jsonPart).digest("hex");

  if (!crypto.timingSafeEqual(Buffer.from(sigPart, "hex"), Buffer.from(expectedSig, "hex"))) {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor is invalid." };
  }

  let payload: CursorPayload;
  try {
    payload = JSON.parse(jsonPart);
  } catch {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor is malformed." };
  }

  if (payload.ownerId !== ownerId) {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor does not match the current user." };
  }

  if (payload.filter !== filter) {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor does not match the current filter." };
  }

  if (Date.now() > payload.exp) {
    throw { status: 400, code: "INVALID_CURSOR", message: "Cursor has expired. Please reload from the first page." };
  }

  return payload;
}

// ---------------------------------------------------------------------------
// Index setup
// ---------------------------------------------------------------------------

let projectIndexesEnsured = false;

export async function ensureProjectIndexes(db: Db): Promise<void> {
  if (projectIndexesEnsured) return;
  try {
    const projects = db.collection<ProjectDoc>("projects");
    await projects.createIndex(
      { ownerId: 1, deletedAt: 1, updatedAt: -1, _id: -1 },
      { name: "project_list" }
    ).catch(() => {});

    // Flag indexes — one per dashboard flag
    for (const flag of ["drafts", "ready", "scheduled", "published", "needsAttention"] as const) {
      await projects.createIndex(
        { ownerId: 1, deletedAt: 1, [`flags.${flag}`]: 1, updatedAt: -1, _id: -1 },
        { name: `project_flag_${flag}` }
      ).catch(() => {});
    }

    const drafts = db.collection<DraftDoc>("drafts");
    await drafts.createIndex(
      { ownerId: 1, projectId: 1 },
      { unique: true, name: "draft_owner_project" }
    ).catch(() => {});

    const conversations = db.collection<ConversationDoc>("conversations");
    await conversations.createIndex(
      { ownerId: 1, projectId: 1, kind: 1 },
      { unique: true, name: "conversation_project" }
    ).catch(() => {});

    projectIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Project index setup handled gracefully:", err);
  }
}

// ---------------------------------------------------------------------------
// P02 — Create project
// ---------------------------------------------------------------------------

export async function createProject(params: {
  ownerId: string;
  title?: string;
  idempotencyKey?: string;
}): Promise<ProjectView> {
  const db = await getDb();
  await ensureProjectIndexes(db);

  const title = validateTitle(params.title);
  const now = new Date();
  const projectId = generateId("prj");
  const conversationId = generateId("cnv");
  const draftId = generateId("drf");

  const project: ProjectDoc = {
    _id: projectId,
    schemaVersion: 1,
    ownerId: params.ownerId,
    title,
    revision: 1,
    draftRevision: 1,
    conversationId,
    currentStoryboardId: null,
    latestReadyVideoId: null,
    selectedVideoId: null,
    activeJobId: null,
    deletedAt: null,
    flags: {
      drafts: false,
      ready: false,
      scheduled: false,
      published: false,
      needsAttention: false,
    },
    contentRevision: 1,
    createdAt: now,
    updatedAt: now,
  };

  const prefsDoc = await db.collection<PreferencesDoc>("preferences").findOne({ ownerId: params.ownerId });
  const initialVoicePreset = prefsDoc?.defaultVoicePreset || "daniel-test";

  const draft: DraftDoc = {
    _id: draftId,
    schemaVersion: 1,
    ownerId: params.ownerId,
    projectId,
    revision: 1,
    topic: "",
    audience: "",
    notes: "",
    voicePreset: initialVoicePreset,
    editablePlan: null,
    sourceStoryboardId: null,
    planStale: false,
    contentHash: computeEmptyDraftHash(initialVoicePreset),
    canonicalizationVersion: 1,
    validationIssues: [],
    createdAt: now,
    updatedAt: now,
  };

  const conversation: ConversationDoc = {
    _id: conversationId,
    schemaVersion: 1,
    ownerId: params.ownerId,
    projectId,
    kind: "project",
    nextSequence: 1,
    createdAt: now,
    updatedAt: now,
  };

  // Insert project + draft + conversation atomically via transaction if supported
  try {
    const client = await getClient();
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        await db.collection<ProjectDoc>("projects").insertOne(project, { session });
        await db.collection<DraftDoc>("drafts").insertOne(draft, { session });
        await db.collection<ConversationDoc>("conversations").insertOne(conversation, { session });
      });
    } finally {
      await session.endSession();
    }
  } catch (txErr: unknown) {
    const mongoErr = txErr as { message?: string; codeName?: string };
    if (
      mongoErr?.message?.includes("replica set") ||
      mongoErr?.message?.includes("Transaction numbers") ||
      mongoErr?.codeName === "IllegalOperation"
    ) {
      await db.collection<ProjectDoc>("projects").insertOne(project);
      await db.collection<DraftDoc>("drafts").insertOne(draft);
      await db.collection<ConversationDoc>("conversations").insertOne(conversation);
    } else {
      throw txErr;
    }
  }

  return projectDocToView(project);
}

// ---------------------------------------------------------------------------
// P01 — List projects (paginated, filtered, owner-scoped)
// ---------------------------------------------------------------------------

export async function listProjects(params: {
  ownerId: string;
  limit?: number;
  cursor?: string;
  filter?: string;
}): Promise<{
  data: ProjectView[];
  page: { nextCursor: string | null; hasMore: boolean };
}> {
  const db = await getDb();
  await ensureProjectIndexes(db);

  // Validate limit
  const limit = params.limit ?? DEFAULT_PAGE_LIMIT;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < MIN_PAGE_LIMIT || limit > MAX_PAGE_LIMIT) {
    throw { status: 400, code: "INVALID_QUERY", message: `limit must be an integer between ${MIN_PAGE_LIMIT} and ${MAX_PAGE_LIMIT}.` };
  }

  // Validate filter
  const filter: ProjectFilter = (params.filter as ProjectFilter) || "all";
  if (!VALID_FILTERS.includes(filter)) {
    throw { status: 400, code: "INVALID_QUERY", message: `filter must be one of: ${VALID_FILTERS.join(", ")}.` };
  }

  // Build query
  const query: Record<string, unknown> = { ownerId: params.ownerId, deletedAt: null };

  // Flag filter
  if (filter === "drafts") query["flags.drafts"] = true;
  else if (filter === "ready") query["flags.ready"] = true;
  else if (filter === "scheduled") query["flags.scheduled"] = true;
  else if (filter === "published") query["flags.published"] = true;
  else if (filter === "needs_attention") query["flags.needsAttention"] = true;

  // Cursor-based pagination (updatedAt DESC, _id DESC)
  if (params.cursor) {
    const cursorData = verifyCursor(params.cursor, params.ownerId, filter);
    const cursorDate = new Date(cursorData.updatedAt);
    query.$or = [
      { updatedAt: { $lt: cursorDate } },
      { updatedAt: cursorDate, _id: { $lt: cursorData.id } },
    ];
  }

  const projects = db.collection<ProjectDoc>("projects");

  // Fetch limit + 1 to determine hasMore
  const docs = await projects
    .find(query as Filter<ProjectDoc>)
    .sort({ updatedAt: -1, _id: -1 })
    .limit(limit + 1)
    .project({
      // Exclude large fields from list view
      contentRevision: 0,
    })
    .toArray();

  const hasMore = docs.length > limit;
  const results = hasMore ? docs.slice(0, limit) : docs;

  let nextCursor: string | null = null;
  if (hasMore && results.length > 0) {
    const last = results[results.length - 1] as unknown as ProjectDoc;
    nextCursor = signCursor({
      ownerId: params.ownerId,
      filter,
      updatedAt: last.updatedAt.toISOString(),
      id: last._id,
      exp: Date.now() + CURSOR_TTL_MS,
    });
  }

  // Enrich project views with real draft topic, storyboard info, and video duration
  const projectIds = results.map((d) => d._id);
  const drafts = await db
    .collection<DraftDoc>("drafts")
    .find({ projectId: { $in: projectIds }, ownerId: params.ownerId })
    .toArray();
  const draftMap = new Map(drafts.map((d) => [d.projectId, d]));

  const videoIds = results
    .map((d) => d.selectedVideoId || d.latestReadyVideoId)
    .filter(Boolean) as string[];
  const videos =
    videoIds.length > 0
      ? await db
          .collection<{ _id: string; ownerId: string; durationSeconds?: number | null }>("videos")
          .find({ _id: { $in: videoIds }, ownerId: params.ownerId })
          .toArray()
      : [];
  const videoMap = new Map(videos.map((v) => [v._id, v]));

  const stbIds = results
    .map((d) => d.currentStoryboardId)
    .filter(Boolean) as string[];
  const storyboards =
    stbIds.length > 0
      ? await db
          .collection<{ _id: string; ownerId: string; content?: { title?: string; learningObjective?: string } }>("storyboards")
          .find({ _id: { $in: stbIds }, ownerId: params.ownerId })
          .toArray()
      : [];
  const stbMap = new Map(storyboards.map((s) => [s._id, s]));

  return {
    data: results.map((doc) => {
      const pDoc = doc as unknown as ProjectDoc;
      const draft = draftMap.get(pDoc._id);
      const video = pDoc.selectedVideoId
        ? videoMap.get(pDoc.selectedVideoId)
        : pDoc.latestReadyVideoId
        ? videoMap.get(pDoc.latestReadyVideoId)
        : null;
      const stb = pDoc.currentStoryboardId ? stbMap.get(pDoc.currentStoryboardId) : null;

      return projectDocToView(pDoc, {
        topic: draft?.topic || stb?.content?.title || null,
        learningObjective: stb?.content?.learningObjective || null,
        durationSeconds: video?.durationSeconds ?? null,
      });
    }),
    page: { nextCursor, hasMore },
  };
}

// ---------------------------------------------------------------------------
// P03 — Get project
// ---------------------------------------------------------------------------

export async function getProject(params: {
  ownerId: string;
  projectId: string;
}): Promise<ProjectView> {
  const db = await getDb();
  await ensureProjectIndexes(db);

  const projects = db.collection<ProjectDoc>("projects");
  const doc = await projects.findOne({
    _id: params.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!doc) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  const draft = await db
    .collection<DraftDoc>("drafts")
    .findOne({ projectId: doc._id, ownerId: params.ownerId });
  const activeVideoId = doc.selectedVideoId || doc.latestReadyVideoId;
  const video = activeVideoId
    ? await db
        .collection<{ _id: string; ownerId: string; durationSeconds?: number | null }>("videos")
        .findOne({ _id: activeVideoId, ownerId: params.ownerId })
    : null;
  const stb = doc.currentStoryboardId
    ? await db
        .collection<{ _id: string; ownerId: string; content?: { title?: string; learningObjective?: string } }>("storyboards")
        .findOne({ _id: doc.currentStoryboardId, ownerId: params.ownerId })
    : null;

  return projectDocToView(doc as ProjectDoc, {
    topic: draft?.topic || stb?.content?.title || null,
    learningObjective: stb?.content?.learningObjective || null,
    durationSeconds: video?.durationSeconds ?? null,
  });
}

// ---------------------------------------------------------------------------
// P04 — Rename / update project (CAS with expectedRevision)
// ---------------------------------------------------------------------------

export async function updateProject(params: {
  ownerId: string;
  projectId: string;
  expectedRevision: number;
  title?: string;
  selectedVideoId?: string;
}): Promise<ProjectView> {
  const db = await getDb();
  await ensureProjectIndexes(db);

  if (params.expectedRevision === undefined || params.expectedRevision === null) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision is required." };
  }

  if (typeof params.expectedRevision !== "number" || !Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision must be a positive integer." };
  }

  // At least one change required
  if (params.title === undefined && params.selectedVideoId === undefined) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "At least one field (title or selectedVideoId) must be provided." };
  }

  const updates: Record<string, unknown> = {};
  const now = new Date();
  updates.updatedAt = now;
  updates.revision = params.expectedRevision + 1;

  if (params.title !== undefined) {
    const validatedTitle = validateTitle(params.title);
    updates.title = validatedTitle;
  }

  // selectedVideoId validation — check video exists, belongs to same project/owner, and is ready/approved
  if (params.selectedVideoId !== undefined) {
    if (params.selectedVideoId !== null) {
      const videos = db.collection<{ _id: string; ownerId: string; projectId: string; state: string }>("videos");
      const video = await videos.findOne({
        _id: params.selectedVideoId,
        ownerId: params.ownerId,
        projectId: params.projectId,
        state: { $in: ["ready_for_review", "approved"] },
      });
      if (!video) {
        throw { status: 422, code: "VIDEO_NOT_READY", message: "Selected video must be in ready or approved state." };
      }
    }
    updates.selectedVideoId = params.selectedVideoId;
  }

  const projects = db.collection<ProjectDoc>("projects");
  const result = await projects.findOneAndUpdate(
    {
      _id: params.projectId,
      ownerId: params.ownerId,
      deletedAt: null,
      revision: params.expectedRevision,
    },
    { $set: updates },
    { returnDocument: "after" }
  );

  if (!result) {
    // Distinguish NOT_FOUND vs REVISION_CONFLICT
    const existing = await projects.findOne({
      _id: params.projectId,
      ownerId: params.ownerId,
      deletedAt: null,
    });

    if (!existing) {
      throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
    }

    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "This project changed in another tab.",
      details: {
        currentRevision: existing.revision,
        reloadUrl: `/api/projects/${params.projectId}`,
      },
    };
  }

  return projectDocToView(result as ProjectDoc);
}

// ---------------------------------------------------------------------------
// P05 — Delete project (soft delete via tombstone)
// ---------------------------------------------------------------------------

export async function deleteProject(params: {
  ownerId: string;
  projectId: string;
  expectedRevision: number;
  confirm: boolean;
}): Promise<{ jobId: string; resource: { kind: string; id: string }; state: string; statusUrl: string }> {
  const db = await getDb();
  await ensureProjectIndexes(db);

  if (!params.confirm) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "confirm:true is required to delete a project." };
  }

  if (params.expectedRevision === undefined || params.expectedRevision === null) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision is required." };
  }

  if (typeof params.expectedRevision !== "number" || !Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision must be a positive integer." };
  }

  const now = new Date();
  const cleanupJobId = generateId("job");

  const projects = db.collection<ProjectDoc>("projects");

  // Perform delete operation (with session if replica set, fallback if standalone)
  try {
    const client = await getClient();
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        const result = await projects.findOneAndUpdate(
          {
            _id: params.projectId,
            ownerId: params.ownerId,
            deletedAt: null,
            revision: params.expectedRevision,
          },
          {
            $set: {
              deletedAt: now,
              updatedAt: now,
              revision: params.expectedRevision + 1,
            },
            $inc: { contentRevision: 1 },
          },
          { returnDocument: "after", session }
        );

        if (!result) {
          const existing = await projects.findOne(
            { _id: params.projectId, ownerId: params.ownerId },
            { session }
          );

          if (!existing || existing.deletedAt !== null) {
            throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
          }

          throw {
            status: 409,
            code: "REVISION_CONFLICT",
            message: "This project changed in another tab.",
            details: {
              currentRevision: existing.revision,
              reloadUrl: `/api/projects/${params.projectId}`,
            },
          };
        }
      });
    } finally {
      await session.endSession();
    }
  } catch (txErr: unknown) {
    const mongoErr = txErr as { message?: string; codeName?: string };
    if (
      mongoErr?.message?.includes("replica set") ||
      mongoErr?.message?.includes("Transaction numbers") ||
      mongoErr?.codeName === "IllegalOperation"
    ) {
      const result = await projects.findOneAndUpdate(
        {
          _id: params.projectId,
          ownerId: params.ownerId,
          deletedAt: null,
          revision: params.expectedRevision,
        },
        {
          $set: {
            deletedAt: now,
            updatedAt: now,
            revision: params.expectedRevision + 1,
          },
          $inc: { contentRevision: 1 },
        },
        { returnDocument: "after" }
      );

      if (!result) {
        const existing = await projects.findOne(
          { _id: params.projectId, ownerId: params.ownerId }
        );

        if (!existing || existing.deletedAt !== null) {
          throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
        }

        throw {
          status: 409,
          code: "REVISION_CONFLICT",
          message: "This project changed in another tab.",
          details: {
            currentRevision: existing.revision,
            reloadUrl: `/api/projects/${params.projectId}`,
          },
        };
      }
    } else {
      throw txErr;
    }
  }

  return {
    jobId: cleanupJobId,
    resource: { kind: "project", id: params.projectId },
    state: "queued",
    statusUrl: `/api/jobs/${cleanupJobId}`,
  };
}

// ---------------------------------------------------------------------------
// Draft helpers & types
// ---------------------------------------------------------------------------

export interface DraftView {
  projectId: string;
  conversationId: string;
  revision: number;
  topic: string;
  audience: string;
  notes: string;
  voicePreset: string;
  editablePlan: PlanV2 | null;
  sourceStoryboardId: string | null;
  contentHash: string;
  validation: {
    valid: boolean;
    issues: Array<{ path: string; code: string; message: string }>;
  };
  updatedAt: string;
}

export interface DraftChanges {
  topic?: string;
  audience?: string;
  notes?: string;
  voicePreset?: string;
  editablePlan?: PlanV2 | null;
}

export const ALLOWED_VOICE_PRESETS = [
  "indian-english-male",
  "indian-english-female",
  "daniel-test",
  "arjun",
  "priya",
] as const;

export function computeDraftHash(draft: {
  topic: string;
  audience: string;
  notes: string;
  voicePreset: string;
  editablePlan: PlanV2 | null;
}): string {
  const canonical = JSON.stringify({
    canonicalizationVersion: 1,
    topic: draft.topic,
    audience: draft.audience,
    notes: draft.notes,
    voicePreset: draft.voicePreset,
    editablePlan: draft.editablePlan ?? null,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function draftDocToView(doc: DraftDoc, conversationId: string): DraftView {
  return {
    projectId: doc.projectId,
    conversationId: conversationId,
    revision: doc.revision,
    topic: doc.topic,
    audience: doc.audience,
    notes: doc.notes,
    voicePreset: doc.voicePreset,
    editablePlan: doc.editablePlan ?? null,
    sourceStoryboardId: doc.sourceStoryboardId ?? null,
    contentHash: doc.contentHash,
    validation: {
      valid: doc.validationIssues.length === 0,
      issues: doc.validationIssues,
    },
    updatedAt: doc.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// P06 — Get draft
// ---------------------------------------------------------------------------

export async function getDraft(params: {
  ownerId: string;
  projectId: string;
}): Promise<DraftView> {
  const db = await getDb();
  await ensureProjectIndexes(db);

  const projects = db.collection<ProjectDoc>("projects");
  const project = await projects.findOne({
    _id: params.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  const drafts = db.collection<DraftDoc>("drafts");
  const draft = await drafts.findOne({
    projectId: params.projectId,
    ownerId: params.ownerId,
  });

  if (!draft) {
    throw { status: 404, code: "NOT_FOUND", message: "Draft not found." };
  }

  return draftDocToView(draft as DraftDoc, project.conversationId);
}

// ---------------------------------------------------------------------------
// P07 — Update / autosave draft (CAS with expectedRevision)
// ---------------------------------------------------------------------------

export async function updateDraft(params: {
  ownerId: string;
  projectId: string;
  expectedRevision: number;
  changes: DraftChanges;
}): Promise<DraftView> {
  const db = await getDb();
  await ensureProjectIndexes(db);

  if (params.expectedRevision === undefined || params.expectedRevision === null) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision is required." };
  }

  if (
    typeof params.expectedRevision !== "number" ||
    !Number.isInteger(params.expectedRevision) ||
    params.expectedRevision < 1
  ) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "expectedRevision must be a positive integer." };
  }

  if (!params.changes || typeof params.changes !== "object" || Array.isArray(params.changes)) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "changes must be an object." };
  }

  const { topic, audience, notes, voicePreset, editablePlan } = params.changes;

  if (
    topic === undefined &&
    audience === undefined &&
    notes === undefined &&
    voicePreset === undefined &&
    editablePlan === undefined
  ) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "At least one field in changes must be provided." };
  }

  // Validate topic
  if (topic !== undefined) {
    if (typeof topic !== "string") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "Topic must be a string." };
    }
    const topicLen = [...topic].length;
    if (topicLen > 2000) {
      throw {
        status: 422,
        code: "VALIDATION_FAILED",
        message: "Topic must be 2,000 characters or fewer.",
        fieldErrors: [{ path: "topic", code: "LENGTH_OUT_OF_RANGE", message: "Topic exceeds 2,000 characters." }],
      };
    }
  }

  // Validate audience
  if (audience !== undefined) {
    if (typeof audience !== "string") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "Audience must be a string." };
    }
    const audienceLen = [...audience].length;
    if (audienceLen > 200) {
      throw {
        status: 422,
        code: "VALIDATION_FAILED",
        message: "Audience must be 200 characters or fewer.",
        fieldErrors: [{ path: "audience", code: "LENGTH_OUT_OF_RANGE", message: "Audience exceeds 200 characters." }],
      };
    }
  }

  // Validate notes
  if (notes !== undefined) {
    if (typeof notes !== "string") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "Notes must be a string." };
    }
    const notesLen = [...notes].length;
    if (notesLen > 20000) {
      throw {
        status: 422,
        code: "VALIDATION_FAILED",
        message: "Notes must be 20,000 characters or fewer.",
        fieldErrors: [{ path: "notes", code: "LENGTH_OUT_OF_RANGE", message: "Notes exceed 20,000 characters." }],
      };
    }
  }

  // Validate voicePreset
  if (voicePreset !== undefined) {
    if (typeof voicePreset !== "string") {
      throw { status: 422, code: "VALIDATION_FAILED", message: "voicePreset must be a string." };
    }
    if (!(ALLOWED_VOICE_PRESETS as readonly string[]).includes(voicePreset)) {
      throw {
        status: 422,
        code: "VOICE_UNAVAILABLE",
        message: `Voice preset "${voicePreset}" is unavailable. Available: ${ALLOWED_VOICE_PRESETS.join(", ")}.`,
      };
    }
  }

  // Validate editablePlan
  if (editablePlan !== undefined && editablePlan !== null && typeof editablePlan !== "object") {
    throw { status: 422, code: "VALIDATION_FAILED", message: "editablePlan must be an object or null." };
  }

  // Ensure project exists, belongs to owner, and is not deleted
  const projects = db.collection<ProjectDoc>("projects");
  const project = await projects.findOne({
    _id: params.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  const drafts = db.collection<DraftDoc>("drafts");
  const draft = await drafts.findOne({
    projectId: params.projectId,
    ownerId: params.ownerId,
  });

  if (!draft) {
    throw { status: 404, code: "NOT_FOUND", message: "Draft not found." };
  }

  // CAS check
  if (draft.revision !== params.expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "This draft changed in another tab.",
      details: {
        currentRevision: draft.revision,
        reloadUrl: `/api/projects/${params.projectId}/draft`,
      },
    };
  }

  const nextTopic = topic !== undefined ? topic : draft.topic;
  const nextAudience = audience !== undefined ? audience : draft.audience;
  const nextNotes = notes !== undefined ? notes : draft.notes;
  const nextVoicePreset = voicePreset !== undefined ? voicePreset : draft.voicePreset;
  const nextEditablePlan = editablePlan !== undefined ? editablePlan : draft.editablePlan;

  const isContentChanged =
    (topic !== undefined && topic !== draft.topic) ||
    (audience !== undefined && audience !== draft.audience) ||
    (notes !== undefined && notes !== draft.notes) ||
    (voicePreset !== undefined && voicePreset !== draft.voicePreset);

  let planStale = draft.planStale;
  if (nextEditablePlan !== null) {
    if (editablePlan !== undefined) {
      planStale = false;
    } else if (isContentChanged) {
      planStale = true;
    }
  } else {
    planStale = false;
  }

  const contentHash = computeDraftHash({
    topic: nextTopic,
    audience: nextAudience,
    notes: nextNotes,
    voicePreset: nextVoicePreset,
    editablePlan: nextEditablePlan,
  });

  const validationIssues: Array<{ path: string; code: string; message: string }> = [];
  if (!nextTopic.trim()) {
    validationIssues.push({
      path: "topic",
      code: "TOPIC_REQUIRED",
      message: "A topic is required to generate a storyboard.",
    });
  } else if ([...nextTopic.trim()].length < 5) {
    validationIssues.push({
      path: "topic",
      code: "TOPIC_TOO_SHORT",
      message: "Topic should be at least 5 characters.",
    });
  }
  if (planStale) {
    validationIssues.push({
      path: "editablePlan",
      code: "PLAN_STALE",
      message: "Working plan is stale because topic, notes, or voice was updated.",
    });
  }

  const newRevision = params.expectedRevision + 1;
  const now = new Date();

  const result = await drafts.findOneAndUpdate(
    {
      projectId: params.projectId,
      ownerId: params.ownerId,
      revision: params.expectedRevision,
    },
    {
      $set: {
        revision: newRevision,
        topic: nextTopic,
        audience: nextAudience,
        notes: nextNotes,
        voicePreset: nextVoicePreset,
        editablePlan: nextEditablePlan,
        planStale,
        contentHash,
        validationIssues,
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );

  if (!result) {
    const existing = await drafts.findOne({
      projectId: params.projectId,
      ownerId: params.ownerId,
    });

    if (!existing) {
      throw { status: 404, code: "NOT_FOUND", message: "Draft not found." };
    }

    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "This draft changed in another tab.",
      details: {
        currentRevision: existing.revision,
        reloadUrl: `/api/projects/${params.projectId}/draft`,
      },
    };
  }

  // Update project mirror fields
  const hasDraftContent = Boolean(nextTopic.trim() || nextNotes.trim());
  await projects.updateOne(
    { _id: params.projectId, ownerId: params.ownerId },
    {
      $set: {
        draftRevision: newRevision,
        "flags.drafts": hasDraftContent,
        updatedAt: now,
      },
      $inc: { contentRevision: 1 },
    }
  );

  return draftDocToView(result as DraftDoc, project.conversationId);
}

