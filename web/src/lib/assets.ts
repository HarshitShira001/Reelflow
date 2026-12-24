/**
 * F12 — Asset service and media grant management.
 *
 * Manages the `assets` collection (upload/commit lifecycle) and the
 * `mediaGrants` collection (short-lived bearer tokens for media delivery).
 *
 * System_Design §10: R2 is private; object paths alone grant no access.
 * Owner requests a preview/download grant from Next.js; the server checks
 * ownership and creates a random 256-bit grant stored only by its hash.
 * The returned gateway URL is a bearer capability for one asset and purpose.
 */

import crypto from "node:crypto";
import { Db } from "mongodb";
import { getDb } from "./mongodb.ts";
import { generateId } from "./auth.ts";

// ---------------------------------------------------------------------------
// Document types
// ---------------------------------------------------------------------------

export type AssetKind =
  | "video_output"
  | "speech_mp3"
  | "timeline_json"
  | "alignment_json"
  | "voice_sample";

export type AssetState = "staging" | "ready" | "deleting" | "deleted";

export interface AssetDoc {
  _id: string;
  schemaVersion: number;
  ownerId: string;
  projectId: string;
  /** videoId or jobId this asset belongs to */
  parentId: string;
  kind: AssetKind;
  objectKey: string;
  sha256: string;
  bytes: number;
  contentType: string;
  state: AssetState;
  /** Fingerprint for reuse lookup (e.g. speech fingerprint) */
  producerFingerprint: string | null;
  metadata: Record<string, string>;
  createdAt: Date;
  updatedAt: Date;
}

export type MediaGrantPurpose = "preview" | "download" | "ingestion";

export interface MediaGrantDoc {
  _id: string;
  schemaVersion: number;
  /** SHA-256 of the raw 256-bit token — token itself is never stored */
  tokenHash: string;
  ownerId: string;
  projectId: string;
  assetId: string;
  purpose: MediaGrantPurpose;
  /** Related intent or job — for ingestion grants */
  intentId: string | null;
  jobId: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

// ---------------------------------------------------------------------------
// Public views
// ---------------------------------------------------------------------------

export interface AssetView {
  id: string;
  projectId: string;
  parentId: string;
  kind: AssetKind;
  sha256: string;
  bytes: number;
  contentType: string;
  state: AssetState;
  createdAt: string;
  updatedAt: string;
}

export interface MediaAccessView {
  /** Short-lived gateway URL — bearer capability, treat as a secret */
  url: string;
  expiresAt: string;
  contentType: string;
  bytes: number;
}

// ---------------------------------------------------------------------------
// Index setup
// ---------------------------------------------------------------------------

let assetIndexesEnsured = false;

export async function ensureAssetIndexes(db: Db): Promise<void> {
  if (assetIndexesEnsured) return;
  try {
    const assets = db.collection<AssetDoc>("assets");

    // Unique objectKey (R2 key)
    await assets
      .createIndex({ objectKey: 1 }, { unique: true, name: "asset_object_key" })
      .catch(() => {});

    // Reuse lookup by fingerprint
    await assets
      .createIndex(
        { ownerId: 1, projectId: 1, kind: 1, producerFingerprint: 1 },
        {
          name: "asset_reuse",
          partialFilterExpression: { producerFingerprint: { $type: "string" } },
        }
      )
      .catch(() => {});

    // List by project
    await assets
      .createIndex(
        { ownerId: 1, projectId: 1, createdAt: -1, _id: -1 },
        { name: "asset_project_list" }
      )
      .catch(() => {});

    // List by parent (video or job)
    await assets
      .createIndex({ ownerId: 1, parentId: 1, kind: 1 }, { name: "asset_parent" })
      .catch(() => {});

    const grants = db.collection<MediaGrantDoc>("mediaGrants");

    // Token hash lookup (unique)
    await grants
      .createIndex({ tokenHash: 1 }, { unique: true, name: "grant_token_hash" })
      .catch(() => {});

    // TTL expiry cleanup
    await grants
      .createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: "grant_ttl" }
      )
      .catch(() => {});

    // Lookup by assetId for revocation
    await grants
      .createIndex({ ownerId: 1, assetId: 1 }, { name: "grant_asset" })
      .catch(() => {});

    assetIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Asset index setup handled gracefully:", err);
  }
}

// ---------------------------------------------------------------------------
// Asset lifecycle
// ---------------------------------------------------------------------------

