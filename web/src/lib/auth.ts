import crypto from "node:crypto";
import { Db } from "mongodb";
import { getDb } from "./mongodb.ts";

export interface UserDoc {
  _id: string;
  schemaVersion: number;
  name: string;
  email: string;
  normalizedEmail: string;
  passwordHash: string;
  salt: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SessionDoc {
  _id: string;
  schemaVersion: number;
  userId: string;
  token: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface InternalAccessDoc {
  _id: string;
  schemaVersion: number;
  normalizedEmail: string;
  enabled: boolean;
  provisionedUserId?: string;
  provisioningState: "pending" | "active" | "disabled";
  operatorRef: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PreferencesDoc {
  _id: string;
  schemaVersion: number;
  ownerId: string;
  revision: number;
  timezone: string;
  defaultVoicePreset: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RateLimitBucketDoc {
  _id?: string;
  subjectHash: string;
  action: string;
  windowStart: Date;
  count: number;
  expiresAt: Date;
}

export interface SessionView {
  user: {
    id: string;
    email: string;
    name: string;
    fullName?: string;
  };
  expiresAt: string;
  workspaceId: string;
  capabilities: {
    generation: boolean;
    instagramPublishing: boolean;
  };
}

export const SESSION_COOKIE_NAME = "session_token";
export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days in ms

export function generateId(prefix: string): string {
  const random = crypto.randomBytes(12).toString("hex");
  return `${prefix}_${random}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { hash, salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  try {
    const key = crypto.scryptSync(password, salt, 64).toString("hex");
    return crypto.timingSafeEqual(Buffer.from(key, "hex"), Buffer.from(hash, "hex"));
  } catch {
    return false;
  }
}

let indexesEnsured = false;
export async function ensureAuthIndexes(db: Db): Promise<void> {
  if (indexesEnsured) return;
  try {
    // 1. internalAccess indexes
    const internalAccess = db.collection<InternalAccessDoc>("internalAccess");
    await internalAccess.createIndex(
      { normalizedEmail: 1 },
      { unique: true, name: "access_email" }
    ).catch(() => {});
    await internalAccess.createIndex(
      { provisionedUserId: 1 },
      {
        unique: true,
        partialFilterExpression: { provisionedUserId: { $type: "string" } },
        name: "access_user",
      }
    ).catch(() => {});

    // 2. users indexes
    const users = db.collection<UserDoc>("users");
    await users.createIndex(
      { normalizedEmail: 1 },
      { unique: true, name: "users_normalized_email" }
    ).catch(() => {});

    // 3. sessions indexes
    const sessions = db.collection<SessionDoc>("sessions");
    await sessions.createIndex(
      { token: 1 },
      { unique: true, name: "session_token" }
    ).catch(() => {});
    await sessions.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "session_ttl" }
    ).catch(() => {});

    // 4. preferences indexes
    const preferences = db.collection<PreferencesDoc>("preferences");
    await preferences.createIndex(
      { ownerId: 1 },
      { unique: true, name: "preference_owner" }
    ).catch(() => {});

    // 5. rateLimitBuckets indexes
    const rateLimits = db.collection<RateLimitBucketDoc>("rateLimitBuckets");
    await rateLimits.createIndex(
      { subjectHash: 1, action: 1, windowStart: 1 },
      { unique: true, name: "rate_bucket" }
    ).catch(() => {});
    await rateLimits.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "rate_expiry" }
    ).catch(() => {});

    indexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Index setup handled gracefully:", err);
  }
}

export async function signUpUser(params: {
  fullName: string;
  email: string;
  password: string;
}): Promise<{ session: SessionDoc; sessionView: SessionView; token: string }> {
  const db = await getDb();
  await ensureAuthIndexes(db);

  const name = params.fullName.trim();
  const rawEmail = params.email.trim();
  const normalized = normalizeEmail(rawEmail);
  const password = params.password;

  if (!name || name.length > 100) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Please enter a valid full name (1 to 100 characters).",
    };
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!normalized || normalized.length > 254 || !emailRegex.test(normalized)) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Please enter a valid email address.",
    };
  }

  if (!password || password.length < 10) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Password requires at least 10 characters.",
    };
  }

  if (!/\d/.test(password)) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Password must contain at least one numeral.",
    };
  }

  const users = db.collection<UserDoc>("users");
  const existingUser = await users.findOne({ normalizedEmail: normalized });
  if (existingUser) {
    throw {
      status: 409,
      code: "USER_EXISTS",
      message: "An account with this email already exists. Please sign in.",
    };
  }

  const internalAccess = db.collection<InternalAccessDoc>("internalAccess");
  const accessEntry = await internalAccess.findOne({ normalizedEmail: normalized });

  if (accessEntry && !accessEntry.enabled) {
    throw {
      status: 403,
      code: "ACCESS_DISABLED",
      message: "Access has been disabled for this email. Contact your administrator.",
    };
  }

  const userId = generateId("usr");
  const now = new Date();
  const { hash, salt } = hashPassword(password);

  const newUser: UserDoc = {
    _id: userId,
    schemaVersion: 1,
    name,
    email: rawEmail,
    normalizedEmail: normalized,
    passwordHash: hash,
    salt,
    createdAt: now,
    updatedAt: now,
  };
  await users.insertOne(newUser);

  // Maintain internalAccess
  if (accessEntry) {
    await internalAccess.updateOne(
      { _id: accessEntry._id },
      {
        $set: {
          provisionedUserId: userId,
          provisioningState: "active",
          updatedAt: now,
        },
      }
    );
  } else {
    const accessId = generateId("acc");
    await internalAccess.insertOne({
      _id: accessId,
      schemaVersion: 1,
      normalizedEmail: normalized,
      enabled: true,
      provisionedUserId: userId,
      provisioningState: "active",
      operatorRef: "self-signup",
      createdAt: now,
      updatedAt: now,
    });
  }

  // Create default preferences
  const preferences = db.collection<PreferencesDoc>("preferences");
  await preferences.insertOne({
    _id: generateId("prf"),
    schemaVersion: 1,
    ownerId: userId,
    revision: 1,
    timezone: "Asia/Kolkata",
    defaultVoicePreset: "indian-english-male",
    createdAt: now,
    updatedAt: now,
  });

  // Create session
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
  const session: SessionDoc = {
    _id: generateId("ses"),
    schemaVersion: 1,
    userId,
    token,
    expiresAt,
    createdAt: now,
  };
  await db.collection<SessionDoc>("sessions").insertOne(session);

  const sessionView: SessionView = {
    user: {
      id: userId,
      email: rawEmail,
      name,
      fullName: name,
    },
    expiresAt: expiresAt.toISOString(),
    workspaceId: userId,
    capabilities: {
      generation: true,
      instagramPublishing: false,
    },
  };

  return { session, sessionView, token };
}

export async function signInUser(params: {
  email: string;
  password: string;
}): Promise<{ session: SessionDoc; sessionView: SessionView; token: string }> {
  const db = await getDb();
  await ensureAuthIndexes(db);

  const normalized = normalizeEmail(params.email || "");
  const password = params.password || "";

  if (!normalized || !password) {
    throw {
      status: 401,
      code: "INVALID_CREDENTIALS",
      message: "Unable to sign in. Check your details or contact your administrator.",
    };
  }

  const users = db.collection<UserDoc>("users");
  const user = await users.findOne({ normalizedEmail: normalized });

  if (!user) {
    throw {
      status: 401,
      code: "INVALID_CREDENTIALS",
      message: "Unable to sign in. Check your details or contact your administrator.",
    };
  }

  const isValidPassword = verifyPassword(password, user.passwordHash, user.salt);
  if (!isValidPassword) {
    throw {
      status: 401,
      code: "INVALID_CREDENTIALS",
      message: "Unable to sign in. Check your details or contact your administrator.",
    };
  }

  // Check internalAccess
  const internalAccess = db.collection<InternalAccessDoc>("internalAccess");
  const accessEntry = await internalAccess.findOne({ normalizedEmail: normalized });

  if (accessEntry && (!accessEntry.enabled || accessEntry.provisioningState === "disabled")) {
    throw {
      status: 403,
      code: "ACCESS_DISABLED",
      message: "Account access has been disabled. Contact your administrator.",
    };
  }

  // Ensure access entry is linked if missing
  if (!accessEntry) {
    await internalAccess.insertOne({
      _id: generateId("acc"),
      schemaVersion: 1,
      normalizedEmail: normalized,
      enabled: true,
      provisionedUserId: user._id,
      provisioningState: "active",
      operatorRef: "auto-admitted",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } else if (!accessEntry.provisionedUserId) {
    await internalAccess.updateOne(
      { _id: accessEntry._id },
      { $set: { provisionedUserId: user._id, provisioningState: "active", updatedAt: new Date() } }
    );
  }

  // Create session
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
  const now = new Date();

  const session: SessionDoc = {
    _id: generateId("ses"),
    schemaVersion: 1,
    userId: user._id,
    token,
    expiresAt,
    createdAt: now,
  };
  await db.collection<SessionDoc>("sessions").insertOne(session);

  const sessionView: SessionView = {
    user: {
      id: user._id,
      email: user.email,
      name: user.name,
      fullName: user.name,
    },
    expiresAt: expiresAt.toISOString(),
    workspaceId: user._id,
    capabilities: {
      generation: true,
      instagramPublishing: false,
    },
  };

  return { session, sessionView, token };
}

export async function validateSession(token: string): Promise<SessionView | null> {
  if (!token) return null;
  const db = await getDb();
  const sessions = db.collection<SessionDoc>("sessions");
  const session = await sessions.findOne({ token });

  if (!session || new Date(session.expiresAt) <= new Date()) {
    return null;
  }

  const users = db.collection<UserDoc>("users");
  const user = await users.findOne({ _id: session.userId });
  if (!user) return null;

  // Verify internalAccess
  const internalAccess = db.collection<InternalAccessDoc>("internalAccess");
  const access = await internalAccess.findOne({ normalizedEmail: user.normalizedEmail });
  if (access && (!access.enabled || access.provisioningState === "disabled")) {
    return null;
  }

  return {
    user: {
      id: user._id,
      email: user.email,
      name: user.name,
      fullName: user.name,
    },
    expiresAt: new Date(session.expiresAt).toISOString(),
    workspaceId: user._id,
    capabilities: {
      generation: true,
      instagramPublishing: false,
    },
  };
}

export async function signOutUser(token: string): Promise<void> {
  if (!token) return;
  const db = await getDb();
  await db.collection<SessionDoc>("sessions").deleteOne({ token });
}

// ---------------------------------------------------------------------------
// Rate Limiting Throttling for Authentication
// ---------------------------------------------------------------------------

export async function checkRateLimit(params: {
  subject: string;
  action: string;
  maxAttempts: number;
  windowMs: number;
}): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  try {
    const db = await getDb();
    await ensureAuthIndexes(db);
    const subjectHash = crypto.createHash("sha256").update(params.subject).digest("hex");
    const now = new Date();
    const windowStart = new Date(Math.floor(now.getTime() / params.windowMs) * params.windowMs);
    const expiresAt = new Date(windowStart.getTime() + params.windowMs);

    const rateLimits = db.collection<RateLimitBucketDoc>("rateLimitBuckets");
    const bucket = await rateLimits.findOne({
      subjectHash,
      action: params.action,
      windowStart,
    });

    const count = bucket ? bucket.count : 0;
    if (count >= params.maxAttempts) {
      const retryAfterSeconds = Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 1000));
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    return { allowed: true, remaining: params.maxAttempts - count, retryAfterSeconds: 0 };
  } catch (err) {
    console.warn("Notice: Rate limit check fallback:", err);
    return { allowed: true, remaining: params.maxAttempts, retryAfterSeconds: 0 };
  }
}

export async function recordFailedAttempt(params: {
  subject: string;
  action: string;
  windowMs: number;
}): Promise<void> {
  try {
    const db = await getDb();
    await ensureAuthIndexes(db);
    const subjectHash = crypto.createHash("sha256").update(params.subject).digest("hex");
    const now = new Date();
    const windowStart = new Date(Math.floor(now.getTime() / params.windowMs) * params.windowMs);
    const expiresAt = new Date(windowStart.getTime() + params.windowMs);

    const rateLimits = db.collection<RateLimitBucketDoc>("rateLimitBuckets");
    await rateLimits.updateOne(
      { subjectHash, action: params.action, windowStart },
      {
        $inc: { count: 1 },
        $setOnInsert: { expiresAt },
      },
      { upsert: true }
    );
  } catch (err) {
    console.warn("Notice: Failed attempt record fallback:", err);
  }
}

export async function clearFailedAttempts(params: {
  subject: string;
  action: string;
}): Promise<void> {
  try {
    const db = await getDb();
    const subjectHash = crypto.createHash("sha256").update(params.subject).digest("hex");
    const rateLimits = db.collection<RateLimitBucketDoc>("rateLimitBuckets");
    await rateLimits.deleteMany({ subjectHash, action: params.action });
  } catch (err) {
    console.warn("Notice: Clear failed attempts fallback:", err);
  }
}

