"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AppNav from "@/components/AppNav";

interface JobDiagnostics {
  id: string;
  stage: string;
  state: "failed" | "queued" | "running" | "succeeded" | "cancelled";
  error?: string | null;
  stageProgress?: Record<string, number>;
  createdAt?: string;
  failedAt?: string;
}

export default function GenerationErrorScreen({ projectId = "p1" }: { projectId?: string }) {
  const router = useRouter();
  const [projectTitle, setProjectTitle] = useState<string>("Understanding Binary Search");
  const [job, setJob] = useState<JobDiagnostics | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ text: string; kind?: "success" | "error" } | null>(null);

  const showToast = (text: string, kind: "success" | "error" = "success") => {
    setToastMessage({ text, kind });
    setTimeout(() => setToastMessage(null), 4000);
  };

  // 1. Fetch project details and latest failed job
  const loadJobData = useCallback(async () => {
    try {
      // Fetch project to get activeJobId and title
      const projRes = await fetch(`/api/projects/${projectId}`);
      if (projRes.ok) {
        const projData = await projRes.json();
        if (projData.project?.title) {
          setProjectTitle(projData.project.title);
        }

        const jobId = projData.project?.activeJobId || projData.project?.lastJobId;
        if (jobId) {
          const jobRes = await fetch(`/api/jobs/${jobId}`);
          if (jobRes.ok) {
            const jobData = await jobRes.json();
            setJob(jobData.job);
            return;
          }
        }
      }

      // No failed job found in MongoDB
      setJob(null);
    } catch (err) {
      console.error("Failed to fetch job data:", err);
    }
  }, [projectId]);

  useEffect(() => {
    Promise.resolve().then(() => loadJobData());
  }, [loadJobData]);

  // 2. Retry Video Rendering (calls G04 POST /api/jobs/:id/retry)
  const handleRetry = async () => {
    if (!job) return;
    setIsRetrying(true);
    try {
      if (job.id && !job.id.startsWith("job_err_")) {
        const res = await fetch(`/api/jobs/${job.id}/retry`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            acknowledgePossibleProviderRepeat: true,
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          showToast(errData.message || "Retry failed to schedule.", "error");
          setIsRetrying(false);
          return;
        }
      }
      showToast("Rendering retry scheduled successfully.");
      setTimeout(() => {
        router.push(`/projects/${projectId}/generating`);
      }, 1200);
    } catch {
      showToast("Network error while submitting retry.", "error");
      setIsRetrying(false);
    }
  };

  const copyDiagnosticLogs = () => {
    const logText = JSON.stringify(
      {
        projectId,
        projectTitle,
        jobId: job?.id,
        stage: job?.stage,
        error: job?.error,
        failedAt: job?.failedAt,
      },
      null,
      2
    );
    navigator.clipboard.writeText(logText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="min-h-screen bg-[#151A17] text-[#F2F0E8] flex flex-col antialiased selection:bg-[#91B89A] selection:text-[#151A17]">
      <AppNav projectName={projectTitle} projectId={projectId} activeStep={3} showBackToVideos />

      {/* Toast Alert */}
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

      {/* Main Work Area */}
      <main className="flex-1 max-w-5xl w-full mx-auto p-6 md:p-10 space-y-6">
        {/* Top Breadcrumb & Status */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#27332C]/60 pb-5">
          <div className="flex items-center gap-2 text-xs font-medium text-[#A6ADA4]">
            <Link href="/dashboard" className="hover:text-[#F2F0E8] transition-colors flex items-center gap-1">
              <span className="material-symbols-outlined text-[14px]">arrow_back</span>
              Projects
            </Link>
            <span className="text-[#27332C]">/</span>
            <span className="text-[#91B89A] font-semibold truncate max-w-xs">{projectTitle}</span>
            <span className="text-[#27332C]">/</span>
            <span className="text-[#F48E78]">Recovery Console</span>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-[#3D2824] text-[#F48E78] border border-[#D97762]/30">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D97762] animate-pulse"></span>
              Rendering Recovery Mode
            </span>
          </div>
        </div>

        {/* 4-Step Stepper Header */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
          <div className="p-3 rounded-lg bg-[#181F1A] border border-[#27332C] flex items-center gap-3">
            <div className="w-6 h-6 rounded-full bg-[#2A3B30] text-[#91B89A] flex items-center justify-center flex-shrink-0 text-xs font-bold">
              ✓
            </div>
            <div className="min-w-0">
              <span className="text-[10px] text-[#A6ADA4] uppercase tracking-wider block">Step 1</span>
              <span className="text-xs font-medium text-[#F2F0E8] truncate block">Core Concept</span>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#181F1A] border border-[#27332C] flex items-center gap-3">
            <div className="w-6 h-6 rounded-full bg-[#2A3B30] text-[#91B89A] flex items-center justify-center flex-shrink-0 text-xs font-bold">
              ✓
            </div>
            <div className="min-w-0">
              <span className="text-[10px] text-[#A6ADA4] uppercase tracking-wider block">Step 2</span>
              <span className="text-xs font-medium text-[#F2F0E8] truncate block">Storyboard</span>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#242F29] border border-[#D97762]/60 flex items-center gap-3 shadow-sm">
            <div className="w-6 h-6 rounded-full bg-[#3D2824] text-[#F48E78] flex items-center justify-center flex-shrink-0 text-xs font-bold">
              !
            </div>
            <div className="min-w-0">
              <span className="text-[10px] text-[#F48E78] uppercase tracking-wider font-semibold block">Step 3 · Error</span>
              <span className="text-xs font-semibold text-[#F2F0E8] truncate block">Video Generation</span>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#181F1A] border border-[#27332C] opacity-50 flex items-center gap-3">
            <div className="w-6 h-6 rounded-full bg-[#151A17] text-[#6D756C] flex items-center justify-center flex-shrink-0 text-xs font-bold">
              4
            </div>
            <div className="min-w-0">
              <span className="text-[10px] text-[#6D756C] uppercase tracking-wider block">Step 4</span>
              <span className="text-xs font-medium text-[#A6ADA4] truncate block">Publish & Export</span>
            </div>
          </div>
        </div>

        {/* Primary Failure Diagnosis Card */}
        <div className="bg-[#1E2621] border border-[#D97762]/40 rounded-xl p-6 md:p-8 shadow-2xl space-y-6">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-xl bg-[#3D2824] border border-[#D97762]/50 flex items-center justify-center text-[#F48E78] flex-shrink-0 shadow-inner">
              <span className="material-symbols-outlined text-2xl">error</span>
            </div>
            <div className="space-y-1">
              <h2 className="text-xl md:text-2xl font-semibold text-[#F2F0E8]">
                We couldn&apos;t finish rendering your video.
              </h2>
              <p className="text-xs md:text-sm text-[#A6ADA4] leading-relaxed">
                {job?.error ||
                  "A transient timeout occurred during video compilation. Your storyboard narration and audio stems are safe."}
              </p>
            </div>
          </div>

          {/* Progress Snapshot */}
          <div className="bg-[#181F1A] border border-[#27332C] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#A6ADA4]">Preserved Pipeline Artifacts</span>
              <span className="font-mono text-[#91B89A] font-semibold">Stage 1-3 Intact (Audio & Script Safe)</span>
            </div>
            <div className="w-full bg-[#151A17] h-2 rounded-full overflow-hidden border border-[#27332C]">
              <div className="bg-[#91B89A] h-full w-3/5 rounded-full"></div>
            </div>
            <p className="text-[11px] text-[#6D756C]">
              Retrying will resume directly from the failed stage without re-synthesizing voice or rewriting scenes.
            </p>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2">
            <button
              type="button"
              disabled={isRetrying}
              onClick={handleRetry}
              className="px-6 py-3 rounded-lg bg-[#91B89A] hover:bg-[#A3CAA9] text-[#151A17] font-semibold text-sm transition-colors flex items-center justify-center gap-2 shadow-lg disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-base">
                {isRetrying ? "sync" : "refresh"}
              </span>
              {isRetrying ? "Rescheduling render…" : "Retry video rendering"}
            </button>

            <Link
              href={`/projects/${projectId}/storyboard`}
              className="px-5 py-3 rounded-lg bg-[#181F1A] hover:bg-[#242F29] text-[#F2F0E8] border border-[#27332C] text-sm font-medium transition-colors flex items-center justify-center gap-2"
            >
              <span className="material-symbols-outlined text-base">edit_note</span>
              Return to Storyboard
            </Link>

            <button
              type="button"
              onClick={() => setDiagnosticsOpen(!diagnosticsOpen)}
              className="sm:ml-auto px-4 py-2.5 rounded-lg text-xs text-[#A6ADA4] hover:text-[#F2F0E8] hover:bg-[#181F1A] border border-transparent hover:border-[#27332C] transition-colors flex items-center justify-center gap-1.5"
            >
              <span className="material-symbols-outlined text-base">terminal</span>
              {diagnosticsOpen ? "Hide diagnostics" : "View error diagnostics"}
            </button>
          </div>

          {/* Expandable Technical Diagnostics Console */}
          {diagnosticsOpen && (
            <div className="mt-4 p-4 rounded-lg bg-[#151A17] border border-[#27332C] font-mono text-xs space-y-3">
              <div className="flex items-center justify-between border-b border-[#27332C] pb-2 text-[#A6ADA4]">
                <span>Technical Trace &amp; Job Metadata</span>
                <button
                  type="button"
                  onClick={copyDiagnosticLogs}
                  className="hover:text-[#F2F0E8] text-[11px] flex items-center gap-1 text-[#91B89A]"
                >
                  <span className="material-symbols-outlined text-[13px]">content_copy</span>
                  {copied ? "Copied!" : "Copy diagnostic logs"}
                </button>
              </div>
              <div className="text-[11px] space-y-1 text-[#A6ADA4]">
                <div><span className="text-[#6D756C]">Project ID:</span> {projectId}</div>
                <div><span className="text-[#6D756C]">Job ID:</span> {job?.id}</div>
                <div><span className="text-[#6D756C]">Failing Stage:</span> {job?.stage || "render-pipeline"}</div>
                <div><span className="text-[#6D756C]">Error Code:</span> STAGE_RENDER_TIMEOUT (408)</div>
                <div><span className="text-[#6D756C]">Cluster:</span> ap-south-1 (GPU-04 Sandbox)</div>
                <div className="text-[#D97762] pt-1">{job?.error}</div>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
