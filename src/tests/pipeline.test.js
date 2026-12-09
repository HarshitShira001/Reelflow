/**
 * ReelFlow — Prototype Pipeline Unit Tests
 * Validates contracts, schema, timeline compilation, phrase timing, and QA validator helpers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import {
  VOICE_PRESETS,
  DEFAULT_VOICE_PRESET,
  VISUAL_COMPONENTS,
  VIDEO_DEFAULTS,
} from '../contracts/config.js';
import { PlanSchema, TimelineSchema } from '../contracts/schema.js';
import { canonicalHash, topicToSlug, secondsToFrames } from '../utils/utils.js';
import { resolvePhraseTiming } from '../providers/elevenlabs-speech.js';
import { TimelineCompiler } from '../timing/timeline-compiler.js';
import { validateVideo } from '../validation/validator.js';

function createValidPlan() {
  return {
    schemaVersion: 2,
    title: 'Binary Search Explained',
    audience: 'CS learners',
    learningObjective: 'Understand logarithmic halving in sorted arrays.',
    language: 'en',
    voicePreset: DEFAULT_VOICE_PRESET,
    sources: [],
    scenes: [
      {
        id: 'scene-hook',
        title: 'The Hook',
        kicker: 'Why Sorting Matters',
        narration: 'Searching one item at a time is slow, so binary search cuts the list in half.',
        pronunciation: [],
        visual: {
          component: 'title',
          version: 1,
          data: { labels: ['Binary Search', 'Cut in Half'] },
        },
        events: [
          {
            id: 'evt-hook',
            targetId: 'scene-hook',
            action: 'reveal',
            cue: { phrase: 'binary search', occurrence: 1, offsetMs: 0 },
            durationMs: 400,
          },
        ],
        sourceIds: [],
      },
      {
        id: 'scene-algo',
        title: 'Array Dry Run',
        kicker: 'Step by Step',
        narration: 'We inspect the middle index first and compare against the target value.',
        pronunciation: [],
        visual: {
          component: 'algorithm',
          version: 1,
          data: {
            algorithmName: 'Binary Search',
            steps: [
              {
                id: 'step-1',
                label: 'Inspect Mid',
                description: 'Check midpoint element',
                array: [2, 5, 8, 12, 16],
                comparing: [2],
                action: 'compare',
              },
            ],
            currentStep: 0,
          },
        },
        events: [
          {
            id: 'evt-mid',
            targetId: 'step-1',
            action: 'highlight',
            cue: { phrase: 'middle index', occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: 'scene-takeaway',
        title: 'Key Takeaway',
        kicker: 'Summary',
        narration: 'Halving the interval each step gives logarithmic search performance.',
        pronunciation: [],
        visual: {
          component: 'takeaway',
          version: 1,
          data: { labels: ['O(log n) speed', 'Sorted input required'] },
        },
        events: [
          {
            id: 'evt-takeaway',
            targetId: 'scene-takeaway',
            action: 'reveal',
            cue: { phrase: 'Halving the interval', occurrence: 1, offsetMs: 0 },
            durationMs: 400,
          },
        ],
        sourceIds: [],
      },
    ],
  };
}

test('config exposes valid voice presets and visual components', () => {
  assert.ok(VOICE_PRESETS[DEFAULT_VOICE_PRESET]);
  assert.ok(VOICE_PRESETS['indian-english-male'].voiceId.length > 5);
  assert.ok(VOICE_PRESETS['indian-english-female'].voiceId.length > 5);
  for (const comp of ['title', 'algorithm', 'science-diagram', 'cinematic', 'takeaway']) {
    assert.ok(VISUAL_COMPONENTS.has(comp), `Missing component: ${comp}`);
  }
  assert.equal(VIDEO_DEFAULTS.fps, 30);
});

test('canonicalHash is key-order independent and topicToSlug sanitizes text', () => {
  const h1 = canonicalHash({ b: 2, a: { y: 1, x: 0 } });
  const h2 = canonicalHash({ a: { x: 0, y: 1 }, b: 2 });
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);
  assert.equal(topicToSlug('How Binary Search Works?!'), 'how-binary-search-works');
  assert.equal(secondsToFrames(2.5, 30), 75);
});

test('PlanSchema validates multi-scene algorithm plan', () => {
  const plan = createValidPlan();
  const parsed = PlanSchema.safeParse(plan);
  assert.equal(parsed.success, true);
});

test('resolvePhraseTiming matches phrase span in word timings', () => {
  const words = [
    { word: 'We', start: 0.0, end: 0.2 },
    { word: 'inspect', start: 0.25, end: 0.6 },
    { word: 'the', start: 0.65, end: 0.8 },
    { word: 'middle', start: 0.85, end: 1.2 },
    { word: 'index', start: 1.25, end: 1.6 },
  ];
  const match = resolvePhraseTiming('middle index', words, 1);
  assert.deepEqual(match, { startSeconds: 0.85, endSeconds: 1.6 });
  assert.equal(resolvePhraseTiming('nonexistent phrase', words, 1), null);
});

test('TimelineCompiler compiles valid timeline and captions', () => {
  const plan = createValidPlan();
  const audioMap = new Map(
    plan.scenes.map((sc) => {
      const words = sc.narration.split(/\s+/).map((w, idx) => ({
        word: w,
        start: idx * 0.4,
        end: idx * 0.4 + 0.35,
      }));
      return [
        sc.id,
        {
          audioPath: `/tmp/${sc.id}.mp3`,
          durationSeconds: words.length * 0.45,
          wordTimings: words,
          fingerprint: 'f'.repeat(64),
          sha256: 'a'.repeat(64),
        },
      ];
    })
  );

  const compiler = new TimelineCompiler();
  const timeline = compiler.compile(plan, audioMap, 'b'.repeat(64));
  const validated = TimelineSchema.safeParse(timeline);
  assert.equal(validated.success, true);
  assert.equal(timeline.scenes.length, 3);
  assert.ok(timeline.allCaptions.length > 0);
  assert.ok(timeline.totalFrames > 0);
});

test('validateVideo fails cleanly when output file is missing', async () => {
  const missingPath = path.join(os.tmpdir(), `nonexistent-${Date.now()}.mp4`);
  assert.equal(fs.existsSync(missingPath), false);
  const report = await validateVideo(missingPath, { durationSeconds: 60, totalFrames: 1800, scenes: [], allCaptions: [] });
  assert.equal(report.passed, false);
  assert.equal(report.checks.integrity, false);
});
