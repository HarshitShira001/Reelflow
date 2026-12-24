import crypto from "node:crypto";

export interface WordTiming {
  word: string;
  start: number;
  end: number;
}

export interface VoicePresetConfig {
  preset: string;
  provider: "elevenlabs";
  model: string;
  voiceId: string;
  settings: {
    stability: number;
    similarityBoost: number;
    style: number;
    useSpeakerBoost: boolean;
  };
  label: string;
  accent: string;
  testOnly: boolean;
}

export interface SceneAudioSynthesisResult {
  sceneId: string;
  audioBuffer: Buffer;
  durationSeconds: number;
  wordTimings: WordTiming[];
  fingerprint: string;
  sha256: string;
  narrationText: string;
  speechText: string;
  fallback: boolean;
}

const ELEVENLABS_BASE = "https://api.elevenlabs.io/v1";

export function getVoicePresetConfig(preset: string): VoicePresetConfig {
  const model = process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2";
  const maleId = process.env.ELEVENLABS_VOICE_ID_INDIAN_MALE || "nPczCjzI2devNBz1zQrb";
  const femaleId = process.env.ELEVENLABS_VOICE_ID_INDIAN_FEMALE || "EXAVITQu4vr4xnSDxMaL";

  const presets: Record<string, VoicePresetConfig> = {
    "indian-english-male": {
      preset: "indian-english-male",
      provider: "elevenlabs",
      model,
      voiceId: maleId,
      settings: { stability: 0.55, similarityBoost: 0.8, style: 0.25, useSpeakerBoost: true },
      label: "Indian English — Male",
      accent: "Indian English",
      testOnly: false,
    },
    "indian-english-female": {
      preset: "indian-english-female",
      provider: "elevenlabs",
      model,
      voiceId: femaleId,
      settings: { stability: 0.55, similarityBoost: 0.8, style: 0.25, useSpeakerBoost: true },
      label: "Indian English — Female",
      accent: "Indian English",
      testOnly: false,
    },
    "daniel-test": {
      preset: "daniel-test",
      provider: "elevenlabs",
      model,
      voiceId: "onwK4e9ZLuTAKqWW03F9",
      settings: { stability: 0.5, similarityBoost: 0.75, style: 0.2, useSpeakerBoost: true },
      label: "Daniel (Test Voice)",
      accent: "British English",
      testOnly: true,
    },
  };

  if (preset === "arjun") return presets["indian-english-male"];
  if (preset === "priya") return presets["indian-english-female"];
  if (preset === "daniel") return presets["daniel-test"];
  return presets[preset] || presets["indian-english-male"];
}

function canonicalize(obj: unknown): string {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return "[" + obj.map(canonicalize).join(",") + "]";
  const record = obj as Record<string, unknown>;
  const sorted = Object.keys(record)
    .sort()
    .map((k) => JSON.stringify(k) + ":" + canonicalize(record[k]));
  return "{" + sorted.join(",") + "}";
}

export function canonicalHash(obj: unknown): string {
  return crypto.createHash("sha256").update(canonicalize(obj)).digest("hex");
}

export function computeSpeechFingerprint(
  narrationText: string,
  voiceConfig: VoicePresetConfig,
  normalizationVersion = "1"
): string {
  return canonicalHash({
    narration: narrationText,
    provider: voiceConfig.provider,
    model: voiceConfig.model,
    voiceId: voiceConfig.voiceId,
    stability: voiceConfig.settings.stability,
    similarityBoost: voiceConfig.settings.similarityBoost,
    style: voiceConfig.settings.style ?? 0,
    normVersion: normalizationVersion,
  });
}