function assetDocToView(doc: AssetDoc): AssetView {
  return {
    id: doc._id,
    projectId: doc.projectId,
    parentId: doc.parentId,
    kind: doc.kind,
    sha256: doc.sha256,
    bytes: doc.bytes,
    contentType: doc.contentType,
    state: doc.state,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/**
 * Create an asset record in "staging" state before uploading to R2.
 * Call commitAsset() after a successful upload.
 */
export async function createStagingAsset(params: {
  ownerId: string;
  projectId: string;
  parentId: string;
  kind: AssetKind;
  objectKey: string;
  sha256: string;
  bytes: number;
  contentType: string;
  producerFingerprint?: string;
  metadata?: Record<string, string>;
}): Promise<AssetView> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  const now = new Date();
  const assetId = generateId("ast");

  const doc: AssetDoc = {
    _id: assetId,
    schemaVersion: 1,
    ownerId: params.ownerId,
    projectId: params.projectId,
    parentId: params.parentId,
    kind: params.kind,
    objectKey: params.objectKey,
    sha256: params.sha256,
    bytes: params.bytes,
    contentType: params.contentType,
    state: "staging",
    producerFingerprint: params.producerFingerprint ?? null,
    metadata: params.metadata ?? {},
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<AssetDoc>("assets").insertOne(doc);
  return assetDocToView(doc);
}

/**
 * Commit an asset from "staging" to "ready" after a verified upload.
 * sha256 must match the staged record.
 */
export async function commitAsset(params: {
  ownerId: string;
  assetId: string;
  sha256: string;
}): Promise<AssetView> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  const now = new Date();
  const result = await db.collection<AssetDoc>("assets").findOneAndUpdate(
    {
      _id: params.assetId,
      ownerId: params.ownerId,
      sha256: params.sha256,
      state: "staging",
    },
    { $set: { state: "ready", updatedAt: now } },
    { returnDocument: "after" }
  );

  if (!result) {
    throw {
      status: 422,
      code: "ASSET_NOT_READY",
      message: "Asset could not be committed. Check the asset ID, owner, and SHA-256.",
    };
  }

  return assetDocToView(result as AssetDoc);
}

/**
 * Idempotently creates and commits an asset record by unique objectKey so
 * render step retries after an interrupted commit never hit E11000 duplicates.
 */
export async function commitRenderOutputAsset(params: {
  ownerId: string;
  projectId: string;
  parentId: string;
  kind: AssetKind;
  objectKey: string;
  sha256: string;
  bytes: number;
  contentType: string;
  producerFingerprint?: string;
}): Promise<AssetView> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  const existing = await db.collection<AssetDoc>("assets").findOne({
    objectKey: params.objectKey,
  });

  if (existing) {
    if (existing.ownerId !== params.ownerId) {
      throw {
        status: 409,
        code: "ASSET_CONFLICT",
        message: "Asset key already owned by another account.",
      };
    }
    if (existing.state === "ready" && existing.sha256 === params.sha256) {
      return assetDocToView(existing);
    }
    if (existing.state === "staging" && existing.sha256 === params.sha256) {
      return commitAsset({
        ownerId: params.ownerId,
        assetId: existing._id,
        sha256: params.sha256,
      });
    }
  }

  const staging = await createStagingAsset(params);
  return commitAsset({
    ownerId: params.ownerId,
    assetId: staging.id,
    sha256: params.sha256,
  });
}

/**
 * Get an asset by ID, scoped to owner and optionally project.
 * Returns NOT_FOUND for missing, foreign, or deleted assets.
 */
export async function getAsset(params: {
  ownerId: string;
  assetId: string;
  projectId?: string;
}): Promise<AssetView> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  const query: Record<string, unknown> = {
    _id: params.assetId,
    ownerId: params.ownerId,
    state: { $nin: ["deleting", "deleted"] },
  };
  if (params.projectId) {
    query.projectId = params.projectId;
  }

  const doc = await db.collection<AssetDoc>("assets").findOne(query);
  if (!doc) {
    throw { status: 404, code: "NOT_FOUND", message: "Asset not found." };
  }

  return assetDocToView(doc as AssetDoc);
}

/**
 * Get the raw AssetDoc (with objectKey) — server-only, never expose to clients.
 */
