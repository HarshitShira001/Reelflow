"use client";

/**
 * F15 — GeneratingVideosScreen
 * Implements Stitch Screen 08: web/stitch-screens/08_project_generating_videos.html
 *
 * - Integrated with AppNav for consistent brand header, breadcrumbs, 4-step stepper, and session user menu (Parteek)
 * - Live Job Polling via GET /api/jobs/:id every 2.5 seconds
 * - Project details via GET /api/projects/:id and GET /api/projects/:id/draft
 * - Storyboard scene details via GET /api/storyboards/:id
 * - 4 Visual States matching Stitch Screen 08:
 *     State A: In Progress (5-stage dynamic pipeline, active node, 9:16 vertical canvas simulation)
 *     State B: Ready for Review (interactive preview player, video specs, download MP4, approve CTA)
 *     State C: Generation Failed (error details, retry recovery with CAS, preserved assets grid)
 *     State D: Revision Rendering (active revision note, dual reference frame, cached baseline)
 * - Auto-redirect to `/projects/${projectId}/review?video=${videoId}` upon job success
 * - Cancel generation workflow via POST /api/jobs/:id/cancel with expectedRevision
 * - Retry workflow via POST /api/jobs/:id/retry with expectedRevision & acknowledgePossibleProviderRepeat
 * - Reviewer simulator toggle bar (visible when ?simulator=true or via review controls)
 */

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import AppNav from "@/components/AppNav";
import { downloadMediaAsset, formatSeconds } from "@/lib/ui-format";

// ─── Types ───────────────────────────────────────────────────────────────────

interface JobProgress {
  stage?: string;
  renderPercent?: number | null;
  overallPercent?: number | null;
  completedScenes?: number | null;
  totalScenes?: number | null;
  currentScene?: number | null;
  currentSceneTitle?: string | null;
  currentFrame?: number | null;
  renderedFrames?: number | null;
  totalFrames?: number | null;
  statusDetail?: string | null;
  stageStartedAt?: Record<string, string> | null;
  stageDurationsMs?: Record<string, number> | null;
}

interface JobDocView {
  id: string;
  projectId: string;
  ownerId?: string;
  type: string;
  kind?: string;
  state: "queued" | "running" | "cancel_requested" | "succeeded" | "failed" | "cancelled" | "needs_input";
  stage?: "queued" | "planning" | "speech" | "compile" | "render" | "validate" | "finalize" | "cleanup";
  revision?: number;
  attempt?: number;
  progress?: JobProgress;
  result?: {
    videoId?: string;
    outputAssetId?: string;
    durationSeconds?: number;
  } | null;
  error?: {
    code?: string;
    message?: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
  } | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

interface ProjectView {
  id: string;
  title?: string;
  name?: string;
  revision?: number;
  draftRevision?: number;
  activeJobId?: string | null;
  currentStoryboardId?: string | null;
  latestReadyVideoId?: string | null;
  selectedVideoId?: string | null;
}

interface DraftView {
  topic?: string;
  audience?: string;
  notes?: string;
  voicePreset?: string;
}

interface StoryboardScene {
  id: string;
  title?: string;
  script?: string;
  narration?: string;
  durationSeconds?: number;
}

interface StoryboardView {
  id: string;
  title?: string;
  scenes?: StoryboardScene[];
  content?: {
    title?: string;
    scenes?: StoryboardScene[];
  };
}

interface VideoDocView {
  id: string;
  durationSeconds?: number | null;
  outputAssetId?: string | null;
  outputHash?: string | null;
  renderSpecHash?: string;
  state?: string;
  voice?: {
    preset?: string;
    label?: string;
    accent?: string;
  };
}

type StudioStateKey = "inprogress" | "ready" | "failed" | "revision";

// ─── Component ────────────────────────────────────────────────────────────────

// ─── Helpers ──────────────────────────────────────────────────────────────────

export default function GeneratingVideosScreen({ projectId = "demo" }: { projectId?: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialJobId = searchParams.get("jobId") || searchParams.get("job");
  const videoIdParam = searchParams.get("video");
  const isSimulatorMode = searchParams.get("simulator") === "true";

  // Data states
  const [currentJobId, setCurrentJobId] = useState<string | null>(initialJobId);
  const [job, setJob] = useState<JobDocView | null>(null);
  const [project, setProject] = useState<ProjectView | null>(null);
  const [draft, setDraft] = useState<DraftView | null>(null);
  const [storyboard, setStoryboard] = useState<StoryboardView | null>(null);
  const [video, setVideo] = useState<VideoDocView | null>(null);
  const [studioState, setStudioState] = useState<StudioStateKey>("inprogress");
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // Ready state player state
  const [isPlaying, setIsPlaying] = useState(false);
  const [playerProgress, setPlayerProgress] = useState(0);
  const [currentTimeSeconds, setCurrentTimeSeconds] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [showCaptions, setShowCaptions] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [videoBytes, setVideoBytes] = useState<number | null>(null);
  const [streamDuration, setStreamDuration] = useState<number | null>(null);
  const [approving, setApproving] = useState(false);
  const [captionPhrases, setCaptionPhrases] = useState<Array<{ id: string; text: string; startSec: number; endSec: number }>>([]);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Live 1s clock while generation is running so elapsed/ETA calculations update smoothly
  useEffect(() => {
    if (studioState !== "inprogress" && studioState !== "revision") return;
    const id = setInterval(() => setNowTickMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [studioState]);

  // Load actual spoken captions only once video is ready_for_review or approved
  useEffect(() => {
    const isVideoReady =
      video?.state === "ready_for_review" ||
      video?.state === "approved" ||
      job?.state === "succeeded";
    const vidId = video?.id || (job?.result?.videoId ? job.result.videoId : null);
    if (!vidId || !isVideoReady) return;

    let unmounted = false;
    fetch(`/api/videos/${vidId}/captions`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!unmounted && json?.data?.scenes) {
          const flatPhrases: Array<{ id: string; text: string; startSec: number; endSec: number }> = [];
          let cumulativeFrames = 0;
          for (const sc of json.data.scenes) {
            let sceneMax = 0;
            for (const cap of sc.captions || []) {
              sceneMax = Math.max(sceneMax, cap.endFrame || 0);
              flatPhrases.push({
                id: cap.id,
                text: cap.text,
                startSec: (cumulativeFrames + (cap.startFrame || 0)) / 30,
                endSec: (cumulativeFrames + (cap.endFrame || 0)) / 30,
              });
            }
            cumulativeFrames += sceneMax;
          }
          flatPhrases.sort((a, b) => a.startSec - b.startSec);
          setCaptionPhrases(flatPhrases);
        }
      })
      .catch((err) => console.warn("Could not load captions:", err));

    return () => {
      unmounted = true;
    };
  }, [video?.id, video?.state, job?.state, job?.result?.videoId]);

  // ── 1. Load Project and Draft Data ──────────────────────────────────────────
  useEffect(() => {
    let unmounted = false;

    async function loadProjectAndDraft() {
      try {
        const [projRes, draftRes] = await Promise.all([
          fetch(`/api/projects/${projectId}`, { credentials: "include" }),
          fetch(`/api/projects/${projectId}/draft`, { credentials: "include" }),
        ]);

        if (projRes.ok) {
          const json = await projRes.json();
          if (!unmounted && json?.data) {
            setProject(json.data);
            if (!currentJobId && json.data.activeJobId) {
              setCurrentJobId(json.data.activeJobId);
            }
          }
        }

        if (draftRes.ok) {
          const draftJson = await draftRes.json();
          if (!unmounted && draftJson?.data) {
            setDraft(draftJson.data);
          }
        }
      } catch (err) {
        console.warn("Could not load project info:", err);
      }
    }

    loadProjectAndDraft();
    return () => {
      unmounted = true;
    };
  }, [projectId, currentJobId]);

  // ── 2. Load Storyboard for Scene Titles and Narration ─────────────────────
  const draftStoryboardId = (draft as (DraftView & { sourceStoryboardId?: string }) | null)?.sourceStoryboardId;
  useEffect(() => {
    const sbId = project?.currentStoryboardId || draftStoryboardId;
    if (!sbId) return;

    let unmounted = false;
    async function loadStoryboard() {
      try {
        const res = await fetch(`/api/storyboards/${sbId}`, { credentials: "include" });
        if (res.ok) {
          const json = await res.json();
          if (!unmounted && json?.data) {
            const stb = json.data;
            setStoryboard({
              ...stb,
              title: stb.content?.title || stb.title,
              scenes: stb.content?.scenes || stb.scenes || [],
            });
          }
        }
      } catch (err) {
        console.warn("Could not load storyboard:", err);
      }
    }

    loadStoryboard();
    return () => {
      unmounted = true;
    };
  }, [project?.currentStoryboardId, draftStoryboardId]);

  // ── 3. Find latest video for project ──────────────────────────────────────
  useEffect(() => {
    let unmounted = false;
    async function lookupRecentJob() {
      try {
        const res = await fetch(`/api/projects/${projectId}/videos`, { credentials: "include" });
        if (res.ok) {
          const json = await res.json();
          const videos = json?.data || [];
          if (videos.length > 0 && !unmounted) {
            const latestVideo = videos[0];
            setVideo((prev) => prev || latestVideo);
            if (latestVideo.state === "ready_for_review" || latestVideo.state === "approved") {
              setStudioState((prev) => (prev === "inprogress" ? "ready" : prev));
            }
          }
        }
      } catch (e) {
        console.warn("Job lookup fallback failed:", e);
      }
    }

    lookupRecentJob();
    return () => {
      unmounted = true;
    };
  }, [projectId]);

  // ── 4. Poll Job Status ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!currentJobId) return;

    let unmounted = false;
    let pollTimeout: ReturnType<typeof setTimeout>;

    async function pollJob() {
      try {
        const res = await fetch(`/api/jobs/${currentJobId}`, { credentials: "include" });
        if (res.ok) {
          const json = await res.json();
          const jobData: JobDocView = json?.data;
          if (unmounted) return;

          setJob(jobData);

          // Map job state to visual studio state (stay in State B for review)
          if (jobData.state === "succeeded") {
            setStudioState("ready");
            const targetVid = jobData.result?.videoId || videoIdParam || "";
            if (targetVid) {
              fetch(`/api/videos/${targetVid}`, { credentials: "include" })
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => {
                  if (!unmounted && d?.data) setVideo(d.data);
                })
                .catch(() => { });
            } else {
              fetch(`/api/projects/${projectId}/videos`, { credentials: "include" })
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => {
                  if (!unmounted && d?.data?.[0]) setVideo(d.data[0]);
                })
                .catch(() => { });
            }
            return;
          } else if (jobData.state === "failed" || jobData.state === "cancelled") {
            setStudioState("failed");
            return;
          } else if (
            jobData.kind === "caption_patch" ||
            jobData.kind === "revision" ||
            jobData.type === "caption_render" ||
            jobData.type === "revision"
          ) {
            setStudioState("revision");
          } else {
            setStudioState("inprogress");
          }

          // Continue polling while in non-terminal state
          if (["queued", "running", "cancel_requested"].includes(jobData.state)) {
            pollTimeout = setTimeout(pollJob, 2500);
          }
        }
      } catch (err) {
        console.warn("Poll job error:", err);
        if (!unmounted) {
          pollTimeout = setTimeout(pollJob, 3500);
        }
      }
    }

