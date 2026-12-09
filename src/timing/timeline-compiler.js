/**
 * ReelFlow — Timeline Compiler
 * Converts audio + alignment + plan into a frame-precise timeline.
 */
import { resolvePhraseTiming } from '../providers/elevenlabs-speech.js';
import { TimelineSchema } from '../contracts/schema.js';
import { VIDEO_DEFAULTS, PIPELINE_DEFAULTS, COMPILER_VERSION } from '../contracts/config.js';
import { canonicalHash, secondsToFrames, logger } from '../utils/utils.js';

const FPS = VIDEO_DEFAULTS.fps;

// ─── Caption Builder ──────────────────────────────────────────────────────────

/**
 * Group word timings into readable caption phrases.
 * Max chars per line: 40. Max 2 lines at a time.
 * Min caption duration: 300ms.
 */
function buildCaptions(wordTimings, sceneId, sceneStartFrame) {
  if (!wordTimings || wordTimings.length === 0) return [];

  const MAX_CHARS = PIPELINE_DEFAULTS.captionMaxCharsPerLine;
  const MIN_DUR_S = PIPELINE_DEFAULTS.captionMinDurationMs / 1000;

  const captions = [];
  let currentPhrase = '';
  let phraseStart = null;
  let captionIdx = 0;

  function flush(endSeconds) {
    if (!currentPhrase.trim() || phraseStart === null) return;
    const dur = endSeconds - phraseStart;
    if (dur < MIN_DUR_S) return;

    const startFrame = sceneStartFrame + secondsToFrames(phraseStart);
    const endFrame = sceneStartFrame + secondsToFrames(endSeconds);

    captions.push({
      id: `${sceneId}-cap-${captionIdx++}`,
      sceneId,
      text: currentPhrase.trim(),
      startFrame,
      endFrame,
      startSeconds: phraseStart,
      endSeconds,
    });
    currentPhrase = '';
    phraseStart = null;
  }

  for (let i = 0; i < wordTimings.length; i++) {
    const wt = wordTimings[i];
    const word = wt.word || '';
    const isLastWord = i === wordTimings.length - 1;

    if (phraseStart === null) phraseStart = wt.start;

    const candidate = currentPhrase ? currentPhrase + ' ' + word : word;

    // Break condition: line too long, or natural punctuation break
    const isPunctBreak = /[.!?,:;]$/.test(word) && candidate.length > MAX_CHARS * 0.4;
    const isTooLong = candidate.length > MAX_CHARS;

    if (isTooLong && currentPhrase) {
      flush(wt.start);
      phraseStart = wt.start;
      currentPhrase = word;
    } else {
      currentPhrase = candidate;
      if (isPunctBreak && !isLastWord) {
        flush(wt.end);
      }
    }

    if (isLastWord) {
      flush(wt.end);
    }
  }

  return captions;
}

// ─── Event Resolver ───────────────────────────────────────────────────────────

/**
 * Resolve animation events to frame numbers using word timings.
 */
function resolveEvents(scene, wordTimings, sceneStartFrame) {
  if (!scene.events || !wordTimings) return [];

  return scene.events.map(event => {
    const timing = resolvePhraseTiming(event.cue.phrase, wordTimings, event.cue.occurrence);

    let triggerSeconds = 0;
    if (timing) {
      triggerSeconds = Math.max(0, timing.startSeconds + event.cue.offsetMs / 1000);
    } else {
      // Fallback: place at proportional position in scene
      const sceneWords = wordTimings;
      const totalDur = sceneWords.length > 0 ? sceneWords[sceneWords.length - 1].end : 1;
      logger.warn(`[compile] Event "${event.id}" phrase not found: "${event.cue.phrase}" — placing at start`);
      triggerSeconds = 0;
    }

    const startFrame = sceneStartFrame + secondsToFrames(triggerSeconds);
    const durationFrames = secondsToFrames(event.durationMs / 1000);

    return {
      eventId: event.id,
      sceneId: scene.id,
      targetId: event.targetId,
      action: event.action,
      startFrame,
      durationFrames: Math.max(1, durationFrames),
    };
  });
}

