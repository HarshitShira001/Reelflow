/**
 * ReelFlow — Config: Voice Presets, Model Config, Defaults
 */

/** Available voice presets */
export const VOICE_PRESETS = {
  'indian-english-male': {
    preset: 'indian-english-male',
    provider: 'elevenlabs',
    model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
    voiceId: process.env.ELEVENLABS_VOICE_ID_INDIAN_MALE || 'nPczCjzI2devNBz1zQrb',
    settings: {
      stability: 0.55,
      similarityBoost: 0.80,
      style: 0.25,
      useSpeakerBoost: true,
    },
    label: 'Indian English — Male',
    accent: 'Indian English',
    testOnly: false,
  },
  'indian-english-female': {
    preset: 'indian-english-female',
    provider: 'elevenlabs',
    model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
    voiceId: process.env.ELEVENLABS_VOICE_ID_INDIAN_FEMALE || 'EXAVITQu4vr4xnSDxMaL',
    settings: {
      stability: 0.55,
      similarityBoost: 0.80,
      style: 0.25,
      useSpeakerBoost: true,
    },
    label: 'Indian English — Female',
    accent: 'Indian English',
    testOnly: false,
  },
  'daniel-test': {
    preset: 'daniel-test',
    provider: 'elevenlabs',
    model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
    voiceId: 'onwK4e9ZLuTAKqWW03F9',
    settings: {
      stability: 0.50,
      similarityBoost: 0.75,
      style: 0.20,
      useSpeakerBoost: true,
    },
    label: 'Daniel (Test Voice)',
    accent: 'British English',
    testOnly: true,
  },
};

export const DEFAULT_VOICE_PRESET = 'indian-english-male';

/** Gemini model configuration */
export const GEMINI_CONFIG = {
  model: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
  plannerPromptVersion: '2.1',
  maxRetries: 2,
  timeoutMs: 90000,
};

/** Video output defaults */
export const VIDEO_DEFAULTS = {
  fps: 30,
  width: 1080,
  height: 1920,
  durationRange: { minSeconds: 60, maxSeconds: 90 },
  videoCodec: 'h264',
  audioCodec: 'aac',
};

/** Pipeline stage defaults */
export const PIPELINE_DEFAULTS = {
  maxSpeechRetries: 2,
  maxPlanRetries: 2,
  backoffBaseMs: 1500,
  sceneHoldFrames: 12,       // 0.4s trailing hold per scene (was 9)
  finalHoldFrames: 45,       // 1.5s hold on takeaway scene (was 30)
  captionMaxLines: 2,
  captionMinDurationMs: 250,
  captionMaxCharsPerLine: 38,
};

/** Component registry — supported visual component IDs */
export const VISUAL_COMPONENTS = new Set([
  'title',
  'takeaway',
  'flow',
  'comparison',
  'binary-search',
  'algorithm',
  'science-diagram',
  'diagram',
  'chart',
  'timeline',
  'process',
  'stats',
  'concept',
  'cinematic',
]);

/** Compiler version — increment when timeline logic changes */
export const COMPILER_VERSION = '2.0.0';
export const VALIDATOR_VERSION = '2.0.0';
