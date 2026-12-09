#!/usr/bin/env node
/**
 * ReelFlow — CLI Entry Point
 * Usage: npm run pipeline -- <command> [options]
 */
import { Command } from 'commander';
import { readFileSync, mkdirSync } from 'fs';
import { join, resolve } from 'path';
import {
  runPreflight,
  generateVideo,
  generatePlanOnly,
  generateVoiceSample,
  approvePlan,
} from '../pipeline/orchestrator.js';
import { VOICE_PRESETS, DEFAULT_VOICE_PRESET } from '../contracts/config.js';
import { logger, topicToSlug } from '../utils/utils.js';

const program = new Command();

program
  .name('reelflow-pipeline')
  .description('ReelFlow — AI educational video generation pipeline')
  .version('1.0.0');

// ─── preflight ────────────────────────────────────────────────────────────────
program
  .command('preflight')
  .description('Check system configuration: API keys, tools, directories')
  .action(async () => {
    const result = await runPreflight();
    process.exit(result.ok ? 0 : 1);
  });

// ─── generate ────────────────────────────────────────────────────────────────
program
  .command('generate')
  .description('Generate a complete educational video from a topic')
  .requiredOption('-t, --topic <topic>', 'Educational topic to explain')
  .option('-n, --notes <file>', 'Path to a text file with additional reference notes')
  .option('-v, --voice <preset>', `Voice preset (${Object.keys(VOICE_PRESETS).join(', ')})`, DEFAULT_VOICE_PRESET)
  .option('-r, --run-id <id>', 'Resume an existing run by its ID')
  .option('-a, --audience <desc>', 'Target audience description', 'General adult learners')
  .option('-m, --mock-speech', 'Use synthetic speech audio for offline testing or fast preview', false)
  .action(async (opts) => {
    let notes = '';
    if (opts.notes) {
      try {
        notes = readFileSync(resolve(opts.notes), 'utf8');
        logger.info(`Loaded notes from: ${opts.notes} (${notes.length} chars)`);
      } catch (err) {
        logger.error(`Cannot read notes file: ${opts.notes}: ${err.message}`);
        process.exit(1);
      }
    }

    try {
      const result = await generateVideo({
        topic: opts.topic,
        notes,
        voicePreset: opts.voice,
        runId: opts.runId,
        audience: opts.audience,
        mockSpeech: opts.mockSpeech,
      });

      console.log('\n✓ Video generated successfully!');
      console.log(`  Output : runs/${result.runId}/output.mp4`);
      console.log(`  Duration: ${result.timeline.durationSeconds.toFixed(1)}s`);
      console.log(`  QA     : ${result.qaReport.passed ? 'PASSED' : 'FAILED'}`);
      if (!result.qaReport.passed) {
        console.log('  Issues:');
        for (const issue of result.qaReport.issues) {
          console.log(`    • ${issue}`);
        }
      }
      process.exit(result.qaReport.passed ? 0 : 1);
    } catch (err) {
      logger.error(`Generation failed: ${err.message}`);
      if (process.env.DEBUG) console.error(err.stack);
      process.exit(1);
    }
  });

// ─── approve ─────────────────────────────────────────────────────────────────
program
  .command('approve')
  .description('Approve a reviewed storyboard plan to advance pipeline')
  .requiredOption('-r, --run-id <id>', 'Run ID to approve')
  .option('-h, --hash <hash>', 'Expected plan hash prefix')
  .option('-b, --by <name>', 'Approver name', 'developer')
  .action(async (opts) => {
    try {
      const res = await approvePlan({
        runId: opts.runId,
        planHash: opts.hash,
        approvedBy: opts.by,
      });
      console.log(`\n✓ Plan approved for run: ${res.runId}`);
      console.log(`  Hash: ${res.planHash}`);
      console.log(`  Next: npm run pipeline -- generate --topic "<topic>" --run-id ${res.runId}\n`);
      process.exit(0);
    } catch (err) {
      logger.error(`Approval failed: ${err.message}`);
      process.exit(1);
    }
  });

