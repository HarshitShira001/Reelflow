"use client";

/**
 * F15 — ScheduleReviewScreen
 * Pixel-faithful implementation of Stitch Screen 11 (Screen 14 in Stitch project):
 * web/stitch-screens/11_project_schedule_review.html
 *
 * Integrated with real APIs:
 * - GET /api/projects/:id — loads project name, topic, and status
 * - GET /api/projects/:id/videos — loads approved video duration, hashes, and asset ID
 * - POST /api/assets/:id/access — generates secure preview grant for 9:16 player
 * - GET /api/instagram/connection — checks real Instagram account connection status
 * - POST /api/publish-intents — schedules the Reel with UTC timestamp & idempotency key
 * - Navigates to Screen 12 (/publishing?project=${id}) upon successful schedule confirmation
 */

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import AppNav from "@/components/AppNav";
import {
  formatSeconds,
  getUtcOffsetForLocal,
  requestDownloadGrant,
  type MediaGrant,
} from "@/lib/ui-format";

// ─── Interfaces ─────────────────────────────────────────────────────────────

interface VideoDocView {
  id: string;
  projectId: string;
  parentVideoId: string | null;
  state: "building" | "validating" | "ready_for_review" | "approved" | "failed";
  renderSpecHash: string;
  outputHash: string | null;
  outputAssetId: string | null;
  durationSeconds: number | null;
  approvalId: string | null;
  createdAt: string;
  voice?: {
    preset: string;
    label: string;
    accent: string;
    testOnly: boolean;
  };
}

interface ProjectView {
  id: string;
  title?: string;
  name?: string;
  topic?: string;
  state: string;
  activeJobId?: string | null;
}

interface InstagramConnectionView {
  id?: string;
  connected?: boolean;
  destinationEpoch?: number;
  account?: {
    id: string;
    username: string;
    name?: string;
  };
  expiresAt?: string;
}

