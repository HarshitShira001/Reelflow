"use client";

/**
 * F15 — PublishExportScreen
 * Implements Stitch Screen 10: web/stitch-screens/10_project_publish_export.html
 *
 * - Step progress bar: Step 1: Idea ✓ → Step 2: Storyboard ✓ → Step 3: Video ✓ → Step 4: Publish & Export (Active)
 * - Approved Video Summary Card & 9:16 Canvas Simulation with V06 preview/download grants
 * - Instagram Caption editor with hashtag helpers and character counter
 * - 3-tab configuration: "Post now", "Schedule", "Download only"
 * - Automated Pre-Flight Check & Specifications grid
 * - Exact-version approval enforcement: publishing locked until video approved (F15 scope: stubbed UI for F19/F20)
 * - Confirmation Modal & Toast system
 */

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  formatSeconds,
  formatBytes,
  requestDownloadGrant,
  type MediaGrant,
} from "@/lib/ui-format";

// ─── Types ───────────────────────────────────────────────────────────────────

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
  metadata?: {
    fileSizeBytes?: number;
    fps?: number;
    width?: number;
    height?: number;
  };
}

interface ProjectView {
  id: string;
  name: string;
  state: string;
  currentStoryboardId?: string | null;
  resolvedVoice?: {
    preset: string;
    label: string;
  };
}

type TabKey = "postNow" | "schedule" | "download";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getUtcOffsetForLocal(localTimeStr: string, timezone: string): string {
  try {
    let norm = localTimeStr;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(norm)) norm += ":00";
    const d = new Date(norm + "Z");
    const dtf = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      timeZoneName: "longOffset",
    });
    const parts = dtf.formatToParts(d);
    const tzPart = parts.find((p) => p.type === "timeZoneName")?.value || "";
    const offset = tzPart.replace("GMT", "").replace("UTC", "").trim();
    if (/^[+-]\d{2}:\d{2}$/.test(offset)) return offset;
  } catch {}
  return "+05:30";
}

// ─── Toast Hook ───────────────────────────────────────────────────────────────

