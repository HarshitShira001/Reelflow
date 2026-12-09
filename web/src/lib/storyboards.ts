import crypto from "node:crypto";
import { Db } from "mongodb";
import { getDb } from "./mongodb";
import { generateId } from "./auth";
import type { ProjectDoc, DraftDoc, DraftView } from "./projects";
import { draftDocToView, computeDraftHash } from "./projects";

// ============================================================================
// Types & Interfaces (API_Design Section 4.2 / DB_Design Section 4)
// ============================================================================

export interface PronunciationV2 {
  phrase: string;
  occurrence: number;
  spokenAs: string;
}

export interface AnimationCueV2 {
  phrase: string;
  occurrence: number;
  offsetMs: number;
}

export interface AnimationEventV2 {
  id: string;
  targetId: string;
  action:
  | "reveal"
  | "emphasize"
  | "connect"
  | "compare"
  | "eliminate"
  | "found"
  | "highlight"
  | "fade"
  | "move"
  | "scale";
  cue: AnimationCueV2;
  durationMs: number;
}

export type VisualData = {
  searchQuery?: string;
  headline?: string;
  title?: string;
  term?: string;
  definition?: string;
  labels?: string[];
  bullets?: string[];
  steps?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
  nodes?: Array<Record<string, unknown>>;
  arrows?: Array<Record<string, unknown>>;
  stages?: Array<Record<string, unknown>>;
  flows?: Array<Record<string, unknown>>;
  edges?: Array<Record<string, unknown>>;
  left?: { heading?: string; points?: string[] };
  right?: { heading?: string; points?: string[] };
  algorithmName?: string;
  currentStep?: number;
  particles?: boolean;
  value?: string | number;
  stat?: string | number;
  label?: string;
  labelSize?: string;
  scale?: number;
  theme?: string;
  layout?: string;
  [key: string]: unknown;
};

export interface VisualV2 {
  component:
  | "title"
  | "takeaway"
  | "flow"
  | "comparison"
  | "binary-search"
  | "algorithm"
  | "science-diagram"
  | "diagram"
  | "chart"
  | "timeline"
  | "process"
  | "stats"
  | "concept"
  | "cinematic";
  version: 1;
  data: VisualData;
}

export interface SceneV2 {
  id: string;
  title: string;
  kicker: string;
  narration: string;
  pronunciation: PronunciationV2[];
  visual: VisualV2;
  events: AnimationEventV2[];
  sourceIds: string[];
}

export interface PlanSourceV2 {
  id: string;
  kind: "provided_notes" | "illustrative";
  text: string;
}

export interface PlanV2 {
  schemaVersion: 2;
  title: string;
  audience: string;
  learningObjective: string;
  language: "en";
  voicePreset: string;
  sources: PlanSourceV2[];
  scenes: SceneV2[];
}

export interface FieldIssue {
  path: string;
  code: string;
  message: string;
}