// ─── plan ─────────────────────────────────────────────────────────────────────
program
  .command('plan')
  .description('Generate and review a storyboard plan without rendering')
  .requiredOption('-t, --topic <topic>', 'Educational topic')
  .option('-n, --notes <file>', 'Path to reference notes file')
  .option('-v, --voice <preset>', 'Voice preset', DEFAULT_VOICE_PRESET)
  .option('-a, --audience <desc>', 'Target audience', 'General adult learners')
  .action(async (opts) => {
    let notes = '';
    if (opts.notes) {
      try {
        notes = readFileSync(resolve(opts.notes), 'utf8');
      } catch (err) {
        logger.error(`Cannot read notes file: ${err.message}`);
        process.exit(1);
      }
    }

    try {
      const { runId, plan, planHash } = await generatePlanOnly({
        topic: opts.topic,
        notes,
        voicePreset: opts.voice,
        audience: opts.audience,
      });

      console.log(`\n✓ Plan generated: runs/${runId}/plan.json`);
      console.log(`  Title: ${plan.title}`);
      console.log(`  Hash: ${planHash.slice(0, 16)}…`);
      console.log(`  Scenes (${plan.scenes.length}):`);
      let wordTotal = 0;
      for (const s of plan.scenes) {
        const wc = s.narration.trim().split(/\s+/).length;
        wordTotal += wc;
        console.log(`    [${s.visual.component.padEnd(14)}] ${s.id.padEnd(30)} ~${wc}w`);
      }
      console.log(`  Total narration: ~${wordTotal} words (~${Math.round(wordTotal / 2.5)}s at natural pace)`);
      console.log(`\nReview plan.json then run: npm run pipeline -- generate --topic "${opts.topic}" --run-id ${runId}`);
    } catch (err) {
      logger.error(`Plan generation failed: ${err.message}`);
      process.exit(1);
    }
  });

// ─── resume ───────────────────────────────────────────────────────────────────
program
  .command('resume')
  .description('Resume a failed or interrupted pipeline run')
  .requiredOption('-r, --run-id <id>', 'Run ID to resume')
  .option('-v, --voice <preset>', 'Override voice preset')
  .action(async (opts) => {
    // Load manifest to get original topic/voice
    const { readJson } = await import('../utils/utils.js');
    const manifestPath = join('runs', opts.runId, 'manifest.json');
    let manifest;
    try {
      manifest = readJson(manifestPath);
    } catch {
      logger.error(`Run not found: ${opts.runId}`);
      process.exit(1);
    }

    logger.info(`Resuming run: ${opts.runId} (was: ${manifest.state})`);

    try {
      const result = await generateVideo({
        topic: manifest.topic,
        voicePreset: opts.voice || manifest.voicePreset,
        runId: opts.runId,
      });

      console.log(`\n✓ Resume complete: runs/${result.runId}/output.mp4`);
      process.exit(result.qaReport.passed ? 0 : 1);
    } catch (err) {
      logger.error(`Resume failed: ${err.message}`);
      process.exit(1);
    }
  });

// ─── voice-sample ─────────────────────────────────────────────────────────────
program
  .command('voice-sample')
  .description('Generate audio samples to evaluate available voices')
  .option('-v, --voice <preset>', 'Specific preset to sample (default: all)')
  .action(async (opts) => {
    mkdirSync('runs/voice-samples', { recursive: true });
    const presets = opts.voice ? [opts.voice] : Object.keys(VOICE_PRESETS);

    for (const preset of presets) {
      if (!VOICE_PRESETS[preset]) {
        logger.error(`Unknown preset: ${preset}`);
        continue;
      }
      const outputPath = `runs/voice-samples/${preset}.mp3`;
      logger.info(`Generating sample for: ${preset}...`);
      try {
        await generateVoiceSample({ voicePreset: preset, outputPath });
        console.log(`  ✓ ${preset} → ${outputPath}`);
      } catch (err) {
        console.log(`  ✗ ${preset}: ${err.message}`);
      }
    }
    console.log('\nPlay the samples to evaluate voice quality before generating a full video.');
  });

