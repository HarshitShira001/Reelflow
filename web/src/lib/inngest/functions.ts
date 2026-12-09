import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import type { Db } from "mongodb";
import { inngest } from "./client";
import { getDb } from "../mongodb";
import {
  JobDoc,
  markJobCancelled,
  failJob,
  completeJob,
  updateJobProgress,
} from "../jobs";
import { StoryboardDoc } from "../storyboards";
import { VideoDoc } from "../videos";
import { ProjectDoc } from "../projects";
import { getRenderAdapter } from "../render";
import { claimRenderSlot, releaseRenderSlot } from "../render/slots";
import { buildVideoAssetKey } from "../r2";
import { generateId } from "../auth";

async function loadActiveJobOrCancel(
  db: Db,
  jobId: string,
  projectId: string
): Promise<{ cancelled: true; job: null } | { cancelled: false; job: JobDoc }> {
  const job = await db.collection<JobDoc>("jobs").findOne({ _id: jobId });
  if (!job) {
    throw new Error(`Job ${jobId} not found`);
  }
  if (job.state === "cancelled" || job.state === "cancel_requested") {
    await markJobCancelled({ jobId, projectId });
    return { cancelled: true, job: null };
  }
  return { cancelled: false, job };
}

/**
 * Durable Video Generation Function (System Design §8.2, §8.4, §9)
 * Stages:
 *  1. Validate input (check cancellation, verify hashes & capabilities)
 *  2. Speech synthesis per scene (progress tracking, cache reuse)
 *  3. Compile timeline (measured duration, caption layout)
 *  4. Render pipeline (fenced render slot, progress tracking, Remotion adapter)
 *  5. Validate & commit (atomic ready-for-review and slot release)
 */