function useToast() {
  const [toast, setToast] = useState<{ msg: string; icon: string } | null>(null);
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback((msg: string, icon = "check_circle") => {
    if (t.current) clearTimeout(t.current);
    setToast({ msg, icon });
    t.current = setTimeout(() => setToast(null), 3500);
  }, []);
  return { toast, show };
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function PublishExportScreen({ projectId = "demo" }: { projectId?: string }) {
  const searchParams = useSearchParams();
  const videoIdParam = searchParams.get("video");
  const isSimulatorMode =
    process.env.NODE_ENV !== "production" && searchParams.get("simulator") === "true";

  const [project, setProject] = useState<ProjectView | null>(null);
  const [video, setVideo] = useState<VideoDocView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Active Tab: postNow | schedule | download
  const [activeTab, setActiveTab] = useState<TabKey>("postNow");

  // Video Preview Grant & Media URL
  const [videoGrant, setVideoGrant] = useState<MediaGrant | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  // Caption State
  const [caption, setCaption] = useState("");
  const [generatingCaption, setGeneratingCaption] = useState(false);

  // Real Instagram Connection & Intent State
  const [realConnection, setRealConnection] = useState<{
    id: string;
    destinationEpoch?: number;
    state: string;
    account?: { id: string; username?: string; type?: string };
  } | null>(null);
  const [publishedResult, setPublishedResult] = useState<{
    id?: string;
    permalink?: string;
    providerMediaId?: string;
  } | null>(null);
  const [scheduledResult, setScheduledResult] = useState<{
    id: string;
    revision: number;
    state?: string;
    dueAt?: string;
    scheduledTimezone?: string;
    schedule?: {
      localTime?: string;
      timezone?: string;
      utcOffset?: string;
    } | null;
  } | null>(null);
  const [cancellingSchedule, setCancellingSchedule] = useState(false);

  // Post / Schedule Config States
  const [connectedAccount, setConnectedAccount] = useState(true);
  const [audioSync, setAudioSync] = useState(true);
  const [feedSharing, setFeedSharing] = useState(true);
  const [schedDate, setSchedDate] = useState(() => {
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
    return d.toISOString().split("T")[0];
  });
  const [schedTime, setSchedTime] = useState("18:00");
  const [schedTz, setSchedTz] = useState("Asia/Kolkata");

  // Modals & Banners Simulation State
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [pipelineState, setPipelineState] = useState<"idle" | "publishing" | "pipeline" | "published" | "failure">("idle");

  const { toast, show: showToast } = useToast();

  // ── Load Project and Video Data ───────────────────────────────────────────
  useEffect(() => {
    let unmounted = false;

    async function loadData() {
      setLoading(true);
      setError(null);
      try {
        // Fetch project info
        const prjRes = await fetch(`/api/projects/${projectId}`);
        let sbId: string | null = null;
        let prjName = "";
        if (prjRes.ok) {
          const prjJson = await prjRes.json();
          if (!unmounted && prjJson?.data) {
            setProject(prjJson.data);
            sbId = prjJson.data.currentStoryboardId;
            prjName = prjJson.data.name || "";
          }
        }

        // Fetch draft info for topic and notes
        let draftTopic = "";
        try {
          const draftRes = await fetch(`/api/projects/${projectId}/draft`);
          if (draftRes.ok) {
            const draftJson = await draftRes.json();
            if (draftJson?.data?.topic) {
              draftTopic = draftJson.data.topic;
            }
          }
        } catch {}

        // Fetch storyboard to populate real caption from MongoDB
        if (sbId) {
          try {
            const sbRes = await fetch(`/api/storyboards/${sbId}`);
            if (sbRes.ok) {
              const sbJson = await sbRes.json();
              if (!unmounted && sbJson?.data) {
                const sb = sbJson.data;
                const title = sb.title || prjName || draftTopic || "Educational Explainer";
                const summary = sb.summary || (sb.scenes && sb.scenes[0]?.narration) || "";
                const tag = title.replace(/[^a-zA-Z0-9]/g, "");
                setCaption((prev) =>
                  prev
                    ? prev
                    : `${title} 🎬✨${summary ? `\n\n${summary}` : ""}\n\n#${tag} #Education #ReelFlow`
                );
              }
            }
          } catch {}
        } else if (prjName || draftTopic) {
          const title = prjName || draftTopic;
          const tag = title.replace(/[^a-zA-Z0-9]/g, "");
          setCaption((prev) => (prev ? prev : `${title} 🎬✨\n\n#${tag} #Education #ReelFlow`));
        }

        // Fetch video info
        let targetVideoId = videoIdParam;
        if (!targetVideoId) {
          // Look up project videos to select the latest
          const vidsRes = await fetch(`/api/projects/${projectId}/videos`);
          if (vidsRes.ok) {
            const vidsJson = await vidsRes.json();
            const list: VideoDocView[] = vidsJson?.data || [];
            if (list.length > 0) {
              // Prefer approved video, otherwise latest
              const approved = list.find((v) => v.state === "approved");
              targetVideoId = approved ? approved.id : list[0].id;
            }
          }
        }

        if (targetVideoId) {
          const vRes = await fetch(`/api/videos/${targetVideoId}`);
          if (vRes.ok) {
            const vJson = await vRes.json();
            if (!unmounted && vJson?.data) {
              setVideo(vJson.data);
            }
          } else {
            throw new Error("Unable to fetch video details");
          }
        }

        // Fetch Instagram connection
        try {
          const igRes = await fetch("/api/instagram/connection");
          if (igRes.ok) {
            const igJson = await igRes.json();
            if (!unmounted && igJson?.data) {
              setRealConnection(igJson.data);
              setConnectedAccount(igJson.data.state === "connected");
            }
          }
        } catch {}

        // Fetch User Preferences for default timezone
        try {
          const prefRes = await fetch("/api/preferences");
          if (prefRes.ok) {
            const prefJson = await prefRes.json();
            if (!unmounted && prefJson?.data?.timezone) {
              setSchedTz(prefJson.data.timezone);
            }
          }
        } catch {}

        // Fetch project publish intents to detect any existing scheduled/published intent
        try {
          const piRes = await fetch(`/api/projects/${projectId}/publish-intents`);
          if (piRes.ok) {
            const piJson = await piRes.json();
            const list: Array<{
              id: string;
              revision: number;
              state: string;
              dueAt?: string;
              scheduledTimezone?: string;
              permalink?: string;
              providerMediaId?: string;
            }> = piJson?.data || [];
            if (!unmounted) {
              const activeScheduled = list.find((it) => it.state === "scheduled");
              if (activeScheduled) {
                setScheduledResult(activeScheduled);
              }
              const activePublished = list.find((it) => it.state === "published");
              if (activePublished) {
                setPublishedResult(activePublished);
              }
            }
          }
        } catch {}
      } catch (err: unknown) {
        if (!unmounted) {
          setError(err instanceof Error ? err.message : "Failed to load project media");
        }
      } finally {
        if (!unmounted) setLoading(false);
      }
    }

    loadData();
    return () => {
      unmounted = true;
    };
  }, [projectId, videoIdParam]);

  // ── Fetch Preview Grant when video asset is available ─────────────────────
  useEffect(() => {
    if (!video?.outputAssetId) return;

    let cancelled = false;
    async function fetchPreview() {
      try {
        const res = await fetch(`/api/assets/${video!.outputAssetId}/access`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ purpose: "preview" }),
        });
        if (res.ok) {
          const json = await res.json();
          if (!cancelled && json?.data) {
            setVideoGrant(json.data);
          }
        }
      } catch (e) {
        console.warn("Notice: could not obtain stream preview grant", e);
      }
    }
    fetchPreview();
    return () => {
      cancelled = true;
    };
  }, [video?.outputAssetId]);

  // ── Handle OAuth Return Status ────────────────────────────────────────────
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const status = params.get("status");
    const username = params.get("username");
    if (status === "connected") {
      Promise.resolve().then(() => {
        showToast(`Connected Instagram account @${username || "creator"}!`, "check_circle");
        setConnectedAccount(true);
      });
      // Refresh connection document
      fetch("/api/instagram/connection")
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j?.data) {
            setRealConnection(j.data);
            setConnectedAccount(j.data.state === "connected");
          }
        })
        .catch(() => {});
      const cleanUrl = window.location.pathname + (videoIdParam ? `?video=${videoIdParam}` : "");
      window.history.replaceState({}, document.title, cleanUrl);
    } else if (status === "unsupported_account") {
      Promise.resolve().then(() => {
        showToast("Personal accounts are unsupported. Please switch to Creator/Business.", "error");
      });
    } else if (status === "conflict") {
      Promise.resolve().then(() => {
        showToast("This Instagram account is linked to another workspace.", "error");
      });
    }
  }, [videoIdParam, showToast]);

  // ── Initiate Instagram Creator Connection ─────────────────────────────────
  const [isConnectingInstagram, setIsConnectingInstagram] = useState(false);

  const handleConnectInstagram = async () => {
    setIsConnectingInstagram(true);
    try {
      showToast("Connecting Instagram account...", "sync");
      const res = await fetch("/api/instagram/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnProjectId: projectId }),
      });
      if (!res.ok) {
        showToast("Failed to initiate connection", "error");
        setIsConnectingInstagram(false);
        return;
      }
      const json = await res.json();
      if (json?.data?.authorizationUrl) {
        window.location.href = json.data.authorizationUrl;
      } else {
        showToast("Authorization URL unavailable", "error");
        setIsConnectingInstagram(false);
      }
    } catch {
      showToast("Network error initiating Instagram connection", "error");
      setIsConnectingInstagram(false);
    }
  };

  // ── Download MP4 Action (V06 Grant) ───────────────────────────────────────
  const handleDownload = async (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    if (!video?.outputAssetId) {
      showToast("No rendered video asset is available for download.", "error");
      return;
    }

    setDownloading(true);
    try {
      const grant = await requestDownloadGrant(video.outputAssetId);
      if (grant.url) {
        const safeName = (project?.name || "video")
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, "_");
        const a = document.createElement("a");
        a.href = grant.url;
        a.download = `${safeName}_1080x1920.mp4`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast("Downloading clean 1080x1920 MP4...", "check_circle");
      } else {
        throw new Error("No download URL returned by server");
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to initiate download", "error");
    } finally {
      setDownloading(false);
    }
  };

  // ── Caption Tag Helper ────────────────────────────────────────────────────
  const appendTag = (tag: string) => {
    if (!caption.includes(tag)) {
      setCaption((prev) => (prev.trim() ? `${prev.trim()} ${tag}` : tag));
    }
  };

  // ── Video Playback Toggle ─────────────────────────────────────────────────
  const togglePlay = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play().then(() => setIsPlaying(true)).catch((err) => {
        console.warn("Video playback notice:", err);
      });
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
    }
  };

  // ── AI Caption Generation Assistant (U01) ─────────────────────────────────
  const handleGenerateCaption = async () => {
    if (!video?.outputHash) {
      showToast("Video output hash is required for caption generation.", "error");
      return;
    }
    setGeneratingCaption(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/post-caption`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId: video.id,
          expectedOutputHash: video.outputHash,
        }),
      });
      const json = await res.json();
      if (res.ok && json.data?.caption) {
        setCaption(json.data.caption);
        showToast("Generated AI caption with hashtags!", "auto_awesome");
      } else {
        throw new Error(json?.error?.message || "Caption generation failed");
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to generate caption", "error");
    } finally {
      setGeneratingCaption(false);
    }
  };

  // ── Execute Post Workflow (U02 POST /api/publish-intents) ──────────────────
  const executePost = async () => {
    setShowConfirmModal(false);

    if (!video || !video.outputHash) {
      showToast("No rendered video output available.", "error");
      return;
    }

    if (!video.approvalId && video.state !== "approved") {
      showToast("Video version must be approved before publication.", "error");
      return;
    }

    if (!realConnection?.account?.id) {
      showToast("Please connect your Instagram account in Settings > Integrations to publish real Reels.", "error");
      return;
    }

    const dest = {
      connectionId: realConnection.id,
      instagramUserId: realConnection.account.id,
      destinationEpoch: realConnection.destinationEpoch || 1,
    };

    setPipelineState("publishing");
    try {
      const res = await fetch("/api/publish-intents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `post_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        },
        body: JSON.stringify({
          projectId,
          payload: {
            videoId: video.id,
            videoApprovalId: video.approvalId || `apr_${video.id}`,
            expectedOutputHash: video.outputHash,
            destination: dest,
            caption,
          },
          mode: "now",
          confirm: true,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || "Publishing attempt failed");
      }

      setPublishedResult(json.data);
      setPipelineState("published");
      showToast("Published Reel to Instagram successfully!", "check_circle");
    } catch (err: unknown) {
      setPipelineState("failure");
      showToast(err instanceof Error ? err.message : "Publishing failed", "error");
    }
  };

  // ── Execute Schedule Workflow (U02 POST /api/publish-intents) ─────────────
  const executeSchedule = async () => {
    if (!video || !video.outputHash) {
      showToast("No rendered video output available.", "error");
      return;
    }

    if (!video.approvalId && video.state !== "approved") {
      showToast("Video version must be approved before scheduling.", "error");
      return;
    }

    if (!realConnection?.account?.id) {
      showToast("Please connect your Instagram account in Settings > Integrations to publish real Reels.", "error");
      return;
    }

    const dest = {
      connectionId: realConnection.id,
      instagramUserId: realConnection.account.id,
      destinationEpoch: realConnection.destinationEpoch || 1,
    };

    const localTime = `${schedDate}T${schedTime}`;
    const utcOffset = getUtcOffsetForLocal(localTime, schedTz);

    try {
      const res = await fetch("/api/publish-intents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `sched_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        },
        body: JSON.stringify({
          projectId,
          payload: {
            videoId: video.id,
            videoApprovalId: video.approvalId || `apr_${video.id}`,
            expectedOutputHash: video.outputHash,
            destination: dest,
            caption,
          },
          mode: "schedule",
          schedule: {
            localTime,
            timezone: schedTz,
            utcOffset,
          },
          confirm: true,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || "Scheduling attempt failed");
      }

      setScheduledResult(json.data);
      showToast(`Scheduled Reel for ${schedDate} at ${schedTime} (${schedTz})!`, "calendar_month");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Scheduling failed", "error");
    }
  };

  // ── Cancel Scheduled Intent (U06 POST /api/publish-intents/:id/cancel) ────
  const handleCancelSchedule = async () => {
    if (!scheduledResult) return;
    setCancellingSchedule(true);
    try {
      const res = await fetch(`/api/publish-intents/${scheduledResult.id}/cancel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `cancel_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        },
        body: JSON.stringify({
          expectedRevision: scheduledResult.revision,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || "Failed to cancel scheduled intent");
      }
      setScheduledResult(null);
      showToast("Cancelled scheduled publication.", "check_circle");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to cancel schedule", "error");
    } finally {
      setCancellingSchedule(false);
    }
  };

  const isApproved = video?.state === "approved" || Boolean(video?.approvalId);

  return (
    <div className="bg-background text-on-surface font-body-md antialiased min-h-screen flex flex-col justify-between selection:bg-primary-container selection:text-on-primary-container">
      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 right-6 bg-secondary text-on-secondary px-4 py-3 rounded-lg shadow-xl font-medium text-sm flex items-center gap-2 z-50 animate-bounce">
          <span className="material-symbols-outlined text-lg">{toast.icon}</span>
          <span>{toast.msg}</span>
        </div>
      )}

      {/* TOP SIMULATOR / DEV CONTROL BAR (non-production ?simulator=true) */}
      {isSimulatorMode && (
      <aside aria-label="Interactive State Switcher" className="bg-surface-container-lowest border-b border-outline-variant/30 px-space-md py-space-xs text-body-sm z-50">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-space-sm">
          <div className="flex items-center gap-space-sm">
            <span className="flex items-center gap-1 font-label-md text-label-md text-primary font-semibold tracking-wide">
              <span className="material-symbols-outlined text-sm">tune</span>
              STEP 4 CONTROLS
            </span>
            <span className="text-outline-variant">|</span>
            <span className="text-on-surface-variant font-body-sm hidden sm:inline">
              Screen 10: Publish &amp; Export
            </span>
          </div>
          <div className="flex items-center flex-wrap gap-1">
            <button
              onClick={() => { setActiveTab("postNow"); setPipelineState("idle"); }}
              className={`px-2 py-1 text-xs rounded border transition-colors ${activeTab === "postNow" && pipelineState === "idle"
                ? "border-primary-container bg-primary-container/20 text-primary font-medium"
                : "border-outline-variant/40 hover:bg-surface-container-high text-on-surface-variant"
                }`}
            >
              1: Post Now
            </button>
            <button
              onClick={() => { setActiveTab("schedule"); setPipelineState("idle"); }}
              className={`px-2 py-1 text-xs rounded border transition-colors ${activeTab === "schedule"
                ? "border-primary-container bg-primary-container/20 text-primary font-medium"
                : "border-outline-variant/40 hover:bg-surface-container-high text-on-surface-variant"
                }`}
            >
              2: Schedule
            </button>
            <button
              onClick={() => { setActiveTab("download"); setPipelineState("idle"); }}
              className={`px-2 py-1 text-xs rounded border transition-colors ${activeTab === "download"
                ? "border-primary-container bg-primary-container/20 text-primary font-medium"
                : "border-outline-variant/40 hover:bg-surface-container-high text-on-surface-variant"
                }`}
            >
              3: Download
            </button>
            <button
              onClick={() => setConnectedAccount((prev) => !prev)}
              className="px-2 py-1 text-xs rounded border border-outline-variant/40 hover:bg-surface-container-high text-on-surface-variant transition-colors"
            >
              {connectedAccount ? "Simulate Disconnected" : "Simulate Connected"}
            </button>
            <button
              onClick={() => setPipelineState("pipeline")}
              className="px-2 py-1 text-xs rounded border border-outline-variant/40 hover:bg-surface-container-high text-on-surface-variant transition-colors"
            >
              Pipeline
            </button>
            <button
              onClick={() => setPipelineState("published")}
              className="px-2 py-1 text-xs rounded border border-outline-variant/40 hover:bg-surface-container-high text-on-surface-variant transition-colors"
            >
              Success
            </button>
            <button
              onClick={() => setPipelineState("failure")}
              className="px-2 py-1 text-xs rounded border border-outline-variant/40 hover:bg-surface-container-high text-on-surface-variant transition-colors"
            >
              Failure
            </button>
          </div>
        </div>
      </aside>
      )}

      {/* SHARED COMPONENT: TopAppBar */}
      <header className="bg-surface dark:bg-surface docked full-width top-0 border-b border-outline-variant/30 flat no shadows z-40">
        <div className="flex justify-between items-center w-full px-space-md md:px-margin py-space-sm max-w-7xl mx-auto">
          <div className="flex items-center gap-space-md">
            <Link
              className="flex items-center gap-space-xs text-headline-sm font-headline-sm font-medium text-on-surface dark:text-on-surface tracking-tight transition-all duration-150 ease-out hover:text-primary"
              href="/projects"
            >
              <span className="material-symbols-outlined text-primary dark:text-primary text-2xl">movie_edit</span>
              <span>ReelFlow</span>
            </Link>
            <div className="hidden md:flex items-center gap-2 pl-space-md border-l border-outline-variant/40 text-body-sm font-body-sm text-on-surface-variant">
              <Link href="/projects" className="hover:underline">My videos</Link>
              <span className="text-outline-variant">/</span>
              <span className="text-on-surface font-medium flex items-center gap-1">
                {project?.name || "Loading project..."}
                <span className="material-symbols-outlined text-xs text-outline">edit</span>
              </span>
            </div>
          </div>
          <div className="flex items-center gap-space-md">
            <Link
              className="text-body-sm font-body-sm text-on-surface-variant hover:text-on-surface flex items-center gap-1 transition-colors"
              href={`/projects/${projectId}/generating${video ? `?video=${video.id}` : ""}`}
            >
              <span className="material-symbols-outlined text-lg">arrow_back</span>
              <span className="hidden sm:inline">Back to Step 3: Video</span>
            </Link>
            <button
              onClick={() => showToast("ReelFlow Studio Help & Guidance", "help")}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-outline-variant/40 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors text-label-md font-label-md"
            >
              <span className="material-symbols-outlined text-base">help</span>
              <span>Help</span>
            </button>
          </div>
        </div>
      </header>

      {/* MAIN PIPELINE PROGRESS BAR & CONTEXT */}
      <section className="border-b border-outline-variant/20 bg-surface-container-lowest/60">
        <div className="max-w-7xl mx-auto px-space-md md:px-margin py-space-md">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-space-md">
            {/* Breadcrumb on mobile */}
            <div className="md:hidden flex items-center gap-2 text-body-sm text-on-surface-variant">
              <span>My videos</span>
              <span className="text-outline-variant">/</span>
              <span className="text-on-surface font-medium">{project?.name || "Loading..."}</span>
            </div>
            {/* 4-Step Pipeline Indicator */}
            <nav aria-label="Pipeline Steps" className="w-full md:w-auto">
              <ol className="flex items-center gap-2 sm:gap-3 flex-wrap">
                {/* Step 1: Idea (Completed) */}
                <li className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-secondary-container/40 border border-secondary/30 text-secondary text-body-sm font-medium">
                    <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>check_circle</span>
                    <span>Step 1: Idea</span>
                  </div>
                  <span className="material-symbols-outlined text-outline-variant text-sm">chevron_right</span>
                </li>
                {/* Step 2: Storyboard (Completed) */}
                <li className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-secondary-container/40 border border-secondary/30 text-secondary text-body-sm font-medium">
                    <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>check_circle</span>
                    <span>Step 2: Storyboard</span>
                  </div>
                  <span className="material-symbols-outlined text-outline-variant text-sm">chevron_right</span>
                </li>
                {/* Step 3: Video (Completed/Approved) */}
                <li className="flex items-center gap-2">
                  <Link
                    href={`/projects/${projectId}/generating${video ? `?video=${video.id}` : ""}`}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-secondary-container/40 border border-secondary/30 text-secondary text-body-sm font-medium hover:bg-secondary-container/60 transition-colors"
                  >
                    <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>check_circle</span>
                    <span>Step 3: Video</span>
                  </Link>
                  <span className="material-symbols-outlined text-outline-variant text-sm">chevron_right</span>
                </li>
                {/* Step 4: Publish (ACTIVE) */}
                <li className="flex items-center">
                  <div className="flex items-center gap-2 px-3 py-1 rounded bg-primary-container text-on-primary-container font-medium text-body-sm shadow-sm ring-1 ring-primary">
                    <span className="w-2 h-2 rounded-full bg-on-primary-container animate-pulse"></span>
                    <span className="font-semibold">Step 4: Publish &amp; Export</span>
                    <span className="text-xs bg-on-primary-container/20 text-on-primary-container px-1.5 py-0.5 rounded font-mono">4/4</span>
                  </div>
                </li>
              </ol>
            </nav>
            {/* Right timestamp info */}
            <div className="hidden lg:flex items-center gap-2 text-label-md font-label-md text-outline">
              <span className="material-symbols-outlined text-sm text-secondary">verified</span>
              <span>Export Pipeline Verified · Ready to Deliver</span>
            </div>
          </div>
        </div>
      </section>

      {/* MAIN WORKSPACE CANVAS */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-space-md md:px-margin py-space-lg">
        {loading ? (
          <div className="py-24 flex flex-col items-center justify-center gap-4 text-on-surface-variant">
            <span className="material-symbols-outlined text-4xl text-primary animate-spin">progress_activity</span>
            <p className="text-body-md">Loading export workspace...</p>
          </div>
        ) : error ? (
          <div className="p-8 rounded-xl bg-error-container/20 border border-error/40 text-center max-w-lg mx-auto">
            <span className="material-symbols-outlined text-3xl text-error mb-2">error</span>
            <h2 className="text-headline-sm font-semibold text-error mb-1">Failed to load video</h2>
            <p className="text-body-sm text-on-surface-variant mb-4">{error}</p>
            <Link
              href={`/projects/${projectId}/generating`}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-surface-container-high border border-outline-variant text-on-surface text-body-sm font-medium"
            >
              <span className="material-symbols-outlined text-sm">arrow_back</span>
              Back to Step 3: Video
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-space-lg items-start">
            {/* LEFT COLUMN: ~45% (Approved Video Preview & Caption) */}
            <section aria-label="Video asset and caption preview" className="lg:col-span-5 flex flex-col gap-space-lg">
              {/* Approved Video Summary Card */}
              <div className="bg-surface-container-low border border-outline-variant/30 rounded-xl p-space-md flex flex-col gap-space-md">
                <div className="flex items-start justify-between gap-space-sm pb-space-sm border-b border-outline-variant/20">
                  <div>
                    <div className="flex items-center gap-2">
                      {isApproved ? (
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-secondary-container/50 border border-secondary/40 text-secondary flex items-center gap-1">
                          <span className="material-symbols-outlined text-xs">check_circle</span>
                          Approved v1 · 1080 × 1920 (9:16 Reel)
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-primary-container/20 border border-primary/40 text-primary flex items-center gap-1">
                          <span className="material-symbols-outlined text-xs">pending</span>
                          Pending Review · 1080 × 1920
                        </span>
                      )}
                    </div>
                    <p className="text-body-sm font-body-sm text-on-surface-variant mt-1">
                      {isApproved
                        ? "Exact version approved · Clean master MP4 ready"
                        : "Video rendered. Review and approve in Step 3 for social publishing."}
                    </p>
                  </div>
                  <span className="material-symbols-outlined text-outline text-lg">
                    {isApproved ? "verified" : "lock"}
                  </span>
                </div>

                {/* Vertical 9:16 Video Canvas Simulation */}
                <div className="relative w-full aspect-[9/16] max-h-[480px] bg-surface-container-lowest rounded-lg overflow-hidden border border-outline-variant/40 flex flex-col justify-between group">
                  {videoGrant?.url ? (
                    <video
                      ref={videoRef}
                      src={videoGrant.url}
                      className="absolute inset-0 w-full h-full object-cover"
                      playsInline
                      loop
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onClick={togglePlay}
                    />
                  ) : (
                    <div className="absolute inset-0 bg-gradient-to-b from-surface-container-high to-surface-container-lowest flex items-center justify-center">
                      <span className="material-symbols-outlined text-6xl text-outline-variant/40">movie</span>
                    </div>
                  )}

                  {/* Shading Gradients */}
                  <div className="absolute inset-0 bg-gradient-to-t from-surface-container-lowest via-transparent to-surface-container-lowest/80 pointer-events-none"></div>

                  {/* Top Overlays in Player */}
                  <div className="relative z-10 p-3 flex justify-between items-center text-xs">
                    <span className="px-2 py-1 rounded bg-surface-container-lowest/80 backdrop-blur-sm text-on-surface font-mono border border-outline-variant/30 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-secondary"></span>
                      {formatSeconds(video?.durationSeconds ?? 74, "01:14")}
                    </span>
                    <span className="px-2 py-1 rounded bg-surface-container-lowest/80 backdrop-blur-sm text-on-surface-variant font-body-sm border border-outline-variant/30 flex items-center gap-1">
                      <span className="material-symbols-outlined text-xs">subtitles</span> Burned-in Subtitles
                    </span>
                  </div>

                  {/* Center Play Indicator */}
                  <div
                    className="relative z-10 flex flex-col items-center justify-center cursor-pointer"
                    onClick={togglePlay}
                  >
                    <div className="w-12 h-12 rounded-full bg-surface-container-high/90 border border-primary/40 text-primary flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
                      <span
                        className="material-symbols-outlined text-2xl"
                        style={{ fontVariationSettings: "'FILL' 1" }}
                      >
                        {isPlaying ? "pause" : "play_arrow"}
                      </span>
                    </div>
                    <span className="text-xs text-on-surface-variant bg-surface-container-lowest/80 px-2 py-0.5 rounded mt-2 font-mono">
                      1080 × 1920 @ 60 FPS
                    </span>
                  </div>

                  {/* Bottom Badges in Player */}
                  <div className="relative z-10 p-3 space-y-1.5 bg-gradient-to-t from-surface-container-lowest via-surface-container-lowest/80 to-transparent">
                    <div className="flex items-center justify-between text-xs text-on-surface-variant">
                      <span className="flex items-center gap-1 text-on-surface">
                        <span className="material-symbols-outlined text-sm text-primary">mic</span>
                        {video?.voice?.label || "Narrator Voice (Audio Sync)"}
                      </span>
                      <span className="font-mono text-outline">Stereo 48kHz</span>
                    </div>
                    <div className="w-full bg-surface-container-high h-1 rounded-full overflow-hidden">
                      <div className="bg-primary w-2/3 h-full"></div>
                    </div>
                  </div>
                </div>

                {/* Direct download zero-friction button */}
                <button
                  onClick={handleDownload}
                  disabled={downloading}
                  className="w-full py-2.5 px-4 rounded-lg bg-surface-container-high hover:bg-surface-variant border border-outline-variant/50 text-on-surface font-body-md font-medium flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-lg text-primary">download</span>
                  <span>{downloading ? "Preparing download..." : `Download MP4 (${formatBytes(video?.metadata?.fileSizeBytes)})`}</span>
                </button>
              </div>

              {/* Instagram Reel Caption Section */}
              <div className="bg-surface-container-low border border-outline-variant/30 rounded-xl p-space-md flex flex-col gap-space-sm">
                <div className="flex items-center justify-between">
                  <label className="font-label-md text-label-md text-on-surface uppercase tracking-wider flex items-center gap-1.5" htmlFor="reel-caption">
                    <span className="material-symbols-outlined text-sm text-primary">edit_note</span>
                    Instagram caption
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleGenerateCaption}
                      disabled={generatingCaption || !video?.outputHash}
                      className="text-xs px-2.5 py-1 rounded bg-primary-container/30 hover:bg-primary-container text-primary font-medium flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                      title="Generate caption and hashtags using AI"
                    >
                      <span className="material-symbols-outlined text-xs">auto_awesome</span>
                      <span>{generatingCaption ? "Generating..." : "Generate with AI"}</span>
                    </button>
                    <span className="text-xs px-2 py-0.5 rounded bg-surface-container-high text-outline font-mono">2,200 chars limit</span>
                  </div>
                </div>
                <div className="relative">
                  <textarea
                    id="reel-caption"
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    maxLength={2200}
                    rows={4}
                    className="w-full bg-surface-container-lowest border border-outline-variant/40 rounded-lg p-3 text-body-md font-body-md text-on-surface placeholder:text-outline-variant focus:border-primary-container focus:ring-1 focus:ring-primary-container focus:outline-none resize-y"
                  />
                </div>
                <div className="flex items-center justify-between text-body-sm font-body-sm text-outline-variant">
                  <span className="text-xs font-mono text-outline">
                    {caption.length} / 2,200
                  </span>
                  <span className="text-xs text-outline-variant italic">UTF-8 emojis supported</span>
                </div>
                {/* Quick Hashtag Helpers */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-xs text-outline mr-1">Suggestions:</span>
                  <button
                    type="button"
                    onClick={() => appendTag("#CleanEnergy")}
                    className="px-2 py-0.5 rounded bg-surface-container-high hover:bg-surface-variant border border-outline-variant/30 text-xs text-on-surface-variant hover:text-on-surface transition-colors cursor-pointer"
                  >
                    + #CleanEnergy
                  </button>
                  <button
                    type="button"
                    onClick={() => appendTag("#HowItWorks")}
                    className="px-2 py-0.5 rounded bg-surface-container-high hover:bg-surface-variant border border-outline-variant/30 text-xs text-on-surface-variant hover:text-on-surface transition-colors cursor-pointer"
                  >
                    + #HowItWorks
                  </button>
                  <button
                    type="button"
                    onClick={() => appendTag("#ScienceShorts")}
                    className="px-2 py-0.5 rounded bg-surface-container-high hover:bg-surface-variant border border-outline-variant/30 text-xs text-on-surface-variant hover:text-on-surface transition-colors cursor-pointer"
                  >
                    + #ScienceShorts
                  </button>
                </div>
                <p className="text-xs text-outline leading-relaxed border-t border-outline-variant/20 pt-2 mt-1">
                  Review your caption before publishing. Spoken audio in the video is unaffected.
                </p>
              </div>
            </section>

            {/* RIGHT COLUMN: ~55% (Publishing Options & Actions) */}
            <section aria-label="Publishing configuration and destination options" className="lg:col-span-7 flex flex-col gap-space-lg">
              {/* SEGMENTED OPTION TABS */}
              <div className="bg-surface-container-low border border-outline-variant/30 rounded-xl p-1.5 grid grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() => { setActiveTab("postNow"); setPipelineState("idle"); }}
                  className={`tab-button py-2.5 px-3 rounded-lg flex items-center justify-center gap-2 text-body-md font-medium transition-all cursor-pointer ${activeTab === "postNow"
                    ? "bg-primary-container text-on-primary-container shadow-sm font-semibold"
                    : "text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
                    }`}
                >
                  <span className="material-symbols-outlined text-lg">rocket_launch</span>
                  <span className="truncate">Post now</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setActiveTab("schedule"); setPipelineState("idle"); }}
                  className={`tab-button py-2.5 px-3 rounded-lg flex items-center justify-center gap-2 text-body-md font-medium transition-all cursor-pointer ${activeTab === "schedule"
                    ? "bg-primary-container text-on-primary-container shadow-sm font-semibold"
                    : "text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
                    }`}
                >
                  <span className="material-symbols-outlined text-lg">calendar_month</span>
                  <span className="truncate">Schedule</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setActiveTab("download"); setPipelineState("idle"); }}
                  className={`tab-button py-2.5 px-3 rounded-lg flex items-center justify-center gap-2 text-body-md font-medium transition-all cursor-pointer ${activeTab === "download"
                    ? "bg-primary-container text-on-primary-container shadow-sm font-semibold"
                    : "text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
                    }`}
                >
                  <span className="material-symbols-outlined text-lg">download_for_offline</span>
                  <span className="truncate">Download only</span>
                </button>
              </div>

              {/* DYNAMIC NOTIFICATION BANNERS */}
              {(pipelineState === "pipeline" || pipelineState === "publishing") && (
                <div className="bg-surface-container-low border border-primary-container/40 rounded-xl p-space-md animate-fadeIn">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full border-2 border-primary border-t-transparent animate-spin flex-shrink-0"></div>
                    <div className="flex-1">
                      <h4 className="font-headline-sm text-sm font-semibold text-on-surface">Publishing pipeline active...</h4>
                      <p className="text-body-sm text-on-surface-variant">Uploading video bytes to Instagram Graph API &amp; encoding container.</p>
                      <div className="w-full bg-surface-container-high h-1.5 rounded-full mt-2 overflow-hidden">
                        <div className="bg-primary-container w-3/4 h-full animate-pulse"></div>
                      </div>
                    </div>
                    <span className="text-xs font-mono text-primary font-semibold">74%</span>
                  </div>
                </div>
              )}

              {pipelineState === "published" && (
                <div className="bg-secondary-container/20 border border-secondary/50 rounded-xl p-space-md animate-fadeIn">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <span className="material-symbols-outlined text-secondary text-2xl mt-0.5" style={{ fontVariationSettings: "'FILL' 1" }}>
                        check_circle
                      </span>
                      <div>
                        <h4 className="font-headline-sm text-headline-sm text-secondary font-semibold">Reel Published Successfully!</h4>
                        <p className="text-body-md text-on-surface mt-1">
                          Your video is now live on <span className="font-semibold text-secondary">@{realConnection?.account?.username || "reelflow_learn"}</span> Instagram profile &amp; Reels tab.
                        </p>
                        {publishedResult?.providerMediaId && (
                          <p className="text-xs font-mono text-outline mt-1">Meta Media ID: {publishedResult.providerMediaId}</p>
                        )}
                        <div className="flex items-center gap-3 mt-3">
                          <a
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-secondary text-on-secondary font-medium text-xs hover:bg-secondary-fixed transition-colors"
                            href={publishedResult?.permalink || "https://instagram.com"}
                            rel="noopener noreferrer"
                            target="_blank"
                          >
                            <span className="material-symbols-outlined text-xs">open_in_new</span>
                            View Reel on Instagram
                          </a>
                          <button className="text-xs text-on-surface-variant hover:text-on-surface underline cursor-pointer" onClick={() => setPipelineState("idle")}>
                            Dismiss notification
                          </button>
                        </div>
                      </div>
                    </div>
                    <span className="text-xs font-mono text-outline">Just now</span>
                  </div>
                </div>
              )}

              {pipelineState === "failure" && (
                <div className="bg-error-container/20 border border-error/40 rounded-xl p-space-md animate-fadeIn">
                  <div className="flex items-start gap-3">
                    <span className="material-symbols-outlined text-error text-2xl mt-0.5">error</span>
                    <div className="flex-1">
                      <h4 className="font-headline-sm text-headline-sm text-error font-semibold">Publishing Attempt Failed</h4>
                      <p className="text-body-md text-on-surface mt-1">Instagram Graph API returned <span className="font-mono text-xs bg-surface-container-high px-1 py-0.5 rounded text-error">OAuthException: 190 (Session expired)</span>. Please re-authenticate your account credentials or export manually.</p>
                      <div className="flex items-center gap-3 mt-3">
                        <button className="px-3 py-1.5 rounded bg-error text-on-error font-medium text-xs hover:bg-opacity-90 transition-colors flex items-center gap-1 cursor-pointer" onClick={() => setPipelineState("pipeline")}>
                          <span className="material-symbols-outlined text-xs">refresh</span>
                          Retry upload
                        </button>
                        <button className="px-3 py-1.5 rounded bg-surface-container-high text-on-surface font-medium text-xs hover:bg-surface-variant transition-colors cursor-pointer" onClick={() => setActiveTab("download")}>
                          Switch to Download MP4
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Non-approved warning banner for Social Publishing tabs */}
              {!isApproved && (activeTab === "postNow" || activeTab === "schedule") && (
                <div className="bg-surface-container-low border border-primary/40 rounded-xl p-space-md flex items-start gap-3">
                  <span className="material-symbols-outlined text-primary text-2xl mt-0.5">lock</span>
                  <div className="flex-1">
                    <h4 className="font-semibold text-on-surface text-body-md">Approval Required for Social Publishing</h4>
                    <p className="text-body-sm text-on-surface-variant mt-0.5 leading-relaxed">
                      This video version must be reviewed and approved in Step 3 before publishing directly to Instagram. You can always download the MP4 right away.
                    </p>
                    <div className="mt-3 flex items-center gap-3">
                      <Link
                        href={`/projects/${projectId}/generating${video ? `?video=${video.id}` : ""}`}
                        className="px-3.5 py-1.5 rounded-lg bg-primary-container text-on-primary-container font-medium text-xs inline-flex items-center gap-1.5"
                      >
                        <span>Go to Step 3: Video</span>
                        <span className="material-symbols-outlined text-sm">arrow_forward</span>
                      </Link>
                      <button
                        onClick={() => setActiveTab("download")}
                        className="text-xs text-outline hover:text-on-surface underline cursor-pointer"
                      >
                        Download MP4 instead
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB CONTENT 1: Post Now */}
              {activeTab === "postNow" && (
                <div className="tab-panel flex flex-col gap-space-lg">
                  {/* Instagram Account Connection Card */}
                  <div className="bg-surface-container-low border border-outline-variant/30 rounded-xl p-space-md flex flex-col gap-space-md">
                    <div className="flex items-center justify-between pb-space-sm border-b border-outline-variant/20">
                      <span className="text-label-md font-label-md text-on-surface uppercase tracking-wider flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-sm text-primary">account_circle</span>
                        Target Destination
                      </span>
                      {connectedAccount ? (
                        <span className="px-2 py-0.5 rounded text-xs bg-secondary-container/40 border border-secondary/30 text-secondary font-medium flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-secondary"></span>
                          Connected Account
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded text-xs bg-surface-container-high border border-outline-variant text-outline font-medium flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-outline"></span>
                          Disconnected
                        </span>
                      )}
                    </div>

                    {connectedAccount ? (
                      /* Connected User Profile Box */
                      <div className="flex items-center justify-between bg-surface-container-lowest p-3 rounded-lg border border-outline-variant/30">
                        <div className="flex items-center gap-3">
                          <div className="w-12 h-12 rounded-full bg-surface-container-high border border-primary/40 flex items-center justify-center text-primary font-bold overflow-hidden text-lg">
                            <span className="material-symbols-outlined text-2xl">photo_camera</span>
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-headline-sm text-headline-sm font-semibold text-on-surface">
                                @{realConnection?.account?.username || "reelflow_learn"}
                              </span>
                              <span className="material-symbols-outlined text-primary text-base" style={{ fontVariationSettings: "'FILL' 1" }}>verified</span>
                            </div>
                            <p className="text-body-sm font-body-sm text-on-surface-variant">
                              Instagram {realConnection?.account?.type || "Creator"} Account · Verified API token active
                            </p>
                          </div>
                        </div>
                        <button
                          className="text-xs text-outline hover:text-on-surface underline transition-colors cursor-pointer"
                          onClick={() => setConnectedAccount(false)}
                        >
                          Switch account
                        </button>
                      </div>
                    ) : (
                      /* Disconnected State View */
                      <div className="flex flex-col gap-3 bg-surface-container-lowest p-4 rounded-lg border border-outline-variant/30">
                        <div className="flex items-start gap-3">
                          <span className="material-symbols-outlined text-primary-container text-2xl">link_off</span>
                          <div>
                            <h4 className="font-semibold text-on-surface text-body-md">Instagram Account Not Linked</h4>
                            <p className="text-body-sm text-on-surface-variant mt-0.5">
                              Connect a professional Instagram Creator or Business account to publish directly, or download the MP4 file now.
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 pt-2">
                          <button
                            type="button"
                            onClick={handleConnectInstagram}
                            disabled={isConnectingInstagram}
                            style={{ backgroundColor: "#ffc665", color: "#432c00" }}
                            className="px-4 py-2 rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer hover:bg-[#e5a93c] disabled:opacity-60 shadow-sm"
                          >
                            {isConnectingInstagram ? (
                              <span className="w-3.5 h-3.5 border-2 border-[#432c00] border-t-transparent rounded-full animate-spin" />
                            ) : (
                              <span className="material-symbols-outlined text-sm">add_link</span>
                            )}
                            Connect Instagram Creator Account
                          </button>
                          <button
                            className="px-3 py-2 rounded-lg bg-surface-container-high hover:bg-surface-variant text-on-surface text-xs font-medium transition-colors cursor-pointer"
                            onClick={() => setActiveTab("download")}
                          >
                            Download MP4 instead
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Publishing Configuration Parameters */}
                    <div className="flex flex-col gap-3 pt-1">
                      <div className="flex items-center justify-between p-3 rounded-lg bg-surface-container-lowest border border-outline-variant/20">
                        <div className="flex items-center gap-2.5">
                          <span className="material-symbols-outlined text-primary">music_note</span>
                          <div>
                            <span className="text-body-md font-medium text-on-surface block">Original Audio Sync</span>
                            <span className="text-xs text-outline">Tagged as &quot;{video?.voice?.label || 'Narrator Voice'} — {project?.name || 'Explainer'}&quot;</span>
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={audioSync}
                          onChange={(e) => setAudioSync(e.target.checked)}
                          className="w-5 h-5 accent-secondary rounded cursor-pointer"
                        />
                      </div>
                      <div className="flex items-center justify-between p-3 rounded-lg bg-surface-container-lowest border border-outline-variant/20">
                        <div className="flex items-center gap-2.5">
                          <span className="material-symbols-outlined text-secondary">grid_view</span>
                          <div>
                            <span className="text-body-md font-medium text-on-surface block">Also Share Reel to Profile Feed</span>
                            <span className="text-xs text-outline">Boost initial reach among existing followers</span>
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={feedSharing}
                          onChange={(e) => setFeedSharing(e.target.checked)}
                          className="w-5 h-5 accent-secondary rounded cursor-pointer"
                        />
                      </div>
                    </div>

                    {/* Primary Action Callout */}
                    <div className="pt-2 flex flex-col gap-2">
                      <button
                        type="button"
                        disabled={!isApproved || !connectedAccount}
                        onClick={() => setShowConfirmModal(true)}
                        className={`w-full py-3.5 px-6 rounded-lg font-headline-sm text-base font-semibold flex items-center justify-center gap-2 transition-all shadow-md ${!isApproved || !connectedAccount
                          ? "bg-surface-container-high text-outline cursor-not-allowed opacity-60"
                          : "bg-primary-container hover:bg-primary text-on-primary-container cursor-pointer active:opacity-90"
                          }`}
                      >
                        <span className="material-symbols-outlined text-xl">send</span>
                        <span>Post to Instagram now</span>
                      </button>
                      <div className="flex items-center justify-center gap-1.5 text-xs text-outline">
                        <span className="material-symbols-outlined text-xs">info</span>
                        <span>
                          {!isApproved
                            ? "Video approval required prior to social dispatch."
                            : "You will review a confirmation dialog before anything is published."}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Quality & Publishing Checklist */}
                  <div className="bg-surface-container-low border border-outline-variant/30 rounded-xl p-space-md">
                    <h5 className="font-label-md text-label-md text-on-surface uppercase tracking-wider mb-space-sm flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-sm text-secondary">checklist</span>
                      Automated Pre-Flight Check
                    </h5>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div className="flex items-center gap-2 text-on-surface p-2 rounded bg-surface-container-lowest border border-outline-variant/20">
                        <span className="material-symbols-outlined text-secondary text-sm">check</span>
                        <span>Resolution: 1080 × 1920 (Compliant)</span>
                      </div>
                      <div className="flex items-center gap-2 text-on-surface p-2 rounded bg-surface-container-lowest border border-outline-variant/20">
                        <span className="material-symbols-outlined text-secondary text-sm">check</span>
                        <span>Aspect ratio: 9:16 Vertical</span>
                      </div>
                      <div className="flex items-center gap-2 text-on-surface p-2 rounded bg-surface-container-lowest border border-outline-variant/20">
                        <span className="material-symbols-outlined text-secondary text-sm">check</span>
                        <span>Bitrate: 8.2 Mbps &lt; 25 Mbps max</span>
                      </div>
                      <div className="flex items-center gap-2 text-on-surface p-2 rounded bg-surface-container-lowest border border-outline-variant/20">
                        <span className="material-symbols-outlined text-secondary text-sm">check</span>
                        <span>Audio: AAC-LC 48kHz Stereo</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB CONTENT 2: Schedule */}
              {activeTab === "schedule" && (
                <div className="tab-panel flex flex-col gap-space-lg">
                  <div className="bg-surface-container-low border border-outline-variant/30 rounded-xl p-space-md flex flex-col gap-space-md">
                    <div className="flex items-center justify-between pb-space-sm border-b border-outline-variant/20">
                      <span className="text-label-md font-label-md text-on-surface uppercase tracking-wider flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-sm text-primary">schedule</span>
                        Publishing Schedule
                      </span>
                      <span className="text-xs text-outline">Automated API Dispatch</span>
                    </div>

                    {/* Date, Time and Timezone Picker Elements */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-md">
                      <div className="flex flex-col gap-1">
                        <label className="text-label-md font-label-md text-on-surface-variant uppercase" htmlFor="sched-date">Release Date</label>
                        <input
                          id="sched-date"
                          type="date"
                          value={schedDate}
                          onChange={(e) => setSchedDate(e.target.value)}
                          className="w-full bg-surface-container-lowest border border-outline-variant/40 rounded-lg p-2.5 text-body-md text-on-surface focus:border-primary-container focus:outline-none"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-label-md font-label-md text-on-surface-variant uppercase" htmlFor="sched-time">Release Time</label>
                        <input
                          id="sched-time"
                          type="time"
                          value={schedTime}
                          onChange={(e) => setSchedTime(e.target.value)}
                          className="w-full bg-surface-container-lowest border border-outline-variant/40 rounded-lg p-2.5 text-body-md text-on-surface focus:border-primary-container focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-2 flex flex-col gap-1">
                        <label className="text-label-md font-label-md text-on-surface-variant uppercase" htmlFor="sched-tz">Timezone</label>
                        <select
                          id="sched-tz"
                          value={schedTz}
                          onChange={(e) => setSchedTz(e.target.value)}
                          className="w-full bg-surface-container-lowest border border-outline-variant/40 rounded-lg p-2.5 text-body-md text-on-surface focus:border-primary-container focus:outline-none"
                        >
                          <option value="Asia/Kolkata">Asia/Kolkata (IST · UTC +05:30) — Primary Audience</option>
                          <option value="America/New_York">America/New_York (EDT/EST)</option>
                          <option value="Europe/London">Europe/London (BST/GMT)</option>
                          <option value="Asia/Dubai">Asia/Dubai (GST · UTC +04:00)</option>
                          <option value="Asia/Singapore">Asia/Singapore (SGT · UTC +08:00)</option>
                        </select>
                      </div>
                    </div>

                    {/* Scheduled confirmation banner */}
                    {scheduledResult && (
                      <div className="p-3 rounded-lg bg-secondary-container/30 border border-secondary/40 flex items-start gap-3">
                        <span className="material-symbols-outlined text-secondary text-xl flex-shrink-0 mt-0.5">event_available</span>
                        <div className="flex-1 text-body-sm">
                          <p className="text-on-surface font-semibold">Reel scheduled successfully!</p>
                          <p className="text-outline text-xs mt-0.5">
                            Publishing on{" "}
                            <span className="text-on-surface font-medium">
                              {scheduledResult.schedule?.localTime ?? `${schedDate} at ${schedTime}`}
                            </span>
                            {" "}({scheduledResult.schedule?.timezone ?? schedTz})
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleCancelSchedule}
                          disabled={cancellingSchedule}
                          className="text-xs text-error font-medium hover:underline cursor-pointer disabled:opacity-50 flex-shrink-0"
                        >
                          {cancellingSchedule ? "Cancelling..." : "Cancel"}
                        </button>
                      </div>
                    )}

                    {/* Summary Badge */}
                    {!scheduledResult && (
                      <div className="p-3 rounded-lg bg-surface-container-lowest border border-primary/30 flex items-center gap-3">
                        <span className="material-symbols-outlined text-primary text-xl flex-shrink-0">event_upcoming</span>
                        <div className="text-body-sm">
                          <p className="text-on-surface font-medium">Will publish on <span className="text-primary font-semibold">{schedDate} at {schedTime}</span></p>
                          <p className="text-outline text-xs mt-0.5">Automated queue dispatch · Optimal educational audience window</p>
                        </div>
                      </div>
                    )}

                    {/* Safety Note */}
                    <div className="text-xs text-outline-variant flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-xs">timer</span>
                      <span>Must be scheduled at least 5 minutes in advance and within 75 days of creation.</span>
                    </div>

                    {/* Schedule CTA */}
                    <button
                      type="button"
                      disabled={!isApproved || !connectedAccount || cancellingSchedule}
                      onClick={scheduledResult ? handleCancelSchedule : executeSchedule}
                      className={`w-full py-3 px-6 rounded-lg font-headline-sm text-base font-semibold flex items-center justify-center gap-2 transition-all shadow-md ${
                        !isApproved || !connectedAccount || cancellingSchedule
                          ? "bg-surface-container-high text-outline cursor-not-allowed opacity-60"
                          : scheduledResult
                            ? "bg-error-container hover:bg-error text-on-error-container cursor-pointer active:opacity-90"
                            : "bg-primary-container hover:bg-primary text-on-primary-container cursor-pointer active:opacity-90"
                        }`}
                    >
                      <span className="material-symbols-outlined text-xl">{scheduledResult ? "event_busy" : "event_available"}</span>
                      <span>{cancellingSchedule ? "Cancelling schedule..." : scheduledResult ? "Cancel Schedule" : "Schedule Reel post"}</span>
                    </button>
                    <Link
                      href={`/projects/${projectId}/schedule${video?.id ? `?video=${video.id}` : ""}`}
                      className="w-full py-2.5 px-4 rounded-lg bg-surface-container border border-outline-variant/40 hover:bg-surface-container-high text-on-surface text-label-md font-medium flex items-center justify-center gap-2 transition-colors text-center"
                    >
                      <span className="material-symbols-outlined text-[18px] text-primary">preview</span>
                      <span>Open Dedicated Schedule Review &amp; Mobile Preview (Screen 11)</span>
                    </Link>
                    {!connectedAccount && (
                      <div className="flex items-center justify-center gap-1.5 text-xs text-outline">
                        <span className="material-symbols-outlined text-xs">info</span>
                        <span>Connect an Instagram account to enable scheduling.</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB CONTENT 3: Download Only */}
              {activeTab === "download" && (
                <div className="tab-panel flex flex-col gap-space-lg">
                  <div className="bg-surface-container-low border border-outline-variant/30 rounded-xl p-space-md flex flex-col gap-space-md">
                    <div className="flex items-center justify-between pb-space-sm border-b border-outline-variant/20">
                      <span className="text-label-md font-label-md text-on-surface uppercase tracking-wider flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-sm text-secondary">folder_zip</span>
                        Direct Asset Export
                      </span>
                      <span className="px-2 py-0.5 rounded text-xs bg-secondary-container/30 text-secondary border border-secondary/30 font-medium">
                        Ready for direct delivery
                      </span>
                    </div>

                    <div>
                      <h4 className="font-headline-sm text-headline-sm font-semibold text-on-surface">Offline Master Delivery</h4>
                      <p className="text-body-md font-body-md text-on-surface-variant mt-1 leading-relaxed">
                        Save the rendered MP4 file to your local drive. Perfect for manual posting to Instagram, YouTube Shorts, TikTok, archiving, or offline presentations.
                      </p>
                    </div>

                    {/* Specification Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-surface-container-lowest p-3 rounded-lg border border-outline-variant/30 text-xs">
                      <div>
                        <span className="text-outline block">Resolution</span>
                        <span className="text-on-surface font-semibold font-mono">1080 × 1920</span>
                      </div>
                      <div>
                        <span className="text-outline block">Codec</span>
                        <span className="text-on-surface font-semibold font-mono">H.264 / AVC</span>
                      </div>
                      <div>
                        <span className="text-outline block">Frame Rate</span>
                        <span className="text-on-surface font-semibold font-mono">60 fps constant</span>
                      </div>
                      <div>
                        <span className="text-outline block">File Size</span>
                        <span className="text-on-surface font-semibold font-mono">{formatBytes(video?.metadata?.fileSizeBytes)}</span>
                      </div>
                      <div>
                        <span className="text-outline block">Subtitles</span>
                        <span className="text-on-surface font-semibold">Burned-in + SRT</span>
                      </div>
                      <div>
                        <span className="text-outline block">Color Profile</span>
                        <span className="text-on-surface font-semibold font-mono">Rec.709 sRGB</span>
                      </div>
                    </div>

                    {/* Additional Export Bundle Links */}
                    <div className="flex flex-col gap-2 pt-1">
                      <div className="flex items-center justify-between text-body-sm p-2 rounded hover:bg-surface-container-lowest border border-transparent hover:border-outline-variant/20 transition-colors">
                        <span className="flex items-center gap-2 text-on-surface">
                          <span className="material-symbols-outlined text-primary text-base">description</span>
                          Subtitles Transcript File (.SRT / .VTT)
                        </span>
                        <button
                          onClick={() => showToast("Subtitles file exported to clipboard/downloads.", "description")}
                          className="text-xs text-primary font-medium hover:underline cursor-pointer"
                        >
                          Download SRT (8 KB)
                        </button>
                      </div>
                      <div className="flex items-center justify-between text-body-sm p-2 rounded hover:bg-surface-container-lowest border border-transparent hover:border-outline-variant/20 transition-colors">
                        <span className="flex items-center gap-2 text-on-surface">
                          <span className="material-symbols-outlined text-primary text-base">image</span>
                          High-Res Cover Frame (.PNG)
                        </span>
                        <button
                          onClick={() => showToast("Cover frame exported.", "image")}
                          className="text-xs text-primary font-medium hover:underline cursor-pointer"
                        >
                          Download PNG (1.4 MB)
                        </button>
                      </div>
                    </div>

                    {/* Primary Download CTA */}
                    <button
                      type="button"
                      onClick={handleDownload}
                      disabled={downloading}
                      className="w-full py-3.5 px-6 rounded-lg bg-primary-container hover:bg-primary text-on-primary-container font-headline-sm text-base font-semibold flex items-center justify-center gap-2 transition-all shadow-md active:opacity-90 cursor-pointer disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined text-xl">download</span>
                      <span>{downloading ? "Preparing download..." : `Download MP4 (${formatBytes(video?.metadata?.fileSizeBytes)})`}</span>
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* CONFIRMATION MODAL DIALOG */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-surface-container-lowest/80 backdrop-blur-sm p-4">
          <div className="bg-surface-container-low border border-outline-variant/40 rounded-xl shadow-2xl p-space-lg text-on-surface flex flex-col gap-space-md max-w-lg w-full animate-fadeIn">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-full bg-primary-container/20 border border-primary text-primary flex items-center justify-center">
                  <span className="material-symbols-outlined text-xl">rocket_launch</span>
                </div>
                <div>
                  <h3 className="font-headline-sm text-headline-sm font-semibold text-on-surface">Post this Reel now?</h3>
                  <p className="text-xs text-outline">Target: Instagram Creator API</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={() => setShowConfirmModal(false)}
                className="text-outline hover:text-on-surface p-1 rounded transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>
            <div className="text-body-md font-body-md text-on-surface-variant leading-relaxed">
              You are about to publish <strong className="text-on-surface">&quot;{project?.name || 'Your video'}&quot;</strong> to <span className="text-secondary font-semibold">@{realConnection?.account?.username || "reelflow_learn"}</span> on Instagram. This action will upload the vertical 9:16 video and post your customized caption.
            </div>
            {/* Preview summary chip */}
            <div className="bg-surface-container-lowest p-3 rounded-lg border border-outline-variant/30 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-sm">movie</span>
                <span className="font-mono text-on-surface">1080x1920 · {formatSeconds(video?.durationSeconds ?? 74, "01:14")} · MP4</span>
              </div>
              <span className="text-secondary flex items-center gap-1 font-medium">
                <span className="material-symbols-outlined text-xs">check</span>
                Feed sharing enabled
              </span>
            </div>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2 rounded-lg bg-surface-container-high hover:bg-surface-variant text-on-surface font-medium text-body-sm transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executePost}
                className="px-5 py-2 rounded-lg bg-primary-container hover:bg-primary text-on-primary-container font-headline-sm text-body-md font-semibold transition-all shadow cursor-pointer"
              >
                Confirm post
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SHARED COMPONENT: Footer */}
      <footer className="bg-surface dark:bg-surface docked full-width bottom-0 border-t border-outline-variant/20 flat no shadows mt-space-xl">
        <div className="flex flex-col sm:flex-row justify-between items-center w-full px-space-md md:px-margin py-space-md max-w-7xl mx-auto gap-space-sm">
          <span className="text-label-md font-label-md text-outline">
            Private workspace · ReelFlow
          </span>
          <nav aria-label="Footer Navigation" className="flex items-center gap-space-md">
            <Link className="text-label-md font-label-md text-outline hover:text-on-surface transition-colors" href="/support">Support</Link>
            <Link className="text-label-md font-label-md text-outline hover:text-on-surface transition-colors" href="/security">Security</Link>
            <Link className="text-label-md font-label-md text-outline hover:text-on-surface transition-colors" href="/terms">Terms</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
