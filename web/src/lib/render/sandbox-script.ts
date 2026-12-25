/**
 * Standalone Node ESM runner executed inside the Vercel Sandbox microVM.
 * Stored as an exported TypeScript string so Next.js/Turbopack bundles it reliably
 * without fragile dynamic filesystem tracing across parent workspace paths.
 */
export const SANDBOX_RUNNER_SOURCE = `import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, filePath);
}

function getAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3456;
      server.close(() => resolve(port));
    });
  });
}

function startLocalAssetServer(serveDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const rawUrl = decodeURIComponent((req.url || '').replace(/^\\/+/, '').split('?')[0]);
        const fullPath = path.join(serveDir, rawUrl);
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          const ext = fullPath.split('.').pop()?.toLowerCase() || '';
          const mimeTypes = {
            mp4: 'video/mp4',
            mp3: 'audio/mpeg',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            png: 'image/png',
            webp: 'image/webp',
          };
          res.writeHead(200, {
            'Content-Type': mimeTypes[ext] || 'application/octet-stream',
            'Content-Length': fs.statSync(fullPath).size,
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*',
          });
          fs.createReadStream(fullPath).pipe(res);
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
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3457;
      resolve({
        baseUrl: 'http://127.0.0.1:' + port,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
    server.on('error', reject);
  });
}

async function downloadFile(url, destPath, timeoutMs = 45000) {
  let res = null;
  let lastStatus = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    res = await fetch(url, {
      headers: {
        "User-Agent": "ReelFlowWorker/1.0 (+https://github.com/HarshitShira001/Reelflow)",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok && res.body) {
      break;
    }

    lastStatus = res.status;
    if ((res.status === 429 || res.status === 503) && attempt === 0) {
      const retryAfterSec = parseInt(res.headers.get("retry-after") || "2", 10);
      const waitMs = Math.min(4000, Math.max(1000, (Number.isFinite(retryAfterSec) ? retryAfterSec : 2) * 1000));
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }

    throw new Error('Download failed (' + res.status + '): ' + url.slice(0, 80));
  }

  if (!res || !res.ok || !res.body) {
    throw new Error('Download failed (' + lastStatus + '): ' + url.slice(0, 80));
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const ws = fs.createWriteStream(destPath);
  await pipeline(Readable.fromWeb(res.body), ws);
  return fs.existsSync(destPath) && fs.statSync(destPath).size > 0;
}

const manifestPath = process.argv[2];
if (!manifestPath || !fs.existsSync(manifestPath)) {
  console.error('Manifest path missing:', manifestPath);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const {
  attemptId,
  jobId,
  plan,
  timeline,
  sceneAudioUrls = {},
  outputPutUrl,
  workDir = '/vercel/sandbox/work',
  statusPath = '/vercel/sandbox/work/status.json',
  resultPath = '/vercel/sandbox/work/result.json',
} = manifest;

const outputPath = path.join(workDir, 'output.mp4');
let assetServer = null;

function updateStatus(patch) {
  writeJsonAtomic(statusPath, {
    attemptId,
    jobId,
    updatedAt: new Date().toISOString(),
    ...patch,
  });
}

try {
  fs.mkdirSync(workDir, { recursive: true });
  const totalFrames = Number(timeline?.totalFrames) || 1800;
  updateStatus({ state: 'rendering', progressPercent: 5, currentFrame: 0, totalFrames });

  // 1. Download scene MP3s from presigned R2 GET URLs and embed as data URIs
  const isValidMediaUrl = (u) => typeof u === 'string' && (u.startsWith('data:') || u.startsWith('http://') || u.startsWith('https://'));
  const renderTimeline = {
    ...timeline,
    scenes: await Promise.all((timeline.scenes || []).map(async (sc) => {
      const audioUrl = sceneAudioUrls[sc.sceneId];
      if (!audioUrl) {
        return { ...sc, audioPath: isValidMediaUrl(sc.audioPath) ? sc.audioPath : undefined };
      }
      const localMp3 = path.join(workDir, sc.sceneId + '.mp3');
      const ok = await downloadFile(audioUrl, localMp3, 30000);
      if (!ok) {
        return { ...sc, audioPath: isValidMediaUrl(sc.audioPath) ? sc.audioPath : undefined };
      }
      const buf = fs.readFileSync(localMp3);
      return {
        ...sc,
        audioPath: undefined,
        audioDataUri: 'data:audio/mpeg;base64,' + buf.toString('base64'),
      };
    })),
  };

  updateStatus({ state: 'rendering', progressPercent: 12, currentFrame: 0, totalFrames });

  // 2. Download scene background media locally and serve over 127.0.0.1 for Remotion
  assetServer = await startLocalAssetServer(workDir);
  const sanitizedPlan = {
    ...plan,
    scenes: await Promise.all((plan?.scenes || []).map(async (sc) => {
      const data = { ...(sc.visual?.data || {}) };
      const isWebUrl = (u) => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://'));

      const remoteVid = data.videoUrl || data.bgVideoUrl;
      let hasLocalVideo = false;
      if (isWebUrl(remoteVid)) {
        try {
          const vidPath = path.join(workDir, sc.id + '-bg.mp4');
          if (await downloadFile(remoteVid, vidPath, 35000)) {
            const localUrl = assetServer.baseUrl + '/' + path.basename(vidPath);
            data.videoPath = localUrl;
            data.videoUrl = localUrl;
            data.bgVideoUrl = localUrl;
            hasLocalVideo = true;
          }
        } catch (e) {
          console.warn('[sandbox-runner] Video download fallback for', sc.id, e?.message || e);
        }
      }
      if (!hasLocalVideo) {
        delete data.videoPath;
        delete data.videoUrl;
        delete data.bgVideoUrl;
      }

      const remoteImg = data.imageUrl || data.bgImageUrl;
      let hasLocalImage = false;
      if (isWebUrl(remoteImg)) {
        try {
          const imgPath = path.join(workDir, sc.id + '-img.jpg');
          if (await downloadFile(remoteImg, imgPath, 20000)) {
            const localImgUrl = assetServer.baseUrl + '/' + path.basename(imgPath);
            data.imagePath = localImgUrl;
            data.imageUrl = localImgUrl;
            data.bgImageUrl = localImgUrl;
            hasLocalImage = true;
          }
        } catch (e) {
          console.warn('[sandbox-runner] Image download fallback for', sc.id, e?.message || e);
        }
      }
      if (!hasLocalImage) {
        delete data.imagePath;
        delete data.imageUrl;
        delete data.bgImageUrl;
        delete data.previewImage;
      }

      return { ...sc, visual: { ...sc.visual, data } };
    })),
  };

  updateStatus({ state: 'rendering', progressPercent: 0, currentFrame: 0, totalFrames });

  // 3. Load Remotion from pre-baked /opt/reelflow snapshot environment
  const require = createRequire('/opt/reelflow/package.json');
  const { renderMedia, selectComposition } = await import(
    pathToFileURL(require.resolve('@remotion/renderer')).href
  );

  let serveUrl = '/opt/reelflow/remotion-bundle';
  if (!fs.existsSync(serveUrl)) {
    const { bundle } = await import(pathToFileURL(require.resolve('@remotion/bundler')).href);
    serveUrl = await bundle({ entryPoint: '/opt/reelflow/src/video/composition.jsx' });
  }

  const renderPort = await getAvailablePort();
  const chromiumOptions = {
    disableWebSecurity: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  };
  const inputProps = { timeline: renderTimeline, plan: sanitizedPlan };
  const composition = await selectComposition({
    serveUrl,
    id: 'ReelFlow',
    inputProps,
    port: renderPort,
    chromiumOptions,
  });

  let lastStatusWrite = 0;
  await renderMedia({
    composition: {
      ...composition,
      durationInFrames: totalFrames,
      fps: Number(renderTimeline.fps) || 30,
      width: Number(renderTimeline.width) || 1080,
      height: Number(renderTimeline.height) || 1920,
    },
    serveUrl,
    codec: 'h264',
    crf: 26,
    pixelFormat: 'yuv420p',
    x264Preset: 'veryfast',
    outputLocation: outputPath,
    inputProps,
    imageFormat: 'jpeg',
    jpegQuality: 80,
    port: renderPort,
    concurrency: Math.max(2, Math.min(4, os.cpus()?.length || 2)),
    timeoutInMilliseconds: 1200000,
    chromiumOptions,
    onProgress: ({ progress, renderedFrames }) => {
      const now = Date.now();
      if (now - lastStatusWrite >= 1500 || progress >= 1) {
        lastStatusWrite = now;
        const pct = Math.min(100, Math.round(progress * 100));
        updateStatus({
          state: 'rendering',
          progressPercent: pct,
          currentFrame: renderedFrames,
          totalFrames,
        });
      }
    },
  });

  if (!fs.existsSync(outputPath)) {
    throw new Error('Remotion did not produce output.mp4');
  }

  // Ensure moov atom is placed at the start of the MP4 for instant streaming/seeking
  try {
    const fastPath = path.join(workDir, 'output.faststart.mp4');
    execFileSync('ffmpeg', ['-y', '-i', outputPath, '-c', 'copy', '-movflags', '+faststart', fastPath], {
      stdio: 'ignore',
      timeout: 60000,
    });
    if (fs.existsSync(fastPath) && fs.statSync(fastPath).size > 0) {
      fs.renameSync(fastPath, outputPath);
    }
  } catch (err) {
    console.warn('[sandbox-runner] faststart remux skipped:', err && err.message ? err.message : err);
  }

  updateStatus({ state: 'rendering', progressPercent: 100, currentFrame: totalFrames, totalFrames });

  const mp4Buffer = fs.readFileSync(outputPath);
  const outputHash = crypto.createHash('sha256').update(mp4Buffer).digest('hex');

  // 4. Upload MP4 directly to R2 via presigned PUT URL (zero R2 credentials in sandbox)
  if (!outputPutUrl) {
    throw new Error('outputPutUrl missing in manifest');
  }

  let uploadOk = false;
  let lastUploadErr = '';
  for (let i = 0; i < 2; i++) {
    try {
      const putRes = await fetch(outputPutUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(mp4Buffer.length),
        },
        body: mp4Buffer,
        signal: AbortSignal.timeout(120000),
      });
      if (putRes.ok) {
        uploadOk = true;
        break;
      }
      lastUploadErr = 'HTTP ' + putRes.status + ' ' + (await putRes.text().catch(() => ''));
    } catch (e) {
      lastUploadErr = e?.message || String(e);
    }
  }
  if (!uploadOk) {
    throw new Error('R2 presigned PUT failed: ' + lastUploadErr);
  }

  const resultPayload = {
    success: true,
    outputHash,
    sizeBytes: mp4Buffer.length,
    durationSeconds: Number(renderTimeline.durationSeconds) || totalFrames / 30,
    width: Number(renderTimeline.width) || 1080,
    height: Number(renderTimeline.height) || 1920,
    fps: Number(renderTimeline.fps) || 30,
  };
  writeJsonAtomic(resultPath, resultPayload);
  updateStatus({
    state: 'completed',
    progressPercent: 100,
    currentFrame: totalFrames,
    totalFrames,
  });

  if (assetServer) await assetServer.close().catch(() => {});
  process.exit(0);
} catch (err) {
  if (assetServer) await assetServer.close().catch(() => {});
  const message = err?.message || String(err);
  console.error('[sandbox-runner] FATAL:', message);
  console.error(err?.stack || '');
  try {
    writeJsonAtomic(resultPath, { success: false, error: message });
    updateStatus({ state: 'failed', progressPercent: 0, error: message });
  } catch {}
  process.exit(1);
}
`;
