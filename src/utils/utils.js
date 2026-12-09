/**
 * ReelFlow — Utilities: hashing, file I/O, atomic writes, logging
 */
import { createHash } from 'crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync } from 'fs';
import { join, dirname, basename } from 'path';
import { execSync } from 'child_process';

// ─── Hashing ──────────────────────────────────────────────────────────────────

/**
 * SHA-256 of a string or Buffer. Returns 64-char lowercase hex.
 */
export function sha256(input) {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Canonical JSON hash — stable ordering for consistent fingerprints.
 */
export function canonicalHash(obj) {
  const canon = canonicalize(obj);
  return sha256(canon);
}

function canonicalize(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(canonicalize).join(',') + ']';
  const sorted = Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + canonicalize(obj[k]));
  return '{' + sorted.join(',') + '}';
}

/**
 * SHA-256 of a file on disk. Returns 64-char lowercase hex.
 */
export function hashFile(filePath) {
  const buf = readFileSync(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

// ─── File I/O ─────────────────────────────────────────────────────────────────

/**
 * Atomically write JSON to a file (write to tmp, rename).
 */
export function writeJsonAtomic(filePath, obj) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid;
  writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  renameSync(tmp, filePath);
}

/**
 * Read and parse JSON file. Throws with context on failure.
 */
export function readJson(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse JSON at ${filePath}: ${err.message}`);
  }
}

/**
 * Ensure a directory exists.
 */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

// ─── Logging ──────────────────────────────────────────────────────────────────

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const LOG_LEVEL = LEVELS[process.env.LOG_LEVEL || 'info'] ?? 1;

function timestamp() {
  return new Date().toISOString();
}

export const logger = {
  debug: (msg, ...args) => {
    if (LOG_LEVEL <= 0) console.debug(`[${timestamp()}] [DEBUG] ${msg}`, ...args);
  },
  info: (msg, ...args) => {
    if (LOG_LEVEL <= 1) console.log(`[${timestamp()}] [INFO]  ${msg}`, ...args);
  },
  warn: (msg, ...args) => {
    if (LOG_LEVEL <= 2) console.warn(`[${timestamp()}] [WARN]  ${msg}`, ...args);
  },
  error: (msg, ...args) => {
    if (LOG_LEVEL <= 3) console.error(`[${timestamp()}] [ERROR] ${msg}`, ...args);
  },
  stage: (stage, msg, ...args) => {
    if (LOG_LEVEL <= 1) console.log(`[${timestamp()}] [${stage.toUpperCase().padEnd(10)}] ${msg}`, ...args);
  },
};

// ─── FFprobe Helpers ──────────────────────────────────────────────────────────

/**
 * Get media info via ffprobe. Returns parsed JSON or throws.
 */
export function ffprobe(filePath) {
  const cmd = `ffprobe -v quiet -print_format json -show_format -show_streams "${filePath}"`;
  try {
    const out = execSync(cmd, { encoding: 'utf8', timeout: 15000 });
    return JSON.parse(out);
  } catch (err) {
    throw new Error(`ffprobe failed for ${filePath}: ${err.message}`);
  }
}

/**
 * Get audio duration in seconds from a file.
 */
export function getAudioDuration(audioPath) {
  const info = ffprobe(audioPath);
  const audioStream = info.streams?.find(s => s.codec_type === 'audio');
  if (!audioStream) throw new Error(`No audio stream found in ${audioPath}`);
  const dur = parseFloat(info.format?.duration ?? audioStream.duration);
  if (!isFinite(dur) || dur <= 0) throw new Error(`Invalid duration from ${audioPath}`);
  return dur;
}

// ─── Retry Logic ──────────────────────────────────────────────────────────────

/**
 * Retry an async function with exponential backoff.
 * Stops immediately on non-retryable errors.
 */
export async function withRetry(fn, { maxRetries = 2, baseDelayMs = 1500, label = 'operation' } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (err.retryable === false) {
        logger.error(`[retry] ${label} permanently failed: ${err.message}`);
        throw err;
      }
      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt) + Math.random() * 500;
        logger.warn(`[retry] ${label} attempt ${attempt + 1} failed, retrying in ${Math.round(delay)}ms: ${err.message}`);
        await sleep(delay);
      }
    }
  }
  throw lastErr;
}

export function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ─── Slug ─────────────────────────────────────────────────────────────────────

/**
 * Convert a topic string to a filesystem-safe slug.
 */
export function topicToSlug(topic) {
  return topic
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 60);
}

// ─── Time helpers ──────────────────────────────────────────────────────────────

export function nowIso() {
  return new Date().toISOString();
}

export function secondsToFrames(seconds, fps = 30) {
  return Math.ceil(seconds * fps);
}

export function framesToSeconds(frames, fps = 30) {
  return frames / fps;
}
