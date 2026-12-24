#!/usr/bin/env node
/**
 * Build and verify a reusable Vercel Sandbox Snapshot pre-baked with:
 *   - ffmpeg + Chromium runtime libraries + fonts on Ubuntu
 *   - Remotion 4.0.538 + React 18.3.1 in /opt/reelflow
 *   - Headless Chromium downloaded via `npx remotion browser ensure`
 *   - ReelFlow Remotion composition files (/opt/reelflow/src/video/*) + pre-built bundle
 *   - A live 15-frame Remotion MP4 smoke render to confirm everything executes cleanly
 *
 * Usage (from web/):
 *   vercel env pull .vercel/tmp-oidc.env --environment=development
 *   node --env-file=.vercel/tmp-oidc.env scripts/create-sandbox-snapshot.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Sandbox } from "@vercel/sandbox";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(WEB_DIR, "..");

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8");
}

async function runStep(sandbox, label, cmd, args, opts = {}) {
  console.log(`\n[snapshot-builder] ${label}...`);
  const res = await sandbox.runCommand({ cmd, args, ...opts });
  const stdout = await res.stdout();
  const stderr = await res.stderr();
  if (stdout.trim()) console.log(stdout.trim().split("\n").slice(-15).join("\n"));
  if (res.exitCode !== 0) {
    console.error(stderr.trim());
    throw new Error(`${label} failed with exit code ${res.exitCode}`);
  }
  return { stdout, stderr };
}

async function main() {
  const compositionJsx = readRepoFile("src/video/composition.jsx");
  const scenesJsx = readRepoFile("src/video/scenes.jsx");
  const tokensJs = readRepoFile("src/video/tokens.js");

  console.log("[snapshot-builder] Creating setup Vercel Sandbox (4 vCPUs, 20m timeout)...");
  const sandbox = await Sandbox.create({
    resources: { vcpus: 4 },
    timeout: 20 * 60 * 1000,
    persistent: false,
  });
  console.log("[snapshot-builder] Sandbox created:", sandbox.name);

  try {
    await runStep(sandbox, "Installing system packages (ffmpeg, Chromium shared libs, fonts)", "sh", [
      "-c",
      [
        "sudo apt-get update -qq",
        "sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends " +
          "ffmpeg ca-certificates fonts-liberation fonts-dejavu-core " +
          "libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 " +
          "libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 " +
          "libgbm1 libpango-1.0-0 libcairo2 libxshmfence1 libasound2t64 || " +
          "sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends " +
          "ffmpeg ca-certificates fonts-liberation fonts-dejavu-core " +
          "libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 " +
          "libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 " +
          "libgbm1 libpango-1.0-0 libcairo2 libxshmfence1 libasound2",
        "sudo rm -rf /var/lib/apt/lists/*",
        "sudo mkdir -p /opt/reelflow/src/video",
        "sudo chown -R $(whoami):$(whoami) /opt/reelflow",
      ].join(" && "),
    ]);

    const pkgJson = {
      name: "reelflow-sandbox-renderer",
      version: "1.0.0",
      private: true,
      type: "module",
      dependencies: {
        "@remotion/bundler": "4.0.538",
        "@remotion/renderer": "4.0.538",
        remotion: "4.0.538",
        react: "18.3.1",
        "react-dom": "18.3.1",
      },
    };

    const prebundleScript = `
import { bundle } from '@remotion/bundler';
const out = await bundle({
  entryPoint: '/opt/reelflow/src/video/composition.jsx',
  outDir: '/opt/reelflow/remotion-bundle',
});
console.log('Pre-bundled Remotion to:', out);
`;

    const smokeScript = `
import fs from 'node:fs';
import { selectComposition, renderMedia } from '@remotion/renderer';

function silentMp3DataUri(seconds) {
  const frameSize = 104;
  const count = Math.max(4, Math.ceil(seconds / (1152 / 44100)));
  const frame = Buffer.alloc(frameSize, 0);
  frame[0] = 0xff; frame[1] = 0xfb; frame[2] = 0x10; frame[3] = 0xc4;
  const buf = Buffer.concat(Array.from({ length: count }, () => frame));
  return 'data:audio/mpeg;base64,' + buf.toString('base64');
}

const serveUrl = '/opt/reelflow/remotion-bundle';
const timeline = {
  schemaVersion: 1,
  fps: 30,
  width: 1080,
  height: 1920,
  totalFrames: 30,
  durationSeconds: 1.0,
  scenes: [{
    sceneId: 'scene-1',
    startFrame: 0,
    endFrame: 30,
    audioDataUri: silentMp3DataUri(1.0),
    audioOffsetFrames: 0,
    durationSeconds: 1.0,
    resolvedEvents: [],
    captions: [{ id: 'c1', sceneId: 'scene-1', text: 'Sandbox render smoke test', startFrame: 0, endFrame: 30, startSeconds: 0, endSeconds: 1.0 }],
  }],
  allCaptions: [{ id: 'c1', sceneId: 'scene-1', text: 'Sandbox render smoke test', startFrame: 0, endFrame: 30, startSeconds: 0, endSeconds: 1.0 }],
};
const plan = {
  schemaVersion: 2,
  title: 'Smoke Test',
  scenes: [{
    id: 'scene-1',
    title: 'Sandbox Smoke',
    kicker: 'Step 1',
    narration: 'Sandbox render verification.',
    visual: { component: 'title', version: 1, data: { headline: 'ReelFlow Sandbox', subtitle: 'Verification' } },
    events: [],
  }],
};

const chromiumOptions = {
  disableWebSecurity: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
};
const comp = await selectComposition({ serveUrl, id: 'ReelFlow', inputProps: { timeline, plan }, chromiumOptions });
await renderMedia({
  composition: { ...comp, durationInFrames: 30, fps: 30, width: 1080, height: 1920 },
  serveUrl,
  codec: 'h264',
  outputLocation: '/tmp/smoke.mp4',
  inputProps: { timeline, plan },
  imageFormat: 'jpeg',
  jpegQuality: 80,
  chromiumOptions,
});
const stat = fs.statSync('/tmp/smoke.mp4');
console.log('Smoke MP4 rendered cleanly:', stat.size, 'bytes');
fs.unlinkSync('/tmp/smoke.mp4');
`;

    console.log("\n[snapshot-builder] Writing /opt/reelflow package and composition files...");
    await sandbox.writeFiles([
      { path: "/opt/reelflow/package.json", content: Buffer.from(JSON.stringify(pkgJson, null, 2), "utf8") },
      { path: "/opt/reelflow/src/video/composition.jsx", content: Buffer.from(compositionJsx, "utf8") },
      { path: "/opt/reelflow/src/video/scenes.jsx", content: Buffer.from(scenesJsx, "utf8") },
      { path: "/opt/reelflow/src/video/tokens.js", content: Buffer.from(tokensJs, "utf8") },
      { path: "/opt/reelflow/prebundle.mjs", content: Buffer.from(prebundleScript, "utf8") },
      { path: "/opt/reelflow/smoke.mjs", content: Buffer.from(smokeScript, "utf8") },
    ]);

    await runStep(sandbox, "Installing Remotion & React in /opt/reelflow", "npm", [
      "install",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
    ], { cwd: "/opt/reelflow" });

    await runStep(sandbox, "Ensuring Remotion Chromium headless shell", "node", [
      "-e",
      "import { ensureBrowser } from '@remotion/renderer'; const status = await ensureBrowser(); console.log('Browser ready:', JSON.stringify(status));",
    ], { cwd: "/opt/reelflow" });

    await runStep(sandbox, "Pre-bundling ReelFlow Remotion composition", "node", [
      "/opt/reelflow/prebundle.mjs",
    ], { cwd: "/opt/reelflow" });

    await runStep(sandbox, "Running 30-frame Remotion MP4 smoke render", "node", [
      "/opt/reelflow/smoke.mjs",
    ], { cwd: "/opt/reelflow" });

    await runStep(sandbox, "Cleaning temporary setup scripts", "rm", [
      "-f",
      "/opt/reelflow/prebundle.mjs",
      "/opt/reelflow/smoke.mjs",
    ]);

    console.log("\n[snapshot-builder] Creating non-expiring snapshot...");
    const snapshot = await sandbox.snapshot({ expiration: 0 });
    console.log("\nSUCCESS! Snapshot created:");
    console.log(`VERCEL_SANDBOX_SNAPSHOT_ID=${snapshot.snapshotId}`);
    console.log(`Status: ${snapshot.status}, Size: ${snapshot.sizeBytes} bytes`);
  } catch (err) {
    await sandbox.stop().catch(() => {});
    await sandbox.delete({ deleteOrphanSnapshots: true }).catch(() => {});
    throw err;
  }
}

main().catch((err) => {
  console.error("[snapshot-builder] FAILED:", err?.message || err);
  process.exit(1);
});
