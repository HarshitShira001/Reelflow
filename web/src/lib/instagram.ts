import crypto from "node:crypto";
import { Db } from "mongodb";
import type { WithId } from "mongodb";
import { getDb } from "./mongodb.ts";
import { generateId } from "./auth.ts";
import type { EncryptedSecret } from "./encryption.ts";
import { encryptSecret } from "./encryption.ts";

// ============================================================================
// Types & Document Interfaces (DB Section 5.7 & System Design §12)
// ============================================================================

export type InstagramConnectionState = "connected" | "expiring" | "reconnect_required" | "disconnected";
export type InstagramAccountType = "BUSINESS" | "CREATOR";

export interface InstagramConnectionDoc {
  _id: string; // igc_...
  schemaVersion: 1;
  ownerId: string;
  revision: number; // starts at 1, incremented on CAS update
  state: InstagramConnectionState;
  instagramUserId?: string; // string <= 100
  username?: string; // string <= 100
  accountType?: InstagramAccountType;
  lastInstagramUserId?: string;
  scopes: string[]; // e.g. ["instagram_business_basic", "instagram_business_content_publish"]
  encryptedToken?: EncryptedSecret;
  expiresAt?: Date;
  tokenRevision: number; // starts at 1
  destinationEpoch: number; // starts at 1, incremented when connecting different account
  refreshLease?: { holder: string; expiresAt: Date } | null;
  reconciliationOnly: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface OAuthStateDoc {
  _id: string; // oas_...
  schemaVersion: 1;
  ownerId: string;
  stateHash: string; // sha256 of plain state
  initiatingSessionHash: string; // sha256 of user session token
  returnProjectId?: string | null;
  state: "pending" | "exchanging" | "consumed" | "failed";
  expiresAt: Date; // TTL 10 minutes
  consumedAt?: Date | null;
  createdAt: Date;
}

export interface ConnectionView {
  id: string;
  revision: number;
  state: InstagramConnectionState;
  account: {
    id: string;
    username: string;
    type: InstagramAccountType;
  } | null;
  destinationEpoch: number;
  expiresAt: string | null; // ISO
  publishingAvailable: boolean;
  pendingIntentCount: number;
}

// Default standard scopes requested for Reels publishing
export const REQUIRED_INSTAGRAM_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
];

let instagramIndexesEnsured = false;

/**
 * Ensure MongoDB indexes for instagramConnections and oauthStates per DB_Design.md Section 7.
 */
export async function ensureInstagramIndexes(db: Db): Promise<void> {
  if (instagramIndexesEnsured) return;
  try {
    const connections = db.collection<InstagramConnectionDoc>("instagramConnections");
    await connections.createIndex(
      { ownerId: 1 },
      { name: "connection_owner", unique: true }
    ).catch(() => {});

    await connections.createIndex(
      { instagramUserId: 1 },
      {
        name: "connection_account",
        unique: true,
        partialFilterExpression: { instagramUserId: { $type: "string" } },
      }
    ).catch(() => {});

    await connections.createIndex(
      { state: 1, expiresAt: 1 },
      { name: "connection_refresh" }
    ).catch(() => {});

    const oauthStates = db.collection<OAuthStateDoc>("oauthStates");
    await oauthStates.createIndex(
      { stateHash: 1 },
      { name: "oauth_state", unique: true }
    ).catch(() => {});

    await oauthStates.createIndex(
      { expiresAt: 1 },
      { name: "oauth_expiry", expireAfterSeconds: 0 }
    ).catch(() => {});

    instagramIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Instagram index setup handled gracefully:", err);
  }
}

/**
 * Check whether Instagram integration is enabled via environment.
 */
export function isInstagramEnabled(): boolean {
  if (process.env.INSTAGRAM_ENABLED === "false") {
    return false;
  }
  return true;
}

/**
 * Convert InstagramConnectionDoc to safe public ConnectionView (API Design §9 line 251).
 * Never exposes tokens, encrypted secrets, or app credentials.
 */
