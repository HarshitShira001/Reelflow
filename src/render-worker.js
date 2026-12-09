#!/usr/bin/env node
/**
 * ReelFlow — Standalone Render Worker
 * Invoked as a child process from the web app's LocalRenderAdapter.
 * Reads a job manifest (JSON) from argv[2], runs:
 *   1. ElevenLabs speech synthesis per scene
 *   2. Timeline compilation
 *   3. Remotion render to MP4
 * Writes the output MP4 to the path specified in the manifest.
 *
 * Usage:
 *   node --env-file=.env src/render-worker.js /tmp/reelflow_runs/<jobId>/manifest.json
 */

import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, resolve, join, basename } from 'path';
import { readFileSync, writeFileSync, existsSync, mkdirSync, createReadStream, statSync } from 'fs';
import { createHash } from 'crypto';
import http from 'http';

/**
 * Start a lightweight localhost HTTP static asset server for Remotion.
 * Remotion's internal downloader strictly requires http:// or https:// URLs.
 * This serves local temp media (video/image clips) via http://127.0.0.1:<port> with zero latency.
 */
function startLocalAssetServer(serveDir) {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      try {
        const rawUrl = decodeURIComponent((req.url || '').replace(/^\/+/, '').split('?')[0]);
        const fullPath = join(serveDir, rawUrl);
        if (existsSync(fullPath) && statSync(fullPath).isFile()) {
          const ext = fullPath.split('.').pop()?.toLowerCase() || '';
          const mimeTypes = {
            mp4: 'video/mp4',
            mp3: 'audio/mpeg',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            png: 'image/png',
            webp: 'image/webp',
          };
          const contentType = mimeTypes[ext] || 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': statSync(fullPath).size,
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*',
          });
          createReadStream(fullPath).pipe(res);
        } else {
          res.writeHead(404);
          res.end('Not found');
        }
      } catch (err) {
        res.writeHead(500);
        res.end(err?.message || 'Server error');
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolveServer({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });

    server.on('error', rejectServer);
  });
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');

// Load manifest
const manifestPath = process.argv[2];
if (!manifestPath || !existsSync(manifestPath)) {
  console.error('[render-worker] No manifest path provided or manifest not found:', manifestPath);
  process.exit(1);
}

// Strip UTF-8 BOM if present before parsing
const rawManifest = readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
const manifest = JSON.parse(rawManifest);
const { jobId, plan, workDir, outputPath } = manifest;
// Ensure planHash is a valid 64-char SHA-256 hex string
const planHash = (manifest.planHash && /^[a-f0-9]{64}$/.test(manifest.planHash))
  ? manifest.planHash
  : createHash('sha256').update(JSON.stringify(plan)).digest('hex');

console.log(`[render-worker] Starting job ${jobId} — ${plan?.scenes?.length || 0} scenes`);
console.log(`[render-worker] Output: ${outputPath}`);

let assetServer = null;

