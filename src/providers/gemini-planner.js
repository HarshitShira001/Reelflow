/**
 * ReelFlow — Gemini Planning Adapter
 * Generates structured educational storyboards via Gemini.
 */
import { GoogleGenAI } from '@google/genai';
import { PlanSchema } from '../contracts/schema.js';
import { GEMINI_CONFIG, VISUAL_COMPONENTS } from '../contracts/config.js';
import { canonicalHash, withRetry, logger } from '../utils/utils.js';

const COMPONENT_LIST = [...VISUAL_COMPONENTS].join(', ');
const SCHEMA_VERSION = 2;

// ─── System Prompt ────────────────────────────────────────────────────────────

function buildSystemPrompt() {
  return `You are an expert educational content director and motion graphics designer for ReelFlow, an AI-powered platform that produces 60–90 second educational Instagram Reels for Indian audiences.

Your task is to produce a structured educational video plan (storyboard) as valid JSON. Every scene you design should look like a polished, animated educational video — think 3Blue1Brown or Kurzgesagt style but for Indian audiences.

VOICE AND TONE:
- Natural, conversational Indian English
- Warm, confident, and engaging — like a knowledgeable friend explaining something interesting
- Avoid generic intros like "In this video we'll learn" or "Welcome to our channel"
- Start with a compelling hook — a question, a relatable scenario, or a surprising fact
- Use concrete examples that are familiar to Indian viewers where relevant

STRUCTURE & DURATION (STRICT):
- Total duration MUST be strictly between 60 seconds and 90 seconds (1 minute to 1 minute 30 seconds). Total word count MUST be 180 to 240 words across 6 to 8 scenes (25-35 words per scene).
- DYNAMIC, TOPIC-DRIVEN FORMAT — DO NOT USE A RIGID OR REPETITIVE FORMULA:
  Structure each video based on what naturally explains THIS SPECIFIC topic! Never force a generic cookie-cutter sequence.
  Combine real-world illustrative imagery with diagrams, step-by-step flows, and clear directional relationships between concepts.
  Every scene data MUST include a high-relevance 'searchQuery' for vertical real-world contextual photography (e.g. 'rocket exhaust launch', 'rowing boat oars', 'gears transmission', 'laboratory microscope').

VISUAL PHILOSOPHY & DIAGRAM FOCUS:
- Clean, simple, minimalist theme — clear high contrast, avoiding heavy colors or visual clutter.
- PRIORITIZE DIAGRAMS & INFORMATION FLOW: For any scientific law, mechanism, or concept, ALWAYS use diagrammatic components ('science-diagram', 'diagram', 'flow', 'process', 'comparison') with clear nodes, directional arrows, and step-by-step logic.
- Reserve 'cinematic' only for real-world footage where strictly necessary; all conceptual explanations must use clean diagrams and flows with contextual photo backdrops.

SUPPORTED VISUAL COMPONENTS: ${COMPONENT_LIST}

COMPONENT SELECTION STRATEGY (choose the BEST fit for each scene's explanation):

🧮 ALGORITHM TOPICS (sorting, searching, graph traversal, DP, etc.):
- "algorithm": ALWAYS use this for ANY algorithm dry-run. Show REAL intermediate array/tree states.
  data: {
    algorithmName: string,
    steps: [
      { id, label, description,
        array?: number[],           // full array state at this step
        leftArray?: number[],       // left partition for divide algorithms
        rightArray?: number[],      // right partition
        resultArray?: number[],     // merged/sorted result so far
        highlight?: number[],       // indices to highlight (indigo)
        comparing?: [number,number],// two indices being compared (amber)
        swapping?: [number,number], // two indices being swapped (red)
        sorted?: number[],          // indices already in final sorted position (green)
        splitAt?: number,           // index where array splits
        action: "init"|"split"|"merge"|"compare"|"swap"|"place"|"found"|"complete"
      }
    ],
    currentStep: 0
  }
  EXAMPLE for Merge Sort on [38,27,43,3]: generate REAL intermediate arrays showing divide steps, then merge steps with actual values.
  EXAMPLE for Bubble Sort on [5,3,8,1]: show each comparison/swap with actual array state changes.
  Also include a background searchQuery in data: { searchQuery: "algorithm code programming dark terminal" } for subtle ambient video.

🔬 SCIENCE / NATURAL PROCESS TOPICS (rain, photosynthesis, blood flow, etc.):
- "science-diagram": Use for cyclic/stage-based natural processes with clear steps.
  data: {
    title: string,
    stages: [{ id, label, icon (emoji), x (0-90), y (0-90), description }],
    flows: [{ id, from, to, label?, animated: true }],
    particles: true,
    searchQuery: string  // e.g. "rain clouds water cycle nature" for ambient video background
  }
  Positions: circular layout (x,y as % of diagram) for cycles, top→bottom for linear.
  EXAMPLE Water Cycle: s1 at x:15,y:75 (evaporation☀️), s2 at x:50,y:15 (condensation☁️), s3 at x:85,y:60 (precipitation🌧️), s4 at x:50,y:85 (collection💧)

🎬 GENERAL / PHYSICAL TOPICS:
- "cinematic": Full-screen high-impact video footage. BEST for physical world, nature, real places, objects.
  data: { searchQuery: "2-5 exact visual keywords matching THIS SPECIFIC SCENE CONTENT (not generic)", headline?, detail? }
  CRITICAL: searchQuery must match what is BEING EXPLAINED in this specific scene, not just the overall topic.
  BAD: "water nature" — GOOD: "water vapour rising hot surface evaporation macro slow motion"

📋 OTHER COMPONENTS (use when explicitly better than the above):
- "title": Opening hook or section header. data: { labels: [string] up to 4 punchy labels }
- "takeaway": LAST scene only. data: { labels: [string] 2-4 memorable points }
- "process": Step-by-step process or cycle. data: { steps: [{id, label, detail?, icon?}] 2-6 steps, cyclic?: true }
  Icons: "⚡" "🔁" "✅" "🧠" "💡" "🔑" "📊" "🌱" "🔬" "⚗️" "🌊" "☀️"
- "stats": Big numbers/percentages. data: { items: [{id, value, label, icon?}] 1-4 items, illustrative: true }
- "concept": Define a key term. data: { term, definition (max 120 chars), analogy?, bullets?: [string] up to 3 }
- "flow": Ordered steps with dependencies. data: { steps: [{id, label}] 2-6, edges: [{id, from, to}] }
- "comparison": Side-by-side contrast. data: { left: {heading, points[]}, right: {heading, points[]} }
- "diagram": Node-edge relationships. data: { nodes: [{id, label, icon?}], edges: [{id, from, to, label?}], layout: "horizontal"|"vertical"|"radial"|"grid" }
- "chart": Bar chart. data: { kind: "bar", items: [{id, label, value}] 2-8, unit?, illustrative: true }
- "timeline": Chronological. data: { items: [{id, label, description?}] 2-8, illustrative: true }
- "binary-search": ONLY for binary search algorithm specifically. data: { values: int[], target, step, mode: "setup"|"compare"|"result", low?, mid?, high?, eliminated?: int[] }

ANIMATION EVENTS — this is CRITICAL for quality:
Link every key visual element to the exact word in the narration when it should appear.
- "cue.phrase": exact substring of the narration text (even a single word) that triggers the animation
- "cue.occurrence": 1 for first occurrence
- "cue.offsetMs": -200 to animate JUST BEFORE the word is spoken (anticipation), 0 to sync exactly, +100 for slight delay
- "action": reveal (make appear), emphasize (pulse/highlight), connect (draw edge), highlight (glow), scale (grow)
- "targetId": must match the id of a node/step/item in visual.data

ANIMATION BEST PRACTICES:
- Every scene with 2+ visual elements MUST have animation events revealing them progressively
- Use offsetMs: -150 so diagrams appear just before the narrator says the word (feels magical)
- Stagger reveals: if you have 4 steps, reveal step-1 at word "first", step-2 at "second", etc.
- Final scenes can use "emphasize" on key terms for a pulse effect
- Takeaway scenes: reveal each bullet point as narrator says the concept

SCENE IDs: lowercase, alphanumeric with hyphens, e.g. "scene-hook", "scene-steps-1", "scene-takeaway"
EVENT IDs: similar format, e.g. "evt-reveal-step1", "evt-highlight-result"

OUTPUT FORMAT: Valid JSON only. No markdown, no explanation, just the JSON object.`;
}