export function connectionDocToView(
  doc: WithId<InstagramConnectionDoc> | InstagramConnectionDoc,
  pendingIntentCount: number = 0
): ConnectionView {
  const isAvailable = doc.state === "connected" && !doc.reconciliationOnly;

  return {
    id: doc._id,
    revision: doc.revision,
    state: doc.state,
    account:
      doc.instagramUserId && doc.username
        ? {
            id: doc.instagramUserId,
            username: doc.username,
            type: doc.accountType || "CREATOR",
          }
        : null,
    destinationEpoch: doc.destinationEpoch,
    expiresAt: doc.expiresAt ? doc.expiresAt.toISOString() : null,
    publishingAvailable: isAvailable,
    pendingIntentCount,
  };
}

/**
 * I03 GET /api/instagram/connection
 * Retrieve user's current Instagram connection.
 */
export async function getInstagramConnection(ownerId: string): Promise<ConnectionView | null> {
  const db = await getDb();
  await ensureInstagramIndexes(db);

  const doc = await db.collection<InstagramConnectionDoc>("instagramConnections").findOne({ ownerId });
  if (!doc) {
    return null;
  }

  // Count pending uncompleted publish intents for this user if publishIntents collection exists
  let pendingCount = 0;
  try {
    pendingCount = await db.collection("publishIntents").countDocuments({
      ownerId,
      unresolved: true,
    });
  } catch {}

  return connectionDocToView(doc, pendingCount);
}