try {
  mkdirSync(workDir, { recursive: true });

  // ── Step 1: Speech Synthesis ──────────────────────────────────────────────
  const { ElevenLabsSpeech } = await import(pathToFileURL(resolve(ROOT_DIR, 'src/providers/elevenlabs-speech.js')).href);
  const speechProvider = new ElevenLabsSpeech();
  const voicePreset = plan.voicePreset || 'indian-english-male';
  const sceneAudioList = [];

  console.log(`[render-worker] Voice preset: ${voicePreset}`);

  for (let i = 0; i < plan.scenes.length; i++) {
    const scene = plan.scenes[i];
    const audioPath = join(workDir, `${scene.id}.mp3`);
    const alignmentPath = join(workDir, `${scene.id}-align.json`);

    console.log(`[render-worker] Scene ${i + 1}/${plan.scenes.length}: "${scene.id}" — generating speech...`);
    console.log(`[SPEECH_PROGRESS] ${i + 1} ${plan.scenes.length} ${scene.id}`);

    const audioResult = await speechProvider.generateSceneAudio({
      sceneId: scene.id,
      narration: scene.narration,
      pronunciation: scene.pronunciation || [],
      voicePreset,
      audioPath,
      alignmentPath,
    });

    // Cache alignment for reuse
    writeFileSync(alignmentPath, JSON.stringify({
      fingerprint: audioResult.fingerprint,
      wordTimings: audioResult.wordTimings,
      sha256: audioResult.sha256,
      durationSeconds: audioResult.durationSeconds,
    }, null, 2));

    sceneAudioList.push({
      sceneId: scene.id,
      audioPath: audioResult.audioPath,
      durationSeconds: audioResult.durationSeconds,
      wordTimings: audioResult.wordTimings,
      fingerprint: audioResult.fingerprint,
      sha256: audioResult.sha256,
    });

    console.log(`[render-worker]   → ${audioResult.durationSeconds.toFixed(2)}s, ${audioResult.wordTimings.length} word timings`);
  }

  writeFileSync(join(workDir, 'speech.json'), JSON.stringify(sceneAudioList, null, 2));

  // ── Step 1.5: Video Acquisition for ALL Scenes ─────────────────────────────
  // Cinematic scenes: full-screen video background
  // All other scenes: ambient blurred background video matched to scene topic
  console.log('[render-worker] Step 1.5: Resolving visual footage for all scenes...');
  try {
    assetServer = await startLocalAssetServer(workDir);
    console.log(`[render-worker] Local media asset server listening at ${assetServer.baseUrl}`);
  } catch (srvErr) {
    console.warn('[render-worker] Notice: Could not start local media server, using remote URLs:', srvErr?.message || srvErr);
  }

  try {
    const { PexelsVideoProvider } = await import(pathToFileURL(resolve(ROOT_DIR, 'src/providers/pexels-video.js')).href);
    const videoProvider = new PexelsVideoProvider();

    for (let i = 0; i < plan.scenes.length; i++) {
      const scene = plan.scenes[i];
      const component = scene.visual?.component || 'cinematic';
      const isCinematic = component === 'cinematic';

      // Build specific search query for this scene
      const searchQuery = scene.visual?.data?.searchQuery
        || (isCinematic ? `${plan.title} ${scene.kicker || scene.title}` : null)
        || `${scene.kicker || scene.title || plan.title}`;

      const fallbackQuery = scene.kicker || plan.title || 'physics science nature technology';

      scene.visual = scene.visual || { component, version: 1, data: {} };
      scene.visual.data = scene.visual.data || {};

      // Resolve local file URLs via asset server
      const resolveUrl = (filePath, remoteUrl) => {
        if (filePath && existsSync(filePath) && assetServer) {
          return `${assetServer.baseUrl}/${basename(filePath)}`;
        }
        return remoteUrl || null;
      };

      if (isCinematic) {
        console.log(`[render-worker] Scene ${i + 1}/${plan.scenes.length} ("${scene.id}" / cinematic): Fetching video footage for "${searchQuery}"...`);
        const videoResult = await videoProvider.fetchVideoForScene({
          sceneId: scene.id,
          query: searchQuery,
          fallbackQuery,
          workDir,
        });

        if (videoResult?.success) {
          const videoUrl = resolveUrl(videoResult.videoPath, videoResult.videoUrl);
          const imageUrl = resolveUrl(videoResult.imagePath, videoResult.imageUrl);
          if (videoUrl) {
            scene.visual.data.videoPath = videoUrl;
            scene.visual.data.videoUrl = videoUrl;
            scene.visual.data.bgVideoUrl = videoUrl;
          }
          if (imageUrl) {
            scene.visual.data.imagePath = imageUrl;
            scene.visual.data.imageUrl = imageUrl;
            scene.visual.data.bgImageUrl = imageUrl;
          }
          if (videoResult.previewImage) {
            scene.visual.data.previewImage = videoResult.previewImage;
          }
          console.log(`[render-worker]   → Full-screen video for "${scene.id}": ${videoUrl || imageUrl}`);
        } else {
          console.log(`[render-worker]   → Scene "${scene.id}" (cinematic): ${videoResult?.reason || 'No video found'}`);
        }
      } else {
        // Diagram / concept / flow / process scenes: fetch vertical high-res photo for ambient context
        console.log(`[render-worker] Scene ${i + 1}/${plan.scenes.length} ("${scene.id}" / ${component}): Fetching contextual photo for "${searchQuery}"...`);
        const imageResult = await videoProvider.fetchImageForScene({
          sceneId: `${scene.id}-bg`,
          query: searchQuery,
          fallbackQuery,
          workDir,
        });

        if (imageResult?.success) {
          const imageUrl = resolveUrl(imageResult.imagePath, imageResult.imageUrl);
          if (imageUrl) {
            scene.visual.data.imagePath = imageUrl;
            scene.visual.data.imageUrl = imageUrl;
            scene.visual.data.bgImageUrl = imageUrl;
            scene.visual.data.previewImage = imageResult.previewImage || imageUrl;
          }
          console.log(`[render-worker]   → Contextual image for "${scene.id}": ${imageUrl}`);
        } else {
          console.log(`[render-worker]   → Scene "${scene.id}" (${component}): Clean vector diagram canvas (no photo match).`);
        }
      }
    }
  } catch (mediaErr) {
    console.warn('[render-worker] Notice: Visual media acquisition encountered error, proceeding with visual renderer fallback:', mediaErr?.message || mediaErr);
  }

  // ── Step 2: Compile Timeline ───────────────────────────────────────────────
  const { TimelineCompiler } = await import(pathToFileURL(resolve(ROOT_DIR, 'src/timing/timeline-compiler.js')).href);
  const compiler = new TimelineCompiler();
  const sceneAudioMap = new Map(sceneAudioList.map(item => [item.sceneId, item]));
  const timeline = compiler.compile(plan, sceneAudioMap, planHash);

  writeFileSync(join(workDir, 'timeline.json'), JSON.stringify(timeline, null, 2));
  console.log(`[render-worker] Timeline compiled: ${timeline.totalFrames} frames = ${timeline.durationSeconds.toFixed(2)}s`);

  // ── Step 3: Render via Remotion ────────────────────────────────────────────
  const { renderVideo } = await import(pathToFileURL(resolve(ROOT_DIR, 'src/video/renderer.js')).href);

  console.log('[render-worker] Starting Remotion render...');
  const renderResult = await renderVideo({
    timeline,
    plan,
    outputPath,
    renderConfigPath: join(workDir, 'render-config.json'),
  });

  console.log(`[render-worker] ✓ Render complete: ${renderResult.sizeBytes} bytes in ${renderResult.elapsedSeconds.toFixed(1)}s`);

  // Write result manifest
  writeFileSync(join(workDir, 'render-result.json'), JSON.stringify({
    success: true,
    outputPath,
    durationSeconds: renderResult.durationSeconds,
    sizeBytes: renderResult.sizeBytes,
    elapsedSeconds: renderResult.elapsedSeconds,
  }, null, 2));

  if (assetServer) {
    await assetServer.close().catch(() => { });
  }

  process.exit(0);
} catch (err) {
  if (assetServer) {
    await assetServer.close().catch(() => { });
  }
  console.error('[render-worker] FATAL ERROR:', err?.message || err);
  console.error(err?.stack || '');

  // Write failure result
  try {
    writeFileSync(join(workDir, 'render-result.json'), JSON.stringify({
      success: false,
      error: err?.message || String(err),
    }, null, 2));
  } catch { }

  process.exit(1);
}
