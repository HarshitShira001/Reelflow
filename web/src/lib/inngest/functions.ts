import crypto from "node:crypto";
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
import { claimRenderSlot, renewRenderSlot, releaseRenderSlot } from "../render/slots";
import { synthesizeSceneSpeech, getVoicePresetConfig } from "../render/speech";
import {
  compileTimeline,
  applyCaptionOverridesToTimeline,
  type CompiledTimeline,
  type SceneSpeechMetadata,
} from "../render/timeline";
import { enrichPlanMediaUrls } from "../render/media";
import {
  buildSpeechAssetKey,
  buildTimelineAssetKey,
  buildVideoAssetKey,
  uploadObject,
  downloadObject,
} from "../r2";
import { createStagingAsset, commitAsset } from "../assets";
import { generateId } from "../auth";

interface VideoGenerationEventData {
  jobId: string;
  projectId: string;
  ownerId: string;
}

interface TimelineBundlePayload {
  timeline: CompiledTimeline;
  plan: Record<string, unknown>;
}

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
 *  1. Validate input (check cancellation, verify project & storyboard)
 *  2. Speech synthesis per scene (pure-TS ElevenLabs + MP3 frame duration -> R2)
 *  3. Compile timeline + resolve media URLs + sync captions -> R2
 *  4. Render pipeline (fenced render slot, detached Vercel Sandbox polling or LocalRenderAdapter)
 *  5. Validate & commit (atomic ready-for-review and slot release)
 */