// ─── list ─────────────────────────────────────────────────────────────────────
program
  .command('list')
  .description('List all pipeline runs and their status')
  .action(async () => {
    const { readdirSync } = await import('fs');
    const { readJson } = await import('../utils/utils.js');

    let runs;
    try {
      runs = readdirSync('runs').filter(f => !f.startsWith('.') && f !== 'voice-samples');
    } catch {
      console.log('No runs directory found. Run preflight first.');
      return;
    }

    if (runs.length === 0) {
      console.log('No runs found.');
      return;
    }

    console.log('\nRuns:');
    console.log('─'.repeat(90));
    for (const runId of runs.sort().reverse()) {
      try {
        const manifest = readJson(join('runs', runId, 'manifest.json'));
        const stateIcon = {
          'ready-for-review': '✓',
          'approved': '★',
          'failed': '✗',
          'running': '⟳',
          'awaiting-approval': '◎',
          'draft': '○',
        }[manifest.state] || '?';

        console.log(`${stateIcon} ${runId}`);
        console.log(`  Topic: ${manifest.topic}`);
        console.log(`  Voice: ${manifest.voicePreset} | State: ${manifest.state}`);
        console.log(`  Updated: ${manifest.updatedAt}`);
      } catch {
        console.log(`  ${runId} — cannot read manifest`);
      }
    }
    console.log('─'.repeat(90));
  });

// ─── voices ───────────────────────────────────────────────────────────────────
program
  .command('voices')
  .description('List available voice presets')
  .action(() => {
    console.log('\nAvailable voice presets:\n');
    for (const [name, config] of Object.entries(VOICE_PRESETS)) {
      console.log(`  ${name}`);
      console.log(`    Label   : ${config.label}`);
      console.log(`    Accent  : ${config.accent}`);
      console.log(`    Model   : ${config.model}`);
      console.log(`    Voice ID: ${config.voiceId}`);
      if (config.testOnly) console.log(`    ⚠ Test only — not intended for production`);
      console.log();
    }
    console.log(`Default: ${DEFAULT_VOICE_PRESET}`);
  });

// ─── Evaluate ─────────────────────────────────────────────────────────────────
program
  .command('evaluate')
  .description('Display QA report for a completed run')
  .requiredOption('-r, --run-id <id>', 'Run ID to evaluate')
  .action(async (opts) => {
    const { readJson } = await import('../utils/utils.js');
    const qaPath = join('runs', opts.runId, 'qa.json');
    try {
      const qa = readJson(qaPath);
      console.log(`\nQA Report for run: ${opts.runId}`);
      console.log(`  Status  : ${qa.passed ? 'PASSED ✓' : 'FAILED ✗'}`);
      console.log(`  Duration: ${qa.durationSeconds?.toFixed(2)}s`);
      console.log(`  Size    : ${qa.durationSeconds ? (qa.sizeBytes / 1024 / 1024).toFixed(1) + ' MB' : 'N/A'}`);
      console.log(`  Video   : ${qa.width}x${qa.height} @ ${qa.fps}fps [${qa.videoCodec}]`);
      console.log(`  Audio   : ${qa.audioCodec}`);
      console.log(`\n  Checks:`);
      for (const [k, v] of Object.entries(qa.checks)) {
        console.log(`    ${v ? '✓' : '✗'} ${k}`);
      }
      if (qa.issues?.length > 0) {
        console.log(`\n  Issues:`);
        for (const issue of qa.issues) {
          console.log(`    • ${issue}`);
        }
      }
    } catch {
      logger.error(`No QA report found for run: ${opts.runId}`);
      process.exit(1);
    }
  });

program.parse(process.argv);
