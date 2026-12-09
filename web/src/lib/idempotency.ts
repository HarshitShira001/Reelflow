import crypto from "node:crypto";
import { getDb } from "./mongodb";
import { Db } from "mongodb";

export interface CommandDoc {
  _id: string;
  ownerId: string;
  projectId?: string;
  scope: string; // e.g. "POST /api/projects"
  idempotencyKey: string; // 16..128
  requestHash: string; // sha256
  state: "accepted";
  responseStatus: number;
  responseBody: unknown;
  resourceIds: string[];
  createdAt: Date;
  updatedAt: Date;
}

let commandIndexesEnsured = false;

export async function ensureCommandIndexes(db: Db): Promise<void> {
  if (commandIndexesEnsured) return;
  try {
    const commands = db.collection<CommandDoc>("commands");
    await commands.createIndex(
      { ownerId: 1, scope: 1, idempotencyKey: 1 },
      { unique: true, name: "command_key" }
    ).catch(() => {});
    await commands.createIndex(
      { ownerId: 1, projectId: 1 },
      { name: "command_cleanup" }
    ).catch(() => {});
    commandIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Command index setup handled gracefully:", err);
  }
}

export function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== "object") {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return `[${obj.map(canonicalJson).join(",")}]`;
  }
  const record = obj as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`);
  return `{${entries.join(",")}}`;
}

export function hashRequest(body: unknown): string {
  const canonical = canonicalJson(body);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export async function checkIdempotency(params: {
  ownerId: string;
  scope: string;
  idempotencyKey?: string | null;
  requestBody: unknown;
}): Promise<
  | { replayed: true; status: number; body: unknown }
  | { replayed: false; idempotencyKey?: string; requestHash?: string }
> {
  const { ownerId, scope, idempotencyKey, requestBody } = params;

  if (!idempotencyKey) {
    return { replayed: false };
  }

  // Validate idempotency key length (16..128)
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 16 || idempotencyKey.length > 128) {
    throw {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Idempotency-Key must be a string between 16 and 128 characters.",
    };
  }

  const db = await getDb();
  await ensureCommandIndexes(db);

  const requestHash = hashRequest(requestBody);
  const commands = db.collection<CommandDoc>("commands");

  const existing = await commands.findOne({
    ownerId,
    scope,
    idempotencyKey,
  });

  if (existing) {
    if (existing.requestHash === requestHash) {
      return {
        replayed: true,
        status: existing.responseStatus,
        body: existing.responseBody,
      };
    } else {
      throw {
        status: 409,
        code: "IDEMPOTENCY_KEY_REUSED",
        message: "This Idempotency-Key was previously used with a different request payload.",
      };
    }
  }

  return { replayed: false, idempotencyKey, requestHash };
}

export async function saveCommandReceipt(params: {
  ownerId: string;
  scope: string;
  idempotencyKey?: string | null;
  requestHash?: string;
  responseStatus: number;
  responseBody: unknown;
  resourceIds: string[];
  projectId?: string;
}): Promise<void> {
  const {
    ownerId,
    scope,
    idempotencyKey,
    requestHash,
    responseStatus,
    responseBody,
    resourceIds,
    projectId,
  } = params;

  if (!idempotencyKey || !requestHash) return;

  try {
    const db = await getDb();
    await ensureCommandIndexes(db);
    const now = new Date();

    const receipt: CommandDoc = {
      _id: `cmd_${crypto.randomBytes(12).toString("hex")}`,
      ownerId,
      projectId,
      scope,
      idempotencyKey,
      requestHash,
      state: "accepted",
      responseStatus,
      responseBody,
      resourceIds,
      createdAt: now,
      updatedAt: now,
    };

    const commands = db.collection<CommandDoc>("commands");
    await commands.insertOne(receipt).catch((err) => {
      // In case of race condition
      console.warn("Notice: Command receipt save:", err?.message);
    });
  } catch (err) {
    console.warn("Notice: Failed to save command receipt:", err);
  }
}