// ─── Main Compiler ────────────────────────────────────────────────────────────

export class TimelineCompiler {
  /**
   * Build a complete timeline from plan + per-scene audio results.
   *
   * @param {Object} plan - validated PlanSchema object
   * @param {Map<string, Object>} sceneAudioMap - sceneId -> { audioPath, durationSeconds, wordTimings, sha256, fingerprint }
   * @param {string} planHash - SHA-256 of canonical plan
   * @returns {TimelineSchema} compiled timeline
   */
  compile(plan, sceneAudioMap, planHash) {
    logger.stage('COMPILE', `Compiling timeline for ${plan.scenes.length} scenes`);

    const compiledScenes = [];
    const allCaptions = [];
    let currentFrame = 0;

    for (const scene of plan.scenes) {
      const audio = sceneAudioMap.get(scene.id);
      if (!audio) {
        throw new Error(`Missing audio for scene "${scene.id}"`);
      }

      const { audioPath, durationSeconds, wordTimings } = audio;

      // Scene duration = audio + small trailing hold
      const holdFrames = scene.id.includes('takeaway') || scene.id.includes('conclusion')
        ? PIPELINE_DEFAULTS.finalHoldFrames
        : PIPELINE_DEFAULTS.sceneHoldFrames;

      const audioFrames = secondsToFrames(durationSeconds);
      const sceneTotalFrames = audioFrames + holdFrames;

      const sceneStartFrame = currentFrame;
      const sceneEndFrame = currentFrame + sceneTotalFrames;

      // Build captions for this scene
      const captions = buildCaptions(wordTimings, scene.id, sceneStartFrame);

      // Resolve animation events
      const resolvedEvents = resolveEvents(scene, wordTimings, sceneStartFrame);

      compiledScenes.push({
        sceneId: scene.id,
        startFrame: sceneStartFrame,
        endFrame: sceneEndFrame,
        audioPath: audioPath,
        audioOffsetFrames: 0,
        durationSeconds: durationSeconds + holdFrames / FPS,
        resolvedEvents,
        captions,
      });

      allCaptions.push(...captions);
      currentFrame = sceneEndFrame;

      logger.stage('COMPILE', `  Scene "${scene.id}": frames ${sceneStartFrame}–${sceneEndFrame} (${durationSeconds.toFixed(2)}s audio + ${holdFrames} hold frames)`);
    }

    const totalFrames = currentFrame;
    const durationSeconds = totalFrames / FPS;

    logger.stage('COMPILE', `Total: ${totalFrames} frames = ${durationSeconds.toFixed(2)}s`);

    // Validate duration range
    const { minSeconds, maxSeconds } = VIDEO_DEFAULTS.durationRange;
    if (durationSeconds < minSeconds - 5) {
      logger.warn(`Video duration ${durationSeconds.toFixed(1)}s is below target minimum ${minSeconds}s`);
    }
    if (durationSeconds > maxSeconds + 10) {
      logger.warn(`Video duration ${durationSeconds.toFixed(1)}s exceeds target maximum ${maxSeconds}s`);
    }

    // Validate caption bounds
    for (const cap of allCaptions) {
      if (cap.endFrame <= cap.startFrame) {
        logger.warn(`Caption ${cap.id} has zero/negative duration`);
      }
      if (cap.endFrame > totalFrames) {
        logger.warn(`Caption ${cap.id} endFrame ${cap.endFrame} exceeds totalFrames ${totalFrames}`);
      }
    }

    const timeline = {
      schemaVersion: 1,
      fps: FPS,
      width: VIDEO_DEFAULTS.width,
      height: VIDEO_DEFAULTS.height,
      totalFrames,
      durationSeconds,
      planHash,
      compilerVersion: COMPILER_VERSION,
      scenes: compiledScenes,
      allCaptions,
    };

    // Validate against schema
    const result = TimelineSchema.safeParse(timeline);
    if (!result.success) {
      throw new Error(`Timeline schema invalid: ${JSON.stringify(result.error.issues.slice(0, 3))}`);
    }

    logger.stage('COMPILE', `Timeline valid. ${allCaptions.length} caption cues.`);
    return result.data;
  }
}
