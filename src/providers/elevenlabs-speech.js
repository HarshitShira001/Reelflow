/**
 * ReelFlow — ElevenLabs Speech Adapter
 * Narration generation with word-level timing alignment.
 */
import { createWriteStream, existsSync } from 'fs';
import { writeFile } from 'fs/promises';
import { pipeline } from 'stream/promises';
import os from 'os';
import path from 'path';
import { VOICE_PRESETS, PIPELINE_DEFAULTS } from '../contracts/config.js';
import { SceneAudioSchema } from '../contracts/schema.js';
import { sha256, hashFile, canonicalHash, withRetry, logger, getAudioDuration } from '../utils/utils.js';

const ELEVENLABS_BASE = 'https://api.elevenlabs.io/v1';

// ─── Fingerprint ──────────────────────────────────────────────────────────────

/**
 * Content fingerprint for caching — changes if narration, voice, or model changes.
 */
export function computeSpeechFingerprint(narrationText, voiceConfig, normalizationVersion = '1') {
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

// ─── API Helpers ──────────────────────────────────────────────────────────────

function getApiKey() {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw Object.assign(new Error('ELEVENLABS_API_KEY not set'), { retryable: false });
  return key;
}

async function elevenLabsRequest(path, body, method = 'POST') {
  const apiKey = getApiKey();
  const url = `${ELEVENLABS_BASE}${path}`;

  const response = await fetch(url, {
    method,
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      'Accept': method === 'GET' ? 'application/json' : '*/*',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    // Classify error
    const retryable = response.status >= 500 || response.status === 429;
    const err = new Error(`ElevenLabs ${response.status}: ${errText.slice(0, 300)}`);
    err.retryable = retryable;
    err.status = response.status;
    if (response.status === 429) {
      const retryAfter = parseInt(response.headers.get('Retry-After') || '5', 10);
      err.retryAfterMs = retryAfter * 1000;
    }
    throw err;
  }

  return response;
}

// ─── Word Timing Alignment ────────────────────────────────────────────────────

/**
 * Parse ElevenLabs alignment response into normalized word timings.
 * ElevenLabs returns: { alignment: { characters, character_start_times_seconds, character_end_times_seconds } }
 */
function parseAlignment(alignmentData, narrationText) {
  if (!alignmentData) return [];

  const { characters, character_start_times_seconds, character_end_times_seconds } = alignmentData;

  if (!Array.isArray(characters) || !Array.isArray(character_start_times_seconds)) {
    logger.warn('Alignment data missing expected arrays');
    return [];
  }

  if (characters.length !== character_start_times_seconds.length) {
    logger.warn('Alignment character/timing array length mismatch');
    return [];
  }

  // Group characters into words
  const wordTimings = [];
  let currentWord = '';
  let wordStart = null;
  let wordEnd = null;

  for (let i = 0; i < characters.length; i++) {
    const char = characters[i];
    const start = character_start_times_seconds[i];
    const end = character_end_times_seconds?.[i] ?? start;

    if (!isFinite(start) || start < 0) continue;

    if (/\s/.test(char)) {
      // Word boundary
      if (currentWord.trim()) {
        wordTimings.push({
          word: currentWord.trim(),
          start: wordStart,
          end: wordEnd,
          type: 'word',
        });
        currentWord = '';
        wordStart = null;
        wordEnd = null;
      }
    } else {
      // Accumulate character
      if (wordStart === null) wordStart = start;
      wordEnd = end;
      currentWord += char;
    }
  }

  // Flush last word
  if (currentWord.trim() && wordStart !== null) {
    wordTimings.push({
      word: currentWord.trim(),
      start: wordStart,
      end: wordEnd ?? wordStart,
      type: 'word',
    });
  }

  // Validate monotonicity
  for (let i = 1; i < wordTimings.length; i++) {
    if (wordTimings[i].start < wordTimings[i - 1].start) {
      logger.warn(`Non-monotonic word timing at index ${i}, clamping`);
      wordTimings[i].start = wordTimings[i - 1].end;
    }
  }

  return wordTimings;
}

// ─── Text Normalization ───────────────────────────────────────────────────────

/**
 * Apply pronunciation substitutions to get provider speech text.
 */
function applyPronunciation(text, pronunciations) {
  let result = text;
  for (const { phrase, spokenAs } of pronunciations) {
    result = result.replace(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), spokenAs);
  }
  return result;
}

// ─── Main Speech Provider ─────────────────────────────────────────────────────

export class ElevenLabsSpeech {
  constructor({ mockSpeech = false } = {}) {
    this.mockSpeech = mockSpeech || process.env.MOCK_SPEECH === 'true';
    this.apiKey = process.env.ELEVENLABS_API_KEY;
    if (!this.mockSpeech && !this.apiKey) throw new Error('ELEVENLABS_API_KEY not set');
  }

  /**
   * List available voices (for validation/audit).
   */
  async listVoices() {
    if (this.mockSpeech) {
      return Object.entries(VOICE_PRESETS).map(([id, cfg]) => ({
        voice_id: cfg.voiceId,
        name: cfg.label,
        category: 'premade',
      }));
    }
    const response = await elevenLabsRequest('/voices', null, 'GET');
    const data = await response.json();
    return data.voices || [];
  }

  /**
   * Generate synthetic audio and speech alignment for mock / testing mode.
   */
  async _generateMockAudio({ sceneId, narration, speechText, voicePreset, voiceConfig, fingerprint, audioPath }) {
    logger.stage('SPEECH', `[${sceneId}] Generating synthetic audio (${speechText.length} chars)`);

    const rawWords = speechText.trim().split(/\s+/).filter(Boolean);
    const wordTimings = [];
    let currentTime = 0.20;

    for (const w of rawWords) {
      const clean = w.replace(/[^\w]/g, '');
      const wordDur = Math.max(0.24, 0.05 * clean.length + 0.18);
      const start = parseFloat(currentTime.toFixed(3));
      const end = parseFloat((start + wordDur).toFixed(3));
      wordTimings.push({ word: w, start, end });
      currentTime = end;
      if (/[.,!?;:]$/.test(w)) {
        currentTime += /[.!?]$/.test(w) ? 0.40 : 0.20;
      } else {
        currentTime += 0.08;
      }
    }

    let durationSeconds = parseFloat((currentTime + 0.30).toFixed(2));
    let generatedVoice = false;

    // Try high-quality local Windows Speech Synthesis if on Windows
    if (process.platform === 'win32') {
      try {
        const { execFileSync } = await import('child_process');
        const os = (await import('os')).default;
        const path = (await import('path')).default;
        const fs = (await import('fs')).default;

        const tmpWav = path.join(os.tmpdir(), `tts_${sceneId}_${Date.now()}.wav`);
        const txtPath = path.join(os.tmpdir(), `tts_${sceneId}_${Date.now()}.txt`);
        fs.writeFileSync(txtPath, speechText, 'utf8');

        const voiceName = (voicePreset && voicePreset.includes('female')) ? 'Microsoft Zira Desktop' : 'Microsoft David Desktop';
        const psScript = `
param($out, $txtFile)
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try { $synth.SelectVoice('${voiceName}') } catch {}
$synth.Rate = 0
$text = [System.IO.File]::ReadAllText($txtFile, [System.Text.Encoding]::UTF8)
$synth.SetOutputToWaveFile($out)
$synth.Speak($text)
$synth.Dispose()
`;
        execFileSync('powershell.exe', ['-NoProfile', '-Command', `& { ${psScript} }`, tmpWav, txtPath], { stdio: 'pipe', timeout: 30000 });
        try { fs.unlinkSync(txtPath); } catch {}

        if (fs.existsSync(tmpWav) && fs.statSync(tmpWav).size > 1000) {
          execFileSync('ffmpeg.exe', ['-y', '-i', tmpWav, '-c:a', 'libmp3lame', '-b:a', '192k', audioPath], { stdio: 'pipe' });
          try { fs.unlinkSync(tmpWav); } catch {}
          const realDur = await getAudioDuration(audioPath);
          if (realDur > 0.5) {
            durationSeconds = parseFloat(realDur.toFixed(2));
            generatedVoice = true;
            logger.stage('SPEECH', `[${sceneId}] Spoken voice generated with Windows TTS: ${durationSeconds}s`);

            // Scale word timings to match actual audio duration
            if (currentTime > 0) {
              const scale = Math.max(0.2, (durationSeconds - 0.2) / currentTime);
              for (const wt of wordTimings) {
                wt.start = parseFloat((wt.start * scale).toFixed(3));
                wt.end = parseFloat((wt.end * scale).toFixed(3));
              }
            }
          }
        }
      } catch (ttsErr) {
        logger.warn(`[${sceneId}] Windows TTS notice: ${ttsErr.message}`);
      }
    }

    if (!generatedVoice) {
      // Fallback sine wave using ffmpeg
      const { execSync } = await import('child_process');
      try {
        execSync(`ffmpeg -y -f lavfi -i "sine=frequency=220:duration=${durationSeconds}" -c:a libmp3lame -b:a 192k "${audioPath}"`, { stdio: 'pipe' });
      } catch (err) {
        logger.error(`FFmpeg audio synthesis failed: ${err.message}`);
        throw err;
      }
    }

    const audioSha = hashFile(audioPath);
    logger.stage('SPEECH', `[${sceneId}] Synthetic audio created: ${durationSeconds}s, ${wordTimings.length} word timings`);

    return {
      audioPath,
      durationSeconds,
      wordTimings,
      fingerprint,
      sha256: audioSha,
      cached: false,
      narrationText: narration,
      speechText,
    };
  }

  /**
   * Generate narration audio + alignment for a scene.
   * Returns: { audioPath, durationSeconds, wordTimings, fingerprint, sha256 }
   *
   * Caching: if audioPath exists and fingerprint matches cached alignment, returns cached.
   */
  async generateSceneAudio({ sceneId, narration, pronunciation = [], voicePreset, audioPath, alignmentPath, forceRegenerate = false, mockSpeech = null }) {
    const isMock = mockSpeech !== null ? mockSpeech : this.mockSpeech;
    const voiceConfig = VOICE_PRESETS[voicePreset];
    if (!voiceConfig) throw Object.assign(new Error(`Unknown voice preset: ${voicePreset}`), { retryable: false });

    // Defensive fallback if audioPath or alignmentPath not provided
    audioPath = audioPath || path.join(os.tmpdir(), `reelflow_audio_${sceneId || 'scene'}_${Date.now()}.mp3`);
    alignmentPath = alignmentPath || path.join(os.tmpdir(), `reelflow_align_${sceneId || 'scene'}_${Date.now()}.json`);

    // Apply pronunciation substitutions
    const speechText = applyPronunciation(narration, pronunciation);
    const fingerprint = computeSpeechFingerprint(speechText, voiceConfig);

    // Check cache
    if (!forceRegenerate && existsSync(audioPath) && existsSync(alignmentPath)) {
      const { readJson } = await import('../utils/utils.js');
      const cached = readJson(alignmentPath);
      if (cached?.fingerprint === fingerprint) {
        logger.stage('SPEECH', `[${sceneId}] Cache hit — reusing existing audio`);
        const durationSeconds = await getAudioDuration(audioPath);
        return {
          audioPath,
          durationSeconds,
          wordTimings: cached.wordTimings || [],
          fingerprint,
          sha256: cached.sha256 || hashFile(audioPath),
          cached: true,
        };
      }
      logger.stage('SPEECH', `[${sceneId}] Cache fingerprint mismatch — regenerating`);
    }

    if (isMock) {
      return this._generateMockAudio({ sceneId, narration, speechText, voicePreset, voiceConfig, fingerprint, audioPath });
    }

    logger.stage('SPEECH', `[${sceneId}] Generating audio (${speechText.length} chars)`);

    try {
      const result = await withRetry(
        async (attempt) => {
          const requestBody = {
            text: speechText,
            model_id: voiceConfig.model,
            voice_settings: {
              stability: voiceConfig.settings.stability,
              similarity_boost: voiceConfig.settings.similarityBoost,
              style: voiceConfig.settings.style ?? 0,
              use_speaker_boost: voiceConfig.settings.useSpeakerBoost ?? true,
            },
          };

          // Use speech-with-timestamps endpoint for alignment
          const response = await elevenLabsRequest(
            `/text-to-speech/${voiceConfig.voiceId}/with-timestamps`,
            requestBody
          );

          const data = await response.json();

          // ElevenLabs returns: { audio_base64, alignment, normalized_alignment }
          if (!data.audio_base64) {
            throw Object.assign(new Error('No audio_base64 in ElevenLabs response'), { retryable: true });
          }

          // Decode and save audio
          const audioBuffer = Buffer.from(data.audio_base64, 'base64');
          if (audioBuffer.length < 1000) {
            throw Object.assign(new Error(`Audio too small: ${audioBuffer.length} bytes`), { retryable: true });
          }

          await writeFile(audioPath, audioBuffer);
          const audioSha = sha256(audioBuffer.toString('base64'));

          // Parse alignment
          const wordTimings = parseAlignment(
            data.alignment || data.normalized_alignment,
            speechText
          );

          logger.stage('SPEECH', `[${sceneId}] Got ${wordTimings.length} word timings, audio: ${audioBuffer.length} bytes`);

          // Get actual audio duration
          const durationSeconds = await getAudioDuration(audioPath);
          logger.stage('SPEECH', `[${sceneId}] Duration: ${durationSeconds.toFixed(2)}s`);

          // Validate alignment coverage
          if (wordTimings.length > 0) {
            const lastTiming = wordTimings[wordTimings.length - 1];
            if (lastTiming.end > durationSeconds + 0.5) {
              logger.warn(`[${sceneId}] Alignment end ${lastTiming.end.toFixed(2)}s exceeds audio ${durationSeconds.toFixed(2)}s`);
            }
          }

          return {
            audioPath,
            durationSeconds,
            wordTimings,
            fingerprint,
            sha256: audioSha,
            cached: false,
            narrationText: narration,
            speechText,
          };
        },
        {
          maxRetries: PIPELINE_DEFAULTS.maxSpeechRetries,
          baseDelayMs: 2000,
          label: `speech-${sceneId}`,
        }
      );

      return result;
    } catch (err) {
      if (err.status === 400 || err.status === 401 || err.status === 402 || err.status === 403 || !process.env.ELEVENLABS_API_KEY) {
        logger.warn(`[${sceneId}] ElevenLabs API error (${err.message}), falling back to local speech synthesis`);
        return this._generateMockAudio({ sceneId, narration, speechText, voicePreset, voiceConfig, fingerprint, audioPath });
      }
      throw err;
    }
  }

  /**
   * Generate a voice sample for preview/evaluation.
   */
  async generateSample({ voicePreset, sampleText, outputPath }) {
    const voiceConfig = VOICE_PRESETS[voicePreset];
    if (!voiceConfig) throw new Error(`Unknown voice preset: ${voicePreset}`);

    logger.stage('SPEECH', `Generating sample for voice: ${voiceConfig.label}`);

    if (this.mockSpeech) {
      const { execSync } = await import('child_process');
      execSync(`ffmpeg -y -f lavfi -i "sine=frequency=260:duration=4" -c:a libmp3lame -b:a 192k "${outputPath}"`, { stdio: 'pipe' });
      return { audioPath: outputPath, bytes: 40000 };
    }

    const response = await elevenLabsRequest(
      `/text-to-speech/${voiceConfig.voiceId}`,
      {
        text: sampleText,
        model_id: voiceConfig.model,
        voice_settings: {
          stability: voiceConfig.settings.stability,
          similarity_boost: voiceConfig.settings.similarityBoost,
          style: voiceConfig.settings.style ?? 0,
        },
      }
    );

    const buffer = Buffer.from(await response.arrayBuffer());
    await writeFile(outputPath, buffer);
    logger.stage('SPEECH', `Sample saved: ${outputPath} (${buffer.length} bytes)`);
    return { audioPath: outputPath, bytes: buffer.length };
  }

  /**
   * Validate that a voice ID is accessible.
   */
  async validateVoice(voicePreset) {
    const voiceConfig = VOICE_PRESETS[voicePreset];
    if (!voiceConfig) return { valid: false, error: `Unknown preset: ${voicePreset}` };

    if (this.mockSpeech) {
      return {
        valid: true,
        voiceId: voiceConfig.voiceId,
        name: voiceConfig.label,
        labels: { accent: voiceConfig.accent, test: voiceConfig.testOnly ? 'yes' : 'no' },
      };
    }

    try {
      const response = await elevenLabsRequest(`/voices/${voiceConfig.voiceId}`, null, 'GET');
      const data = await response.json();
      return {
        valid: true,
        voiceId: voiceConfig.voiceId,
        name: data.name,
        labels: data.labels,
      };
    } catch (err) {
      return { valid: false, error: err.message, voiceId: voiceConfig.voiceId };
    }
  }
}

// ─── Phrase Resolver ──────────────────────────────────────────────────────────

/**
 * Find the timing interval for a phrase within word timings.
 * Returns { startSeconds, endSeconds } or null.
 */
export function resolvePhraseTiming(phrase, wordTimings, occurrence = 1) {
  if (!wordTimings.length || !phrase) return null;

  const phraseWords = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!phraseWords.length) return null;

  let found = 0;

  for (let i = 0; i <= wordTimings.length - phraseWords.length; i++) {
    const match = phraseWords.every((pw, j) => {
      const tw = wordTimings[i + j]?.word?.toLowerCase().replace(/[^a-z0-9]/g, '');
      const clean = pw.replace(/[^a-z0-9]/g, '');
      return tw === clean || tw?.startsWith(clean) || clean?.startsWith(tw);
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

  logger.debug(`Phrase not found (occurrence ${occurrence}): "${phrase}"`);
  return null;
}