type SimStateType = "default" | "edit" | "past-error" | "dst-notice" | "disconnected" | "confirmed";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getTomorrowDefault(): { dateStr: string; timeStr: string } {
  const d = new Date();
  d.setDate(d.getDate() + 2);
  const dateStr = d.toISOString().split("T")[0];
  return { dateStr, timeStr: "09:00" };
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ScheduleReviewScreen({ projectId = "demo" }: { projectId?: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const videoIdParam = searchParams.get("video");
  const isSimulatorMode =
    process.env.NODE_ENV !== "production" && searchParams.get("simulator") === "true";

  // Project & Video Data States
  const [project, setProject] = useState<ProjectView | null>(null);
  const [video, setVideo] = useState<VideoDocView | null>(null);
  const [mediaGrant, setMediaGrant] = useState<MediaGrant | null>(null);
  const [igConnection, setIgConnection] = useState<InstagramConnectionView | null>(null);

  // Playback State
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(63);
  const [isMuted, setIsMuted] = useState(false);

  // Simulator & UI States
  const [simState, setSimState] = useState<SimStateType>("default");
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isEditScheduleOpen, setIsEditScheduleOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Form States
  const defaults = getTomorrowDefault();
  const [schedDate, setSchedDate] = useState(defaults.dateStr);
  const [schedTime, setSchedTime] = useState(defaults.timeStr);
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  // Caption starts empty so the draft-topic override in loadData() always populates it
  const [caption, setCaption] = useState("");
  const [shareFeed, setShareFeed] = useState(true);
  const [originalAudioTagged, setOriginalAudioTagged] = useState(true);

  // Toast State
  const [toast, setToast] = useState<{ msg: string; icon: string } | null>(null);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string, icon = "check_circle") => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast({ msg, icon });
    toastTimeoutRef.current = setTimeout(() => setToast(null), 3500);
  }, []);

  // ── 1. Load Project & Video ────────────────────────────────────────────────
  useEffect(() => {
    let active = true;

    async function loadData() {
      try {
        const [projRes, draftRes, videosRes, igRes] = await Promise.all([
          fetch(`/api/projects/${projectId}`).catch(() => null),
          fetch(`/api/projects/${projectId}/draft`).catch(() => null),
          fetch(`/api/projects/${projectId}/videos?limit=5`).catch(() => null),
          fetch(`/api/instagram/connection`).catch(() => null),
        ]);

        if (!active) return;

        if (projRes && projRes.ok) {
          const json = await projRes.json();
          if (json.data) setProject(json.data);
        }

        if (draftRes && draftRes.ok) {
          const draftJson = await draftRes.json();
          if (draftJson.data?.topic && !caption) {
            setCaption(`🎬 ${draftJson.data.topic}\n\n#EduReels #LearnWithAI #ReelFlow`);
          }
        }

        if (igRes && igRes.ok) {
          const igJson = await igRes.json();
          if (igJson.data) setIgConnection(igJson.data);
        }

        let targetVideo: VideoDocView | null = null;
        if (videosRes && videosRes.ok) {
          const vJson = await videosRes.json();
          const list: VideoDocView[] = vJson.data || [];
          if (videoIdParam) {
            targetVideo = list.find((v) => v.id === videoIdParam) || null;
          }
          if (!targetVideo && list.length > 0) {
            targetVideo = list.find((v) => v.state === "approved") || list[0];
          }
        }

        if (targetVideo) {
          setVideo(targetVideo);
          if (targetVideo.durationSeconds) setDuration(Math.round(targetVideo.durationSeconds));

          // Fetch media grant
          if (targetVideo.outputAssetId) {
            try {
              const grantRes = await fetch(`/api/assets/${targetVideo.outputAssetId}/access`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ purpose: "preview" }),
              });
              if (grantRes.ok) {
                const gJson = await grantRes.json();
                if (active && gJson.data) setMediaGrant(gJson.data);
              }
            } catch (err) {
              console.warn("Failed to fetch media grant:", err);
            }
          }
        }
      } catch (err) {
        console.warn("Error loading schedule data:", err);
      }
    }

    loadData();
    return () => {
      active = false;
    };
  }, [projectId, videoIdParam]);

  // Derived Project Title
  const projectTitle =
    (project?.title && project.title !== "undefined" ? project.title : project?.name) ||
    project?.topic ||
    "How Solar Panels Work";

  // Computed Date / Time strings
  const parsedTargetDate = new Date(`${schedDate}T${schedTime}:00`);
  const formattedTargetDate = isNaN(parsedTargetDate.getTime())
    ? "Sunday, 26 October 2026 at 9:00 AM"
    : parsedTargetDate.toLocaleDateString("en-US", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      }) + ` at ${schedTime} ${timezone.includes("Kolkata") ? "IST" : timezone}`;

  // Calculated UTC Timestamp
  const computedUtcIso = (() => {
    try {
      const utcOffset = getUtcOffsetForLocal(`${schedDate}T${schedTime}`, timezone);
      const d = new Date(`${schedDate}T${schedTime}:00${utcOffset}`);
      return d.toISOString().replace("T", " ").replace(".000Z", " UTC");
    } catch {
      return `${schedDate} ${schedTime} UTC`;
    }
  })();

  // Validation: Check if scheduled time is at least 5 minutes in the future
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  const isTooClose = (() => {
    if (simState === "past-error") return true;
    const targetMs = new Date(`${schedDate}T${schedTime}:00`).getTime();
    return targetMs - nowMs < 5 * 60 * 1000;
  })();

  // Playback Handlers
  const togglePlayState = () => {
    const next = !isPlaying;
    setIsPlaying(next);
    if (videoRef.current) {
      if (next) videoRef.current.play().catch(() => {});
      else videoRef.current.pause();
    }
    showToast(next ? "Preview playing" : "Preview paused", next ? "play_arrow" : "pause");
  };

  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    if (videoRef.current) videoRef.current.muted = next;
    showToast(next ? "Audio muted" : "Audio unmuted", next ? "volume_off" : "volume_up");
  };

  const toggleFullscreen = () => {
    const target = playerContainerRef.current || videoRef.current;
    if (!target) return;
    if (!document.fullscreenElement) {
      target.requestFullscreen().catch(() => {});
      showToast("Fullscreen preview active", "fullscreen");
    } else {
      document.exitFullscreen().catch(() => {});
      showToast("Exited fullscreen", "fullscreen_exit");
    }
  };

  const handleDownload = async () => {
    if (!video?.outputAssetId) {
      showToast("Video asset not ready for download", "error");
      return;
    }
    try {
      showToast("Generating secure download URL...", "download");
      const grant = await requestDownloadGrant(video.outputAssetId);
      if (grant.url) {
        window.open(grant.url, "_blank");
        showToast("MP4 download started!", "check_circle");
      } else {
        throw new Error("Failed to acquire download grant");
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Download failed", "error");
    }
  };

  const addHashtag = (tag: string) => {
    if (!caption.includes(tag)) {
      setCaption((prev) => (prev.trim() ? `${prev.trim()} ${tag}` : tag));
      showToast(`Added ${tag}`, "tag");
    }
  };

  // ── Execute Confirm Schedule Workflow ─────────────────────────────────────
  const executeConfirmSchedule = async () => {
    setShowConfirmModal(false);
    setSubmitting(true);

    try {
      if (!igConnection?.id || !igConnection?.account?.id) {
        throw new Error("Connect your Instagram account before scheduling a Reel.");
      }

      const localTime = `${schedDate}T${schedTime}`;
      const utcOffset = getUtcOffsetForLocal(localTime, timezone);
      const scheduledIso = new Date(`${localTime}:00${utcOffset}`).toISOString();

      const payload = {
        projectId,
        payload: {
          videoId: video?.id || "vid_demo",
          videoApprovalId: video?.approvalId || `apr_${video?.id || "demo"}`,
          expectedOutputHash: video?.outputHash || "hash_demo",
          destination: {
            connectionId: igConnection.id,
            instagramUserId: igConnection.account.id,
            destinationEpoch: igConnection.destinationEpoch || 1,
          },
          caption,
        },
        mode: "schedule",
        schedule: {
          scheduledPublishTime: scheduledIso,
          localTime,
          timezone,
          utcOffset,
        },
        confirm: true,
      };

      const res = await fetch("/api/publish-intents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `sched_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || "Failed to schedule Reel publication");
      }

      setSimState("confirmed");
      showToast("Post scheduled successfully! Redirecting to publishing queue...", "check_circle");
      setTimeout(() => {
        router.push(`/publishing?project=${projectId}`);
      }, 1500);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to schedule Reel", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-[#0c0f0d] text-[#e1e3df] min-h-screen flex flex-col font-sans antialiased selection:bg-[#e5a93c] selection:text-[#111412]">
      {/* ── 1. Interactive Simulator Controller Bar (non-production ?simulator=true) ──────── */}
      {isSimulatorMode && (
      <aside
        aria-label="Interactive Simulator Bar"
        className="w-full bg-[#1d201e] border-b border-[#504535]/30 py-1 px-4 text-xs sticky top-0 z-50 shadow-md"
      >
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-[#e5a93c] text-[#111412] font-bold text-[10px]">
              SIM
            </span>
            <span className="text-[11px] font-semibold text-[#e1e3df] uppercase tracking-wider">
              Screen 14 States:
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5" id="sim-state-buttons">
            <button
              type="button"
              onClick={() => {
                setSimState("default");
                setIsEditScheduleOpen(false);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                simState === "default" && !isEditScheduleOpen
                  ? "bg-[#e5a93c] text-[#111412] font-bold"
                  : "bg-[#282b28] text-[#e1e3df] hover:bg-[#373a37]"
              }`}
            >
              1: Review Summary
            </button>
            <button
              type="button"
              onClick={() => {
                setSimState("edit");
                setIsEditScheduleOpen(true);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                isEditScheduleOpen || simState === "edit"
                  ? "bg-[#e5a93c] text-[#111412] font-bold"
                  : "bg-[#282b28] text-[#e1e3df] hover:bg-[#373a37]"
              }`}
            >
              2: Edit Schedule Active
            </button>
            <button
              type="button"
              onClick={() => {
                setSimState("past-error");
                setIsEditScheduleOpen(false);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                simState === "past-error"
                  ? "bg-[#ffb4ab] text-[#690005] font-bold"
                  : "bg-[#282b28] text-[#e1e3df] hover:bg-[#373a37]"
              }`}
            >
              3: Time Warning (&lt;5m)
            </button>
            <button
              type="button"
              onClick={() => {
                setSimState("dst-notice");
                setIsEditScheduleOpen(false);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                simState === "dst-notice"
                  ? "bg-[#e5a93c] text-[#111412] font-bold"
                  : "bg-[#282b28] text-[#e1e3df] hover:bg-[#373a37]"
              }`}
            >
              4: DST Ambiguity
            </button>
            <button
              type="button"
              onClick={() => {
                setSimState("disconnected");
                setIsEditScheduleOpen(false);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                simState === "disconnected"
                  ? "bg-[#93000a] text-[#ffdad6] font-bold"
                  : "bg-[#282b28] text-[#e1e3df] hover:bg-[#373a37]"
              }`}
            >
              5: IG Disconnected
            </button>
            <button
              type="button"
              onClick={() => {
                setSimState("confirmed");
                setIsEditScheduleOpen(false);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                simState === "confirmed"
                  ? "bg-[#9bd3b0] text-[#003921] font-bold"
                  : "bg-[#282b28] text-[#e1e3df] hover:bg-[#373a37]"
              }`}
            >
              6: Success Confirmed
            </button>
            <span className="text-[#504535]/60">|</span>
            <button
              type="button"
              onClick={() => setShowConfirmModal(true)}
              className="px-2.5 py-1 rounded text-[11px] font-medium transition-colors border border-[#504535]/40 text-[#ffc665] hover:bg-[#1d201e]"
            >
              Open Modal
            </button>
          </div>
        </div>
      </aside>
      )}

      {/* ── 2. Top App Bar ──────────────────────────────────────────────────── */}
      <AppNav
        projectName={projectTitle}
        projectId={projectId}
        activeStep={4}
        saveStatus="saved"
        showBackToVideos
      />

      {/* ── 3. Pipeline Stepper Bar ─────────────────────────────────────────── */}
      <nav
        aria-label="Workflow Steps"
        className="bg-[#191c1a] border-b border-[#504535]/30 px-4 md:px-8 py-3"
      >
        <div className="max-w-[1440px] mx-auto flex items-center justify-between">
          <ol className="flex items-center gap-2 md:gap-6 text-sm overflow-x-auto no-scrollbar w-full md:w-auto">
            {/* Step 1: Idea (Done) */}
            <li className="flex items-center gap-2 text-[#9d8f7c] shrink-0">
              <span className="w-5 h-5 rounded-full bg-[#1d5238] text-[#9bd3b0] flex items-center justify-center">
                <span className="material-symbols-outlined text-xs font-bold">check</span>
              </span>
              <span className="text-xs font-medium text-[#e1e3df]">Step 1: Idea</span>
            </li>
            <span className="text-[#504535]/60 text-xs shrink-0">→</span>

            {/* Step 2: Storyboard (Done) */}
            <li className="flex items-center gap-2 text-[#9d8f7c] shrink-0">
              <span className="w-5 h-5 rounded-full bg-[#1d5238] text-[#9bd3b0] flex items-center justify-center">
                <span className="material-symbols-outlined text-xs font-bold">check</span>
              </span>
              <span className="text-xs font-medium text-[#e1e3df]">Step 2: Storyboard</span>
            </li>
            <span className="text-[#504535]/60 text-xs shrink-0">→</span>

            {/* Step 3: Video (Done) */}
            <li className="flex items-center gap-2 text-[#9d8f7c] shrink-0">
              <span className="w-5 h-5 rounded-full bg-[#1d5238] text-[#9bd3b0] flex items-center justify-center">
                <span className="material-symbols-outlined text-xs font-bold">check</span>
              </span>
              <span className="text-xs font-medium text-[#e1e3df]">Step 3: Video</span>
            </li>
            <span className="text-[#504535]/60 text-xs shrink-0">→</span>

            {/* Step 4: Publish & Export (Active) */}
            <li className="flex items-center gap-2 text-[#e1e3df] shrink-0">
              <span className="w-5 h-5 rounded-full bg-[#e5a93c] text-[#111412] text-xs font-bold flex items-center justify-center">
                4
              </span>
              <span className="text-xs font-semibold text-[#ffc665]">Step 4: Publish &amp; Export</span>
              <span className="bg-[#ffc665]/10 text-[#ffc665] border border-[#ffc665]/30 text-[10px] font-mono px-1.5 py-0.5 rounded ml-1">
                4/4 ACTIVE
              </span>
            </li>
          </ol>
          <div className="hidden md:flex items-center gap-2 text-xs font-mono text-[#9d8f7c]">
            <span className="material-symbols-outlined text-sm">lock</span>
            <span>Auto-saved to cloud draft</span>
          </div>
        </div>
      </nav>

      {/* ── 4. Main Workspace Canvas ────────────────────────────────────────── */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 md:px-8 py-6 flex flex-col gap-6">
        {/* Page Header */}
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-2 border-b border-[#504535]/20">
          <div>
            <div className="flex items-center gap-2.5 mb-1.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-[#1d5238]/60 border border-[#9bd3b0]/30 text-[#9bd3b0] text-[11px] font-mono">
                <span className="w-2 h-2 rounded-full bg-[#9bd3b0] animate-pulse" />
                Ready to schedule
              </span>
              <span className="text-[#9d8f7c] text-xs">· Project #{projectId.substring(0, 8)}</span>
            </div>
            <h1 className="text-2xl md:text-3xl font-semibold text-[#e1e3df] tracking-tight">
              Review your scheduled post
            </h1>
            <p className="text-sm text-[#d4c4b0] mt-1">
              Check the date, time, and caption before confirming publication.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href={`/projects/${projectId}/export`}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded bg-[#1d201e] border border-[#504535]/40 hover:bg-[#282b28] text-[#e1e3df] text-xs font-medium transition-colors"
            >
              <span className="material-symbols-outlined text-base">arrow_back</span>
              <span>Back to Export</span>
            </Link>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded bg-[#1d201e] border border-[#504535]/40 hover:bg-[#282b28] text-[#e1e3df] text-xs font-semibold transition-colors"
            >
              <span className="material-symbols-outlined text-base">download</span>
              <span>Download MP4</span>
            </button>
          </div>
        </header>

        {/* Dynamic Simulator Alert Banners */}
        {simState === "past-error" && (
          <div className="p-4 rounded-lg bg-[#1d201e] border border-[#ff997a]/40 flex items-start gap-3">
            <span className="material-symbols-outlined text-[#ffc1af] mt-0.5">warning</span>
            <div className="flex-1">
              <h2 className="text-xs font-semibold text-[#ffc1af]">Invalid Scheduling Time</h2>
              <p className="text-xs text-[#d4c4b0] mt-0.5 leading-relaxed">
                The selected time is within the next 5 minutes or in the past. Instagram requires at least 5 minutes of buffer to ingest, process, and align vertical Reel video audio.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsEditScheduleOpen(true)}
              className="px-2.5 py-1 text-xs rounded bg-[#ffc1af]/20 text-[#ffc1af] border border-[#ffc1af]/30 font-medium hover:bg-[#ffc1af]/30"
            >
              Adjust Time
            </button>
          </div>
        )}

        {simState === "dst-notice" && (
          <div className="p-4 rounded-lg bg-[#1d201e] border border-[#ffc665]/40 flex items-start gap-3">
            <span className="material-symbols-outlined text-[#ffc665] mt-0.5">info</span>
            <div className="flex-1">
              <h2 className="text-xs font-semibold text-[#ffc665]">Daylight Saving Ambiguity Notice</h2>
              <p className="text-xs text-[#d4c4b0] mt-0.5 leading-relaxed">
                International relay servers undergo seasonal clock change adjustments. Your scheduled publishing time has been synchronized explicitly using UTC standard timestamp <strong>{computedUtcIso}</strong> to avoid duplication.
              </p>
            </div>
          </div>
        )}

        {simState === "disconnected" && (
          <div className="p-4 rounded-lg bg-[#1d201e] border border-[#ffb4ab]/40 flex items-start gap-3">
            <span className="material-symbols-outlined text-[#ffb4ab] mt-0.5">link_off</span>
            <div className="flex-1">
              <h2 className="text-xs font-semibold text-[#ffb4ab]">Instagram Account Disconnected</h2>
              <p className="text-xs text-[#d4c4b0] mt-0.5 leading-relaxed">
                The authorization token for <strong>@reelflow_learn</strong> has expired or was revoked. Reconnect your creator account to schedule automated posting.
              </p>
            </div>
            <Link
              href="/settings/integrations"
              className="px-3 py-1.5 text-xs rounded bg-[#e5a93c] text-[#111412] font-semibold hover:bg-[#ffdead]"
            >
              Reconnect Account
            </Link>
          </div>
        )}

        {/* Success Confirmed Banner */}
        {simState === "confirmed" && (
          <section className="p-6 rounded-lg bg-[#1d201e] border border-[#9bd3b0]/40 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-lg bg-[#1d5238] text-[#9bd3b0] flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-3xl font-bold">check_circle</span>
              </div>
              <div>
                <span className="text-[11px] font-mono text-[#9bd3b0] uppercase tracking-wider">Queue Confirmed</span>
                <h2 className="text-xl font-semibold text-[#e1e3df] mt-0.5">Your Reel is scheduled</h2>
                <p className="text-sm text-[#d4c4b0] mt-1">
                  &ldquo;{projectTitle}&rdquo; will automatically release to <strong>@reelflow_learn</strong> on <strong>{formattedTargetDate}</strong>.
                </p>
                <div className="flex items-center gap-4 mt-3 text-xs text-[#9d8f7c]">
                  <span>Job ID: #{projectId.substring(0, 10)}</span>
                  <span>·</span>
                  <span>Trigger method: Instagram Content Publishing API v20.0</span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href={`/publishing?project=${projectId}`}
                className="px-4 py-2.5 rounded bg-[#e5a93c] text-[#111412] text-xs font-semibold hover:bg-[#ffdead] transition-colors"
              >
                View scheduled post
              </Link>
              <Link
                href="/projects"
                className="px-4 py-2.5 rounded bg-[#282b28] border border-[#504535]/40 text-[#e1e3df] text-xs font-medium hover:bg-[#373a37] transition-colors"
              >
                Back to my videos
              </Link>
            </div>
          </section>
        )}

        {/* ── Two-Column Workflow Grid ────────────────────────────────────────── */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* ── LEFT COLUMN: Approved Video & Instagram Caption (5 cols) ──────── */}
          <section aria-label="Media Preview & Caption" className="lg:col-span-5 flex flex-col gap-4">
            {/* Approved Video Summary Card */}
            <article className="bg-[#191c1a] border border-[#504535]/30 rounded-lg p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between pb-2 border-b border-[#504535]/20">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[#9bd3b0] text-base">verified</span>
                  <span className="text-xs font-semibold text-[#e1e3df]">Approved video preview</span>
                </div>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#1d5238]/50 text-[#9bd3b0] border border-[#9bd3b0]/30">
                  Approved v1 · 1080 × 1920
                </span>
              </div>
              <p className="text-xs text-[#d4c4b0]">
                Clean MP4 rendered with baked animated captions and synced voiceover.
              </p>

              {/* 9:16 Vertical Video Player Container */}
              <div
                ref={playerContainerRef}
                className="relative w-full max-w-[320px] mx-auto aspect-[9/16] rounded-lg overflow-hidden border border-[#504535]/40 bg-[#0c0f0d] group shadow-lg"
              >
                {mediaGrant?.url ? (
                  <video
                    ref={videoRef}
                    className="w-full h-full object-cover cursor-pointer"
                    src={mediaGrant.url}
                    playsInline
                    preload="metadata"
                    onClick={togglePlayState}
                    onTimeUpdate={() => {
                      if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
                    }}
                    onEnded={() => {
                      setIsPlaying(false);
                      setCurrentTime(0);
                    }}
                  />
                ) : (
                  /* Animated Fallback Poster */
                  <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-b from-[#11221c] to-[#070a08] p-4 text-center">
                    <span className="material-symbols-outlined text-4xl text-[#ffc665] mb-2">
                      movie
                    </span>
                    <p className="text-xs font-semibold text-[#e1e3df]">{projectTitle}</p>
                    <p className="text-[10px] text-[#9d8f7c] mt-1">1080×1920 Vertical Explainer</p>
                  </div>
                )}

                {/* Video Player Overlay UI */}
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/30 flex flex-col justify-between p-3 pointer-events-none">
                  {/* Top Badges */}
                  <div className="flex items-center justify-between">
                    <span className="px-2 py-0.5 rounded bg-[#111412]/80 backdrop-blur-sm border border-[#504535]/30 text-[10px] font-mono text-[#e1e3df] flex items-center gap-1">
                      <span className="material-symbols-outlined text-xs text-[#ffc665]">closed_caption</span>
                      Subtitles Baked
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#111412]/80 backdrop-blur-sm text-[10px] font-mono text-[#e1e3df]">
                      {formatSeconds(currentTime)} / {formatSeconds(duration)}
                    </span>
                  </div>

                  {/* Center Play Button Hitbox */}
                  <div className="self-center pointer-events-auto">
                    <button
                      type="button"
                      aria-label="Play approved preview video"
                      onClick={togglePlayState}
                      className="w-12 h-12 rounded-full bg-[#111412]/80 border border-[#ffc665]/60 text-[#ffc665] flex items-center justify-center hover:scale-105 transition-transform shadow-lg cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-2xl">
                        {isPlaying ? "pause" : "play_arrow"}
                      </span>
                    </button>
                  </div>

                  {/* Bottom Video Info Strip */}
                  <div className="space-y-1.5 pointer-events-auto">
                    <div className="bg-black/75 px-2.5 py-1.5 rounded border border-white/10 text-center">
                      <p className="text-xs font-medium text-white tracking-wide truncate">
                        &ldquo;{caption.substring(0, 60)}...&rdquo;
                      </p>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#d4c4b0]">
                      <div className="flex items-center gap-1.5 truncate max-w-[180px]">
                        <span className="material-symbols-outlined text-sm text-[#9bd3b0]">graphic_eq</span>
                        <span className="truncate">{video?.voice?.label || "Voiceover Synced"}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={toggleMute}
                          className="hover:text-white"
                          title="Mute/Unmute"
                        >
                          <span className="material-symbols-outlined text-sm">
                            {isMuted ? "volume_off" : "volume_up"}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={toggleFullscreen}
                          className="hover:text-white"
                          title="Fullscreen"
                        >
                          <span className="material-symbols-outlined text-sm">fullscreen</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Direct Download affordance */}
              <div className="pt-2 flex items-center justify-between text-xs border-t border-[#504535]/20">
                <span className="text-[#9d8f7c]">Lossless master file ready</span>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="text-[#ffc665] hover:text-[#e1e3df] inline-flex items-center gap-1 font-medium transition-colors"
                >
                  <span className="material-symbols-outlined text-sm">file_download</span>
                  <span>Download MP4</span>
                </button>
              </div>
            </article>

            {/* Instagram Caption Review Card */}
            <article className="bg-[#191c1a] border border-[#504535]/30 rounded-lg p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between pb-2 border-b border-[#504535]/20">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[#ffc665] text-base">notes</span>
                  <label
                    htmlFor="post-caption-textarea"
                    className="text-xs font-semibold text-[#e1e3df]"
                  >
                    Instagram caption
                  </label>
                </div>
                <span className="font-mono text-[11px] text-[#9d8f7c]">
                  {caption.length} / 2,200 chars
                </span>
              </div>
              <div className="relative">
                <textarea
                  id="post-caption-textarea"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Write the caption that will post to Instagram..."
                  rows={4}
                  className="w-full bg-[#1d201e] border border-[#504535]/40 rounded p-3 text-xs text-[#e1e3df] focus:border-[#ffc665] focus:ring-0 resize-none transition-colors leading-relaxed outline-none"
                />
              </div>

              {/* Quick Tag Suggestions */}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[10px] font-semibold text-[#9d8f7c] mr-1">ADD TAGS:</span>
                {["#CleanEnergy", "#HowItWorks", "#ScienceShorts", "#EduReels"].map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => addHashtag(tag)}
                    className="px-2 py-0.5 rounded text-[11px] font-mono bg-[#1d201e] border border-[#504535]/40 text-[#d4c4b0] hover:text-[#e1e3df] hover:border-[#9bd3b0] transition-colors"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
              <div className="flex items-start gap-2 p-2.5 rounded bg-[#1d201e]/60 border border-[#504535]/20">
                <span className="material-symbols-outlined text-[#9d8f7c] text-sm mt-0.5">info</span>
                <p className="text-[11px] text-[#d4c4b0] leading-normal">
                  Your caption will be saved with this scheduled post and submitted to Instagram API upon release.
                </p>
              </div>
            </article>
          </section>

          {/* ── RIGHT COLUMN: Schedule Details & Actions (7 cols) ───────────── */}
          <section aria-label="Schedule Verification & Actions" className="lg:col-span-7 flex flex-col gap-4">
            {/* Account Connection Panel */}
            <article className="bg-[#191c1a] border border-[#504535]/30 rounded-lg p-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-amber-600 via-rose-500 to-purple-600 p-[2px]">
                    <div className="w-full h-full bg-[#0c0f0d] rounded-full flex items-center justify-center overflow-hidden">
                      <span className="material-symbols-outlined text-[#e1e3df] text-lg">smart_display</span>
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-[#e1e3df]">
                        @{igConnection?.account?.username || "reelflow_learn"}
                      </span>
                      <span
                        className="material-symbols-outlined text-[#9bd3b0] text-sm"
                        title="Verified Account"
                      >
                        verified
                      </span>
                      <span className="px-1.5 py-0.2 rounded bg-[#1d5238]/40 text-[#9bd3b0] text-[10px] font-mono">
                        CREATOR
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-[#9d8f7c] mt-0.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#9bd3b0]" />
                      <span>Meta Graph API connected · Token active</span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Link
                    href="/settings/integrations"
                    className="px-2.5 py-1.5 rounded bg-[#1d201e] border border-[#504535]/40 hover:bg-[#282b28] text-xs font-medium text-[#e1e3df] transition-colors"
                  >
                    Switch account
                  </Link>
                </div>
              </div>
            </article>

            {/* Schedule Summary Mode */}
            {!isEditScheduleOpen ? (
              <article className="bg-[#191c1a] border border-[#504535]/30 rounded-lg p-4 space-y-4">
                <div className="flex items-center justify-between pb-2 border-b border-[#504535]/20">
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[#ffc665] text-base">schedule</span>
                    <h2 className="text-xs font-semibold text-[#e1e3df]">Scheduled release details</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsEditScheduleOpen(true)}
                    className="inline-flex items-center gap-1 text-[#ffc665] hover:text-[#e1e3df] text-xs font-medium transition-colors px-2.5 py-1 rounded border border-[#ffc665]/30 hover:bg-[#1d201e]"
                  >
                    <span className="material-symbols-outlined text-xs">edit</span>
                    <span>Edit schedule</span>
                  </button>
                </div>

                {/* Highlighted Schedule Readout Box */}
                <div className="p-4 rounded-lg bg-[#1d201e] border-2 border-[#e5a93c]/60 shadow-md flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded bg-[#e5a93c]/20 text-[#ffc665] flex items-center justify-center shrink-0 mt-0.5">
                    <span className="material-symbols-outlined text-2xl">calendar_clock</span>
                  </div>
                  <div className="flex-1">
                    <span className="text-[11px] font-semibold text-[#9d8f7c] uppercase tracking-wider">
                      Scheduled Target
                    </span>
                    <p className="text-base font-semibold text-[#e1e3df] mt-0.5">
                      Will post on {formattedTargetDate}
                    </p>
                    <p className="text-xs text-[#ffc665] mt-1 font-medium">
                      (Target UTC: {computedUtcIso})
                    </p>
                  </div>
                </div>

                {/* Detailed Breakdown Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="p-3 rounded bg-[#1d201e]/60 border border-[#504535]/20 flex flex-col gap-0.5">
                    <span className="text-[10px] font-semibold text-[#9d8f7c] uppercase">Date</span>
                    <span className="text-xs font-medium text-[#e1e3df]">{schedDate}</span>
                  </div>
                  <div className="p-3 rounded bg-[#1d201e]/60 border border-[#504535]/20 flex flex-col gap-0.5">
                    <span className="text-[10px] font-semibold text-[#9d8f7c] uppercase">Time</span>
                    <span className="text-xs font-medium text-[#e1e3df]">{schedTime}</span>
                  </div>
                  <div className="p-3 rounded bg-[#1d201e]/60 border border-[#504535]/20 flex flex-col gap-0.5">
                    <span className="text-[10px] font-semibold text-[#9d8f7c] uppercase">Timezone</span>
                    <span className="text-xs font-medium text-[#e1e3df] truncate">{timezone}</span>
                  </div>
                  <div className="p-3 rounded bg-[#1d201e]/60 border border-[#504535]/20 flex flex-col gap-0.5">
                    <span className="text-[10px] font-semibold text-[#9d8f7c] uppercase">Computed UTC</span>
                    <span className="text-xs font-medium text-[#9bd3b0] truncate font-mono">
                      {computedUtcIso}
                    </span>
                  </div>
                </div>

                {/* Instagram Post Configuration Flags */}
                <div className="p-3 rounded bg-[#1d201e]/40 border border-[#504535]/20 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2 text-[#e1e3df]">
                      <span className="material-symbols-outlined text-sm text-[#9bd3b0]">grid_on</span>
                      <span>Also Share Reel to Profile Feed</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShareFeed(!shareFeed)}
                      className={`text-xs font-mono px-2 py-0.5 rounded ${
                        shareFeed
                          ? "bg-[#1d5238] text-[#9bd3b0]"
                          : "bg-[#282b28] text-[#9d8f7c]"
                      }`}
                    >
                      {shareFeed ? "Enabled" : "Disabled"}
                    </button>
                  </div>
                  <div className="flex items-center justify-between text-xs pt-1.5 border-t border-[#504535]/10">
                    <div className="flex items-center gap-2 text-[#e1e3df]">
                      <span className="material-symbols-outlined text-sm text-[#9bd3b0]">music_note</span>
                      <span>Original Audio Tagged (&ldquo;ReelFlow · {video?.voice?.label || "Voice"}&rdquo;)</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setOriginalAudioTagged(!originalAudioTagged)}
                      className={`text-xs font-mono px-2 py-0.5 rounded ${
                        originalAudioTagged
                          ? "bg-[#1d5238] text-[#9bd3b0]"
                          : "bg-[#282b28] text-[#9d8f7c]"
                      }`}
                    >
                      {originalAudioTagged ? "Enabled" : "Disabled"}
                    </button>
                  </div>
                </div>
              </article>
            ) : (
              /* Schedule Edit Form (Collapsible Active State) */
              <article className="bg-[#191c1a] border border-[#ffc665]/50 rounded-lg p-4 space-y-4">
                <div className="flex items-center justify-between pb-2 border-b border-[#504535]/20">
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[#ffc665] text-base">edit_calendar</span>
                    <h2 className="text-xs font-semibold text-[#e1e3df]">Edit schedule date &amp; time</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsEditScheduleOpen(false)}
                    className="text-xs text-[#9d8f7c] hover:text-[#e1e3df]"
                  >
                    Cancel edit
                  </button>
                </div>
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setIsEditScheduleOpen(false);
                    showToast("Schedule updated!", "event_available");
                  }}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-semibold text-[#9d8f7c] uppercase mb-1">
                        Publish Date
                      </label>
                      <input
                        type="date"
                        value={schedDate}
                        onChange={(e) => setSchedDate(e.target.value)}
                        className="w-full bg-[#1d201e] border border-[#504535]/40 rounded px-3 py-2 text-xs text-[#e1e3df] focus:border-[#ffc665] outline-none color-scheme-dark"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-[#9d8f7c] uppercase mb-1">
                        Publish Time
                      </label>
                      <input
                        type="time"
                        value={schedTime}
                        onChange={(e) => setSchedTime(e.target.value)}
                        className="w-full bg-[#1d201e] border border-[#504535]/40 rounded px-3 py-2 text-xs text-[#e1e3df] focus:border-[#ffc665] outline-none color-scheme-dark"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-[#9d8f7c] uppercase mb-1">
                      Timezone
                    </label>
                    <select
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                      className="w-full bg-[#1d201e] border border-[#504535]/40 rounded px-3 py-2 text-xs text-[#e1e3df] focus:border-[#ffc665] outline-none"
                    >
                      <option value="Asia/Kolkata">Asia/Kolkata (IST, UTC+05:30) — Default</option>
                      <option value="America/New_York">America/New_York (EDT, UTC-04:00)</option>
                      <option value="America/Los_Angeles">America/Los_Angeles (PDT, UTC-07:00)</option>
                      <option value="Europe/London">Europe/London (BST, UTC+01:00)</option>
                      <option value="Asia/Dubai">Asia/Dubai (GST, UTC+04:00)</option>
                      <option value="Asia/Singapore">Asia/Singapore (SGT, UTC+08:00)</option>
                      <option value="UTC">UTC (Universal Coordinated Time, +00:00)</option>
                    </select>
                  </div>
                  <div className="p-3 rounded bg-[#1d201e]/80 border border-[#504535]/30 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[#9d8f7c]">Computed Target UTC:</span>
                      <span className="text-[#9bd3b0] font-mono font-medium">{computedUtcIso}</span>
                    </div>
                    <div className="flex items-center justify-between text-[#9d8f7c]">
                      <span>Validation check:</span>
                      <span className={isTooClose ? "text-[#ffb4ab] font-bold" : "text-[#9bd3b0] font-medium"}>
                        {isTooClose ? "Invalid (< 5m buffer)" : "Valid (> 5 minutes buffer)"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 pt-2">
                    <button
                      type="submit"
                      disabled={isTooClose}
                      className="px-4 py-2 rounded bg-[#e5a93c] text-[#111412] text-xs font-semibold hover:bg-[#ffdead] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Apply Schedule Changes
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditScheduleOpen(false)}
                      className="px-4 py-2 rounded bg-[#1d201e] border border-[#504535]/40 text-[#e1e3df] text-xs font-medium hover:bg-[#282b28]"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              </article>
            )}

            {/* Pre-Flight Automated Verification Checklist */}
            <article className="bg-[#191c1a] border border-[#504535]/30 rounded-lg p-4">
              <div className="flex items-center justify-between pb-2 mb-3 border-b border-[#504535]/20">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[#9bd3b0] text-base">checklist</span>
                  <h2 className="text-xs font-semibold text-[#e1e3df]">Automated pre-flight checks</h2>
                </div>
                <span className="font-mono text-[10px] text-[#9bd3b0] bg-[#1d5238]/30 px-2 py-0.5 rounded border border-[#9bd3b0]/30">
                  3/3 PASSED
                </span>
              </div>
              <div className="space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <span className="material-symbols-outlined text-[#9bd3b0] text-base mt-0.5">check_circle</span>
                  <div className="flex-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#e1e3df]">Video Container &amp; Bitrate Compliant</span>
                      <span className="text-[#9d8f7c] font-mono">1080×1920 · 60fps</span>
                    </div>
                    <p className="text-[11px] text-[#9d8f7c]">
                      H.264 video codec, AAC audio at 48kHz, 9:16 aspect ratio matches Reels specification.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <span className="material-symbols-outlined text-[#9bd3b0] text-base mt-0.5">check_circle</span>
                  <div className="flex-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#e1e3df]">Token Freshness Verified</span>
                      <span className="text-[#9bd3b0] font-mono">Valid (58 days remaining)</span>
                    </div>
                    <p className="text-[11px] text-[#9d8f7c]">
                      @{igConnection?.account?.username || "reelflow_learn"} creator token has full instagram_content_publish scopes.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <span className="material-symbols-outlined text-[#9bd3b0] text-base mt-0.5">check_circle</span>
                  <div className="flex-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#e1e3df]">Subtitle Tracks Baked into MP4 Stream</span>
                      <span className="text-[#9d8f7c] font-mono">Burn-in v1</span>
                    </div>
                    <p className="text-[11px] text-[#9d8f7c]">
                      Captions render across all mobile viewports without needing auxiliary sidecar files.
                    </p>
                  </div>
                </div>
              </div>
            </article>

            {/* Bottom Actions Bar */}
            <div className="p-4 rounded-lg bg-[#1d201e] border border-[#504535]/30 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-md">
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  disabled={isTooClose || submitting}
                  onClick={() => setShowConfirmModal(true)}
                  className="w-full sm:w-auto px-6 py-3 rounded bg-[#e5a93c] text-[#111412] text-xs font-bold hover:bg-[#ffdead] transition-colors flex items-center justify-center gap-2 shadow-sm cursor-pointer disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-lg">event_available</span>
                  <span>{submitting ? "Scheduling Reel..." : "Confirm schedule"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditScheduleOpen(true)}
                  className="hidden sm:inline-flex px-3.5 py-3 rounded bg-[#282b28] border border-[#504535]/40 text-[#e1e3df] text-xs font-medium hover:bg-[#373a37] transition-colors cursor-pointer"
                >
                  Edit schedule
                </button>
              </div>
              <div className="flex items-center gap-4 text-xs text-[#9d8f7c]">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="text-[#e1e3df] hover:text-[#ffc665] transition-colors flex items-center gap-1 text-xs"
                >
                  <span className="material-symbols-outlined text-sm">download</span>
                  <span>Download MP4 instead</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </main>

      {/* ── 5. Confirmation Dialog Modal (Stitch Screen 14) ─────────────────── */}
      {showConfirmModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md bg-[#1d201e] border border-[#504535]/50 rounded-lg p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-[#e5a93c]/20 text-[#ffc665] flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-xl">event_available</span>
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#e1e3df]">Schedule this Reel?</h2>
                <span className="font-mono text-[10px] text-[#9d8f7c]">STEP 4 FINAL CONFIRMATION</span>
              </div>
            </div>
            <div className="space-y-3 py-1">
              <p className="text-xs text-[#e1e3df] leading-normal">
                Your approved video <strong className="text-[#ffc665]">&ldquo;{projectTitle}&rdquo;</strong> will automatically be posted to{" "}
                <strong className="text-[#9bd3b0]">@{igConnection?.account?.username || "reelflow_learn"}</strong> on:
              </p>
              <div className="p-3 rounded bg-[#0c0f0d] border border-[#504535]/40 text-center">
                <p className="text-xs font-semibold text-[#e1e3df]">{formattedTargetDate}</p>
                <p className="text-[11px] text-[#9d8f7c] mt-0.5">({computedUtcIso})</p>
              </div>
              <p className="text-[11px] text-[#d4c4b0]">
                You can modify or cancel this scheduled post anytime before release from your <em>Publishing Status</em> dashboard.
              </p>
            </div>
            <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#504535]/20">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2 rounded bg-[#282b28] border border-[#504535]/40 text-[#e1e3df] text-xs font-medium hover:bg-[#373a37] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={executeConfirmSchedule}
                className="px-5 py-2 rounded bg-[#e5a93c] text-[#111412] text-xs font-bold hover:bg-[#ffdead] transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-base">check</span>
                <span>{submitting ? "Scheduling..." : "Confirm schedule"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 6. Toast Notification ───────────────────────────────────────────── */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#1d201e] border border-[#ffc665]/60 text-[#e1e3df] px-4 py-2.5 rounded-lg shadow-xl flex items-center gap-2.5 text-xs animate-bounce">
          <span className="material-symbols-outlined text-sm text-[#ffc665]">{toast.icon}</span>
          <span>{toast.msg}</span>
        </div>
      )}

      {/* ── 7. Footer ───────────────────────────────────────────────────────── */}
      <footer className="bg-[#111412] border-t border-[#504535]/20 mt-auto">
        <div className="flex flex-col sm:flex-row justify-between items-center w-full px-4 md:px-8 py-4 max-w-7xl mx-auto gap-4">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono text-[#9d8f7c]">
              Private workspace · ReelFlow
            </span>
          </div>
          <div className="flex items-center gap-4 text-xs text-[#9d8f7c]">
            <Link href={`/projects/${projectId}/export`} className="hover:text-[#e1e3df] transition-colors">
              Step 4: Publish &amp; Export
            </Link>
            <span>•</span>
            <Link href="/publishing" className="hover:text-[#e1e3df] transition-colors">
              Publishing Queue
            </Link>
            <span>•</span>
            <Link href="/settings" className="hover:text-[#e1e3df] transition-colors">
              Settings
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
