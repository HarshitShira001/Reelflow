/**
 * ReelFlow — Video Quality Validator
 * Automated checks on rendered output.
 */
import { existsSync, statSync } from 'fs';
import { ffprobe, logger, nowIso } from '../utils/utils.js';
import { VIDEO_DEFAULTS, VALIDATOR_VERSION } from '../contracts/config.js';

// ─── Checks ───────────────────────────────────────────────────────────────────

function checkDimensions(streams) {
  const video = streams.find(s => s.codec_type === 'video');
  if (!video) return { ok: false, width: null, height: null };
  return {
    ok: video.width === VIDEO_DEFAULTS.width && video.height === VIDEO_DEFAULTS.height,
    width: video.width,
    height: video.height,
  };
}

function checkFrameRate(streams) {
  const video = streams.find(s => s.codec_type === 'video');
  if (!video) return { ok: false, fps: null };
  // r_frame_rate is like "30/1"
  const [num, den] = (video.r_frame_rate || '0/1').split('/').map(Number);
  const fps = den > 0 ? num / den : 0;
  return { ok: Math.abs(fps - VIDEO_DEFAULTS.fps) < 1, fps };
}

function checkVideoCodec(streams) {
  const video = streams.find(s => s.codec_type === 'video');
  if (!video) return { ok: false, codec: null };
  const codec = video.codec_name?.toLowerCase();
  return { ok: codec === 'h264', codec };
}

function checkAudio(streams) {
  const audio = streams.find(s => s.codec_type === 'audio');
  if (!audio) return { ok: false, codec: null };
  const codec = audio.codec_name?.toLowerCase();
  // Accept aac, mp3, or any valid codec
  return { ok: !!codec && audio.duration !== '0', codec };
}

function checkDuration(format, timeline) {
  const dur = parseFloat(format?.duration || '0');
  if (!isFinite(dur) || dur <= 0) return { ok: false, durationSeconds: dur };

  const expectedDur = timeline.durationSeconds;
  const tolerance = 2.0; // ±2 seconds tolerance for codec/container overhead
  const inRange = dur >= VIDEO_DEFAULTS.durationRange.minSeconds - tolerance
    && dur <= VIDEO_DEFAULTS.durationRange.maxSeconds + tolerance;

  return {
    ok: Math.abs(dur - expectedDur) < tolerance,
    durationSeconds: dur,
    inRange,
    expected: expectedDur,
  };
}

function checkCaptionBounds(timeline) {
  const issues = [];
  for (const cap of timeline.allCaptions || []) {
    if (cap.endFrame <= cap.startFrame) {
      issues.push(`Caption ${cap.id} has zero/negative duration`);
    }
    if (cap.startFrame < 0) {
      issues.push(`Caption ${cap.id} starts before frame 0`);
    }
    if (cap.endFrame > timeline.totalFrames) {
      issues.push(`Caption ${cap.id} ends after last frame`);
    }
  }
  return { ok: issues.length === 0, issues };
}

function checkLayout(timeline) {
  const issues = [];
  for (const scene of timeline.scenes || []) {
    if (scene.endFrame <= scene.startFrame) {
      issues.push(`Scene ${scene.sceneId} has zero/negative duration`);
    }
    if (scene.startFrame < 0) {
      issues.push(`Scene ${scene.sceneId} startFrame < 0`);
    }
    for (const evt of scene.resolvedEvents || []) {
      if (evt.startFrame < scene.startFrame || evt.startFrame > scene.endFrame) {
        issues.push(`Event ${evt.eventId} in ${scene.sceneId} is out of scene bounds`);
      }
    }
  }
  return { ok: issues.length === 0, issues };
}

function checkFileIntegrity(outputPath) {
  if (!existsSync(outputPath)) return { ok: false, issue: 'File does not exist' };
  const stat = statSync(outputPath);
  if (stat.size < 50000) return { ok: false, issue: `File too small: ${stat.size} bytes` };
  return { ok: true, sizeBytes: stat.size };
}

// ─── Main Validator ───────────────────────────────────────────────────────────

/**
 * Run all automated quality checks on the rendered video.
 *
 * @param {string} outputPath - Path to the rendered MP4
 * @param {Object} timeline - Compiled timeline for reference
 * @returns {QAReport}
 */
