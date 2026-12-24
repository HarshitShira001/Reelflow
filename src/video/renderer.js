/**
 * ReelFlow — Remotion Video Renderer
 * Bundles and renders the composition to MP4 using @remotion/renderer.
 */
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import net from 'node:net';
import { logger, writeJsonAtomic, nowIso } from '../utils/utils.js';
import { VIDEO_DEFAULTS } from '../contracts/config.js';

function getAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function embedAudioDataUris(timeline) {
  if (!timeline?.scenes) return timeline;
  return {
    ...timeline,
    scenes: timeline.scenes.map(s => {
      let audioDataUri = null;
      if (s.audioPath && existsSync(s.audioPath)) {
        try {
          const buf = readFileSync(s.audioPath);
          const ext = s.audioPath.endsWith('.aac') ? 'aac' : 'mp3';
          audioDataUri = `data:audio/${ext};base64,${buf.toString('base64')}`;
        } catch {
          // ignore
        }
      }
      return { ...s, audioDataUri };
    }),
  };
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const COMPOSITION_ENTRY = resolve(__dirname, 'composition.jsx');

// ─── Bundle cache ──────────────────────────────────────────────────────────────
let _bundleCache = null;

async function getBundle() {
  if (_bundleCache) return _bundleCache;
  logger.stage('RENDER', 'Bundling Remotion composition...');
  const bundleStart = Date.now();

  _bundleCache = await bundle({
    entryPoint: COMPOSITION_ENTRY,
    onProgress: (progress) => {
      if (progress % 20 === 0 || progress === 100) {
        console.log(`[BUNDLE_PROGRESS] ${progress}`);
        logger.stage('RENDER', `Bundle progress: ${progress}%`);
      }
    },
  });

  logger.stage('RENDER', `Bundle ready in ${((Date.now() - bundleStart) / 1000).toFixed(1)}s`);
  return _bundleCache;
}

// ─── Main Renderer ────────────────────────────────────────────────────────────

/**
 * Render the video from a compiled timeline.
 *
 * @param {Object} params
 * @param {Object} params.timeline - Validated CompiledTimeline
 * @param {Object} params.plan - Validated Plan
 * @param {string} params.outputPath - Where to write the final MP4
 * @param {string} params.renderConfigPath - Where to save render metadata
 * @returns {{ outputPath, durationSeconds, sizeBytes }}
 */
export async function renderVideo({ timeline, plan, outputPath, renderConfigPath }) {
  mkdirSync(dirname(outputPath), { recursive: true });

  const { fps, width, height, totalFrames, durationSeconds } = timeline;

  logger.stage('RENDER', `Starting render: ${totalFrames} frames @ ${fps}fps = ${durationSeconds.toFixed(2)}s`);
  logger.stage('RENDER', `Output: ${outputPath}`);

  // Save render config for reproducibility
  const renderConfig = {
    compositionId: 'ReelFlow',
    fps,
    width,
    height,
    totalFrames,
    durationSeconds,
    planHash: timeline.planHash,
    compilerVersion: timeline.compilerVersion,
    startedAt: nowIso(),
    outputPath,
  };
  writeJsonAtomic(renderConfigPath, renderConfig);

  const serveUrl = await getBundle();

  const renderTimeline = embedAudioDataUris(timeline);

  // Sanitize plan scenes so visual data never contains raw local file paths that break Remotion downloadAsset
  const isWebUrl = (u) => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://') || u.startsWith('data:'));
  const sanitizedPlan = {
    ...plan,
    scenes: (plan?.scenes || []).map((sc) => {
      if (!sc.visual?.data) return sc;
      const d = { ...sc.visual.data };
      if (d.videoPath && !isWebUrl(d.videoPath)) delete d.videoPath;
      if (d.imagePath && !isWebUrl(d.imagePath)) delete d.imagePath;
      return { ...sc, visual: { ...sc.visual, data: d } };
    }),
  };

  // Dynamically obtain an ephemeral free port away from 3000 to avoid Next.js collisions
  const renderPort = await getAvailablePort();

  // Select composition with runtime props
  const composition = await selectComposition({
    serveUrl,
    id: 'ReelFlow',
    inputProps: { timeline: renderTimeline, plan: sanitizedPlan },
    port: renderPort,
  });

  // Override dimensions from timeline
  const renderStart = Date.now();
  let lastProgress = 0;
  let lastEmittedPct = -1;
  let lastEmitTimeMs = 0;

  await renderMedia({
    composition: {
      ...composition,
      durationInFrames: totalFrames,
      fps,
      width,
      height,
    },
    serveUrl,
    codec: 'h264',
    outputLocation: outputPath,
    inputProps: { timeline: renderTimeline, plan: sanitizedPlan },
    imageFormat: 'jpeg',
    jpegQuality: 85,
    port: renderPort,
    onProgress: ({ progress, renderedFrames }) => {
      const pct = Math.round(progress * 100);
      const nowMs = Date.now();
      if (pct !== lastEmittedPct || renderedFrames >= totalFrames || nowMs - lastEmitTimeMs >= 300) {
        console.log(`[REMOTION_PROGRESS] ${pct} ${renderedFrames} ${totalFrames}`);
        lastEmittedPct = pct;
        lastEmitTimeMs = nowMs;
      }
      if (pct >= lastProgress + 10) {
        logger.stage('RENDER', `Progress: ${pct}% (${renderedFrames}/${totalFrames} frames)`);
        lastProgress = pct;
      }
    },
    concurrency: Math.max(2, Math.min(3, (os.cpus()?.length || 2))),
    timeoutInMilliseconds: 1800000, // 30 min max for multi-scene renders
    chromiumOptions: {
      disableWebSecurity: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    },
  });

  const elapsed = (Date.now() - renderStart) / 1000;
  logger.stage('RENDER', `Render complete in ${elapsed.toFixed(1)}s → ${outputPath}`);

  // Get file size
  const { statSync } = await import('fs');
  const stat = statSync(outputPath);

  // Update render config with completion
  writeJsonAtomic(renderConfigPath, {
    ...renderConfig,
    finishedAt: nowIso(),
    elapsedSeconds: elapsed,
    sizeBytes: stat.size,
  });

  return {
    outputPath,
    durationSeconds,
    sizeBytes: stat.size,
    elapsedSeconds: elapsed,
  };
}

// ─── Frame Capture ────────────────────────────────────────────────────────────

/**
 * Capture a single preview frame from the composition.
 */
export async function captureFrame({ timeline, plan, frameNumber, outputPath }) {
  const { renderStill } = await import('@remotion/renderer');
  mkdirSync(dirname(outputPath), { recursive: true });

  const serveUrl = await getBundle();
  const renderTimeline = embedAudioDataUris(timeline);
  const framePort = await getAvailablePort();

  const composition = await selectComposition({
    serveUrl,
    id: 'ReelFlow',
    inputProps: { timeline: renderTimeline, plan },
    port: framePort,
  });

  await renderStill({
    composition: {
      ...composition,
      durationInFrames: timeline.totalFrames,
      fps: timeline.fps,
      width: timeline.width,
      height: timeline.height,
    },
    serveUrl,
    output: outputPath,
    frame: frameNumber,
    inputProps: { timeline: renderTimeline, plan },
    imageFormat: 'jpeg',
    jpegQuality: 85,
    port: framePort,
  });

  return outputPath;
}

/**
 * Capture preview frames at scene boundaries.
 */
export async function capturePreviewFrames({ timeline, plan, previewDir }) {
  mkdirSync(previewDir, { recursive: true });
  const frames = [];

  for (const scene of timeline.scenes) {
    // Capture frame at 1/3 into the scene
    const previewFrame = scene.startFrame + Math.floor((scene.endFrame - scene.startFrame) / 3);
    const framePath = join(previewDir, `${scene.sceneId}-frame${previewFrame}.jpg`);

    try {
      await captureFrame({ timeline, plan, frameNumber: previewFrame, outputPath: framePath });
      frames.push({ sceneId: scene.sceneId, frame: previewFrame, path: framePath });
      logger.stage('RENDER', `Preview frame: ${framePath}`);
    } catch (err) {
      logger.warn(`Failed to capture preview for ${scene.sceneId}: ${err.message}`);
    }
  }

  return frames;
}
