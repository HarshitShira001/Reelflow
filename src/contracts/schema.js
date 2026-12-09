/**
 * ReelFlow — Core Schema Definitions (Zod)
 * All validated at every pipeline stage boundary.
 */
import { z } from 'zod';

// ─── Scene ID ────────────────────────────────────────────────────────────────
export const SceneIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,49}$/, 'Invalid scene ID');
export const EventIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,49}$/, 'Invalid event ID');

// ─── Pronunciation ───────────────────────────────────────────────────────────
export const PronunciationSchema = z.object({
  phrase: z.string().min(1).max(150),
  occurrence: z.number().int().min(1).max(20),
  spokenAs: z.string().min(1).max(150),
});

// ─── Animation Event ─────────────────────────────────────────────────────────
export const AnimationEventSchema = z.object({
  id: EventIdSchema,
  targetId: z.string().min(1).max(80),
  action: z.enum(['reveal', 'emphasize', 'connect', 'compare', 'eliminate', 'found', 'highlight', 'fade', 'move', 'scale']),
  cue: z.object({
    phrase: z.string().min(1).max(150),
    occurrence: z.number().int().min(1).max(20),
    offsetMs: z.number().min(-500).max(500),
  }),
  durationMs: z.number().min(0).max(3000),
});

// ─── Visual Components ────────────────────────────────────────────────────────
export const TitleVisualSchema = z.object({
  component: z.literal('title'),
  version: z.literal(1),
  data: z.object({ labels: z.array(z.string().max(60)).min(1).max(4) }),
});

export const TakeawayVisualSchema = z.object({
  component: z.literal('takeaway'),
  version: z.literal(1),
  data: z.object({ labels: z.array(z.string().max(60)).min(1).max(4) }),
});

export const FlowVisualSchema = z.object({
  component: z.literal('flow'),
  version: z.literal(1),
  data: z.object({
    steps: z.array(z.object({ id: z.string(), label: z.string().max(40) })).min(2).max(6),
    edges: z.array(z.object({ id: z.string(), from: z.string(), to: z.string() })).min(1).max(8),
  }),
});

export const ComparisonVisualSchema = z.object({
  component: z.literal('comparison'),
  version: z.literal(1),
  data: z.object({
    left: z.object({ heading: z.string().max(20), points: z.array(z.string().max(40)).min(1).max(4) }),
    right: z.object({ heading: z.string().max(20), points: z.array(z.string().max(40)).min(1).max(4) }),
  }),
});

export const BinarySearchVisualSchema = z.object({
  component: z.literal('binary-search'),
  version: z.literal(1),
  data: z.object({
    values: z.array(z.number().int().min(0).max(999)).min(3).max(12),
    target: z.number().int(),
    step: z.number().int().min(0),
    mode: z.enum(['setup', 'compare', 'result']),
    low: z.number().int().optional(),
    mid: z.number().int().optional(),
    high: z.number().int().optional(),
    eliminated: z.array(z.number().int()).optional(),
  }),
});

export const DiagramVisualSchema = z.object({
  component: z.literal('diagram'),
  version: z.literal(1),
  data: z.object({
    nodes: z.array(z.object({
      id: z.string(),
      icon: z.string().optional(),
      label: z.string().max(30),
    })).min(1).max(8),
    edges: z.array(z.object({
      id: z.string(),
      from: z.string(),
      to: z.string(),
      label: z.string().max(30).optional(),
    })).max(10),
    layout: z.enum(['horizontal', 'vertical', 'radial', 'grid']).optional(),
  }),
});

export const BarChartVisualSchema = z.object({
  component: z.literal('chart'),
  version: z.literal(1),
  data: z.object({
    kind: z.literal('bar'),
    items: z.array(z.object({
      id: z.string(),
      label: z.string().max(20),
      value: z.number().finite().min(0),
    })).min(2).max(8),
    unit: z.string().max(20).optional(),
    illustrative: z.boolean(),
  }),
});

export const TimelineVisualSchema = z.object({
  component: z.literal('timeline'),
  version: z.literal(1),
  data: z.object({
    items: z.array(z.object({
      id: z.string(),
      label: z.string().max(40),
      description: z.string().max(80).optional(),
    })).min(2).max(8),
    illustrative: z.boolean(),
  }),
});

// ─── Process Scene (cyclic / multi-step with icons) ───────────────────────────
export const ProcessVisualSchema = z.object({
  component: z.literal('process'),
  version: z.literal(1),
  data: z.object({
    steps: z.array(z.object({
      id: z.string(),
      label: z.string().max(30),
      detail: z.string().max(60).optional(),
      icon: z.string().max(4).optional(),   // emoji icon
    })).min(2).max(6),
    cyclic: z.boolean().optional(),         // true = last step arrows back to first
  }),
});