    pollJob();

    return () => {
      unmounted = true;
      if (pollTimeout) clearTimeout(pollTimeout);
    };
  }, [currentJobId, projectId, videoIdParam, router]);

  // ── 5. Cancel Generation Handler ───────────────────────────────────────────
  const handleCancel = async () => {
    if (!currentJobId) {
      setShowCancelModal(false);
      setStudioState("failed");
      return;
    }

    setCancelling(true);
    try {
      const attemptCancel = async (rev: number) =>
        fetch(`/api/jobs/${currentJobId}/cancel`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `cancel-${currentJobId}-${Date.now()}`,
          },
          credentials: "include",
          body: JSON.stringify({ expectedRevision: rev }),
        });

      let res = await attemptCancel(job?.revision ?? 1);
      if (res.status === 409) {
        const errBody = await res.json().catch(() => null);
        const currentRev = errBody?.error?.details?.currentRevision ?? errBody?.details?.currentRevision;
        if (typeof currentRev === "number") {
          res = await attemptCancel(currentRev);
        }
      }
      setShowCancelModal(false);
      if (res.ok) {
        setStudioState("failed");
        setJob((prev) => (prev ? { ...prev, state: "cancelled" } : null));
      }
    } catch (e) {
      console.error("Cancel failed:", e);
    } finally {
      setCancelling(false);
    }
  };

  // ── 6. Retry Generation Handler ────────────────────────────────────────────
  const handleRetry = async () => {
    if (!currentJobId) {
      setStudioState("inprogress");
      return;
    }

    setRetrying(true);
    try {
      const res = await fetch(`/api/jobs/${currentJobId}/retry`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `retry-${currentJobId}-${Date.now()}`,
        },
        credentials: "include",
        body: JSON.stringify({
          expectedRevision: job?.revision ?? 1,
          acknowledgePossibleProviderRepeat: true,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const newJobId = json?.data?.jobId || json?.data?.id;
        if (newJobId) {
          setCurrentJobId(newJobId);
        }
        setStudioState("inprogress");
      }
    } catch (e) {
      console.error("Retry failed:", e);
    } finally {
      setRetrying(false);
    }
  };

  // ── 7. Download MP4 Handler ────────────────────────────────────────────────
  const handleDownload = async () => {
    const assetId = job?.result?.outputAssetId || video?.outputAssetId;
    if (!assetId) {
      alert("Rendered MP4 asset is being finalized. Please wait a moment.");
      return;
    }

    setDownloading(true);
    try {
      const rawTitle =
        (project?.title && project.title !== "undefined" && project.title !== "Untitled video"
          ? project.title
          : project?.name) ||
        draft?.topic ||
        "reelflow_video";
      const safeName =
        rawTitle
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "_")
          .replace(/^_+|_+$/g, "") || "reelflow_video";
      const downloaded = await downloadMediaAsset(assetId, `${safeName}_1080x1920.mp4`);
      if (downloaded.bytes) setVideoBytes(downloaded.bytes);
    } catch (e) {
      console.error("Download failed:", e);
    } finally {
      setDownloading(false);
    }
  };

  // ── Preview Media Access Grant ─────────────────────────────────────────────
  useEffect(() => {
    const assetId = video?.outputAssetId || job?.result?.outputAssetId;
    if (!assetId) return;

    let unmounted = false;
    fetch(`/api/assets/${assetId}/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ purpose: "preview" }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!unmounted && json?.data) {
          if (json.data.url || json.data.downloadUrl) {
            setPreviewUrl(json.data.url || json.data.downloadUrl);
          }
          if (json.data.bytes) {
            setVideoBytes(json.data.bytes);
          }
        }
      })
      .catch((err) => console.warn("Preview grant failed:", err));

    return () => {
      unmounted = true;
    };
  }, [video?.outputAssetId, job?.result?.outputAssetId]);

  // ── Approve and Advance to Step 4: Publish & Export ────────────────────────
  const handleApproveAndContinue = async () => {
    const targetVid =
      video ||
      (job?.result?.videoId
        ? await fetch(`/api/videos/${job.result.videoId}`, { credentials: "include" })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => d?.data)
          .catch(() => null)
        : null);
    const targetVidId = targetVid?.id || videoIdParam || job?.result?.videoId;

    if (targetVid?.outputHash && targetVid?.renderSpecHash) {
      setApproving(true);
      try {
        const arr = new Uint8Array(16);
        crypto.getRandomValues(arr);
        const key = Array.from(arr).map((b) => b.toString(16).padStart(2, "0")).join("");
        await fetch(`/api/videos/${targetVid.id}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": key },
          credentials: "include",
          body: JSON.stringify({
            expectedOutputHash: targetVid.outputHash,
            expectedRenderSpecHash: targetVid.renderSpecHash,
            approve: true,
          }),
        });
      } catch (e) {
        console.warn("Approval warning:", e);
      } finally {
        setApproving(false);
      }
    }

    // Route to review page first so user can verify captions before exporting
    router.push(`/projects/${projectId}/review${targetVidId ? `?video=${targetVidId}` : ""}`);
  };

  // ── Re-render Video Handler ───────────────────────────────────────────────
  const handleRegenerate = async () => {
    const targetVideo = video as (VideoDocView & { _id?: string }) | null;
    const vidId = targetVideo?.id || targetVideo?._id;
    if (!vidId) {
      setStudioState("inprogress");
      return;
    }
    setRegenerating(true);
    try {
      const hash = targetVideo?.renderSpecHash || "hash_default";
      const res = await fetch(`/api/videos/${vidId}/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          expectedRenderSpecHash: hash,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.data?.jobId) {
          setCurrentJobId(json.data.jobId);
        }
        setStudioState("inprogress");
      } else {
        const errJson = await res.json().catch(() => null);
        console.warn("Regenerate rejected:", errJson?.error?.message || res.status);
      }
    } catch (err) {
      console.warn("Regenerate notice:", err);
    } finally {
      setRegenerating(false);
    }
  };

  // ── 8. Dynamic Calculations & Derived Values ───────────────────────────────
  const resolvedProjectName =
    (project?.title && project.title !== "undefined" && project.title !== "Untitled video")
      ? project.title
      : (project?.name && project.name !== "undefined" && project.name !== "Untitled video")
        ? project.name
        : "";
  const projectTitle =
    resolvedProjectName ||
    (draft?.topic && draft.topic.trim()
      ? draft.topic.trim()
      : storyboard?.title && storyboard.title !== "undefined"
        ? storyboard.title
        : "Educational Explainer");
  const voiceName = video?.voice?.label || draft?.voicePreset || "Narrator Voice";
  const draftPlanScenes = (draft as (DraftView & { editablePlan?: { scenes?: StoryboardScene[] } }) | null)?.editablePlan?.scenes;
  const rawScenes =
    (storyboard?.content?.scenes && storyboard.content.scenes.length > 0)
      ? storyboard.content.scenes
      : (storyboard?.scenes && storyboard.scenes.length > 0)
        ? storyboard.scenes
        : (draftPlanScenes && draftPlanScenes.length > 0)
          ? draftPlanScenes
          : [];
  const totalScenes: number | null =
    rawScenes.length > 0
      ? rawScenes.length
      : (job?.progress?.totalScenes ?? null);

  // Real video specifications derived from MongoDB VideoDoc, job, and media grant
  const realDurationSeconds: number | null =
    video?.durationSeconds ??
    job?.result?.durationSeconds ??
    streamDuration ??
    (captionPhrases.length > 0 ? captionPhrases[captionPhrases.length - 1].endSec : null) ??
    null;

  const durationDisplay = (() => {
    if (!realDurationSeconds || realDurationSeconds <= 0) return "—";
    const mins = Math.floor(realDurationSeconds / 60);
    const secs = Math.round(realDurationSeconds % 60);
    return mins > 0 ? `${mins} min ${secs.toString().padStart(2, "0")} sec` : `${secs} sec`;
  })();

  const fileSizeDisplay = (() => {
    if (videoBytes && videoBytes > 0) {
      return `${(videoBytes / (1024 * 1024)).toFixed(1)} MB (H.264)`;
    }
    return "—";
  })();

  const audioFormatDisplay = (() => {
    const preset = video?.voice?.label || draft?.voicePreset;
    return preset ? `48kHz · ${preset}` : "48kHz · Stereo AAC";
  })();

  // Real pipeline stage calculation (never fake Stage 4 before job loads)
  const stageOrder = ["queued", "speech", "compile", "render", "validate"];
  const rawStage = !job
    ? "queued"
    : job.state === "succeeded"
      ? "validate"
      : job.state === "queued"
        ? "queued"
        : job.stage || "queued";
  const normalizedStage =
    rawStage === "planning" ? "queued" : rawStage === "finalize" ? "validate" : rawStage;
  const currentStageIndex = stageOrder.indexOf(normalizedStage) !== -1 ? stageOrder.indexOf(normalizedStage) : 0;

  // Real overall percentage from backend progress (zero fake jumps)
  const overallPercent: number = (() => {
    if (job?.state === "succeeded") return 100;
    if (job?.progress?.overallPercent != null) {
      return Math.max(0, Math.min(100, Math.round(job.progress.overallPercent)));
    }
    if (job?.stage === "render" && job?.progress?.renderPercent != null) {
      return 30 + Math.round((Math.max(0, Math.min(100, job.progress.renderPercent)) / 100) * 62);
    }
    if (job?.stage === "speech" && job?.progress?.completedScenes != null && totalScenes && totalScenes > 0) {
      return 5 + Math.round((job.progress.completedScenes / totalScenes) * 20);
    }
    return 0;
  })();

  const renderPercent: number =
    job?.state === "succeeded"
      ? 100
      : job?.progress?.renderPercent != null
        ? Math.max(0, Math.min(100, Math.round(job.progress.renderPercent)))
        : 0;

  // Active scene and real frame counts
  const completedScenesCount = job?.progress?.completedScenes ?? 0;
  const currentSceneNumber: number | null = (() => {
    if (job?.progress?.currentScene != null) {
      return totalScenes
        ? Math.max(1, Math.min(totalScenes, job.progress.currentScene))
        : Math.max(1, job.progress.currentScene);
    }
    if (job?.stage === "speech" && totalScenes && totalScenes > 0) {
      return Math.min(totalScenes, completedScenesCount + 1);
    }
    if (rawScenes.length > 0) return 1;
    return null;
  })();

  const currentScene = currentSceneNumber ? rawScenes[currentSceneNumber - 1] : undefined;
  const currentSceneTitle =
    job?.progress?.currentSceneTitle ||
    currentScene?.title ||
    (currentSceneNumber ? `Scene ${currentSceneNumber}` : "Preparing scenes");
  const currentSceneScript = currentScene?.narration || currentScene?.script || null;

  const totalFrames: number | null = job?.progress?.totalFrames ?? null;
  const currentFrame: number | null = job?.progress?.renderedFrames ?? null;

  // Real ETA from measured elapsed time and actual progress rate
  const estRemaining = (() => {
    if (!job || job.state === "queued") return "Waiting to start";
    if (job.state === "succeeded") return "00:00";
    if (overallPercent >= 99) return "< 5s";
    const createdMs = job.createdAt ? new Date(job.createdAt).getTime() : 0;
    const elapsedSec = createdMs > 0 ? Math.max(0, (nowTickMs - createdMs) / 1000) : 0;
    if (overallPercent < 5 || elapsedSec < 3) return "Estimating...";
    const remSec = Math.max(1, Math.round(elapsedSec * ((100 - overallPercent) / overallPercent)));
    return `~${formatSeconds(remSec)}`;
  })();

  const formatStageDuration = (stageKey: string): string => {
    const ms = job?.progress?.stageDurationsMs?.[stageKey];
    if (typeof ms !== "number" || ms < 0) return "Done";
    if (ms < 1000) return "Done (<1s)";
    const totalSec = Math.round(ms / 1000);
    if (totalSec < 60) return `Done (${totalSec}s)`;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `Done (${m}m ${s}s)`;
  };

  const activeStageBadgeText = (() => {
    if (!job) return "Loading status...";
    if (job.state === "queued") return "Queued (Stage 1 of 5)";
    if (currentStageIndex === 1) return "Narrating (Stage 2 of 5)";
    if (currentStageIndex === 2) return "Timing (Stage 3 of 5)";
    if (currentStageIndex === 3) return "Rendering (Stage 4 of 5)";
    return "Validating (Stage 5 of 5)";
  })();

  // Stage status checkers
  const getStageStatus = (stageIdx: number): "done" | "active" | "waiting" => {
    if (studioState === "ready" || job?.state === "succeeded") return "done";
    if (stageIdx < currentStageIndex) return "done";
    if (stageIdx === currentStageIndex) return "active";
    return "waiting";
  };

  return (
    <div className="bg-[#111412] text-[#e1e3df] antialiased min-h-screen flex flex-col font-sans selection:bg-[#e5a93c] selection:text-[#111412]">
      {/* ── Reviewer Simulator Controller Bar (non-production ?simulator=true) ───────── */}
      {process.env.NODE_ENV !== "production" && isSimulatorMode && (
        <aside
          aria-label="Reviewer Controls"
          className="bg-[#0c0f0d] border-b border-[#404945]/40 px-4 py-2 text-[#e1e3df] z-50 sticky top-0"
        >
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 rounded-full bg-[#ffc665] animate-pulse"></span>
              <span className="font-mono text-[#89938e] uppercase tracking-wider text-[11px]">
                Reviewer Simulator
              </span>
              <span className="text-[#bfc9c3] font-medium">Toggle Generation States:</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="tablist">
              <button
                type="button"
                onClick={() => setStudioState("inprogress")}
                className={`px-2.5 py-1 rounded text-xs transition-all duration-150 cursor-pointer ${studioState === "inprogress"
                    ? "bg-[#e5a93c] text-[#111412] font-semibold border border-[#ffc665]"
                    : "text-[#bfc9c3] hover:text-[#e1e3df] bg-[#1d201e] border border-[#404945]/40"
                  }`}
              >
                State A: In Progress
              </button>
              <button
                type="button"
                onClick={() => setStudioState("ready")}
                className={`px-2.5 py-1 rounded text-xs transition-all duration-150 cursor-pointer ${studioState === "ready"
                    ? "bg-[#e5a93c] text-[#111412] font-semibold border border-[#ffc665]"
                    : "text-[#bfc9c3] hover:text-[#e1e3df] bg-[#1d201e] border border-[#404945]/40"
                  }`}
              >
                State B: Ready for Review
              </button>
              <button
                type="button"
                onClick={() => setStudioState("failed")}
                className={`px-2.5 py-1 rounded text-xs transition-all duration-150 cursor-pointer ${studioState === "failed"
                    ? "bg-[#e5a93c] text-[#111412] font-semibold border border-[#ffc665]"
                    : "text-[#bfc9c3] hover:text-[#e1e3df] bg-[#1d201e] border border-[#404945]/40"
                  }`}
              >
                State C: Generation Failed
              </button>
              <button
                type="button"
                onClick={() => setStudioState("revision")}
                className={`px-2.5 py-1 rounded text-xs transition-all duration-150 cursor-pointer ${studioState === "revision"
                    ? "bg-[#e5a93c] text-[#111412] font-semibold border border-[#ffc665]"
                    : "text-[#bfc9c3] hover:text-[#e1e3df] bg-[#1d201e] border border-[#404945]/40"
                  }`}
              >
                State D: Revision Rendering
              </button>
              <button
                type="button"
                onClick={() => setShowCancelModal(true)}
                className="px-2.5 py-1 rounded text-xs transition-all duration-150 text-[#ffb4ab] hover:bg-[#93000a]/30 border border-[#404945]/40 ml-1 flex items-center gap-1 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[13px]">cancel</span>
                Test Cancel Modal
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* ── AppNav: Canonical Header with Parteek session user menu & stepper ── */}
      <AppNav
        projectName={projectTitle}
        projectId={projectId}
        activeStep={3}
        saveStatus="saved"
        showBackToVideos={true}
        rightSlot={
          <div className="hidden md:flex items-center gap-2 px-2.5 py-1 rounded bg-[#282b28] border border-[#404945]/50 text-xs">
            <span
              className={`w-1.5 h-1.5 rounded-full ${studioState === "ready"
                  ? "bg-[#9bd3b0]"
                  : studioState === "failed"
                    ? "bg-[#ffb4ab]"
                    : "bg-[#ffc665] animate-pulse"
                }`}
            ></span>
            <span className="text-[#bfc9c3] font-medium text-[11px]">
              {studioState === "ready"
                ? "Video Ready"
                : studioState === "failed"
                  ? "Generation Failed"
                  : studioState === "revision"
                    ? `Revising${currentSceneNumber ? ` (Scene ${currentSceneNumber})` : ""}`
                    : activeStageBadgeText}
            </span>
          </div>
        }
      />

      {/* ── Main Workspace Canvas ─────────────────────────────────────────── */}
      <main className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6">
        {/* ── STATE A: IN PROGRESS ────────────────────────────────────────── */}
        {studioState === "inprogress" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Progress details and stages (Col 1-7) */}
            <section className="lg:col-span-7 flex flex-col gap-4">
              {/* Main Heading Area */}
              <div className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-5 sm:p-6 shadow-sm">
                <div className="flex items-center gap-2 text-[#ffc665] text-xs font-semibold uppercase tracking-wider mb-1.5">
                  <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
                  <span>Step 3 of 4 · Synthesis Engine</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-medium text-[#e1e3df] mb-2 tracking-tight">
                  Your video is taking shape
                </h1>
                <p className="text-sm text-[#bfc9c3] max-w-xl leading-relaxed">
                  We&apos;re bringing your storyboard to life. You can leave this page and come back while generation continues.
                </p>

                {/* Metadata Summary Chips */}
                <div className="flex flex-wrap items-center gap-2 mt-4 pt-4 border-t border-[#404945]/30">
                  <span className="px-2.5 py-1 rounded bg-[#1d201e] border border-[#404945]/40 text-xs text-[#bfc9c3] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[14px] text-[#89938e]">folder</span>
                    <strong className="text-[#e1e3df] font-medium">{projectTitle}</strong>
                  </span>
                  <span className="px-2.5 py-1 rounded bg-[#1d201e] border border-[#404945]/40 text-xs text-[#bfc9c3] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[14px] text-[#89938e]">stay_current_portrait</span>
                    <span>Vertical video · 9:16</span>
                  </span>
                  <span className="px-2.5 py-1 rounded bg-[#1d201e] border border-[#404945]/40 text-xs text-[#bfc9c3] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[14px] text-[#89938e]">timer</span>
                    <span>60–90 seconds</span>
                  </span>
                  <span className="px-2.5 py-1 rounded bg-[#1d5238]/30 border border-[#9bd3b0]/30 text-xs text-[#9bd3b0] flex items-center gap-1.5 font-medium">
                    <span className="material-symbols-outlined text-[14px] animate-spin">progress_activity</span>
                    <span>{activeStageBadgeText}</span>
                  </span>
                </div>
              </div>

              {/* 5-Stage Step Progression Panel */}
              <section aria-label="Generation Pipeline Stages" className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-5 sm:p-6 shadow-sm">
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#404945]/30">
                  <h2 className="text-lg font-medium text-[#e1e3df]">Generation Progress</h2>
                  <span className="font-mono text-xs text-[#89938e] tracking-wider">
                    EST. REMAINING: {estRemaining}
                  </span>
                </div>

                {/* Overall Pipeline Bar */}
                <div className="mb-4">
                  <div className="flex justify-between items-center text-xs mb-1.5 gap-2">
                    <span className="text-[#e1e3df] font-medium flex items-center gap-1.5 truncate">
                      <span className="material-symbols-outlined text-[16px] text-[#ffc665] shrink-0">animation</span>
                      <span className="truncate">{job?.progress?.statusDetail || "Overall Pipeline Progress"}</span>
                    </span>
                    <span className="font-semibold text-[#ffc665] shrink-0">{overallPercent}% complete</span>
                  </div>
                  <div className="w-full h-2 bg-[#282b28] rounded-full overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-[#e5a93c] to-[#ffc665] h-full rounded-full transition-all duration-300 ease-out"
                      style={{ width: `${overallPercent}%` }}
                    ></div>
                  </div>
                </div>

                {/* Vertical 5 Stages Stack */}
                <ol className="space-y-2">
                  {[
                    {
                      title: "1. Preparing scenes",
                      doneLabel: formatStageDuration("queued"),
                      activeLabel: !job ? "Loading" : job.state === "queued" ? "Queued" : "Preparing",
                      desc: totalScenes
                        ? `Validating storyboard and ${totalScenes} scenes.`
                        : "Validating storyboard scenes.",
                    },
                    {
                      title: "2. Creating narration",
                      doneLabel: formatStageDuration("speech"),
                      activeLabel:
                        totalScenes && job?.progress?.completedScenes != null
                          ? `In Progress (${completedScenesCount}/${totalScenes} scenes)`
                          : "In Progress",
                      desc: `Voice track '${voiceName}'.`,
                    },
                    {
                      title: "3. Timing visuals & captions",
                      doneLabel: formatStageDuration("compile"),
                      activeLabel: "Compiling",
                      desc: totalFrames
                        ? `Timeline compiled (${totalFrames.toLocaleString()} frames) with word-level caption sync.`
                        : "Word-level timestamps, subtitle sync, and visual media resolution.",
                    },
                    {
                      title: "4. Rendering video",
                      doneLabel: formatStageDuration("render"),
                      activeLabel: `In Progress (${renderPercent}%)`,
                      desc:
                        totalFrames != null && currentFrame != null
                          ? `Compositing frames: ${currentFrame.toLocaleString()} / ${totalFrames.toLocaleString()} (${renderPercent}%).`
                          : "Compositing motion graphics, visual backdrops & audio pass.",
                      showActiveNode: true,
                    },
                    {
                      title: "5. Checking output",
                      doneLabel: formatStageDuration("validate"),
                      activeLabel: "Validating",
                      desc: "Automated video integrity, duration, and asset verification.",
                      mutedTitleWhenIdle: true,
                    },
                  ].map((stageItem, idx) => {
                    const status = getStageStatus(idx);
                    return (
                      <li
                        key={stageItem.title}
                        className={`flex items-start gap-3 p-3 rounded-lg border transition-all ${status === "active"
                            ? "bg-[#282b28] border-[#e5a93c]/50"
                            : status === "done"
                              ? "bg-[#1d201e]/80 border-[#404945]/30"
                              : "bg-[#0c0f0d]/50 border-[#404945]/20 opacity-60"
                          }`}
                      >
                        <div
                          className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${status === "done"
                              ? "bg-[#1d5238] text-[#9bd3b0]"
                              : status === "active"
                                ? "bg-[#ffc665]/20 text-[#ffc665]"
                                : "bg-[#1d201e] border border-[#404945]/40 text-[#89938e]"
                            }`}
                        >
                          <span
                            className={`material-symbols-outlined text-[15px] ${status === "active" ? "animate-spin" : ""}`}
                            style={status === "done" ? { fontVariationSettings: "'FILL' 1" } : undefined}
                          >
                            {status === "done" ? "check" : status === "active" ? "refresh" : "schedule"}
                          </span>
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between">
                            <span
                              className={`text-sm font-medium ${status === "active"
                                  ? "text-[#ffc665] font-semibold"
                                  : stageItem.mutedTitleWhenIdle
                                    ? "text-[#89938e]"
                                    : "text-[#e1e3df]"
                                }`}
                            >
                              {stageItem.title}
                            </span>
                            <span
                              className={`text-xs ${status === "done"
                                  ? "text-[#9bd3b0] font-medium"
                                  : status === "active"
                                    ? "text-[#ffc665] font-semibold"
                                    : "text-[#89938e]"
                                }`}
                            >
                              {status === "done"
                                ? stageItem.doneLabel
                                : status === "active"
                                  ? stageItem.activeLabel
                                  : "Waiting"}
                            </span>
                          </div>
                          <p className={`text-xs mt-0.5 ${stageItem.mutedTitleWhenIdle ? "text-[#89938e]" : "text-[#bfc9c3]"}`}>
                            {stageItem.desc}
                          </p>
                          {stageItem.showActiveNode && status === "active" && (
                            <div className="mt-2 text-xs text-[#bfc9c3] flex items-center gap-2">
                              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#ffc665] animate-pulse"></span>
                              <span>
                                {currentSceneNumber && totalScenes
                                  ? `Active node: Rendering scene ${currentSceneNumber} of ${totalScenes} — ${currentSceneTitle}`
                                  : job?.progress?.statusDetail || "Preparing render pipeline..."}
                              </span>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>

                <p className="text-xs text-[#89938e] mt-4 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px]">info</span>
                  <span>Processing runs in the background — you can leave and come back without losing progress.</span>
                </p>
              </section>

              {/* Background Job Notice Card */}
              <div className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[#282b28] border border-[#404945]/40 text-[#9bd3b0] flex items-center justify-center shrink-0">
                    <span className="material-symbols-outlined text-[18px]">cloud_done</span>
                  </div>
                  <div>
                    <h3 className="text-sm font-medium text-[#e1e3df]">Generation continues in the background</h3>
                    <p className="text-xs text-[#bfc9c3] max-w-md mt-0.5">
                      You can return to My videos. We&apos;ll keep working on your video, and its status will update automatically when you return.
                    </p>
                  </div>
                </div>
                <Link
                  className="whitespace-nowrap px-3.5 py-2 rounded-lg bg-[#282b28] border border-[#404945]/60 hover:border-[#89938e] text-[#e1e3df] text-xs font-medium transition-colors"
                  href="/dashboard"
                >
                  Back to my videos
                </Link>
              </div>

              {/* Secondary Quiet Action: Cancel Generation */}
              <div className="flex justify-between items-center px-1">
                <button
                  type="button"
                  className="text-xs text-[#89938e] hover:text-[#ffb4ab] flex items-center gap-1.5 transition-colors cursor-pointer"
                  onClick={() => setShowCancelModal(true)}
                >
                  <span className="material-symbols-outlined text-[15px]">close</span>
                  <span>Cancel generation</span>
                </button>
                <span className="font-mono text-[11px] text-[#89938e]">
                  RENDER-JOB-ID: {currentJobId || "Pending"}
                </span>
              </div>
            </section>

            {/* Right Column: 9:16 Vertical Preview Frame (Col 8-12) */}
            <section aria-label="Live Video Preview" className="lg:col-span-5 flex flex-col items-center">
              <div className="w-full max-w-[340px] bg-[#191c1a] border border-[#2e3530] rounded-2xl p-3 flex flex-col shadow-lg">
                {/* Frame Device Header */}
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#404945]/30 px-1">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#ffc665] animate-pulse"></span>
                    <span className="text-xs font-medium text-[#bfc9c3]">Live Preview</span>
                  </div>
                  <span className="font-mono text-[11px] text-[#89938e]">1080 × 1920 (9:16)</span>
                </div>

                {/* Vertical Phone Canvas (9:16 ratio) */}
                <div className="relative w-full aspect-[9/16] bg-[#0c0f0d] rounded-xl border border-[#404945]/60 overflow-hidden flex flex-col justify-between p-4 shadow-inner">
                  {/* Dynamic educational scene canvas graphic */}
                  <div className="absolute inset-0 opacity-30 pointer-events-none flex flex-col items-center justify-center p-6">
                    <div className="w-32 h-32 rounded-full border border-[#ffc665]/20 flex items-center justify-center">
                      <div className="w-20 h-20 rounded-full border border-dashed border-[#9bd3b0]/30 flex items-center justify-center">
                        <span className="material-symbols-outlined text-[32px] text-[#ffc665]/50 animate-pulse">
                          auto_awesome
                        </span>
                      </div>
                    </div>
                    <div className="mt-4 text-center max-w-[200px]">
                      <span className="font-mono text-[10px] text-[#89938e] block uppercase tracking-wider truncate">
                        {currentSceneTitle}
                      </span>
                    </div>
                  </div>

                  {/* Top Canvas Overlay Status */}
                  <div className="relative z-10 flex justify-between items-center">
                    <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-[#282b28]/90 text-[#bfc9c3] border border-[#404945]/40">
                      {currentSceneNumber && totalScenes
                        ? `SCENE ${currentSceneNumber.toString().padStart(2, "0")} / ${totalScenes.toString().padStart(2, "0")}`
                        : "PREPARING"}
                    </span>
                    <span className="flex items-center gap-1 text-[11px] font-mono text-[#ffc665] px-2 py-0.5 rounded bg-[#e5a93c]/20 border border-[#ffc665]/40">
                      <span className="material-symbols-outlined text-[13px] animate-spin">refresh</span>
                      {currentStageIndex === 0
                        ? "QUEUED"
                        : currentStageIndex === 1
                          ? "NARRATION"
                          : currentStageIndex === 2
                            ? "TIMING"
                            : currentStageIndex === 3
                              ? "RENDERING"
                              : "CHECKING"}
                    </span>
                  </div>

                  {/* Central Canvas Status */}
                  <div className="relative z-10 text-center my-auto flex flex-col items-center">
                    <div className="w-12 h-12 rounded-full bg-[#1d201e]/90 border border-[#404945]/60 flex items-center justify-center text-[#ffc665] mb-3 shadow-md">
                      <span className="material-symbols-outlined text-[24px] animate-spin">hourglass_top</span>
                    </div>
                    <h3 className="text-sm font-medium text-[#e1e3df]">
                      {currentStageIndex === 3
                        ? currentSceneNumber && totalScenes
                          ? `Rendering scene ${currentSceneNumber} of ${totalScenes}`
                          : "Rendering video"
                        : currentStageIndex === 1
                          ? currentSceneNumber && totalScenes
                            ? `Creating narration (scene ${currentSceneNumber} of ${totalScenes})`
                            : "Creating narration"
                          : currentStageIndex === 2
                            ? "Timing visuals & captions"
                            : currentStageIndex === 4
                              ? "Checking final output"
                              : job?.state === "queued"
                                ? "Queued for processing"
                                : "Preparing scenes"}
                    </h3>
                    <p className="text-xs text-[#89938e] mt-1 max-w-[210px] line-clamp-2">
                      {currentSceneTitle}
                    </p>
                    {/* Real stage-accurate mini progress bar */}
                    {(() => {
                      const miniPct =
                        currentStageIndex === 3
                          ? renderPercent
                          : currentStageIndex === 1 && totalScenes && totalScenes > 0
                            ? Math.round((completedScenesCount / totalScenes) * 100)
                            : overallPercent;
                      const miniLabel =
                        currentStageIndex === 3 && totalFrames != null
                          ? `${(currentFrame ?? 0).toLocaleString()} / ${totalFrames.toLocaleString()} frames (${renderPercent}%)`
                          : currentStageIndex === 1 && totalScenes != null
                            ? `${completedScenesCount} / ${totalScenes} scenes narrated`
                            : `${overallPercent}% overall progress`;
                      return (
                        <>
                          <div className="w-44 h-1.5 bg-[#282b28] rounded-full overflow-hidden mt-3">
                            <div
                              className="bg-[#ffc665] h-full rounded-full transition-all duration-300"
                              style={{ width: `${miniPct}%` }}
                            ></div>
                          </div>
                          <span className="font-mono text-[10px] text-[#89938e] mt-1">
                            {miniLabel}
                          </span>
                        </>
                      );
                    })()}
                  </div>

                  {/* Bottom Scene Narration / Live Status */}
                  <div className="relative z-10 bg-[#0c0f0d]/90 border border-[#404945]/40 rounded-lg p-2.5 text-center">
                    <p className="text-xs text-[#e1e3df] font-medium line-clamp-2 leading-relaxed">
                      {currentSceneScript
                        ? `“${currentSceneScript}”`
                        : (job?.progress?.statusDetail || "Loading scene details...")}
                    </p>
                  </div>
                </div>

                {/* Bottom Footer helper note */}
                <div className="mt-3 text-center px-2">
                  <p className="text-xs text-[#89938e] flex items-center justify-center gap-1.5">
                    <span className="material-symbols-outlined text-[15px] text-[#9bd3b0]">verified</span>
                    <span>Your finished video will appear here with full playback controls.</span>
                  </p>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ── STATE B: READY FOR REVIEW ───────────────────────────────────── */}
        {studioState === "ready" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Controls & Actions (Col 1-7) */}
            <section className="lg:col-span-7 flex flex-col gap-4">
              {/* Ready Banner */}
              <div className="bg-[#191c1a] border border-[#9bd3b0]/40 rounded-xl p-5 sm:p-6 shadow-sm">
                <div className="flex items-center gap-2 text-[#9bd3b0] text-xs font-semibold uppercase tracking-wider mb-1.5">
                  <span className="material-symbols-outlined text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>
                    check_circle
                  </span>
                  <span>Video Ready for Review</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-medium text-[#e1e3df] mb-2 tracking-tight">
                  Your educational explainer is complete!
                </h1>
                <p className="text-sm text-[#bfc9c3] max-w-xl leading-relaxed">
                  Review your 9:16 vertical video below. You can approve and continue to publish, download the rendered high-definition MP4, or request automated revisions.
                </p>

                {/* Primary Flow Action Buttons */}
                <div className="flex flex-wrap items-center gap-3 mt-5 pt-4 border-t border-[#404945]/30">
                  <Link
                    href={`/projects/${projectId}/review${video?.id ? `?video=${video.id}` : ""}`}
                    className="px-4 py-2.5 rounded-lg bg-[#304d40] hover:bg-[#3d6352] text-[#93d3bd] text-xs font-semibold flex items-center gap-2 transition-all border border-[#93d3bd]/40 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[17px]">closed_caption</span>
                    <span>Review &amp; Edit Captions</span>
                  </Link>
                  <button
                    type="button"
                    onClick={handleApproveAndContinue}
                    disabled={approving}
                    className="px-5 py-2.5 rounded-lg bg-[#e5a93c] hover:bg-[#ffc665] text-[#111412] text-xs font-bold flex items-center gap-2 transition-all shadow-md cursor-pointer disabled:opacity-60"
                  >
                    {approving && (
                      <span className="w-3.5 h-3.5 border-2 border-[#111412] border-t-transparent rounded-full animate-spin" />
                    )}
                    <span>Approve &amp; continue to publish</span>
                    <span className="material-symbols-outlined text-[17px]">arrow_forward</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    disabled={downloading}
                    className="px-4 py-2.5 rounded-lg bg-[#1d201e] border border-[#404945] hover:border-[#89938e] text-[#e1e3df] text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[17px]">
                      {downloading ? "progress_activity" : "download"}
                    </span>
                    <span>{downloading ? "Preparing MP4..." : "Download MP4"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStudioState("revision")}
                    className="px-3.5 py-2.5 rounded-lg border border-[#404945]/60 hover:bg-[#1d201e] text-[#bfc9c3] hover:text-[#e1e3df] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">tune</span>
                    <span>Request a change</span>
                  </button>
                </div>
              </div>

              {/* Video Metadata & Specs Card */}
              <section aria-label="Render Specifications" className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-5 shadow-sm">
                <h2 className="text-base font-medium text-[#e1e3df] mb-3">Video Specifications</h2>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                  <div className="p-3 rounded-lg bg-[#1d201e] border border-[#404945]/30">
                    <span className="font-mono text-[10px] text-[#89938e] block uppercase">DURATION</span>
                    <span className="font-medium text-[#e1e3df] text-sm mt-0.5 block">
                      {durationDisplay}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-[#1d201e] border border-[#404945]/30">
                    <span className="font-mono text-[10px] text-[#89938e] block uppercase">RESOLUTION</span>
                    <span className="font-medium text-[#e1e3df] text-sm mt-0.5 block">1080 × 1920 (9:16)</span>
                  </div>
                  <div className="p-3 rounded-lg bg-[#1d201e] border border-[#404945]/30">
                    <span className="font-mono text-[10px] text-[#89938e] block uppercase">AUDIO FORMAT</span>
                    <span className="font-medium text-[#e1e3df] text-sm mt-0.5 block truncate" title={audioFormatDisplay}>
                      {audioFormatDisplay}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-[#1d201e] border border-[#404945]/30">
                    <span className="font-mono text-[10px] text-[#89938e] block uppercase">FILE SIZE</span>
                    <span className="font-medium text-[#e1e3df] text-sm mt-0.5 block">
                      {fileSizeDisplay}
                    </span>
                  </div>
                </div>
              </section>

              {/* Subtitles & Script Verification Drawer */}
              <section aria-label="Captions and Narration Transcript" className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-5 shadow-sm">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-base font-medium text-[#e1e3df] flex items-center gap-2">
                    <span className="material-symbols-outlined text-[19px] text-[#ffc665]">subtitles</span>
                    <span>Captions &amp; Narration Transcript</span>
                  </h2>
                  <span className="text-xs font-semibold text-[#9bd3b0]">Synchronized</span>
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1 text-xs">
                  {rawScenes.length > 0 ? (() => {
                    let cumulativeSec = 0;
                    return rawScenes.map((sc: StoryboardScene, i: number) => {
                      const words = (sc.narration || sc.script || "").trim().split(/\s+/).filter(Boolean).length;
                      const sceneSec = Math.max(5, Math.round(words / 2.4));
                      const startSec = cumulativeSec;
                      const endSec = startSec + sceneSec;
                      cumulativeSec = endSec;

                      return (
                        <div key={sc.id || i} className="p-2.5 rounded-lg bg-[#1d201e] border border-[#404945]/30 flex gap-3">
                          <span className="font-mono text-[#89938e] text-[11px] shrink-0">
                            {`${formatSeconds(startSec)} - ${formatSeconds(endSec)}`}
                          </span>
                          <p className="text-[#e1e3df] leading-relaxed">{sc.narration || sc.script || sc.title}</p>
                        </div>
                      );
                    });
                  })() : (
                    <div className="p-4 rounded-lg bg-[#1d201e] border border-[#404945]/20 text-center">
                      <p className="text-xs text-[#89938e]">
                        {draft?.topic ? `Scenes configured for: "${draft.topic}"` : "Scenes configured from project storyboard in MongoDB"}
                      </p>
                    </div>
                  )}
                </div>
              </section>
            </section>

            {/* Right Column: Interactive Video Player (Col 8-12) */}
            <section aria-label="Interactive Playable Video Player" className="lg:col-span-5 flex flex-col items-center">
              <div className="w-full max-w-[340px] bg-[#191c1a] border border-[#2e3530] rounded-2xl p-3 flex flex-col shadow-lg">
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#404945]/30 px-1">
                  <span className="text-xs font-semibold text-[#9bd3b0] flex items-center gap-1">
                    <span className="material-symbols-outlined text-[15px]" style={{ fontVariationSettings: "'FILL' 1" }}>
                      check_circle
                    </span>
                    Rendered &amp; Ready
                  </span>
                  <span className="font-mono text-[11px] text-[#89938e]">{realDurationSeconds ? formatSeconds(realDurationSeconds) : "—"}</span>
                </div>

                {/* Vertical Player Container */}
                <div
                  ref={playerContainerRef}
                  className="relative w-full aspect-[9/16] bg-[#0c0f0d] rounded-xl border border-[#404945]/60 overflow-hidden flex flex-col justify-between group shadow-inner"
                >
                  {/* Real video element for stream playback */}
                  {previewUrl ? (
                    <video
                      ref={videoRef}
                      src={previewUrl}
                      playsInline
                      preload="auto"
                      className="absolute inset-0 w-full h-full object-cover z-0 cursor-pointer"
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration;
                        if (d && !isNaN(d) && d > 0) {
                          setStreamDuration(d);
                        }
                      }}
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onTimeUpdate={(e) => {
                        const el = e.currentTarget;
                        setCurrentTimeSeconds(el.currentTime);
                        if (el.duration) {
                          setPlayerProgress(Math.round((el.currentTime / el.duration) * 100));
                        }
                      }}
                      onEnded={() => setIsPlaying(false)}
                      onClick={() => {
                        if (videoRef.current) {
                          if (isPlaying) {
                            videoRef.current.pause();
                            setIsPlaying(false);
                          } else {
                            videoRef.current.play().then(() => setIsPlaying(true)).catch(() => { });
                          }
                        }
                      }}
                    />
                  ) : (
                    /* Video Stream Loading Placeholder (Clean dark poster) */
                    <div className="absolute inset-0 w-full h-full flex flex-col items-center justify-center bg-[#0c0f0d] z-0 p-6 text-center">
                      <div className="w-12 h-12 rounded-full bg-[#1d201e] border border-[#404945]/60 flex items-center justify-center text-[#ffc665] mb-3 shadow-md">
                        <span className="material-symbols-outlined text-[24px] animate-spin">refresh</span>
                      </div>
                      <span className="text-xs text-[#bfc9c3] font-medium">Loading video playback stream...</span>
                      <span className="text-[11px] text-[#89938e] mt-1 font-mono">
                        {video?.durationSeconds ? `${Math.round(video.durationSeconds)}s · 1080×1920` : "Preparing video player"}
                      </span>
                    </div>
                  )}

                  {/* Top Playback Header */}
                  <div className="relative z-10 p-3 bg-gradient-to-b from-black/80 via-black/40 to-transparent flex justify-between items-center text-[#e1e3df]">
                    <span className="text-xs font-medium drop-shadow truncate pr-2">{projectTitle}</span>
                    <button
                      type="button"
                      onClick={() => {
                        const el = playerContainerRef.current || videoRef.current;
                        if (el) {
                          if (document.fullscreenElement) {
                            document.exitFullscreen().catch(() => { });
                          } else {
                            el.requestFullscreen().catch(() => { });
                          }
                        }
                      }}
                      className="w-7 h-7 rounded-full bg-[#1d201e]/70 hover:bg-[#1d201e] flex items-center justify-center text-[#e1e3df] transition-colors cursor-pointer"
                      title="Toggle Fullscreen"
                    >
                      <span className="material-symbols-outlined text-[16px]">fullscreen</span>
                    </button>
                  </div>

                  {/* Big Centered Play Trigger Button */}
                  <button
                    type="button"
                    onClick={() => {
                      if (videoRef.current && previewUrl) {
                        if (isPlaying) {
                          videoRef.current.pause();
                          setIsPlaying(false);
                        } else {
                          videoRef.current.play().then(() => setIsPlaying(true)).catch(() => { });
                        }
                      } else {
                        setIsPlaying(!isPlaying);
                      }
                    }}
                    className={`relative z-10 mx-auto my-auto w-14 h-14 rounded-full bg-[#e5a93c] text-[#111412] flex items-center justify-center shadow-xl hover:scale-105 transition-all cursor-pointer ${isPlaying ? "opacity-0 hover:opacity-100" : "opacity-100"
                      }`}
                  >
                    <span className="material-symbols-outlined text-[32px]" style={{ fontVariationSettings: "'FILL' 1" }}>
                      {isPlaying ? "pause" : "play_arrow"}
                    </span>
                  </button>

                  {/* Bottom Subtitles and Player Controls */}
                  <div className="relative z-10 p-3 bg-gradient-to-t from-black/90 via-black/60 to-transparent flex flex-col gap-2">
                    {showCaptions && (() => {
                      const t = currentTimeSeconds > 0 ? currentTimeSeconds : (playerProgress / 100) * (video?.durationSeconds || 60);
                      const activePhrase = captionPhrases.find((p) => t >= p.startSec && t <= p.endSec);
                      const phraseText = activePhrase?.text || (rawScenes.length > 0 ? (rawScenes[Math.min(rawScenes.length - 1, Math.floor((playerProgress / 100) * rawScenes.length))]?.narration) : null);
                      if (!phraseText) return null;
                      return (
                        <div className="bg-[#0c0f0d]/90 border border-[#404945]/40 rounded-lg p-2 text-center shadow-lg backdrop-blur-md transition-opacity">
                          <p className="text-xs text-[#e1e3df] font-medium line-clamp-2 leading-relaxed">
                            “{phraseText}”
                          </p>
                        </div>
                      );
                    })()}

                    {/* Seekbar Slider */}
                    <div
                      className="flex items-center gap-2 cursor-pointer py-1"
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const clickX = e.clientX - rect.left;
                        const pct = Math.max(0, Math.min(100, Math.round((clickX / rect.width) * 100)));
                        setPlayerProgress(pct);
                        if (videoRef.current && videoRef.current.duration) {
                          const newTime = (pct / 100) * videoRef.current.duration;
                          videoRef.current.currentTime = newTime;
                          setCurrentTimeSeconds(newTime);
                        }
                      }}
                    >
                      <div className="flex-1 h-1.5 bg-[#282b28] rounded-full overflow-hidden">
                        <div className="bg-[#ffc665] h-full rounded-full transition-all duration-75" style={{ width: `${playerProgress}%` }}></div>
                      </div>
                    </div>

                    {/* Control Tray */}
                    <div className="flex items-center justify-between text-[#e1e3df] text-xs">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (videoRef.current && previewUrl) {
                              if (isPlaying) {
                                videoRef.current.pause();
                                setIsPlaying(false);
                              } else {
                                videoRef.current.play().then(() => setIsPlaying(true)).catch(() => { });
                              }
                            } else {
                              setIsPlaying(!isPlaying);
                            }
                          }}
                          className="hover:text-[#ffc665] cursor-pointer"
                          title={isPlaying ? "Pause video" : "Play video"}
                        >
                          <span className="material-symbols-outlined text-[19px]">
                            {isPlaying ? "pause_circle" : "play_circle"}
                          </span>
                        </button>
                        <span className="font-mono text-[11px] text-[#89938e]">
                          {formatSeconds(currentTimeSeconds)} / {realDurationSeconds ? formatSeconds(realDurationSeconds) : "—"}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (videoRef.current) {
                              const nextMuted = !isMuted;
                              videoRef.current.muted = nextMuted;
                              setIsMuted(nextMuted);
                            }
                          }}
                          className="hover:text-[#ffc665] cursor-pointer p-0.5 rounded transition-colors"
                          title={isMuted ? "Unmute audio" : "Mute audio"}
                        >
                          <span className="material-symbols-outlined text-[17px]">
                            {isMuted ? "volume_off" : "volume_up"}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowCaptions((prev) => !prev)}
                          className={`hover:text-[#ffc665] cursor-pointer p-0.5 rounded transition-colors ${showCaptions ? "text-[#ffc665]" : "text-[#89938e]"
                            }`}
                          title={showCaptions ? "Hide subtitle bar" : "Show subtitle bar"}
                        >
                          <span className="material-symbols-outlined text-[17px]">
                            {showCaptions ? "closed_caption" : "closed_caption_disabled"}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between text-xs px-1">
                  <button
                    type="button"
                    onClick={handleRegenerate}
                    disabled={regenerating}
                    className="text-[#89938e] hover:text-[#e1e3df] text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    title="Re-render entire video"
                  >
                    <span className={`material-symbols-outlined text-[14px] ${regenerating ? "animate-spin" : ""}`}>replay</span>
                    <span>{regenerating ? "Starting re-render..." : "Re-render entire video"}</span>
                  </button>
                  <span className="font-mono text-[10px] text-[#9bd3b0] font-semibold">PASSED QC</span>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ── STATE C: GENERATION FAILED (ERROR STATE) ────────────────────── */}
        {studioState === "failed" && (
          <div className="max-w-4xl mx-auto w-full flex flex-col gap-5">
            {/* Error Banner */}
            <div className="bg-[#191c1a] border border-[#ffb4ab]/40 rounded-xl p-5 sm:p-6 shadow-sm">
              <div className="flex items-start gap-4">
                <div className="w-10 h-10 rounded-full bg-[#93000a]/30 border border-[#ffb4ab]/40 text-[#ffb4ab] flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[24px]">error</span>
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 text-[#ffb4ab] text-xs font-semibold uppercase tracking-wider mb-1">
                    <span>Generation Interrupted</span>
                  </div>
                  <h1 className="text-2xl font-medium text-[#e1e3df] mb-2 tracking-tight">
                    We couldn&apos;t finish your video
                  </h1>
                  <p className="text-sm text-[#bfc9c3] leading-relaxed max-w-2xl">
                    {job?.errorMessage ||
                      job?.error?.message ||
                      "An unexpected failure occurred while compositing scene motion graphics with the voice narration audio track. None of your storyboard edits or generated voice tracks have been lost."}
                  </p>

                  {/* Diagnostic info box */}
                  <div className="mt-4 p-3 rounded-lg bg-[#0c0f0d] border border-[#404945]/40 text-xs flex flex-wrap items-center justify-between gap-2 font-mono text-[#89938e]">
                    <span>ERROR ID: {job?.errorCode || job?.error?.code || "GENERATION_FAILED"}</span>
                    <span>FAIL_STAGE: {job?.stage || "unknown"}</span>
                    <span>JOB_REV: {job?.revision ?? 1}</span>
                  </div>

                  {/* Recovery Actions */}
                  <div className="flex flex-wrap items-center gap-3 mt-5 pt-4 border-t border-[#404945]/30">
                    <button
                      type="button"
                      onClick={handleRetry}
                      disabled={retrying}
                      className="px-5 py-2.5 rounded-lg bg-[#e5a93c] hover:bg-[#ffc665] text-[#111412] text-xs font-bold flex items-center gap-2 transition-all shadow-md cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[17px]">
                        {retrying ? "progress_activity" : "refresh"}
                      </span>
                      <span>{retrying ? "Retrying..." : "Try again"}</span>
                    </button>
                    <Link
                      href={`/projects/${projectId}/storyboard`}
                      className="px-4 py-2.5 rounded-lg bg-[#1d201e] border border-[#404945] hover:border-[#89938e] text-[#e1e3df] text-xs font-medium flex items-center gap-2 transition-colors"
                    >
                      <span className="material-symbols-outlined text-[17px]">dashboard</span>
                      <span>Back to storyboard</span>
                    </Link>
                    <button
                      type="button"
                      onClick={() => alert(`Support ticket initiated for Job ${currentJobId || projectId}`)}
                      className="px-3.5 py-2.5 rounded-lg text-[#89938e] hover:text-[#e1e3df] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">support_agent</span>
                      <span>Contact support with Error ID</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Preserved Assets Safe State Grid */}
            <section aria-label="Safe Work Assets" className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-5 shadow-sm">
              <h2 className="text-base font-medium text-[#e1e3df] mb-1">Preserved Workspace Assets</h2>
              <p className="text-xs text-[#bfc9c3] mb-4">
                The following components are preserved for recovery:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-[#1d201e] border border-[#404945]/30 flex items-start gap-2.5">
                  <span
                    className="material-symbols-outlined text-[#9bd3b0] text-[20px]"
                    style={{ fontVariationSettings: "'FILL' 1" }}
                  >
                    check_circle
                  </span>
                  <div>
                    <strong className="text-[#e1e3df] block font-medium">Storyboard Scenes</strong>
                    <span className="text-[#bfc9c3] text-[11px]">
                      {totalScenes ? `All ${totalScenes} prompt setups & layouts intact` : "Approved storyboard preserved"}
                    </span>
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#1d201e] border border-[#404945]/30 flex items-start gap-2.5">
                  <span
                    className="material-symbols-outlined text-[#9bd3b0] text-[20px]"
                    style={{ fontVariationSettings: "'FILL' 1" }}
                  >
                    check_circle
                  </span>
                  <div>
                    <strong className="text-[#e1e3df] block font-medium">Voiceover Audio</strong>
                    <span className="text-[#bfc9c3] text-[11px]">
                      {totalScenes
                        ? `${completedScenesCount}/${totalScenes} scene voice tracks processed`
                        : "Speech assets stored"}
                    </span>
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#1d201e] border border-[#404945]/30 flex items-start gap-2.5">
                  <span
                    className="material-symbols-outlined text-[#9bd3b0] text-[20px]"
                    style={{ fontVariationSettings: "'FILL' 1" }}
                  >
                    check_circle
                  </span>
                  <div>
                    <strong className="text-[#e1e3df] block font-medium">Subtitles &amp; Timing</strong>
                    <span className="text-[#bfc9c3] text-[11px]">Synced timestamp JSON cached</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ── STATE D: REVISION RENDERING ─────────────────────────────────── */}
        {studioState === "revision" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-7 flex flex-col gap-4">
              {/* Revision Header */}
              <div className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-5 sm:p-6 shadow-sm">
                <div className="flex items-center gap-2 text-[#ffc665] text-xs font-semibold uppercase tracking-wider mb-1.5">
                  <span className="material-symbols-outlined text-[16px] animate-spin">sync</span>
                  <span>Revision in progress</span>
                </div>
                <h1 className="text-2xl font-medium text-[#e1e3df] mb-2 tracking-tight">
                  Rendering your requested changes
                </h1>
                <p className="text-sm text-[#bfc9c3] max-w-xl leading-relaxed">
                  We are updating your video while preserving unchanged assets and timing layers.
                </p>

                {/* Active Revision Badge Note */}
                <div className="mt-4 p-3 rounded-lg bg-[#1d201e] border border-[#ffc665]/40 flex items-start gap-3">
                  <span className="material-symbols-outlined text-[#ffc665] text-[20px] shrink-0 mt-0.5">
                    change_circle
                  </span>
                  <div className="text-xs">
                    <span className="text-[#e1e3df] font-medium block">Active revision status:</span>
                    <p className="text-[#bfc9c3] mt-0.5">
                      {job?.progress?.statusDetail || "Processing video revision job..."}
                    </p>
                  </div>
                </div>

                {/* Real Revision Progress Bar */}
                <div className="mt-4">
                  <div className="flex justify-between items-center text-xs mb-1.5 gap-2">
                    <span className="text-[#e1e3df] font-medium truncate">
                      {job?.progress?.statusDetail ||
                        (currentSceneNumber && totalScenes
                          ? `Processing scene ${currentSceneNumber} of ${totalScenes}`
                          : "Compiling revision...")}
                    </span>
                    <span className="font-semibold text-[#ffc665] shrink-0">{overallPercent}% complete</span>
                  </div>
                  <div className="w-full h-2 bg-[#282b28] rounded-full overflow-hidden">
                    <div
                      className="bg-[#e5a93c] h-full rounded-full transition-all duration-300"
                      style={{ width: `${overallPercent}%` }}
                    ></div>
                  </div>
                </div>
              </div>

              {/* Comparison note */}
              <div className="bg-[#191c1a] border border-[#2e3530] rounded-xl p-4 flex items-center justify-between shadow-sm">
                <div className="flex items-center gap-3">
                  <span className="material-symbols-outlined text-[#89938e] text-[22px]">history</span>
                  <div className="text-xs">
                    <span className="text-[#e1e3df] font-medium block">Previous video remains accessible</span>
                    <span className="text-[#bfc9c3]">
                      {realDurationSeconds
                        ? `Previous version (${formatSeconds(realDurationSeconds)}) can still be reviewed.`
                        : "Previous video version remains preserved."}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStudioState("ready")}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#282b28] border border-[#404945]/60 hover:text-[#e1e3df] cursor-pointer"
                >
                  View Previous
                </button>
              </div>
            </section>

            {/* Right Column: Compact Dual Frame (Col 8-12) */}
            <section aria-label="Revision Canvas" className="lg:col-span-5 flex flex-col items-center">
              <div className="w-full max-w-[340px] bg-[#191c1a] border border-[#2e3530] rounded-2xl p-3 flex flex-col shadow-lg">
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#404945]/30 px-1">
                  <span className="text-xs text-[#bfc9c3] font-medium">Active Revision Job</span>
                  <span className="font-mono text-[10px] text-[#89938e]">{overallPercent}%</span>
                </div>

                {/* Compact playable frame */}
                <div className="relative w-full aspect-[9/16] bg-[#0c0f0d] rounded-xl border border-[#404945]/60 overflow-hidden flex flex-col justify-between shadow-inner">
                  <div className="relative z-10 p-2 bg-black/60 flex items-center justify-between text-xs">
                    <span className="text-[#e1e3df] text-[11px]">{activeStageBadgeText}</span>
                    <span className="font-mono text-[10px] text-[#ffc665] font-semibold">
                      {job?.state ? job.state.toUpperCase() : "RUNNING"}
                    </span>
                  </div>

                  {/* Overlaid revision progress */}
                  <div className="relative z-10 m-auto text-center p-4 rounded-xl bg-[#0c0f0d]/90 border border-[#ffc665]/40 backdrop-blur-sm max-w-[230px] shadow-lg">
                    <span className="material-symbols-outlined text-[26px] text-[#ffc665] animate-spin">
                      autorenew
                    </span>
                    <p className="text-xs text-[#e1e3df] font-medium mt-1.5">
                      {currentSceneNumber && totalScenes
                        ? `Updating scene ${currentSceneNumber} of ${totalScenes}`
                        : "Updating video revision"}
                    </p>
                    <span className="font-mono text-[10px] text-[#89938e] block mt-0.5">
                      Est. remaining: {estRemaining}
                    </span>
                  </div>

                  <div className="relative z-10 p-2 bg-black/80 flex items-center justify-between text-xs text-[#89938e]">
                    <span className="text-[11px] truncate">
                      {totalFrames != null && currentFrame != null
                        ? `${currentFrame.toLocaleString()} / ${totalFrames.toLocaleString()} frames`
                        : (job?.progress?.statusDetail || "Processing revision")}
                    </span>
                    <span className="material-symbols-outlined text-[16px] text-[#e1e3df]">movie</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}
      </main>

      {/* ── Cancel Confirmation Modal Dialog ─────────────────────────────── */}
      {showCancelModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 transition-opacity duration-200"
        >
          <div className="bg-[#191c1a] border border-[#404945]/60 rounded-2xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-full bg-[#93000a]/30 border border-[#ffb4ab]/40 text-[#ffb4ab] flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[22px]">warning</span>
              </div>
              <div className="flex-1">
                <h2 className="text-lg font-medium text-[#e1e3df]" id="cancel-modal-title">
                  Cancel video generation?
                </h2>
                <p className="text-xs text-[#bfc9c3] mt-1.5 leading-relaxed">
                  Your current generation will be cancelled. Work already started by an external provider may still complete in background cache.
                </p>
              </div>
            </div>

            <div className="p-3 rounded-lg bg-[#1d201e] text-xs text-[#bfc9c3] border border-[#404945]/30 flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-[#89938e]">info</span>
              <span>Your storyboard and written narration will remain completely safe.</span>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="px-4 py-2 rounded-lg bg-[#1d201e] border border-[#404945] hover:bg-[#282b28] text-[#e1e3df] text-xs font-medium transition-colors cursor-pointer"
              >
                Keep generating
              </button>
              <button
                type="button"
                onClick={handleCancel}
                disabled={cancelling}
                className="px-4 py-2 rounded-lg bg-[#93000a] hover:bg-[#93000a]/80 text-[#ffdad6] border border-[#ffb4ab]/40 text-xs font-semibold transition-colors cursor-pointer"
              >
                {cancelling ? "Cancelling..." : "Cancel generation"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <footer className="bg-[#111412] border-t border-[#404945]/30 mt-auto">
        <div className="flex flex-col sm:flex-row justify-between items-center w-full px-4 sm:px-6 lg:px-8 py-4 max-w-7xl mx-auto gap-3">
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#89938e]">
            Private workspace · ReelFlow
          </div>
          <nav aria-label="Footer Links" className="flex items-center gap-6 text-xs text-[#89938e]">
            <Link className="hover:text-[#bfc9c3] transition-colors" href="#support">
              Support
            </Link>
            <Link className="hover:text-[#bfc9c3] transition-colors" href="#security">
              Security
            </Link>
            <Link className="hover:text-[#bfc9c3] transition-colors" href="#terms">
              Terms
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
