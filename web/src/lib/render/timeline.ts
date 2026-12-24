import type { PlanV2, SceneV2 } from "../storyboards.ts";
import { resolvePhraseTiming, type WordTiming } from "./speech.ts";

const FPS = 30;
const WIDTH = 1080;
const HEIGHT = 1920;
const SCENE_HOLD_FRAMES = 12;
const FINAL_HOLD_FRAMES = 45;
const CAPTION_MAX_CHARS_PER_LINE = 38;
const CAPTION_MIN_DURATION_MS = 250;
const COMPILER_VERSION = "2.0.0";

export interface SceneSpeechMetadata {
  sceneId: string;
  audioR2Key?: string;
  audioPath?: string;
  durationSeconds: number;
  wordTimings: WordTiming[];
  fingerprint: string;
  sha256: string;
}

export interface TimelineCaptionCue {
  id: string;
  sceneId: string;
  text: string;
  startFrame: number;
  endFrame: number;
  startSeconds: number;
  endSeconds: number;
}

export interface CompiledTimelineScene {
  sceneId: string;
  startFrame: number;
  endFrame: number;
  audioPath: string;
  audioR2Key?: string;
  audioOffsetFrames: number;
  durationSeconds: number;
  resolvedEvents: Array<{
    eventId: string;
    sceneId: string;
    targetId: string;
    action: string;
    startFrame: number;
    durationFrames: number;
  }>;
  captions: TimelineCaptionCue[];
}

export interface CompiledTimeline {
  schemaVersion: 1;
  fps: 30;
  width: 1080;
  height: 1920;
  totalFrames: number;
  durationSeconds: number;
  planHash: string;
  compilerVersion: string;
  scenes: CompiledTimelineScene[];
  allCaptions: TimelineCaptionCue[];
}

function secondsToFrames(seconds: number): number {
  return Math.ceil(seconds * FPS);
}

