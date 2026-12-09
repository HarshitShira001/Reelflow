/**
 * ReelFlow — HTML Storyboard Review Generator
 * Produces a human-reviewable HTML document for approved plan hashes.
 */
import { tokens } from '../video/tokens.js';

export function generatePlanReviewHtml(plan, planHash, manifest = {}) {
  const { color, font, radius } = tokens;
  const scenes = plan.scenes || [];
  const totalWords = scenes.reduce((acc, s) => acc + (s.narration ? s.narration.split(/\s+/).filter(Boolean).length : 0), 0);
  const estimatedSeconds = Math.round(totalWords / 2.5); // ~150 wpm

  const scenesHtml = scenes.map((scene, idx) => {
    // Highlight cue phrases in narration
    let highlightedNarration = scene.narration || '';
    for (const evt of scene.events || []) {
      if (evt.cue?.phrase) {
        const p = evt.cue.phrase;
        const re = new RegExp(`(${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
        highlightedNarration = highlightedNarration.replace(re, `<mark class="cue-highlight" title="Triggers: ${evt.action} on ${evt.targetId}">$1</mark>`);
      }
    }

    const visualDataStr = JSON.stringify(scene.visual?.data || {}, null, 2);

    const eventsRows = (scene.events || []).map(e => `
      <tr>
        <td><code>${e.id}</code></td>
        <td><code>${e.targetId}</code></td>
        <td><span class="badge badge-action">${e.action}</span></td>
        <td>"${e.cue?.phrase || ''}" (occ: ${e.cue?.occurrence || 1}, off: ${e.cue?.offsetMs || 0}ms)</td>
        <td>${e.durationMs || 500}ms</td>
      </tr>
    `).join('');

    return `
      <section class="scene-card" id="${scene.id}">
        <div class="scene-header">
          <div class="scene-meta">
            <span class="scene-num">Scene ${idx + 1} of ${scenes.length}</span>
            <span class="scene-id"><code>${scene.id}</code></span>
            <span class="badge badge-component">${scene.visual?.component || 'generic'}</span>
          </div>
          <h3 class="scene-title">${scene.title || 'Untitled'}</h3>
          ${scene.kicker ? `<div class="scene-kicker">${scene.kicker}</div>` : ''}
        </div>

        <div class="scene-body">
          <div class="section-block">
            <div class="section-label">Narration (~${(scene.narration || '').split(/\s+/).filter(Boolean).length} words)</div>
            <blockquote class="narration-text">${highlightedNarration}</blockquote>
          </div>

          <div class="section-block">
            <div class="section-label">Visual Component: <code>${scene.visual?.component}</code> (v${scene.visual?.version || 1})</div>
            <pre class="visual-data">${visualDataStr}</pre>
          </div>

          ${(scene.events || []).length > 0 ? `
            <div class="section-block">
              <div class="section-label">Speech-Aligned Events (${scene.events.length})</div>
              <table class="events-table">
                <thead>
                  <tr>
                    <th>Event ID</th>
                    <th>Target</th>
                    <th>Action</th>
                    <th>Cue Phrase</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  ${eventsRows}
                </tbody>
              </table>
            </div>
          ` : ''}
        </div>
      </section>
    `;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Storyboard Review — ${plan.title || 'ReelFlow'}</title>
  <style>
    :root {
      --bg: #0F1115;
      --surface: #161920;
      --surface-border: #232834;
      --text: #F0F3F8;
      --text-muted: #8E9BAE;
      --accent: #FF5A36;
      --accent-light: #2A1C1A;
      --highlight: #FFB340;
      --success: #10B981;
      --code-bg: #0B0D11;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.6;
      padding: 32px 20px;
    }
    .container {
      max-width: 900px;
      margin: 0 auto;
    }
    header {
      background: var(--surface);
      border: 1px solid var(--surface-border);
      border-radius: 12px;
      padding: 28px;
      margin-bottom: 24px;
    }
    .brand {
      color: var(--accent);
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      margin-bottom: 6px;
    }
    h1 {
      font-size: 26px;
      font-weight: 700;
      color: var(--text);
      margin-bottom: 12px;
    }
    .objective {
      font-size: 15px;
      color: var(--text-muted);
      margin-bottom: 20px;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
      padding-top: 16px;
      border-top: 1px solid var(--surface-border);
    }
    .meta-item {
      display: flex;
      flex-direction: column;
    }
    .meta-label {
      font-size: 11px;
      text-transform: uppercase;
      color: var(--text-muted);
      letter-spacing: 0.05em;
      margin-bottom: 2px;
    }
    .meta-val {
      font-size: 14px;
      font-weight: 600;
      color: var(--text);
    }
    .plan-hash {
      font-family: monospace;
      font-size: 11px;
      word-break: break-all;
      background: var(--code-bg);
      padding: 6px 10px;
      border-radius: 6px;
      margin-top: 16px;
      border: 1px solid var(--surface-border);
    }
    .approval-banner {
      background: var(--accent-light);
      border: 1px solid var(--accent);
      border-radius: 8px;
      padding: 14px 18px;
      margin-top: 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .approval-text {
      font-size: 13px;
    }
    .scene-card {
      background: var(--surface);
      border: 1px solid var(--surface-border);
      border-radius: 12px;
      margin-bottom: 20px;
      overflow: hidden;
    }
    .scene-header {
      padding: 18px 24px;
      background: #1A1E26;
      border-bottom: 1px solid var(--surface-border);
    }
    .scene-meta {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 6px;
    }
    .scene-num {
      font-size: 12px;
      font-weight: 600;
      color: var(--accent);
    }
    .scene-id code {
      font-size: 11px;
      color: var(--text-muted);
    }
    .scene-title {
      font-size: 18px;
      font-weight: 700;
    }
    .scene-kicker {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--highlight);
      margin-top: 2px;
    }
    .scene-body {
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    .section-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      font-weight: 600;
      margin-bottom: 8px;
    }
    .narration-text {
      font-size: 16px;
      line-height: 1.7;
      color: #E2E8F0;
      background: var(--code-bg);
      padding: 16px;
      border-radius: 8px;
      border-left: 3px solid var(--accent);
    }
    mark.cue-highlight {
      background: rgba(255, 179, 64, 0.25);
      color: #FFDE99;
      padding: 2px 5px;
      border-radius: 4px;
      border-bottom: 2px solid var(--highlight);
      cursor: help;
    }
    pre.visual-data {
      background: var(--code-bg);
      padding: 12px;
      border-radius: 8px;
      font-family: monospace;
      font-size: 12px;
      color: #94A3B8;
      overflow-x: auto;
      max-height: 200px;
    }
    .events-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .events-table th, .events-table td {
      padding: 8px 12px;
      text-align: left;
      border-bottom: 1px solid var(--surface-border);
    }
    .events-table th {
      color: var(--text-muted);
      font-weight: 600;
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
    }
    .badge-component {
      background: #252D3D;
      color: #93C5FD;
    }
    .badge-action {
      background: #2C2619;
      color: var(--highlight);
    }
    footer {
      text-align: center;
      margin-top: 40px;
      color: var(--text-muted);
      font-size: 12px;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">ReelFlow · Storyboard Review</div>
      <h1>${plan.title || 'Educational Explainer Plan'}</h1>
      <p class="objective">${plan.learningObjective || ''}</p>

      <div class="meta-grid">
        <div class="meta-item">
          <span class="meta-label">Audience</span>
          <span class="meta-val">${plan.audience || 'General learners'}</span>
        </div>
        <div class="meta-item">
          <span class="meta-label">Voice Preset</span>
          <span class="meta-val">${plan.voicePreset || 'default'}</span>
        </div>
        <div class="meta-item">
          <span class="meta-label">Total Scenes</span>
          <span class="meta-val">${scenes.length} scenes</span>
        </div>
        <div class="meta-item">
          <span class="meta-label">Est. Duration</span>
          <span class="meta-val">~${totalWords} words (~${estimatedSeconds}s)</span>
        </div>
      </div>

      <div class="plan-hash">Plan Hash: ${planHash}</div>

      <div class="approval-banner">
        <div class="approval-text">
          <strong>Reviewing Plan:</strong> To approve and proceed to speech & rendering, run:
          <code>npm run pipeline -- approve --run-id ${manifest.runId || '<run-id>'} --hash ${planHash.slice(0, 16)}</code>
        </div>
      </div>
    </header>

    <main>
      ${scenesHtml}
    </main>

    <footer>
      Generated by ReelFlow Pipeline · Immutable Plan Hash ${planHash.slice(0, 12)}…
    </footer>
  </div>
</body>
</html>`;
}
