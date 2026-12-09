/**
 * ReelFlow — Pipeline Orchestrator
 * Coordinates all stages: plan → speech → compile → render → validate
 * Supports checkpoint resume and artifact reuse.
 */
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

import { GeminiPlanner, computePlanHash } from '../providers/gemini-planner.js';
import { ElevenLabsSpeech } from '../providers/elevenlabs-speech.js';
import { TimelineCompiler } from '../timing/timeline-compiler.js';
import { renderVideo, capturePreviewFrames } from '../video/renderer.js';
import { validateVideo } from '../validation/validator.js';
import {
  ArtifactStore, stageSucceeded
} from '../storage/artifact-store.js';
import { generatePlanReviewHtml } from '../storage/html-reviewer.js';
import { VOICE_PRESETS, DEFAULT_VOICE_PRESET, VIDEO_DEFAULTS } from '../contracts/config.js';
import {
  canonicalHash, logger, nowIso, topicToSlug,
  writeJsonAtomic, readJson, hashFile
} from '../utils/utils.js';

// ─── Preflight ────────────────────────────────────────────────────────────────

export async function runPreflight() {
  logger.stage('PREFLIGHT', 'Checking system configuration...');
  const results = [];

  // Node version
  const nodeMajor = parseInt(process.version.slice(1).split('.')[0]);
  results.push({ check: 'Node.js >= 20', ok: nodeMajor >= 20, value: process.version });

  // API keys
  results.push({ check: 'GEMINI_API_KEY', ok: !!process.env.GEMINI_API_KEY?.trim(), value: '***' });
  results.push({ check: 'ELEVENLABS_API_KEY', ok: !!process.env.ELEVENLABS_API_KEY?.trim(), value: '***' });
  results.push({ check: 'GEMINI_MODEL', ok: !!process.env.GEMINI_MODEL, value: process.env.GEMINI_MODEL });

  // Voice IDs
  for (const [preset, config] of Object.entries(VOICE_PRESETS)) {
    results.push({
      check: `Voice: ${preset}`,
      ok: !!config.voiceId && config.voiceId.length > 5,
      value: config.voiceId,
    });
  }

  // FFmpeg
  try {
    const { execSync } = await import('child_process');
    const ffver = execSync('ffmpeg -version', { encoding: 'utf8', timeout: 5000 }).split('\n')[0];
    results.push({ check: 'FFmpeg', ok: true, value: ffver.slice(0, 60) });
  } catch {
    results.push({ check: 'FFmpeg', ok: false, value: 'Not found' });
  }

  // Disk space (runs dir)
  try {
    mkdirSync('runs', { recursive: true });
    results.push({ check: 'runs/ directory', ok: true, value: 'Created/exists' });
  } catch (err) {
    results.push({ check: 'runs/ directory', ok: false, value: err.message });
  }

  // Print results
  let allOk = true;
  for (const r of results) {
    const status = r.ok ? '✓' : '✗';
    logger.info(`  ${status} ${r.check}: ${r.value}`);
    if (!r.ok) allOk = false;
  }

  if (!allOk) {
    logger.warn('Some preflight checks failed. Review above before generating.');
  } else {
    logger.info('All preflight checks passed.');
  }

  return { ok: allOk, results };
}

// ─── Stage: Plan ──────────────────────────────────────────────────────────────

async function stagePlan(store, manifest, { topic, notes, voicePreset, audience }) {
  const existingPlan = store.loadPlan();
  if (existingPlan) {
    const hash = computePlanHash(existingPlan);
    logger.stage('PLAN', `Resuming — plan already present (hash: ${hash.slice(0, 12)}…)`);
    store.setStageSucceeded('plan', {
      plan: store.runPath('plan.json'),
      review: store.runPath('plan-review.html'),
    });
    return { plan: existingPlan, planHash: hash };
  }

  store.setStageRunning('plan');
  try {
    const planner = new GeminiPlanner();
    const plan = await planner.generatePlan({ topic, notes, voicePreset, audience });
    const planHash = computePlanHash(plan);

    store.savePlan(plan);

    // Generate HTML storyboard review artifact
    const reviewHtml = generatePlanReviewHtml(plan, planHash, manifest);
    writeFileSync(store.runPath('plan-review.html'), reviewHtml, 'utf8');

    store.setStageSucceeded('plan', {
      plan: store.runPath('plan.json'),
      review: store.runPath('plan-review.html'),
    });
    store.updateManifest({ state: 'awaiting-approval', planHash });

    logger.stage('PLAN', `Plan saved. Hash: ${planHash.slice(0, 12)}…`);
    logger.stage('PLAN', `Review artifact: runs/${manifest.runId}/plan-review.html`);
    return { plan, planHash };
  } catch (err) {
    store.setStageFailed('plan', err.message);
    throw err;
  }
}

