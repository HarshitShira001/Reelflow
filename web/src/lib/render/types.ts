/**
 * Hosted Render Engine Types (System Design §9)
 */

import type { PlanV2 } from "../storyboards";

export interface RenderInput {
  jobId: string;
  attemptId: string;
  ownerId: string;
  projectId: string;
  videoId: string;
  timeline: {
    durationSeconds: number;
    totalFrames: number;
    fps: number;
    width: number;
    height: number;
    scenes: Array<Record<string, unknown>>;
    [key: string]: unknown;
  };
  plan:
    | PlanV2
    | {
        title?: string;
        scenes?: Array<Record<string, unknown>>;
        [key: string]: unknown;
      };
  renderSpec: Record<string, unknown>;
  renderSpecHash: string;
  outputR2Key: string;
  timelineR2Key?: string;
  sceneAudioR2Keys?: Record<string, string>;
}

export interface RenderAttempt {
  attemptId: string;
  jobId: string;
  sandboxId: string;
  state: "starting" | "rendering" | "completed" | "failed" | "cancelled";
  startedAt: Date;
}

export interface RenderStatus {
  attemptId: string;
  state: "starting" | "rendering" | "completed" | "failed" | "cancelled";
  progressPercent: number; // 0..100
  currentFrame?: number;
  totalFrames?: number;
  error?: string;
}

export interface RenderQAChecks {
  passed: boolean;
  checks: {
    audioSync: boolean;
    layoutCollision: boolean;
    captionSafeZone: boolean;
    durationInRange: boolean;
    formatCompliant: boolean;
    [key: string]: boolean;
  };
}

export interface RenderManifest {
  attemptId: string;
  rendererBuildId: string;
  outputHash: string; // SHA-256
  sizeBytes: number;
  durationSeconds: number;
  width: 1080;
  height: 1920;
  fps: 30;
  qa: RenderQAChecks;
  completedAt: string;
}

export interface RenderResult {
  attemptId: string;
  outputHash: string; // SHA-256
  outputAssetId: string;
  outputR2Key: string;
  sizeBytes: number;
  durationSeconds: number;
  width: 1080;
  height: 1920;
  fps: 30;
  qa: RenderQAChecks;
  manifest: RenderManifest;
}

export interface RenderSlot {
  _id: string; // attemptId
  ownerId: string;
  jobId: string;
  attemptId: string;
  leasedAt: Date;
  expiresAt: Date;
  fencingToken: number;
}

/**
 * Universal Render Adapter interface.
 * Implemented by LocalRenderAdapter (dev) and VercelSandboxRenderAdapter (hosted).
 */
export interface RenderAdapter {
  start(input: RenderInput): Promise<RenderAttempt>;
  status(attemptId: string): Promise<RenderStatus>;
  cancel(attemptId: string): Promise<void>;
  collect(attemptId: string): Promise<RenderResult>;
}

