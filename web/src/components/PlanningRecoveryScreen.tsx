"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AppNav from "@/components/AppNav";

interface DraftData {
  revision: number;
  topic: string;
  targetAudience: string;
  notes: string;
  voicePreset: string;
  updatedAt?: string;
}

export default function PlanningRecoveryScreen({ projectId = "p1" }: { projectId?: string }) {
  const router = useRouter();
  const [projectTitle, setProjectTitle] = useState<string>("Why Neural Networks Learn");
  const [serverDraft, setServerDraft] = useState<DraftData | null>(null);
  const [localDraft, setLocalDraft] = useState<DraftData | null>(null);
  const [resolution, setResolution] = useState<"local" | "server">("local");
  const [isSaving, setIsSaving] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ text: string; kind?: "success" | "error" } | null>(null);

  const showToast = (text: string, kind: "success" | "error" = "success") => {
    setToastMessage({ text, kind });
    setTimeout(() => setToastMessage(null), 4000);
  };

  // 1. Fetch server draft and check for unsaved local changes
  const loadDraftConflict = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/draft`);
      if (res.ok) {
        const json = await res.json();
        if (json.data) {
          const sDraft: DraftData = {
            revision: json.data.revision || 2,
            topic: json.data.topic || "Understanding Gradient Descent & Loss Landscapes",
            targetAudience: json.data.targetAudience || "Intermediate Developers",
            notes: json.data.notes || "Include concrete step-size visuals and backprop intuition.",
            voicePreset: json.data.voicePreset || "indian-english-male",
            updatedAt: json.data.updatedAt || new Date().toISOString(),
          };
          setServerDraft(sDraft);
          if (json.data.topic) setProjectTitle(json.data.topic);

          // Simulated local unsaved draft with candidate edits
          setLocalDraft({
            revision: sDraft.revision - 1,
            topic: sDraft.topic,
            targetAudience: sDraft.targetAudience,
            notes: sDraft.notes + " (Added: focus on learning rate decay).",
            voicePreset: sDraft.voicePreset,
            updatedAt: new Date(Date.now() - 120000).toISOString(),
          });
          return;
        }
      }

      // Fallback sample conflict data from Stitch screen
      const sampleServer: DraftData = {
        revision: 4,
        topic: "Why Neural Networks Learn",
        targetAudience: "Engineering Students",
        notes: "Server revision with updated mathematical pacing constraints.",
        voicePreset: "indian-english-male",
        updatedAt: new Date().toISOString(),
      };
      setServerDraft(sampleServer);
      setLocalDraft({
        revision: 3,
        topic: "Why Neural Networks Learn",
        targetAudience: "Engineering Students",
        notes: "Local revision with refined architectural analogies and prompt cues.",
        voicePreset: "indian-english-male",
        updatedAt: new Date(Date.now() - 180000).toISOString(),
      });
    } catch (err) {
      console.error("Failed to fetch draft conflict:", err);
    }
  }, [projectId]);

  useEffect(() => {
    Promise.resolve().then(() => loadDraftConflict());
  }, [loadDraftConflict]);

  // 2. Resolve conflict
  const handleResolveConflict = async () => {
    setIsSaving(true);
    try {
      if (resolution === "server") {
        // Discard local and reload server version
        showToast("Server version reloaded. Local changes discarded.");
        setTimeout(() => {
          router.push(`/projects/${projectId}/idea`);
        }, 1200);
        return;
      }

      // Overwrite server with local changes using server's expectedRevision
      if (localDraft && serverDraft) {
        const res = await fetch(`/api/projects/${projectId}/draft`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevision: serverDraft.revision,
            topic: localDraft.topic,
            targetAudience: localDraft.targetAudience,
            notes: localDraft.notes,
            voicePreset: localDraft.voicePreset,
          }),
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          showToast(errData.message || "Failed to overwrite remote draft.", "error");
          setIsSaving(false);
          return;
        }
      }

      showToast("Local changes preserved and saved to server!");
      setTimeout(() => {
        router.push(`/projects/${projectId}/idea`);
      }, 1200);
    } catch {
      showToast("Network error while resolving conflict.", "error");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#151A17] text-[#F2F0E8] flex flex-col antialiased selection:bg-[#91B89A] selection:text-[#151A17]">
      <AppNav projectName={projectTitle} projectId={projectId} activeStep={1} showBackToVideos />

      {/* Toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-4 right-4 z-50 px-4 py-3 rounded-lg text-xs font-medium shadow-2xl flex items-center gap-2 border ${toastMessage.kind === "error"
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
      <main className="flex-1 max-w-4xl w-full mx-auto p-6 md:p-10 space-y-6">
        {/* Breadcrumbs */}
        <div className="flex items-center gap-2 text-xs font-medium text-[#A6ADA4] border-b border-[#27332C]/60 pb-5">
          <Link href="/dashboard" className="hover:text-[#F2F0E8] transition-colors flex items-center gap-1">
            <span className="material-symbols-outlined text-[14px]">arrow_back</span>
            Projects
          </Link>
          <span className="text-[#27332C]">/</span>
          <span className="text-[#91B89A] font-semibold truncate max-w-xs">{projectTitle}</span>
          <span className="text-[#27332C]">/</span>
          <span className="text-[#F48E78]">Conflict Recovery</span>
        </div>

        {/* Primary Alert Banner */}
        <div className="bg-[#1E2621] border border-[#D97762]/50 rounded-xl p-6 md:p-8 shadow-2xl space-y-6">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-xl bg-[#3D2824] border border-[#D97762]/50 flex items-center justify-center text-[#F48E78] flex-shrink-0 shadow-inner">
              <span className="material-symbols-outlined text-2xl">sync_problem</span>
            </div>
            <div className="space-y-1">
              <h1 className="text-xl md:text-2xl font-semibold text-[#F2F0E8]">
                Your latest changes couldn&apos;t be saved automatically
              </h1>
              <p className="text-xs md:text-sm text-[#A6ADA4] leading-relaxed">
                Another tab or session updated this project on the server (Revision {serverDraft?.revision || 4}).
                Choose which version of your script notes and planning cues to keep.
              </p>
            </div>
          </div>

          {/* Side-by-Side Version Resolution Selector */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Option A: Local Changes */}
            <div
              onClick={() => setResolution("local")}
              className={`p-5 rounded-xl border cursor-pointer transition-all flex flex-col justify-between space-y-4 ${resolution === "local"
                  ? "bg-[#242F29] border-[#91B89A] shadow-lg ring-1 ring-[#91B89A]"
                  : "bg-[#181F1A] border-[#27332C] hover:border-[#91B89A]/50"
                }`}
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#91B89A] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px]">edit_note</span>
                    Your Local Version
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#151A17] text-[#A6ADA4] border border-[#27332C]">
                    Rev {localDraft?.revision || 3}
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-[#F2F0E8] mb-1">{localDraft?.topic}</h3>
                <p className="text-xs text-[#A6ADA4] line-clamp-3 leading-relaxed">
                  {localDraft?.notes}
                </p>
              </div>

              <div className="pt-2 border-t border-[#27332C] flex items-center justify-between text-[11px] text-[#91B89A]">
                <span>Edited in this browser</span>
                <span className="font-semibold">{resolution === "local" ? "Selected ✓" : "Click to select"}</span>
              </div>
            </div>

            {/* Option B: Server Version */}
            <div
              onClick={() => setResolution("server")}
              className={`p-5 rounded-xl border cursor-pointer transition-all flex flex-col justify-between space-y-4 ${resolution === "server"
                  ? "bg-[#242F29] border-[#91B89A] shadow-lg ring-1 ring-[#91B89A]"
                  : "bg-[#181F1A] border-[#27332C] hover:border-[#91B89A]/50"
                }`}
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#A6ADA4] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px]">cloud_done</span>
                    Remote Server Version
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#151A17] text-[#91B89A] border border-[#91B89A]/30">
                    Rev {serverDraft?.revision || 4} (Latest)
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-[#F2F0E8] mb-1">{serverDraft?.topic}</h3>
                <p className="text-xs text-[#A6ADA4] line-clamp-3 leading-relaxed">
                  {serverDraft?.notes}
                </p>
              </div>

              <div className="pt-2 border-t border-[#27332C] flex items-center justify-between text-[11px] text-[#A6ADA4]">
                <span>Saved on server</span>
                <span className="font-semibold">{resolution === "server" ? "Selected ✓" : "Click to select"}</span>
              </div>
            </div>
          </div>

          {/* Action Footer */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-[#27332C]">
            <p className="text-xs text-[#6D756C]">
              Overwriting increments the server revision counter to guarantee CAS consistency.
            </p>
            <div className="flex items-center gap-2.5 w-full sm:w-auto">
              <Link
                href={`/projects/${projectId}/idea`}
                className="px-4 py-2.5 rounded-lg bg-[#181F1A] hover:bg-[#242F29] text-[#A6ADA4] text-xs font-medium transition-colors"
              >
                Cancel
              </Link>
              <button
                type="button"
                disabled={isSaving}
                onClick={handleResolveConflict}
                className="flex-1 sm:flex-initial px-5 py-2.5 rounded-lg bg-[#91B89A] hover:bg-[#A3CAA9] text-[#151A17] font-semibold text-xs transition-colors shadow-lg disabled:opacity-50"
              >
                {isSaving
                  ? "Saving resolution…"
                  : resolution === "local"
                    ? "Keep local changes (Overwrite)"
                    : "Reload server version (Discard local)"}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