function applyPronunciation(
  text: string,
  pronunciations: Array<{ phrase: string; spokenAs: string }>
): string {
  let result = text;
  for (const item of pronunciations) {
    if (!item?.phrase || !item?.spokenAs) continue;
    result = result.replace(
      new RegExp(item.phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
      item.spokenAs
    );
  }
  return result;
}

function parseAlignment(
  alignmentData: {
    characters?: string[];
    character_start_times_seconds?: number[];
    character_end_times_seconds?: number[];
  } | null | undefined,
  narrationText: string
): WordTiming[] {
  if (!alignmentData) return estimateWordTimings(narrationText).wordTimings;

  const { characters, character_start_times_seconds, character_end_times_seconds } = alignmentData;
  if (
    !Array.isArray(characters) ||
    !Array.isArray(character_start_times_seconds) ||
    characters.length !== character_start_times_seconds.length
  ) {
    return estimateWordTimings(narrationText).wordTimings;
  }

  const wordTimings: WordTiming[] = [];
  let currentWord = "";
  let wordStart: number | null = null;
  let wordEnd: number | null = null;

  for (let i = 0; i < characters.length; i++) {
    const ch = characters[i];
    const startT = character_start_times_seconds[i];
    const endT = character_end_times_seconds ? character_end_times_seconds[i] : startT + 0.05;

    if (/\s/.test(ch)) {
      if (currentWord.length > 0 && wordStart !== null && wordEnd !== null) {
        wordTimings.push({ word: currentWord, start: wordStart, end: wordEnd });
        currentWord = "";
        wordStart = null;
        wordEnd = null;
      }
    } else {
      if (wordStart === null) wordStart = startT;
      currentWord += ch;
      wordEnd = endT;
    }
  }

  if (currentWord.length > 0 && wordStart !== null && wordEnd !== null) {
    wordTimings.push({ word: currentWord, start: wordStart, end: wordEnd });
  }

  return wordTimings.length > 0 ? wordTimings : estimateWordTimings(narrationText).wordTimings;
}

function estimateWordTimings(speechText: string): { wordTimings: WordTiming[]; durationSeconds: number } {
  const rawWords = speechText.trim().split(/\s+/).filter(Boolean);
  const wordTimings: WordTiming[] = [];
  let currentTime = 0.2;

  for (const w of rawWords) {
    const clean = w.replace(/[^\w]/g, "");
    const wordDur = Math.max(0.24, 0.05 * clean.length + 0.18);
    const start = parseFloat(currentTime.toFixed(3));
    const end = parseFloat((start + wordDur).toFixed(3));
    wordTimings.push({ word: w, start, end });
    currentTime = end;
    if (/[.,!?;:]$/.test(w)) {
      currentTime += /[.!?]$/.test(w) ? 0.4 : 0.2;
    } else {
      currentTime += 0.08;
    }
  }

  return {
    wordTimings,
    durationSeconds: parseFloat((currentTime + 0.3).toFixed(2)),
  };
}

/**
 * Pure-JS MPEG Audio frame duration parser (no ffprobe binary required).
 */
export function parseMp3DurationSeconds(buf: Buffer): number | null {
  if (!buf || buf.length < 4) return null;

  let offset = 0;
  // Skip ID3v2 header if present
  if (buf.length >= 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    const size =
      ((buf[6] & 0x7f) << 21) |
      ((buf[7] & 0x7f) << 14) |
      ((buf[8] & 0x7f) << 7) |
      (buf[9] & 0x7f);
    offset = 10 + size;
  }

  const mpeg1Layer3Bitrates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const mpeg2Layer3Bitrates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
  const sampleRatesMpeg1 = [44100, 48000, 32000, 0];
  const sampleRatesMpeg2 = [22050, 24000, 16000, 0];
  const sampleRatesMpeg25 = [11025, 12000, 8000, 0];

  let totalDuration = 0;
  let frameCount = 0;

  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff || (buf[offset + 1] & 0xe0) !== 0xe0) {
      offset++;
      continue;
    }

    const versionBits = (buf[offset + 1] >> 3) & 0x03;
    const layerBits = (buf[offset + 1] >> 1) & 0x03;
    const bitrateIdx = (buf[offset + 2] >> 4) & 0x0f;
    const srIdx = (buf[offset + 2] >> 2) & 0x03;
    const padding = (buf[offset + 2] >> 1) & 0x01;

    // Only parse Layer III (layerBits === 1) valid frames
    if (versionBits === 1 || layerBits !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || srIdx === 3) {
      offset++;
      continue;
    }

    const isMpeg1 = versionBits === 3;
    const bitrateKbps = isMpeg1 ? mpeg1Layer3Bitrates[bitrateIdx] : mpeg2Layer3Bitrates[bitrateIdx];
    const sampleRate =
      versionBits === 3
        ? sampleRatesMpeg1[srIdx]
        : versionBits === 2
        ? sampleRatesMpeg2[srIdx]
        : sampleRatesMpeg25[srIdx];

    if (!bitrateKbps || !sampleRate) {
      offset++;
      continue;
    }

    const samplesPerFrame = isMpeg1 ? 1152 : 576;
    const frameLength = Math.floor(((samplesPerFrame / 8) * (bitrateKbps * 1000)) / sampleRate) + padding;
    if (frameLength < 4 || offset + frameLength > buf.length) {
      break;
    }

    totalDuration += samplesPerFrame / sampleRate;
    frameCount++;
    offset += frameLength;
  }

  if (frameCount < 3 || !Number.isFinite(totalDuration) || totalDuration <= 0) {
    return null;
  }
  return parseFloat(totalDuration.toFixed(3));
}

