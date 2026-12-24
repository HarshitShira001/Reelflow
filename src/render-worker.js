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

  let timeline = null;
  const hasPrecomputedTimeline = Boolean(
    manifest.skipSpeech &&
    manifest.timeline &&
    Array.isArray(manifest.timeline.scenes) &&
    manifest.timeline.scenes.length === (plan?.scenes?.length || 0) &&
    manifest.timeline.scenes.every(sc => sc.audioPath && existsSync(sc.audioPath))
  );

  if (hasPrecomputedTimeline) {
    timeline = manifest.timeline;
    console.log(`[render-worker] Reusing pre-synthesized audio & timeline (${timeline.totalFrames} frames = ${Number(timeline.durationSeconds || 0).toFixed(2)}s)`);
  } else {
    // ── Step 1: Speech Synthesis ────────────────────────────────────────────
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

    // ── Step 2: Compile Timeline ────────────────────────────────────────────
    const { TimelineCompiler } = await import(pathToFileURL(resolve(ROOT_DIR, 'src/timing/timeline-compiler.js')).href);
    const compiler = new TimelineCompiler();
    const sceneAudioMap = new Map(sceneAudioList.map(item => [item.sceneId, item]));
    timeline = compiler.compile(plan, sceneAudioMap, planHash);
    writeFileSync(join(workDir, 'timeline.json'), JSON.stringify(timeline, null, 2));
    console.log(`[render-worker] Timeline compiled: ${timeline.totalFrames} frames = ${timeline.durationSeconds.toFixed(2)}s`);
  }

  // ── Step 1.5: Video/Image Acquisition for ALL Scenes ──────────────────────
  // Download pre-enriched or searched media locally and serve via 127.0.0.1.
  // Never leave remote http(s) URLs that failed to download (e.g. Pixabay 429)
  // so Remotion Chromium never aborts mid-render.
  console.log('[render-worker] Resolving visual footage for all scenes...');
  try {
    assetServer = await startLocalAssetServer(workDir);
    console.log(`[render-worker] Local media asset server listening at ${assetServer.baseUrl}`);
  } catch (srvErr) {
    console.warn('[render-worker] Notice: Could not start local media server:', srvErr?.message || srvErr);
  }

  try {
    const { PexelsVideoProvider } = await import(pathToFileURL(resolve(ROOT_DIR, 'src/providers/pexels-video.js')).href);
    const videoProvider = new PexelsVideoProvider();

    for (let i = 0; i < plan.scenes.length; i++) {
      const scene = plan.scenes[i];
      const component = scene.visual?.component || 'cinematic';
      const isCinematic = component === 'cinematic';
      console.log(`[MEDIA_PROGRESS] ${i + 1} ${plan.scenes.length} ${scene.id}`);

      const searchQuery = scene.visual?.data?.searchQuery
        || (isCinematic ? `${plan.title} ${scene.kicker || scene.title}` : null)
        || `${scene.kicker || scene.title || plan.title}`;

      const fallbackQuery = scene.kicker || plan.title || 'physics science nature technology';

      scene.visual = scene.visual || { component, version: 1, data: {} };
      scene.visual.data = scene.visual.data || {};

      const resolveLocalUrl = (filePath) => {
        if (filePath && existsSync(filePath) && assetServer) {
          return `${assetServer.baseUrl}/${basename(filePath)}`;
        }
        return null;
      };

      const clearVideoFields = () => {
        delete scene.visual.data.videoPath;
        delete scene.visual.data.videoUrl;
        delete scene.visual.data.bgVideoUrl;
      };
      const clearImageFields = () => {
        delete scene.visual.data.imagePath;
        delete scene.visual.data.imageUrl;
        delete scene.visual.data.bgImageUrl;
        delete scene.visual.data.previewImage;
      };

      const preEnrichedVideo = scene.visual.data.videoUrl || scene.visual.data.bgVideoUrl;
      const preEnrichedImage = scene.visual.data.imageUrl || scene.visual.data.bgImageUrl;

      if (isCinematic) {
        let localVideoUrl = null;
        let localImageUrl = null;

        if (typeof preEnrichedVideo === 'string' && preEnrichedVideo.startsWith('http')) {
          const vidPath = join(workDir, `${scene.id}-bg.mp4`);
          if (await videoProvider.downloadVideo({ url: preEnrichedVideo, outputPath: vidPath })) {
            localVideoUrl = resolveLocalUrl(vidPath);
          }
        }
        if (!localVideoUrl) {
          console.log(`[render-worker] Scene ${i + 1}/${plan.scenes.length} ("${scene.id}" / cinematic): Fetching video footage for "${searchQuery}"...`);
          const videoResult = await videoProvider.fetchVideoForScene({
            sceneId: scene.id,
            query: searchQuery,
            fallbackQuery,
            workDir,
          });
          if (videoResult?.success) {
            localVideoUrl = resolveLocalUrl(videoResult.videoPath);
            localImageUrl = resolveLocalUrl(videoResult.imagePath);
          }
        }
        if (!localVideoUrl && !localImageUrl && typeof preEnrichedImage === 'string' && preEnrichedImage.startsWith('http')) {
          const imgPath = join(workDir, `${scene.id}-img.jpg`);
          if (await videoProvider.downloadVideo({ url: preEnrichedImage, outputPath: imgPath })) {
            localImageUrl = resolveLocalUrl(imgPath);
          }
        }

        if (localVideoUrl) {
          scene.visual.data.videoPath = localVideoUrl;
          scene.visual.data.videoUrl = localVideoUrl;
          scene.visual.data.bgVideoUrl = localVideoUrl;
          console.log(`[render-worker]   → Local video for "${scene.id}": ${localVideoUrl}`);
        } else {
          clearVideoFields();
        }
        if (localImageUrl) {
          scene.visual.data.imagePath = localImageUrl;
          scene.visual.data.imageUrl = localImageUrl;
          scene.visual.data.bgImageUrl = localImageUrl;
        } else {
          clearImageFields();
        }
      } else {
        clearVideoFields();
        let localImageUrl = null;
        const imgOut = join(workDir, `${scene.id}-bg-img.jpg`);
        if (typeof preEnrichedImage === 'string' && preEnrichedImage.startsWith('http')) {
          if (await videoProvider.downloadVideo({ url: preEnrichedImage, outputPath: imgOut })) {
            localImageUrl = resolveLocalUrl(imgOut);
          }
        }
        if (!localImageUrl) {
          console.log(`[render-worker] Scene ${i + 1}/${plan.scenes.length} ("${scene.id}" / ${component}): Fetching contextual photo for "${searchQuery}"...`);
          const imageResult = await videoProvider.fetchImageForScene({
            sceneId: `${scene.id}-bg`,
            query: searchQuery,
            fallbackQuery,
            workDir,
          });
          if (imageResult?.success) {
            localImageUrl = resolveLocalUrl(imageResult.imagePath);
          }
        }

        if (localImageUrl) {
          scene.visual.data.imagePath = localImageUrl;
          scene.visual.data.imageUrl = localImageUrl;
          scene.visual.data.bgImageUrl = localImageUrl;
          console.log(`[render-worker]   → Local contextual image for "${scene.id}": ${localImageUrl}`);
        } else {
          clearImageFields();
          console.log(`[render-worker]   → Scene "${scene.id}" (${component}): Clean vector diagram canvas.`);
        }
      }
    }
  } catch (mediaErr) {
    console.warn('[render-worker] Notice: Visual media acquisition encountered error, clearing external URLs for safe vector fallback:', mediaErr?.message || mediaErr);
    for (const scene of plan.scenes) {
      if (!scene.visual?.data) continue;
      for (const k of ['videoPath', 'videoUrl', 'bgVideoUrl', 'imagePath', 'imageUrl', 'bgImageUrl', 'previewImage']) {
        const val = scene.visual.data[k];
        if (typeof val === 'string' && !val.startsWith('http://127.0.0.1:')) {
          delete scene.visual.data[k];
        }
      }
    }
  }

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