export const videoGenerationJob = inngest.createFunction(
  {
    id: "video-generation-job",
    name: "Video Generation Workflow",
    retries: 2,
    triggers: [{ event: "video.generation.requested" }],
    onFailure: async ({ event, error }) => {
      const origData = (event.data as { event?: { data?: VideoGenerationEventData } })?.event?.data;
      if (!origData?.jobId || !origData?.projectId) return;

      const { jobId, projectId } = origData;
      const db = await getDb();
      const job = await db.collection<JobDoc>("jobs").findOne({ _id: jobId });
      const message = error?.message || "Video generation workflow failed.";

      if (job && job.state !== "succeeded" && job.state !== "cancelled") {
        await failJob({
          jobId,
          projectId,
          error: {
            code: "GENERATION_FAILED",
            message,
            retryable: true,
          },
        }).catch(() => {});
      }

      const videoId = typeof job?.result?.videoId === "string" ? job.result.videoId : undefined;
      if (videoId) {
        await db
          .collection<VideoDoc>("videos")
          .updateOne(
            { _id: videoId, state: { $in: ["building", "validating"] } },
            { $set: { state: "failed", updatedAt: new Date() } }
          )
          .catch(() => {});
      }

      await db
        .collection("renderSlots")
        .deleteMany({ jobId })
        .catch(() => {});
    },
  },
  async ({ event, step }) => {
    const { jobId, projectId, ownerId } = event.data as VideoGenerationEventData;

    // ------------------------------------------------------------------------
    // Step 1: Validate Input & Pinned Hashes
    // ------------------------------------------------------------------------
    const step1 = await step.run("validate-input", async () => {
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true as const };
      const { job } = check;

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
        return { failed: true as const, reason: "PROJECT_NOT_FOUND" };
      }

      const videoId = typeof job.result?.videoId === "string" ? job.result.videoId : undefined;
      const video = videoId
        ? await db.collection<VideoDoc>("videos").findOne({ _id: videoId })
        : null;

      const resolvedStoryboardId = video?.storyboardId || project.currentStoryboardId;
      const storyboard = resolvedStoryboardId
        ? await db.collection<StoryboardDoc>("storyboards").findOne({ _id: resolvedStoryboardId })
        : null;
      const plan = storyboard?.content;
      const totalScenes = plan?.scenes?.length || job.progress?.totalScenes || 0;
      const now = new Date();
      const queuedDurationMs = Math.max(
        0,
        now.getTime() - (job.createdAt ? new Date(job.createdAt).getTime() : now.getTime())
      );

      await db.collection<JobDoc>("jobs").updateOne(
        { _id: jobId },
        {
          $set: {
            state: "running",
            stage: "speech",
            activeSlot: true,
            "progress.totalScenes": totalScenes || null,
            "progress.completedScenes": 0,
            "progress.currentScene": totalScenes > 0 ? 1 : null,
            "progress.currentSceneTitle": plan?.scenes?.[0]?.title || null,
            "progress.overallPercent": 5,
            "progress.renderPercent": null,
            "progress.renderedFrames": null,
            "progress.totalFrames": null,
            "progress.statusDetail": `Validated storyboard (${totalScenes} scenes). Starting narration...`,
            "progress.stageDurationsMs.queued": queuedDurationMs,
            "progress.stageStartedAt.speech": now.toISOString(),
            updatedAt: now,
          },
          $inc: { revision: 1 },
        }
      );

      return {
        valid: true as const,
        videoId,
        storyboardId: resolvedStoryboardId,
        totalScenes,
      };
    });

    if ("cancelled" in step1 || "failed" in step1) {
      return step1;
    }

    // ------------------------------------------------------------------------
    // Step 2: Speech Synthesis per Scene -> Private R2 Storage
    // ------------------------------------------------------------------------
    const step2 = await step.run("speech-synthesis", async () => {
      const speechStartMs = Date.now();
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true as const };

      const storyboard = step1.storyboardId
        ? await db.collection<StoryboardDoc>("storyboards").findOne({ _id: step1.storyboardId })
        : null;
      const plan = storyboard?.content;
      const sceneAudioList: SceneSpeechMetadata[] = [];

      if (plan?.scenes?.length) {
        const voicePreset = getVoicePresetConfig(plan.voicePreset || "indian-english-male").preset;

        for (let i = 0; i < plan.scenes.length; i++) {
          const currentJob = await db.collection<JobDoc>("jobs").findOne({ _id: jobId });
          if (currentJob?.state === "cancel_requested" || currentJob?.state === "cancelled") {
            await markJobCancelled({ jobId, projectId });
            return { cancelled: true as const };
          }

          const scene = plan.scenes[i];

          await updateJobProgress({
            jobId,
            stage: "speech",
            progress: {
              completedScenes: i,
              totalScenes: plan.scenes.length,
              currentScene: i + 1,
              currentSceneTitle: scene.title || null,
              overallPercent: 5 + Math.round((i / plan.scenes.length) * 20),
              statusDetail: `Creating narration for scene ${i + 1} of ${plan.scenes.length}: ${scene.title || scene.id}`,
            },
          });

          const audioResult = await synthesizeSceneSpeech({
            sceneId: scene.id,
            narration: scene.narration,
            pronunciation: scene.pronunciation || [],
            voicePreset,
          });

          const speechAssetId = generateId("ast");
          const audioR2Key = buildSpeechAssetKey({
            ownerId,
            projectId,
            jobId,
            assetId: speechAssetId,
          });

          const uploadRes = await uploadObject({
            objectKey: audioR2Key,
            body: audioResult.audioBuffer,
            contentType: "audio/mpeg",
            expectedSha256: audioResult.sha256,
          });

          const staged = await createStagingAsset({
            ownerId,
            projectId,
            parentId: jobId,
            kind: "speech_mp3",
            objectKey: audioR2Key,
            sha256: uploadRes.sha256,
            bytes: uploadRes.bytes,
            contentType: "audio/mpeg",
            producerFingerprint: audioResult.fingerprint,
          });

          await commitAsset({
            ownerId,
            assetId: staged.id,
            sha256: uploadRes.sha256,
          });

          sceneAudioList.push({
            sceneId: scene.id,
            audioR2Key,
            durationSeconds: audioResult.durationSeconds,
            wordTimings: audioResult.wordTimings,
            fingerprint: audioResult.fingerprint,
            sha256: uploadRes.sha256,
          });

          await updateJobProgress({
            jobId,
            progress: {
              completedScenes: i + 1,
              totalScenes: plan.scenes.length,
              currentScene: i + 1,
              currentSceneTitle: scene.title || null,
              overallPercent: 5 + Math.round(((i + 1) / plan.scenes.length) * 20),
              statusDetail: `Narration completed for scene ${i + 1} of ${plan.scenes.length}`,
            },
          });
        }
      }

      const speechDurationMs = Math.max(0, Date.now() - speechStartMs);
      await updateJobProgress({
        jobId,
        stage: "compile",
        progress: {
          overallPercent: 25,
          statusDetail: "Timing visuals, compiling captions & resolving stock media...",
        },
        stageDurationsMsUpdate: { speech: speechDurationMs },
        stageStartedAtUpdate: { compile: new Date().toISOString() },
      });
      return { speechComplete: true as const, sceneAudioList };
    });

    if ("cancelled" in step2) {
      return step2;
    }

    // ------------------------------------------------------------------------
    // Step 3: Compile Timeline, Resolve Media URLs & Sync Captions -> Private R2
    // ------------------------------------------------------------------------
    const step3 = await step.run("compile-timeline", async () => {
      const compileStartMs = Date.now();
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true as const };

      const storyboard = step1.storyboardId
        ? await db.collection<StoryboardDoc>("storyboards").findOne({ _id: step1.storyboardId })
        : null;
      const plan = storyboard?.content;
      const videoId = step1.videoId;
      const video = videoId
        ? await db.collection<VideoDoc>("videos").findOne({ _id: videoId })
        : null;

      let compiledTimeline: CompiledTimeline = {
        schemaVersion: 1,
        fps: 30,
        width: 1080,
        height: 1920,
        totalFrames: 2250,
        durationSeconds: 75,
        planHash: storyboard?.contentHash || "hash_default",
        compilerVersion: "2.0.0",
        scenes: [],
        allCaptions: [],
      };
      let enrichedPlan: Record<string, unknown> = { title: "Video Explainer", scenes: [] };
      const sceneAudioR2Keys: Record<string, string> = {};

      if (plan?.scenes?.length && step2.sceneAudioList.length === plan.scenes.length) {
        const baseTimeline = compileTimeline({
          plan,
          sceneAudioList: step2.sceneAudioList,
          planHash: storyboard?.contentHash || "hash_default",
        });

        const captionOverrides = Array.isArray(video?.renderSpec?.captionOverrides)
          ? (video.renderSpec.captionOverrides as Array<{ sceneId: string; displayText: string }>)
          : undefined;
        compiledTimeline = applyCaptionOverridesToTimeline(baseTimeline, captionOverrides);

        for (const audioItem of step2.sceneAudioList) {
          if (audioItem.audioR2Key) {
            sceneAudioR2Keys[audioItem.sceneId] = audioItem.audioR2Key;
          }
        }

        enrichedPlan = (await enrichPlanMediaUrls(plan)) as unknown as Record<string, unknown>;

        if (videoId) {
          await db.collection("captions").updateOne(
            { videoId },
            {
              $set: {
                schemaVersion: 1,
                videoId,
                scenes: compiledTimeline.scenes.map((s, idx) => ({
                  sceneId: s.sceneId,
                  captions: compiledTimeline.allCaptions
                    .filter((c) => c.sceneId === s.sceneId)
                    .map((c, cIdx) => ({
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
        }
      }

      const bundlePayload: TimelineBundlePayload = {
        timeline: compiledTimeline,
        plan: enrichedPlan,
      };
      const bundleBuffer = Buffer.from(JSON.stringify(bundlePayload), "utf8");
      const bundleSha256 = crypto.createHash("sha256").update(bundleBuffer).digest("hex");

      const timelineAssetKey = buildTimelineAssetKey({
        ownerId,
        projectId,
        jobId,
        assetId: generateId("ast"),
      });

      const uploadRes = await uploadObject({
        objectKey: timelineAssetKey,
        body: bundleBuffer,
        contentType: "application/json",
        expectedSha256: bundleSha256,
      });

      const stagedTimeline = await createStagingAsset({
        ownerId,
        projectId,
        parentId: videoId || jobId,
        kind: "timeline_json",
        objectKey: timelineAssetKey,
        sha256: uploadRes.sha256,
        bytes: uploadRes.bytes,
        contentType: "application/json",
      });

      const committedTimeline = await commitAsset({
        ownerId,
        assetId: stagedTimeline.id,
        sha256: uploadRes.sha256,
      });

      if (videoId) {
        await db.collection<VideoDoc>("videos").updateOne(
          { _id: videoId },
          { $set: { timelineAssetId: committedTimeline.id, updatedAt: new Date() } }
        );
      }

      const compileDurationMs = Math.max(0, Date.now() - compileStartMs);
      await updateJobProgress({
        jobId,
        stage: "render",
        progress: {
          overallPercent: 30,
          renderPercent: 0,
          renderedFrames: 0,
          totalFrames: compiledTimeline.totalFrames,
          completedScenes: 0,
          currentScene: compiledTimeline.scenes.length > 0 ? 1 : null,
          currentSceneTitle: plan?.scenes?.[0]?.title || null,
          statusDetail: `Timeline compiled (${compiledTimeline.totalFrames.toLocaleString()} frames). Starting video renderer...`,
        },
        stageDurationsMsUpdate: { compile: compileDurationMs },
        stageStartedAtUpdate: { render: new Date().toISOString() },
      });

      return {
        compiled: true as const,
        timelineR2Key: timelineAssetKey,
        totalFrames: compiledTimeline.totalFrames,
        durationSeconds: compiledTimeline.durationSeconds,
        sceneAudioR2Keys,
      };
    });

    if ("cancelled" in step3) {
      return step3;
    }

    // ------------------------------------------------------------------------
    // Step 4: Detached Render Execution (Vercel Sandbox or LocalRenderAdapter)
    // ------------------------------------------------------------------------
    const startRes = await step.run("start-render", async () => {
      const db = await getDb();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) return { cancelled: true as const };

      const videoId = step1.videoId;
      const video = videoId
        ? await db.collection<VideoDoc>("videos").findOne({ _id: videoId })
        : null;

      const attemptId = generateId("att");
      const assetId = generateId("ast");

      const slotClaim = await claimRenderSlot({
        ownerId,
        jobId,
        attemptId,
        leaseSeconds: 300,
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

        const downloadedBundle = await downloadObject({ objectKey: step3.timelineR2Key });
        const parsedBundle = JSON.parse(downloadedBundle.body.toString("utf8")) as TimelineBundlePayload;

        const adapter = getRenderAdapter();
        const attempt = await adapter.start({
          jobId,
          attemptId,
          ownerId,
          projectId,
          videoId: videoId || "vid_default",
          timeline: parsedBundle.timeline as unknown as Parameters<typeof adapter.start>[0]["timeline"],
          plan: parsedBundle.plan,
          renderSpec: video?.renderSpec || {},
          renderSpecHash: video?.renderSpecHash || "spec_default",
          outputR2Key,
          timelineR2Key: step3.timelineR2Key,
          sceneAudioR2Keys: step3.sceneAudioR2Keys,
        });

        return {
          started: true as const,
          attemptId,
          sandboxId: attempt.sandboxId,
          isAsyncSandbox: !attempt.sandboxId.startsWith("local-sandbox-"),
        };
      } catch (err) {
        await releaseRenderSlot({ attemptId }).catch(() => {});
        throw err;
      }
    });

    if ("cancelled" in startRes) {
      return startRes;
    }

    const attemptId = startRes.attemptId;

    if (startRes.isAsyncSandbox) {
      let completed = false;
      const maxPolls = 60; // 60 * 15s = 15 minutes max

      for (let i = 0; i < maxPolls; i++) {
        await step.sleep(`wait-render-${i}`, "15s");

        const poll = await step.run(`poll-render-${i}`, async () => {
          const db = await getDb();
          const check = await loadActiveJobOrCancel(db, jobId, projectId);
          if (check.cancelled) {
            await getRenderAdapter().cancel(attemptId).catch(() => {});
            await releaseRenderSlot({ attemptId }).catch(() => {});
            return { cancelled: true as const };
          }

          await renewRenderSlot({ attemptId, extendSeconds: 180 }).catch(() => {});
          const st = await getRenderAdapter().status(attemptId);
          return {
            cancelled: false as const,
            state: st.state,
            error: st.error,
          };
        });

        if (poll.cancelled) {
          return { cancelled: true };
        }
        if (poll.state === "failed") {
          await step.run("cleanup-failed-render", async () => {
            await getRenderAdapter().cancel(attemptId).catch(() => {});
            await releaseRenderSlot({ attemptId }).catch(() => {});
          });
          throw new Error(poll.error || "Sandbox render failed");
        }
        if (poll.state === "completed") {
          completed = true;
          break;
        }
      }

      if (!completed) {
        await step.run("timeout-render", async () => {
          await getRenderAdapter().cancel(attemptId).catch(() => {});
          await releaseRenderSlot({ attemptId }).catch(() => {});
        });
        throw new Error("Render exceeded 15-minute sandbox deadline.");
      }
    }

    const collectRes = await step.run("collect-render", async () => {
      const renderStartMs = Date.now();
      const db = await getDb();
      const adapter = getRenderAdapter();
      const check = await loadActiveJobOrCancel(db, jobId, projectId);
      if (check.cancelled) {
        await adapter.cancel(attemptId).catch(() => {});
        await releaseRenderSlot({ attemptId }).catch(() => {});
        return { cancelled: true as const };
      }

      try {
        const renderResult = await adapter.collect(attemptId);
        const stageStartIso = check.job.progress?.stageStartedAt?.render;
        const effectiveStartMs = stageStartIso ? new Date(stageStartIso).getTime() : renderStartMs;
        const renderDurationMs = Math.max(0, Date.now() - effectiveStartMs);

        await updateJobProgress({
          jobId,
          stage: "validate",
          progress: {
            renderPercent: 100,
            renderedFrames: step3.totalFrames,
            totalFrames: step3.totalFrames,
            completedScenes: step1.totalScenes,
            currentScene: step1.totalScenes || null,
            overallPercent: 95,
            statusDetail: "Checking rendered MP4 quality & committing assets...",
          },
          stageDurationsMsUpdate: { render: renderDurationMs },
          stageStartedAtUpdate: { validate: new Date().toISOString() },
        });

        return {
          rendered: true as const,
          renderResult,
        };
      } finally {
        await releaseRenderSlot({ attemptId }).catch(() => {});
      }
    });

    if ("cancelled" in collectRes) {
      return collectRes;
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
      const renderResult = collectRes.renderResult;

      if (videoId && renderResult) {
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
      }

      const validateStartIso = job.progress?.stageStartedAt?.validate;
      const validateDurationMs = validateStartIso
        ? Math.max(0, Date.now() - new Date(validateStartIso).getTime())
        : 0;
      await updateJobProgress({
        jobId,
        stageDurationsMsUpdate: { validate: validateDurationMs },
      });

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
  async ({ step }) => {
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