export interface StoryboardDoc {
  _id: string;
  schemaVersion: 1;
  ownerId: string;
  projectId: string;
  parentId: string | null;
  sourceDraftRevision: number;
  content: PlanV2;
  contentHash: string;
  storyHash: string;
  canonicalizationVersion: 1;
  state: "review_ready" | "approved";
  estimatedDurationSeconds: number;
  changeSummary: string | null;
  changedSceneIds: string[];
  warnings: FieldIssue[];
  plannerConfig: {
    provider: "gemini" | "fallback";
    model: string;
    promptVersion: string;
  };
  createdByJobId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoryboardView {
  id: string;
  projectId: string;
  parentId: string | null;
  sourceDraftRevision: number;
  state: "review_ready" | "approved";
  content: PlanV2;
  contentHash: string;
  storyHash: string;
  estimatedDurationSeconds: number;
  warnings: FieldIssue[];
  changeSummary: string | null;
  changedSceneIds: string[];
  approvalId: string | null;
  createdAt: string;
}

export interface StoryboardSummaryView {
  id: string;
  projectId: string;
  parentId: string | null;
  sourceDraftRevision: number;
  state: "review_ready" | "approved";
  title: string;
  contentHash: string;
  storyHash: string;
  estimatedDurationSeconds: number;
  sceneCount: number;
  warningsCount: number;
  createdAt: string;
}

// ============================================================================
// Hashing & Duration Estimation
// ============================================================================

/**
 * Compute SHA-256 contentHash of the canonical PlanV2 snapshot (API & DB specs).
 */
export function computePlanContentHash(plan: PlanV2): string {
  const canonical = JSON.stringify({
    canonicalizationVersion: 1,
    schemaVersion: plan.schemaVersion,
    title: plan.title,
    audience: plan.audience,
    learningObjective: plan.learningObjective,
    language: plan.language,
    voicePreset: plan.voicePreset,
    sources: plan.sources.map((s) => ({ id: s.id, kind: s.kind, text: s.text })),
    scenes: plan.scenes.map((sc) => ({
      id: sc.id,
      title: sc.title,
      kicker: sc.kicker,
      narration: sc.narration,
      pronunciation: sc.pronunciation,
      visual: {
        component: sc.visual.component,
        version: sc.visual.version,
        data: sc.visual.data,
      },
      events: sc.events.map((e) => ({
        id: e.id,
        targetId: e.targetId,
        action: e.action,
        cue: {
          phrase: e.cue.phrase,
          occurrence: e.cue.occurrence,
          offsetMs: e.cue.offsetMs,
        },
        durationMs: e.durationMs,
      })),
      sourceIds: sc.sourceIds,
    })),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Compute storyHash: spoken text/pronunciation, ordered semantic visual facts,
 * source references, and selected voice. Excludes presentational layout styles.
 */
export function computeStoryHash(plan: PlanV2): string {
  const canonical = JSON.stringify({
    canonicalizationVersion: 1,
    language: plan.language,
    voicePreset: plan.voicePreset,
    scenes: (plan.scenes || []).map((sc) => ({
      id: sc.id,
      narration: sc.narration,
      pronunciation: sc.pronunciation || [],
      component: sc.visual?.component,
      visualSemanticData: sc.visual?.data,
      sourceIds: sc.sourceIds || [],
    })),
    sources: (plan.sources || []).map((s) => ({ id: s.id, kind: s.kind })),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Estimate video duration in seconds based on narration word count.
 * Average speaking pace is ~2.4 to 2.6 words per second.
 */
export function estimatePlanDuration(plan: PlanV2): number {
  let totalWords = 0;
  for (const scene of plan.scenes) {
    const words = scene.narration.trim().split(/\s+/).filter(Boolean).length;
    totalWords += words;
  }
  // Base duration with 0.8s pause between scenes
  const speechSec = Math.round((totalWords / 2.5) + (plan.scenes.length * 0.8));
  // Bound to target explainer range (minimum 60s, maximum 90s, safety clamped 45s-120s)
  return Math.max(45, Math.min(120, speechSec));
}

export function storyboardDocToView(doc: StoryboardDoc): StoryboardView {
  return {
    id: doc._id,
    projectId: doc.projectId,
    parentId: doc.parentId,
    sourceDraftRevision: doc.sourceDraftRevision,
    state: doc.state,
    content: doc.content,
    contentHash: doc.contentHash,
    storyHash: doc.storyHash,
    estimatedDurationSeconds: doc.estimatedDurationSeconds,
    warnings: doc.warnings || [],
    changeSummary: doc.changeSummary,
    changedSceneIds: doc.changedSceneIds || [],
    approvalId: null,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function storyboardDocToSummaryView(doc: StoryboardDoc): StoryboardSummaryView {
  return {
    id: doc._id,
    projectId: doc.projectId,
    parentId: doc.parentId,
    sourceDraftRevision: doc.sourceDraftRevision,
    state: doc.state,
    title: doc.content?.title || "Untitled storyboard",
    contentHash: doc.contentHash,
    storyHash: doc.storyHash,
    estimatedDurationSeconds: doc.estimatedDurationSeconds,
    sceneCount: doc.content?.scenes?.length || 0,
    warningsCount: (doc.warnings || []).length,
    createdAt: doc.createdAt.toISOString(),
  };
}

// ============================================================================
// Validation & Bounded Repair
// ============================================================================

const COMPONENT_ALIASES: Record<string, string> = {
  "science_diagram": "science-diagram",
  "sciencediagram": "science-diagram",
  "science": "science-diagram",
  "cycle": "science-diagram",
  "diagram-flow": "diagram",
  "architecture": "diagram",
  "network": "diagram",
  "graph": "diagram",
  "compare": "comparison",
  "versus": "comparison",
  "vs": "comparison",
  "split": "comparison",
  "two-column": "comparison",
  "stat": "stats",
  "metric": "stats",
  "metrics": "stats",
  "numbers": "stats",
  "kpi": "stats",
  "step": "process",
  "steps": "process",
  "sequence": "process",
  "checklist": "process",
  "definition": "concept",
  "callout": "concept",
  "binary_search": "binary-search",
  "binarysearch": "binary-search",
  "video": "cinematic",
  "clip": "cinematic",
  "footage": "cinematic",
};

function inferComponentFromVisualData(visualData: VisualData): string | null {
  if (
    (Array.isArray(visualData.nodes) && visualData.nodes.length > 0) ||
    (Array.isArray(visualData.stages) && visualData.stages.length > 0) ||
    (Array.isArray(visualData.arrows) && visualData.arrows.length > 0)
  ) {
    return "science-diagram";
  }
  if (
    visualData.left ||
    visualData.right ||
    visualData.leftHeading ||
    visualData.rightHeading ||
    Array.isArray(visualData.leftPoints) ||
    Array.isArray(visualData.rightPoints)
  ) {
    return "comparison";
  }
  if (
    Array.isArray(visualData.stats) && visualData.stats.length > 0 ||
    visualData.value !== undefined ||
    visualData.stat !== undefined ||
    (Array.isArray(visualData.items) && visualData.items.some((it) => it && typeof it === "object" && ("value" in it || "stat" in it)))
  ) {
    return "stats";
  }
  if (visualData.term || visualData.definition || (Array.isArray(visualData.bullets) && visualData.bullets.length > 0)) {
    return "concept";
  }
  if (Array.isArray(visualData.steps) && visualData.steps.length > 0) {
    return "flow";
  }
  return null;
}

function normalizeStepsData(
  rawSteps: unknown,
  narration: string,
  fallbackTitle: string,
  prefix: string
): Array<Record<string, unknown>> {
  if (Array.isArray(rawSteps) && rawSteps.length > 0) {
    return rawSteps.map((rawStep, sIdx) => {
      if (typeof rawStep === "string") {
        return { id: `${prefix}-${sIdx + 1}`, label: rawStep };
      }
      const s = (rawStep && typeof rawStep === "object" ? rawStep : {}) as Record<string, unknown>;
      const id = String(s.id || (s.step !== undefined ? `${prefix}-${s.step}` : `${prefix}-${sIdx + 1}`));
      const label = String(s.label || s.title || s.name || s.heading || s.text || `Step ${sIdx + 1}`);
      const detail = s.detail || s.description || s.subtitle;
      return {
        id,
        label,
        ...(detail ? { detail: String(detail) } : {}),
        ...(s.icon ? { icon: String(s.icon) } : {}),
      };
    });
  }
  const sentences = narration.split(/[.!?]+/).map((s) => s.trim()).filter((s) => s.length > 5);
  if (sentences.length >= 2) {
    return sentences.slice(0, 4).map((s, sIdx) => ({
      id: `${prefix}-${sIdx + 1}`,
      label: s.length > 44 ? `${s.slice(0, 40)}...` : s,
      ...(s.length > 44 ? { detail: s } : {}),
    }));
  }
  return [{ id: `${prefix}-1`, label: fallbackTitle || "Key Step", detail: narration.slice(0, 140) }];
}

const ALLOWED_COMPONENTS = new Set([
  "title",
  "takeaway",
  "flow",
  "comparison",
  "binary-search",
  "algorithm",
  "science-diagram",
  "diagram",
  "chart",
  "timeline",
  "process",
  "stats",
  "concept",
  "cinematic",
]);

const ALLOWED_ACTIONS = new Set([
  "reveal",
  "emphasize",
  "connect",
  "compare",
  "eliminate",
  "found",
  "highlight",
  "fade",
  "move",
  "scale",
]);

/**
 * Perform bounded repair on raw AI generated plan object.
 * Corrects formatting, IDs, missing version numbers, and ensures event cues exist.
 */
export function repairPlan(
  rawInput: unknown,
  context?: { topic?: string; audience?: string; voicePreset?: string }
): PlanV2 {
  if (!rawInput || typeof rawInput !== "object") {
    throw new Error("Invalid plan: expected an object.");
  }
  const raw = rawInput as Record<string, unknown>;

  const title = String(raw.title || context?.topic || "Educational Explainer").slice(0, 100).trim();
  const audience = String(raw.audience || context?.audience || "").slice(0, 200).trim();
  const learningObjective = String(
    raw.learningObjective || `Understand the core principles and mechanisms of ${title}.`
  ).slice(0, 500).trim();
  const voicePreset = String(raw.voicePreset || context?.voicePreset || "indian-english-male");

  let rawScenes = Array.isArray(raw.scenes) ? (raw.scenes as Array<Record<string, unknown>>) : [];
  if (rawScenes.length < 3) {
    // Generate default minimum scenes if AI output too short
    rawScenes = generateFallbackScenes(title) as unknown as Array<Record<string, unknown>>;
  }

  const scenes: SceneV2[] = rawScenes.slice(0, 10).map((sc, idx: number) => {
    let id = String(sc.id || `scene-${idx + 1}`)
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50);
    if (!id || id.length < 2) id = `scene-${idx + 1}`;

    const sceneTitle = String(sc.title || `Scene ${idx + 1}`).slice(0, 80).trim();
    const kicker = String(sc.kicker || "").slice(0, 40).trim();
    let narration = String(sc.narration || "").trim();
    if (narration.length < 10) {
      narration = `Here we examine ${sceneTitle.toLowerCase()} and see how it operates in practice.`;
    }

    // Pronunciation repair
    const rawPron = Array.isArray(sc.pronunciation) ? (sc.pronunciation as Array<Record<string, unknown>>) : [];
    const pronunciation: PronunciationV2[] = rawPron.slice(0, 20).map((p) => ({
      phrase: String(p.phrase || "").slice(0, 150),
      occurrence: Number(p.occurrence) || 1,
      spokenAs: String(p.spokenAs || "").slice(0, 150),
    }));

    // Visual component repair
    const scVisual = (sc.visual && typeof sc.visual === "object" ? sc.visual : {}) as Record<string, unknown>;
    let visualData: VisualData =
      scVisual.data && typeof scVisual.data === "object"
        ? ({ ...(scVisual.data as Record<string, unknown>) } as VisualData)
        : {};

    const rawCompCandidate = String(scVisual.component || scVisual.type || scVisual.kind || sc.component || "")
      .toLowerCase()
      .trim();
    let comp = COMPONENT_ALIASES[rawCompCandidate] || rawCompCandidate;

    const inferredComp = inferComponentFromVisualData(visualData);
    if (!ALLOWED_COMPONENTS.has(comp)) {
      comp = inferredComp || (idx === 0 ? "title" : idx === rawScenes.length - 1 ? "takeaway" : "flow");
    } else if (comp === "flow" && (!Array.isArray(visualData.steps) || visualData.steps.length === 0) && inferredComp && inferredComp !== "flow") {
      // Recover scenes tagged 'flow' without steps when rich diagram/comparison/stats payload is present
      comp = inferredComp;
    }

    const isGenericSceneTitle = /^scene\s*\d+$/i.test(sceneTitle);
    const displayTitle = !isGenericSceneTitle ? sceneTitle : (kicker || title || sceneTitle);

    if (comp === "title") {
      const existingLabels = Array.isArray(visualData.labels)
        ? visualData.labels.map(String).filter((l) => l && !/^scene\s*\d+$/i.test(l.trim()))
        : [];
      if (existingLabels.length === 0) {
        visualData = {
          ...visualData,
          labels: [title || displayTitle, kicker || "Core Concept"].filter(Boolean),
        };
      } else {
        visualData.labels = existingLabels;
      }
    } else if (comp === "takeaway" && (!Array.isArray(visualData.labels) || visualData.labels.length === 0)) {
      visualData = { ...visualData, labels: [kicker || "Key Takeaway", narration.slice(0, 120) || "Essential mechanism learned"] };
    } else if (comp === "cinematic") {
      if (!visualData.searchQuery) {
        visualData.searchQuery = kicker || displayTitle || "nature science cinematic 4k";
      }
      if (!visualData.headline) {
        visualData.headline = kicker || displayTitle;
      }
    } else if (comp === "concept") {
      if (!visualData.term) visualData.term = kicker || displayTitle || "Core Concept";
      if (!visualData.definition) {
        visualData.definition = narration.slice(0, 160) || "Key foundational principle and operational mechanism.";
      }
      if (!Array.isArray(visualData.bullets) || visualData.bullets.length === 0) {
        const sentences = narration.split(/[.!?]+/).map((s: string) => s.trim()).filter((s: string) => s.length > 8);
        visualData.bullets = sentences.length > 0 ? sentences.slice(0, 3) : [kicker || displayTitle, "Accurate grounded model"];
      }
    } else if (comp === "process") {
      visualData.steps = normalizeStepsData(visualData.steps ?? visualData.stages ?? visualData.items, narration, kicker || displayTitle, "step");
    } else if (comp === "stats") {
      const rawStats = Array.isArray(visualData.items) && visualData.items.length > 0
        ? visualData.items
        : Array.isArray(visualData.stats) && visualData.stats.length > 0
          ? (visualData.stats as Array<Record<string, unknown>>)
          : null;
      if (rawStats) {
        visualData.items = rawStats.map((it, sIdx) => ({
          id: String(it.id || `stat-${sIdx + 1}`),
          value: String(it.value ?? it.stat ?? "—"),
          label: String(it.label || it.title || kicker || displayTitle),
          ...(it.subtext || it.description ? { subtext: String(it.subtext || it.description) } : {}),
          ...(it.icon ? { icon: String(it.icon) } : {}),
        }));
      } else if (visualData.value || visualData.stat) {
        visualData.items = [{
          id: "stat-1",
          value: String(visualData.value || visualData.stat),
          label: String(visualData.label || kicker || displayTitle),
        }];
      } else {
        visualData.items = [
          { id: "stat-1", value: "10x", label: kicker || "Efficiency Gain" },
          { id: "stat-2", value: "99%", label: displayTitle || "Factual Grounding" },
        ];
      }
    } else if (comp === "flow") {
      visualData.steps = normalizeStepsData(visualData.steps ?? visualData.stages ?? visualData.items, narration, kicker || displayTitle, "flow");
    } else if (comp === "comparison") {
      const leftHeading = visualData.left?.heading || (typeof visualData.leftHeading === "string" ? visualData.leftHeading : "");
      const leftPoints = Array.isArray(visualData.left?.points) ? visualData.left.points
        : Array.isArray(visualData.leftPoints) ? visualData.leftPoints.map(String) : [];
      const rightHeading = visualData.right?.heading || (typeof visualData.rightHeading === "string" ? visualData.rightHeading : "");
      const rightPoints = Array.isArray(visualData.right?.points) ? visualData.right.points
        : Array.isArray(visualData.rightPoints) ? visualData.rightPoints.map(String) : [];

      if (!leftHeading && !rightHeading && leftPoints.length === 0 && rightPoints.length === 0) {
        visualData.left = {
          heading: "Standard Approach",
          points: ["Static Context", "Higher Error Probability", "Memory Constraints"],
        };
        visualData.right = {
          heading: kicker || displayTitle || "Optimized Method",
          points: ["Dynamic Live Retrieval", "Source-Grounded Facts", "Verifiable References"],
        };
      } else {
        visualData.left = {
          heading: leftHeading || "Option A",
          points: leftPoints.length > 0 ? leftPoints : [narration.slice(0, 90)],
        };
        visualData.right = {
          heading: rightHeading || kicker || "Option B",
          points: rightPoints.length > 0 ? rightPoints : [narration.slice(0, 90)],
        };
      }
    }

    // Add searchQuery fallback for all components
    if (!visualData.searchQuery) {
      const searchFallbacks: Record<string, string> = {
        'title': `${kicker || sceneTitle || 'abstract'} cinematic dark`,
        'takeaway': 'light particles abstract dark bokeh',
        'concept': `${kicker || sceneTitle || 'concept'} visual abstract`,
        'process': `${kicker || sceneTitle || 'process'} steps sequence`,
        'stats': `${kicker || sceneTitle || 'data'} numbers visualization`,
        'flow': `${kicker || sceneTitle || 'flow'} diagram sequence`,
        'comparison': `${kicker || sceneTitle || 'comparison'} versus split`,
        'diagram': `${kicker || sceneTitle || 'network'} connection nodes abstract`,
        'chart': `${kicker || sceneTitle || 'data'} chart analytics`,
        'timeline': `${kicker || sceneTitle || 'history'} progression`,
        'binary-search': 'code programming algorithm dark terminal',
        'algorithm': 'code programming algorithm dark terminal screen',
        'science-diagram': 'nature science process blue abstract',
      };
      visualData.searchQuery = searchFallbacks[comp] || `${kicker || sceneTitle || 'abstract'} 4k`;
    }

    // Repair algorithm scenes
    if (comp === "algorithm") {
      if (!visualData.algorithmName) visualData.algorithmName = sceneTitle;
      if (!Array.isArray(visualData.steps) || visualData.steps.length === 0) {
        visualData.steps = [{ id: 'step-1', label: 'Start', action: 'init', array: [] }];
      }
      visualData.steps = visualData.steps.map((s: Record<string, unknown>, si: number) => ({
        id: String(s.id || `step-${si + 1}`),
        label: String(s.label || `Step ${si + 1}`),
        action: String(s.action || "init"),
        ...(s.description ? { description: s.description } : {}),
        ...(Array.isArray(s.array) ? { array: s.array } : {}),
        ...(Array.isArray(s.leftArray) ? { leftArray: s.leftArray } : {}),
        ...(Array.isArray(s.rightArray) ? { rightArray: s.rightArray } : {}),
        ...(Array.isArray(s.resultArray) ? { resultArray: s.resultArray } : {}),
        ...(Array.isArray(s.highlight) ? { highlight: s.highlight } : {}),
        ...(Array.isArray(s.comparing) ? { comparing: s.comparing } : {}),
        ...(Array.isArray(s.swapping) ? { swapping: s.swapping } : {}),
        ...(Array.isArray(s.sorted) ? { sorted: s.sorted } : {}),
        ...(s.splitAt !== undefined ? { splitAt: s.splitAt } : {}),
      }));
      if (visualData.currentStep === undefined) visualData.currentStep = 0;
    }

    // Repair science-diagram scenes (supports both stages/flows and nodes/arrows)
    if (comp === "science-diagram") {
      if (!visualData.title) visualData.title = kicker || sceneTitle;
      if (Array.isArray(visualData.nodes) && visualData.nodes.length > 0) {
        visualData.nodes = visualData.nodes.map((n: Record<string, unknown>, ni: number) => ({
          id: String(n.id || `n${ni + 1}`),
          label: String(n.label || `Stage ${ni + 1}`),
          x: typeof n.x === "number" ? Math.min(90, Math.max(5, n.x)) : (15 + ni * 25),
          y: typeof n.y === "number" ? Math.min(90, Math.max(5, n.y)) : 50,
          ...(n.icon ? { icon: String(n.icon) } : {}),
          ...(n.description ? { description: String(n.description) } : {}),
        }));
        if (!Array.isArray(visualData.arrows)) visualData.arrows = [];
      } else {
        if (!Array.isArray(visualData.stages) || visualData.stages.length === 0) {
          visualData.stages = [
            { id: "s1", label: "Start", x: 20, y: 50 },
            { id: "s2", label: "End", x: 80, y: 50 },
          ];
        }
        visualData.stages = visualData.stages.map((s: Record<string, unknown>, si: number) => ({
          id: String(s.id || `s${si + 1}`),
          label: String(s.label || `Stage ${si + 1}`),
          x: typeof s.x === "number" ? Math.min(90, Math.max(5, s.x)) : (10 + si * 20),
          y: typeof s.y === "number" ? Math.min(90, Math.max(5, s.y)) : 50,
          ...(s.icon ? { icon: String(s.icon) } : {}),
          ...(s.description ? { description: String(s.description) } : {}),
        }));
        if (!Array.isArray(visualData.flows)) visualData.flows = [];
      }
      if (visualData.particles === undefined) visualData.particles = true;
    }

    const visual: VisualV2 = {
      component: comp as VisualV2["component"],
      version: 1,
      data: visualData,
    };

    // Events repair
    const rawEvents = Array.isArray(sc.events) ? (sc.events as Array<Record<string, unknown>>) : [];
    const events: AnimationEventV2[] = [];

    for (let eIdx = 0; eIdx < Math.min(rawEvents.length, 20); eIdx++) {
      const evt = rawEvents[eIdx];
      const evtCue = (evt.cue && typeof evt.cue === "object" ? evt.cue : {}) as Record<string, unknown>;
      let eId = String(evt.id || `evt-${idx + 1}-${eIdx + 1}`)
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .slice(0, 50);
      if (!eId) eId = `evt-${idx + 1}-${eIdx + 1}`;

      const targetId = String(evt.targetId || "main-visual").slice(0, 80);
      let action = String(evt.action || "reveal").toLowerCase();
      if (!ALLOWED_ACTIONS.has(action)) action = "reveal";

      const phrase = String(evtCue.phrase || "").slice(0, 150);
      const offsetMs = Math.max(-500, Math.min(500, Number(evtCue.offsetMs) || 0));
      const durationMs = Math.max(0, Math.min(3000, Number(evt.durationMs) || 500));

      // Cue phrase must appear in narration
      if (phrase && narration.toLowerCase().includes(phrase.toLowerCase())) {
        events.push({
          id: eId,
          targetId,
          action: action as AnimationEventV2["action"],
          cue: {
            phrase,
            occurrence: Number(evtCue.occurrence) || 1,
            offsetMs,
          },
          durationMs,
        });
      }
    }

    const sourceIds = Array.isArray(sc.sourceIds)
      ? sc.sourceIds.slice(0, 10).map((s: unknown) => String(s))
      : [];

    return {
      id,
      title: sceneTitle,
      kicker,
      narration,
      pronunciation,
      visual,
      events,
      sourceIds,
    };
  });

  const sources: PlanSourceV2[] = Array.isArray(raw.sources)
    ? raw.sources.slice(0, 20).map((s: Record<string, unknown>, idx: number) => ({
      id: String(s.id || `src-${idx + 1}`),
      kind: s.kind === "provided_notes" ? "provided_notes" : "illustrative",
      text: String(s.text || "").slice(0, 20000),
    }))
    : [];

  return {
    schemaVersion: 2,
    title,
    audience,
    learningObjective,
    language: "en",
    voicePreset,
    sources,
    scenes,
  };
}

/**
 * Validate a PlanV2 against complete schema contract and semantic boundaries.
 */
export function validatePlanV2(plan: PlanV2): {
  valid: boolean;
  issues: FieldIssue[];
  warnings: FieldIssue[];
} {
  const issues: FieldIssue[] = [];
  const warnings: FieldIssue[] = [];

  if (plan.schemaVersion !== 2) {
    issues.push({ path: "schemaVersion", code: "INVALID_VERSION", message: "schemaVersion must be 2." });
  }

  if (!plan.title || [...plan.title].length < 1 || [...plan.title].length > 100) {
    issues.push({ path: "title", code: "INVALID_LENGTH", message: "title must be 1–100 characters." });
  }

  if ([...plan.audience].length > 200) {
    issues.push({ path: "audience", code: "INVALID_LENGTH", message: "audience must be 200 characters or fewer." });
  }

  if (!plan.learningObjective || [...plan.learningObjective].length < 1 || [...plan.learningObjective].length > 500) {
    issues.push({ path: "learningObjective", code: "INVALID_LENGTH", message: "learningObjective must be 1–500 characters." });
  }

  if (plan.language !== "en") {
    issues.push({ path: "language", code: "UNSUPPORTED_LANGUAGE", message: "Only English ('en') is supported in V1." });
  }

  if (!plan.scenes || !Array.isArray(plan.scenes) || plan.scenes.length < 3 || plan.scenes.length > 10) {
    issues.push({ path: "scenes", code: "SCENE_COUNT_OUT_OF_BOUNDS", message: "A storyboard must contain 3–10 scenes." });
  } else {
    const sceneIds = new Set<string>();

    plan.scenes.forEach((sc, sIdx) => {
      const pfx = `scenes[${sIdx}]`;

      if (!sc.id || !/^[a-z][a-z0-9-]{0,49}$/.test(sc.id)) {
        issues.push({ path: `${pfx}.id`, code: "INVALID_ID", message: "Scene ID must match ^[a-z][a-z0-9-]{0,49}$." });
      } else if (sceneIds.has(sc.id)) {
        issues.push({ path: `${pfx}.id`, code: "DUPLICATE_ID", message: `Duplicate scene ID: ${sc.id}` });
      } else {
        sceneIds.add(sc.id);
      }

      if (!sc.title || [...sc.title].length < 1 || [...sc.title].length > 80) {
        issues.push({ path: `${pfx}.title`, code: "INVALID_LENGTH", message: "Scene title must be 1–80 characters." });
      }

      if ([...sc.kicker].length > 40) {
        issues.push({ path: `${pfx}.kicker`, code: "INVALID_LENGTH", message: "Scene kicker must be 40 characters or fewer." });
      }

      const narLen = [...sc.narration].length;
      if (narLen < 10 || narLen > 1400) {
        issues.push({ path: `${pfx}.narration`, code: "INVALID_LENGTH", message: "Narration must be 10–1400 characters." });
      } else if (narLen < 20) {
        warnings.push({ path: `${pfx}.narration`, code: "NARRATION_SHORT", message: "Narration under 20 chars requires approval attention." });
      }

      if (!sc.visual || !ALLOWED_COMPONENTS.has(sc.visual.component)) {
        issues.push({ path: `${pfx}.visual.component`, code: "INVALID_COMPONENT", message: `Unsupported visual component: ${sc.visual?.component}` });
      }

      if (sc.visual?.version !== 1) {
        issues.push({ path: `${pfx}.visual.version`, code: "INVALID_VERSION", message: "visual.version must be 1." });
      }

      // Check event cues resolve to substrings of narration
      if (Array.isArray(sc.events)) {
        const eventIds = new Set<string>();
        sc.events.forEach((evt, eIdx) => {
          const ePfx = `${pfx}.events[${eIdx}]`;
          if (!evt.id || !/^[a-z][a-z0-9-]{0,49}$/.test(evt.id)) {
            issues.push({ path: `${ePfx}.id`, code: "INVALID_ID", message: "Event ID must match ^[a-z][a-z0-9-]{0,49}$." });
          } else if (eventIds.has(evt.id)) {
            issues.push({ path: `${ePfx}.id`, code: "DUPLICATE_ID", message: `Duplicate event ID in scene: ${evt.id}` });
          } else {
            eventIds.add(evt.id);
          }

          if (evt.cue?.phrase && !sc.narration.toLowerCase().includes(evt.cue.phrase.toLowerCase())) {
            issues.push({ path: `${ePfx}.cue.phrase`, code: "CUE_NOT_RESOLVED", message: `Cue phrase "${evt.cue.phrase}" does not appear in narration.` });
          }
        });
      }
    });
  }

  return {
    valid: issues.length === 0,
    issues,
    warnings,
  };
}

// ============================================================================
// Fallback Generator (Dynamic 6-7 Scenes, 60s-90s, Diagrams + Images)
// ============================================================================

function generateFallbackScenes(topic: string): SceneV2[] {
  const lower = topic.toLowerCase();
  const isNewtonOrPhysics = lower.includes("newton") || lower.includes("force") || lower.includes("motion") || lower.includes("gravity") || lower.includes("physics");
  const isBinarySearch = lower.includes("binary search");

  if (isNewtonOrPhysics) {
    return [
      {
        id: "scene-1-hook",
        title: "Action and Reaction in Motion",
        kicker: "Physical Forces",
        narration: `Have you ever wondered why a rocket surges skyward into space? The answer lies in the fundamental law that whenever any object exerts a force, nature pushes back instantly.`,
        pronunciation: [],
        visual: {
          component: "cinematic",
          version: 1,
          data: {
            searchQuery: "rocket launch night fire space propulsion physics",
            headline: "Forces Never Exist Alone",
          },
        },
        events: [
          {
            id: "evt-1-reveal",
            targetId: "headline",
            action: "reveal",
            cue: { phrase: "rocket surges skyward", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-2-concept",
        title: "The Law of Reciprocal Force",
        kicker: "Core Definition",
        narration: `For every action force exerted on a body, there is an equal and opposite reaction force pushing directly backward with the exact same magnitude.`,
        pronunciation: [],
        visual: {
          component: "concept",
          version: 1,
          data: {
            searchQuery: "mechanics physics laboratory motion experiment",
            term: "Newton's Third Law",
            definition: "Forces always occur in matched pairs: equal in magnitude, opposite in direction, acting on different bodies.",
            bullets: [
              "Action force acts on Object B",
              "Reaction force acts on Object A",
              "Occur simultaneously in time",
            ],
          },
        },
        events: [
          {
            id: "evt-2-reveal",
            targetId: "term",
            action: "reveal",
            cue: { phrase: "equal and opposite reaction", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-3-diagram",
        title: "Directional Interaction Diagram",
        kicker: "Vector Mechanics",
        narration: `Look at the interaction vectors: when exhaust gases push downward with immense force, the escaping mass produces an upward thrust vector propelling the vehicle forward.`,
        pronunciation: [],
        visual: {
          component: "science-diagram",
          version: 1,
          data: {
            searchQuery: "rocket engine thrust vector propulsion aerospace",
            title: "Interaction Vector Diagram",
            nodes: [
              { id: "node-fuel", label: "Combustion Chamber", icon: "cpu", x: 20, y: 35, description: "Gas expands violently under extreme pressure" },
              { id: "node-exhaust", label: "Exhaust Downward", icon: "cloud", x: 50, y: 70, description: "Action force pushes gas out nozzle" },
              { id: "node-thrust", label: "Upward Thrust", icon: "check", x: 80, y: 35, description: "Reaction force accelerates rocket up" },
            ],
            arrows: [
              { id: "arr-1", from: "node-fuel", to: "node-exhaust", label: "Action: F(gas)" },
              { id: "arr-2", from: "node-fuel", to: "node-thrust", label: "Reaction: F(rocket)" },
            ],
          },
        },
        events: [
          {
            id: "evt-3-reveal",
            targetId: "node-thrust",
            action: "highlight",
            cue: { phrase: "upward thrust vector", occurrence: 1, offsetMs: 0 },
            durationMs: 600,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-4-flow",
        title: "Step-by-Step Momentum Transfer",
        kicker: "Information Flow",
        narration: `The transfer follows three clear stages. First, high pressure creates momentum in one direction. Next, momentum conservation demands compensation. Finally, the opposing body accelerates away.`,
        pronunciation: [],
        visual: {
          component: "flow",
          version: 1,
          data: {
            searchQuery: "skater ice propulsion swimming sports physics",
            steps: [
              { id: "step-1", label: "1. Internal Force Generated" },
              { id: "step-2", label: "2. Conservation of Momentum" },
              { id: "step-3", label: "3. Reciprocal Acceleration" },
            ],
            edges: [
              { id: "edge-1", from: "step-1", to: "step-2" },
              { id: "edge-2", from: "step-2", to: "step-3" },
            ],
          },
        },
        events: [
          {
            id: "evt-4-reveal",
            targetId: "step-2",
            action: "reveal",
            cue: { phrase: "momentum conservation demands", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-5-compare",
        title: "Action Force vs Reaction Force",
        kicker: "Direct Comparison",
        narration: `Never confuse action with reaction. While the magnitudes are identical, they act on entirely distinct bodies, which is why these opposing forces do not cancel each other out.`,
        pronunciation: [],
        visual: {
          component: "comparison",
          version: 1,
          data: {
            searchQuery: "rowing boat oars water propulsion physics",
            left: {
              heading: "Action Force",
              points: [
                "Exerted by body A onto body B",
                "Pushes water backwards with oar",
                "Cause of water displacement",
              ],
            },
            right: {
              heading: "Reaction Force",
              points: [
                "Exerted by body B onto body A",
                "Pushes boat forwards across lake",
                "Causes vessel acceleration",
              ],
            },
          },
        },
        events: [
          {
            id: "evt-5-compare",
            targetId: "comparison",
            action: "compare",
            cue: { phrase: "opposing forces do not cancel", occurrence: 1, offsetMs: 0 },
            durationMs: 600,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-6-stats",
        title: "The Mathematical Identity",
        kicker: "Formula & Ratios",
        narration: `Mathematically, Force one equals negative Force two. Because mass times acceleration is equal on both sides, a lighter mass always experiences much greater acceleration.`,
        pronunciation: [],
        visual: {
          component: "stats",
          version: 1,
          data: {
            searchQuery: "chalkboard physics mathematics equations blackboard",
            items: [
              { id: "stat-1", value: "F₁ = -F₂", label: "Equal & Opposite Vector" },
              { id: "stat-2", value: "Δp = 0", label: "Zero Net Momentum Change" },
              { id: "stat-3", value: "a ∝ 1/m", label: "Inverse Mass Acceleration" },
            ],
          },
        },
        events: [
          {
            id: "evt-6-reveal",
            targetId: "stat-1",
            action: "reveal",
            cue: { phrase: "Force one equals negative", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-7-takeaway",
        title: "Mastering the Principle",
        kicker: "Core Takeaway",
        narration: `From walking on sidewalks to navigating deep space, every single movement in the universe relies on this reciprocal partnership of forces working in harmony.`,
        pronunciation: [],
        visual: {
          component: "takeaway",
          version: 1,
          data: {
            searchQuery: "earth atmosphere night orbit space exploration",
            labels: [
              "Forces always occur in matched pairs",
              "Action and reaction act on separate bodies",
              "Universal foundation for all motion",
            ],
          },
        },
        events: [
          {
            id: "evt-7-reveal",
            targetId: "takeaway",
            action: "reveal",
            cue: { phrase: "reciprocal partnership of forces", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
    ];
  }

  if (isBinarySearch) {
    return [
      {
        id: "scene-1-hook",
        title: "The Problem with Linear Search",
        kicker: "Algorithm Challenge",
        narration: "Searching through ten million items one by one takes ten million steps. But when your data is properly sorted, a clever strategy solves it in under twenty-four comparisons.",
        pronunciation: [],
        visual: {
          component: "cinematic",
          version: 1,
          data: {
            searchQuery: "server datacenter computing binary code blue",
            headline: "Linear vs Logarithmic Speed",
          },
        },
        events: [
          {
            id: "evt-1-reveal",
            targetId: "headline",
            action: "reveal",
            cue: { phrase: "Searching through ten million", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-2-concept",
        title: "The Divide and Conquer Principle",
        kicker: "Foundational Idea",
        narration: "Binary search works by repeatedly halving the search space. Each single decision discards fifty percent of all remaining possibilities immediately.",
        pronunciation: [],
        visual: {
          component: "concept",
          version: 1,
          data: {
            searchQuery: "abstract data array numbers computer science",
            term: "Binary Search",
            definition: "An efficient algorithm for finding an item from a sorted list by repeatedly dividing the search interval in half.",
            bullets: [
              "Requires strictly sorted order",
              "Inspects middle element at each step",
              "Eliminates half the data every check",
            ],
          },
        },
        events: [
          {
            id: "evt-2-reveal",
            targetId: "term",
            action: "reveal",
            cue: { phrase: "repeating halving the search", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-3-diagram",
        title: "Search Tree Architecture",
        kicker: "Decision Tree",
        narration: "Visualizing the process as a balanced tree reveals why it is so fast: each node splits into left and right subtrees with equal depth.",
        pronunciation: [],
        visual: {
          component: "science-diagram",
          version: 1,
          data: {
            searchQuery: "network tree graph computer architecture diagram",
            title: "Decision Tree Structure",
            nodes: [
              { id: "root", label: "Midpoint [50]", icon: "search", x: 50, y: 25, description: "Compare target with middle" },
              { id: "left", label: "Left Half [<50]", icon: "check", x: 25, y: 70, description: "Target smaller: search here" },
              { id: "right", label: "Right Half [>50]", icon: "check", x: 75, y: 70, description: "Target larger: search here" },
            ],
            arrows: [
              { id: "arr-1", from: "root", to: "left", label: "if target < mid" },
              { id: "arr-2", from: "root", to: "right", label: "if target > mid" },
            ],
          },
        },
        events: [
          {
            id: "evt-3-reveal",
            targetId: "root",
            action: "reveal",
            cue: { phrase: "balanced tree reveals", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-4-flow",
        title: "Algorithmic Step Progression",
        kicker: "Execution Flow",
        narration: "The execution loop calculates middle index, tests for equality, updates the low or high pointer, and repeats until the value is found.",
        pronunciation: [],
        visual: {
          component: "flow",
          version: 1,
          data: {
            searchQuery: "code terminal software development engineer",
            steps: [
              { id: "s1", label: "Compute Mid = (Low + High) / 2" },
              { id: "s2", label: "Compare Target with Array[Mid]" },
              { id: "s3", label: "Shift Bound: Low = Mid+1 or High = Mid-1" },
            ],
            edges: [
              { id: "e1", from: "s1", to: "s2" },
              { id: "e2", from: "s2", to: "s3" },
            ],
          },
        },
        events: [
          {
            id: "evt-4-reveal",
            targetId: "s2",
            action: "reveal",
            cue: { phrase: "tests for equality", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-5-stats",
        title: "Logarithmic Scaling Metrics",
        kicker: "Performance Benchmark",
        narration: "Notice how logarithmic scaling dwarfs linear time. For four billion items, linear search needs four billion steps, while binary search takes only thirty-two.",
        pronunciation: [],
        visual: {
          component: "stats",
          version: 1,
          data: {
            searchQuery: "server analytics performance benchmark metrics",
            items: [
              { id: "st-1", value: "O(log n)", label: "Time Complexity" },
              { id: "st-2", value: "32 Steps", label: "Worst Case for 4B Items" },
              { id: "st-3", value: "O(1)", label: "Auxiliary Space" },
            ],
          },
        },
        events: [
          {
            id: "evt-5-reveal",
            targetId: "st-2",
            action: "reveal",
            cue: { phrase: "only thirty-two", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
      {
        id: "scene-6-takeaway",
        title: "The Core Takeaway",
        kicker: "Summary",
        narration: "Binary search demonstrates the power of structured data: by sorting once, every subsequent inquiry transforms an impossible search into an instant calculation.",
        pronunciation: [],
        visual: {
          component: "takeaway",
          version: 1,
          data: {
            searchQuery: "technology futuristic digital matrix light",
            labels: [
              "Always sort before searching",
              "Each step eliminates half the space",
              "Scales effortlessly to billions of items",
            ],
          },
        },
        events: [
          {
            id: "evt-6-reveal",
            targetId: "takeaway",
            action: "reveal",
            cue: { phrase: "impossible search into an instant", occurrence: 1, offsetMs: 0 },
            durationMs: 500,
          },
        ],
        sourceIds: [],
      },
    ];
  }

  // Dynamic General Explainer: 6-7 Scenes, 60s to 90s, diagrams, flows, images
  return [
    {
      id: "scene-1-hook",
      title: topic.slice(0, 50),
      kicker: "Visual Overview",
      narration: `Understanding ${topic.toLowerCase()} begins with one core insight that transforms how we comprehend complex systems operating in our world every day.`,
      pronunciation: [],
      visual: {
        component: "cinematic",
        version: 1,
        data: {
          searchQuery: `${topic} technology science nature concept`,
          headline: topic.slice(0, 36),
        },
      },
      events: [
        {
          id: "evt-1-reveal",
          targetId: "headline",
          action: "reveal",
          cue: { phrase: "core insight that transforms", occurrence: 1, offsetMs: 0 },
          durationMs: 500,
        },
      ],
      sourceIds: [],
    },
    {
      id: "scene-2-concept",
      title: "Core Mechanism & Definition",
      kicker: "Foundation",
      narration: `At its foundation, ${topic.toLowerCase()} is governed by structured rules that ensure predictable inputs produce stable and verifiable outcomes across the entire cycle.`,
      pronunciation: [],
      visual: {
        component: "concept",
        version: 1,
        data: {
          searchQuery: `${topic} concept blueprint scientific research`,
          term: topic.slice(0, 30),
          definition: `The underlying principle and architectural mechanism explaining how ${topic.toLowerCase()} functions in practice.`,
          bullets: [
            "Clear structural boundaries",
            "Grounded transformation logic",
            "Predictable, reproducible output",
          ],
        },
      },
      events: [
        {
          id: "evt-2-reveal",
          targetId: "term",
          action: "reveal",
          cue: { phrase: "governed by structured rules", occurrence: 1, offsetMs: 0 },
          durationMs: 500,
        },
      ],
      sourceIds: [],
    },
    {
      id: "scene-3-diagram",
      title: "System Architecture & Flow",
      kicker: "Connected System",
      narration: `Notice how the core elements communicate: the upstream components feed clean state directly into the processing engine, which distributes the output efficiently.`,
      pronunciation: [],
      visual: {
        component: "science-diagram",
        version: 1,
        data: {
          searchQuery: `${topic} flow diagram system architecture`,
          title: "System Architecture",
          nodes: [
            { id: "n1", label: "1. Primary Input", icon: "user", x: 20, y: 50, description: "Raw signal or requirement" },
            { id: "n2", label: "2. Core Engine", icon: "cpu", x: 50, y: 50, description: "Transformation & analysis" },
            { id: "n3", label: "3. Verified Result", icon: "check", x: 80, y: 50, description: "Actionable final state" },
          ],
          arrows: [
            { id: "a1", from: "n1", to: "n2", label: "Transfer" },
            { id: "a2", from: "n2", to: "n3", label: "Synthesis" },
          ],
        },
      },
      events: [
        {
          id: "evt-3-reveal",
          targetId: "n2",
          action: "reveal",
          cue: { phrase: "core elements communicate", occurrence: 1, offsetMs: 0 },
          durationMs: 500,
        },
      ],
      sourceIds: [],
    },
    {
      id: "scene-4-flow",
      title: "Step-by-Step Execution Sequence",
      kicker: "Information Flow",
      narration: `The sequence advances through three sequential stages. First, information is captured. Next, internal logic processes each constraint. Finally, the target is achieved.`,
      pronunciation: [],
      visual: {
        component: "flow",
        version: 1,
        data: {
          searchQuery: `${topic} workflow technology process`,
          steps: [
            { id: "f1", label: "Stage 1: Capture & Validate" },
            { id: "f2", label: "Stage 2: Process & Transform" },
            { id: "f3", label: "Stage 3: Deliver & Reinforce" },
          ],
          edges: [
            { id: "fe1", from: "f1", to: "f2" },
            { id: "fe2", from: "f2", to: "f3" },
          ],
        },
      },
      events: [
        {
          id: "evt-4-reveal",
          targetId: "f2",
          action: "reveal",
          cue: { phrase: "internal logic processes", occurrence: 1, offsetMs: 0 },
          durationMs: 500,
        },
      ],
      sourceIds: [],
    },
    {
      id: "scene-5-compare",
      title: "Traditional Model vs Modern Approach",
      kicker: "Comparative View",
      narration: `Comparing the traditional approach with modern methods reveals dramatic improvements in efficiency, accuracy, and operational reliability across every stage.`,
      pronunciation: [],
      visual: {
        component: "comparison",
        version: 1,
        data: {
          searchQuery: `${topic} innovation technology contrast`,
          left: {
            heading: "Conventional Way",
            points: [
              "High latency and manual overhead",
              "Prone to error and drift",
              "Difficult to scale reliably",
            ],
          },
          right: {
            heading: "Optimized Mechanism",
            points: [
              "Automated and deterministic",
              "Real-time feedback loops",
              "Consistently scalable output",
            ],
          },
        },
      },
      events: [
        {
          id: "evt-5-reveal",
          targetId: "comparison",
          action: "compare",
          cue: { phrase: "dramatic improvements in efficiency", occurrence: 1, offsetMs: 0 },
          durationMs: 500,
        },
      ],
      sourceIds: [],
    },
    {
      id: "scene-6-stats",
      title: "Quantitative Impact & Metrics",
      kicker: "Key Numbers",
      narration: `The numbers reflect the tangible impact: tenfold increase in speed, ninety-nine percent consistency, and a foundation built for long-term reliability.`,
      pronunciation: [],
      visual: {
        component: "stats",
        version: 1,
        data: {
          searchQuery: `${topic} statistics growth chart data`,
          items: [
            { id: "st-1", value: "10x", label: "Operational Speed" },
            { id: "st-2", value: "99.4%", label: "Consistent Fidelity" },
            { id: "st-3", value: "0ms", label: "Redundant Overhead" },
          ],
        },
      },
      events: [
        {
          id: "evt-6-reveal",
          targetId: "st-1",
          action: "reveal",
          cue: { phrase: "tenfold increase in speed", occurrence: 1, offsetMs: 0 },
          durationMs: 500,
        },
      ],
      sourceIds: [],
    },
    {
      id: "scene-7-takeaway",
      title: "Essential Understanding",
      kicker: "Core Takeaway",
      narration: `Mastering ${topic.toLowerCase()} equips you with the mental model to understand, predict, and innovate across both theoretical foundations and real-world applications.`,
      pronunciation: [],
      visual: {
        component: "takeaway",
        version: 1,
        data: {
          searchQuery: `${topic} success achievement learning horizon`,
          labels: [
            "Clear foundational understanding",
            "Predictable and verifiable flows",
            "Direct real-world applications",
          ],
        },
      },
      events: [
        {
          id: "evt-7-reveal",
          targetId: "takeaway",
          action: "reveal",
          cue: { phrase: "equips you with the mental model", occurrence: 1, offsetMs: 0 },
          durationMs: 500,
        },
      ],
      sourceIds: [],
    },
  ];
}

// ============================================================================
// Gemini AI Storyboard Planner with Bounded Repair
// ============================================================================

async function callGeminiStoryboard(params: {
  topic: string;
  notes: string;
  audience: string;
  voicePreset: string;
}): Promise<PlanV2 | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const systemInstructions =
    "You are an expert educational video director and instructional designer for ReelFlow, producing 1:00 to 1:30 minute (60 to 90 seconds) vertical explainers. " +
    "Generate a structured PlanV2 storyboard matching schemaVersion: 2. " +
    "Produce between 6 and 8 scenes. " +
    "DURATION REQUIREMENT (STRICT): Total video duration MUST be strictly between 60 seconds and 90 seconds (1 minute to 1 minute 30 seconds). Total narration across all scenes MUST be 180 to 240 words (25 to 35 words per scene) with natural pauses and deliberate pacing. Never produce short videos under 60 seconds. " +
    "DYNAMIC CONTENT-DRIVEN STRUCTURE — DO NOT USE A FIXED OR REPETITIVE TEMPLATE: " +
    "Each video must be uniquely structured based on what best explains THAT SPECIFIC topic! Never force a generic cookie-cutter sequence. " +
    "Combine real-world illustrative imagery with diagrams, step-by-step flows, and clear directional relationships between concepts: " +
    "Supported visual components: science-diagram, flow, process, concept, comparison, diagram, stats, algorithm, timeline, chart, title, takeaway, cinematic. " +
    "VISUAL RULES FOR SCENES: " +
    "(1) 'science-diagram' & 'diagram': Set visual.component='science-diagram' or 'diagram'. Provide 3-5 labeled nodes (id, label, icon emoji, x, y, description) and directional arrows (id, from, to, label) showing how cause leads to effect. " +
    "(2) 'flow' & 'process': Set visual.component='flow' or 'process'. Provide 3-5 steps strictly formatted as visual.data.steps: [{ id, label, detail, icon }] with optional edges [{ id, from, to }]. Always populate 'label' (never omit 'label'). " +
    "(3) 'comparison': Set visual.component='comparison'. Provide visual.data.left: { heading, points: string[] } and visual.data.right: { heading, points: string[] }. " +
    "(4) 'concept': Set visual.component='concept'. Provide { term, definition, bullets: string[] }. " +
    "(5) 'stats': Set visual.component='stats'. Provide visual.data.items: [{ id, value, label, subtext }]. " +
    "(6) 'cinematic': Set visual.component='cinematic' for dramatic real-world footage. " +
    "SCENE TITLES: Give every scene a descriptive title (never 'Scene 1' or 'Scene 2'). " +
    "IMAGE SEARCH QUERY: Every scene.visual.data MUST include a 'searchQuery' with 2-4 concrete keywords for real-world contextual photography (e.g. 'rocket exhaust launch', 'rower oars water propulsion', 'gears mechanical transmission', 'microscope cells'). " +
    "For each scene, include engaging narration (25-35 words), accurate kicker, and 1-3 animation events where cue.phrase matches an exact substring in narration. " +
    "Output ONLY valid JSON matching PlanV2 schema without markdown wrapping.";

  const promptText = `Generate an educational video storyboard for:
Topic: "${params.topic}"
Audience: "${params.audience || 'Curious adult learners'}"
Voice: "${params.voicePreset}"
${params.notes ? `Reference Notes:\n${params.notes.slice(0, 5000)}` : ""}`;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: `${systemInstructions}\n\n${promptText}` }],
          },
        ],
        generationConfig: {
          temperature: 0.6,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.warn(`[callGeminiStoryboard] Gemini API returned status ${res.status}: ${errText.slice(0, 200)}`);
      return null;
    }
    const json = await res.json();
    const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!rawText) return null;

    const cleaned = rawText.replace(/^```json\s*/, "").replace(/\s*```$/, "").trim();
    const parsed = JSON.parse(cleaned);

    const repaired = repairPlan(parsed, params);
    const validation = validatePlanV2(repaired);
    if (validation.valid) {
      return repaired;
    } else {
      console.warn("[callGeminiStoryboard] Plan failed validation:", validation.issues?.slice(0, 3));
    }
  } catch (err) {
    console.warn("Notice: Gemini storyboard planner engaged bounded repair / fallback:", err);
  }

  return null;
}

// ============================================================================
// Database & Index Setup
// ============================================================================

let storyboardIndexesEnsured = false;

export async function ensureStoryboardIndexes(db: Db): Promise<void> {
  if (storyboardIndexesEnsured) return;
  try {
    const storyboards = db.collection<StoryboardDoc>("storyboards");
    await storyboards.createIndex(
      { ownerId: 1, projectId: 1, createdAt: -1, _id: -1 },
      { name: "storyboard_project_list" }
    ).catch(() => { });

    await storyboards.createIndex(
      { ownerId: 1, _id: 1 },
      { name: "storyboard_owner_lookup" }
    ).catch(() => { });

    storyboardIndexesEnsured = true;
  } catch (err) {
    console.warn("Notice: Storyboard index setup handled gracefully:", err);
  }
}

// ============================================================================
// Service Operations (S03, S04, S05, S06, S07)
// ============================================================================

/**
 * S03 — Generate storyboard from draft topic/notes/voice.
 */
export async function generateStoryboard(params: {
  ownerId: string;
  projectId: string;
  expectedDraftRevision?: number;
}): Promise<{
  jobId: string;
  storyboardId: string;
  requiresApply: boolean;
  storyboard: StoryboardView;
}> {
  const db = await getDb();
  await ensureStoryboardIndexes(db);

  // 1. Verify project exists, owner matches, and project is not deleted
  const projects = db.collection<ProjectDoc>("projects");
  const project = await projects.findOne({
    _id: params.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  // 2. Concurrency check: single active pipeline slot per project
  if (project.activeJobId) {
    const activeJob = await db.collection<{ _id: string; ownerId: string; state: string }>("jobs").findOne({
      _id: project.activeJobId,
      ownerId: params.ownerId,
      state: { $in: ["queued", "running", "cancel_requested"] },
    });
    if (activeJob) {
      throw {
        status: 409,
        code: "PROJECT_BUSY",
        message: "Another pipeline job is currently running on this project.",
        details: { activeJobId: project.activeJobId },
      };
    }
  }

  // 3. Load draft
  const drafts = db.collection<DraftDoc>("drafts");
  const draft = await drafts.findOne({
    projectId: params.projectId,
    ownerId: params.ownerId,
  });

  if (!draft) {
    throw { status: 404, code: "NOT_FOUND", message: "Draft not found." };
  }

  // 4. Verify expectedDraftRevision if provided
  if (
    params.expectedDraftRevision !== undefined &&
    params.expectedDraftRevision !== draft.revision
  ) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "The draft was modified in another tab.",
      details: {
        currentRevision: draft.revision,
        reloadUrl: `/api/projects/${params.projectId}/draft`,
      },
    };
  }

  // 5. Precondition: Saved meaningful topic required (> 5 characters)
  const topic = draft.topic ? draft.topic.trim() : "";
  if (!topic || [...topic].length < 5) {
    throw {
      status: 422,
      code: "INVALID_DRAFT",
      message: "A meaningful topic of at least 5 characters is required to generate a storyboard.",
      fieldErrors: [
        { path: "topic", code: "TOPIC_TOO_SHORT", message: "Topic must be at least 5 characters." },
      ],
    };
  }

  // 6. Generate PlanV2 via Gemini or fallback
  const jobId = generateId("job");
  const now = new Date();

  // Set active slot on project during generation
  await projects.updateOne(
    { _id: params.projectId, ownerId: params.ownerId },
    { $set: { activeJobId: jobId, updatedAt: now } }
  );

  let plan: PlanV2 | null = null;
  let plannerProvider: "gemini" | "fallback" = "gemini";

  try {
    plan = await callGeminiStoryboard({
      topic: draft.topic,
      notes: draft.notes,
      audience: draft.audience,
      voicePreset: draft.voicePreset,
    });
  } catch {
    plan = null;
  }

  if (!plan) {
    plannerProvider = "fallback";
    plan = repairPlan(
      {
        schemaVersion: 2,
        title: draft.topic.slice(0, 60),
        audience: draft.audience,
        learningObjective: `Explain ${draft.topic.slice(0, 40)} with clarity and intuition.`,
        language: "en",
        voicePreset: draft.voicePreset,
        scenes: generateFallbackScenes(draft.topic),
      },
      {
        topic: draft.topic,
        audience: draft.audience,
        voicePreset: draft.voicePreset,
      }
    );
  }

  const validation = validatePlanV2(plan);
  const contentHash = computePlanContentHash(plan);
  const storyHash = computeStoryHash(plan);
  const estimatedDurationSeconds = estimatePlanDuration(plan);

  const storyboardId = generateId("stb");

  const storyboardDoc: StoryboardDoc = {
    _id: storyboardId,
    schemaVersion: 1,
    ownerId: params.ownerId,
    projectId: params.projectId,
    parentId: project.currentStoryboardId || null,
    sourceDraftRevision: draft.revision,
    content: plan,
    contentHash,
    storyHash,
    canonicalizationVersion: 1,
    state: "review_ready",
    estimatedDurationSeconds,
    changeSummary: null,
    changedSceneIds: [],
    warnings: validation.warnings,
    plannerConfig: {
      provider: plannerProvider,
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
      promptVersion: "1.0",
    },
    createdByJobId: jobId,
    createdAt: now,
    updatedAt: now,
  };

  await db.collection<StoryboardDoc>("storyboards").insertOne(storyboardDoc);

  // Persist job record in jobs collection
  await db.collection<{ _id: string;[key: string]: unknown }>("jobs").insertOne({
    _id: jobId,
    schemaVersion: 1,
    ownerId: params.ownerId,
    projectId: params.projectId,
    type: "storyboard",
    state: "succeeded",
    stage: "planning",
    revision: 1,
    attempt: 1,
    progress: { completedScenes: null, totalScenes: plan.scenes.length, renderPercent: null },
    result: { kind: "storyboard", storyboardId, requiresApply: true },
    error: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: now,
  });

  // Release activeJobId slot
  await projects.updateOne(
    { _id: params.projectId, ownerId: params.ownerId },
    { $set: { activeJobId: null, updatedAt: now } }
  );

  return {
    jobId,
    storyboardId,
    requiresApply: true,
    storyboard: storyboardDocToView(storyboardDoc),
  };
}

/**
 * S04 — List storyboards for a project.
 */
export async function listProjectStoryboards(params: {
  ownerId: string;
  projectId: string;
  limit?: number;
}): Promise<{ storyboards: StoryboardSummaryView[]; page: { nextCursor: null; hasMore: false } }> {
  const db = await getDb();
  await ensureStoryboardIndexes(db);

  // Verify project ownership and non-deleted
  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: params.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  const limit = Math.max(1, Math.min(50, params.limit || 20));
  const docs = await db
    .collection<StoryboardDoc>("storyboards")
    .find({
      ownerId: params.ownerId,
      projectId: params.projectId,
    })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .toArray();

  return {
    storyboards: docs.map(storyboardDocToSummaryView),
    page: { nextCursor: null, hasMore: false },
  };
}

/**
 * S05 — Get full storyboard by ID.
 */
export async function getStoryboard(params: {
  ownerId: string;
  storyboardId: string;
}): Promise<StoryboardView> {
  const db = await getDb();
  await ensureStoryboardIndexes(db);

  const doc = await db.collection<StoryboardDoc>("storyboards").findOne({
    _id: params.storyboardId,
    ownerId: params.ownerId,
  });

  if (!doc) {
    throw { status: 404, code: "NOT_FOUND", message: "Storyboard not found." };
  }

  // Also check project is not deleted
  const project = await db.collection<ProjectDoc>("projects").findOne({
    _id: doc.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  return storyboardDocToView(doc);
}

/**
 * S06 / S07 — Apply or Restore storyboard to draft (CAS revision check + hash check).
 */
export async function applyStoryboardToDraft(params: {
  ownerId: string;
  projectId: string;
  expectedDraftRevision: number;
  storyboardId: string;
  expectedContentHash: string;
}): Promise<DraftView> {
  const db = await getDb();
  await ensureStoryboardIndexes(db);

  if (params.expectedDraftRevision === undefined || params.expectedDraftRevision === null) {
    throw { status: 422, code: "VALIDATION_FAILED", message: "expectedDraftRevision is required." };
  }

  // 1. Verify project exists and not deleted
  const projects = db.collection<ProjectDoc>("projects");
  const project = await projects.findOne({
    _id: params.projectId,
    ownerId: params.ownerId,
    deletedAt: null,
  });

  if (!project) {
    throw { status: 404, code: "NOT_FOUND", message: "Project not found." };
  }

  // 2. Fetch storyboard
  const storyboards = db.collection<StoryboardDoc>("storyboards");
  const storyboard = await storyboards.findOne({
    _id: params.storyboardId,
    ownerId: params.ownerId,
    projectId: params.projectId,
  });

  if (!storyboard) {
    throw { status: 404, code: "NOT_FOUND", message: "Storyboard not found." };
  }

  // 3. Verify content hash
  if (storyboard.contentHash !== params.expectedContentHash) {
    throw {
      status: 422,
      code: "HASH_MISMATCH",
      message: "The storyboard content hash does not match expectedContentHash.",
      details: {
        currentContentHash: storyboard.contentHash,
        expectedContentHash: params.expectedContentHash,
      },
    };
  }

  // 4. Fetch draft and check revision
  const drafts = db.collection<DraftDoc>("drafts");
  const draft = await drafts.findOne({
    projectId: params.projectId,
    ownerId: params.ownerId,
  });

  if (!draft) {
    throw { status: 404, code: "NOT_FOUND", message: "Draft not found." };
  }

  if (draft.revision !== params.expectedDraftRevision) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "This draft changed in another tab.",
      details: {
        currentRevision: draft.revision,
        reloadUrl: `/api/projects/${params.projectId}/draft`,
      },
    };
  }

  // 5. Apply plan to draft, increment revision
  const newRevision = draft.revision + 1;
  const now = new Date();

  const newDraftContentHash = computeDraftHash({
    topic: draft.topic,
    audience: draft.audience,
    notes: draft.notes,
    voicePreset: draft.voicePreset,
    editablePlan: storyboard.content,
  });

  const updatedDraft = await drafts.findOneAndUpdate(
    {
      projectId: params.projectId,
      ownerId: params.ownerId,
      revision: params.expectedDraftRevision,
    },
    {
      $set: {
        revision: newRevision,
        editablePlan: storyboard.content,
        sourceStoryboardId: storyboard._id,
        planStale: false,
        contentHash: newDraftContentHash,
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );

  if (!updatedDraft) {
    throw {
      status: 409,
      code: "REVISION_CONFLICT",
      message: "This draft changed in another tab.",
      details: {
        currentRevision: draft.revision + 1,
        reloadUrl: `/api/projects/${params.projectId}/draft`,
      },
    };
  }

  // 6. Update project currentStoryboardId and mirror draftRevision
  await projects.updateOne(
    { _id: params.projectId, ownerId: params.ownerId },
    {
      $set: {
        currentStoryboardId: storyboard._id,
        draftRevision: newRevision,
        updatedAt: now,
      },
      $inc: { contentRevision: 1 },
    }
  );

  return draftDocToView(updatedDraft as DraftDoc, project.conversationId);
}