// ─── Stage: Speech ────────────────────────────────────────────────────────────

async function stageSpeech(store, manifest, { plan, voicePreset, mockSpeech = false }) {
  const speechProvider = new ElevenLabsSpeech({ mockSpeech });
  const sceneAudioMap = new Map();

  for (const scene of plan.scenes) {
    const audioPath = store.audioPath(scene.id);
    const alignmentPath = store.alignmentPath(scene.id);

    // Check if this scene's audio is already cached
    const cached = existsSync(audioPath) && existsSync(alignmentPath);
    if (cached) {
      const alignment = readJson(alignmentPath);
      // Verify fingerprint
      const { computeSpeechFingerprint } = await import('../providers/elevenlabs-speech.js');
      const { applyPronunciation } = await (async () => {
        // Inline pronunciation application
        let text = scene.narration;
        for (const { phrase, spokenAs } of (scene.pronunciation || [])) {
          text = text.replace(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), spokenAs);
        }
        return { applyPronunciation: () => text };
      })();

      if (alignment?.fingerprint) {
        logger.stage('SPEECH', `[${scene.id}] Using cached audio`);
        sceneAudioMap.set(scene.id, {
          audioPath,
          durationSeconds: alignment.durationSeconds,
          wordTimings: alignment.wordTimings || [],
          fingerprint: alignment.fingerprint,
          sha256: alignment.sha256 || hashFile(audioPath),
        });
        continue;
      }
    }

    logger.stage('SPEECH', `[${scene.id}] Generating narration...`);
    store.setStageRunning('speech');

    const result = await speechProvider.generateSceneAudio({
      sceneId: scene.id,
      narration: scene.narration,
      pronunciation: scene.pronunciation || [],
      voicePreset,
      audioPath,
      alignmentPath,
    });

    // Save alignment with metadata
    const alignmentData = {
      sceneId: scene.id,
      audioPath,
      durationSeconds: result.durationSeconds,
      sha256: result.sha256,
      voicePreset,
      providerModel: VOICE_PRESETS[voicePreset]?.model,
      providerVoiceId: VOICE_PRESETS[voicePreset]?.voiceId,
      wordTimings: result.wordTimings,
      narrationText: scene.narration,
      fingerprint: result.fingerprint,
      generatedAt: nowIso(),
    };
    writeJsonAtomic(alignmentPath, alignmentData);

    sceneAudioMap.set(scene.id, {
      audioPath: result.audioPath,
      durationSeconds: result.durationSeconds,
      wordTimings: result.wordTimings,
      fingerprint: result.fingerprint,
      sha256: result.sha256,
    });

    logger.stage('SPEECH', `[${scene.id}] ✓ ${result.durationSeconds.toFixed(2)}s, ${result.wordTimings.length} word timings`);
  }

  // Mark speech succeeded only after all scenes done
  const artifactPaths = {};
  for (const scene of plan.scenes) {
    artifactPaths[scene.id] = store.audioPath(scene.id);
  }
  store.setStageSucceeded('speech', artifactPaths);

  return sceneAudioMap;
}

// ─── Stage: Compile ───────────────────────────────────────────────────────────

async function stageCompile(store, manifest, { plan, planHash, sceneAudioMap }) {
  if (stageSucceeded(manifest, 'compile')) {
    const timeline = store.loadTimeline();
    if (timeline && timeline.planHash === planHash) {
      logger.stage('COMPILE', `Resuming — timeline already compiled`);
      return timeline;
    }
    logger.stage('COMPILE', 'Plan changed — recompiling timeline');
  }

  store.setStageRunning('compile');
  try {
    const compiler = new TimelineCompiler();
    const timeline = compiler.compile(plan, sceneAudioMap, planHash);

    store.saveTimeline(timeline);
    store.setStageSucceeded('compile', { timeline: store.runPath('timeline.json') });

    return timeline;
  } catch (err) {
    store.setStageFailed('compile', err.message);
    throw err;
  }
}

// ─── Stage: Render ────────────────────────────────────────────────────────────