function resolveInstagramRedirectUri(redirectOrigin?: string): string {
  if (process.env.INSTAGRAM_REDIRECT_URI) {
    return process.env.INSTAGRAM_REDIRECT_URI;
  }
  const baseOrigin = (
    redirectOrigin ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.APP_URL ||
    process.env.TEST_BASE_URL ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");
  return `${baseOrigin}/api/instagram/callback`;
}

/**
 * I01 POST /api/instagram/connect
 * Generate session-bound single-use OAuth state and authorization URL (System Design §12.1).
 */
export async function createInstagramConnectUrl(params: {
  ownerId: string;
  sessionToken: string;
  returnProjectId?: string;
  redirectOrigin?: string;
}): Promise<{ authorizationUrl: string; expiresAt: string }> {
  if (!isInstagramEnabled()) {
    throw {
      status: 503,
      code: "INTEGRATION_UNAVAILABLE",
      message: "Instagram integration is currently unavailable.",
    };
  }

  const isDevMock = process.env.INSTAGRAM_DEV_MOCK === "true" || process.env.NODE_ENV === "test";
  if (!isDevMock && (!process.env.META_APP_ID || !process.env.META_APP_SECRET)) {
    throw {
      status: 503,
      code: "INTEGRATION_UNAVAILABLE",
      message: "Meta/Instagram OAuth credentials are not configured.",
    };
  }

  const db = await getDb();
  await ensureInstagramIndexes(db);

  // Generate 32-byte cryptographically secure random state
  const rawState = crypto.randomBytes(32).toString("hex");
  const stateHash = crypto.createHash("sha256").update(rawState).digest("hex");
  const sessionTokenStr = params.sessionToken || "";
  const initiatingSessionHash = crypto.createHash("sha256").update(sessionTokenStr || crypto.randomBytes(16).toString("hex")).digest("hex");

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000); // 10 minutes expiry

  const stateDoc: OAuthStateDoc = {
    _id: generateId("oas"),
    schemaVersion: 1,
    ownerId: params.ownerId,
    stateHash,
    initiatingSessionHash,
    returnProjectId: params.returnProjectId || null,
    state: "pending",
    expiresAt,
    consumedAt: null,
    createdAt: now,
  };

  await db.collection<OAuthStateDoc>("oauthStates").insertOne(stateDoc);

  const redirectUri = resolveInstagramRedirectUri(params.redirectOrigin);
  const appId = process.env.META_APP_ID || "100000000000001";
  const scopes = REQUIRED_INSTAGRAM_SCOPES.join(",");

  let authorizationUrl: string;
  if (isDevMock) {
    // In dev mock mode, immediately redirect to callback with mock creator code to link account locally
    const mockCallbackUrl = new URL(redirectUri);
    mockCallbackUrl.searchParams.set("code", "mock_code_creator_parteek");
    mockCallbackUrl.searchParams.set("state", rawState);
    authorizationUrl = mockCallbackUrl.toString();
  } else {
    const authUrl = new URL("https://www.instagram.com/oauth/authorize");
    authUrl.searchParams.set("enable_fb_login", "0");
    authUrl.searchParams.set("force_authentication", "1");
    authUrl.searchParams.set("client_id", appId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", scopes);
    authUrl.searchParams.set("state", rawState);
    authorizationUrl = authUrl.toString();
  }

  return {
    authorizationUrl,
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * Mock account profile details for testing and development.
 */
export interface MockAccountProfile {
  id: string;
  username: string;
  account_type: InstagramAccountType | "PERSONAL";
}

/**
 * Exchange code with Meta or mock test harness.
 */
async function exchangeCodeForAccount(
  code: string,
  redirectOrigin?: string
): Promise<{
  token: string;
  account: MockAccountProfile;
  expiresInSeconds: number;
}> {
  const allowMockOAuth =
    process.env.INSTAGRAM_DEV_MOCK === "true" || process.env.NODE_ENV !== "production";

  // Check mock scenarios for tests / local development only
  if (allowMockOAuth && (code.includes("personal") || code.includes("unsupported"))) {
    return {
      token: `mock_tok_${crypto.randomBytes(16).toString("hex")}`,
      account: {
        id: "178414999990001",
        username: "personal_alex",
        account_type: "PERSONAL",
      },
      expiresInSeconds: 60 * 86400,
    };
  }

  if (allowMockOAuth && (code.includes("account_b") || code.includes("different"))) {
    return {
      token: `mock_tok_${crypto.randomBytes(16).toString("hex")}`,
      account: {
        id: "17841400000000002",
        username: "rohan_science",
        account_type: "BUSINESS",
      },
      expiresInSeconds: 60 * 86400,
    };
  }

  if (allowMockOAuth && code.includes("conflict_user")) {
    return {
      token: `mock_tok_${crypto.randomBytes(16).toString("hex")}`,
      account: {
        id: "17841400000000099",
        username: "creator_conflict",
        account_type: "CREATOR",
      },
      expiresInSeconds: 60 * 86400,
    };
  }

  // Dynamic mock creator account for independent test scenarios
  if (allowMockOAuth && (code.startsWith("test_code_creator_") || code.startsWith("mock_code_creator_"))) {
    const suffix = code.replace(/^(test|mock)_code_creator_/, "");
    const numericSuffix = crypto.createHash("md5").update(suffix).digest("hex").replace(/\D/g, "").slice(0, 10);
    return {
      token: `mock_tok_${crypto.randomBytes(16).toString("hex")}`,
      account: {
        id: `1784149${numericSuffix.padEnd(10, "0")}`,
        username: `creator_${suffix}`,
        account_type: "CREATOR",
      },
      expiresInSeconds: 60 * 86400,
    };
  }

  // Default mock account (dev/test only)
  if (
    process.env.INSTAGRAM_DEV_MOCK === "true" ||
    process.env.NODE_ENV === "test" ||
    (allowMockOAuth && (code.startsWith("test_code_") || code.startsWith("mock_code_") || !process.env.META_APP_SECRET))
  ) {
    return {
      token: `mock_tok_${crypto.randomBytes(16).toString("hex")}`,
      account: {
        id: "17841400000000001",
        username: "learnwithalex",
        account_type: "CREATOR",
      },
      expiresInSeconds: 60 * 86400, // 60 days
    };
  }

  // Live Meta Graph API token exchange
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("Meta/Instagram OAuth credentials are not configured.");
  }
  const redirectUri = resolveInstagramRedirectUri(redirectOrigin);

  const tokenParams = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code,
  });

  const tokenRes = await fetch("https://api.instagram.com/oauth/access_token", {
    method: "POST",
    body: tokenParams,
  });

  if (!tokenRes.ok) {
    throw new Error(`Meta token exchange failed with HTTP ${tokenRes.status}`);
  }

  const tokenData = await tokenRes.json();
  const shortLivedToken = tokenData.access_token;

  // Exchange for long-lived token (60-day validity)
  const exchangeUrl = new URL("https://graph.instagram.com/access_token");
  exchangeUrl.searchParams.set("grant_type", "ig_exchange_token");
  exchangeUrl.searchParams.set("client_secret", appSecret);
  exchangeUrl.searchParams.set("access_token", shortLivedToken);

  const longLivedRes = await fetch(exchangeUrl.toString());
  const longLivedData = longLivedRes.ok ? await longLivedRes.json() : tokenData;
  const accessToken = longLivedData.access_token || shortLivedToken;
  const expiresIn = longLivedData.expires_in || 5184000;

  // Fetch account profile (Meta returns "MEDIA_CREATOR" for Creator accounts on graph.instagram.com)
  const fetchMe = async (fields: string) => {
    const meUrl = new URL("https://graph.instagram.com/v20.0/me");
    meUrl.searchParams.set("fields", fields);
    meUrl.searchParams.set("access_token", accessToken);
    return fetch(meUrl.toString());
  };

  let meRes = await fetchMe("user_id,id,username,account_type");
  if (!meRes.ok) {
    meRes = await fetchMe("id,username,account_type");
  }
  if (!meRes.ok) {
    throw new Error(`Failed to fetch Instagram account details: ${meRes.status}`);
  }

  const meData = await meRes.json();
  const rawAccountType = String(meData.account_type || "").trim().toUpperCase();
  const normalizedAccountType: InstagramAccountType | "PERSONAL" =
    rawAccountType === "BUSINESS"
      ? "BUSINESS"
      : rawAccountType === "CREATOR" || rawAccountType === "MEDIA_CREATOR"
        ? "CREATOR"
        : "PERSONAL";

  if (normalizedAccountType === "PERSONAL") {
    console.warn(`[Instagram OAuth] Rejected unsupported account_type="${rawAccountType || "empty"}"`);
  }

  return {
    token: accessToken,
    account: {
      id: String(meData.user_id || meData.id),
      username: meData.username,
      account_type: normalizedAccountType,
    },
    expiresInSeconds: expiresIn,
  };
}