export async function validateVideo(outputPath, timeline) {
  logger.stage('VALIDATE', `Running QA checks on: ${outputPath}`);
  const issues = [];

  // 1. File integrity
  const integrity = checkFileIntegrity(outputPath);
  if (!integrity.ok) {
    return {
      passed: false,
      checkedAt: nowIso(),
      validatorVersion: VALIDATOR_VERSION,
      checks: {
        dimensions: false, duration: false, frameRate: false,
        videoCodec: false, audio: false, captionBounds: false,
        layout: false, integrity: false, durationInRange: false,
      },
      issues: [integrity.issue || 'File integrity check failed'],
    };
  }

  // 2. FFprobe analysis
  let probeData;
  try {
    probeData = ffprobe(outputPath);
  } catch (err) {
    return {
      passed: false,
      checkedAt: nowIso(),
      validatorVersion: VALIDATOR_VERSION,
      checks: {
        dimensions: false, duration: false, frameRate: false,
        videoCodec: false, audio: false, captionBounds: false,
        layout: false, integrity: true, durationInRange: false,
      },
      issues: [`FFprobe failed: ${err.message}`],
    };
  }

  const { streams, format } = probeData;

  const dimCheck = checkDimensions(streams);
  const fpsCheck = checkFrameRate(streams);
  const codecCheck = checkVideoCodec(streams);
  const audioCheck = checkAudio(streams);
  const durCheck = checkDuration(format, timeline);
  const captionCheck = checkCaptionBounds(timeline);
  const layoutCheck = checkLayout(timeline);

  if (!dimCheck.ok) issues.push(`Wrong dimensions: ${dimCheck.width}x${dimCheck.height} (expected 1080x1920)`);
  if (!fpsCheck.ok) issues.push(`Wrong frame rate: ${fpsCheck.fps} (expected ${VIDEO_DEFAULTS.fps})`);
  if (!codecCheck.ok) issues.push(`Wrong video codec: ${codecCheck.codec} (expected h264)`);
  if (!audioCheck.ok) issues.push(`Audio check failed: codec=${audioCheck.codec}`);
  if (!durCheck.ok) issues.push(`Duration mismatch: got ${durCheck.durationSeconds?.toFixed(2)}s, expected ${durCheck.expected?.toFixed(2)}s`);
  if (!durCheck.inRange) issues.push(`Duration ${durCheck.durationSeconds?.toFixed(1)}s outside target range ${VIDEO_DEFAULTS.durationRange.minSeconds}-${VIDEO_DEFAULTS.durationRange.maxSeconds}s`);
  issues.push(...captionCheck.issues);
  issues.push(...layoutCheck.issues);

  const criticalPassed = dimCheck.ok && fpsCheck.ok && codecCheck.ok && audioCheck.ok && integrity.ok;
  const allPassed = criticalPassed && durCheck.ok && captionCheck.ok && layoutCheck.ok;

  const report = {
    passed: criticalPassed, // critical only; duration range is advisory
    checkedAt: nowIso(),
    validatorVersion: VALIDATOR_VERSION,
    checks: {
      dimensions: dimCheck.ok,
      duration: durCheck.ok,
      frameRate: fpsCheck.ok,
      videoCodec: codecCheck.ok,
      audio: audioCheck.ok,
      captionBounds: captionCheck.ok,
      layout: layoutCheck.ok,
      integrity: integrity.ok,
      durationInRange: !!durCheck.inRange,
    },
    durationSeconds: durCheck.durationSeconds,
    width: dimCheck.width,
    height: dimCheck.height,
    fps: fpsCheck.fps,
    videoCodec: codecCheck.codec,
    audioCodec: audioCheck.codec,
    sizeBytes: integrity.sizeBytes,
    issues,
  };

  // Log results
  logger.stage('VALIDATE', `QA ${report.passed ? '✓ PASSED' : '✗ FAILED'}`);
  for (const check of Object.entries(report.checks)) {
    logger.stage('VALIDATE', `  ${check[1] ? '✓' : '✗'} ${check[0]}`);
  }
  if (issues.length > 0) {
    logger.warn('QA issues:');
    for (const issue of issues) logger.warn(`  • ${issue}`);
  }

  return report;
}

// ─── Audio-only Validator ──────────────────────────────────────────────────────

export async function validateAudio(audioPath, expectedNarration) {
  const issues = [];

  if (!existsSync(audioPath)) {
    return { ok: false, issues: ['Audio file not found'] };
  }

  try {
    const probe = ffprobe(audioPath);
    const audio = probe.streams?.find(s => s.codec_type === 'audio');
    if (!audio) {
      issues.push('No audio stream found');
      return { ok: false, issues };
    }

    const dur = parseFloat(probe.format?.duration || '0');
    if (!isFinite(dur) || dur < 0.5) {
      issues.push(`Audio duration too short: ${dur}s`);
    }
    if (dur > 30) {
      issues.push(`Audio duration suspiciously long for single scene: ${dur}s`);
    }

    const size = statSync(audioPath).size;
    if (size < 1000) {
      issues.push(`Audio file too small: ${size} bytes`);
    }

    return { ok: issues.length === 0, durationSeconds: dur, sizeBytes: size, issues };
  } catch (err) {
    return { ok: false, issues: [`Audio probe failed: ${err.message}`] };
  }
}
