ReelFlow — AI Video Generation Pipeline
================================================

Educational explainer video generator: topic → narrated motion-graphics MP4.

## Quick Start

1. **Install dependencies**
   ```
   npm install
   ```

2. **Configure environment**
   ```
   copy .env.example .env
   # Edit .env with your API keys
   ```
   - `GEMINI_API_KEY` — from https://aistudio.google.com/apikey
   - `ELEVENLABS_API_KEY` — from https://elevenlabs.io/app/profile (must start with `sk_`)

3. **Run preflight**
   ```
   npm run preflight
   ```

4. **Generate a video**
   ```
   npm run pipeline -- generate --topic "How binary search works"
   npm run pipeline -- generate --topic "How the water cycle works" --voice indian-english-female
   npm run pipeline -- generate --topic "RAM versus storage" --voice indian-english-male
   ```

5. **Review the plan first (no API cost for speech/render)**
   ```
   npm run pipeline -- plan --topic "How photosynthesis works"
   ```

6. **Run tests**
   ```
   npm test
   ```

## Commands

| Command | Description |
|---|---|
| `preflight` | Check API keys, tools, disk space |
| `generate --topic <t>` | Full pipeline: plan → speech → compile → render → validate |
| `plan --topic <t>` | Generate storyboard only (no speech cost) |
| `approve --run-id <id>` | Approve a reviewed plan to allow speech & rendering |
| `resume --run-id <id>` | Resume interrupted run from last checkpoint |
| `voice-sample` | Generate audio samples to compare voices |
| `voices` | List available voice presets |
| `list` | Show all runs and their status |
| `evaluate --run-id <id>` | Show QA report for a run |

## Options

```
generate:
  -t, --topic <topic>     Educational topic (required)
  -n, --notes <file>      Path to reference notes file
  -v, --voice <preset>    Voice: indian-english-male | indian-english-female | daniel-test
  -r, --run-id <id>       Resume existing run
  -a, --audience <desc>   Target audience description
  -m, --mock-speech       Use synthetic speech for offline testing or fast preview
```

## Output Structure

```
runs/<run-id>/
  manifest.json          # Pipeline state and stage status
  plan.json              # Generated storyboard (scenes, narration, visuals)
  plan-review.html       # Human-readable storyboard review
  approval.json          # Plan approval record with hash
  audio/<scene-id>.mp3   # Per-scene narration audio
  alignment/<scene>.json # Word-level timing data
  timeline.json          # Compiled frame-accurate timeline
  render-config.json     # Render parameters
  preview-frames/        # Sample frames from each scene
  output.mp4             # Final rendered video
  qa.json                # Automated quality report
```

## Voice Presets

| Preset | Language | Notes |
|---|---|---|
| `indian-english-male` | Indian English | Primary production voice |
| `indian-english-female` | Indian English | Alternate production voice |
| `daniel-test` | British English | Testing only |

## Architecture

```
topic
  → Gemini (plan + storyboard)
  → ElevenLabs (narration + word-level alignment)
  → TimelineCompiler (frame-accurate timeline + captions)
  → Remotion (motion graphics rendering)
  → FFprobe (QA validation)
  → MP4
```

## Technical Specs

- Resolution: 1080×1920 (9:16 vertical)
- Frame rate: 30 FPS
- Duration: 60–90 seconds
- Video codec: H.264
- Audio codec: AAC

## Recovery

If a run is interrupted:
```
npm run pipeline -- resume --run-id <run-id>
```

Audio that was already generated is reused (fingerprint-matched).
Only failed/missing stages are re-executed.

## Web App & Deployment

The Next.js application lives in `web/` (delegated via root scripts `npm run dev`, `npm run build`, `npm run start`).

1. **Runtime & Environment**
   - Node.js `24.x` (see `.nvmrc`).
   - Copy `web/.env.example` to `web/.env.local` for local dev, or configure the same environment variables in your hosting platform (e.g., Vercel / Node host) with `NODE_ENV=production`, `INNGEST_DEV=0`, `R2_DEV_LOCAL_MOCK=false`, and `INSTAGRAM_DEV_MOCK=false`.
   - Set `NEXT_PUBLIC_APP_URL` (and optionally `MEDIA_GATEWAY_URL`) to your deployed `https://` origin, and register `<your-origin>/api/instagram/callback` in Meta App OAuth settings (`INSTAGRAM_REDIRECT_URI`).
   - Set `TOKEN_ENCRYPTION_KEY`, `CURSOR_SECRET`, `MEDIA_SERVICE_SECRET`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, `MONGODB_URI`, and Cloudflare R2 credentials in production environment variables.
2. **Build & Start**
   ```
   npm run build
   npm run start
   ```
   If deploying `web/` directly on Vercel, set **Root Directory** to `web` (or run root `npm run build`) and sync Inngest against `<your-origin>/api/inngest`.