export type OAuthCallbackOutcome =
  | "connected"
  | "unsupported_account"
  | "conflict"
  | "cancelled"
  | "failed"
  | "invalid_state";

/**
 * I02 GET /api/instagram/callback
 * Validate state, exchange code, verify account eligibility, enforce unique owner isolation,
 * encrypt token and save/update connection (System Design §12.1).
 */
export async function handleInstagramOAuthCallback(params: {
  code?: string;
  state?: string;
  error?: string;
  errorReason?: string;
  errorDescription?: string;
  sessionToken: string;
  ownerId: string;
  redirectOrigin?: string;
}): Promise<{
  outcome: OAuthCallbackOutcome;
  returnProjectId?: string | null;
  account?: MockAccountProfile;
  message?: string;
}> {
  const { code, state, error, sessionToken, ownerId } = params;

  if (!state || typeof state !== "string" || state.trim().length === 0) {
    return { outcome: "invalid_state" };
  }

  const db = await getDb();
  await ensureInstagramIndexes(db);

  const stateHash = crypto.createHash("sha256").update(state.trim()).digest("hex");
  const sessionTokenStr = sessionToken || "";
  const initiatingSessionHash = crypto.createHash("sha256").update(sessionTokenStr || crypto.randomBytes(16).toString("hex")).digest("hex");
  const now = new Date();

  // Atomically find and consume pending OAuth state
  const oauthDoc = await db.collection<OAuthStateDoc>("oauthStates").findOneAndUpdate(
    {
      stateHash,
      ownerId,
      initiatingSessionHash,
      state: "pending",
      expiresAt: { $gt: now },
    },
    {
      $set: {
        state: error ? "failed" : "consumed",
        consumedAt: now,
      },
    },
    { returnDocument: "after" }
  );

  if (!oauthDoc) {
    // State missing, expired, session mismatch, or already consumed (replay)
    return { outcome: "invalid_state" };
  }

  const returnProjectId = oauthDoc.returnProjectId || null;

  // Handle provider-side user cancellation or error
  if (error || !code) {
    return {
      outcome: "cancelled",
      returnProjectId,
      message: "Authorization was cancelled by user.",
    };
  }

  // Exchange code for token and account details
  let exchangeResult: { token: string; account: MockAccountProfile; expiresInSeconds: number };
  try {
    exchangeResult = await exchangeCodeForAccount(code, params.redirectOrigin);
  } catch (err: unknown) {
    return {
      outcome: "failed",
      returnProjectId,
      message: err instanceof Error ? err.message : "Failed to exchange OAuth code with Meta.",
    };
  }

  const { token, account, expiresInSeconds } = exchangeResult;

  // Enforce account eligibility: Meta requires CREATOR or BUSINESS account
  if (account.account_type !== "BUSINESS" && account.account_type !== "CREATOR") {
    return {
      outcome: "unsupported_account",
      returnProjectId,
      account,
      message: `Account @${account.username} is a ${account.account_type} account. Instagram Reels publishing requires a Creator or Business account.`,
    };
  }

  // Enforce unique instagramUserId without disclosing existing owner identity (System Design §12.1)
  const existingWithAccount = await db
    .collection<InstagramConnectionDoc>("instagramConnections")
    .findOne({ instagramUserId: account.id });

  if (existingWithAccount && existingWithAccount.ownerId !== ownerId) {
    // Generic conflict: another user already owns this account destination
    return {
      outcome: "conflict",
      returnProjectId,
      message: "This Instagram account is currently connected to another workspace.",
    };
  }

  // Prepare connection document
  const expiresAt = new Date(now.getTime() + expiresInSeconds * 1000);
  const existingConn = await db
    .collection<InstagramConnectionDoc>("instagramConnections")
    .findOne({ ownerId });

  const connectionId = existingConn?._id || generateId("igc");

  // Encrypt token with AES-256-GCM and associated data binding
  const associatedData = `${ownerId}:${connectionId}:instagram_access_token`;
  const encryptedToken = encryptSecret(token, associatedData, 1);

  if (existingConn) {
    const previousAccountId = existingConn.instagramUserId || existingConn.lastInstagramUserId;
    const isSameAccount = previousAccountId === account.id;
    const nextDestinationEpoch = isSameAccount
      ? existingConn.destinationEpoch
      : existingConn.destinationEpoch + 1;

    // Check if switching accounts while old account has pending/unresolved publish submissions
    if (!isSameAccount) {
      const unresolvedCount = await db.collection("publishIntents").countDocuments({
        ownerId,
        unresolved: true,
      });
      if (unresolvedCount > 0) {
        // Must pause/reconcile before overwriting with a different account
        // Mark pending unsubmitted intents paused_auth
        await db.collection("publishIntents").updateMany(
          { ownerId, unresolved: true, state: "scheduled" },
          { $set: { state: "paused_auth", updatedAt: now } }
        );
      }
    }

    await db.collection<InstagramConnectionDoc>("instagramConnections").updateOne(
      { ownerId },
      {
        $set: {
          state: "connected",
          instagramUserId: account.id,
          username: account.username,
          accountType: account.account_type,
          scopes: REQUIRED_INSTAGRAM_SCOPES,
          encryptedToken,
          expiresAt,
          destinationEpoch: nextDestinationEpoch,
          reconciliationOnly: false,
          lastInstagramUserId: account.id,
          updatedAt: now,
        },
        $inc: {
          revision: 1,
          tokenRevision: 1,
        },
      }
    );
  } else {
    // Fresh connection doc
    const newDoc: InstagramConnectionDoc = {
      _id: connectionId,
      schemaVersion: 1,
      ownerId,
      revision: 1,
      state: "connected",
      instagramUserId: account.id,
      username: account.username,
      accountType: account.account_type,
      scopes: REQUIRED_INSTAGRAM_SCOPES,
      encryptedToken,
      expiresAt,
      tokenRevision: 1,
      destinationEpoch: 1,
      refreshLease: null,
      reconciliationOnly: false,
      lastInstagramUserId: account.id,
      createdAt: now,
      updatedAt: now,
    };
    await db.collection<InstagramConnectionDoc>("instagramConnections").insertOne(newDoc);
  }

  return {
    outcome: "connected",
    returnProjectId,
    account,
  };
}