// ─── Stats / Numbers Scene ────────────────────────────────────────────────────
export const StatsVisualSchema = z.object({
  component: z.literal('stats'),
  version: z.literal(1),
  data: z.object({
    items: z.array(z.object({
      id: z.string(),
      value: z.string().max(20),    // "72%", "3x", "₹5L", etc.
      label: z.string().max(40),
      icon: z.string().max(4).optional(),
    })).min(1).max(4),
    illustrative: z.boolean(),
  }),
});

// ─── Concept Callout Scene ────────────────────────────────────────────────────
export const ConceptVisualSchema = z.object({
  component: z.literal('concept'),
  version: z.literal(1),
  data: z.object({
    term: z.string().max(40),
    definition: z.string().max(120),
    analogy: z.string().max(100).optional(),
    bullets: z.array(z.string().max(50)).max(3).optional(),
  }),
});

// ─── Algorithm Dry-Run Scene ──────────────────────────────────────────────────
export const AlgorithmStepSchema = z.object({
  id: z.string(),
  label: z.string().max(40),
  description: z.string().max(120).optional(),
  array: z.array(z.number()).max(16).optional(),
  leftArray: z.array(z.number()).max(16).optional(),
  rightArray: z.array(z.number()).max(16).optional(),
  resultArray: z.array(z.number()).max(16).optional(),
  highlight: z.array(z.number().int()).optional(),
  comparing: z.array(z.number().int()).max(2).optional(),
  swapping: z.array(z.number().int()).max(2).optional(),
  sorted: z.array(z.number().int()).optional(),
  splitAt: z.number().int().optional(),
  action: z.enum(['init', 'split', 'merge', 'compare', 'swap', 'place', 'found', 'complete', 'highlight']).optional(),
});

export const AlgorithmVisualSchema = z.object({
  component: z.literal('algorithm'),
  version: z.literal(1),
  data: z.object({
    algorithmName: z.string().max(60),
    steps: z.array(AlgorithmStepSchema).min(1).max(12),
    currentStep: z.number().int().min(0).optional(),
  }),
});

// ─── Science Diagram Scene ────────────────────────────────────────────────────
export const ScienceDiagramVisualSchema = z.object({
  component: z.literal('science-diagram'),
  version: z.literal(1),
  data: z.object({
    title: z.string().max(60),
    stages: z.array(z.object({
      id: z.string(),
      label: z.string().max(40),
      icon: z.string().max(4).optional(),
      x: z.number().min(0).max(100),
      y: z.number().min(0).max(100),
      description: z.string().max(100).optional(),
    })).min(2).max(8),
    flows: z.array(z.object({
      id: z.string(),
      from: z.string(),
      to: z.string(),
      label: z.string().max(30).optional(),
      animated: z.boolean().optional(),
    })).max(12),
    particles: z.boolean().optional(),
  }),
});

// ─── Cinematic Video Scene ────────────────────────────────────────────────────
export const CinematicVisualSchema = z.object({
  component: z.literal('cinematic'),
  version: z.literal(1),
  data: z.object({
    searchQuery: z.string().max(100),
    headline: z.string().max(80).optional(),
    detail: z.string().max(140).optional(),
    videoUrl: z.string().optional(),
    videoPath: z.string().optional(),
    previewImage: z.string().optional(),
  }),
});

export const VisualSchema = z.discriminatedUnion('component', [
  TitleVisualSchema,
  TakeawayVisualSchema,
  FlowVisualSchema,
  ComparisonVisualSchema,
  BinarySearchVisualSchema,
  AlgorithmVisualSchema,
  ScienceDiagramVisualSchema,
  DiagramVisualSchema,
  BarChartVisualSchema,
  TimelineVisualSchema,
  ProcessVisualSchema,
  StatsVisualSchema,
  ConceptVisualSchema,
  CinematicVisualSchema,
]);

// ─── Scene ───────────────────────────────────────────────────────────────────
export const SceneSchema = z.object({
  id: SceneIdSchema,
  title: z.string().min(1).max(80),
  kicker: z.string().max(40),
  narration: z.string().min(10).max(1400),
  pronunciation: z.array(PronunciationSchema).max(20),
  visual: VisualSchema,
  events: z.array(AnimationEventSchema).max(20),
  sourceIds: z.array(z.string()).max(10),
});

// ─── Plan (Storyboard) ───────────────────────────────────────────────────────
export const PlanSchema = z.object({
  schemaVersion: z.literal(2),
  title: z.string().min(1).max(100),
  audience: z.string().max(200),
  learningObjective: z.string().min(1).max(500),
  language: z.literal('en'),
  voicePreset: z.string().min(1),
  sources: z.array(z.object({
    id: z.string(),
    kind: z.enum(['provided_notes', 'illustrative']),
    text: z.string().max(20000),
  })).max(20),
  scenes: z.array(SceneSchema).min(3).max(12),
});