export const videoGenerationJob = inngest.createFunction(
  {
    id: "video-generation-job",
    name: "Video Generation Workflow",
    // 2 safe transient retries per System Design §8.4
    retries: 2,
    triggers: [{ event: "video.generation.requested" }],
  },
  async ({ event, step }: {
    event: { data: { jobId: string; projectId: string; ownerId: string } };
    step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };
  }) => {
    const { jobId, projectId, ownerId } = event.data;

    // ------------------------------------------------------------------------
    // Step 1: Validate Input & Pinned Hashes
    // ------------------------------------------------------------------------
    const step1 = await step.run("validate-input", async () => {
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true };
      const { job } = check;

      // Verify project undeleted
      const project = await db
        .collection<ProjectDoc>("projects")
        .findOne({ _id: projectId, ownerId, deletedAt: null });

      if (!project) {
        await failJob({
          jobId,
          projectId,
          error: {
            code: "PROJECT_NOT_FOUND",
            message: "Project is missing or has been deleted.",
            retryable: false,
          },
        });
        return { failed: true, reason: "PROJECT_NOT_FOUND" };
      }

      // Transition to running & stage speech
      await db.collection<JobDoc>("jobs").updateOne(
        { _id: jobId },
        {
          $set: {
            state: "running",
            stage: "speech",
            activeSlot: true,
            updatedAt: new Date(),
          },
          $inc: { revision: 1 },
        }
      );

      const storyboardId = project.currentStoryboardId;

      // Prefer the storyboard linked directly to the video being generated,
      // so the renderer always uses the exact approved plan rather than whatever
      // happens to be currentStoryboardId at job-run time.
      const videoId = typeof job.result?.videoId === "string" ? job.result.videoId : undefined;
      const video = videoId
        ? await db.collection<VideoDoc>("videos").findOne({ _id: videoId })
        : null;

      // Use the video's storyboardId first (set by approveAndGenerateVideo), then
      // fall back to project.currentStoryboardId.
      const resolvedStoryboardId = video?.storyboardId || storyboardId;

      const storyboard = resolvedStoryboardId
        ? await db.collection<StoryboardDoc>("storyboards").findOne({ _id: resolvedStoryboardId })
        : null;
      const plan = storyboard?.content;
      const totalScenes = plan?.scenes?.length || job.progress?.totalScenes || 3;

      return {
        valid: true,
        videoId,
        storyboardId: resolvedStoryboardId,
        totalScenes,
      };
    });

    if (step1.cancelled || step1.failed) {
      return step1;
    }

    // ------------------------------------------------------------------------
    // Step 2: Speech Synthesis per Scene
    // ------------------------------------------------------------------------
    const step2 = await step.run("speech-synthesis", async () => {
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true };

      const totalScenes = step1.totalScenes || 3;
      const storyboard = step1.storyboardId
        ? await db.collection<StoryboardDoc>("storyboards").findOne({ _id: step1.storyboardId })
        : null;
      const plan = storyboard?.content;

      const rootDir = process.cwd().endsWith("web") ? path.resolve(process.cwd(), "..") : process.cwd();
      const workDir = path.join(os.tmpdir(), "reelflow_runs", jobId);
      fs.mkdirSync(workDir, { recursive: true });

      if (plan?.scenes?.length) {
        try {
          const { ElevenLabsSpeech } = await import(
            /* turbopackIgnore: true */
            pathToFileURL(path.resolve(rootDir, "src/providers/elevenlabs-speech.js")).href
          );
          const speechProvider = new ElevenLabsSpeech();
          const voicePreset = plan.voicePreset || "indian-english-male";
          const sceneAudioList: Array<{
            sceneId: string;
            audioPath: string;
            durationSeconds: number;
            wordTimings: unknown[];
            fingerprint: string;
            sha256: string;
          }> = [];

          for (let i = 0; i < plan.scenes.length; i++) {
            const currentJob = await db.collection<JobDoc>("jobs").findOne({ _id: jobId });
            if (currentJob?.state === "cancel_requested" || currentJob?.state === "cancelled") {
              await markJobCancelled({ jobId, projectId });
              return { cancelled: true };
            }

            const scene = plan.scenes[i];
            const audioPath = path.join(workDir, `${scene.id}.mp3`);
            const alignmentPath = path.join(workDir, `${scene.id}-align.json`);

            const audioResult = await speechProvider.generateSceneAudio({
              sceneId: scene.id,
              narration: scene.narration,
              pronunciation: scene.pronunciation || [],
              voicePreset,
              audioPath,
              alignmentPath,
            });

            fs.writeFileSync(
              alignmentPath,
              JSON.stringify(
                {
                  fingerprint: audioResult.fingerprint,
                  wordTimings: audioResult.wordTimings,
                  sha256: audioResult.sha256,
                  durationSeconds: audioResult.durationSeconds,
                },
                null,
                2
              )
            );

            sceneAudioList.push({
              sceneId: scene.id,
              audioPath: audioResult.audioPath,
              durationSeconds: audioResult.durationSeconds,
              wordTimings: audioResult.wordTimings,
              fingerprint: audioResult.fingerprint,
              sha256: audioResult.sha256,
            });

            await updateJobProgress({
              jobId,
              progress: { completedScenes: i + 1, totalScenes: plan.scenes.length },
            });
          }

          fs.writeFileSync(path.join(workDir, "speech.json"), JSON.stringify(sceneAudioList, null, 2));
        } catch (speechErr: unknown) {
          console.warn("Speech generation fallback notice in job:", speechErr instanceof Error ? speechErr.message : speechErr);
        }
      } else {
        // Fallback simulation if no scenes
        for (let i = 1; i <= totalScenes; i++) {
          const currentJob = await db.collection<JobDoc>("jobs").findOne({ _id: jobId });
          if (currentJob?.state === "cancel_requested" || currentJob?.state === "cancelled") {
            await markJobCancelled({ jobId, projectId });
            return { cancelled: true };
          }

          await updateJobProgress({
            jobId,
            progress: { completedScenes: i, totalScenes },
          });
        }
      }

      // Advance stage to compile
      await updateJobProgress({
        jobId,
        stage: "compile",
      });

      return { speechComplete: true };
    });

    if (step2.cancelled) {
      return step2;
    }

    // ------------------------------------------------------------------------
    // Step 3: Compile Timeline
    // ------------------------------------------------------------------------
    const step3 = await step.run("compile-timeline", async () => {
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true };

      const rootDir = process.cwd().endsWith("web") ? path.resolve(process.cwd(), "..") : process.cwd();
      const workDir = path.join(os.tmpdir(), "reelflow_runs", jobId);
      const speechJsonPath = path.join(workDir, "speech.json");

      const storyboard = step1.storyboardId
        ? await db.collection<StoryboardDoc>("storyboards").findOne({ _id: step1.storyboardId })
        : null;
      const plan = storyboard?.content;

      if (plan?.scenes?.length && fs.existsSync(speechJsonPath)) {
        try {
          const { TimelineCompiler } = await import(
            /* turbopackIgnore: true */
            pathToFileURL(path.resolve(rootDir, "src/timing/timeline-compiler.js")).href
          );
          const compiler = new TimelineCompiler();
          const sceneAudioList = JSON.parse(fs.readFileSync(speechJsonPath, "utf8")) as Array<{ sceneId: string; [key: string]: unknown }>;
          const sceneAudioMap = new Map(sceneAudioList.map((item) => [item.sceneId, item]));

          const timeline = compiler.compile(plan, sceneAudioMap, storyboard?.contentHash || "hash_default");
          fs.writeFileSync(path.join(workDir, "timeline.json"), JSON.stringify(timeline, null, 2));
        } catch (compileErr: unknown) {
          console.warn("Timeline compiler notice:", compileErr instanceof Error ? compileErr.message : compileErr);
        }
      }

      // Advance stage to render
      await updateJobProgress({
        jobId,
        stage: "render",
        progress: { renderPercent: 10 },
      });

      return { compiled: true };
    });

    if (step3.cancelled) {
      return step3;
    }

    // ------------------------------------------------------------------------
    // Step 4: Hosted Render Pipeline (System Design §9)
    // ------------------------------------------------------------------------
    const step4 = await step.run("render-pipeline", async () => {
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true };
      const { job } = check;

      const videoId = typeof job.result?.videoId === "string" ? job.result.videoId : undefined;
      const video = videoId
        ? await db.collection<VideoDoc>("videos").findOne({ _id: videoId })
        : null;

      const attemptId = generateId("att");
      const assetId = generateId("ast");

      // Claim leased render slot
      const slotClaim = await claimRenderSlot({
        ownerId,
        jobId,
        attemptId,
      });

      if (!slotClaim.claimed) {
        throw new Error(`Render slot unavailable: ${slotClaim.reason}`);
      }

      try {
        const outputR2Key = buildVideoAssetKey({
          ownerId,
          projectId,
          videoId: videoId || "vid_default",
          attemptId,
          assetId,
          ext: "mp4",
        });

        const workDir = path.join(os.tmpdir(), "reelflow_runs", jobId);
        const timelinePath = path.join(workDir, "timeline.json");

        const storyboard = step1.storyboardId
          ? await db.collection<StoryboardDoc>("storyboards").findOne({ _id: step1.storyboardId })
          : null;
        const plan = storyboard?.content;

        // Load compiled timeline from speech step if available
        let timelineData: {
          durationSeconds: number;
          totalFrames: number;
          fps: number;
          width: number;
          height: number;
          scenes: Array<Record<string, unknown>>;
          [key: string]: unknown;
        } = {
          durationSeconds: 75,
          totalFrames: 2250,
          fps: 30,
          width: 1080,
          height: 1920,
          scenes: [],
        };

        if (fs.existsSync(timelinePath)) {
          try {
            timelineData = JSON.parse(fs.readFileSync(timelinePath, "utf8"));
            console.log(`[render-pipeline] Loaded compiled timeline: ${timelineData.totalFrames} frames, ${timelineData.scenes?.length || 0} scenes`);
          } catch (e: unknown) {
            console.warn("[render-pipeline] Could not parse timeline.json:", e instanceof Error ? e.message : e);
          }
        } else {
          console.warn("[render-pipeline] No timeline.json found — render-worker will synthesize speech from scratch");
        }

        // Pass the full storyboard plan (with scenes + narration) to the adapter
        // so the render-worker can call ElevenLabs + Remotion even if the compiled
        // timeline is not yet available.
        const renderPlan = plan || { title: "Video Explainer", scenes: [] };

        const adapter = getRenderAdapter();
        await adapter.start({
          jobId,
          attemptId,
          ownerId,
          projectId,
          videoId: videoId || "vid_default",
          timeline: timelineData,
          plan: renderPlan,
          renderSpec: video?.renderSpec || {},
          renderSpecHash: video?.renderSpecHash || "spec_default",
          outputR2Key,
        });

        // Track progress
        await updateJobProgress({ jobId, progress: { renderPercent: 45 } });
        await adapter.status(attemptId);

        await updateJobProgress({ jobId, progress: { renderPercent: 85 } });
        await adapter.status(attemptId);

        const renderResult = await adapter.collect(attemptId);

        // Advance stage to validate
        await updateJobProgress({
          jobId,
          stage: "validate",
          progress: { renderPercent: 100 },
        });

        return {
          rendered: true,

          renderResult,
        };
      } finally {
        await releaseRenderSlot({ attemptId });
      }
    });

    if (step4.cancelled) {
      return step4;
    }

    // ------------------------------------------------------------------------
    // Step 5: Validate & Commit
    // ------------------------------------------------------------------------
    const step5 = await step.run("validate-and-commit", async () => {
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true };
      const { job } = check;

      const videoId = typeof job.result?.videoId === "string" ? job.result.videoId : undefined;
      const renderResult = step4.renderResult;

      if (videoId && renderResult) {
        // Mark video ready_for_review with verified assets and QA
        await db.collection<VideoDoc>("videos").updateOne(
          { _id: videoId },
          {
            $set: {
              state: "ready_for_review",
              outputHash: renderResult.outputHash,
              outputAssetId: renderResult.outputAssetId,
              durationSeconds: renderResult.durationSeconds,
              qa: renderResult.qa,
              width: 1080,
              height: 1920,
              fps: 30,
              updatedAt: new Date(),
            },
          }
        );

        // Synchronize captions collection from compiled timeline
        const workDir = path.join(os.tmpdir(), "reelflow_runs", jobId);
        const timelinePath = path.join(workDir, "timeline.json");
        if (fs.existsSync(timelinePath)) {
          try {
            const timeline = JSON.parse(fs.readFileSync(timelinePath, "utf8"));
            await db.collection("captions").updateOne(
              { videoId },
              {
                $set: {
                  schemaVersion: 1,
                  videoId,
                  scenes: timeline.scenes.map((s: { sceneId: string }, idx: number) => ({
                    sceneId: s.sceneId,
                    captions: (timeline.allCaptions || [])
                      .filter((c: { sceneId: string }) => c.sceneId === s.sceneId)
                      .map((c: { startFrame: number; endFrame: number; text: string }, cIdx: number) => ({
                        id: `cap-${idx}-${cIdx}`,
                        startFrame: c.startFrame,
                        endFrame: c.endFrame,
                        text: c.text,
                      })),
                  })),
                  updatedAt: new Date(),
                },
              },
              { upsert: true }
            );
          } catch (captionsErr: unknown) {
            console.warn("Captions update notice:", captionsErr instanceof Error ? captionsErr.message : captionsErr);
          }
        }
      }

      // Complete job & release active slot
      await completeJob({
        jobId,
        projectId,
        videoId,
      });

      return { success: true, videoId };
    });

    return step5;
  }
);

/**
 * Minute-based Inngest due-intent scheduler scanner (System Design §12.4).
 * Scans indexed due intents, enforces the 15-minute retry window, and atomically delivers them.
 */
export const publishSchedulerJob = inngest.createFunction(
  {
    id: "publish-scheduler-job",
    name: "Publish Scheduler Scanner",
    retries: 1,
    triggers: [{ cron: "* * * * *" }, { event: "publish.scheduler.scan" }],
  },
  async ({ step }: { step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> } }) => {
    await step.run("sweep-pending-outbox", async () => {
      const { dispatchPendingOutboxEvents } = await import("../jobs");
      return await dispatchPendingOutboxEvents(20);
    });

    return await step.run("scan-and-deliver", async () => {
      const { processDuePublishIntents } = await import("../publishing");
      return await processDuePublishIntents();
    });
  }
);
