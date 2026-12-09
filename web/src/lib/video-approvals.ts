/**
 * F15 — Video approval service (V05)
 *
 * V05 POST /api/videos/:id/approve
 *  - Validates video is in ready_for_review state
 *  - Verifies exact outputHash + renderSpecHash match
 *  - Creates immutable ApprovalDoc in videoApprovals collection
 *  - Updates VideoDoc state → approved, approvalId set
 *  - Returns ApprovalView
 */

import crypto from "node:crypto";
import { Db } from "mongodb";
import { getDb } from "./mongodb";
import { generateId } from "./auth";
import { VideoDoc, ensureVideoIndexes } from "./videos";
import { ProjectDoc } from "./projects";
import { ApprovalDoc, ApprovalView } from "./revisions";

// ============================================================================
// Index management
// ============================================================================

let videoApprovalIndexesEnsured = false;

async function ensureVideoApprovalIndexes(db: Db): Promise<void> {
  if (videoApprovalIndexesEnsured) return;
  try {
    const col = db.collection("videoApprovals");
    await col
      .createIndex({ ownerId: 1, subjectId: 1 }, { name: "videoapproval_owner_subject" })
      .catch(() => {});
    await col
      .createIndex({ subjectId: 1 }, { name: "videoapproval_subject" })
      .catch(() => {});
    videoApprovalIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Video approval index setup:", err);
  }
}

// ============================================================================
// Approval subject hash (V05 spec: SHA-256 of canonical {outputHash, renderSpecHash})
// ============================================================================

function computeApprovalSubjectHash(outputHash: string, renderSpecHash: string): string {
  const canonical = JSON.stringify({ outputHash, renderSpecHash });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

// ============================================================================
// ApprovalView converter
// ============================================================================

function approvalDocToView(doc: ApprovalDoc): ApprovalView {
  return {
    id: doc._id,
    projectId: doc.projectId,
    kind: doc.kind,
    subjectId: doc.subjectId,
    subjectHash: doc.subjectHash,
    approvedBy: doc.approvedBy,
    approvedAt: doc.approvedAt.toISOString(),
    reason: doc.reason,
  };
}

// ============================================================================
// V05 — approveVideo
// ============================================================================

export async function approveVideo(params: {
  ownerId: string;
  videoId: string;
  expectedOutputHash: string;
  expectedRenderSpecHash: string;
}): Promise<ApprovalView> {
  const { ownerId, videoId, expectedOutputHash, expectedRenderSpecHash } = params;

  const db = await getDb();
  await ensureVideoIndexes(db);
  await ensureVideoApprovalIndexes(db);

  const video = await db.collection<VideoDoc>("videos").findOne({ _id: videoId, ownerId });
  if (!video) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  // Project tombstone check
  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: video.projectId,
    ownerId,
    deletedAt: null,
  });
  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Video not found." };
  }

  // State check: must be ready_for_review
  if (video.state !== "ready_for_review") {
    throw {
      status: 422,
      code: "VIDEO_NOT_READY",
      message:
        video.state === "approved"
          ? "This video is already approved."
          : "Video is not yet ready for review. Wait for generation to complete.",
    };
  }

  // Hash verification — both must match exactly
  const outputHashMismatch = (video.outputHash ?? "") !== expectedOutputHash;
  const renderSpecHashMismatch = video.renderSpecHash !== expectedRenderSpecHash;

  if (outputHashMismatch || renderSpecHashMismatch) {
    throw {
      status: 409,
      code: "HASH_MISMATCH",
      message:
        "The video content has changed since you loaded the review page. " +
        "Reload and re-verify before approving.",
      details: {
        outputHashMatch: !outputHashMismatch,
        renderSpecHashMatch: !renderSpecHashMismatch,
      },
    };
  }

  const subjectHash = computeApprovalSubjectHash(expectedOutputHash, expectedRenderSpecHash);
  const now = new Date();
  const approvalId = generateId("vap");

  const approvalDoc: ApprovalDoc = {
    _id: approvalId,
    schemaVersion: 1,
    ownerId,
    projectId: video.projectId,
    kind: "video",
    subjectId: videoId,
    subjectHash,
    approvedBy: ownerId,
    approvedAt: now,
    reason: "explicit",
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<ApprovalDoc>("videoApprovals").insertOne(approvalDoc);

  // Update video state
  await db.collection<VideoDoc>("videos").updateOne(
    { _id: videoId, ownerId, state: "ready_for_review" },
    {
      $set: {
        state: "approved",
        approvalId,
        updatedAt: now,
      },
    }
  );

  return approvalDocToView(approvalDoc);
}