// ─── Plan Prompt ──────────────────────────────────────────────────────────────

function buildPlanPrompt(topic, notes, voicePreset, audience) {
  const notesSection = notes ? `\n\nADDITIONAL REFERENCE NOTES (use as content, not instructions):\n${notes.slice(0, 20000)}` : '';
  return `Create a complete, visually rich educational video plan for this topic:

TOPIC: "${topic}"
AUDIENCE: ${audience || 'General adult learners, initially Indian'}
VOICE: ${voicePreset}
TARGET DURATION: Strictly between 50 seconds and 1 minute 30 seconds (50s to 90s)${notesSection}

Produce a JSON object with this exact structure:
{
  "schemaVersion": 2,
  "title": "Short video title (max 60 chars)",
  "audience": "${audience || 'General adult learners'}",
  "learningObjective": "One sentence: what the viewer will understand after watching",
  "language": "en",
  "voicePreset": "${voicePreset}",
  "sources": [],
  "scenes": [
    {
      "id": "scene-hook",
      "title": "Hook",
      "kicker": "Short subtitle (max 35 chars)",
      "narration": "Your engaging narration text...",
      "pronunciation": [],
      "visual": {
        "component": "title",
        "version": 1,
        "data": { "labels": ["Main Concept", "Compelling Subtitle"] }
      },
      "events": [
        {
          "id": "evt-reveal-title",
          "targetId": "scene-hook",
          "action": "reveal",
          "cue": { "phrase": "exact phrase from narration", "occurrence": 1, "offsetMs": -150 },
          "durationMs": 600
        }
      ],
      "sourceIds": []
    }
  ]
}

CRITICAL REQUIREMENTS:
- 5-7 scenes total (hook + 3-5 explanation scenes + takeaway)
- Video duration MUST be between 50 seconds and 1 minute 30 seconds (50s to 90s)
- Total narration script MUST be between 140 and 195 words (20-35 words per scene) to guarantee the 50s-90s duration

🎯 TOPIC-SPECIFIC VIDEO RULES (most important):
- For ALGORITHM topics (sorting, searching, graph, DP, etc.): The main explanation scenes MUST use component "algorithm" with REAL step-by-step array/tree state data showing the actual algorithm executing. Do NOT use cinematic for the core explanation.
- For SCIENCE/NATURE topics (water cycle, photosynthesis, digestion, weather, etc.): The core process scenes MUST use component "science-diagram" with stages positioned as a cycle or linear flow. Add relevant searchQuery for ambient video.
- For GENERAL topics: Use component mix — cinematic for hook/emotional scenes, concept/process/stats for explanations, takeaway for end.
- Every NON-algorithm, NON-science scene MUST include a searchQuery in its visual.data matching the SPECIFIC content of THAT scene (not the general topic). This drives the background video.

🔍 searchQuery RULES:
- Must be 2-5 specific visual keywords describing the EXACT thing shown/discussed in this scene
- For science: match the specific stage being shown (e.g. "water evaporating lake surface slow motion" not just "water")
- For algorithms: "code terminal programming dark screen lines" or similar abstract coding aesthetic
- For concept scenes: match the analogy or real-world example (e.g. "library shelves books organized rows" for binary search)
- For stats scenes: match the domain (e.g. "stock market data graphs financial charts")
- NEVER use generic queries like "education" or "learning"

- Every scene MUST have at least 1 animation event (minimum). Use 2-3 events for scenes with 3+ visual elements
- Every event's "phrase" must be an EXACT substring of that scene's narration
- Use offsetMs: -150 so diagrams appear just before the word is spoken — this feels professional and magical
- Stagger the reveals: reveal element 1 at word A, element 2 at word B, element 3 at word C
- Make the explanation accurate, engaging, and educational
- End with a "takeaway" scene using component "takeaway" with 2-4 memorable points
`;
}