/**
 * Create a valid silent MPEG-1 Layer III (44.1kHz, 32kbps, mono) MP3 buffer
 * so Remotion <Audio> and browsers always decode fallback scenes cleanly.
 */
export function createSilentMp3Buffer(durationSeconds: number): Buffer {
  // Header: 0xFF 0xFB (MPEG-1, Layer III, no CRC), 0x10 (32kbps, 44100Hz, no padding), 0xC4 (mono)
  const frameSize = 104; // Math.floor((144 * 32000) / 44100) = 104
  const frameDuration = 1152 / 44100; // ~0.026122s
  const frameCount = Math.max(4, Math.ceil(durationSeconds / frameDuration));
  const frame = Buffer.alloc(frameSize, 0);
  frame[0] = 0xff;
  frame[1] = 0xfb;
  frame[2] = 0x10;
  frame[3] = 0xc4;

  const frames: Buffer[] = [];
  for (let i = 0; i < frameCount; i++) {
    frames.push(frame);
  }
  return Buffer.concat(frames);
}

/**
 * Synthesize scene speech via ElevenLabs with word-level timestamps.
 * Falls back cleanly to silent valid MP3 + estimated timings if key missing or quota rejected.
 */
export async function synthesizeSceneSpeech(params: {
  sceneId: string;
  narration: string;
  pronunciation?: Array<{ phrase: string; spokenAs: string }>;
  voicePreset: string;
}): Promise<SceneAudioSynthesisResult> {
  const { sceneId, narration, pronunciation = [], voicePreset } = params;
  const voiceConfig = getVoicePresetConfig(voicePreset);
  const speechText = applyPronunciation(narration, pronunciation);
  const fingerprint = computeSpeechFingerprint(speechText, voiceConfig);

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    const est = estimateWordTimings(speechText);
    const audioBuffer = createSilentMp3Buffer(est.durationSeconds);
    return {
      sceneId,
      audioBuffer,
      durationSeconds: est.durationSeconds,
      wordTimings: est.wordTimings,
      fingerprint,
      sha256: crypto.createHash("sha256").update(audioBuffer).digest("hex"),
      narrationText: narration,
      speechText,
      fallback: true,
    };
  }

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= 2; attempt++) {
    try {
      const response = await fetch(`${ELEVENLABS_BASE}/text-to-speech/${voiceConfig.voiceId}/with-timestamps`, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          text: speechText,
          model_id: voiceConfig.model,
          voice_settings: {
            stability: voiceConfig.settings.stability,
            similarity_boost: voiceConfig.settings.similarityBoost,
            style: voiceConfig.settings.style,
            use_speaker_boost: voiceConfig.settings.useSpeakerBoost,
          },
        }),
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const err = new Error(`ElevenLabs ${response.status}: ${errText.slice(0, 240)}`);
        if (response.status === 400 || response.status === 401 || response.status === 402 || response.status === 403) {
          console.warn(`[speech] ${sceneId}: ${err.message} — using silent MP3 fallback`);
          const est = estimateWordTimings(speechText);
          const audioBuffer = createSilentMp3Buffer(est.durationSeconds);
          return {
            sceneId,
            audioBuffer,
            durationSeconds: est.durationSeconds,
            wordTimings: est.wordTimings,
            fingerprint,
            sha256: crypto.createHash("sha256").update(audioBuffer).digest("hex"),
            narrationText: narration,
            speechText,
            fallback: true,
          };
        }
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
          const retryAfter = parseInt(response.headers.get("retry-after") || "2", 10);
          await new Promise((r) => setTimeout(r, Math.max(1500, retryAfter * 1000)));
          lastErr = err;
          continue;
        }
        throw err;
      }

      const data = (await response.json()) as {
        audio_base64?: string;
        alignment?: {
          characters?: string[];
          character_start_times_seconds?: number[];
          character_end_times_seconds?: number[];
        };
        normalized_alignment?: {
          characters?: string[];
          character_start_times_seconds?: number[];
          character_end_times_seconds?: number[];
        };
      };

      if (!data.audio_base64) {
        throw new Error("ElevenLabs response missing audio_base64");
      }

      const audioBuffer = Buffer.from(data.audio_base64, "base64");
      if (audioBuffer.length < 512) {
        throw new Error(`ElevenLabs audio too small: ${audioBuffer.length} bytes`);
      }

      const wordTimings = parseAlignment(data.alignment || data.normalized_alignment, speechText);
      const parsedDuration = parseMp3DurationSeconds(audioBuffer);
      const alignmentEnd = wordTimings.length > 0 ? wordTimings[wordTimings.length - 1].end + 0.25 : 5;
      const durationSeconds = parsedDuration ?? parseFloat(alignmentEnd.toFixed(2));

      return {
        sceneId,
        audioBuffer,
        durationSeconds,
        wordTimings,
        fingerprint,
        sha256: crypto.createHash("sha256").update(audioBuffer).digest("hex"),
        narrationText: narration,
        speechText,
        fallback: false,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1500 * Math.pow(2, attempt)));
      }
    }
  }

  console.warn(`[speech] ${sceneId}: falling back after retries:`, lastErr?.message);
  const est = estimateWordTimings(speechText);
  const audioBuffer = createSilentMp3Buffer(est.durationSeconds);
  return {
    sceneId,
    audioBuffer,
    durationSeconds: est.durationSeconds,
    wordTimings: est.wordTimings,
    fingerprint,
    sha256: crypto.createHash("sha256").update(audioBuffer).digest("hex"),
    narrationText: narration,
    speechText,
    fallback: true,
  };
}

export function resolvePhraseTiming(
  phrase: string,
  wordTimings: WordTiming[],
  occurrence = 1
): { startSeconds: number; endSeconds: number } | null {
  if (!wordTimings.length || !phrase) return null;
  const phraseWords = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!phraseWords.length) return null;

  let found = 0;
  for (let i = 0; i <= wordTimings.length - phraseWords.length; i++) {
    const match = phraseWords.every((pw, j) => {
      const tw = (wordTimings[i + j]?.word || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const clean = pw.replace(/[^a-z0-9]/g, "");
      return tw === clean || tw.startsWith(clean) || clean.startsWith(tw);
    });

    if (match) {
      found++;
      if (found === occurrence) {
        return {
          startSeconds: wordTimings[i].start,
          endSeconds: wordTimings[i + phraseWords.length - 1].end,
        };
      }
    }
  }

  return null;
}