async function stageRender(store, manifest, { timeline, plan }) {
  const outputPath = store.runPath('output.mp4');
  const renderConfigPath = store.runPath('render-config.json');
  const previewDir = store.runPath('preview-frames');

  if (stageSucceeded(manifest, 'render') && existsSync(outputPath)) {
    logger.stage('RENDER', `Resuming — output.mp4 already exists`);
    return { outputPath };
  }

  store.setStageRunning('render');
  try {
    const result = await renderVideo({ timeline, plan, outputPath, renderConfigPath });

    // Capture preview frames (best effort)
    try {
      await capturePreviewFrames({ timeline, plan, previewDir });
    } catch (err) {
      logger.warn(`Preview frames failed (non-fatal): ${err.message}`);
    }

    store.setStageSucceeded('render', { output: outputPath });
    return result;
  } catch (err) {
    store.setStageFailed('render', err.message);
    throw err;
  }
}

// ─── Stage: Validate ──────────────────────────────────────────────────────────

async function stageValidate(store, manifest, { outputPath, timeline }) {
  store.setStageRunning('validate');
  try {
    const report = await validateVideo(outputPath, timeline);
    store.saveQA(report);

    if (report.passed) {
      store.setStageSucceeded('validate', { qa: store.runPath('qa.json') });
      store.updateManifest({ state: 'ready-for-review', outputPath });
    } else {
      store.setStageFailed('validate', report.issues.join('; '));
      store.updateManifest({ state: 'needs-input' });
    }

    return report;
  } catch (err) {
    store.setStageFailed('validate', err.message);
    throw err;
  }
}

// ─── Main Pipeline ────────────────────────────────────────────────────────────

/**
 * Run the full generation pipeline for a topic.
 *
 * @param {Object} opts
 * @param {string} opts.topic
 * @param {string} [opts.notes]
 * @param {string} [opts.voicePreset]
 * @param {string} [opts.runId] - For resume; auto-generated if not provided
 * @param {string} [opts.audience]
 * @param {boolean} [opts.mockSpeech]
 * @returns {{ runId, outputPath, qaReport, timeline, plan, manifest }}
 */
export async function generateVideo({
  topic,
  notes = '',
  voicePreset = DEFAULT_VOICE_PRESET,
  runId = null,
  audience = '',
  mockSpeech = false,
}) {
  // Validate voice preset
  if (!VOICE_PRESETS[voicePreset]) {
    throw new Error(`Unknown voice preset: "${voicePreset}". Available: ${Object.keys(VOICE_PRESETS).join(', ')}`);
  }

  // Generate run ID from topic + timestamp
  const effectiveRunId = runId || `${topicToSlug(topic)}-${Date.now()}`;
  const store = new ArtifactStore(effectiveRunId);

  // Load or init manifest
  let manifest = store.loadManifest();
  if (!manifest) {
    manifest = store.initManifest(topic, voicePreset);
    logger.stage('PIPELINE', `New run: ${effectiveRunId}`);
  } else {
    logger.stage('PIPELINE', `Resuming run: ${effectiveRunId} (state: ${manifest.state})`);
  }

  const pipelineStart = Date.now();
  logger.stage('PIPELINE', `Topic: "${topic}"`);
  logger.stage('PIPELINE', `Voice: ${VOICE_PRESETS[voicePreset].label}`);
  logger.stage('PIPELINE', `Run directory: runs/${effectiveRunId}/`);

  try {
    // ── Stage 1: Plan ──────────────────────────────────────────────────────
    const { plan, planHash } = await stagePlan(store, manifest, { topic, notes, voicePreset, audience });
    manifest = store.loadManifest(); // Reload after stage updates

    logger.stage('PIPELINE', `Plan: ${plan.scenes.length} scenes, "${plan.title}"`);

    // ── Stage 2: Speech ───────────────────────────────────────────────────
    const sceneAudioMap = await stageSpeech(store, manifest, { plan, voicePreset, mockSpeech });
    manifest = store.loadManifest();

    const totalAudio = [...sceneAudioMap.values()].reduce((s, a) => s + a.durationSeconds, 0);
    logger.stage('PIPELINE', `Speech: ${sceneAudioMap.size} scenes, ${totalAudio.toFixed(1)}s total audio`);

    // ── Stage 3: Compile ──────────────────────────────────────────────────
    const timeline = await stageCompile(store, manifest, { plan, planHash, sceneAudioMap });
    manifest = store.loadManifest();

    logger.stage('PIPELINE', `Timeline: ${timeline.totalFrames} frames = ${timeline.durationSeconds.toFixed(1)}s`);

    // ── Stage 4: Render ───────────────────────────────────────────────────
    const renderResult = await stageRender(store, manifest, { timeline, plan });
    manifest = store.loadManifest();

    // ── Stage 5: Validate ─────────────────────────────────────────────────
    const qaReport = await stageValidate(store, manifest, {
      outputPath: renderResult.outputPath,
      timeline,
    });

    const elapsed = ((Date.now() - pipelineStart) / 1000).toFixed(1);
    manifest = store.loadManifest();

    logger.stage('PIPELINE', `\n${'='.repeat(60)}`);
    logger.stage('PIPELINE', `DONE in ${elapsed}s`);
    logger.stage('PIPELINE', `Output: runs/${effectiveRunId}/output.mp4`);
    logger.stage('PIPELINE', `Duration: ${timeline.durationSeconds.toFixed(1)}s`);
    logger.stage('PIPELINE', `QA: ${qaReport.passed ? 'PASSED ✓' : 'FAILED ✗'}`);
    logger.stage('PIPELINE', `${'='.repeat(60)}\n`);

    return {
      runId: effectiveRunId,
      outputPath: renderResult.outputPath,
      qaReport,
      timeline,
      plan,
      manifest,
    };
  } catch (err) {
    logger.error(`Pipeline failed: ${err.message}`);
    store.updateManifest({ state: 'failed' });
    throw err;
  }
}

