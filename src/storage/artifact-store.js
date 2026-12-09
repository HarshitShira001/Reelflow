/**
 * ReelFlow — Local Artifact Store
 * Manages per-run file layout and manifest state.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic, readJson, nowIso, hashFile, logger } from '../utils/utils.js';
import { ManifestSchema } from '../contracts/schema.js';

const RUNS_DIR = process.env.RUNS_DIR || 'runs';

export class ArtifactStore {
  constructor(runId) {
    this.runId = runId;
    this.runDir = join(RUNS_DIR, runId);
    mkdirSync(this.runDir, { recursive: true });
    mkdirSync(join(this.runDir, 'audio'), { recursive: true });
    mkdirSync(join(this.runDir, 'alignment'), { recursive: true });
    mkdirSync(join(this.runDir, 'preview-frames'), { recursive: true });
  }

  /** Paths for well-known artifacts */
  paths = {
    get manifest() { return join(RUNS_DIR, this._runId, 'manifest.json'); },
    get plan() { return join(RUNS_DIR, this._runId, 'plan.json'); },
    get planReview() { return join(RUNS_DIR, this._runId, 'plan-review.html'); },
    get approval() { return join(RUNS_DIR, this._runId, 'approval.json'); },
    get timeline() { return join(RUNS_DIR, this._runId, 'timeline.json'); },
    get captions() { return join(RUNS_DIR, this._runId, 'captions.json'); },
    get renderConfig() { return join(RUNS_DIR, this._runId, 'render-config.json'); },
    get output() { return join(RUNS_DIR, this._runId, 'output.mp4'); },
    get qa() { return join(RUNS_DIR, this._runId, 'qa.json'); },
    get evaluation() { return join(RUNS_DIR, this._runId, 'evaluation.md'); },
  };

  runPath(...parts) {
    return join(this.runDir, ...parts);
  }

  audioPath(sceneId) {
    return join(this.runDir, 'audio', `${sceneId}.mp3`);
  }

  alignmentPath(sceneId) {
    return join(this.runDir, 'alignment', `${sceneId}.json`);
  }

  // ─── Manifest ────────────────────────────────────────────────────────────────

  initManifest(topic, voicePreset) {
    const manifest = {
      runId: this.runId,
      topic,
      voicePreset,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      state: 'draft',
      stages: {
        plan: { state: 'pending' },
        speech: { state: 'pending' },
        compile: { state: 'pending' },
        render: { state: 'pending' },
        validate: { state: 'pending' },
      },
    };
    writeJsonAtomic(join(this.runDir, 'manifest.json'), manifest);
    return manifest;
  }

  loadManifest() {
    const p = join(this.runDir, 'manifest.json');
    if (!existsSync(p)) return null;
    return readJson(p);
  }

  updateManifest(updates) {
    const manifest = this.loadManifest() || {};
    const updated = { ...manifest, ...updates, updatedAt: nowIso() };
    writeJsonAtomic(join(this.runDir, 'manifest.json'), updated);
    return updated;
  }

  setStageRunning(stage) {
    const m = this.loadManifest();
    m.stages[stage] = { state: 'running', startedAt: nowIso() };
    m.state = 'running';
    writeJsonAtomic(join(this.runDir, 'manifest.json'), { ...m, updatedAt: nowIso() });
  }

  setStageSucceeded(stage, artifactPaths = {}) {
    const m = this.loadManifest();
    m.stages[stage] = {
      ...m.stages[stage],
      state: 'succeeded',
      finishedAt: nowIso(),
      artifactPaths,
    };
    writeJsonAtomic(join(this.runDir, 'manifest.json'), { ...m, updatedAt: nowIso() });
  }

  setStageFailed(stage, errorMsg) {
    const m = this.loadManifest();
    m.stages[stage] = {
      ...m.stages[stage],
      state: 'failed',
      finishedAt: nowIso(),
      error: errorMsg,
    };
    m.state = 'failed';
    writeJsonAtomic(join(this.runDir, 'manifest.json'), { ...m, updatedAt: nowIso() });
  }

  // ─── Plan ────────────────────────────────────────────────────────────────────

  savePlan(plan) {
    writeJsonAtomic(join(this.runDir, 'plan.json'), plan);
  }

  loadPlan() {
    const p = join(this.runDir, 'plan.json');
    if (!existsSync(p)) return null;
    return readJson(p);
  }

  // ─── Approval ────────────────────────────────────────────────────────────────

  saveApproval(approval) {
    writeJsonAtomic(join(this.runDir, 'approval.json'), approval);
  }

  loadApproval() {
    const p = join(this.runDir, 'approval.json');
    if (!existsSync(p)) return null;
    return readJson(p);
  }

  // ─── Audio ───────────────────────────────────────────────────────────────────

  saveAlignment(sceneId, data) {
    writeJsonAtomic(this.alignmentPath(sceneId), data);
  }

  loadAlignment(sceneId) {
    const p = this.alignmentPath(sceneId);
    if (!existsSync(p)) return null;
    return readJson(p);
  }

  audioExists(sceneId) {
    return existsSync(this.audioPath(sceneId));
  }

  // ─── Timeline ────────────────────────────────────────────────────────────────

  saveTimeline(timeline) {
    writeJsonAtomic(join(this.runDir, 'timeline.json'), timeline);
  }

  loadTimeline() {
    const p = join(this.runDir, 'timeline.json');
    if (!existsSync(p)) return null;
    return readJson(p);
  }

  // ─── Render Config ────────────────────────────────────────────────────────────

  saveRenderConfig(config) {
    writeJsonAtomic(join(this.runDir, 'render-config.json'), config);
  }

  // ─── QA ──────────────────────────────────────────────────────────────────────

  saveQA(report) {
    writeJsonAtomic(join(this.runDir, 'qa.json'), report);
  }

  loadQA() {
    const p = join(this.runDir, 'qa.json');
    if (!existsSync(p)) return null;
    return readJson(p);
  }

  // ─── Run listing ──────────────────────────────────────────────────────────────

  get runDirectory() {
    return this.runDir;
  }
}

/** Check if a stage has already succeeded (for resume). */
export function stageSucceeded(manifest, stage) {
  return manifest?.stages?.[stage]?.state === 'succeeded';
}
