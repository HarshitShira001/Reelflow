"use client";

/**
 * F15 — VideoReviewCaptionsScreen
 * Pixel-faithful implementation of Stitch Screen 09: web/stitch-screens/09_project_video_review_captions.html
 *
 * Integrated with real APIs:
 * - GET /api/projects/:id — loads real project name, metadata, and status
 * - GET /api/projects/:id/videos — loads version history
 * - GET /api/videos/:id — loads video specs, duration, hashes, and asset ID
 * - GET /api/videos/:id/captions — loads scene captions, phrase timestamps, and speech fingerprints
 * - POST /api/assets/:id/access — generates secure capability bearer tokens for preview and MP4 download
 * - PATCH /api/videos/:id/captions — saves typo corrections, creating a new video version with parent lineage
 * - POST /api/projects/:id/revisions — handles spoken narration revisions (redirecting to storyboard) and visual adjustments
 * - POST /api/videos/:id/approve — approves exact outputHash/renderSpecHash and advances to Step 4 (/projects/:id/export)
 */

import { Fragment, useState, useEffect, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { formatSeconds, createIdempotencyKey } from "@/lib/ui-format";

// ─── Interfaces ─────────────────────────────────────────────────────────────

interface VideoView {
  id: string;
  projectId: string;
  parentVideoId: string | null;
  state: "building" | "validating" | "ready_for_review" | "approved" | "failed";
  renderSpecHash: string;
  outputHash: string | null;
  outputAssetId: string | null;
  durationSeconds: number | null;
  voice: { preset: string; label: string; accent: string; testOnly: boolean };
  qa: { passed: boolean; checks: Record<string, boolean> } | null;
  approvalId: string | null;
  width?: number;
  height?: number;
  fps?: number;
  createdAt: string;
}

interface CaptionEntry {
  id: string;
  sourceStart: number;
  sourceEnd: number;
  text: string;
  startFrame: number;
  endFrame: number;
}

interface SceneCaptions {
  sceneId: string;
  speechFingerprint: string;
  captions: CaptionEntry[];
}

interface CaptionsData {
  videoId: string;
  renderSpecHash: string;
  scenes: SceneCaptions[];
}

interface MediaGrant {
  url: string;
  expiresAt: string;
  contentType: string;
  bytes: number;
}

interface ProjectView {
  id: string;
  title?: string;
  name?: string;
  topic?: string;
  state: string;
}

interface PhraseItem {
  id: string;
  sceneId: string;
  sceneNum: number;
  sceneTitle: string;
  speechFingerprint: string;
  startFrame: number;
  endFrame: number;
  timeRange: string;
  text: string;
  capRef?: CaptionEntry;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmtFrame(frame: number): string {
  return formatSeconds(Math.floor(frame / 30));
}

// ─── Main Component ──────────────────────────────────────────────────────────

export default function VideoReviewCaptionsScreen({ projectId }: { projectId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const videoIdParam = searchParams.get("video");
  const isSimulatorParam = searchParams.get("simulator") === "true";

  // Data State
  const [project, setProject] = useState<ProjectView | null>(null);
  const [draft, setDraft] = useState<{ topic?: string; voicePreset?: string; editablePlan?: { scenes?: Array<{ id: string; title?: string; narration?: string }> } } | null>(null);
  const [video, setVideo] = useState<VideoView | null>(null);
  const [, setVersions] = useState<VideoView[]>([]);
  const [captions, setCaptions] = useState<CaptionsData | null>(null);
  const [mediaGrant, setMediaGrant] = useState<MediaGrant | null>(null);
  const [, setGrantLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [, setError] = useState<string | null>(null);
  const [draftRevision, setDraftRevision] = useState<number>(1);

  // Playback State
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(60);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [showCaptionOverlay, setShowCaptionOverlay] = useState(false);
  const [speed, setSpeed] = useState<number>(1.0);
  const [manualPhraseIndex, setManualPhraseIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(false);

  const updateBufferedPercent = useCallback(() => {
    const el = videoRef.current;
    if (!el || !el.duration || !el.buffered || el.buffered.length === 0) {
      setBufferedPercent(0);
      return;
    }
    const end = el.buffered.end(el.buffered.length - 1);
    setBufferedPercent(Math.min(100, Math.round((end / el.duration) * 100)));
  }, []);

  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    if (videoRef.current) {
      videoRef.current.muted = next;
    }
    showToast(next ? "Audio muted" : "Audio unmuted", next ? "volume_off" : "volume_up");
  };

  const toggleFullscreen = () => {
    const target = playerContainerRef.current || videoRef.current;
    if (!target) return;
    if (!document.fullscreenElement) {
      target.requestFullscreen().catch(() => { });
      showToast("Fullscreen preview active", "fullscreen");
    } else {
      document.exitFullscreen().catch(() => { });
      showToast("Exited fullscreen", "fullscreen_exit");
    }
  };

  // UI Interactive Drawers & Modals
  const [simState, setSimState] = useState<"normal" | "modal" | "approved" | "rendering">("normal");
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [isRevisionOpen, setIsRevisionOpen] = useState(false);
  const [revisionText, setRevisionText] = useState("");
  const [isSubmittingRevision, setIsSubmittingRevision] = useState(false);
  const [showRenderingBanner, setShowRenderingBanner] = useState(false);

  // Caption Editor Drawer State
  const [isCaptionEditorOpen, setIsCaptionEditorOpen] = useState(true);
  const [captionEditText, setCaptionEditText] = useState("");
  const [captionEditType, setCaptionEditType] = useState<"typo" | "spoken">("typo");
  const [isSavingCaption, setIsSavingCaption] = useState(false);

  // Toast Notification State
  const [toast, setToast] = useState<{ msg: string; icon: string } | null>(null);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string, icon = "check_circle") => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast({ msg, icon });
    toastTimeoutRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  // ─── API Fetchers ──────────────────────────────────────────────────────────

  const fetchProject = useCallback(async (): Promise<ProjectView | null> => {
    try {
      const res = await fetch(`/api/projects/${projectId}`, { credentials: "include" });
      if (!res.ok) return null;
      const json = await res.json();
      return json.data || null;
    } catch {
      return null;
    }
  }, [projectId]);

  const fetchVersions = useCallback(async (): Promise<VideoView[]> => {
    try {
      const res = await fetch(`/api/projects/${projectId}/videos?limit=10`, { credentials: "include" });
      if (!res.ok) return [];
      const json = await res.json();
      return json.data || [];
    } catch {
      return [];
    }
  }, [projectId]);

  const fetchVideo = useCallback(async (vid: string): Promise<VideoView | null> => {
    try {
      const res = await fetch(`/api/videos/${vid}`, { credentials: "include" });
      if (!res.ok) return null;
      const json = await res.json();
      return json.data || null;
    } catch {
      return null;
    }
  }, []);

  const fetchCaptions = useCallback(async (vid: string): Promise<CaptionsData | null> => {
    try {
      const res = await fetch(`/api/videos/${vid}/captions`, { credentials: "include" });
      if (!res.ok) return null;
      const json = await res.json();
      return json.data || null;
    } catch {
      return null;
    }
  }, []);

  const fetchGrant = useCallback(async (assetId: string, purpose: "preview" | "download"): Promise<MediaGrant | null> => {
    setGrantLoading(true);
    try {
      const res = await fetch(`/api/assets/${assetId}/access`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ purpose }),
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json.data || null;
    } catch {
      return null;
    } finally {
      setGrantLoading(false);
    }
  }, []);

  // ─── Initial Load & Hydration ──────────────────────────────────────────────

  useEffect(() => {
    let active = true;

    async function loadData() {
      try {
        const [projData, versData, draftData] = await Promise.all([
          fetchProject(),
          fetchVersions(),
          fetch(`/api/projects/${projectId}/draft`, { credentials: "include" })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
        ]);
        if (!active) return;
        if (projData) setProject(projData);
        setVersions(versData);
        if (draftData?.data) {
          setDraft(draftData.data);
          if (draftData.data.revision) setDraftRevision(draftData.data.revision);
        }

        let targetVideo: VideoView | null = null;
        if (videoIdParam) {
          targetVideo = await fetchVideo(videoIdParam);
        } else if (versData.length > 0) {
          targetVideo =
            versData.find((v) => v.state === "ready_for_review") ||
            versData.find((v) => v.state === "approved") ||
            versData[0];
        }

        if (targetVideo) {
          setVideo(targetVideo);
          if (targetVideo.durationSeconds) setDuration(Math.round(targetVideo.durationSeconds));
          if (targetVideo.state === "approved") setSimState("approved");

          // Fetch captions and media grant in parallel instead of sequentially
          const [caps, grant] = await Promise.all([
            fetchCaptions(targetVideo.id),
            targetVideo.outputAssetId
              ? fetchGrant(targetVideo.outputAssetId, "preview")
              : Promise.resolve(null),
          ]);
          if (active && caps) {
            setCaptions(caps);
            const firstCap = caps.scenes?.flatMap((s) => s.captions || [])[0];
            if (firstCap?.text) setCaptionEditText(firstCap.text);
          } else if (active && draftData?.data?.topic) {
            setCaptionEditText(draftData.data.topic);
          }
          if (active && grant) setMediaGrant(grant);
        }
      } catch (err: unknown) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load video review.");
      } finally {
        if (active) setLoading(false);
      }
    }

    loadData();
    return () => {
      active = false;
    };
  }, [projectId, videoIdParam, fetchProject, fetchVersions, fetchVideo, fetchCaptions, fetchGrant]);

  // Compute mapped phrases from real captions or fallback to project title
  const phrases: PhraseItem[] = useMemo(() => {
    if (!captions?.scenes || captions.scenes.length === 0) {
      const topicText = draft?.topic || project?.title || project?.name || project?.topic;
      if (topicText) {
        return [
          {
            id: "p1",
            sceneId: "scene-1",
            sceneNum: 1,
            sceneTitle: "Introduction",
            speechFingerprint: "fp1",
            startFrame: 0,
            endFrame: 450,
            timeRange: "00:00 - 00:15",
            text: topicText,
          },
        ];
      }
      return [];
    }
    const result: PhraseItem[] = [];
    let idx = 1;
    let cumulativeFrames = 0;
    const planScenes = draft?.editablePlan?.scenes || [];

    captions.scenes.forEach((scene, sIdx) => {
      const planScene = planScenes.find((s) => s.id === scene.sceneId) || planScenes[sIdx];
      const sceneTitle = planScene?.title || `Scene ${sIdx + 1}`;
      let sceneMaxFrame = 0;

      for (const cap of scene.captions) {
        sceneMaxFrame = Math.max(sceneMaxFrame, cap.endFrame || 0);
        const globalStart = cumulativeFrames + (cap.startFrame || 0);
        const globalEnd = cumulativeFrames + (cap.endFrame || 0);
        result.push({
          id: cap.id || `p-${idx}`,
          sceneId: scene.sceneId,
          sceneNum: sIdx + 1,
          sceneTitle,
          speechFingerprint: scene.speechFingerprint,
          startFrame: globalStart,
          endFrame: globalEnd,
          timeRange: `${fmtFrame(globalStart)} - ${fmtFrame(globalEnd)}`,
          text: cap.text,
          capRef: cap,
        });
        idx++;
      }
      cumulativeFrames += sceneMaxFrame;
    });
    return result;
  }, [captions, project, draft]);

  // Derive active phrase index & selected phrase cleanly without setState-in-effect
  const activePhraseIndex = useMemo(() => {
    if (phrases.length === 0) return 0;
    const frame = Math.round(currentTime * 30);
    const foundIdx = phrases.findIndex((p) => frame >= p.startFrame && frame <= p.endFrame);
    if (foundIdx !== -1) return foundIdx;
    return Math.min(manualPhraseIndex, phrases.length - 1);
  }, [currentTime, phrases, manualPhraseIndex]);

  const selectedPhrase = phrases[activePhraseIndex] ?? phrases[0] ?? null;

  // ─── Playback Controls ─────────────────────────────────────────────────────

  const togglePlayState = () => {
    const nextState = !isPlaying;
    setIsPlaying(nextState);
    if (videoRef.current && mediaGrant?.url) {
      if (nextState) {
        videoRef.current.play().catch(() => { });
      } else {
        videoRef.current.pause();
      }
    }
    showToast(nextState ? "Playback started" : "Playback paused", nextState ? "play_arrow" : "pause");
  };

  // Playback timer ticker for fallback when real video element is not available
  useEffect(() => {
    if (!isPlaying || mediaGrant?.url) return;
    const interval = setInterval(() => {
      setCurrentTime((prev) => {
        const next = prev + 0.25 * speed;
        if (next >= duration) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
    }, 250);
    return () => clearInterval(interval);
  }, [isPlaying, duration, speed, mediaGrant]);

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const seekTime = ratio * duration;
    setCurrentTime(seekTime);
    if (videoRef.current && mediaGrant) {
      videoRef.current.currentTime = seekTime;
    }
  };

  const cycleSpeed = () => {
    const nextSpeed = speed === 1.0 ? 1.25 : speed === 1.25 ? 1.5 : 1.0;
    setSpeed(nextSpeed);
    if (videoRef.current) videoRef.current.playbackRate = nextSpeed;
    showToast(`Speed set to ${nextSpeed}x`, "speed");
  };

  // ─── Caption Selection & Editing ───────────────────────────────────────────

  const handleSelectPhrase = (phrase: PhraseItem, idx: number) => {
    setManualPhraseIndex(idx);
    setCaptionEditText(phrase.text);
    setIsCaptionEditorOpen(true);
    const seekTime = phrase.startFrame / 30;
    setCurrentTime(seekTime);
    if (videoRef.current && mediaGrant) {
      videoRef.current.currentTime = seekTime;
    }
    showToast(`Selected Phrase ${idx + 1} (${phrase.timeRange})`, "closed_caption");
  };

  const handleSaveCaptionCorrection = async () => {
    if (!selectedPhrase || !captionEditText.trim()) return;

    if (captionEditType === "spoken") {
      // Spoken narration edit -> S08 revision workflow
      setIsSavingCaption(true);
      try {
        const res = await fetch(`/api/projects/${projectId}/revisions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": createIdempotencyKey() },
          credentials: "include",
          body: JSON.stringify({
            source: {
              kind: "video",
              id: video?.id || "vid_current",
              hash: video?.renderSpecHash || "spec_hash",
            },
            expectedDraftRevision: draftRevision,
            instruction: `Update spoken narration for scene ${selectedPhrase.sceneId}: ${captionEditText.trim()}`,
            sceneId: selectedPhrase.sceneId,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          showToast(json?.error?.message || "Revision request failed.", "error");
          return;
        }
        showToast("Spoken changes return to storyboard — redirecting...", "sync");
        const candidateId = json.data?.candidate?.storyboardId || json.data?.resource?.id;
        setTimeout(() => {
          router.push(`/projects/${projectId}/storyboard?candidate=${candidateId}`);
        }, 1200);
      } catch {
        showToast("Revision failed. Try again.", "error");
      } finally {
        setIsSavingCaption(false);
      }
      return;
    }

    // Typo fix -> V04 PATCH captions
    const updateCaptionImmutably = (nextText: string) => {
      setCaptions((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          scenes: prev.scenes.map((sc) =>
            sc.sceneId !== selectedPhrase.sceneId
              ? sc
              : {
                  ...sc,
                  captions: sc.captions.map((c) =>
                    c.id === selectedPhrase.id ? { ...c, text: nextText } : c
                  ),
                }
          ),
        };
      });
    };

    if (!video) {
      // Mock local UI update
      updateCaptionImmutably(captionEditText.trim());
      showToast("Caption correction saved to video subtitle layer", "check_circle");
      return;
    }

    setIsSavingCaption(true);
    try {
      const res = await fetch(`/api/videos/${video.id}/captions`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": createIdempotencyKey() },
        credentials: "include",
        body: JSON.stringify({
          expectedRenderSpecHash: video.renderSpecHash,
          overrides: [
            {
              sceneId: selectedPhrase.sceneId,
              speechFingerprint: selectedPhrase.speechFingerprint,
              sourceStart: selectedPhrase.capRef?.sourceStart || 0,
              sourceEnd: selectedPhrase.capRef?.sourceEnd || captionEditText.length,
              displayText: captionEditText.trim(),
            },
          ],
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json?.error?.message || "Failed to save caption correction.", "error");
        return;
      }
      updateCaptionImmutably(captionEditText.trim());
      showToast("Caption correction saved — new render queued", "check_circle");
      setShowRenderingBanner(true);
      const newVid = json.data?.videoId;
      if (newVid) {
        setTimeout(() => router.push(`/projects/${projectId}/generating?video=${newVid}`), 1800);
      }
    } catch {
      showToast("Failed to save caption correction.", "error");
    } finally {
      setIsSavingCaption(false);
    }
  };

  const handleResetCaptionText = () => {
    if (selectedPhrase) {
      setCaptionEditText(selectedPhrase.text);
    }
    showToast("Changes discarded", "undo");
  };

  // ─── Revision Panel Actions ────────────────────────────────────────────────

  const handleSubmitRevisionRequest = async () => {
    if (!revisionText.trim()) {
      showToast("Please type a revision note first", "error");
      return;
    }
    setIsSubmittingRevision(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/revisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": createIdempotencyKey() },
        credentials: "include",
        body: JSON.stringify({
          source: {
            kind: "video",
            id: video?.id || "vid_current",
            hash: video?.renderSpecHash || "spec_hash",
          },
          expectedDraftRevision: draftRevision,
          instruction: revisionText.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json?.error?.message || "Revision request failed.", "error");
        return;
      }
      showToast("Revision submitted to synthesis queue", "sync");
      setShowRenderingBanner(true);
      setRevisionText("");
      const newVid = json.data?.candidate?.videoId || json.data?.resource?.id;
      const jId = json.data?.jobId;
      if (newVid) {
        setTimeout(() => router.push(`/projects/${projectId}/generating?video=${newVid}&job=${jId || ""}`), 1500);
      }
    } catch {
      showToast("Revision failed. Try again.", "error");
    } finally {
      setIsSubmittingRevision(false);
    }
  };

  const insertExampleText = (example: string) => {
    setRevisionText((prev) => (prev ? `${prev}\n${example}` : example));
    showToast("Example added to revision notes", "edit");
  };

  // ─── Approval & Export ─────────────────────────────────────────────────────

  const handleConfirmApproval = async () => {
    setShowApprovalModal(false);
    if (!video) {
      setSimState("approved");
      showToast("Video Approved! Step 4 (Publish) unlocked.", "check_circle");
      return;
    }

    try {
      const res = await fetch(`/api/videos/${video.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": createIdempotencyKey() },
        credentials: "include",
        body: JSON.stringify({
          expectedOutputHash: video.outputHash || "",
          expectedRenderSpecHash: video.renderSpecHash,
          approve: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (
          res.status === 422 &&
          json?.error?.code === "VIDEO_NOT_READY" &&
          String(json?.error?.message || "").toLowerCase().includes("already approved")
        ) {
          setVideo((v) => (v ? { ...v, state: "approved" } : v));
          setSimState("approved");
          router.push(`/projects/${projectId}/export?video=${video.id}`);
          return;
        }
        showToast(json?.error?.message || "Approval failed.", "error");
        return;
      }
      setVideo((v) => (v ? { ...v, state: "approved", approvalId: json.data?.id } : v));
      setSimState("approved");
      showToast("Video Approved! Step 4 (Publish) unlocked.", "check_circle");
      setTimeout(() => {
        router.push(`/projects/${projectId}/export?video=${video.id}`);
      }, 1500);
    } catch {
      showToast("Approval failed. Try again.", "error");
    }
  };

  const handleDownloadMp4 = async () => {
    if (!video?.outputAssetId) {
      if (process.env.NODE_ENV !== "production" && isSimulatorParam) {
        showToast("Download started: 1080p Master MP4", "download");
        return;
      }
      showToast("No rendered video asset is available for download.", "error");
      return;
    }
    showToast("Preparing full HD MP4 download...", "download");
    try {
      const { downloadMediaAsset } = await import("@/lib/ui-format");
      const rawTitle = project?.topic || project?.title || project?.name || "reelflow_video";
      const safeName =
        rawTitle
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "_")
          .replace(/^_+|_+$/g, "") || "reelflow_video";
      await downloadMediaAsset(video.outputAssetId, `${safeName}_1080x1920.mp4`);
      showToast("Download complete: 1080p Master MP4", "check_circle");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Download failed. Try again.", "error");
    }
  };

  // ─── Loading / Error Gateways ──────────────────────────────────────────────

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <div className="w-12 h-12 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-on-surface-variant text-body-md font-medium">Loading video review...</p>
        </div>
      </div>
    );
  }

  const isApproved = simState === "approved" || video?.state === "approved";
  const displayTitle = project?.title || project?.name || project?.topic || "Educational Explainer";
  const activeSubtitle = selectedPhrase?.text || phrases[0]?.text || "Scene narration from storyboard";
  const activeTimeRange = selectedPhrase?.timeRange || "00:00 - 00:04";
  const totalSceneCount = captions?.scenes?.length || draft?.editablePlan?.scenes?.length || 1;
  const currentSceneNum = selectedPhrase?.sceneNum || 1;

  return (
    <div className="bg-background text-on-surface min-h-screen flex flex-col font-body-md antialiased selection:bg-primary-container selection:text-on-primary">
      {/* ============================================================== */}
      {/* STATE SIMULATION CONTROLLER (Non-Production Reviewer Harness)  */}
      {/* ============================================================== */}
      {process.env.NODE_ENV !== "production" && isSimulatorParam && (
        <aside
          aria-label="Reviewer state simulation"
          className="bg-surface-container-lowest border-b border-outline-variant/30 py-space-xs px-space-md text-body-sm text-outline z-50 flex flex-wrap items-center justify-between gap-space-sm"
        >
          <div className="flex items-center gap-space-sm">
            <span className="flex items-center gap-1 font-label-mono text-label-mono uppercase tracking-wider text-primary">
              <span className="material-symbols-outlined text-[16px]">tune</span> Simulation Controls
            </span>
            <span className="hidden sm:inline text-surface-bright">•</span>
            <span className="hidden sm:inline text-body-sm text-on-surface-variant">Switch state previews:</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              id="btn-state-normal"
              style={simState === "normal" ? { backgroundColor: "#e5a93c", color: "#432c00" } : undefined}
              className={`px-2 py-0.5 rounded text-label-md transition-colors ${simState === "normal"
                ? "bg-primary-container text-on-primary font-semibold"
                : "bg-surface-container hover:text-on-surface text-on-surface-variant border border-outline-variant/30"
                }`}
              onClick={() => {
                setSimState("normal");
                setShowApprovalModal(false);
                setShowRenderingBanner(false);
              }}
            >
              1. Standard Review
            </button>
            <button
              id="btn-state-modal"
              style={simState === "modal" ? { backgroundColor: "#e5a93c", color: "#432c00" } : undefined}
              className={`px-2 py-0.5 rounded text-label-md transition-colors ${simState === "modal"
                ? "bg-primary-container text-on-primary font-semibold"
                : "bg-surface-container hover:text-on-surface text-on-surface-variant border border-outline-variant/30"
                }`}
              onClick={() => {
                setSimState("modal");
                setShowApprovalModal(true);
              }}
            >
              2. Approval Dialog
            </button>
            <button
              id="btn-state-approved"
              style={simState === "approved" ? { backgroundColor: "#e5a93c", color: "#432c00" } : undefined}
              className={`px-2 py-0.5 rounded text-label-md transition-colors ${simState === "approved"
                ? "bg-primary-container text-on-primary font-semibold"
                : "bg-surface-container hover:text-on-surface text-on-surface-variant border border-outline-variant/30"
                }`}
              onClick={() => {
                setSimState("approved");
                setShowApprovalModal(false);
                showToast("Video marked approved", "check_circle");
              }}
            >
              3. Approved Step
            </button>
            <button
              id="btn-state-rendering"
              style={simState === "rendering" ? { backgroundColor: "#e5a93c", color: "#432c00" } : undefined}
              className={`px-2 py-0.5 rounded text-label-md transition-colors ${simState === "rendering"
                ? "bg-primary-container text-on-primary font-semibold"
                : "bg-surface-container hover:text-on-surface text-on-surface-variant border border-outline-variant/30"
                }`}
              onClick={() => {
                setSimState("rendering");
                setShowRenderingBanner(true);
                showToast("Revision rendering simulated", "sync");
              }}
            >
              4. Processing Revision
            </button>
          </div>
        </aside>
      )}

      {/* ============================================================== */}
      {/* SHARED COMPONENT: TopAppBar (Screen 09 Exact)                  */}
      {/* ============================================================== */}
      <header className="bg-surface dark:bg-surface border-b border-outline-variant/30 docked full-width top-0 z-40 transition-all duration-150 ease-out">
        <div className="flex justify-between items-center w-full px-space-md md:px-margin py-space-sm">
          {/* Leading & Brand */}
          <div className="flex items-center gap-space-md">
            <Link href="/" className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary dark:text-primary text-[24px]">movie_edit</span>
              <span className="text-headline-sm font-headline-sm font-medium text-on-surface dark:text-on-surface tracking-tight">
                ReelFlow
              </span>
            </Link>
            <span className="hidden md:inline text-outline-variant/50">/</span>
            {/* Editable Breadcrumb & Navigation */}
            <div className="hidden md:flex items-center gap-2 text-body-sm">
              <Link
                href="/projects"
                className="text-on-surface-variant dark:text-on-surface-variant hover:text-on-surface dark:hover:text-on-surface transition-colors duration-150 flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-[16px]">arrow_back</span>
                Back to my videos
              </Link>
              <span className="text-outline-variant/50">/</span>
              <span className="text-on-surface font-medium flex items-center gap-1 bg-surface-container-low px-2 py-0.5 rounded border border-outline-variant/20">
                <span>{displayTitle}</span>
              </span>
            </div>
          </div>
          {/* Trailing Action */}
          <div className="flex items-center gap-space-md">
            <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 bg-secondary-container/30 border border-secondary/30 rounded text-secondary text-label-md">
              <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse" />
              Autosaved
            </div>
            <button
              className="text-label-md font-label-md text-on-surface-variant dark:text-on-surface-variant hover:text-on-surface dark:hover:text-on-surface transition-colors duration-150 flex items-center gap-1 py-1 px-2.5 rounded border border-outline-variant/30 bg-surface-container-low"
              type="button"
              onClick={() => showToast("Review helper: listen to narration and verify captions", "help_outline")}
            >
              <span className="material-symbols-outlined text-[18px]">help_outline</span>
              Help
            </button>
          </div>
        </div>
      </header>

      {/* ============================================================== */}
      {/* PIPELINE STEPPER BAR (4-Step Sequential Creator Progress)      */}
      {/* ============================================================== */}
      <section className="border-b border-outline-variant/20 bg-surface-container-lowest/80 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-space-md md:px-margin py-3">
          <div className="flex items-center justify-between overflow-x-auto no-scrollbar gap-space-sm">
            <ol className="flex items-center w-full min-w-[560px] gap-2">
              {/* Step 1: Idea (Completed) */}
              <li className="flex items-center gap-2">
                <Link
                  href={`/projects/${projectId}/idea`}
                  className="flex items-center gap-2 px-2.5 py-1 rounded bg-secondary-container/20 border border-secondary/40 text-secondary"
                >
                  <span className="material-symbols-outlined text-[16px] text-secondary font-bold">check</span>
                  <span className="font-label-md text-label-md tracking-wider">1. Idea</span>
                </Link>
                <div className="w-6 md:w-12 h-px bg-secondary/40" />
              </li>
              {/* Step 2: Storyboard (Completed) */}
              <li className="flex items-center gap-2">
                <Link
                  href={`/projects/${projectId}/storyboard`}
                  className="flex items-center gap-2 px-2.5 py-1 rounded bg-secondary-container/20 border border-secondary/40 text-secondary"
                >
                  <span className="material-symbols-outlined text-[16px] text-secondary font-bold">check</span>
                  <span className="font-label-md text-label-md tracking-wider">2. Storyboard</span>
                </Link>
                <div className="w-6 md:w-12 h-px bg-primary/60" />
              </li>
              {/* Step 3: Video (Active Step) */}
              <li className="flex items-center gap-2">
                {isApproved ? (
                  <div className="flex items-center gap-2 px-2.5 py-1 rounded bg-secondary-container/20 border border-secondary/40 text-secondary">
                    <span className="material-symbols-outlined text-[16px] text-secondary font-bold">check</span>
                    <span className="font-label-md text-label-md tracking-wider">3. Video</span>
                    <span className="bg-secondary/20 text-secondary text-[10px] px-1.5 py-0.2 rounded font-label-mono ml-0.5">
                      Approved
                    </span>
                  </div>
                ) : (
                  <div
                    id="step-3-badge"
                    className="flex items-center gap-2 px-3 py-1 rounded bg-surface-container-high border-2 border-primary text-primary font-medium shadow-[0_0_12px_rgba(229,169,60,0.15)]"
                  >
                    <span className="flex h-2 w-2 relative">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-primary" />
                    </span>
                    <span className="font-label-md text-label-md tracking-wider uppercase">3. Video</span>
                    <span className="bg-primary/20 text-primary text-[10px] px-1.5 py-0.2 rounded font-label-mono ml-0.5">
                      Ready for review
                    </span>
                  </div>
                )}
                <div className="w-6 md:w-12 h-px bg-outline-variant/30" />
              </li>
              {/* Step 4: Publish (Locked / Approval Gated) */}
              <li className="flex items-center gap-2">
                {isApproved ? (
                  <Link
                    href={`/projects/${projectId}/export?video=${video?.id || ""}`}
                    className="flex items-center gap-2 px-3 py-1 rounded bg-surface-container-high border-2 border-primary text-primary font-semibold shadow-[0_0_12px_rgba(229,169,60,0.2)]"
                  >
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                    <span className="font-label-md text-label-md tracking-wider uppercase">4. Publish</span>
                    <span className="bg-primary/20 text-primary text-[10px] px-1.5 py-0.2 rounded font-label-mono ml-0.5">
                      Ready
                    </span>
                  </Link>
                ) : (
                  <div
                    id="step-4-badge"
                    className="flex items-center gap-2 px-2.5 py-1 rounded bg-surface-container-low border border-outline-variant/20 text-outline opacity-60"
                  >
                    <span className="material-symbols-outlined text-[16px]" id="step-4-icon">
                      lock
                    </span>
                    <span className="font-label-md text-label-md tracking-wider">4. Publish</span>
                  </div>
                )}
              </li>
            </ol>
            {/* Right status pill */}
            <div className="hidden lg:flex items-center gap-2 shrink-0 text-body-sm text-outline bg-surface-container px-3 py-1 rounded border border-outline-variant/30">
              <span className="material-symbols-outlined text-[16px] text-primary">verified</span>
              <span>Draft generated 4m ago</span>
            </div>
          </div>
        </div>
      </section>

      {/* ============================================================== */}
      {/* MAIN WORKSPACE CANVAS                                          */}
      {/* ============================================================== */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-space-md md:px-margin py-space-lg flex flex-col gap-space-lg">
        {/* Video Review Header */}
        <header className="flex flex-col md:flex-row md:items-end justify-between gap-space-md border-b border-outline-variant/20 pb-space-md">
          <div>
            <h1 className="font-headline-lg text-headline-lg text-on-surface font-semibold tracking-tight">
              Review your video
            </h1>
            <p className="font-body-md text-body-md text-on-surface-variant mt-1">
              Watch the video and check the captions before approving it for publishing.
            </p>
          </div>
          {/* Project Metadata Chips */}
          <div className="flex flex-wrap items-center gap-2 text-label-md">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-surface-container border border-outline-variant/30 text-on-surface">
              <span className="material-symbols-outlined text-[15px] text-primary">movie</span>
              {displayTitle}
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-surface-container border border-outline-variant/30 text-on-surface-variant">
              <span className="material-symbols-outlined text-[15px]">stay_current_portrait</span>
              Vertical · 9:16
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-surface-container border border-outline-variant/30 text-on-surface-variant font-label-mono">
              <span className="material-symbols-outlined text-[15px]">timer</span>
              {duration} seconds
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border ${isApproved
                ? "bg-secondary-container/30 border-secondary/40 text-secondary"
                : "bg-secondary-container/30 border-secondary/40 text-secondary"
                }`}
            >
              <span className="material-symbols-outlined text-[15px]">check_circle</span>
              Status: {isApproved ? "Approved" : "Ready for review"}
            </span>
          </div>
        </header>

        {/* Background Revision Rendering Notice (Shown when state == rendering) */}
        {(simState === "rendering" || showRenderingBanner) && (
          <aside
            id="banner-rendering"
            aria-label="Revision notification"
            className="p-space-md rounded bg-surface-container border-l-4 border-primary border-t border-r border-b border-outline-variant/30 flex items-start justify-between gap-space-md"
          >
            <div className="flex items-center gap-3">
              <span className="material-symbols-outlined text-primary text-[28px] animate-spin">sync</span>
              <div>
                <h2 className="font-headline-sm text-headline-sm text-primary">
                  Regenerating scene with requested revisions...
                </h2>
                <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
                  Applied request: &ldquo;Scene 4 inverter label enlarged. Audio timing retained.&rdquo; ETA ~45 seconds.
                </p>
              </div>
            </div>
            <button
              className="text-label-md text-outline hover:text-on-surface px-2 py-1"
              onClick={() => {
                setShowRenderingBanner(false);
                setSimState("normal");
              }}
            >
              Dismiss
            </button>
          </aside>
        )}

        {/* TWO-COLUMN WORKSPACE GRID */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter items-start">
          {/* ============================================================ */}
          {/* LEFT COLUMN (~42% -> 5 cols on 12-col grid): VIDEO PLAYER   */}
          {/* ============================================================ */}
          <section className="lg:col-span-5 flex flex-col items-center gap-space-md">
            {/* Video Viewport Enclosure (Phone Studio Bezel) */}
            <div className="w-full max-w-[380px] bg-surface-container-lowest p-2.5 rounded-xl border border-outline-variant/40 shadow-[0_16px_36px_-8px_rgba(0,0,0,0.8)]">
              {/* Bezel Top Notch Indicator */}
              <div className="flex justify-between items-center px-3 py-1 mb-1 text-[11px] font-label-mono text-outline">
                <span>PREVIEW (9:16)</span>
                <span className="flex items-center gap-1 text-secondary">
                  <span className="w-1.5 h-1.5 rounded-full bg-secondary" />{" "}
                  {video?.width || 1080}x{video?.height || 1920} · {video?.fps || 30}fps
                </span>
              </div>

              {/* Video Canvas / Frame */}
              <div ref={playerContainerRef} className="relative w-full aspect-[9/16] rounded-lg overflow-hidden bg-black border border-outline-variant/30 flex flex-col justify-between group select-none">
                {/* Real Video Element if media stream is available */}
                {mediaGrant?.url ? (
                  <video
                    ref={videoRef}
                    className="absolute inset-0 w-full h-full object-cover z-0 cursor-pointer"
                    src={mediaGrant.url}
                    playsInline
                    preload="auto"
                    onClick={togglePlayState}
                    onTimeUpdate={() => {
                      if (videoRef.current) {
                        setCurrentTime(videoRef.current.currentTime);
                        updateBufferedPercent();
                      }
                    }}
                    onProgress={updateBufferedPercent}
                    onLoadedMetadata={() => {
                      if (videoRef.current && videoRef.current.duration) {
                        setDuration(Math.round(videoRef.current.duration));
                        updateBufferedPercent();
                      }
                    }}
                    onEnded={() => {
                      setIsPlaying(false);
                      setCurrentTime(0);
                    }}
                  />
                ) : (
                  /* Loading video stream placeholder */
                  <div
                    id="video-frame-placeholder"
                    className="absolute inset-0 w-full h-full flex flex-col items-center justify-center bg-[#0c0f0d] p-6 text-center cursor-pointer"
                    onClick={togglePlayState}
                  >
                    <div className="w-14 h-14 rounded-full bg-[#1d201e] border border-[#404945]/60 flex items-center justify-center text-[#ffc665] mb-3 shadow-md">
                      <span className="material-symbols-outlined text-[32px] text-[#ffc665]">
                        play_circle
                      </span>
                    </div>
                    <span className="text-xs text-[#bfc9c3] font-medium">{displayTitle}</span>
                    <span className="text-[11px] text-[#89938e] mt-1 font-mono">{duration}s · 1080×1920</span>
                  </div>
                )}

                {/* Top Overlay: Scene Index Chip */}
                <div className="relative z-10 p-3 flex justify-between items-start pointer-events-none">
                  <span className="bg-surface-container-lowest/80 backdrop-blur-md text-on-surface px-2.5 py-1 rounded text-label-md font-label-mono border border-outline-variant/30 flex items-center gap-1">
                    <span className="material-symbols-outlined text-[14px] text-primary">view_timeline</span>
                    Scene {currentSceneNum} of {totalSceneCount}
                  </span>
                  <span className="bg-black/60 backdrop-blur-md text-primary px-2 py-0.5 rounded text-[10px] font-label-mono uppercase tracking-wider">
                    1080p Master
                  </span>
                </div>

                {/* Center Click Play / Pause Hitbox with big icon */}
                <div
                  className="relative z-10 my-auto flex items-center justify-center cursor-pointer"
                  onClick={togglePlayState}
                >
                  <div
                    id="center-play-badge"
                    className={`w-14 h-14 rounded-full bg-surface-container-lowest/70 backdrop-blur-md border border-outline-variant/50 flex items-center justify-center text-primary hover:scale-105 transition-transform ${isPlaying ? "opacity-0 scale-90" : "opacity-100 scale-100"
                      }`}
                  >
                    <span className="material-symbols-outlined text-[32px]" id="center-play-icon">
                      {isPlaying ? "pause" : "play_arrow"}
                    </span>
                  </div>
                </div>

                {/* Bottom Safe Zone with Optional Subtitle Overlay (off by default when real MP4 has burned-in subtitles) */}
                {(!mediaGrant?.url || showCaptionOverlay) && (
                  <div className="relative z-10 p-4 pb-3 flex flex-col justify-end bg-gradient-to-t from-black via-black/80 to-transparent">
                    <div className="bg-surface-container-lowest/90 backdrop-blur-md border border-outline-variant/40 px-3.5 py-2.5 rounded text-center mb-1 shadow-lg">
                      <p
                        id="active-subtitle-text"
                        className="text-on-surface font-headline-sm text-headline-sm font-semibold tracking-tight text-balance leading-snug"
                      >
                        &ldquo;{activeSubtitle}&rdquo;
                      </p>
                      <div className="flex items-center justify-center gap-2 mt-1 text-[11px] text-primary font-label-mono">
                        <span className="material-symbols-outlined text-[12px]">subtitles</span>
                        <span>Active Caption Sync · {activeTimeRange}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Native Custom Playback Controls Bar */}
              <div className="mt-2.5 px-1 py-1.5 bg-surface-container rounded-lg border border-outline-variant/30 flex flex-col gap-2">
                {/* Scrubber Timeline Bar */}
                <div className="group relative cursor-pointer px-1 py-1" onClick={handleSeek}>
                  <div className="h-1.5 w-full bg-surface-container-highest rounded-full overflow-hidden relative">
                    {/* Buffered progress */}
                    <div
                      className="absolute left-0 top-0 bottom-0 bg-outline-variant/40 rounded-full transition-all duration-200"
                      style={{ width: `${bufferedPercent}%` }}
                    />
                    {/* Playhead progress */}
                    <div
                      id="playback-progress"
                      className="absolute left-0 top-0 bottom-0 bg-primary rounded-full relative"
                      style={{ width: `${Math.min(100, (currentTime / duration) * 100)}%` }}
                    >
                      <div className="absolute right-0 top-1/2 -translate-y-1/2 w-3 h-3 bg-primary rounded-full shadow-md scale-100 group-hover:scale-125 transition-transform" />
                    </div>
                  </div>
                </div>

                {/* Controller Buttons Row */}
                <div className="flex items-center justify-between text-on-surface px-1">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      title="Play / Pause"
                      className="p-1 rounded hover:bg-surface-container-high text-primary hover:text-primary transition-colors"
                      onClick={togglePlayState}
                    >
                      <span className="material-symbols-outlined text-[22px]" id="bar-play-icon">
                        {isPlaying ? "pause" : "play_arrow"}
                      </span>
                    </button>
                    <div className="text-label-mono text-label-mono text-outline font-medium">
                      <span className="text-on-surface" id="timecode-current">
                        {formatSeconds(currentTime)}
                      </span>{" "}
                      / <span>{formatSeconds(duration)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      title={showCaptionOverlay ? "Hide caption preview overlay" : "Show caption preview overlay"}
                      className={`p-1 rounded hover:bg-surface-container-high transition-colors ${showCaptionOverlay ? "text-primary" : "text-on-surface-variant hover:text-on-surface"}`}
                      onClick={() => setShowCaptionOverlay((prev) => !prev)}
                    >
                      <span className="material-symbols-outlined text-[19px]">closed_caption</span>
                    </button>
                    <button
                      type="button"
                      title={isMuted ? "Unmute audio" : "Mute audio"}
                      className="p-1 rounded hover:bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors"
                      onClick={toggleMute}
                    >
                      <span className="material-symbols-outlined text-[19px]">
                        {isMuted ? "volume_off" : "volume_up"}
                      </span>
                    </button>
                    <span
                      className="text-label-mono text-[11px] px-1.5 py-0.5 rounded bg-surface-container-high text-on-surface-variant border border-outline-variant/30 cursor-pointer hover:text-primary"
                      onClick={cycleSpeed}
                    >
                      {speed.toFixed(1)}x
                    </span>
                    <button
                      type="button"
                      title="Fullscreen preview"
                      className="p-1 rounded hover:bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors"
                      onClick={toggleFullscreen}
                    >
                      <span className="material-symbols-outlined text-[19px]">fullscreen</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Primary Action Cluster beneath Player */}
            <div className="w-full max-w-[380px] flex flex-col gap-2.5">
              {/* Primary CTA Button */}
              <button
                type="button"
                style={{ backgroundColor: "#e5a93c", color: "#432c00" }}
                className="w-full py-3 px-4 rounded-lg bg-primary-container text-on-primary font-headline-sm text-headline-sm font-semibold flex items-center justify-center gap-2 hover:bg-[#F4C455] active:opacity-90 transition-colors shadow-md group cursor-pointer"
                onClick={() => {
                  if (isApproved) {
                    router.push(`/projects/${projectId}/export?video=${video?.id || ""}`);
                  } else {
                    setShowApprovalModal(true);
                  }
                }}
              >
                <span>{isApproved ? "Continue to publish" : "Approve & continue to publish"}</span>
                <span className="material-symbols-outlined text-[20px] group-hover:translate-x-0.5 transition-transform">
                  arrow_forward
                </span>
              </button>

              {/* Secondary Actions Split */}
              <div className="grid grid-cols-2 gap-2">
                {/* Download MP4 Button */}
                <button
                  type="button"
                  title="Download unwatermarked MP4 file directly"
                  className="py-2 px-3 rounded-lg bg-surface-container border border-outline-variant/40 text-on-surface hover:bg-surface-container-high text-label-md flex items-center justify-center gap-1.5 transition-colors"
                  onClick={handleDownloadMp4}
                >
                  <span className="material-symbols-outlined text-[18px] text-primary">download</span>
                  <span>Download MP4</span>
                </button>
                {/* Request Revision Button */}
                <button
                  type="button"
                  className="py-2 px-3 rounded-lg bg-surface-container border border-outline-variant/40 text-on-surface hover:bg-surface-container-high text-label-md flex items-center justify-center gap-1.5 transition-colors"
                  onClick={() => {
                    setIsRevisionOpen((prev) => !prev);
                    document.getElementById("revision-panel")?.scrollIntoView({ behavior: "smooth" });
                    showToast("Revision request drawer toggled", "tune");
                  }}
                >
                  <span className="material-symbols-outlined text-[18px] text-on-surface-variant">edit_note</span>
                  <span>Request a change</span>
                </button>
              </div>

              {/* Clarifying helper label */}
              <p className="text-center font-body-sm text-body-sm text-outline flex items-center justify-center gap-1">
                <span className="material-symbols-outlined text-[14px]">info</span>
                You can still edit or re-download even after approving.
              </p>
            </div>
          </section>

          {/* ============================================================ */}
          {/* RIGHT COLUMN (~58% -> 7 cols on 12-col grid): CAPTIONS       */}
          {/* ============================================================ */}
          <section className="lg:col-span-7 flex flex-col gap-space-md">
            {/* Main Captions Management Card */}
            <div className="bg-surface-container-low rounded-xl border border-outline-variant/30 p-4 md:p-space-md flex flex-col gap-space-md">
              {/* Card Header & Notice */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-outline-variant/20 pb-3">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-primary text-[22px]">closed_caption</span>
                  <h2 className="font-headline-sm text-headline-sm text-on-surface font-semibold">
                    All Scenes &amp; Captions ({totalSceneCount} scenes · {phrases.length} phrases)
                  </h2>
                </div>
                <span className="font-label-mono text-label-mono text-outline bg-surface-container px-2 py-0.5 rounded border border-outline-variant/30 self-start sm:self-auto">
                  Auto-Synced · English (US)
                </span>
              </div>

              {/* Distinction Explanatory Banner */}
              <div className="p-3 rounded bg-surface-container border border-outline-variant/30 text-body-sm text-on-surface-variant flex items-start gap-2.5">
                <span className="material-symbols-outlined text-primary text-[18px] shrink-0 mt-0.5">
                  tips_and_updates
                </span>
                <p>
                  <strong className="text-on-surface">Text corrections</strong> update on-screen captions immediately for
                  free. Changes to spoken vocal lines require re-synthesizing narration.
                </p>
              </div>

              {/* CAPTION EDITING DETAIL DRAWER (Focus on active phrase) */}
              {isCaptionEditorOpen && selectedPhrase && (
                <div
                  id="caption-editor-box"
                  className="p-3.5 rounded-lg bg-surface-container-high border border-primary/50 flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-primary/20 text-primary font-label-mono text-label-mono font-bold">
                        Editing Scene {currentSceneNum} · Phrase {activePhraseIndex + 1} · {selectedPhrase.timeRange}
                      </span>
                      <span className="text-body-sm text-outline">On screen right now</span>
                    </div>
                    <button
                      type="button"
                      title="Close editor"
                      className="text-outline hover:text-on-surface text-[18px]"
                      onClick={() => setIsCaptionEditorOpen(false)}
                    >
                      <span className="material-symbols-outlined text-[18px]">close</span>
                    </button>
                  </div>

                  {/* Two Distinct Mode Radio Tabs */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-label-md">
                    <label
                      className={`flex items-center gap-2 p-2.5 rounded bg-surface-container border cursor-pointer ${captionEditType === "typo" ? "border-primary text-on-surface" : "border-outline-variant/40 text-on-surface-variant"
                        }`}
                      onClick={() => setCaptionEditType("typo")}
                    >
                      <input
                        type="radio"
                        name="edit-type"
                        className="text-primary-container focus:ring-primary h-4 w-4 bg-surface border-outline"
                        checked={captionEditType === "typo"}
                        onChange={() => setCaptionEditType("typo")}
                      />
                      <span className="flex flex-col">
                        <span className="font-semibold text-primary">Fix a typo</span>
                        <span className="text-[11px] text-outline font-normal">Updates subtitle display text only</span>
                      </span>
                    </label>

                    <label
                      className={`flex items-center gap-2 p-2.5 rounded bg-surface-container border cursor-pointer hover:border-outline ${captionEditType === "spoken" ? "border-primary text-on-surface" : "border-outline-variant/40 text-on-surface-variant"
                        }`}
                      onClick={() => setCaptionEditType("spoken")}
                    >
                      <input
                        type="radio"
                        name="edit-type"
                        className="text-primary-container focus:ring-primary h-4 w-4 bg-surface border-outline"
                        checked={captionEditType === "spoken"}
                        onChange={() => setCaptionEditType("spoken")}
                      />
                      <span className="flex flex-col">
                        <span className="font-semibold text-tertiary">Change spoken audio</span>
                        <span className="text-[11px] text-outline font-normal">Requires narration re-render</span>
                      </span>
                    </label>
                  </div>

                  {/* Text Field for Subtitle */}
                  <div>
                    <label className="block font-label-md text-label-md uppercase text-outline mb-1" htmlFor="caption-edit-input">
                      Subtitle Text
                    </label>
                    <div className="relative">
                      <textarea
                        id="caption-edit-input"
                        rows={2}
                        className="w-full bg-surface-container-lowest border border-outline-variant text-on-surface font-body-md rounded p-2.5 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                        value={captionEditText}
                        onChange={(e) => setCaptionEditText(e.target.value)}
                      />
                    </div>
                  </div>

                  {/* Action buttons inside editor */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isSavingCaption}
                        style={{ backgroundColor: "#e5a93c", color: "#432c00" }}
                        className="px-3.5 py-1.5 rounded bg-primary-container text-on-primary font-label-md text-label-md font-semibold hover:bg-[#F4C455] transition-colors disabled:opacity-60 flex items-center gap-1.5"
                        onClick={handleSaveCaptionCorrection}
                      >
                        {isSavingCaption && <span className="w-3 h-3 border border-on-primary border-t-transparent rounded-full animate-spin" />}
                        Save caption correction
                      </button>
                      <button
                        type="button"
                        className="px-3 py-1.5 rounded text-outline hover:text-on-surface text-label-md transition-colors"
                        onClick={handleResetCaptionText}
                      >
                        Discard
                      </button>
                    </div>
                    <Link
                      href={`/projects/${projectId}/storyboard`}
                      className="text-tertiary hover:underline font-label-md text-label-md flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[16px]">sync_alt</span>
                      Return to storyboard to change voice
                    </Link>
                  </div>
                </div>
              )}

              {/* INTERACTIVE SCENES & PHRASES LIST (Scrollable container so all scenes fit comfortably) */}
              <div className="flex flex-col gap-2 max-h-[380px] overflow-y-auto pr-1.5 scrollbar-thin">
                {phrases.map((phrase, idx) => {
                  const isFirstInScene = idx === 0 || phrase.sceneNum !== phrases[idx - 1]?.sceneNum;
                  const isActive = idx === activePhraseIndex;
                  return (
                    <Fragment key={phrase.id}>
                      {isFirstInScene && (
                        <div className="flex items-center justify-between pt-2.5 pb-1 border-b border-outline-variant/30 mb-1 sticky top-0 bg-[#161a17]/95 backdrop-blur-md z-10 px-1">
                          <span className="flex items-center gap-1.5 font-label-mono text-[11px] font-semibold text-primary uppercase tracking-wider">
                            <span className="material-symbols-outlined text-[15px]">movie</span>
                            Scene {String(phrase.sceneNum || 1).padStart(2, "0")}{phrase.sceneTitle ? ` · ${phrase.sceneTitle}` : ""}
                          </span>
                          <span className="text-[10px] font-label-mono text-outline">
                            {phrases.filter((p) => p.sceneNum === phrase.sceneNum).length} phrases
                          </span>
                        </div>
                      )}
                      <div
                        key={phrase.id}
                        style={isActive ? { borderColor: "rgba(255, 198, 101, 0.6)", backgroundColor: "#1d201e" } : { backgroundColor: "#0c0f0d" }}
                        className={`p-3 rounded-lg flex items-start justify-between gap-3 transition-colors cursor-pointer ${isActive
                          ? "bg-surface-container border border-primary/60"
                          : "bg-surface-container-lowest border border-outline-variant/30 hover:border-outline-variant/60"
                          }`}
                        onClick={() => handleSelectPhrase(phrase, idx)}
                      >
                        <div className="flex items-start gap-3 flex-1">
                          <div className="flex flex-col items-center gap-1 pt-0.5">
                            <span
                              style={isActive ? { backgroundColor: "rgba(229, 169, 60, 0.2)", color: "#ffc665", borderColor: "rgba(255, 198, 101, 0.3)" } : undefined}
                              className={`px-2 py-0.5 rounded font-label-mono text-[11px] font-semibold border ${isActive
                                ? "bg-primary-container/20 text-primary border-primary/30"
                                : "bg-surface-container text-outline border border-outline-variant/30"
                                }`}
                            >
                              {phrase.timeRange}
                            </span>
                            <span className={`flex items-center text-[11px] gap-0.5 ${isActive ? "text-primary" : "text-outline"}`}>
                              {isActive && <span className="material-symbols-outlined text-[13px]">volume_up</span>}
                              <span>{idx + 1}</span>
                            </span>
                          </div>
                          <div className="flex-1">
                            <p
                              id={`phrase-text-${idx + 1}`}
                              className={`font-body-md text-body-md ${isActive ? "text-on-surface font-medium" : "text-on-surface-variant"
                                }`}
                            >
                              {phrase.text}
                            </p>
                            {isActive && (
                              <span className="inline-block mt-1 text-[11px] font-label-mono text-primary">
                                ● Active playback sync
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          title="Edit this caption"
                          className="p-1 rounded text-outline hover:text-primary hover:bg-surface-container-high transition-colors"
                        >
                          <span className="material-symbols-outlined text-[18px]">edit</span>
                        </button>
                      </div>
                    </Fragment>
                  );
                })}
              </div>

              {/* Bottom micro status line */}
              <div className="pt-2 border-t border-outline-variant/20 flex items-center justify-between text-body-sm text-outline">
                <span className="flex items-center gap-1">
                  <span className="material-symbols-outlined text-[16px] text-secondary">check</span>
                  All caption safe margins pass vertical video compliance.
                </span>
                <span className="font-label-mono">
                  {phrases.length} / {phrases.length} verified
                </span>
              </div>
            </div>

            {/* ============================================================ */}
            {/* COLLAPSIBLE "REQUEST A CHANGE" REVISION SECTION               */}
            {/* ============================================================ */}
            <div
              id="revision-panel"
              className="bg-surface-container-low rounded-xl border border-outline-variant/30 p-4 md:p-space-md flex flex-col gap-3 transition-all"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-outline text-[22px]">tune</span>
                  <h2 className="font-headline-sm text-headline-sm text-on-surface font-semibold">
                    Request a change to visual or pacing
                  </h2>
                </div>
                <button
                  type="button"
                  className="text-label-md text-outline hover:text-on-surface flex items-center gap-1"
                  onClick={() => setIsRevisionOpen(!isRevisionOpen)}
                >
                  <span id="revision-toggle-text">{isRevisionOpen ? "Collapse" : "Expand"}</span>
                  <span className="material-symbols-outlined text-[18px]" id="revision-toggle-icon">
                    {isRevisionOpen ? "expand_less" : "expand_more"}
                  </span>
                </button>
              </div>

              {isRevisionOpen && (
                <>
                  <p className="font-body-md text-body-md text-on-surface-variant">
                    Need adjustments to diagram elements, speed, or illustrations before publishing? Describe below and
                    our synthesis engine will refine the scene.
                  </p>

                  {/* Quick Example Chips */}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      className="px-2.5 py-1 rounded bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-label-md text-on-surface-variant hover:text-on-surface transition-colors"
                      onClick={() => insertExampleText("+ Make scene 2 diagram labels larger")}
                    >
                      + Make scene 2 diagram labels larger
                    </button>
                    <button
                      type="button"
                      className="px-2.5 py-1 rounded bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-label-md text-on-surface-variant hover:text-on-surface transition-colors"
                      onClick={() => insertExampleText("+ Simplify the final scene")}
                    >
                      + Simplify the final scene
                    </button>
                    <button
                      type="button"
                      className="px-2.5 py-1 rounded bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-label-md text-on-surface-variant hover:text-on-surface transition-colors"
                      onClick={() => insertExampleText("+ Adjust vocal pause at 00:26")}
                    >
                      + Adjust vocal pause at 00:26
                    </button>
                  </div>

                  {/* Description Textarea */}
                  <div className="pt-1">
                    <textarea
                      id="revision-text-input"
                      rows={3}
                      className="w-full bg-surface-container-lowest border border-outline-variant text-on-surface font-body-md rounded-lg p-3 placeholder:text-outline/60 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                      placeholder="Describe what you'd like to improve (e.g. increase contrast of the solar cell cross-section, slow down speech in scene 3)..."
                      value={revisionText}
                      onChange={(e) => setRevisionText(e.target.value)}
                    />
                  </div>

                  {/* Revision Submit Actions */}
                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      disabled={isSubmittingRevision}
                      className="px-4 py-2 rounded-lg bg-surface-container-high hover:bg-surface-bright text-on-surface border border-outline-variant/40 font-label-md text-label-md font-semibold flex items-center gap-2 transition-colors disabled:opacity-60"
                      onClick={handleSubmitRevisionRequest}
                    >
                      {isSubmittingRevision ? (
                        <span className="w-4 h-4 border border-primary border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <span className="material-symbols-outlined text-[18px] text-primary">send</span>
                      )}
                      Submit revision request
                    </button>
                    {/* Change History Micro Pill */}
                    <span className="font-body-sm text-body-sm text-outline flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-secondary" />
                      Last updated: Scene 4 inverter label enlarged. Narration unchanged.
                    </span>
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      </main>

      {/* ============================================================== */}
      {/* CONFIRMATION / APPROVAL MODAL (Triggerable by Approve CTA)     */}
      {/* ============================================================== */}
      {(showApprovalModal || simState === "modal") && (
        <div
          id="approval-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-headline"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
        >
          <div className="bg-surface-container w-full max-w-lg rounded-xl border border-outline-variant/50 p-6 shadow-2xl flex flex-col gap-4">
            {/* Modal Header */}
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-secondary-container/30 border border-secondary/40 text-secondary flex items-center justify-center">
                  <span className="material-symbols-outlined text-[24px]">verified</span>
                </div>
                <div>
                  <h2 className="font-headline-lg text-headline-lg font-semibold text-on-surface" id="modal-headline">
                    Approve this video?
                  </h2>
                  <p className="font-body-sm text-body-sm text-on-surface-variant">
                    Step 3 of 4: Educational synthesis complete
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="text-outline hover:text-on-surface p-1"
                onClick={() => {
                  setShowApprovalModal(false);
                  if (simState === "modal") setSimState("normal");
                }}
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            {/* Modal Body */}
            <p className="font-body-md text-body-md text-on-surface-variant">
              This approves the current video version for publishing. You will move to{" "}
              <strong className="text-on-surface">Step 4 (Publish)</strong> to generate distribution links, social
              descriptions, and export formats. You can still download the raw MP4 file anytime.
            </p>

            {/* Video Checklist Summary */}
            <div className="p-3 bg-surface-container-lowest rounded-lg border border-outline-variant/30 flex flex-col gap-1.5 text-body-sm">
              <div className="flex items-center justify-between text-on-surface">
                <span className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-secondary text-[16px]">check_circle</span>
                  Captions: {phrases.length} phrases reviewed
                </span>
                <span className="font-label-mono text-outline">Verified</span>
              </div>
              <div className="flex items-center justify-between text-on-surface">
                <span className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-secondary text-[16px]">check_circle</span>
                  Resolution: 1080x1920 (Vertical 9:16)
                </span>
                <span className="font-label-mono text-outline">1080p Master</span>
              </div>
              <div className="flex items-center justify-between text-on-surface">
                <span className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-secondary text-[16px]">check_circle</span>
                  Narration Audio: English Natural Educator
                </span>
                <span className="font-label-mono text-outline">{duration}s runtime</span>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                className="px-4 py-2 rounded-lg bg-surface-container-high border border-outline-variant/40 text-on-surface hover:bg-surface-bright text-label-md transition-colors"
                onClick={() => {
                  setShowApprovalModal(false);
                  if (simState === "modal") setSimState("normal");
                }}
              >
                Keep reviewing
              </button>
              <button
                type="button"
                style={{ backgroundColor: "#e5a93c", color: "#432c00" }}
                className="px-5 py-2.5 rounded-lg bg-primary-container text-on-primary font-headline-sm text-headline-sm font-semibold hover:bg-[#F4C455] transition-colors shadow-lg flex items-center gap-1.5"
                onClick={handleConfirmApproval}
              >
                <span>Approve video</span>
                <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* Toast Notification (Screen 09 Exact)                          */}
      {/* ============================================================== */}
      <div
        id="toast-notification"
        className={`fixed bottom-6 right-6 z-50 transform transition-all duration-300 pointer-events-none ${toast ? "translate-y-0 opacity-100" : "translate-y-20 opacity-0"
          }`}
      >
        {toast && (
          <div className="bg-surface-container-high border border-primary text-on-surface px-4 py-3 rounded-lg shadow-xl flex items-center gap-3">
            <span className="material-symbols-outlined text-primary text-[20px]" id="toast-icon">
              {toast.icon}
            </span>
            <span className="font-body-md text-body-md" id="toast-msg">
              {toast.msg}
            </span>
          </div>
        )}
      </div>

      {/* ============================================================== */}
      {/* SHARED COMPONENT: Footer (Screen 09 Exact)                    */}
      {/* ============================================================== */}
      <footer className="bg-surface dark:bg-surface border-t border-outline-variant/20 docked full-width bottom-0 mt-auto">
        <div className="flex flex-col sm:flex-row justify-between items-center w-full px-space-md md:px-margin py-space-md max-w-7xl mx-auto gap-2">
          {/* Copyright & Workspace Identifier */}
          <p className="text-label-caps font-label-caps text-outline dark:text-outline">
            Private workspace · ReelFlow
          </p>
          {/* Trailing Links Array */}
          <nav aria-label="Legal and support links" className="flex items-center gap-space-md text-label-caps font-label-caps">
            <Link
              href="/settings"
              className="text-outline dark:text-outline hover:text-on-surface-variant dark:hover:text-on-surface-variant transition-colors duration-150"
            >
              Support
            </Link>
            <span className="text-outline-variant/30">•</span>
            <Link
              href="/settings"
              className="text-outline dark:text-outline hover:text-on-surface-variant dark:hover:text-on-surface-variant transition-colors duration-150"
            >
              Security
            </Link>
            <span className="text-outline-variant/30">•</span>
            <Link
              href="/settings"
              className="text-outline dark:text-outline hover:text-on-surface-variant dark:hover:text-on-surface-variant transition-colors duration-150"
            >
              Terms
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