// ─── Approval ────────────────────────────────────────────────────────────────
export const ApprovalSchema = z.object({
  planHash: z.string().length(64),
  approvedAt: z.string().datetime(),
  approvedBy: z.string(),
  schemaVersion: z.literal(2),
});

// ─── Audio Alignment ─────────────────────────────────────────────────────────
export const WordTimingSchema = z.object({
  word: z.string(),
  start: z.number().finite().min(0),
  end: z.number().finite().min(0),
  type: z.enum(['word', 'spacing', 'punct']).optional(),
});

export const SceneAudioSchema = z.object({
  sceneId: SceneIdSchema,
  audioPath: z.string(),
  durationSeconds: z.number().finite().positive(),
  sha256: z.string().length(64),
  voicePreset: z.string(),
  providerModel: z.string(),
  providerVoiceId: z.string(),
  wordTimings: z.array(WordTimingSchema),
  narrationText: z.string(),
  fingerprint: z.string().length(64),
});

// ─── Timeline ────────────────────────────────────────────────────────────────
export const CaptionCueSchema = z.object({
  id: z.string(),
  sceneId: SceneIdSchema,
  text: z.string(),
  startFrame: z.number().int().min(0),
  endFrame: z.number().int().min(0),
  startSeconds: z.number().min(0),
  endSeconds: z.number().min(0),
});

export const ResolvedEventSchema = z.object({
  eventId: EventIdSchema,
  sceneId: SceneIdSchema,
  targetId: z.string(),
  action: z.string(),
  startFrame: z.number().int().min(0),
  durationFrames: z.number().int().min(0),
});

export const CompiledSceneSchema = z.object({
  sceneId: SceneIdSchema,
  startFrame: z.number().int().min(0),
  endFrame: z.number().int().min(0),
  audioPath: z.string(),
  audioOffsetFrames: z.number().int().min(0),
  durationSeconds: z.number().positive(),
  resolvedEvents: z.array(ResolvedEventSchema),
  captions: z.array(CaptionCueSchema),
});

export const TimelineSchema = z.object({
  schemaVersion: z.literal(1),
  fps: z.literal(30),
  width: z.literal(1080),
  height: z.literal(1920),
  totalFrames: z.number().int().positive(),
  durationSeconds: z.number().positive(),
  planHash: z.string().length(64),
  compilerVersion: z.string(),
  scenes: z.array(CompiledSceneSchema),
  allCaptions: z.array(CaptionCueSchema),
});

// ─── Manifest ────────────────────────────────────────────────────────────────
export const ManifestStageSchema = z.object({
  state: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
  startedAt: z.string().datetime().optional(),
  finishedAt: z.string().datetime().optional(),
  error: z.string().optional(),
  artifactPaths: z.record(z.string()).optional(),
});

export const ManifestSchema = z.object({
  runId: z.string(),
  topic: z.string(),
  voicePreset: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  state: z.enum(['draft', 'awaiting-approval', 'running', 'needs-input', 'failed', 'cancelled', 'ready-for-review', 'approved']),
  stages: z.object({
    plan: ManifestStageSchema,
    speech: ManifestStageSchema,
    compile: ManifestStageSchema,
    render: ManifestStageSchema,
    validate: ManifestStageSchema,
  }),
  planHash: z.string().length(64).optional(),
  outputPath: z.string().optional(),
});

// ─── Voice Config ─────────────────────────────────────────────────────────────
export const VoiceConfigSchema = z.object({
  preset: z.string(),
  provider: z.literal('elevenlabs'),
  model: z.string(),
  voiceId: z.string(),
  settings: z.object({
    stability: z.number().min(0).max(1),
    similarityBoost: z.number().min(0).max(1),
    style: z.number().min(0).max(1).optional(),
    useSpeakerBoost: z.boolean().optional(),
  }),
  label: z.string(),
  accent: z.string(),
  testOnly: z.boolean(),
});

// ─── QA Report ───────────────────────────────────────────────────────────────
export const QAReportSchema = z.object({
  passed: z.boolean(),
  checkedAt: z.string().datetime(),
  validatorVersion: z.string(),
  checks: z.object({
    dimensions: z.boolean(),
    duration: z.boolean(),
    frameRate: z.boolean(),
    videoCodec: z.boolean(),
    audio: z.boolean(),
    captionBounds: z.boolean(),
    layout: z.boolean(),
    integrity: z.boolean(),
    durationInRange: z.boolean(),
  }),
  durationSeconds: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  fps: z.number().optional(),
  videoCodec: z.string().optional(),
  audioCodec: z.string().optional(),
  issues: z.array(z.string()),
});