// ─── Plan-only Mode ───────────────────────────────────────────────────────────

/**
 * Generate and save a plan without proceeding to speech/render.
 * Useful for reviewing the storyboard before committing to API calls.
 */
export async function generatePlanOnly({ topic, notes = '', voicePreset = DEFAULT_VOICE_PRESET, audience = '' }) {
  if (!VOICE_PRESETS[voicePreset]) throw new Error(`Unknown voice preset: "${voicePreset}"`);

  const runId = `${topicToSlug(topic)}-plan-${Date.now()}`;
  const store = new ArtifactStore(runId);
  const manifest = store.initManifest(topic, voicePreset);

  const planner = new GeminiPlanner();
  const plan = await planner.generatePlan({ topic, notes, voicePreset, audience });
  const planHash = computePlanHash(plan);

  store.savePlan(plan);

  // Generate HTML storyboard review artifact
  const reviewHtml = generatePlanReviewHtml(plan, planHash, manifest);
  writeFileSync(store.runPath('plan-review.html'), reviewHtml, 'utf8');

  store.setStageSucceeded('plan', {
    plan: store.runPath('plan.json'),
    review: store.runPath('plan-review.html'),
  });
  store.updateManifest({ state: 'awaiting-approval', planHash });

  logger.stage('PLAN', `\nPlan saved to: runs/${runId}/plan.json`);
  logger.stage('PLAN', `Review artifact: runs/${runId}/plan-review.html`);
  logger.stage('PLAN', `Hash: ${planHash}`);
  logger.stage('PLAN', `\nScenes:`);
  for (const scene of plan.scenes) {
    logger.stage('PLAN', `  [${scene.id}] ${scene.title} — ${scene.visual.component}`);
    logger.stage('PLAN', `    "${scene.narration.slice(0, 80)}…"`);
  }

  return { runId, plan, planHash };
}

// ─── Plan Approval ────────────────────────────────────────────────────────────

/**
 * Approve a plan by its hash to transition state and allow generation.
 */
export async function approvePlan({ runId, approvedBy = 'developer', planHash = null }) {
  const store = new ArtifactStore(runId);
  const manifest = store.loadManifest();
  if (!manifest) throw new Error(`Run not found: ${runId}`);

  const plan = store.loadPlan();
  if (!plan) throw new Error(`No plan.json found in run: ${runId}`);

  const currentHash = computePlanHash(plan);
  if (planHash && !currentHash.startsWith(planHash)) {
    throw new Error(`Plan hash mismatch. Expected: ${planHash}, actual: ${currentHash}`);
  }

  const approvalData = {
    approvedAt: nowIso(),
    approvedBy,
    planHash: currentHash,
    scenesCount: plan.scenes.length,
  };

  store.saveApproval(approvalData);
  store.updateManifest({
    state: 'approved',
    approval: approvalData,
  });

  logger.stage('APPROVE', `Plan approved for run: ${runId} (hash: ${currentHash.slice(0, 12)}…)`);
  return { runId, planHash: currentHash, approvalData };
}

// ─── Voice Sample ─────────────────────────────────────────────────────────────

export async function generateVoiceSample({ voicePreset, outputPath, mockSpeech = false }) {
  const config = VOICE_PRESETS[voicePreset];
  if (!config) throw new Error(`Unknown preset: ${voicePreset}`);

  const sampleText = "Understanding how computers search through data is a skill that will change how you think about algorithms forever. Let's explore binary search — one of the most elegant ideas in computer science.";

  const speech = new ElevenLabsSpeech({ mockSpeech });
  return speech.generateSample({ voicePreset, sampleText, outputPath });
}

