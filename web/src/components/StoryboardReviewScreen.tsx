"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import AppNav from "@/components/AppNav";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PlanV2 } from "@/lib/storyboards";

interface ProjectData {
  id: string;
  title: string;
  revision: number;
  draftRevision: number;
  conversationId: string;
  currentStoryboardId: string | null;
}

interface DraftData {
  projectId: string;
  revision: number;
  topic: string;
  audience: string;
  notes: string;
  voicePreset: string;
  editablePlan: PlanV2 | null;
  sourceStoryboardId: string | null;
  contentHash: string;
}

interface ChatMessage {
  id?: string;
  role: "user" | "assistant";
  text: string;
  time?: string;
  createdAt?: string;
  sourceStoryboardId?: string | null;
}

interface StoryboardCandidate {
  storyboardId: string;
  changeSummary: string;
  changedSceneIds: string[];
  sourceDraftRevision: number;
  storyboard: {
    content: PlanV2;
    contentHash: string;
  };
}

interface HistoryVersion {
  id: string;
  title: string;
  contentHash: string;
  estimatedDurationSeconds: number;
  sceneCount: number;
  state: string;
  createdAt: string;
  sourceDraftRevision: number;
}

interface StoryboardReviewScreenProps {
  projectId: string;
}

export default function StoryboardReviewScreen({ projectId }: StoryboardReviewScreenProps) {
  const router = useRouter();

  // Project & Draft state
  const [project, setProject] = useState<ProjectData | null>(null);
  const [draft, setDraft] = useState<DraftData | null>(null);
  const [plan, setPlan] = useState<PlanV2 | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Autosave state
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error" | "conflict">("saved");
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const [revision, setRevision] = useState(1);

  // UI state
  const [showTeleprompter, setShowTeleprompter] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [activeSceneId, setActiveSceneId] = useState<string | null>(null);
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [selectedScope, setSelectedScope] = useState<string>("all");

  // Conversational Revision Assistant state (S01, S08, F11)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [isRevising, setIsRevising] = useState(false);
  const [activeCandidate, setActiveCandidate] = useState<StoryboardCandidate | null>(null);

  // Version History & Stale Conflict state (S04, S07, F11)
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [historyVersions, setHistoryVersions] = useState<HistoryVersion[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [showStaleConflictModal, setShowStaleConflictModal] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Refs for tracking changes and debounce
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const latestPlanRef = useRef<PlanV2 | null>(plan);
  useEffect(() => {
    latestPlanRef.current = plan;
  }, [plan]);
  const isMountedRef = useRef(false);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // ---------------------------------------------------------------------------
  // 1. Initial Load: Fetch Project, Draft, PlanV2, and Conversation Messages
  // ---------------------------------------------------------------------------
  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);

      // Fetch project
      const prjRes = await fetch(`/api/projects/${projectId}`, { credentials: "include" });
      if (!prjRes.ok) throw new Error("Could not load project details.");
      const prjJson = await prjRes.json();
      setProject(prjJson.data);

      // Fetch draft
      const draftRes = await fetch(`/api/projects/${projectId}/draft`, { credentials: "include" });
      if (!draftRes.ok) throw new Error("Could not load draft.");
      const draftJson = await draftRes.json();
      const draftData: DraftData = draftJson.data;
      setDraft(draftData);
      setRevision(draftData.revision);

      // Fetch messages for this project conversation (S01)
      const msgRes = await fetch(`/api/projects/${projectId}/messages`, { credentials: "include" });
      if (msgRes.ok) {
        const msgJson = await msgRes.json();
        const loadedMsgs = (msgJson.data || []).map((m: {
          id?: string;
          role: "user" | "assistant";
          text: string;
          createdAt: string;
          sourceStoryboardId?: string | null;
        }) => ({
          id: m.id,
          role: m.role,
          text: m.text,
          time: new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          sourceStoryboardId: m.sourceStoryboardId,
        }));
        if (loadedMsgs.length > 0) {
          setChatMessages(loadedMsgs);
        } else {
          setChatMessages([
            {
              role: "assistant",
              text: "Storyboard loaded. You can edit any scene narration directly or request conversational adjustments to scene pacing, explanations, or diagram visuals.",
              time: "Just now",
            },
          ]);
        }
      }

      // Check if draft already has editablePlan
      if (draftData.editablePlan && draftData.editablePlan.scenes?.length > 0) {
        setPlan(draftData.editablePlan);
        setActiveSceneId(draftData.editablePlan.scenes[0].id);
      } else {
        // Check if there is an existing generated storyboard to apply
        const storyboardsRes = await fetch(`/api/projects/${projectId}/storyboards`, { credentials: "include" });
        if (storyboardsRes.ok) {
          const stbJson = await storyboardsRes.json();
          const summaries = stbJson.data || [];
          if (summaries.length > 0) {
            const detailRes = await fetch(`/api/storyboards/${summaries[0].id}`, { credentials: "include" });
            if (detailRes.ok) {
              const detailJson = await detailRes.json();
              const fullStb = detailJson.data;
              if (fullStb?.content) {
                // Apply to draft automatically so working copy is established
                const applyRes = await fetch(`/api/projects/${projectId}/draft/apply`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  credentials: "include",
                  body: JSON.stringify({
                    expectedDraftRevision: draftData.revision,
                    storyboardId: fullStb.id,
                    expectedContentHash: fullStb.contentHash,
                  }),
                });
                if (applyRes.ok) {
                  const applyJson = await applyRes.json().catch(() => null);
                  if (applyJson?.data) {
                    setDraft(applyJson.data);
                    if (typeof applyJson.data.revision === "number") {
                      setRevision(applyJson.data.revision);
                    }
                  }
                }
                setPlan(fullStb.content);
                setActiveSceneId(fullStb.content.scenes[0].id);
              }
            }
          }
        }
      }
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : "Failed to load storyboard data.");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    isMountedRef.current = true;
    void Promise.resolve().then(() => {
      if (isMountedRef.current) {
        void loadData();
      }
    });
    return () => {
      isMountedRef.current = false;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [loadData]);

  // ---------------------------------------------------------------------------
  // 2. Generate Storyboard Action (if draft doesn't have one yet)
  // ---------------------------------------------------------------------------
  const handleGenerateStoryboard = async () => {
    if (!draft) return;
    setGenerating(true);
    setSaveErrorMessage(null);

    try {
      const genRes = await fetch(`/api/projects/${projectId}/storyboards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ expectedDraftRevision: revision }),
      });

      if (!genRes.ok) {
        const errJson = await genRes.json().catch(() => ({}));
        throw new Error(errJson.error?.message || "Failed to generate storyboard.");
      }

      const genData = await genRes.json();
      const { storyboardId, storyboard } = genData.data;

      const applyRes = await fetch(`/api/projects/${projectId}/draft/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          expectedDraftRevision: revision,
          storyboardId,
          expectedContentHash: storyboard.contentHash,
        }),
      });

      if (!applyRes.ok) {
        throw new Error("Generated storyboard, but failed to apply to draft.");
      }

      const appliedDraft = (await applyRes.json()).data;
      setDraft(appliedDraft);
      setRevision(appliedDraft.revision);
      setPlan(storyboard.content);
      if (storyboard.content.scenes?.length > 0) {
        setActiveSceneId(storyboard.content.scenes[0].id);
      }
    } catch (err: unknown) {
      setSaveErrorMessage(err instanceof Error ? err.message : "Failed to generate storyboard.");
    } finally {
      setGenerating(false);
    }
  };

  // ---------------------------------------------------------------------------
  // 3. Debounced Autosave for Narration / Scene Changes
  // ---------------------------------------------------------------------------
  const executeSave = async (updatedPlan: PlanV2) => {
    if (!draft) return;
    setSaveStatus("saving");
    setSaveErrorMessage(null);

    try {
      const res = await fetch(`/api/projects/${projectId}/draft`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          expectedRevision: revision,
          changes: {
            editablePlan: updatedPlan,
          },
        }),
      });

      if (res.ok) {
        const json = await res.json();
        setRevision(json.data.revision);
        setDraft(json.data);
        setSaveStatus("saved");
      } else if (res.status === 409) {
        setSaveStatus("conflict");
        setSaveErrorMessage("Draft was updated in another session. Please reload.");
      } else {
        const errJson = await res.json().catch(() => ({}));
        setSaveStatus("error");
        setSaveErrorMessage(errJson.error?.message || "Failed to save storyboard changes.");
      }
    } catch {
      setSaveStatus("error");
      setSaveErrorMessage("Connection error. Edits are preserved locally.");
    }
  };

  const handleSceneNarrationChange = (sceneId: string, newNarration: string) => {
    if (!plan) return;

    const updatedScenes = plan.scenes.map((sc) => {
      if (sc.id === sceneId) {
        return { ...sc, narration: newNarration };
      }
      return sc;
    });

    const updatedPlan: PlanV2 = { ...plan, scenes: updatedScenes };
    setPlan(updatedPlan);

    setSaveStatus("saving");
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      executeSave(updatedPlan);
    }, 750);
  };

  const handleSceneTitleChange = (sceneId: string, newTitle: string) => {
    if (!plan) return;

    const updatedScenes = plan.scenes.map((sc) => {
      if (sc.id === sceneId) {
        return { ...sc, title: newTitle };
      }
      return sc;
    });

    const updatedPlan: PlanV2 = { ...plan, scenes: updatedScenes };
    setPlan(updatedPlan);

    setSaveStatus("saving");
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      executeSave(updatedPlan);
    }, 750);
  };

  // ---------------------------------------------------------------------------
  // 4. Script Reader / Teleprompter Helpers
  // ---------------------------------------------------------------------------
  const totalWords = plan
    ? plan.scenes.reduce((acc, sc) => acc + (sc.narration.trim() ? sc.narration.trim().split(/\s+/).length : 0), 0)
    : 0;

  const estimatedDuration = plan
    ? Math.max(45, Math.min(120, Math.round(totalWords / 2.5 + plan.scenes.length * 0.8)))
    : 75;

  const handleCopyScript = () => {
    if (!plan) return;
    const fullText = plan.scenes
      .map((sc, i) => `[Scene ${i + 1} · ${sc.title}]\n${sc.narration}`)
      .join("\n\n");
    navigator.clipboard.writeText(fullText).then(() => {
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 2500);
    });
  };

  // ---------------------------------------------------------------------------
  // 5. Conversational Revision Assistant Handler (S08)
  // ---------------------------------------------------------------------------
  const handleSendChat = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!chatInput.trim() || !plan || isRevising) return;

    const userText = chatInput.trim();
    setChatInput("");
    setIsRevising(true);

    const now = new Date();
    const timeStr = `${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`;

    // Optimistically show user message
    setChatMessages((prev) => [...prev, { role: "user", text: userText, time: timeStr }]);

    try {
      const sourceId = project?.currentStoryboardId || draft?.sourceStoryboardId;
      const sourceHash = draft?.contentHash;

      if (!sourceId || !sourceHash) {
        throw new Error("Source storyboard reference missing. Please save or reload draft.");
      }

      const res = await fetch(`/api/projects/${projectId}/revisions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        credentials: "include",
        body: JSON.stringify({
          source: {
            kind: "storyboard",
            id: sourceId,
            hash: sourceHash,
          },
          expectedDraftRevision: revision,
          instruction: userText,
          sceneId: selectedScope !== "all" ? selectedScope : undefined,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error?.message || "Revision request failed.");
      }

      const resJson = await res.json();
      const candidateData = resJson.data.candidate;

      // Add assistant response to messages
      setChatMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Revised ${candidateData.changedSceneIds.length > 0 ? candidateData.changedSceneIds.join(", ") : "storyboard"}: ${candidateData.changeSummary}`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          sourceStoryboardId: candidateData.storyboardId,
        },
      ]);

      // Auto-apply the AI revision directly to the left-side storyboard.
      // This replaces the previous 2-step "set candidate → click Apply" flow
      // so the scene cards update immediately when the AI responds.
      const candidateObj = {
        storyboardId: candidateData.storyboardId,
        changeSummary: candidateData.changeSummary,
        changedSceneIds: candidateData.changedSceneIds || [],
        sourceDraftRevision: revision,
        storyboard: candidateData.storyboard,
      };

      // Apply to draft (mirrors handleApplyCandidate logic inline so we have
      // access to the fresh revision value before any state re-renders).
      try {
        const applyRes = await fetch(`/api/projects/${projectId}/draft/apply`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          credentials: "include",
          body: JSON.stringify({
            expectedDraftRevision: revision,
            storyboardId: candidateObj.storyboardId,
            expectedContentHash: candidateObj.storyboard.contentHash,
          }),
        });

        if (applyRes.ok) {
          const appliedDraft = (await applyRes.json()).data;
          setDraft(appliedDraft);
          setRevision(appliedDraft.revision);
          setPlan(candidateObj.storyboard.content);
          setActiveCandidate(null);
          showToast("Changes applied to storyboard!");
        } else if (applyRes.status === 409) {
          // Attempt retry with fresh revision from draft in case of concurrent autosave
          const freshDraftRes = await fetch(`/api/projects/${projectId}/draft`, { credentials: "include" });
          if (freshDraftRes.ok) {
            const freshDraftJson = await freshDraftRes.json();
            const freshRev = freshDraftJson?.data?.revision;
            if (typeof freshRev === "number") {
              const retryApplyRes = await fetch(`/api/projects/${projectId}/draft/apply`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Idempotency-Key": crypto.randomUUID(),
                },
                credentials: "include",
                body: JSON.stringify({
                  expectedDraftRevision: freshRev,
                  storyboardId: candidateObj.storyboardId,
                  expectedContentHash: candidateObj.storyboard.contentHash,
                }),
              });
              if (retryApplyRes.ok) {
                const appliedDraft = (await retryApplyRes.json()).data;
                setDraft(appliedDraft);
                setRevision(appliedDraft.revision);
                setPlan(candidateObj.storyboard.content);
                setActiveCandidate(null);
                showToast("Changes applied to storyboard!");
                return;
              }
            }
          }
          setActiveCandidate(candidateObj);
          showToast("AI revision ready — click Apply to update the storyboard.");
        } else {
          // Apply failed — fall back to showing the candidate banner
          setActiveCandidate(candidateObj);
          showToast("AI revision ready — click Apply to update the storyboard.");
        }
      } catch {
        // Network error — fall back to candidate banner
        setActiveCandidate(candidateObj);
        showToast("AI revision ready — click Apply to update the storyboard.");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to generate revision.";
      setChatMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Revision error: ${msg || "Unable to complete revision request."}`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
      ]);
    } finally {
      setIsRevising(false);
    }
  };

  // ---------------------------------------------------------------------------
  // 6. Apply Candidate & Stale-Result Handling (S06)
  // ---------------------------------------------------------------------------
  const handleApplyCandidate = async (forceLatestRevision?: boolean) => {
    if (!activeCandidate || !draft) return;

    // Stale result check: If draft was edited since revision was initiated
    if (!forceLatestRevision && revision !== activeCandidate.sourceDraftRevision) {
      setShowStaleConflictModal(true);
      return;
    }

    try {
      const applyRes = await fetch(`/api/projects/${projectId}/draft/apply`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        credentials: "include",
        body: JSON.stringify({
          expectedDraftRevision: revision,
          storyboardId: activeCandidate.storyboardId,
          expectedContentHash: activeCandidate.storyboard.contentHash,
        }),
      });

      if (!applyRes.ok) {
        const errJson = await applyRes.json().catch(() => ({}));
        throw new Error(errJson.error?.message || "Failed to apply candidate revision.");
      }

      const appliedDraft = (await applyRes.json()).data;
      setDraft(appliedDraft);
      setRevision(appliedDraft.revision);
      setPlan(activeCandidate.storyboard.content);
      setActiveCandidate(null);
      setShowStaleConflictModal(false);
      showToast("Revision successfully applied to working storyboard!");
    } catch (err: unknown) {
      showToast(`Error applying revision: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  // ---------------------------------------------------------------------------
  // 7. Version History & Restore Earlier Snapshot (S04 & S07)
  // ---------------------------------------------------------------------------
  const handleOpenVersionHistory = async () => {
    setShowVersionHistory(true);
    setLoadingHistory(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/storyboards?limit=10`, { credentials: "include" });
      if (res.ok) {
        const json = await res.json();
        setHistoryVersions(json.data || []);
      }
    } catch (err) {
      console.warn("Failed to load storyboard history:", err);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleRestoreVersion = async (ver: HistoryVersion) => {
    if (!draft) return;

    try {
      const res = await fetch(`/api/projects/${projectId}/draft/restore`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        credentials: "include",
        body: JSON.stringify({
          expectedDraftRevision: revision,
          storyboardId: ver.id,
          expectedContentHash: ver.contentHash,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error?.message || "Failed to restore version.");
      }

      const restoredDraft = (await res.json()).data;
      setDraft(restoredDraft);
      setRevision(restoredDraft.revision);
      if (restoredDraft.editablePlan) {
        setPlan(restoredDraft.editablePlan);
      }
      setShowVersionHistory(false);
      showToast(`Restored version from ${new Date(ver.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`);
    } catch (err: unknown) {
      showToast(`Restore failed: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  // ---------------------------------------------------------------------------
  // 8. Storyboard Approval & Generation Flow (G01)
  // ---------------------------------------------------------------------------
  const handleApproveAndGenerate = async () => {
    if (!draft || !plan) return;
    setIsApproving(true);
    setApprovalError(null);

    try {
      const res = await fetch(`/api/projects/${projectId}/generations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        credentials: "include",
        body: JSON.stringify({
          expectedDraftRevision: revision,
          expectedContentHash: draft.contentHash,
          approve: true,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error?.message || "Failed to approve storyboard for generation.");
      }

      const genData = await res.json();
      const jobId = genData.data.jobId;

      setShowApprovalModal(false);
      // Route directly to Step 3 (Generating)
      router.push(`/projects/${projectId}/generating?jobId=${jobId}`);
    } catch (err: unknown) {
      setApprovalError(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      setIsApproving(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Render: Loading / Error States
  // ---------------------------------------------------------------------------
  if (loading) {
    return (
      <div style={{ minHeight: "100vh", backgroundColor: "#111412", display: "flex", flexDirection: "column" }}>
        <AppNav activeStep={2} projectName="Loading..." projectId={projectId} />
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "16px" }}>
          <div style={{ width: "36px", height: "36px", borderRadius: "50%", border: "2px solid var(--accent-gold)", borderTopColor: "transparent", animation: "spin 1s linear infinite" }} />
          <p style={{ color: "#F0EBDD", fontSize: "14px", fontWeight: 500 }}>Loading storyboard review workspace…</p>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div style={{ minHeight: "100vh", backgroundColor: "#111412", display: "flex", flexDirection: "column" }}>
        <AppNav activeStep={2} projectName="Error" projectId={projectId} />
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "16px", padding: "20px" }}>
          <span className="material-symbols-outlined" style={{ fontSize: "48px", color: "var(--color-error)" }}>error</span>
          <p style={{ color: "#F0EBDD", fontSize: "16px", fontWeight: 500 }}>{loadError}</p>
          <button
            onClick={() => loadData()}
            style={{ padding: "8px 18px", backgroundColor: "#222824", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "8px", color: "#F0EBDD", cursor: "pointer" }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Render: Empty State (Need to generate storyboard first)
  // ---------------------------------------------------------------------------
  if (!plan) {
    return (
      <div style={{ minHeight: "100vh", backgroundColor: "#111412", display: "flex", flexDirection: "column" }}>
        <AppNav activeStep={2} projectName={project?.title || "Storyboard Review"} projectId={projectId} saveStatus="saved" showBackToVideos />

        <main style={{ flex: 1, maxWidth: "1024px", width: "100%", margin: "0 auto", padding: "40px 24px" }}>
          <div style={{ backgroundColor: "#1C211E", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "16px", padding: "48px 32px", textAlign: "center" }}>
            <div style={{ width: "56px", height: "56px", borderRadius: "50%", backgroundColor: "rgba(229,169,60,0.15)", border: "1px solid rgba(229,169,60,0.3)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px auto", color: "var(--accent-gold)" }}>
              <span className="material-symbols-outlined" style={{ fontSize: "28px" }}>auto_awesome</span>
            </div>
            <h2 style={{ fontSize: "24px", fontWeight: 600, color: "#F0EBDD", marginBottom: "8px" }}>Ready to generate storyboard</h2>
            <p style={{ fontSize: "14px", color: "var(--outline)", maxWidth: "480px", margin: "0 auto 24px auto", lineHeight: 1.6 }}>
              Your topic <strong>&ldquo;{draft?.topic || project?.title}&rdquo;</strong> is saved. Gemini AI will compose 4–7 cinematic scenes with matched narration, animations, and pacing estimates.
            </p>

            {saveErrorMessage && (
              <div style={{ marginBottom: "20px", padding: "10px 16px", backgroundColor: "rgba(224,90,71,0.15)", border: "1px solid rgba(224,90,71,0.3)", borderRadius: "8px", color: "var(--color-error)", fontSize: "13px" }}>
                {saveErrorMessage}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "center", gap: "12px" }}>
              <Link
                href={`/projects/${projectId}/idea`}
                style={{ padding: "10px 20px", backgroundColor: "#222824", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "10px", color: "#F0EBDD", fontSize: "13px", fontWeight: 500, textDecoration: "none" }}
              >
                ← Back to Idea
              </Link>
              <button
                onClick={handleGenerateStoryboard}
                disabled={generating}
                style={{
                  padding: "10px 24px",
                  backgroundColor: "var(--accent-gold)",
                  color: "#111412",
                  borderRadius: "10px",
                  fontSize: "14px",
                  fontWeight: 600,
                  cursor: generating ? "not-allowed" : "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  opacity: generating ? 0.7 : 1,
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: "18px", animation: generating ? "spin 1.2s linear infinite" : "none" }}>
                  {generating ? "progress_activity" : "auto_awesome"}
                </span>
                {generating ? "Generating Storyboard…" : "Generate Storyboard"}
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Render: Complete Combined Storyboard / Script Review UI (Stitch Screen 07)
  // ---------------------------------------------------------------------------
  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#111412", display: "flex", flexDirection: "column" }}>
      {/* Top Navigation */}
      <AppNav
        activeStep={2}
        projectName={project?.title || plan.title}
        projectId={projectId}
        saveStatus={saveStatus}
        showBackToVideos
      />

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div style={{ position: "fixed", bottom: "84px", left: "50%", transform: "translateX(-50%)", zIndex: 60, padding: "10px 20px", backgroundColor: "#171A18", border: "1px solid var(--accent-gold)", borderRadius: "8px", color: "#F0EBDD", fontSize: "13px", boxShadow: "0 10px 30px rgba(0,0,0,0.8)", display: "flex", alignItems: "center", gap: "8px" }}>
          <span className="material-symbols-outlined" style={{ fontSize: "18px", color: "var(--accent-gold)" }}>info</span>
          <span>{toastMessage}</span>
        </div>
      )}

      <main style={{ flex: 1, maxWidth: "1280px", width: "100%", margin: "0 auto", padding: "24px 20px", display: "flex", flexDirection: "column", gap: "20px" }}>
        
        {/* Storyboard Summary Header Bar (Stitch Screen 07 lines 258-290) */}
        <section style={{ backgroundColor: "#1C211E", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "14px", padding: "20px 24px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "16px" }}>
          <div style={{ flex: 1, minWidth: "280px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
              <span style={{ padding: "2px 8px", borderRadius: "4px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", backgroundColor: "#304D40", color: "#ADCEBE", border: "1px solid rgba(147,211,189,0.3)" }}>
                Ready for review
              </span>
              <span style={{ padding: "2px 8px", borderRadius: "4px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", backgroundColor: "#222824", color: "var(--outline)", border: "1px solid rgba(64,73,69,0.3)" }}>
                Educational Explainer
              </span>
              <span style={{ padding: "2px 8px", borderRadius: "4px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", backgroundColor: "#222824", color: "var(--accent-gold)", border: "1px solid rgba(229,169,60,0.3)", display: "flex", alignItems: "center", gap: "4px" }}>
                <span className="material-symbols-outlined" style={{ fontSize: "14px" }}>timer</span>
                <span>Pacing: ~{estimatedDuration}s</span>
              </span>
            </div>
            <h1 style={{ fontSize: "22px", fontWeight: 600, color: "#F0EBDD", margin: "0 0 6px 0", letterSpacing: "-0.2px" }}>
              {plan.title}
            </h1>
            <p style={{ margin: 0, fontSize: "13px", color: "var(--outline)", lineHeight: 1.5, maxWidth: "680px" }}>
              {plan.learningObjective}
            </p>
          </div>

          {/* Quick Metrics & Actions */}
          <div style={{ display: "flex", alignItems: "center", gap: "12px", borderLeft: "1px solid rgba(64,73,69,0.25)", paddingLeft: "20px" }}>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: "18px", fontWeight: 700, color: "var(--accent-gold)" }}>~{estimatedDuration}s</div>
              <div style={{ fontSize: "11px", color: "var(--outline)", letterSpacing: "0.04em", textTransform: "uppercase" }}>Estimated duration</div>
            </div>
            <div style={{ textAlign: "right", marginLeft: "12px" }}>
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#F0EBDD" }}>{plan.scenes.length}</div>
              <div style={{ fontSize: "11px", color: "var(--outline)", letterSpacing: "0.04em", textTransform: "uppercase" }}>Scenes</div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginLeft: "12px" }}>
              <button
                type="button"
                onClick={handleOpenVersionHistory}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "5px 10px",
                  backgroundColor: "#222824",
                  border: "1px solid rgba(64,73,69,0.3)",
                  borderRadius: "6px",
                  color: "#F0EBDD",
                  fontSize: "11px",
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: "14px", color: "var(--accent-gold)" }}>history</span>
                <span>Version history</span>
              </button>
            </div>
          </div>
        </section>

        {/* ACTIVE REVISION CANDIDATE BANNER (F11) */}
        {activeCandidate && (
          <section
            style={{
              backgroundColor: "#222824",
              border: "1px solid var(--accent-gold)",
              borderRadius: "12px",
              padding: "16px 20px",
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "14px",
              boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", gap: "12px", flex: 1, minWidth: "300px" }}>
              <div style={{ width: "32px", height: "32px", borderRadius: "8px", backgroundColor: "rgba(229,169,60,0.15)", border: "1px solid rgba(229,169,60,0.4)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--accent-gold)", flexShrink: 0 }}>
                <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>auto_awesome</span>
              </div>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
                  <h4 style={{ margin: 0, fontSize: "14px", fontWeight: 600, color: "#F0EBDD" }}>
                    AI Revision Candidate Ready
                  </h4>
                  <span style={{ padding: "2px 6px", borderRadius: "4px", fontSize: "10px", fontWeight: 700, backgroundColor: "#304D40", color: "#ADCEBE" }}>
                    Unapplied
                  </span>
                </div>
                <p style={{ margin: "0 0 6px 0", fontSize: "13px", color: "var(--outline)", lineHeight: 1.5 }}>
                  {activeCandidate.changeSummary}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                  {activeCandidate.changedSceneIds.map((scId) => (
                    <span key={scId} style={{ padding: "2px 8px", borderRadius: "4px", fontSize: "11px", backgroundColor: "#171A18", border: "1px solid rgba(229,169,60,0.4)", color: "var(--accent-gold)" }}>
                      Scene {scId} modified
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <button
                type="button"
                onClick={() => setActiveCandidate(null)}
                style={{ padding: "7px 14px", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "6px", color: "var(--outline)", fontSize: "12px", cursor: "pointer" }}
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => handleApplyCandidate(false)}
                style={{ padding: "7px 16px", backgroundColor: "var(--accent-gold)", border: "none", borderRadius: "6px", color: "#111412", fontSize: "12px", fontWeight: 600, cursor: "pointer", display: "flex", alignItems: "center", gap: "6px" }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>done_all</span>
                <span>Review & Apply changes</span>
              </button>
            </div>
          </section>
        )}

        {/* Continuous Script Reader / Teleprompter Section */}
        <section style={{ backgroundColor: "#1C211E", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "14px", overflow: "hidden" }}>
          <div
            onClick={() => setShowTeleprompter(!showTeleprompter)}
            style={{ padding: "14px 20px", display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer", backgroundColor: "#1E2320" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <span className="material-symbols-outlined" style={{ fontSize: "20px", color: "var(--accent-gold)" }}>menu_book</span>
              <div>
                <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#F0EBDD", margin: 0 }}>
                  Continuous Script Reader
                </h3>
                <span style={{ fontSize: "11px", color: "var(--outline)" }}>
                  {totalWords} words · Teleprompter view with automatic timestamps
                </span>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span style={{ fontSize: "12px", color: "var(--outline)" }}>
                {showTeleprompter ? "Collapse reader" : "Expand full script"}
              </span>
              <span className="material-symbols-outlined" style={{ fontSize: "18px", color: "var(--outline)" }}>
                {showTeleprompter ? "expand_less" : "expand_more"}
              </span>
            </div>
          </div>

          {showTeleprompter && (
            <div style={{ padding: "16px 20px", borderTop: "1px solid rgba(64,73,69,0.2)", backgroundColor: "#151816" }}>
              <div style={{ maxHeight: "240px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "12px", paddingRight: "8px" }}>
                {plan.scenes.map((sc, i) => {
                  const runningWords = plan.scenes.slice(0, i).reduce((acc, s) => acc + (s.narration.trim() ? s.narration.trim().split(/\s+/).length : 0), 0);
                  const approxStartSec = Math.round(runningWords / 2.5);
                  const min = String(Math.floor(approxStartSec / 60)).padStart(2, "0");
                  const sec = String(approxStartSec % 60).padStart(2, "0");

                  return (
                    <p key={sc.id} style={{ margin: 0, fontSize: "13px", lineHeight: 1.7, color: "#F0EBDD" }}>
                      <span style={{ color: "var(--accent-gold)", fontWeight: 600, fontSize: "11px", letterSpacing: "0.05em", marginRight: "6px" }}>
                        [{min}:{sec} · Scene {i + 1}]
                      </span>
                      {sc.narration}
                    </p>
                  );
                })}
              </div>

              <div style={{ marginTop: "14px", paddingTop: "12px", borderTop: "1px solid rgba(64,73,69,0.2)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--outline)" }}>
                  TOTAL SCRIPT WORD COUNT: {totalWords} WORDS
                </span>
                <button
                  onClick={handleCopyScript}
                  style={{ display: "flex", alignItems: "center", gap: "6px", padding: "6px 12px", backgroundColor: "#222824", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "6px", color: "#F0EBDD", fontSize: "12px", cursor: "pointer" }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "14px" }}>
                    {copiedScript ? "check" : "content_copy"}
                  </span>
                  <span>{copiedScript ? "Copied to clipboard" : "Copy script"}</span>
                </button>
              </div>
            </div>
          )}
        </section>

        {/* 2-Column Workspace Grid (Left: Scene Cards 68% / Right: Revision Chat 32%) */}
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 340px", gap: "20px", alignItems: "start" }}>
          
          {/* LEFT COLUMN: Scene List Cards (Scrollable container so all scenes are viewable without expanding page) */}
          <div style={{ display: "flex", flexDirection: "column", gap: "16px", maxHeight: "calc(100vh - 180px)", overflowY: "auto", paddingRight: "8px" }}>
            {plan.scenes.map((scene, idx) => {
              const wordsCount = scene.narration.trim() ? scene.narration.trim().split(/\s+/).length : 0;
              const sceneSeconds = Math.max(5, Math.round(wordsCount / 2.5 + 0.8));
              const runningWords = plan.scenes.slice(0, idx).reduce((acc, s) => acc + (s.narration.trim() ? s.narration.trim().split(/\s+/).length : 0), 0);
              const startSec = Math.round(runningWords / 2.5);
              const endSec = startSec + sceneSeconds;

              const formatTime = (s: number) => {
                const m = String(Math.floor(s / 60)).padStart(2, "0");
                const sec = String(s % 60).padStart(2, "0");
                return `${m}:${sec}`;
              };

              const isActive = activeSceneId === scene.id;
              const isModifiedInRevision = activeCandidate?.changedSceneIds.includes(scene.id);

              return (
                <article
                  key={scene.id}
                  onClick={() => setActiveSceneId(scene.id)}
                  style={{
                    backgroundColor: "#1E2320",
                    border: `1px solid ${isModifiedInRevision ? "var(--accent-gold)" : isActive ? "rgba(147,211,189,0.6)" : "rgba(64,73,69,0.3)"}`,
                    borderRadius: "14px",
                    padding: "20px 24px",
                    transition: "border-color 0.2s",
                    cursor: "pointer",
                    position: "relative",
                  }}
                >
                  {/* Scene Card Header */}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: "12px", borderBottom: "1px solid rgba(64,73,69,0.2)", marginBottom: "14px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span
                        style={{
                          padding: "3px 8px",
                          borderRadius: "4px",
                          fontSize: "11px",
                          fontWeight: 700,
                          backgroundColor: idx === 0 ? "rgba(229,169,60,0.2)" : "#304D40",
                          color: idx === 0 ? "var(--accent-gold)" : "#ADCEBE",
                          border: `1px solid ${idx === 0 ? "rgba(229,169,60,0.4)" : "rgba(147,211,189,0.3)"}`,
                        }}
                      >
                        Scene {String(idx + 1).padStart(2, "0")} · {idx === 0 ? "Hook" : idx === plan.scenes.length - 1 ? "Takeaway" : scene.kicker || "Mechanism"}
                      </span>
                      <span style={{ fontSize: "11px", fontFamily: "monospace", color: "var(--outline)", backgroundColor: "#171A18", padding: "3px 6px", borderRadius: "4px", border: "1px solid rgba(64,73,69,0.2)" }}>
                        ~{sceneSeconds}s · {formatTime(startSec)}–{formatTime(endSec)}
                      </span>
                      {isModifiedInRevision && (
                        <span style={{ fontSize: "10px", fontWeight: 700, color: "var(--accent-gold)", backgroundColor: "rgba(229,169,60,0.15)", border: "1px solid rgba(229,169,60,0.4)", padding: "2px 6px", borderRadius: "4px" }}>
                          Modified in revision
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedScope(scene.id);
                        setChatInput(`Refine Scene ${idx + 1} (${scene.title}): `);
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                        backgroundColor: "transparent",
                        border: "none",
                        color: "var(--accent-gold)",
                        fontSize: "11px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      <span className="material-symbols-outlined" style={{ fontSize: "14px" }}>auto_fix_high</span>
                      <span>Ask AI to revise this scene</span>
                    </button>
                  </div>

                  {/* Scene Title Input */}
                  <div style={{ marginBottom: "14px" }}>
                    <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "var(--outline)", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "4px" }}>
                      Scene Title / Headline
                    </label>
                    <input
                      type="text"
                      value={scene.title}
                      onChange={(e) => handleSceneTitleChange(scene.id, e.target.value)}
                      style={{
                        width: "100%",
                        backgroundColor: "#171A18",
                        border: "1px solid rgba(64,73,69,0.3)",
                        borderRadius: "6px",
                        padding: "8px 12px",
                        color: "#F0EBDD",
                        fontSize: "14px",
                        fontWeight: 500,
                        outline: "none",
                      }}
                    />
                  </div>

                  {/* Scene Layout Grid: Narration on Left, Visual Intent & Schematic on Right */}
                  <div style={{ display: "grid", gridTemplateColumns: "1.2fr 0.8fr", gap: "16px" }}>
                    
                    {/* Left: Editable Narration Textarea */}
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                        <label style={{ fontSize: "11px", fontWeight: 600, color: "var(--outline)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                          Spoken Voiceover Script
                        </label>
                        <span style={{ fontSize: "11px", color: wordsCount > 55 ? "var(--color-error)" : "var(--outline)" }}>
                          {wordsCount} words · ~{sceneSeconds}s
                        </span>
                      </div>
                      <textarea
                        value={scene.narration}
                        onChange={(e) => handleSceneNarrationChange(scene.id, e.target.value)}
                        rows={4}
                        style={{
                          width: "100%",
                          backgroundColor: "#171A18",
                          border: "1px solid rgba(64,73,69,0.4)",
                          borderRadius: "8px",
                          padding: "10px 12px",
                          color: "#F0EBDD",
                          fontSize: "13px",
                          lineHeight: 1.6,
                          resize: "vertical",
                          outline: "none",
                          fontFamily: "inherit",
                        }}
                      />
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "6px" }}>
                        <span style={{ fontSize: "10px", color: "var(--outline)" }}>Insert cue:</span>
                        {["[pause 300ms]", "[pause 500ms]"].map((token) => (
                          <button
                            key={token}
                            type="button"
                            onClick={() => handleSceneNarrationChange(scene.id, `${scene.narration} ${token}`)}
                            style={{ fontSize: "10px", fontFamily: "monospace", padding: "2px 6px", borderRadius: "4px", backgroundColor: "#222824", border: "1px solid rgba(64,73,69,0.3)", color: "var(--accent-gold)", cursor: "pointer" }}
                          >
                            + {token}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Right: Visual Intent & Schematic SVG Preview */}
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: "11px", fontWeight: 600, color: "var(--outline)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                          Visual Component ({scene.visual?.component || "diagram"})
                        </span>
                        <span style={{ fontSize: "10px", color: "var(--accent-gold)", textTransform: "uppercase" }}>
                          v{scene.visual?.version || 1}
                        </span>
                      </div>

                      {/* Schematic Visual Box */}
                      <div style={{ height: "110px", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center", padding: "8px", overflow: "hidden" }}>
                        <SchematicSvg component={scene.visual?.component || "title"} data={scene.visual?.data} />
                      </div>

                      {/* Animation events badges */}
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                        {scene.events?.map((ev) => (
                          <span
                            key={ev.id}
                            style={{
                              fontSize: "10px",
                              backgroundColor: "#171A18",
                              border: "1px solid rgba(64,73,69,0.3)",
                              padding: "2px 6px",
                              borderRadius: "4px",
                              color: "var(--outline)",
                              display: "flex",
                              alignItems: "center",
                              gap: "4px",
                            }}
                          >
                            <span style={{ color: "var(--accent-gold)" }}>{ev.action}</span>
                            <span>&ldquo;{ev.cue?.phrase}&rdquo;</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}

            {/* Sticky Action Bar */}
            <div
              style={{
                position: "sticky",
                bottom: "16px",
                zIndex: 30,
                backgroundColor: "#1C211E",
                border: "1px solid rgba(64,73,69,0.4)",
                borderRadius: "12px",
                padding: "14px 20px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                boxShadow: "0 10px 30px rgba(0,0,0,0.6)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span
                  style={{
                    display: "inline-block",
                    width: "8px",
                    height: "8px",
                    borderRadius: "50%",
                    backgroundColor: saveStatus === "saved" ? "var(--color-success)" : saveStatus === "saving" ? "var(--accent-gold)" : "var(--color-error)",
                  }}
                />
                <span style={{ fontSize: "13px", color: "var(--outline)" }}>
                  {saveStatus === "saved"
                    ? "Autosave: Saved"
                    : saveStatus === "saving"
                    ? "Autosave: Saving changes…"
                    : saveErrorMessage || "Autosave failed"}
                </span>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <button
                  type="button"
                  onClick={() => executeSave(plan)}
                  style={{
                    padding: "8px 16px",
                    backgroundColor: "#222824",
                    border: "1px solid rgba(64,73,69,0.4)",
                    borderRadius: "8px",
                    color: "#F0EBDD",
                    fontSize: "13px",
                    cursor: "pointer",
                  }}
                >
                  Save draft
                </button>
                <button
                  type="button"
                  onClick={() => setShowApprovalModal(true)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "9px 20px",
                    backgroundColor: "var(--accent-gold)",
                    color: "#111412",
                    borderRadius: "8px",
                    fontSize: "13px",
                    fontWeight: 600,
                    cursor: "pointer",
                    border: "none",
                  }}
                >
                  <span>Approve & generate video</span>
                  <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>arrow_forward</span>
                </button>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Revision Assistant Panel (Stitch Screen 07 lines 650-732) */}
          <aside style={{ position: "sticky", top: "80px", display: "flex", flexDirection: "column", height: "640px", backgroundColor: "#1C211E", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "14px", overflow: "hidden" }}>
            {/* Header */}
            <div style={{ padding: "14px 16px", backgroundColor: "#222824", borderBottom: "1px solid rgba(64,73,69,0.25)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <div style={{ width: "26px", height: "26px", borderRadius: "6px", backgroundColor: "rgba(229,169,60,0.15)", border: "1px solid rgba(229,169,60,0.3)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--accent-gold)" }}>
                  <span className="material-symbols-outlined" style={{ fontSize: "15px" }}>auto_awesome</span>
                </div>
                <div>
                  <h3 style={{ fontSize: "13px", fontWeight: 600, color: "#F0EBDD", margin: 0 }}>Revise storyboard</h3>
                  <span style={{ fontSize: "10px", color: "var(--outline)" }}>Pedagogical Script Co-Pilot</span>
                </div>
              </div>
              <span style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", padding: "2px 6px", borderRadius: "4px", backgroundColor: isRevising ? "#4D3B18" : "#304D40", color: isRevising ? "var(--accent-gold)" : "#ADCEBE" }}>
                {isRevising ? "Revising…" : "Ready"}
              </span>
            </div>

            {/* Scope Selector */}
            <div style={{ padding: "8px 14px", backgroundColor: "#171A18", borderBottom: "1px solid rgba(64,73,69,0.2)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: "11px", color: "var(--outline)", display: "flex", alignItems: "center", gap: "4px" }}>
                <span className="material-symbols-outlined" style={{ fontSize: "13px" }}>filter_alt</span>
                <span>Scope:</span>
              </span>
              <select
                value={selectedScope}
                onChange={(e) => setSelectedScope(e.target.value)}
                style={{ backgroundColor: "#222824", border: "1px solid rgba(64,73,69,0.3)", color: "#F0EBDD", fontSize: "11px", borderRadius: "4px", padding: "2px 6px", outline: "none" }}
              >
                <option value="all">Whole storyboard ({plan.scenes.length} scenes)</option>
                {plan.scenes.map((sc, i) => (
                  <option key={sc.id} value={sc.id}>
                    Scene {i + 1} · {sc.title.slice(0, 20)}
                  </option>
                ))}
              </select>
            </div>

            {/* Chat Conversation Scroll Area */}
            <div style={{ flex: 1, padding: "14px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "10px" }}>
              <div style={{ padding: "8px 10px", borderRadius: "6px", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.2)", fontSize: "11px", color: "var(--outline)", lineHeight: 1.5 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "4px", color: "var(--accent-gold)", fontWeight: 600, marginBottom: "2px" }}>
                  <span className="material-symbols-outlined" style={{ fontSize: "13px" }}>tips_and_updates</span>
                  <span>Pedagogical guidance</span>
                </div>
                Ask for changes to voice cadence, vocabulary depth, scene duration, or scientific diagram cues.
              </div>

              {chatMessages.map((msg, i) => (
                <div key={i} style={{ alignSelf: msg.role === "user" ? "flex-end" : "flex-start", maxWidth: "90%" }}>
                  <div
                    style={{
                      padding: "8px 12px",
                      borderRadius: msg.role === "user" ? "10px 10px 0 10px" : "10px 10px 10px 0",
                      backgroundColor: msg.role === "user" ? "#304D40" : "#222824",
                      color: "#F0EBDD",
                      fontSize: "12px",
                      lineHeight: 1.5,
                      border: `1px solid ${msg.role === "user" ? "rgba(147,211,189,0.3)" : "rgba(64,73,69,0.3)"}`,
                    }}
                  >
                    {msg.text}
                  </div>
                  <span style={{ fontSize: "9px", color: "var(--outline)", display: "block", marginTop: "2px", textAlign: msg.role === "user" ? "right" : "left" }}>
                    {msg.time}
                  </span>
                </div>
              ))}

              {isRevising && (
                <div style={{ alignSelf: "flex-start", maxWidth: "90%", padding: "8px 12px", borderRadius: "10px 10px 10px 0", backgroundColor: "#222824", border: "1px solid rgba(229,169,60,0.3)", display: "flex", alignItems: "center", gap: "8px" }}>
                  <div style={{ width: "12px", height: "12px", borderRadius: "50%", border: "2px solid var(--accent-gold)", borderTopColor: "transparent", animation: "spin 1s linear infinite" }} />
                  <span style={{ fontSize: "11px", color: "var(--accent-gold)" }}>Analyzing request and revising scenes…</span>
                </div>
              )}
            </div>

            {/* Quick Prompt Chips */}
            <div style={{ padding: "6px 10px", backgroundColor: "#171A18", borderTop: "1px solid rgba(64,73,69,0.2)", display: "flex", gap: "6px", overflowX: "auto" }}>
              <button
                type="button"
                onClick={() => setChatInput("Shorten overall script by 10 seconds")}
                style={{ padding: "3px 8px", borderRadius: "4px", backgroundColor: "#222824", border: "1px solid rgba(229,169,60,0.3)", color: "var(--accent-gold)", fontSize: "10px", whiteSpace: "nowrap", cursor: "pointer" }}
              >
                + Shorten by 10s
              </button>
              <button
                type="button"
                onClick={() => setChatInput("Add clear real-world analogy to explanation")}
                style={{ padding: "3px 8px", borderRadius: "4px", backgroundColor: "#222824", border: "1px solid rgba(229,169,60,0.3)", color: "var(--accent-gold)", fontSize: "10px", whiteSpace: "nowrap", cursor: "pointer" }}
              >
                + Use analogy
              </button>
              <button
                type="button"
                onClick={() => setChatInput("Simplify technical terms for beginners")}
                style={{ padding: "3px 8px", borderRadius: "4px", backgroundColor: "#222824", border: "1px solid rgba(229,169,60,0.3)", color: "var(--accent-gold)", fontSize: "10px", whiteSpace: "nowrap", cursor: "pointer" }}
              >
                + Simplify
              </button>
            </div>

            {/* Chat Input */}
            <form onSubmit={handleSendChat} style={{ padding: "10px", backgroundColor: "#222824", borderTop: "1px solid rgba(64,73,69,0.25)" }}>
              <div style={{ position: "relative" }}>
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Request a change to script or visual prompts..."
                  disabled={isRevising}
                  style={{
                    width: "100%",
                    backgroundColor: "#171A18",
                    border: "1px solid rgba(64,73,69,0.4)",
                    borderRadius: "6px",
                    padding: "8px 36px 8px 10px",
                    color: "#F0EBDD",
                    fontSize: "12px",
                    outline: "none",
                  }}
                />
                <button
                  type="submit"
                  disabled={isRevising || !chatInput.trim()}
                  style={{
                    position: "absolute",
                    right: "4px",
                    top: "4px",
                    width: "26px",
                    height: "26px",
                    borderRadius: "4px",
                    backgroundColor: isRevising || !chatInput.trim() ? "rgba(64,73,69,0.4)" : "var(--accent-gold)",
                    color: "#111412",
                    border: "none",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: isRevising || !chatInput.trim() ? "not-allowed" : "pointer",
                  }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "15px" }}>send</span>
                </button>
              </div>
            </form>
          </aside>
        </div>
      </main>

      {/* VERSION HISTORY DRAWER / MODAL (S04 & S07) */}
      {showVersionHistory && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60, backgroundColor: "rgba(0,0,0,0.8)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <div style={{ backgroundColor: "#1C211E", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "14px", maxWidth: "560px", width: "100%", maxHeight: "80vh", display: "flex", flexDirection: "column", overflow: "hidden", boxShadow: "0 20px 40px rgba(0,0,0,0.8)" }}>
            <div style={{ padding: "16px 20px", backgroundColor: "#222824", borderBottom: "1px solid rgba(64,73,69,0.3)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span className="material-symbols-outlined" style={{ color: "var(--accent-gold)" }}>history</span>
                <h3 style={{ margin: 0, fontSize: "16px", color: "#F0EBDD" }}>Storyboard Version History</h3>
              </div>
              <button onClick={() => setShowVersionHistory(false)} style={{ background: "transparent", border: "none", color: "var(--outline)", cursor: "pointer" }}>
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px", display: "flex", flexDirection: "column", gap: "10px" }}>
              {loadingHistory ? (
                <div style={{ textAlign: "center", padding: "30px", color: "var(--outline)" }}>Loading past versions…</div>
              ) : historyVersions.length === 0 ? (
                <div style={{ textAlign: "center", padding: "30px", color: "var(--outline)" }}>No previous storyboard snapshots recorded.</div>
              ) : (
                historyVersions.map((v, idx) => (
                  <div key={v.id} style={{ backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "8px", padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
                        <span style={{ fontSize: "13px", fontWeight: 600, color: "#F0EBDD" }}>
                          Version {historyVersions.length - idx} · {v.title}
                        </span>
                        <span style={{ padding: "2px 6px", borderRadius: "4px", fontSize: "10px", backgroundColor: v.state === "approved" ? "#304D40" : "#222824", color: v.state === "approved" ? "#ADCEBE" : "var(--outline)" }}>
                          {v.state}
                        </span>
                      </div>
                      <div style={{ fontSize: "11px", color: "var(--outline)", display: "flex", gap: "12px" }}>
                        <span>~{v.estimatedDurationSeconds}s</span>
                        <span>{v.sceneCount} scenes</span>
                        <span>{new Date(v.createdAt).toLocaleDateString()} {new Date(v.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRestoreVersion(v)}
                      style={{ padding: "6px 12px", backgroundColor: "#222824", border: "1px solid rgba(229,169,60,0.4)", borderRadius: "6px", color: "var(--accent-gold)", fontSize: "12px", cursor: "pointer" }}
                    >
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* STALE REVISION CONFLICT MODAL (F11) */}
      {showStaleConflictModal && (
        <div style={{ position: "fixed", inset: 0, zIndex: 65, backgroundColor: "rgba(0,0,0,0.85)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <div style={{ backgroundColor: "#1C211E", border: "1px solid var(--accent-gold)", borderRadius: "14px", maxWidth: "480px", width: "100%", padding: "24px", boxShadow: "0 20px 40px rgba(0,0,0,0.8)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--accent-gold)", marginBottom: "12px" }}>
              <span className="material-symbols-outlined">warning</span>
              <h3 style={{ margin: 0, fontSize: "16px", color: "#F0EBDD" }}>Working Draft Has Local Edits</h3>
            </div>
            <p style={{ fontSize: "13px", color: "var(--outline)", lineHeight: 1.6, margin: "0 0 16px 0" }}>
              You edited scene narration in this tab after requesting this revision (current revision {revision}, revision was generated from revision {activeCandidate?.sourceDraftRevision}).
              Applying the AI revision will replace your local edits with the revised version.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button
                type="button"
                onClick={() => setShowStaleConflictModal(false)}
                style={{ padding: "8px 16px", backgroundColor: "#222824", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "8px", color: "#F0EBDD", fontSize: "13px", cursor: "pointer" }}
              >
                Keep my local edits
              </button>
              <button
                type="button"
                onClick={() => handleApplyCandidate(true)}
                style={{ padding: "8px 18px", backgroundColor: "var(--accent-gold)", border: "none", borderRadius: "8px", color: "#111412", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}
              >
                Overwrite with AI revision
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Approval Confirmation Modal (G01 & Stitch Screen 07 lines 736-770) */}
      {showApprovalModal && (
        <div style={{ position: "fixed", inset: 0, zIndex: 50, backgroundColor: "rgba(0,0,0,0.8)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <div style={{ backgroundColor: "#1C211E", border: "1px solid rgba(229,169,60,0.4)", borderRadius: "14px", maxWidth: "480px", width: "100%", padding: "24px", boxShadow: "0 20px 40px rgba(0,0,0,0.7)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: "12px", borderBottom: "1px solid rgba(64,73,69,0.25)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--accent-gold)" }}>
                <span className="material-symbols-outlined" style={{ fontSize: "22px" }}>check_circle</span>
                <h3 style={{ fontSize: "18px", fontWeight: 600, color: "#F0EBDD", margin: 0 }}>Approve this storyboard?</h3>
              </div>
              <button
                onClick={() => setShowApprovalModal(false)}
                disabled={isApproving}
                style={{ background: "transparent", border: "none", color: "var(--outline)", cursor: "pointer" }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: "20px" }}>close</span>
              </button>
            </div>

            <div style={{ padding: "16px 0", color: "var(--outline)", fontSize: "13px", lineHeight: 1.6 }}>
              <p style={{ margin: "0 0 12px 0" }}>
                This will lock your storyboard into an <strong>immutable approved snapshot</strong> and queue video generation for <strong>&ldquo;{plan.title}&rdquo;</strong>.
              </p>
              <div style={{ backgroundColor: "#171A18", padding: "12px", borderRadius: "8px", border: "1px solid rgba(64,73,69,0.2)", display: "flex", flexDirection: "column", gap: "6px" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Estimated Video Duration:</span>
                  <span style={{ color: "var(--accent-gold)", fontWeight: 600 }}>~{estimatedDuration}s</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Total Scenes:</span>
                  <span style={{ color: "#F0EBDD" }}>{plan.scenes.length} scenes</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Narrator Voice:</span>
                  <span style={{ color: "#F0EBDD" }}>{draft?.voicePreset || plan.voicePreset}</span>
                </div>
              </div>

              {approvalError && (
                <div style={{ marginTop: "12px", padding: "8px 12px", backgroundColor: "rgba(224,90,71,0.15)", border: "1px solid rgba(224,90,71,0.3)", borderRadius: "6px", color: "var(--color-error)", fontSize: "12px" }}>
                  {approvalError}
                </div>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", paddingTop: "8px" }}>
              <button
                onClick={() => setShowApprovalModal(false)}
                disabled={isApproving}
                style={{ padding: "8px 16px", backgroundColor: "#222824", border: "1px solid rgba(64,73,69,0.3)", borderRadius: "8px", color: "#F0EBDD", fontSize: "13px", cursor: isApproving ? "not-allowed" : "pointer" }}
              >
                Keep editing
              </button>
              <button
                onClick={handleApproveAndGenerate}
                disabled={isApproving}
                style={{ padding: "8px 20px", backgroundColor: "var(--accent-gold)", color: "#111412", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 600, cursor: isApproving ? "not-allowed" : "pointer", display: "flex", alignItems: "center", gap: "6px", opacity: isApproving ? 0.7 : 1 }}
              >
                {isApproving && (
                  <div style={{ width: "14px", height: "14px", borderRadius: "50%", border: "2px solid #111412", borderTopColor: "transparent", animation: "spin 1s linear infinite" }} />
                )}
                <span>{isApproving ? "Approving…" : "Confirm & Start Rendering →"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Helper: Schematic SVG Diagram Visualizations
// ============================================================================

function SchematicSvg({ component }: { component: string; data?: Record<string, unknown> }) {
  if (component === "title" || component === "takeaway") {
    return (
      <svg width="100%" height="100%" viewBox="0 0 160 80" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="15" y="15" width="130" height="50" rx="8" fill="#1C211E" stroke="rgba(229,169,60,0.5)" strokeWidth="1.5" strokeDasharray="3 3" />
        <rect x="35" y="28" width="90" height="8" rx="4" fill="var(--accent-gold)" />
        <rect x="50" y="44" width="60" height="6" rx="3" fill="#ADCEBE" opacity="0.7" />
      </svg>
    );
  }

  if (component === "flow" || component === "diagram") {
    return (
      <svg width="100%" height="100%" viewBox="0 0 160 80" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="10" y="25" width="36" height="30" rx="6" fill="#1C211E" stroke="#93D3BD" strokeWidth="1.2" />
        <circle cx="28" cy="40" r="5" fill="#93D3BD" />
        <path d="M48 40 L64 40" stroke="#E5A93C" strokeWidth="1.5" strokeDasharray="2 2" markerEnd="url(#arrow)" />
        <rect x="66" y="25" width="36" height="30" rx="6" fill="#1C211E" stroke="#E5A93C" strokeWidth="1.2" />
        <circle cx="84" cy="40" r="5" fill="#E5A93C" />
        <path d="M104 40 L120 40" stroke="#93D3BD" strokeWidth="1.5" strokeDasharray="2 2" />
        <rect x="122" y="25" width="30" height="30" rx="6" fill="#1C211E" stroke="#93D3BD" strokeWidth="1.2" />
        <circle cx="137" cy="40" r="5" fill="#93D3BD" />
      </svg>
    );
  }

  if (component === "binary-search") {
    return (
      <svg width="100%" height="100%" viewBox="0 0 160 80" fill="none" xmlns="http://www.w3.org/2000/svg">
        {[0, 1, 2, 3, 4].map((i) => (
          <g key={i}>
            <rect
              x={18 + i * 26}
              y="26"
              width="22"
              height="28"
              rx="4"
              fill={i === 2 ? "rgba(229,169,60,0.2)" : "#1C211E"}
              stroke={i === 2 ? "#E5A93C" : "rgba(64,73,69,0.6)"}
              strokeWidth={i === 2 ? 1.5 : 1}
            />
            <circle cx={29 + i * 26} cy="40" r="3" fill={i === 2 ? "#E5A93C" : "#ADCEBE"} />
          </g>
        ))}
        <path d="M81 16 L81 22" stroke="#E5A93C" strokeWidth="1.5" />
      </svg>
    );
  }

  if (component === "comparison") {
    return (
      <svg width="100%" height="100%" viewBox="0 0 160 80" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="15" y="16" width="58" height="48" rx="6" fill="#1C211E" stroke="#93D3BD" strokeWidth="1.2" />
        <rect x="23" y="24" width="42" height="6" rx="3" fill="#93D3BD" opacity="0.8" />
        <rect x="23" y="36" width="30" height="4" rx="2" fill="#ADCEBE" opacity="0.6" />
        <line x1="80" y1="18" x2="80" y2="62" stroke="rgba(64,73,69,0.5)" strokeDasharray="2 2" />
        <rect x="87" y="16" width="58" height="48" rx="6" fill="#1C211E" stroke="#E5A93C" strokeWidth="1.2" />
        <rect x="95" y="24" width="42" height="6" rx="3" fill="#E5A93C" opacity="0.8" />
        <rect x="95" y="36" width="30" height="4" rx="2" fill="#ADCEBE" opacity="0.6" />
      </svg>
    );
  }

  // Default illustrative schematic
  return (
    <svg width="100%" height="100%" viewBox="0 0 160 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="80" cy="40" r="22" stroke="var(--accent-gold)" strokeWidth="1.5" strokeDasharray="3 3" />
      <circle cx="80" cy="40" r="6" fill="#93D3BD" />
      <path d="M40 40 L54 40" stroke="#93D3BD" strokeWidth="1.5" />
      <path d="M106 40 L120 40" stroke="#93D3BD" strokeWidth="1.5" />
    </svg>
  );
}
