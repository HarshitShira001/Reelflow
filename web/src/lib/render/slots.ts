import { Db } from "mongodb";
import { getDb } from "../mongodb.ts";
import type { RenderSlot } from "./types.ts";

// Maximum concurrent render sandboxes (System Design §8.4)
export const MAX_GLOBAL_RENDER_SLOTS = 2;
export const MAX_OWNER_RENDER_SLOTS = 1;
export const DEFAULT_LEASE_SECONDS = 90;

let renderSlotIndexesEnsured = false;

export async function ensureRenderSlotIndexes(db: Db): Promise<void> {
  if (renderSlotIndexesEnsured) return;
  try {
    const slots = db.collection<RenderSlot>("renderSlots");
    await slots.createIndex({ expiresAt: 1 }, { name: "slot_expiry" }).catch(() => {});
    await slots.createIndex({ ownerId: 1, expiresAt: 1 }, { name: "slot_owner_active" }).catch(() => {});
    renderSlotIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: renderSlot index setup:", err);
  }
}

/**
 * Claim a leased render slot in MongoDB.
 * Enforces:
 *   - At most 2 active sandboxes globally
 *   - At most 1 active sandbox per owner
 */
export async function claimRenderSlot(params: {
  ownerId: string;
  jobId: string;
  attemptId: string;
  leaseSeconds?: number;
}): Promise<
  | { claimed: true; slot: RenderSlot; fencingToken: number }
  | { claimed: false; reason: "GLOBAL_LIMIT_EXCEEDED" | "OWNER_LIMIT_EXCEEDED" }
> {
  const { ownerId, jobId, attemptId, leaseSeconds = DEFAULT_LEASE_SECONDS } = params;
  const db = await getDb();
  await ensureRenderSlotIndexes(db);
  const slots = db.collection<RenderSlot>("renderSlots");

  const now = new Date();

  // 1. Housekeeping: purge expired slot claims
  await slots.deleteMany({ expiresAt: { $lt: now } });

  // 2. Check per-owner concurrency limit
  const activeOwnerSlots = await slots.countDocuments({
    ownerId,
    expiresAt: { $gte: now },
  });

  if (activeOwnerSlots >= MAX_OWNER_RENDER_SLOTS) {
    return { claimed: false, reason: "OWNER_LIMIT_EXCEEDED" };
  }

  // 3. Check global concurrency limit
  const activeGlobalSlots = await slots.countDocuments({
    expiresAt: { $gte: now },
  });

  if (activeGlobalSlots >= MAX_GLOBAL_RENDER_SLOTS) {
    return { claimed: false, reason: "GLOBAL_LIMIT_EXCEEDED" };
  }

  // 4. Claim slot atomically
  const expiresAt = new Date(now.getTime() + leaseSeconds * 1000);
  const fencingToken = Date.now();

  const slot: RenderSlot = {
    _id: attemptId,
    ownerId,
    jobId,
    attemptId,
    leasedAt: now,
    expiresAt,
    fencingToken,
  };

  try {
    await slots.insertOne(slot);
    return { claimed: true, slot, fencingToken };
  } catch (err: unknown) {
    // If slot with attemptId already exists, update and renew
    if ((err as { code?: number })?.code === 11000) {
      await slots.updateOne(
        { _id: attemptId },
        {
          $set: {
            expiresAt,
            fencingToken,
          },
        }
      );
      return { claimed: true, slot, fencingToken };
    }
    throw err;
  }
}

/**
 * Renew an active leased render slot.
 */
export async function renewRenderSlot(params: {
  attemptId: string;
  extendSeconds?: number;
}): Promise<boolean> {
  const { attemptId, extendSeconds = 30 } = params;
  const db = await getDb();
  const slots = db.collection<RenderSlot>("renderSlots");

  const now = new Date();
  const expiresAt = new Date(now.getTime() + extendSeconds * 1000);

  const res = await slots.updateOne(
    { _id: attemptId, expiresAt: { $gte: now } },
    { $set: { expiresAt } }
  );

  return res.modifiedCount > 0;
}

/**
 * Release an active render slot immediately upon completion or cancellation.
 */
export async function releaseRenderSlot(params: {
  attemptId: string;
}): Promise<void> {
  const { attemptId } = params;
  const db = await getDb();
  await db.collection<RenderSlot>("renderSlots").deleteOne({ _id: attemptId });
}