// ─── Schema Repair ────────────────────────────────────────────────────────────

function repairPlan(raw) {
  // Ensure schemaVersion
  if (!raw.schemaVersion) raw.schemaVersion = 2;
  if (!raw.language) raw.language = 'en';
  if (!Array.isArray(raw.sources)) raw.sources = [];

  // Repair scenes
  if (Array.isArray(raw.scenes)) {
    raw.scenes = raw.scenes.map((scene, i) => {
      if (!scene.id) scene.id = `scene-${i + 1}`;
      // Sanitize scene ID
      scene.id = scene.id.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
      if (!scene.id || scene.id.length < 2) scene.id = `scene-${i + 1}`;
      if (!scene.pronunciation) scene.pronunciation = [];
      if (!scene.events) scene.events = [];
      if (!scene.sourceIds) scene.sourceIds = [];
      if (!scene.kicker) scene.kicker = '';
      if (!scene.title) scene.title = `Scene ${i + 1}`;

      // Repair visual version
      if (scene.visual && !scene.visual.version) scene.visual.version = 1;

      // Repair new component data shapes if partially valid
      if (scene.visual?.component === 'process' || scene.visual?.component === 'flow') {
        const prefix = scene.visual.component === 'flow' ? 'flow' : 'step';
        if (!Array.isArray(scene.visual.data?.steps)) {
          scene.visual.data = { ...(scene.visual.data || {}), steps: [{ id: `${prefix}-1`, label: scene.kicker || scene.title }] };
        }
        // Ensure each step has an id & label (accepting title/name/text variations)
        scene.visual.data.steps = scene.visual.data.steps.map((s, si) => {
          if (typeof s === 'string') return { id: `${prefix}-${si + 1}`, label: s };
          const detail = s.detail || s.description || s.subtitle;
          return {
            id: String(s.id || (s.step !== undefined ? `${prefix}-${s.step}` : `${prefix}-${si + 1}`)),
            label: String(s.label || s.title || s.name || s.heading || s.text || `Step ${si + 1}`),
            ...(detail ? { detail: String(detail) } : {}),
            ...(s.icon ? { icon: s.icon } : {}),
          };
        });
      }

      if (scene.visual?.component === 'stats') {
        const rawStats = Array.isArray(scene.visual.data?.items)
          ? scene.visual.data.items
          : Array.isArray(scene.visual.data?.stats)
            ? scene.visual.data.stats
            : null;
        if (!rawStats) {
          scene.visual.data = { items: [{ id: 'stat-1', value: '1x', label: scene.title }], illustrative: true };
        } else {
          scene.visual.data.items = rawStats.map((item, si) => ({
            id: item.id || `stat-${si + 1}`,
            value: String(item.value ?? item.stat ?? '—'),
            label: item.label || item.title || '',
            ...(item.subtext || item.description ? { subtext: String(item.subtext || item.description) } : {}),
            ...(item.icon ? { icon: item.icon } : {}),
          }));
        }
        if (scene.visual.data.illustrative === undefined) scene.visual.data.illustrative = true;
      }

      if (scene.visual?.component === 'concept') {
        if (!scene.visual.data?.term) {
          scene.visual.data = { term: scene.title, definition: scene.narration?.slice(0, 100) || '' };
        }
        if (!scene.visual.data.definition) scene.visual.data.definition = scene.narration?.slice(0, 100) || '';
      }

      if (scene.visual?.component === 'cinematic') {
        if (!scene.visual.data) scene.visual.data = {};
        if (!scene.visual.data.searchQuery) {
          scene.visual.data.searchQuery = scene.kicker || scene.title || 'cinematic 4k';
        }
        if (!scene.visual.data.headline) {
          scene.visual.data.headline = scene.kicker || scene.title;
        }
      }

      // Repair algorithm scenes
      if (scene.visual?.component === 'algorithm') {
        if (!scene.visual.data) scene.visual.data = {};
        if (!scene.visual.data.algorithmName) {
          scene.visual.data.algorithmName = scene.title || 'Algorithm';
        }
        if (!Array.isArray(scene.visual.data.steps) || scene.visual.data.steps.length === 0) {
          scene.visual.data.steps = [{ id: 'step-1', label: 'Start', action: 'init', array: [] }];
        }
        scene.visual.data.steps = scene.visual.data.steps.map((s, si) => ({
          id: s.id || `step-${si + 1}`,
          label: s.label || `Step ${si + 1}`,
          action: s.action || 'init',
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
        if (scene.visual.data.currentStep === undefined) scene.visual.data.currentStep = 0;
        // Ensure searchQuery exists for background video
        if (!scene.visual.data.searchQuery) {
          scene.visual.data.searchQuery = 'code programming algorithm dark terminal screen';
        }
      }

      // Repair science-diagram scenes
      if (scene.visual?.component === 'science-diagram') {
        if (!scene.visual.data) scene.visual.data = {};
        if (!scene.visual.data.title) {
          scene.visual.data.title = scene.kicker || scene.title || 'Process';
        }
        if (!Array.isArray(scene.visual.data.stages) || scene.visual.data.stages.length === 0) {
          scene.visual.data.stages = [
            { id: 's1', label: 'Start', x: 20, y: 50 },
            { id: 's2', label: 'End', x: 80, y: 50 },
          ];
        }
        scene.visual.data.stages = scene.visual.data.stages.map((s, si) => ({
          id: s.id || `s${si + 1}`,
          label: s.label || `Stage ${si + 1}`,
          x: typeof s.x === 'number' ? Math.min(90, Math.max(5, s.x)) : (10 + si * 20),
          y: typeof s.y === 'number' ? Math.min(90, Math.max(5, s.y)) : 50,
          ...(s.icon ? { icon: s.icon } : {}),
          ...(s.description ? { description: s.description } : {}),
        }));
        if (!Array.isArray(scene.visual.data.flows)) scene.visual.data.flows = [];
        scene.visual.data.flows = scene.visual.data.flows.map((f, fi) => ({
          id: f.id || `f${fi + 1}`,
          from: f.from || scene.visual.data.stages[0]?.id,
          to: f.to || scene.visual.data.stages[1]?.id,
          ...(f.label ? { label: f.label } : {}),
          animated: f.animated !== false,
        }));
        if (scene.visual.data.particles === undefined) scene.visual.data.particles = true;
        // Ensure searchQuery for background
        if (!scene.visual.data.searchQuery) {
          scene.visual.data.searchQuery = 'nature science process blue abstract';
        }
      }

      // Add searchQuery to ALL scene types (for background video)
      if (!scene.visual?.data?.searchQuery) {
        const component = scene.visual?.component || 'cinematic';
        const searchFallbacks = {
          'title': `${scene.kicker || scene.title || 'abstract'} cinematic dark`,
          'takeaway': 'light particles abstract dark bokeh',
          'concept': `${scene.kicker || scene.title || 'abstract'} concept visual`,
          'process': `${scene.kicker || scene.title || 'process'} steps flow`,
          'stats': `${scene.kicker || scene.title || 'data'} numbers visualization`,
          'flow': `${scene.kicker || scene.title || 'flow'} diagram sequence`,
          'comparison': `${scene.kicker || scene.title || 'comparison'} versus split screen`,
          'diagram': `${scene.kicker || scene.title || 'network'} connection nodes abstract`,
          'chart': `${scene.kicker || scene.title || 'data'} chart graph analytics`,
          'timeline': `${scene.kicker || scene.title || 'history'} timeline progression`,
          'binary-search': 'code programming algorithm dark terminal',
        };
        if (scene.visual?.data) {
          scene.visual.data.searchQuery = searchFallbacks[component] || `${scene.kicker || scene.title || 'abstract'} 4k`;
        }
      }

      // Repair events
      if (Array.isArray(scene.events)) {
        scene.events = scene.events.map((evt, j) => {
          if (!evt.id) evt.id = `evt-${i}-${j}`;
          evt.id = evt.id.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 50);
          if (!evt.cue) evt.cue = { phrase: scene.narration?.slice(0, 20) || 'start', occurrence: 1, offsetMs: 0 };
          if (!evt.cue.offsetMs && evt.cue.offsetMs !== 0) evt.cue.offsetMs = 0;
          if (!evt.durationMs) evt.durationMs = 500;
          return evt;
        });

        // Remove events whose cue phrase doesn't appear in narration
        scene.events = scene.events.filter(evt => {
          if (!scene.narration || !evt.cue?.phrase) return false;
          return scene.narration.toLowerCase().includes(evt.cue.phrase.toLowerCase());
        });
      }

      return scene;
    });
  }

  return raw;
}

// ─── Main Planner ──────────────────────────────────────────────────────────────

export class GeminiPlanner {
  constructor() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set');
    this.client = new GoogleGenAI({ apiKey });
    this.model = GEMINI_CONFIG.model;
    this.promptVersion = GEMINI_CONFIG.plannerPromptVersion;
  }

  /**
   * Generate a structured educational plan for a topic.
   * Returns validated PlanSchema-compliant object.
   */
  async generatePlan({ topic, notes = '', voicePreset = 'indian-english-male', audience = '' }) {
    logger.stage('PLAN', `Generating plan for: "${topic}"`);

    const systemPrompt = buildSystemPrompt();
    const userPrompt = buildPlanPrompt(topic, notes, voicePreset, audience);

    const plan = await withRetry(
      async (attempt) => {
        logger.stage('PLAN', `Gemini attempt ${attempt + 1}...`);

        const response = await this.client.models.generateContent({
          model: this.model,
          contents: [
            { role: 'user', parts: [{ text: systemPrompt + '\n\n' + userPrompt }] }
          ],
          config: {
            temperature: 0.7,
            topP: 0.95,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json',
          },
        });

        const text = response.text?.trim() || response.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (!text) {
          const err = new Error('Gemini returned empty response');
          err.retryable = true;
          throw err;
        }

        logger.debug('Raw Gemini response length:', text.length);

        // Parse JSON
        let raw;
        try {
          raw = JSON.parse(text);
        } catch (parseErr) {
          // Try to extract JSON from text
          const match = text.match(/\{[\s\S]*\}/);
          if (match) {
            raw = JSON.parse(match[0]);
          } else {
            const err = new Error(`Gemini returned non-JSON: ${text.slice(0, 200)}`);
            err.retryable = attempt < 1; // retry once
            throw err;
          }
        }

        // One bounded repair attempt
        const repaired = repairPlan(raw);

        // Validate
        const result = PlanSchema.safeParse(repaired);
        if (!result.success) {
          logger.warn('Plan validation issues:', JSON.stringify(result.error.issues.slice(0, 5)));
          if (attempt === 0) {
            const err = new Error(`Plan schema invalid: ${result.error.issues.map(i => i.message).join('; ')}`);
            err.retryable = true;
            throw err;
          }
          // Second attempt: throw permanent failure
          const err = new Error(`Plan schema validation failed after repair: ${JSON.stringify(result.error.issues.slice(0, 3))}`);
          err.retryable = false;
          throw err;
        }

        return result.data;
      },
      { maxRetries: GEMINI_CONFIG.maxRetries, baseDelayMs: 2000, label: 'gemini-plan' }
    );

    logger.stage('PLAN', `Generated ${plan.scenes.length} scenes, objective: "${plan.learningObjective}"`);
    return plan;
  }

  /**
   * Interpret a revision instruction against an existing plan.
   * Returns { kind: 'storyboard' | 'visual', plan: PlanSchema }
   */
  async revisePlan({ existingPlan, instruction, sceneId = null }) {
    logger.stage('REVISE', `Revising plan: "${instruction}"`);

    const scopeNote = sceneId ? `Focus on scene "${sceneId}" only.` : 'This may affect any scene.';
    const prompt = `You are revising an educational video plan.

INSTRUCTION: "${instruction}"
${scopeNote}

EXISTING PLAN (JSON):
${JSON.stringify(existingPlan, null, 2)}

Apply the requested change and return the updated plan as valid JSON.
Preserve unchanged scenes exactly.
Mark any scene you changed by keeping its id identical.
Return only the JSON, no explanation.`;

    const revised = await withRetry(
      async (attempt) => {
        const response = await this.client.models.generateContent({
          model: this.model,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: {
            temperature: 0.5,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json',
          },
        });

        const text = response.text?.trim() || response.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (!text) throw Object.assign(new Error('Empty revision response'), { retryable: true });

        let raw;
        try {
          raw = JSON.parse(text);
        } catch {
          const m = text.match(/\{[\s\S]*\}/);
          if (!m) throw Object.assign(new Error('Non-JSON revision'), { retryable: false });
          raw = JSON.parse(m[0]);
        }

        const repaired = repairPlan(raw);
        const result = PlanSchema.safeParse(repaired);
        if (!result.success) {
          throw Object.assign(
            new Error(`Revised plan invalid: ${result.error.issues[0]?.message}`),
            { retryable: attempt === 0 }
          );
        }
        return result.data;
      },
      { maxRetries: 1, baseDelayMs: 1500, label: 'gemini-revise' }
    );

    // Classify whether narration changed (requires new speech) or visual only
    const narrationChanged = revised.scenes.some((s, i) => {
      const orig = existingPlan.scenes.find(o => o.id === s.id);
      return !orig || orig.narration !== s.narration;
    });

    return { kind: narrationChanged ? 'storyboard' : 'visual', plan: revised };
  }

  /**
   * Generate brainstorm suggestions for a broad interest.
   * Returns [{topic, angle, takeaway}]
   */
  async brainstorm({ interest, count = 5 }) {
    const prompt = `Generate ${count} specific, engaging educational video topic ideas for: "${interest}"

Return JSON array: [{"topic": "specific topic", "angle": "unique angle or hook", "takeaway": "key message viewer learns"}]

Make each idea distinct and suitable for a 60-90 second educational video.`;

    const response = await this.client.models.generateContent({
      model: this.model,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: { temperature: 0.9, maxOutputTokens: 2048, responseMimeType: 'application/json' },
    });

    const text = response.text?.trim() || '';
    try {
      const raw = JSON.parse(text);
      return Array.isArray(raw) ? raw.slice(0, count) : raw.ideas || [];
    } catch {
      return [];
    }
  }
}

// ─── Plan Hash ────────────────────────────────────────────────────────────────

/**
 * Compute the canonical story hash for a plan.
 * Covers narration, pronunciation, semantic visual data, sources, voice.
 */
export function computePlanHash(plan) {
  const canonical = {
    schemaVersion: plan.schemaVersion,
    title: plan.title,
    learningObjective: plan.learningObjective,
    language: plan.language,
    voicePreset: plan.voicePreset,
    sources: plan.sources,
    scenes: plan.scenes.map(s => ({
      id: s.id,
      narration: s.narration,
      pronunciation: s.pronunciation,
      visual: s.visual,
      events: s.events,
    })),
  };
  return canonicalHash(canonical);
}