export async function getAssetDoc(params: {
  ownerId: string;
  assetId: string;
}): Promise<AssetDoc> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  const doc = await db.collection<AssetDoc>("assets").findOne({
    _id: params.assetId,
    ownerId: params.ownerId,
    state: { $nin: ["deleting", "deleted"] },
  });

  if (!doc) {
    throw { status: 404, code: "NOT_FOUND", message: "Asset not found." };
  }

  return doc as AssetDoc;
}

/**
 * Mark an asset for deletion (transitions to "deleting").
 * Physical R2 deletion is handled by a cleanup job.
 */
export async function markAssetDeleting(params: {
  ownerId: string;
  assetId: string;
}): Promise<void> {
  const db = await getDb();
  await db.collection<AssetDoc>("assets").updateOne(
    { _id: params.assetId, ownerId: params.ownerId, state: { $nin: ["deleting", "deleted"] } },
    { $set: { state: "deleting", updatedAt: new Date() } }
  );
}

/**
 * Find a reusable asset by producer fingerprint within the same owner/project.
 * Per System_Design §10.2: reuse is limited to same owner and project in V1.
 */
export async function findReusableAsset(params: {
  ownerId: string;
  projectId: string;
  kind: AssetKind;
  producerFingerprint: string;
}): Promise<AssetView | null> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  const doc = await db.collection<AssetDoc>("assets").findOne({
    ownerId: params.ownerId,
    projectId: params.projectId,
    kind: params.kind,
    producerFingerprint: params.producerFingerprint,
    state: "ready",
  });

  return doc ? assetDocToView(doc as AssetDoc) : null;
}

/**
 * List assets belonging to a parent (video/job), owner-scoped.
 */
export async function listAssetsByParent(params: {
  ownerId: string;
  parentId: string;
  kind?: AssetKind;
}): Promise<AssetView[]> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  const query: Record<string, unknown> = {
    ownerId: params.ownerId,
    parentId: params.parentId,
    state: { $nin: ["deleting", "deleted"] },
  };
  if (params.kind) {
    query.kind = params.kind;
  }

  const docs = await db
    .collection<AssetDoc>("assets")
    .find(query)
    .sort({ createdAt: 1 })
    .toArray();

  return docs.map((d) => assetDocToView(d as AssetDoc));
}

// ---------------------------------------------------------------------------
// Media grant management
// ---------------------------------------------------------------------------

/**
 * Preview/download lifetime: 10 minutes (600s).
 * Ingestion grants: up to 24 hours (subject to live test, per System_Design §10.1).
 */
const PREVIEW_EXPIRY_SECONDS = 10 * 60; // 600s
const DOWNLOAD_EXPIRY_SECONDS = 10 * 60; // 600s
const INGESTION_EXPIRY_SECONDS = 24 * 60 * 60; // 86400s

function grantExpirySeconds(purpose: MediaGrantPurpose): number {
  if (purpose === "ingestion") return INGESTION_EXPIRY_SECONDS;
  if (purpose === "download") return DOWNLOAD_EXPIRY_SECONDS;
  return PREVIEW_EXPIRY_SECONDS;
}

/**
 * Create a media access grant.
 *
 * Returns the raw token (treat as a secret) — the DB stores only its SHA-256 hash.
 * The gateway URL is built by the caller using this token.
 */
export async function createMediaGrant(params: {
  ownerId: string;
  assetId: string;
  purpose: MediaGrantPurpose;
  /** Optional — if omitted, loaded from the asset record */
  projectId?: string;
  intentId?: string;
  jobId?: string;
}): Promise<{ token: string; expiresAt: Date; grantId: string; contentType: string; bytes: number }> {
  const db = await getDb();
  await ensureAssetIndexes(db);

  // 1. Verify asset exists for this owner and is not deleted
  const asset = await db.collection<AssetDoc>("assets").findOne({
    _id: params.assetId,
    ownerId: params.ownerId,
    state: { $nin: ["deleting", "deleted"] },
  });

  if (!asset) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Asset not found.",
    };
  }

  // 2. Verify parent project is not tombstoned
  const project = await db.collection<{ _id: string; ownerId: string; deletedAt: Date | null }>("projects").findOne({
    _id: asset.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw {
      status: 404,
      code: "NOT_FOUND",
      message: "Project not found or deleted.",
    };
  }

  // 3. Verify asset is ready for media access
  if (asset.state !== "ready") {
    throw {
      status: 422,
      code: "ASSET_NOT_READY",
      message: "Asset is not ready for media access.",
    };
  }

  const resolvedProjectId = params.projectId || asset.projectId;

  // Generate 256-bit random token
  const rawToken = crypto.randomBytes(32).toString("hex"); // 64-char hex = 256 bits
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

  const now = new Date();
  const expiry = grantExpirySeconds(params.purpose);
  const expiresAt = new Date(now.getTime() + expiry * 1000);

  const grantId = generateId("mgr");

  const grant: MediaGrantDoc = {
    _id: grantId,
    schemaVersion: 1,
    tokenHash,
    ownerId: params.ownerId,
    projectId: resolvedProjectId,
    assetId: params.assetId,
    purpose: params.purpose,
    intentId: params.intentId ?? null,
    jobId: params.jobId ?? null,
    expiresAt,
    revokedAt: null,
    createdAt: now,
  };

  await db.collection<MediaGrantDoc>("mediaGrants").insertOne(grant);

  return {
    token: rawToken,
    expiresAt,
    grantId,
    contentType: asset.contentType,
    bytes: asset.bytes,
  };
}

