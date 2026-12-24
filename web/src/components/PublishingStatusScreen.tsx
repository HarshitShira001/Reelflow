"use client";

import { useState, useEffect, useCallback, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import AppNav from "@/components/AppNav";

export type PublishingDeliveryState =
  | "scheduled"
  | "in-progress"
  | "published"
  | "failed"
  | "cancelled";

interface PublishIntentData {
  id: string;
  revision: number;
  projectId: string;
  projectTitle?: string;
  state: "queued" | "scheduled" | "claimed" | "processing" | "submitting" | "published" | "failed" | "needs_attention" | "cancelled";
  dueAt?: string | null;
  scheduledTimezone?: string | null;
  instagramUsername?: string;
  permalink?: string | null;
  error?: string | null;
  createdAt: string;
}

function PublishingStatusContent() {
  const searchParams = useSearchParams();
  const projectParam = searchParams.get("project") || searchParams.get("id");
  const intentParam = searchParams.get("intent");
  const isSimulatorMode =
    process.env.NODE_ENV !== "production" && searchParams.get("simulator") === "true";

  const [deliveryState, setDeliveryState] = useState<PublishingDeliveryState>("scheduled");
  const [activeIntent, setActiveIntent] = useState<PublishIntentData | null>(null);
  const [showCancelModal, setShowCancelModal] = useState<boolean>(false);
  const [isCancelling, setIsCancelling] = useState<boolean>(false);
  const [isRetrying, setIsRetrying] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<{ text: string; kind?: "success" | "error" } | null>(null);

  const showToast = (text: string, kind: "success" | "error" = "success") => {
    setToastMessage({ text, kind });
    setTimeout(() => setToastMessage(null), 4000);
  };

  // 1. Fetch real intent or project publish intents
  const loadPublishData = useCallback(async () => {
    try {
      if (projectParam) {
        const res = await fetch(`/api/projects/${projectParam}/publish-intents?limit=1`);
        if (res.ok) {
          const json = await res.json();
          if (json.data && json.data.length > 0) {
            const intent = json.data[0];
            setActiveIntent(intent);
            // Map server state to UI delivery state
            if (intent.state === "published") setDeliveryState("published");
            else if (intent.state === "failed" || intent.state === "needs_attention") setDeliveryState("failed");
            else if (intent.state === "cancelled") setDeliveryState("cancelled");
            else if (["claimed", "processing", "submitting"].includes(intent.state)) setDeliveryState("in-progress");
            else setDeliveryState("scheduled");
            return;
          }
        }
      }

      if (intentParam) {
        const res = await fetch(`/api/publish-intents/${intentParam}`);
        if (res.ok) {
          const json = await res.json();
          if (json.data) {
            const intent = json.data;
            setActiveIntent(intent);
            if (intent.state === "published") setDeliveryState("published");
            else if (intent.state === "failed" || intent.state === "needs_attention") setDeliveryState("failed");
            else if (intent.state === "cancelled") setDeliveryState("cancelled");
            else if (["claimed", "processing", "submitting"].includes(intent.state)) setDeliveryState("in-progress");
            else setDeliveryState("scheduled");
            return;
          }
        }
      }

      if (isSimulatorMode) {
        setActiveIntent({
          id: "pi_sim_preview",
          revision: 1,
          projectId: projectParam || "demo",
          projectTitle: "Simulator Preview",
          state: "scheduled",
          dueAt: new Date(Date.now() + 86400000).toISOString(),
          scheduledTimezone: "Asia/Kolkata",
          instagramUsername: "creator.preview",
          permalink: null,
          error: null,
          createdAt: new Date().toISOString(),
        });
      } else {
        setActiveIntent(null);
      }
    } catch (err) {
      console.error("Failed to load publish intent:", err);
    }
  }, [projectParam, intentParam, isSimulatorMode]);

  useEffect(() => {
    Promise.resolve().then(() => loadPublishData());
  }, [loadPublishData]);

  // Handle Cancel Scheduled Post (calls U06 POST /api/publish-intents/:id/cancel)
  const handleCancelPublication = async () => {
    if (!activeIntent) return;
    setIsCancelling(true);
    try {
      if (activeIntent.id && !activeIntent.id.startsWith("pi_sim_")) {
        const res = await fetch(`/api/publish-intents/${activeIntent.id}/cancel`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `cancel-pub-${activeIntent.id}-${Date.now()}`,
          },
          credentials: "include",
          body: JSON.stringify({
            expectedRevision: activeIntent.revision,
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          showToast(errData.message || "Failed to cancel publication", "error");
          setIsCancelling(false);
          return;
        }
      }
      setDeliveryState("cancelled");
      setShowCancelModal(false);
      showToast("Publication schedule cancelled successfully.");
    } catch {
      showToast("Network error while cancelling schedule", "error");
    } finally {
      setIsCancelling(false);
    }
  };

  // Handle Retry Failed Post (calls U07 POST /api/publish-intents/:id/retry)
  const handleRetryPublication = async () => {
    if (!activeIntent) return;
    setIsRetrying(true);
    try {
      if (activeIntent.id && !activeIntent.id.startsWith("pi_sim_")) {
        const res = await fetch(`/api/publish-intents/${activeIntent.id}/retry`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `retry-pub-${activeIntent.id}-${Date.now()}`,
          },
          credentials: "include",
          body: JSON.stringify({
            expectedRevision: activeIntent.revision,
            confirm: true,
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          showToast(errData.error?.message || errData.message || "Failed to retry publication", "error");
          setIsRetrying(false);
          return;
        }
      }
      setDeliveryState("in-progress");
      showToast("Publishing retry initiated in queue.");
      await loadPublishData();
    } catch {
      showToast("Network error while retrying publish", "error");
    } finally {
      setIsRetrying(false);
    }
  };

  const projectTitle = activeIntent?.projectTitle || (activeIntent ? `Project ${activeIntent.projectId}` : "Publishing Status");
  const igUsername = activeIntent?.instagramUsername || "not-connected";
  const publishProgressPct =
    activeIntent?.state === "published"
      ? 100
      : activeIntent?.state === "submitting"
        ? 85
        : activeIntent?.state === "processing"
          ? 55
          : activeIntent?.state === "claimed"
            ? 25
            : 0;

  return (
    <div className="min-h-screen bg-[#151A17] text-[#F2F0E8] flex flex-col antialiased selection:bg-[#91B89A] selection:text-[#151A17]">
      <AppNav activeTab="publishing" />

      {/* Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-4 right-4 z-50 px-4 py-3 rounded-lg text-xs font-medium shadow-2xl flex items-center gap-2 border ${
            toastMessage.kind === "error"
              ? "bg-[#3D2824] border-[#D97762] text-[#F48E78]"
              : "bg-[#18201a] border-[#91B89A]/40 text-[#91B89A]"
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">
            {toastMessage.kind === "error" ? "error" : "check_circle"}
          </span>
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* Main Container */}
      <main className="flex-1 max-w-5xl w-full mx-auto p-6 md:p-10 space-y-8">
        {/* Top Breadcrumb & Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#27332C]/60 pb-5">
          <div className="flex items-center gap-2 text-xs font-medium text-[#A6ADA4]">
            <Link href="/dashboard" className="hover:text-[#F2F0E8] transition-colors flex items-center gap-1">
              <span className="material-symbols-outlined text-[14px]">arrow_back</span>
              Projects
            </Link>
            <span className="text-[#27332C]">/</span>
            <span className="text-[#91B89A] font-semibold truncate max-w-xs">{projectTitle}</span>
            <span className="text-[#27332C]">/</span>
            <span className="text-[#F2F0E8]">Publishing status</span>
          </div>

          {/* Interactive State Preview Switcher (non-production ?simulator=true) */}
          {isSimulatorMode && (
          <div className="flex items-center gap-1.5 p-1 bg-[#181F1A] border border-[#27332C] rounded-lg text-[11px]">
            <span className="px-2 font-mono text-[#6D756C] uppercase tracking-wider text-[10px]">Preview:</span>
            {(["scheduled", "in-progress", "published", "failed", "cancelled"] as PublishingDeliveryState[]).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setDeliveryState(st)}
                className={`px-2.5 py-1 rounded capitalize transition-all ${
                  deliveryState === st
                    ? "bg-[#91B89A] text-[#151A17] font-semibold shadow-sm"
                    : "text-[#A6ADA4] hover:text-[#F2F0E8] hover:bg-[#242F29]"
                }`}
              >
                {st.replace("-", " ")}
              </button>
            ))}
          </div>
          )}
        </div>

        {/* Header Block */}
        <div>
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-[#181F1A] border border-[#27332C] text-[#91B89A] text-[11px] font-mono tracking-wider uppercase mb-3">
            <span className="w-1.5 h-1.5 rounded-full bg-[#91B89A] animate-pulse"></span>
            Reels Distribution Engine
          </div>
          <h1 className="text-2xl md:text-3xl font-semibold tracking-tight text-[#F2F0E8]">
            Publishing status
          </h1>
          <p className="text-sm text-[#A6ADA4] mt-1.5 max-w-2xl leading-relaxed">
            Track real-time distribution and lifecycle delivery states for your scheduled or completed Instagram Reels.
          </p>
        </div>

        {/* Project Card with Live Status */}
        <div className="bg-[#1E2621] border border-[#27332C] rounded-xl p-5 md:p-6 shadow-xl">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[#27332C]/70">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-lg bg-[#181F1A] border border-[#27332C] flex items-center justify-center text-[#91B89A] flex-shrink-0">
                <span className="material-symbols-outlined text-2xl">movie</span>
              </div>
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 className="text-lg font-semibold text-[#F2F0E8]">{projectTitle}</h2>
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-[#181F1A] border border-[#27332C] text-[#A6ADA4]">
                    9:16 Reel
                  </span>
                </div>
                <p className="text-xs text-[#A6ADA4] mt-1 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[14px] text-[#91B89A]">account_circle</span>
                  Target Account: <span className="text-[#F2F0E8] font-mono">@{igUsername}</span>
                </p>
              </div>
            </div>

            {/* Status Badges */}
            <div className="flex items-center gap-2 self-start md:self-auto">
              {deliveryState === "scheduled" && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[#2A3B30] text-[#91B89A] border border-[#91B89A]/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#91B89A]"></span>
                  Scheduled
                </span>
              )}
              {deliveryState === "in-progress" && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[#242F29] text-[#91B89A] border border-[#91B89A]/50">
                  <span className="material-symbols-outlined text-[14px] animate-spin">sync</span>
                  Publishing in progress
                </span>
              )}
              {deliveryState === "published" && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[#1F2A23] text-[#91B89A] border border-[#91B89A]/40">
                  <span className="material-symbols-outlined text-[14px]">verified</span>
                  Published
                </span>
              )}
              {deliveryState === "failed" && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[#3D2824] text-[#F48E78] border border-[#D97762]/40">
                  <span className="material-symbols-outlined text-[14px]">error</span>
                  Needs Attention
                </span>
              )}
              {deliveryState === "cancelled" && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[#181F1A] text-[#A6ADA4] border border-[#27332C]">
                  <span className="material-symbols-outlined text-[14px]">cancel</span>
                  Schedule Cancelled
                </span>
              )}
            </div>
          </div>

          {/* Dynamic State Section */}
          <div className="pt-6">
            {/* STATE 1: Scheduled */}
            {deliveryState === "scheduled" && (
              <div className="space-y-6">
                <div className="bg-[#181F1A] border border-[#27332C] rounded-lg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <span className="text-xs font-medium text-[#A6ADA4] uppercase tracking-wider">Scheduled Delivery Time</span>
                    <p className="text-base font-semibold text-[#F2F0E8] flex items-center gap-2">
                      <span className="material-symbols-outlined text-[18px] text-[#91B89A]">schedule</span>
                      {activeIntent?.dueAt
                        ? `${new Date(activeIntent.dueAt).toLocaleString()} (${activeIntent.scheduledTimezone || "UTC"})`
                        : "Scheduled time pending"}
                    </p>
                    <p className="text-xs text-[#6D756C]">Auto-dispatch initiates ~5 minutes prior to upload window</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCancelModal(true)}
                    className="px-4 py-2 rounded-lg bg-[#242F29] hover:bg-[#3D2824] text-[#A6ADA4] hover:text-[#F48E78] border border-[#27332C] hover:border-[#D97762]/40 text-xs font-medium transition-colors flex items-center gap-1.5 self-start sm:self-auto"
                  >
                    <span className="material-symbols-outlined text-[16px]">event_busy</span>
                    Cancel scheduled publication
                  </button>
                </div>
              </div>
            )}

            {/* STATE 2: In Progress */}
            {deliveryState === "in-progress" && (
              <div className="space-y-5">
                <div className="p-5 rounded-lg bg-[#181F1A] border border-[#91B89A]/30 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <span className="material-symbols-outlined text-[#91B89A] animate-spin">refresh</span>
                      <span className="text-sm font-semibold text-[#F2F0E8]">Submitting to Instagram Graph API…</span>
                    </div>
                    <span className="text-xs font-mono text-[#91B89A]">
                      {activeIntent?.state ? `${activeIntent.state} (${publishProgressPct}%)` : `${publishProgressPct}%`}
                    </span>
                  </div>
                  <div className="w-full bg-[#151A17] h-2 rounded-full overflow-hidden border border-[#27332C]">
                    <div
                      className="bg-[#91B89A] h-full rounded-full transition-all duration-300"
                      style={{ width: `${publishProgressPct}%` }}
                    ></div>
                  </div>
                  <p className="text-xs text-[#A6ADA4]">
                    Media container created and verified. Passing submission barrier to confirm live permalink.
                  </p>
                </div>
              </div>
            )}

            {/* STATE 3: Published */}
            {deliveryState === "published" && (
              <div className="space-y-5">
                <div className="p-5 rounded-lg bg-[#181F1A] border border-[#91B89A]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-[#91B89A] text-xs font-semibold uppercase tracking-wider">
                      <span className="material-symbols-outlined text-[16px]">check_circle</span>
                      Confirmed on Meta Graph API
                    </div>
                    <p className="text-base font-semibold text-[#F2F0E8]">Your Reel is live on Instagram</p>
                    <p className="text-xs text-[#A6ADA4]">
                      Published to @{igUsername}{activeIntent?.id ? ` · Intent ${activeIntent.id}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <a
                      href={activeIntent?.permalink || "https://www.instagram.com"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-4 py-2.5 rounded-lg bg-[#91B89A] hover:bg-[#A3CAA9] text-[#151A17] font-semibold text-xs transition-colors flex items-center gap-1.5 shadow-md"
                    >
                      <span className="material-symbols-outlined text-[16px]">open_in_new</span>
                      View Reel on Instagram
                    </a>
                  </div>
                </div>
              </div>
            )}

            {/* STATE 4: Failed / Needs Attention */}
            {deliveryState === "failed" && (
              <div className="space-y-5">
                <div className="p-5 rounded-lg bg-[#3D2824] border border-[#D97762]/50 space-y-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <span className="material-symbols-outlined text-[#F48E78] text-2xl mt-0.5">warning</span>
                      <div>
                        <h3 className="text-sm font-semibold text-[#F2F0E8]">We couldn&apos;t publish your Reel</h3>
                        <p className="text-xs text-[#F48E78] mt-1 leading-relaxed">
                          {activeIntent?.error || "Upstream Meta Graph API error during container creation."}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isRetrying}
                      onClick={handleRetryPublication}
                      className="px-4 py-2 rounded-lg bg-[#D97762] hover:bg-[#F48E78] text-[#151A17] font-semibold text-xs transition-colors flex items-center gap-1.5 flex-shrink-0 disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined text-[16px]">
                        {isRetrying ? "sync" : "replay"}
                      </span>
                      {isRetrying ? "Retrying…" : "Retry publishing"}
                    </button>
                  </div>
                  <div className="text-[11px] font-mono text-[#A6ADA4] pt-2 border-t border-[#D97762]/20 flex items-center justify-between">
                    <span>Safe Failure: Your video rendered asset and approval remain untouched.</span>
                    <Link href="/settings/integrations" className="text-[#F48E78] hover:underline">
                      Verify Instagram Token →
                    </Link>
                  </div>
                </div>
              </div>
            )}

            {/* STATE 5: Cancelled */}
            {deliveryState === "cancelled" && (
              <div className="p-5 rounded-lg bg-[#181F1A] border border-[#27332C] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-[#F2F0E8]">Scheduled publication was cancelled</h3>
                  <p className="text-xs text-[#A6ADA4] mt-0.5">
                    No post will be sent to Instagram. You can reschedule or publish manually at any time.
                  </p>
                </div>
                <Link
                  href={activeIntent?.projectId ? `/projects/${activeIntent.projectId}/export` : "/dashboard"}
                  className="px-4 py-2 rounded-lg bg-[#91B89A] hover:bg-[#A3CAA9] text-[#151A17] font-semibold text-xs transition-colors flex items-center gap-1.5 self-start sm:self-auto"
                >
                  <span className="material-symbols-outlined text-[16px]">calendar_add_on</span>
                  Reschedule Reel
                </Link>
              </div>
            )}
          </div>
        </div>

        {/* 5-Stage Lifecycle Distribution Timeline */}
        <div className="bg-[#1E2621] border border-[#27332C] rounded-xl p-5 md:p-6 shadow-xl space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-[#F2F0E8]">Lifecycle distribution timeline</h3>
            <p className="text-xs text-[#A6ADA4] mt-0.5">
              5-stage guaranteed delivery pipeline with immutable idempotency and duplicate protection.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 pt-2">
            {[
              {
                step: "1",
                label: "Scheduled",
                desc: "Due timestamp & slot claimed",
                icon: "event",
                completed: deliveryState !== "cancelled",
                active: deliveryState === "scheduled",
              },
              {
                step: "2",
                label: "Preparing Media",
                desc: "R2 media grant generated",
                icon: "lock_open",
                completed: ["in-progress", "published"].includes(deliveryState),
                active: false,
              },
              {
                step: "3",
                label: "Container",
                desc: "Meta container upload",
                icon: "cloud_upload",
                completed: deliveryState === "published",
                active: deliveryState === "in-progress",
              },
              {
                step: "4",
                label: "Submission Barrier",
                desc: "Outcome protection locked",
                icon: "shield",
                completed: deliveryState === "published",
                active: false,
              },
              {
                step: "5",
                label: "Published",
                desc: "Live Reel permalink",
                icon: "verified",
                completed: deliveryState === "published",
                active: false,
              },
            ].map((st) => (
              <div
                key={st.step}
                className={`p-3.5 rounded-lg border flex flex-col justify-between space-y-2 ${
                  st.active
                    ? "bg-[#242F29] border-[#91B89A] text-[#F2F0E8]"
                    : st.completed
                    ? "bg-[#181F1A] border-[#91B89A]/30 text-[#A6ADA4]"
                    : "bg-[#151A17] border-[#27332C] text-[#6D756C]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#151A17] border border-[#27332C]">
                    Stage {st.step}
                  </span>
                  <span
                    className={`material-symbols-outlined text-[16px] ${
                      st.active ? "text-[#91B89A] animate-pulse" : st.completed ? "text-[#91B89A]" : "text-[#6D756C]"
                    }`}
                  >
                    {st.completed ? "check" : st.icon}
                  </span>
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-[#F2F0E8]">{st.label}</h4>
                  <p className="text-[11px] text-[#A6ADA4] leading-tight mt-0.5">{st.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>

      {/* Cancel Confirmation Modal */}
      {showCancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
          <div className="bg-[#1E2621] border border-[#27332C] rounded-xl max-w-md w-full p-6 shadow-2xl space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-[#3D2824] border border-[#D97762]/40 flex items-center justify-center text-[#F48E78] flex-shrink-0">
                <span className="material-symbols-outlined text-xl">event_busy</span>
              </div>
              <div>
                <h3 className="text-base font-semibold text-[#F2F0E8]">Cancel scheduled publication?</h3>
                <p className="text-xs text-[#A6ADA4] mt-1.5 leading-relaxed">
                  This will cancel delivery of your scheduled Reel for &ldquo;{projectTitle}&rdquo;. You can reschedule or publish it manually at any time.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#27332C]">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="px-4 py-2 rounded-lg bg-[#181F1A] hover:bg-[#242F29] text-[#A6ADA4] hover:text-[#F2F0E8] border border-[#27332C] text-xs font-medium transition-colors"
              >
                Keep scheduled
              </button>
              <button
                type="button"
                disabled={isCancelling}
                onClick={handleCancelPublication}
                className="px-4 py-2 rounded-lg bg-[#D97762] hover:bg-[#F48E78] text-[#151A17] font-semibold text-xs transition-colors flex items-center gap-1.5 disabled:opacity-50"
              >
                {isCancelling ? "Cancelling…" : "Yes, cancel publication"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function PublishingStatusScreen() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#151A17] flex items-center justify-center text-xs text-[#A6ADA4]">Loading publishing status…</div>}>
      <PublishingStatusContent />
    </Suspense>
  );
}
