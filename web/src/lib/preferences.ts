import { Db } from "mongodb";
import { getDb } from "./mongodb.ts";
import { generateId } from "./auth.ts";

// ============================================================================
// Types & Document Interfaces (DB Section 5.1 & System Design §5.2)
// ============================================================================

export interface PreferencesDoc {
  _id: string; // prf_...
  schemaVersion: 1;
  ownerId: string;
  revision: number; // starts at 1, incremented on each CAS update
  timezone: string; // IANA string <= 100, e.g. "Asia/Kolkata"
  defaultVoicePreset: string; // <= 64, e.g. "indian-english-male"
  createdAt: Date;
  updatedAt: Date;
}

export interface PreferencesView {
  revision: number;
  timezone: string;
  defaultVoicePreset: string;
}

export const DEFAULT_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_VOICE_PRESET = "indian-english-male";

export const ALLOWED_VOICE_PRESETS = new Set([
  "indian-english-male",
  "indian-english-female",
  "daniel-test",
  "daniel",
]);

/**
 * Validate whether a string is a valid IANA timezone.
 * Uses the runtime's Intl.DateTimeFormat parser.
 */
export function isValidIanaTimezone(tz: string): boolean {
  if (typeof tz !== "string" || tz.trim().length === 0 || tz.length > 100) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate whether a string is an available voice preset.
 */
export function isValidVoicePreset(preset: string): boolean {
  if (typeof preset !== "string" || preset.trim().length === 0 || preset.length > 64) {
    return false;
  }
  const trimmed = preset.trim();
  return ALLOWED_VOICE_PRESETS.has(trimmed) || trimmed === "indian_male" || trimmed === "indian_female";
}

/**
 * Ensure index { ownerId: 1 } unique on preferences collection.
 */
export async function ensurePreferencesIndexes(db: Db): Promise<void> {
  try {
    await db.collection("preferences").createIndex(
      { ownerId: 1 },
      { name: "preference_owner", unique: true }
    );
  } catch {
    // Index may already exist
  }
}

/**
 * Convert PreferencesDoc to public PreferencesView.
 */
export function preferencesDocToView(doc: PreferencesDoc): PreferencesView {
  const normalizedVoice =
    doc.defaultVoicePreset === "indian_male"
      ? "indian-english-male"
      : doc.defaultVoicePreset === "indian_female"
      ? "indian-english-female"
      : doc.defaultVoicePreset;

  return {
    revision: doc.revision,
    timezone: doc.timezone,
    defaultVoicePreset: normalizedVoice,
  };
}

/**
 * P08 — Get user personal preferences.
 * If not yet created, returns standard default values.
 */
export async function getPreferences(ownerId: string): Promise<PreferencesView> {
  const db = await getDb();
  await ensurePreferencesIndexes(db);

  const doc = await db.collection<PreferencesDoc>("preferences").findOne({ ownerId });
  if (!doc) {
    return {
      revision: 1,
      timezone: DEFAULT_TIMEZONE,
      defaultVoicePreset: DEFAULT_VOICE_PRESET,
    };
  }

  return preferencesDocToView(doc);
}

/**
 * P09 — Update user personal preferences with CAS revision checking.
 * Rejects stale updates with 409 REVISION_CONFLICT.
 * Validates timezone (422 INVALID_TIMEZONE) and voice preset (422 VOICE_UNAVAILABLE).
 */
export async function updatePreferences(params: {
  ownerId: string;
  expectedRevision: number;
  timezone?: string;
  defaultVoicePreset?: string;
}): Promise<PreferencesView> {
  const { ownerId, expectedRevision, timezone, defaultVoicePreset } = params;

  if (typeof expectedRevision !== "number" || expectedRevision < 1) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "expectedRevision must be a positive number.",
    };
  }

  if (timezone === undefined && defaultVoicePreset === undefined) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "At least one preference field (timezone or defaultVoicePreset) must be provided.",
    };
  }

  if (timezone !== undefined && !isValidIanaTimezone(timezone)) {
    throw {
      status: 422,
      code: "INVALID_TIMEZONE",
      message: `Invalid IANA timezone: "${timezone}". Must be a valid timezone name (e.g. "Asia/Kolkata", "America/New_York").`,
    };
  }

  if (defaultVoicePreset !== undefined && !isValidVoicePreset(defaultVoicePreset)) {
    throw {
      status: 422,
      code: "VOICE_UNAVAILABLE",
      message: `Voice preset "${defaultVoicePreset}" is not available. Must be one of: ${Array.from(ALLOWED_VOICE_PRESETS).join(", ")}.`,
    };
  }

  const db = await getDb();
  await ensurePreferencesIndexes(db);
  const now = new Date();

  const existing = await db.collection<PreferencesDoc>("preferences").findOne({ ownerId });

  if (!existing) {
    if (expectedRevision !== 1) {
      throw {
        status: 409,
        code: "REVISION_CONFLICT",
        message: "Preferences revision conflict. Expected revision does not match current state.",
        details: { currentRevision: 1 },
      };
    }

    const cleanVoice = defaultVoicePreset
      ? defaultVoicePreset.trim() === "indian_male"
        ? "indian-english-male"
        : defaultVoicePreset.trim() === "indian_female"
        ? "indian-english-female"
        : defaultVoicePreset.trim()
      : DEFAULT_VOICE_PRESET;

    const newDoc: PreferencesDoc = {
      _id: generateId("prf"),
      schemaVersion: 1,
      ownerId,
      revision: 2,
      timezone: timezone ? timezone.trim() : DEFAULT_TIMEZONE,
      defaultVoicePreset: cleanVoice,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await db.collection<PreferencesDoc>("preferences").insertOne(newDoc);
      return preferencesDocToView(newDoc);
    } catch {
      // If concurrent insert occurred, re-query and throw conflict
      const reQuery = await db.collection<PreferencesDoc>("preferences").findOne({ ownerId });
      throw {
        status: 409,
        code: "REVISION_CONFLICT",
        message: "Preferences revision conflict.",
        details: { currentRevision: reQuery?.revision ?? 1 },
      };
    }
  }

  if (existing.revision !== expectedRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Preferences have changed in another session. Please reload the latest preferences.",
      details: { currentRevision: existing.revision },
    };
  }

  const updateFields: Partial<PreferencesDoc> = {
    updatedAt: now,
  };
  if (timezone !== undefined) updateFields.timezone = timezone.trim();
  if (defaultVoicePreset !== undefined) {
    const trimmed = defaultVoicePreset.trim();
    updateFields.defaultVoicePreset =
      trimmed === "indian_male"
        ? "indian-english-male"
        : trimmed === "indian_female"
        ? "indian-english-female"
        : trimmed;
  }

  const result = await db.collection<PreferencesDoc>("preferences").findOneAndUpdate(
    { ownerId, revision: expectedRevision },
    {
      $set: updateFields,
      $inc: { revision: 1 },
    },
    { returnDocument: "after" }
  );

  if (!result) {
    const reQuery = await db.collection<PreferencesDoc>("preferences").findOne({ ownerId });
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Preferences have changed in another session.",
      details: { currentRevision: reQuery?.revision ?? expectedRevision },
    };
  }

  return preferencesDocToView(result);
}