/**
 * Verify a media grant token and return the associated asset's objectKey and metadata.
 * Used by the internal media-authorize endpoint (called by the gateway worker).
 *
 * Checks:
 * - Token hash matches a known grant
 * - Grant not revoked
 * - Grant not expired (evaluate in code per System_Design §5.2)
 * - Project not deleted (tombstone check)
 * - Asset is in ready state
 * - Owner relationship is intact
 */
export async function verifyMediaGrant(params: {
  rawToken: string;
  method: "GET" | "HEAD";
}): Promise<{
  objectKey: string;
  contentType: string;
  bytes: number;
  disposition: "inline" | "attachment";
  sha256: string;
}> {
  const db = await getDb();

  const tokenHash = crypto.createHash("sha256").update(params.rawToken).digest("hex");

  const grant = await db.collection<MediaGrantDoc>("mediaGrants").findOne({ tokenHash });

  // Always return generic 404 for invalid/expired/revoked/unknown grants
  const grantError = {
    status: 404,
    code: "NOT_FOUND",
    message: "The requested media is not available.",
  };

  if (!grant) throw grantError;

  // Expiry check in code (TTL deletion is housekeeping, not authorization)
  if (grant.expiresAt <= new Date()) throw grantError;

  // Revocation check
  if (grant.revokedAt !== null) throw grantError;

  // Verify asset is ready and belongs to the same owner/project
  const asset = await db.collection<AssetDoc>("assets").findOne({
    _id: grant.assetId,
    ownerId: grant.ownerId,
    projectId: grant.projectId,
    state: "ready",
  });

  if (!asset) throw grantError;

  // Verify project is not tombstoned
  const project = await db.collection<{ _id: string; ownerId: string; deletedAt: Date | null }>("projects").findOne({
    _id: grant.projectId,
    ownerId: grant.ownerId,
    deletedAt: null,
  });

  if (!project) throw grantError;

  const disposition = grant.purpose === "download" ? "attachment" : "inline";

  return {
    objectKey: asset.objectKey,
    contentType: asset.contentType,
    bytes: asset.bytes,
    disposition,
    sha256: asset.sha256,
  };
}

/**
 * Revoke all active grants for a given asset (e.g. on project deletion).
 */
export async function revokeAssetGrants(params: {
  ownerId: string;
  assetId: string;
}): Promise<number> {
  const db = await getDb();
  const now = new Date();

  const result = await db.collection<MediaGrantDoc>("mediaGrants").updateMany(
    {
      ownerId: params.ownerId,
      assetId: params.assetId,
      revokedAt: null,
      expiresAt: { $gt: now },
    },
    { $set: { revokedAt: now } }
  );

  return result.modifiedCount;
}

/**
 * Revoke all active grants for all assets in a project (on project deletion).
 */
export async function revokeProjectGrants(params: {
  ownerId: string;
  projectId: string;
}): Promise<number> {
  const db = await getDb();
  const now = new Date();

  const result = await db.collection<MediaGrantDoc>("mediaGrants").updateMany(
    {
      ownerId: params.ownerId,
      projectId: params.projectId,
      revokedAt: null,
      expiresAt: { $gt: now },
    },
    { $set: { revokedAt: now } }
  );

  return result.modifiedCount;
}