/**
 * I04 DELETE /api/instagram/connection
 * Disconnect Instagram account with CAS checking and intent pausing (System Design §12.1).
 */
export async function disconnectInstagramConnection(params: {
  ownerId: string;
  expectedRevision: number;
  confirmPausePending: boolean;
}): Promise<{
  connection: ConnectionView;
  pausedIntentCount: number;
  reconciliationPending: boolean;
}> {
  const { ownerId, expectedRevision, confirmPausePending } = params;

  if (typeof expectedRevision !== "number" || expectedRevision < 1) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "expectedRevision must be a positive integer.",
    };
  }

  if (confirmPausePending !== true) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "confirmPausePending: true is required to confirm pausing any pending deliveries.",
    };
  }

  const db = await getDb();
  await ensureInstagramIndexes(db);
  const now = new Date();

  const existing = await db
    .collection<InstagramConnectionDoc>("instagramConnections")
    .findOne({ ownerId });

  if (!existing || existing.state === "disconnected") {
    // Already disconnected or absent
    const placeholder: ConnectionView = {
      id: existing?._id || "igc_none",
      revision: existing ? existing.revision : 1,
      state: "disconnected",
      account: null,
      destinationEpoch: existing?.destinationEpoch || 1,
      expiresAt: null,
      publishingAvailable: false,
      pendingIntentCount: 0,
    };
    return { connection: placeholder, pausedIntentCount: 0, reconciliationPending: false };
  }

  if (existing.revision !== expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Connection has changed in another session. Please reload connection state.",
      details: { currentRevision: existing.revision },
    };
  }

  // Pause scheduled intents
  let pausedCount = 0;
  try {
    const pauseResult = await db.collection("publishIntents").updateMany(
      {
        ownerId,
        unresolved: true,
        state: "scheduled",
      },
      {
        $set: { state: "paused_auth", updatedAt: now },
      }
    );
    pausedCount = pauseResult.modifiedCount || 0;
  } catch {}

  // Check if submitted publications are in flight needing reconciliation
  let hasInFlightSubmissions = false;
  try {
    const inFlightCount = await db.collection("publishIntents").countDocuments({
      ownerId,
      unresolved: true,
      state: { $in: ["submitting", "processing", "claimed"] },
    });
    hasInFlightSubmissions = inFlightCount > 0;
  } catch {}

  let updatedDoc: WithId<InstagramConnectionDoc> | null;

  if (hasInFlightSubmissions) {
    // Keep account reservation and encrypted token for background reconciliation only
    updatedDoc = await db.collection<InstagramConnectionDoc>("instagramConnections").findOneAndUpdate(
      { ownerId, revision: expectedRevision },
      {
        $set: {
          state: "disconnected",
          reconciliationOnly: true,
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );
  } else {
    // Fully resolved disconnect: erase token and unset account credentials
    updatedDoc = await db.collection<InstagramConnectionDoc>("instagramConnections").findOneAndUpdate(
      { ownerId, revision: expectedRevision },
      {
        $set: {
          state: "disconnected",
          reconciliationOnly: false,
          lastInstagramUserId: existing.instagramUserId,
          updatedAt: now,
        },
        $unset: {
          encryptedToken: "",
          instagramUserId: "",
          username: "",
          accountType: "",
          expiresAt: "",
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );
  }

  if (!updatedDoc) {
    const reQuery = await db
      .collection<InstagramConnectionDoc>("instagramConnections")
      .findOne({ ownerId });
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Connection modified concurrently.",
      details: { currentRevision: reQuery?.revision ?? expectedRevision },
    };
  }

  return {
    connection: connectionDocToView(updatedDoc, pausedCount),
    pausedIntentCount: pausedCount,
    reconciliationPending: hasInFlightSubmissions,
  };
}