function buildCaptions(
  wordTimings: WordTiming[],
  sceneId: string,
  sceneStartFrame: number
): TimelineCaptionCue[] {
  if (!wordTimings || wordTimings.length === 0) return [];

  const minDurS = CAPTION_MIN_DURATION_MS / 1000;
  const captions: TimelineCaptionCue[] = [];
  let currentPhrase = "";
  let phraseStart: number | null = null;
  let captionIdx = 0;

  const flush = (endSeconds: number) => {
    if (!currentPhrase.trim() || phraseStart === null) return;
    if (endSeconds - phraseStart < minDurS) return;

    captions.push({
      id: `${sceneId}-cap-${captionIdx++}`,
      sceneId,
      text: currentPhrase.trim(),
      startFrame: sceneStartFrame + secondsToFrames(phraseStart),
      endFrame: sceneStartFrame + secondsToFrames(endSeconds),
      startSeconds: phraseStart,
      endSeconds,
    });
    currentPhrase = "";
    phraseStart = null;
  };

  for (let i = 0; i < wordTimings.length; i++) {
    const wt = wordTimings[i];
    const word = wt.word || "";
    const isLastWord = i === wordTimings.length - 1;

    if (phraseStart === null) phraseStart = wt.start;
    const candidate = currentPhrase ? `${currentPhrase} ${word}` : word;
    const isPunctBreak = /[.!?,:;]$/.test(word) && candidate.length > CAPTION_MAX_CHARS_PER_LINE * 0.4;
    const isTooLong = candidate.length > CAPTION_MAX_CHARS_PER_LINE;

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

function resolveEvents(
  scene: SceneV2,
  wordTimings: WordTiming[],
  sceneStartFrame: number
): CompiledTimelineScene["resolvedEvents"] {
  if (!Array.isArray(scene.events) || !wordTimings.length) return [];

  return scene.events.map((event) => {
    const timing = resolvePhraseTiming(
      event.cue?.phrase || "",
      wordTimings,
      event.cue?.occurrence || 1
    );
    const triggerSeconds = timing ? Math.max(0, timing.startSeconds + (event.cue?.offsetMs || 0) / 1000) : 0;
    const startFrame = sceneStartFrame + secondsToFrames(triggerSeconds);
    const durationFrames = secondsToFrames((event.durationMs || 400) / 1000);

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

/**
 * Compile storyboard plan + per-scene speech metadata into a frame-accurate timeline.
 */
export function compileTimeline(params: {
  plan: PlanV2;
  sceneAudioList: SceneSpeechMetadata[];
  planHash: string;
}): CompiledTimeline {
  const { plan, sceneAudioList, planHash } = params;
  const audioMap = new Map(sceneAudioList.map((item) => [item.sceneId, item]));

  const compiledScenes: CompiledTimelineScene[] = [];
  const allCaptions: TimelineCaptionCue[] = [];
  let currentFrame = 0;

  for (const scene of plan.scenes) {
    const audio = audioMap.get(scene.id);
    if (!audio) {
      throw new Error(`Missing audio metadata for scene "${scene.id}"`);
    }

    const holdFrames =
      scene.id.includes("takeaway") || scene.id.includes("conclusion")
        ? FINAL_HOLD_FRAMES
        : SCENE_HOLD_FRAMES;

    const audioFrames = secondsToFrames(audio.durationSeconds);
    const sceneTotalFrames = Math.max(1, audioFrames + holdFrames);
    const sceneStartFrame = currentFrame;
    const sceneEndFrame = currentFrame + sceneTotalFrames;

    const captions = buildCaptions(audio.wordTimings, scene.id, sceneStartFrame);
    const resolvedEvents = resolveEvents(scene, audio.wordTimings, sceneStartFrame);

    compiledScenes.push({
      sceneId: scene.id,
      startFrame: sceneStartFrame,
      endFrame: sceneEndFrame,
      audioPath: audio.audioPath || `${scene.id}.mp3`,
      audioR2Key: audio.audioR2Key,
      audioOffsetFrames: 0,
      durationSeconds: audio.durationSeconds + holdFrames / FPS,
      resolvedEvents,
      captions,
    });

    allCaptions.push(...captions);
    currentFrame = sceneEndFrame;
  }

  const totalFrames = Math.max(1, currentFrame);
  return {
    schemaVersion: 1,
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    totalFrames,
    durationSeconds: totalFrames / FPS,
    planHash,
    compilerVersion: COMPILER_VERSION,
    scenes: compiledScenes,
    allCaptions,
  };
}

function wrapCaptionLines(text: string, maxChars = CAPTION_MAX_CHARS_PER_LINE): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const chunks: string[] = [];
  let lineWords: string[] = [];

  for (const w of words) {
    const candidate = [...lineWords, w].join(" ");
    if (candidate.length > maxChars && lineWords.length > 0) {
      chunks.push(lineWords.join(" "));
      lineWords = [w];
    } else {
      lineWords.push(w);
    }
  }
  if (lineWords.length > 0) {
    chunks.push(lineWords.join(" "));
  }
  return chunks;
}

function buildWrappedCuesForSpan(params: {
  sceneId: string;
  cuePrefix: string;
  text: string;
  startFrame: number;
  endFrame: number;
}): TimelineCaptionCue[] {
  const chunks = wrapCaptionLines(params.text);
  if (chunks.length === 0) return [];
  const spanFrames = Math.max(1, params.endFrame - params.startFrame);
  const totalChars = Math.max(1, chunks.reduce((sum, c) => sum + c.length, 0));

  const out: TimelineCaptionCue[] = [];
  let cursorFrame = params.startFrame;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const isLast = i === chunks.length - 1;
    const allocated = isLast
      ? Math.max(1, params.endFrame - cursorFrame)
      : Math.max(1, Math.round((chunk.length / totalChars) * spanFrames));
    const endFrame = isLast
      ? Math.max(cursorFrame + 1, params.endFrame)
      : Math.min(params.endFrame, cursorFrame + allocated);

    out.push({
      id: `${params.cuePrefix}-${i + 1}`,
      sceneId: params.sceneId,
      text: chunk,
      startFrame: cursorFrame,
      endFrame,
      startSeconds: cursorFrame / FPS,
      endSeconds: endFrame / FPS,
    });
    cursorFrame = endFrame;
  }

  return out;
}

/**
 * Apply F16 caption overrides from video.renderSpec onto compiled timeline cues.
 */
export function applyCaptionOverridesToTimeline(
  timeline: CompiledTimeline,
  captionOverrides?: Array<{
    sceneId: string;
    displayText: string;
    sourceStart?: number;
    sourceEnd?: number;
  }>
): CompiledTimeline {
  if (!Array.isArray(captionOverrides) || captionOverrides.length === 0) {
    return timeline;
  }

  type CaptionOverrideItem = {
    sceneId: string;
    displayText: string;
    sourceStart?: number;
    sourceEnd?: number;
  };

  const overrideMap = new Map<string, CaptionOverrideItem[]>();
  for (const ov of captionOverrides) {
    if (!ov?.sceneId || typeof ov.displayText !== "string" || !ov.displayText.trim()) continue;
    const list = overrideMap.get(ov.sceneId) || [];
    list.push({
      sceneId: ov.sceneId,
      displayText: ov.displayText.trim(),
      sourceStart: typeof ov.sourceStart === "number" ? ov.sourceStart : undefined,
      sourceEnd: typeof ov.sourceEnd === "number" ? ov.sourceEnd : undefined,
    });
    overrideMap.set(ov.sceneId, list);
  }
  if (overrideMap.size === 0) return timeline;

  const updatedScenes = timeline.scenes.map((sc) => {
    const list = overrideMap.get(sc.sceneId);
    if (!list || list.length === 0) return sc;

    const existingCues = sc.captions;
    if (existingCues.length === 0) {
      const mergedText = list.map((o) => o.displayText).join(" ");
      return {
        ...sc,
        captions: buildWrappedCuesForSpan({
          sceneId: sc.sceneId,
          cuePrefix: `${sc.sceneId}-ov`,
          text: mergedText,
          startFrame: sc.startFrame,
          endFrame: sc.endFrame,
        }),
      };
    }

    const hasSpans = list.every(
      (o) => typeof o.sourceStart === "number" && typeof o.sourceEnd === "number" && o.sourceEnd > o.sourceStart
    );

    if (!hasSpans) {
      const mergedText = list.map((o) => o.displayText).join(" ");
      const firstFrame = existingCues[0].startFrame;
      const lastFrame = existingCues[existingCues.length - 1].endFrame;
      return {
        ...sc,
        captions: buildWrappedCuesForSpan({
          sceneId: sc.sceneId,
          cuePrefix: `${sc.sceneId}-ov`,
          text: mergedText,
          startFrame: firstFrame,
          endFrame: lastFrame,
        }),
      };
    }

    // Compute normalized character intervals for existing cues so sourceStart/sourceEnd map cleanly
    let totalCueChars = 0;
    const cueRanges = existingCues.map((c, idx) => {
      const startChar = totalCueChars;
      const len = Math.max(1, c.text.length);
      totalCueChars += len + (idx < existingCues.length - 1 ? 1 : 0);
      return { idx, startChar, endChar: startChar + len, cue: c };
    });

    const maxOvEnd = Math.max(...list.map((o) => o.sourceEnd ?? 0), 1);
    const scale = maxOvEnd > totalCueChars ? totalCueChars / maxOvEnd : 1;
    const sortedOverrides = [...list].sort((a, b) => (a.sourceStart ?? 0) - (b.sourceStart ?? 0));

    const replacements: TimelineCaptionCue[] = [];
    let cursorCueIdx = 0;

    for (let ovIdx = 0; ovIdx < sortedOverrides.length; ovIdx++) {
      const ov = sortedOverrides[ovIdx];
      const targetStart = (ov.sourceStart ?? 0) * scale;
      const targetEnd = (ov.sourceEnd ?? 0) * scale;

      const matchedIndices = cueRanges
        .filter((r) => r.idx >= cursorCueIdx)
        .filter((r) => {
          const mid = (r.startChar + r.endChar) / 2;
          return mid >= targetStart && mid <= targetEnd;
        })
        .map((r) => r.idx);

      if (matchedIndices.length === 0) {
        // Fallback: find single cue overlapping closest to targetStart
        const nearest = cueRanges.find((r) => r.idx >= cursorCueIdx && r.endChar >= targetStart);
        if (nearest) {
          matchedIndices.push(nearest.idx);
        }
      }

      if (matchedIndices.length === 0) continue;

      const firstIdx = matchedIndices[0];
      const lastIdx = matchedIndices[matchedIndices.length - 1];

      while (cursorCueIdx < firstIdx) {
        replacements.push(existingCues[cursorCueIdx]);
        cursorCueIdx++;
      }

      replacements.push(
        ...buildWrappedCuesForSpan({
          sceneId: sc.sceneId,
          cuePrefix: `${sc.sceneId}-ov-${ovIdx + 1}`,
          text: ov.displayText,
          startFrame: existingCues[firstIdx].startFrame,
          endFrame: existingCues[lastIdx].endFrame,
        })
      );
      cursorCueIdx = lastIdx + 1;
    }

    while (cursorCueIdx < existingCues.length) {
      replacements.push(existingCues[cursorCueIdx]);
      cursorCueIdx++;
    }

    return {
      ...sc,
      captions: replacements.length > 0 ? replacements : existingCues,
    };
  });

  return {
    ...timeline,
    scenes: updatedScenes,
    allCaptions: updatedScenes.flatMap((sc) => sc.captions),
  };
}
