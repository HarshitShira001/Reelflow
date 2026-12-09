"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import AppNav from "@/components/AppNav";
import Link from "next/link";
import { useRouter } from "next/navigation";

interface IdeaBrainstormingScreenProps {
  projectId: string;
}

interface ProjectData {
  id: string;
  title: string;
  revision: number;
  draftRevision: number;
}

interface DraftData {
  projectId: string;
  revision: number;
  topic: string;
  audience: string;
  notes: string;
  voicePreset: string;
  contentHash: string;
  validation: {
    valid: boolean;
    issues: Array<{ path: string; code: string; message: string }>;
  };
}

interface BrainstormSuggestion {
  id: string;
  domain: string;
  title: string;
  angle: string;
  takeaway: string;
  fullTopic: string;
  durationSeconds: number;
}

interface VoiceOption {
  id: string;
  alias: string;
  name: string;
  tag: string;
  locale: string;
  desc: string;
  sampleUrl: string;
  sampleDuration: string;
}

const DEFAULT_SUGGESTIONS: BrainstormSuggestion[] = [
  {
    id: "sug_botany",
    domain: "Botany · 75s",
    title: "Why leaves change color",
    angle: "Chlorophyll breakdown & anthocyanin synthesis",
    takeaway: "Seasonal daylight triggers nutrient reabsorption and reveals pigments.",
    fullTopic: "Why leaves change color: chlorophyll breakdown, carotenoids, and seasonal anthocyanin adaptation in deciduous trees.",
    durationSeconds: 75,
  },
  {
    id: "sug_economics",
    domain: "Economics · 60s",
    title: "How compound interest grows",
    angle: "Exponential curves and dividend reinvestment",
    takeaway: "Time in the market compounds reinvested gains exponentially.",
    fullTopic: "How compound interest grows: visualizing exponential acceleration over 20-30 year horizons using tangible principal-to-dividend curves.",
    durationSeconds: 60,
  },
  {
    id: "sug_geology",
    domain: "Geology · 90s",
    title: "What causes earthquakes",
    angle: "Tectonic friction and elastic rebound",
    takeaway: "Stored stress releases suddenly as seismic P and S body waves.",
    fullTopic: "What causes earthquakes: tectonic plate slip, hypocenters, and seismic P/S wave propagation with anatomical earth diagrams.",
    durationSeconds: 90,
  },
];

const VOICES: VoiceOption[] = [
  {
    id: "indian-english-male",
    alias: "arjun",
    name: "Arjun",
    tag: "Docu-Warm",
    locale: "Indian English · Male",
    desc: "Warm, grounded, conversational tone ideal for STEM, history, and scientific explainers with natural pauses.",
    sampleUrl: "/voices/indian-english-male.mp3",
    sampleDuration: "0:08",
  },
  {
    id: "indian-english-female",
    alias: "priya",
    name: "Priya",
    tag: "Articulate",
    locale: "Indian English · Female",
    desc: "Clear, engaging, articulate cadence tailored for conceptual lessons, mathematical proofs, and step-by-step guides.",
    sampleUrl: "/voices/indian-english-female.mp3",
    sampleDuration: "0:10",
  },
  {
    id: "daniel-test",
    alias: "daniel",
    name: "Daniel",
    tag: "Test Voice",
    locale: "British English · Male",
    desc: "Clear British voice utilized for end-to-end rendering and QA validation benchmarks.",
    sampleUrl: "/voices/daniel-test.mp3",
    sampleDuration: "0:07",
  },
];

export default function IdeaBrainstormingScreen({ projectId }: IdeaBrainstormingScreenProps) {
  const router = useRouter();

  // Project & Draft data
  const [project, setProject] = useState<ProjectData | null>(null);
  const [loading, setLoading] = useState(true);
  const [initialLoadError, setInitialLoadError] = useState<string | null>(null);

  // Form state
  const [topic, setTopic] = useState("");
  const [audienceOpen, setAudienceOpen] = useState(false);
  const [audienceValue, setAudienceValue] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [selectedVoice, setSelectedVoice] = useState("indian-english-male");
  const [revision, setRevision] = useState(1);
  const [, setContentHash] = useState("");

  // Autosave & conflict state
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error" | "conflict">("saved");
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const [conflictDetails, setConflictDetails] = useState<{ currentRevision: number; reloadUrl: string } | null>(null);
  const [showConflictModal, setShowConflictModal] = useState(false);
  const [conflictChoice, setConflictChoice] = useState<"reload" | "keep">("reload");

  // AI brainstorm state
  const [brainstormQuery, setBrainstormQuery] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState<BrainstormSuggestion[]>(DEFAULT_SUGGESTIONS);
  const [appliedSuggestionId, setAppliedSuggestionId] = useState<string | null>(null);
  const [validationReminder, setValidationReminder] = useState<string | null>(null);
  const [aiSuccessToast, setAiSuccessToast] = useState<string | null>(null);

  // Audio preview state
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);

  // Constants
  const TOPIC_MAX = 2000;
  const AUDIENCE_MAX = 200;
  const NOTES_MAX = 20000;

  // Refs for tracking changes and debounce
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const latestDraftRef = useRef({ topic, audienceValue, notes, selectedVoice, revision });
  useEffect(() => {
    latestDraftRef.current = { topic, audienceValue, notes, selectedVoice, revision };
  });

  const isMountedRef = useRef(false);

  // ---------------------------------------------------------------------------
  // 1. Initial Load: Fetch Project & Draft
  // ---------------------------------------------------------------------------
  const fetchAndApplyDraft = useCallback(async () => {
    try {
      // Fetch project details
      const projectRes = await fetch(`/api/projects/${projectId}`);
      if (!projectRes.ok) {
        if (projectRes.status === 404) {
          throw new Error("Project not found.");
        }
        throw new Error("Unable to load project.");
      }
      const projectJson = await projectRes.json();
      setProject(projectJson.data);

      // Fetch draft details
      const draftRes = await fetch(`/api/projects/${projectId}/draft`);
      if (!draftRes.ok) {
        if (draftRes.status === 404) {
          throw new Error("Draft not found.");
        }
        throw new Error("Unable to load draft.");
      }
      const draftJson = await draftRes.json();
      const draft: DraftData = draftJson.data;

      setTopic(draft.topic || "");
      setAudienceValue(draft.audience || "");
      if (draft.audience) setAudienceOpen(true);
      setNotes(draft.notes || "");
      if (draft.notes) setNotesOpen(true);

      // Normalize voice preset
      let voice = draft.voicePreset || "indian-english-male";
      if (voice === "arjun") voice = "indian-english-male";
      if (voice === "priya") voice = "indian-english-female";
      setSelectedVoice(voice);

      setRevision(draft.revision);
      setContentHash(draft.contentHash);
      setSaveStatus("saved");
      setSaveErrorMessage(null);
      setShowConflictModal(false);
    } catch (err: unknown) {
      setInitialLoadError(err instanceof Error ? err.message : "Failed to load project draft.");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  const loadDraft = useCallback(async () => {
    setLoading(true);
    setInitialLoadError(null);
    await fetchAndApplyDraft();
  }, [fetchAndApplyDraft]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        void fetchAndApplyDraft();
      }
    });
    return () => {
      active = false;
    };
  }, [fetchAndApplyDraft]);

  // Clean up audio on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 2. Perform Save API call
  // ---------------------------------------------------------------------------
  const executeSave = async (overrideExpectedRevision?: number, customTopic?: string): Promise<boolean> => {
    const cur = latestDraftRef.current;
    const expectedRev = overrideExpectedRevision ?? cur.revision;
    const topicToSave = customTopic !== undefined ? customTopic : cur.topic;

    setSaveStatus("saving");
    setSaveErrorMessage(null);

    try {
      const res = await fetch(`/api/projects/${projectId}/draft`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision: expectedRev,
          changes: {
            topic: topicToSave,
            audience: cur.audienceValue,
            notes: cur.notes,
            voicePreset: cur.selectedVoice,
          },
        }),
      });

      if (res.ok) {
        const json = await res.json();
        const updatedDraft: DraftData = json.data;
        setRevision(updatedDraft.revision);
        setContentHash(updatedDraft.contentHash);
        setSaveStatus("saved");
        setSaveErrorMessage(null);
        setShowConflictModal(false);
        setConflictDetails(null);
        return true;
      }

      if (res.status === 409) {
        // Multi-tab revision conflict!
        const errJson = await res.json();
        setSaveStatus("conflict");
        const details = errJson.error?.details || {
          currentRevision: expectedRev + 1,
          reloadUrl: `/api/projects/${projectId}/draft`,
        };
        setConflictDetails(details);
        setShowConflictModal(true);
        // User's input is preserved in state!
        return false;
      }

      // Other client / validation / server errors
      const errJson = await res.json().catch(() => ({}));
      const msg = errJson.error?.message || "Failed to save draft changes.";
      setSaveStatus("error");
      setSaveErrorMessage(msg);
      return false;
    } catch {
      // Network or offline error: keep user input intact!
      setSaveStatus("error");
      setSaveErrorMessage("Connection error. Your edits are safely preserved locally.");
      return false;
    }
  };

  // ---------------------------------------------------------------------------
  // 3. Debounced Autosave Trigger
  // ---------------------------------------------------------------------------
  const triggerAutosave = () => {
    if (!isMountedRef.current) return;
    setSaveStatus("saving");

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      executeSave();
    }, 750);
  };

  // Handlers that update local state and trigger autosave
  const handleTopicChange = (val: string) => {
    const trimmed = val.slice(0, TOPIC_MAX);
    setTopic(trimmed);
    if (validationReminder && trimmed.trim()) setValidationReminder(null);
    triggerAutosave();
  };

  const handleAudienceChange = (val: string) => {
    setAudienceValue(val.slice(0, AUDIENCE_MAX));
    triggerAutosave();
  };

  const handleNotesChange = (val: string) => {
    setNotes(val.slice(0, NOTES_MAX));
    triggerAutosave();
  };

  const handleVoiceSelect = (voiceId: string) => {
    setSelectedVoice(voiceId);
    triggerAutosave();
  };

  // ---------------------------------------------------------------------------
  // 4. Voice Audio Preview Playback
  // ---------------------------------------------------------------------------
  const handleToggleVoicePreview = (voice: VoiceOption, e: React.MouseEvent) => {
    e.stopPropagation();

    if (playingVoiceId === voice.id) {
      // Pause
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }
      setPlayingVoiceId(null);
      return;
    }

    // Stop current playing
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }

    // Play new sample
    const audio = new Audio(voice.sampleUrl);
    audioPlayerRef.current = audio;
    setPlayingVoiceId(voice.id);

    audio.play().catch(() => {
      // If audio file playback restricted, simulate active state
      setTimeout(() => {
        if (isMountedRef.current && playingVoiceId === voice.id) {
          setPlayingVoiceId(null);
        }
      }, 5000);
    });

    audio.onended = () => {
      if (isMountedRef.current) {
        setPlayingVoiceId(null);
      }
    };

    audio.onerror = () => {
      if (isMountedRef.current) {
        setPlayingVoiceId(null);
      }
    };
  };

  // ---------------------------------------------------------------------------
  // 5. Gemini Topic Suggestion Generation (POST /api/projects/:id/brainstorm)
  // ---------------------------------------------------------------------------
  const handleGenerateGeminiSuggestions = async () => {
    const query = brainstormQuery.trim() || topic.trim() || "modern science & technology";
    setSuggesting(true);
    setAiSuccessToast(null);

    try {
      const res = await fetch(`/api/projects/${projectId}/brainstorm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: query }),
      });

      if (res.ok) {
        const json = await res.json();
        const newSuggestions: BrainstormSuggestion[] = json.data.suggestions;
        if (newSuggestions && newSuggestions.length > 0) {
          setSuggestions(newSuggestions);
          setAiSuccessToast(`Generated ${newSuggestions.length} new topics with Gemini AI`);
          setTimeout(() => setAiSuccessToast(null), 4000);
        }
      }
    } catch {
      // Keep existing suggestions if network error
    } finally {
      setSuggesting(false);
    }
  };

  // ---------------------------------------------------------------------------
  // 6. "Use this topic" Action
  // ---------------------------------------------------------------------------
  const handleUseSuggestion = async (sug: BrainstormSuggestion) => {
    const newTopic = sug.fullTopic;
    setTopic(newTopic);
    setAppliedSuggestionId(sug.id);
    if (validationReminder) setValidationReminder(null);

    // Save immediately with the applied topic
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    await executeSave(undefined, newTopic);

    setTimeout(() => {
      if (isMountedRef.current) setAppliedSuggestionId(null);
    }, 2500);
  };

  // ---------------------------------------------------------------------------
  // 7. Conflict Resolution Handlers (Stitch Screen 16 Modal)
  // ---------------------------------------------------------------------------
  const handleResolveConflict = async (decision: "reload" | "keep") => {
    if (decision === "reload") {
      // Option 1: Reload latest cloud copy
      await loadDraft();
      setShowConflictModal(false);
    } else {
      // Option 2: Keep local edits and overwrite with current revision
      const targetRev = conflictDetails?.currentRevision ?? (revision + 1);
      const success = await executeSave(targetRev);
      if (success) {
        setShowConflictModal(false);
      }
    }
  };

  // ---------------------------------------------------------------------------
  // 8. Explicit "Save as draft" CTA
  // ---------------------------------------------------------------------------
  const handleManualSave = async () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    await executeSave();
  };

  // ---------------------------------------------------------------------------
  // 9. "Create storyboard" Proceed CTA
  // ---------------------------------------------------------------------------
  const handleProceedToStoryboard = async () => {
    if (!topic.trim()) {
      setValidationReminder("Please enter a topic before creating a storyboard.");
      return;
    }
    // Flush pending save if needed
    if (saveStatus === "saving" || saveStatus === "error") {
      const ok = await executeSave();
      if (!ok) return;
    }
    router.push(`/projects/${projectId}/storyboard`);
  };

  // ---------------------------------------------------------------------------
  // Loading State
  // ---------------------------------------------------------------------------
  if (loading) {
    return (
      <div style={{ minHeight: "100vh", backgroundColor: "#171A18", display: "flex", flexDirection: "column" }}>
        <AppNav projectName="Loading project…" projectId={projectId} activeStep={1} saveStatus="saving" showBackToVideos />
        <main style={{ flex: 1, maxWidth: 896, width: "100%", margin: "0 auto", padding: "40px 24px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
            <div style={{ height: "36px", width: "320px", backgroundColor: "#222824", borderRadius: "8px", animation: "pulse 1.8s infinite" }} />
            <div style={{ height: "20px", width: "480px", backgroundColor: "#222824", borderRadius: "6px", animation: "pulse 1.8s infinite" }} />
            <div style={{ height: "180px", backgroundColor: "#222824", borderRadius: "16px", border: "1px solid #2E3832", animation: "pulse 1.8s infinite" }} />
          </div>
        </main>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Initial Load Error State
  // ---------------------------------------------------------------------------
  if (initialLoadError) {
    return (
      <div style={{ minHeight: "100vh", backgroundColor: "#171A18", display: "flex", flexDirection: "column" }}>
        <AppNav projectName="Project" projectId={projectId} activeStep={1} saveStatus="error" showBackToVideos />
        <main style={{ flex: 1, maxWidth: 640, width: "100%", margin: "80px auto 0", padding: "0 24px", textAlign: "center" }}>
          <div style={{ width: "56px", height: "56px", borderRadius: "50%", backgroundColor: "#3a2c0f", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px" }}>
            <span className="material-symbols-outlined" style={{ fontSize: "28px", color: "var(--accent-gold)" }}>error</span>
          </div>
          <h1 style={{ fontSize: "24px", color: "#F0EBDD", marginBottom: "12px" }}>Could not load project draft</h1>
          <p style={{ color: "var(--outline)", fontSize: "14px", lineHeight: 1.6, marginBottom: "28px" }}>{initialLoadError}</p>
          <div style={{ display: "flex", justifyContent: "center", gap: "12px" }}>
            <button
              onClick={loadDraft}
              type="button"
              style={{ padding: "10px 20px", backgroundColor: "var(--accent-gold)", color: "#111412", borderRadius: "8px", fontSize: "14px", fontWeight: 600, border: "none", cursor: "pointer" }}
            >
              Retry loading
            </button>
            <Link
              href="/dashboard"
              style={{ padding: "10px 20px", backgroundColor: "#222824", color: "#F0EBDD", border: "1px solid #2E3832", borderRadius: "8px", fontSize: "14px", textDecoration: "none" }}
            >
              Back to my videos
            </Link>
          </div>
        </main>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Active Brainstorming Workspace (Stitch Screen 06 + Screen 16 Recovery)
  // ---------------------------------------------------------------------------
  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#171A18", display: "flex", flexDirection: "column" }}>
      {/* Top Header / AppNav */}
      <AppNav
        projectName={project?.title || "Untitled video"}
        projectId={projectId}
        activeStep={1}
        saveStatus={saveStatus}
        showBackToVideos
      />

      {/* Mobile step indicator banner */}
      <div style={{ backgroundColor: "var(--surface-container-low)", borderBottom: "1px solid rgba(64,73,69,0.2)", padding: "8px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "13px" }}>
        <div>
          <span style={{ color: "var(--accent-gold)", fontWeight: 500 }}>Step 1 of 4: </span>
          <span style={{ color: "#F0EBDD" }}>Idea & Brainstorming</span>
        </div>
        <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--outline)" }}>
          Draft · Rev {revision}
        </span>
      </div>

      <main style={{ flex: 1, maxWidth: 896, width: "100%", margin: "0 auto", padding: "32px 24px" }}>
        {/* Warning Banner for State D: Save Failed (Stitch Screen 16) */}
        {saveStatus === "error" && (
          <div
            id="save-failed-banner"
            style={{
              backgroundColor: "#222824",
              borderLeft: "4px solid #ef8f75",
              borderTop: "1px solid rgba(64,73,69,0.3)",
              borderRight: "1px solid rgba(64,73,69,0.3)",
              borderBottom: "1px solid rgba(64,73,69,0.3)",
              borderRadius: "10px",
              padding: "16px 20px",
              marginBottom: "24px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "16px",
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
              <span className="material-symbols-outlined" style={{ color: "#ef8f75", fontSize: "24px" }}>warning</span>
              <div>
                <h3 style={{ fontSize: "15px", fontWeight: 600, color: "#F0EBDD", margin: 0 }}>Your changes couldn&apos;t be saved</h3>
                <p style={{ fontSize: "13px", color: "var(--outline)", margin: "2px 0 0" }}>
                  {saveErrorMessage || "Your latest edits are still visible here. Retry saving before continuing."}
                </p>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <button
                type="button"
                onClick={() => executeSave()}
                style={{
                  padding: "8px 16px",
                  borderRadius: "8px",
                  backgroundColor: "var(--accent-gold)",
                  color: "#111412",
                  fontWeight: 600,
                  fontSize: "13px",
                  border: "none",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>refresh</span>
                Retry save
              </button>
              <button
                type="button"
                onClick={() => setSaveStatus("saved")}
                style={{
                  padding: "8px 14px",
                  borderRadius: "8px",
                  backgroundColor: "transparent",
                  color: "#F0EBDD",
                  border: "1px solid rgba(64,73,69,0.4)",
                  fontSize: "13px",
                  cursor: "pointer",
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Validation Reminder Message */}
        {validationReminder && (
          <div style={{ backgroundColor: "#2b1e16", border: "1px solid #77311d", borderRadius: "8px", padding: "12px 16px", marginBottom: "20px", display: "flex", alignItems: "center", gap: "10px", color: "#ffdad6", fontSize: "13px" }}>
            <span className="material-symbols-outlined" style={{ color: "#ffb4ab", fontSize: "18px" }}>error</span>
            <span>{validationReminder}</span>
          </div>
        )}

        {/* AI Generation Success Toast */}
        {aiSuccessToast && (
          <div style={{ backgroundColor: "#1e2b22", border: "1px solid #296957", borderRadius: "8px", padding: "12px 16px", marginBottom: "20px", display: "flex", alignItems: "center", gap: "10px", color: "#aff0d9", fontSize: "13px" }}>
            <span className="material-symbols-outlined" style={{ color: "#93d3bd", fontSize: "18px" }}>auto_awesome</span>
            <span>{aiSuccessToast}</span>
          </div>
        )}

        {/* Header Section */}
        <div style={{ marginBottom: "28px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--accent-gold)", fontSize: "11px", fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "8px" }}>
            <span className="material-symbols-outlined" style={{ fontSize: "16px", color: "var(--accent-gold)" }}>lightbulb</span>
            Step 01 — Concept Formulation
          </div>
          <h1 style={{ fontSize: "32px", fontWeight: 400, color: "#F0EBDD", letterSpacing: "-0.4px", marginBottom: "6px" }}>
            What would you like to explain?
          </h1>
          <p style={{ fontSize: "16px", color: "var(--outline)", maxWidth: "640px", lineHeight: 1.6 }}>
            Start with a topic, lesson, or concept. We&apos;ll help turn it into a short educational video with filmic clarity.
          </p>
        </div>

        <form onSubmit={e => e.preventDefault()} style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          {/* 1. PRIMARY FOCAL POINT: TOPIC INPUT CARD (Stitch Screen 06) */}
          <section style={{ backgroundColor: "#222824", border: "1px solid #2E3832", borderRadius: "16px", padding: "24px 28px", transition: "border-color 0.2s" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <label htmlFor="topic-input" style={{ fontSize: "18px", fontWeight: 500, color: "#F0EBDD", display: "flex", alignItems: "center", gap: "6px" }}>
                <span>Your topic</span>
                <span style={{ color: "var(--accent-gold)", fontSize: "14px" }}>*</span>
              </label>
              <span id="char-counter" style={{ fontSize: "12px", color: "var(--outline)", fontFamily: "monospace" }}>
                {topic.length.toLocaleString()} / {TOPIC_MAX.toLocaleString()}
              </span>
            </div>
            <div style={{ position: "relative" }}>
              <textarea
                id="topic-input"
                rows={4}
                value={topic}
                onChange={e => handleTopicChange(e.target.value)}
                placeholder="e.g. How solar panels turn sunlight into electricity using the photovoltaic effect, silicon semiconductor layers, and electron excitation."
                style={{
                  width: "100%",
                  backgroundColor: "#171A18",
                  border: "1px solid rgba(64,73,69,0.4)",
                  borderRadius: "12px",
                  padding: "14px 16px",
                  color: "#F0EBDD",
                  fontSize: "14px",
                  lineHeight: 1.7,
                  resize: "vertical",
                  outline: "none",
                  fontFamily: "var(--font-family)",
                }}
              />
            </div>
            {/* Inline Pacing & Guidance Pills */}
            <div style={{ marginTop: "14px", paddingTop: "12px", borderTop: "1px solid rgba(64,73,69,0.2)", display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
              <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--accent-gold)", display: "flex", alignItems: "center", gap: "4px", marginRight: "4px" }}>
                <span className="material-symbols-outlined" style={{ fontSize: "14px" }}>tips_and_updates</span>
                Topic Tips:
              </span>
              <span style={{ padding: "2px 8px", borderRadius: "4px", backgroundColor: "#262118", border: "1px solid rgba(229,169,60,0.3)", color: "var(--accent-gold)", fontSize: "12px" }}>
                1 Concept per video
              </span>
              <span style={{ padding: "2px 8px", borderRadius: "4px", backgroundColor: "#262118", border: "1px solid rgba(229,169,60,0.3)", color: "var(--accent-gold)", fontSize: "12px" }}>
                Specific mechanisms &gt; Broad history
              </span>
              <span style={{ padding: "2px 8px", borderRadius: "4px", backgroundColor: "#262118", border: "1px solid rgba(229,169,60,0.3)", color: "var(--accent-gold)", fontSize: "12px" }}>
                Target duration: 60-90s
              </span>
            </div>
          </section>

          {/* 2. COLLAPSIBLE CONTEXT SECTIONS (Audience & Reference Notes) */}
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {/* Target Audience Accordion */}
            <div style={{ backgroundColor: "#222824", border: "1px solid #2E3832", borderRadius: "12px", overflow: "hidden" }}>
              <button
                type="button"
                onClick={() => setAudienceOpen(!audienceOpen)}
                style={{ width: "100%", padding: "16px 20px", display: "flex", justifyContent: "space-between", alignItems: "center", background: "none", border: "none", cursor: "pointer", color: "#F0EBDD" }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <span className="material-symbols-outlined" style={{ color: "var(--outline)" }}>groups</span>
                  <div style={{ textAlign: "left" }}>
                    <span style={{ fontSize: "16px", fontWeight: 500, display: "block" }}>
                      Who is this for? <span style={{ color: "var(--outline)", fontSize: "13px", fontWeight: 400 }}>(Optional)</span>
                    </span>
                    <span style={{ fontSize: "13px", color: "var(--outline)" }}>Specify prior knowledge, grade level, or viewer curiosity level</span>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  {audienceValue && (
                    <span style={{ fontSize: "12px", color: "var(--accent-gold)", backgroundColor: "#3a2c0f", padding: "2px 8px", borderRadius: "4px" }}>
                      {audienceValue.slice(0, 30)}{audienceValue.length > 30 ? "…" : ""}
                    </span>
                  )}
                  <span className="material-symbols-outlined" style={{ color: "var(--outline)", transform: audienceOpen ? "rotate(180deg)" : "none", transition: "transform 0.2s" }}>
                    expand_more
                  </span>
                </div>
              </button>
              {audienceOpen && (
                <div style={{ padding: "4px 20px 20px", borderTop: "1px solid rgba(64,73,69,0.2)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                    <label htmlFor="audience-input" style={{ fontSize: "12px", color: "var(--on-surface-variant)" }}>
                      Intended viewers & background knowledge
                    </label>
                    <span style={{ fontSize: "11px", color: "var(--outline)", fontFamily: "monospace" }}>
                      {audienceValue.length} / {AUDIENCE_MAX}
                    </span>
                  </div>
                  <input
                    id="audience-input"
                    type="text"
                    value={audienceValue}
                    onChange={e => handleAudienceChange(e.target.value)}
                    placeholder="e.g. Undergraduate engineering students, 5th-grade nature club, executives..."
                    style={{ width: "100%", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "8px", padding: "10px 14px", color: "#F0EBDD", fontSize: "14px", outline: "none", fontFamily: "var(--font-family)" }}
                  />
                  <p style={{ marginTop: "8px", fontSize: "13px", color: "var(--outline)" }}>
                    Adjusting the audience alters technical terminology depth, analogical pacing, and visual simplification.
                  </p>
                </div>
              )}
            </div>

            {/* Reference Notes Accordion */}
            <div style={{ backgroundColor: "#222824", border: "1px solid #2E3832", borderRadius: "12px", overflow: "hidden" }}>
              <button
                type="button"
                onClick={() => setNotesOpen(!notesOpen)}
                style={{ width: "100%", padding: "16px 20px", display: "flex", justifyContent: "space-between", alignItems: "center", background: "none", border: "none", cursor: "pointer", color: "#F0EBDD" }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <span className="material-symbols-outlined" style={{ color: "var(--outline)" }}>description</span>
                  <div style={{ textAlign: "left" }}>
                    <span style={{ fontSize: "16px", fontWeight: 500, display: "block" }}>
                      Add reference notes <span style={{ color: "var(--outline)", fontSize: "13px", fontWeight: 400 }}>(Optional)</span>
                    </span>
                    <span style={{ fontSize: "13px", color: "var(--outline)" }}>Paste syllabus excerpts, factual outlines, or lecture transcripts</span>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontSize: "11px", color: "var(--outline)", fontFamily: "monospace" }}>
                    {notes.length.toLocaleString()} / {NOTES_MAX.toLocaleString()}
                  </span>
                  <span className="material-symbols-outlined" style={{ color: "var(--outline)", transform: notesOpen ? "rotate(180deg)" : "none", transition: "transform 0.2s" }}>
                    expand_more
                  </span>
                </div>
              </button>
              {notesOpen && (
                <div style={{ padding: "4px 20px 20px", borderTop: "1px solid rgba(64,73,69,0.2)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                    <label htmlFor="reference-notes" style={{ fontSize: "12px", color: "var(--on-surface-variant)" }}>
                      Source materials & factual constraints
                    </label>
                    <span style={{ fontSize: "11px", color: "var(--outline)", fontFamily: "monospace" }}>
                      {notes.length.toLocaleString()} / {NOTES_MAX.toLocaleString()}
                    </span>
                  </div>
                  <textarea
                    id="reference-notes"
                    rows={4}
                    value={notes}
                    onChange={e => handleNotesChange(e.target.value)}
                    placeholder="Paste your notes, important facts, or lesson outline… Notes will be cited strictly for scene diagrams and narrative claims."
                    style={{ width: "100%", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "8px", padding: "10px 14px", color: "#F0EBDD", fontSize: "14px", resize: "vertical", outline: "none", fontFamily: "var(--font-family)", lineHeight: 1.7 }}
                  />
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "8px", fontSize: "13px", color: "var(--outline)" }}>
                    <span className="material-symbols-outlined" style={{ fontSize: "16px", color: "var(--accent-gold)" }}>shield</span>
                    <span>Notes are used as authoritative content. They won&apos;t override AI cinematic guardrails.</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 3. NARRATOR VOICE SELECTION WITH AUDIO PREVIEWS (Stitch Screen 06) */}
          <section style={{ backgroundColor: "#222824", border: "1px solid #2E3832", borderRadius: "16px", padding: "24px 28px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "16px", paddingBottom: "10px", borderBottom: "1px solid rgba(64,73,69,0.2)" }}>
              <div>
                <h2 style={{ fontSize: "18px", fontWeight: 500, color: "#F0EBDD", display: "flex", alignItems: "center", gap: "8px", margin: 0 }}>
                  <span>Narrator voice</span>
                  <span className="material-symbols-outlined" style={{ fontSize: "18px", color: "var(--accent-gold)" }}>record_voice_over</span>
                </h2>
                <p style={{ fontSize: "13px", color: "var(--outline)", marginTop: "4px", margin: 0 }}>
                  Listen to voice previews and select your narrator. Pacing adjusts dynamically.
                </p>
              </div>
              <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--outline)" }}>
                Studio Grade Synthesizer
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: "16px" }}>
              {VOICES.map(voice => {
                const active = selectedVoice === voice.id || selectedVoice === voice.alias;
                const isPlaying = playingVoiceId === voice.id;

                return (
                  <div
                    key={voice.id}
                    onClick={() => handleVoiceSelect(voice.id)}
                    style={{
                      backgroundColor: active ? "#262118" : "#1E2320",
                      border: active ? "2px solid var(--accent-gold)" : "1px solid rgba(64,73,69,0.3)",
                      borderRadius: "12px",
                      padding: "20px",
                      cursor: "pointer",
                      transition: "all 0.2s",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "12px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                          <div
                            style={{
                              width: "40px",
                              height: "40px",
                              borderRadius: "50%",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: "14px",
                              fontWeight: 600,
                              backgroundColor: active ? "#3a2c0f" : "var(--surface-container-high)",
                              color: active ? "var(--accent-gold-hover)" : "var(--outline)",
                              border: active ? "1px solid rgba(229,169,60,0.4)" : "1px solid rgba(64,73,69,0.2)",
                            }}
                          >
                            {voice.name.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "2px" }}>
                              <span style={{ fontSize: "15px", fontWeight: 500, color: "#F0EBDD" }}>{voice.name}</span>
                              <span style={{ fontSize: "10px", fontWeight: 600, padding: "1px 5px", borderRadius: "3px", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.3)", color: active ? "var(--accent-gold)" : "var(--outline)" }}>
                                {voice.tag}
                              </span>
                            </div>
                            <span style={{ fontSize: "13px", color: active ? "rgba(255,198,101,0.8)" : "var(--outline)" }}>
                              {voice.locale}
                            </span>
                          </div>
                        </div>
                        {active ? (
                          <div style={{ width: "22px", height: "22px", borderRadius: "50%", backgroundColor: "var(--accent-gold)", display: "flex", alignItems: "center", justifyContent: "center", color: "#111412" }}>
                            <span className="material-symbols-outlined" style={{ fontSize: "15px", fontWeight: 700 }}>check</span>
                          </div>
                        ) : (
                          <div style={{ width: "22px", height: "22px", borderRadius: "50%", border: "1px solid rgba(64,73,69,0.5)" }} />
                        )}
                      </div>
                      <p style={{ fontSize: "13px", color: active ? "rgba(240,235,221,0.9)" : "var(--outline)", lineHeight: 1.6, margin: "0 0 16px 0" }}>
                        {voice.desc}
                      </p>
                    </div>

                    {/* Waveform Mockup + Play Action (Stitch Screen 06) */}
                    <div style={{ paddingTop: "12px", borderTop: "1px solid rgba(64,73,69,0.2)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <button
                        type="button"
                        onClick={e => handleToggleVoicePreview(voice, e)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          padding: "6px 12px",
                          borderRadius: "8px",
                          backgroundColor: isPlaying ? "#3a2c0f" : "#171A18",
                          border: isPlaying ? "1px solid var(--accent-gold)" : "1px solid rgba(64,73,69,0.3)",
                          color: isPlaying ? "var(--accent-gold)" : "#F0EBDD",
                          fontSize: "12px",
                          fontWeight: 500,
                          cursor: "pointer",
                          transition: "all 0.15s",
                        }}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: "16px", color: isPlaying ? "var(--accent-gold)" : "var(--outline)" }}>
                          {isPlaying ? "pause" : "play_arrow"}
                        </span>
                        <span>{isPlaying ? "Playing..." : `Preview voice (${voice.sampleDuration})`}</span>
                      </button>

                      {/* Animated Soundwave Lines */}
                      <div style={{ display: "flex", alignItems: "center", gap: "3px", height: "18px", padding: "0 6px", opacity: isPlaying ? 1 : 0.4 }}>
                        <div style={{ width: "2px", height: isPlaying ? "12px" : "6px", backgroundColor: isPlaying ? "var(--accent-gold)" : "var(--outline)", borderRadius: "1px", transition: "height 0.2s" }} />
                        <div style={{ width: "2px", height: isPlaying ? "16px" : "10px", backgroundColor: isPlaying ? "var(--accent-gold)" : "var(--outline)", borderRadius: "1px", transition: "height 0.2s" }} />
                        <div style={{ width: "2px", height: isPlaying ? "18px" : "14px", backgroundColor: isPlaying ? "var(--accent-gold)" : "var(--outline)", borderRadius: "1px", transition: "height 0.2s" }} />
                        <div style={{ width: "2px", height: isPlaying ? "14px" : "8px", backgroundColor: isPlaying ? "var(--accent-gold)" : "var(--outline)", borderRadius: "1px", transition: "height 0.2s" }} />
                        <div style={{ width: "2px", height: isPlaying ? "10px" : "5px", backgroundColor: isPlaying ? "var(--accent-gold)" : "var(--outline)", borderRadius: "1px", transition: "height 0.2s" }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 4. BRAINSTORMING PANEL WITH GEMINI INTEGRATION (Stitch Screen 06) */}
          <section style={{ backgroundColor: "#1C211E", border: "1px solid rgba(64,73,69,0.2)", borderRadius: "16px", padding: "24px 28px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "#F0EBDD", fontWeight: 500 }}>
                <span className="material-symbols-outlined" style={{ fontSize: "20px", color: "var(--accent-gold)" }}>psychology</span>
                <span>Not sure what to make? Brainstorm with AI →</span>
              </div>
              <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--outline)" }}>
                Idea Generator
              </span>
            </div>
            <p style={{ fontSize: "13px", color: "var(--outline)", marginBottom: "16px" }}>
              Tell me what domain or question you&apos;re interested in, and Gemini AI will outline 3 focused, cinematic video topics.
            </p>

            <div style={{ display: "flex", gap: "10px", marginBottom: "20px" }}>
              <div style={{ position: "relative", flex: 1 }}>
                <span className="material-symbols-outlined" style={{ position: "absolute", left: "14px", top: "12px", fontSize: "18px", color: "var(--outline)" }}>search</span>
                <input
                  type="text"
                  value={brainstormQuery}
                  onChange={e => setBrainstormQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleGenerateGeminiSuggestions();
                    }
                  }}
                  placeholder="e.g. quantum physics, personal finance, cellular biology, or optics..."
                  style={{ width: "100%", paddingLeft: "44px", paddingRight: "14px", paddingTop: "10px", paddingBottom: "10px", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "10px", color: "#F0EBDD", fontSize: "14px", outline: "none", fontFamily: "var(--font-family)" }}
                />
              </div>
              <button
                type="button"
                onClick={handleGenerateGeminiSuggestions}
                disabled={suggesting}
                style={{
                  padding: "10px 20px",
                  backgroundColor: "#262118",
                  border: "1px solid rgba(229,169,60,0.5)",
                  color: "var(--accent-gold)",
                  borderRadius: "10px",
                  fontSize: "13px",
                  fontWeight: 600,
                  cursor: suggesting ? "not-allowed" : "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  opacity: suggesting ? 0.7 : 1,
                  whiteSpace: "nowrap",
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: "16px", animation: suggesting ? "spin 1.4s linear infinite" : "none" }}>
                  {suggesting ? "progress_activity" : "auto_awesome"}
                </span>
                {suggesting ? "Brainstorming with Gemini…" : "Suggest topics"}
              </button>
            </div>

            {/* 3 Bento Suggestion Cards */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))", gap: "14px" }}>
              {suggestions.map(sug => {
                const isApplied = appliedSuggestionId === sug.id;
                return (
                  <div
                    key={sug.id || sug.title}
                    style={{
                      backgroundColor: "#222824",
                      border: isApplied ? "1px solid var(--accent-gold)" : "1px solid rgba(64,73,69,0.3)",
                      borderRadius: "12px",
                      padding: "16px",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      transition: "all 0.2s",
                    }}
                  >
                    <div>
                      <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--accent-gold)", display: "block", marginBottom: "4px" }}>
                        {sug.domain}
                      </span>
                      <h3 style={{ fontSize: "15px", fontWeight: 500, color: "#F0EBDD", margin: "0 0 8px 0" }}>{sug.title}</h3>
                      <p style={{ fontSize: "13px", color: "var(--outline)", lineHeight: 1.5, margin: "0 0 6px 0" }}>
                        {sug.angle || sug.takeaway}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleUseSuggestion(sug)}
                      style={{
                        marginTop: "14px",
                        paddingTop: "12px",
                        borderTop: "1px solid rgba(64,73,69,0.15)",
                        background: "none",
                        border: "none",
                        color: isApplied ? "#aff0d9" : "var(--accent-gold)",
                        fontSize: "13px",
                        fontWeight: 600,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        cursor: "pointer",
                        paddingLeft: 0,
                        paddingRight: 0,
                        transition: "color 0.2s",
                      }}
                    >
                      <span>{isApplied ? "Topic applied & saved!" : "Use this topic"}</span>
                      <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>
                        {isApplied ? "check" : "arrow_forward"}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 5. BOTTOM ACTION DOCK (Stitch Screen 06) */}
          <div style={{ paddingTop: "12px", paddingBottom: "32px", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "16px", borderTop: "1px solid rgba(64,73,69,0.2)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: "var(--outline)" }}>
              <span className="material-symbols-outlined" style={{ fontSize: "16px", color: "var(--accent-gold)" }}>info</span>
              <span>You can review, edit, and fine-tune narration cues in Step 2 before generation.</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "12px", width: "100%", justifyContent: "flex-end" }}>
              <button
                type="button"
                onClick={handleManualSave}
                style={{
                  padding: "12px 20px",
                  borderRadius: "10px",
                  backgroundColor: "#222824",
                  border: "1px solid rgba(64,73,69,0.4)",
                  color: "#F0EBDD",
                  fontSize: "14px",
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                Save as draft
              </button>
              <button
                type="button"
                onClick={handleProceedToStoryboard}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "12px 28px",
                  backgroundColor: "var(--accent-gold)",
                  color: "#111412",
                  borderRadius: "10px",
                  fontSize: "15px",
                  fontWeight: 600,
                  border: "none",
                  cursor: "pointer",
                  transition: "background-color 0.15s",
                }}
              >
                Create storyboard
                <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>arrow_forward</span>
              </button>
            </div>
          </div>
        </form>
      </main>

      {/* ----------------------------------------------------------------------- */}
      {/* State E: Multi-Tab Conflict Modal Overlay (Stitch Screen 16) */}
      {/* ----------------------------------------------------------------------- */}
      {showConflictModal && (
        <aside
          aria-modal="true"
          id="modal-tab-conflict"
          role="dialog"
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(17, 20, 18, 0.85)",
            backdropFilter: "blur(4px)",
            zIndex: 100,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
        >
          <div
            style={{
              backgroundColor: "var(--surface-container)",
              border: "1px solid rgba(64,73,69,0.4)",
              borderRadius: "16px",
              maxWidth: "580px",
              width: "100%",
              padding: "24px",
              boxShadow: "0 20px 40px rgba(0,0,0,0.6)",
              display: "flex",
              flexDirection: "column",
              gap: "20px",
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", gap: "16px" }}>
              <div
                style={{
                  width: "42px",
                  height: "42px",
                  borderRadius: "10px",
                  backgroundColor: "var(--surface-container-high)",
                  border: "1px solid rgba(64,73,69,0.3)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--accent-gold)",
                  flexShrink: 0,
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: "22px" }}>tab</span>
              </div>
              <div>
                <h2 style={{ fontSize: "20px", fontWeight: 600, color: "#F0EBDD", margin: "0 0 4px 0" }}>
                  This project has newer changes
                </h2>
                <p style={{ fontSize: "14px", color: "var(--on-surface-variant)", lineHeight: 1.5, margin: 0 }}>
                  Another tab saved a newer version of this draft (Revision {conflictDetails?.currentRevision ?? "newer"}).
                  Choose how you&apos;d like to continue.
                </p>
              </div>
            </div>

            {/* Version Choice Cards */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
              {/* Option 1: Reload Latest */}
              <label
                onClick={() => setConflictChoice("reload")}
                style={{
                  cursor: "pointer",
                  border: conflictChoice === "reload" ? "2px solid var(--accent-gold)" : "1px solid rgba(64,73,69,0.4)",
                  backgroundColor: conflictChoice === "reload" ? "#262118" : "var(--surface-container-low)",
                  padding: "16px",
                  borderRadius: "10px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: "12px",
                  transition: "all 0.15s",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" }}>
                    <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.06em", color: "var(--accent-gold)" }}>RECOMMENDED</span>
                    <input
                      type="radio"
                      name="conflict-choice"
                      checked={conflictChoice === "reload"}
                      onChange={() => setConflictChoice("reload")}
                    />
                  </div>
                  <h3 style={{ fontSize: "15px", fontWeight: 600, color: "#F0EBDD", margin: "0 0 4px 0" }}>Reload latest</h3>
                  <p style={{ fontSize: "13px", color: "var(--on-surface-variant)", lineHeight: 1.5, margin: 0 }}>
                    Replace this tab&apos;s editor content with the latest saved version from the cloud.
                  </p>
                </div>
                <div style={{ paddingTop: "8px", borderTop: "1px solid rgba(64,73,69,0.2)", display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--outline)" }}>
                  <span className="material-symbols-outlined" style={{ fontSize: "14px" }}>schedule</span>
                  <span>Cloud Revision {conflictDetails?.currentRevision ?? 2}</span>
                </div>
              </label>

              {/* Option 2: Keep Local */}
              <label
                onClick={() => setConflictChoice("keep")}
                style={{
                  cursor: "pointer",
                  border: conflictChoice === "keep" ? "2px solid var(--accent-gold)" : "1px solid rgba(64,73,69,0.4)",
                  backgroundColor: conflictChoice === "keep" ? "#262118" : "var(--surface-container-low)",
                  padding: "16px",
                  borderRadius: "10px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: "12px",
                  transition: "all 0.15s",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" }}>
                    <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.06em", color: "var(--outline)" }}>LOCAL DRAFT</span>
                    <input
                      type="radio"
                      name="conflict-choice"
                      checked={conflictChoice === "keep"}
                      onChange={() => setConflictChoice("keep")}
                    />
                  </div>
                  <h3 style={{ fontSize: "15px", fontWeight: 600, color: "#F0EBDD", margin: "0 0 4px 0" }}>Keep my local changes</h3>
                  <p style={{ fontSize: "13px", color: "var(--on-surface-variant)", lineHeight: 1.5, margin: 0 }}>
                    Continue with the edits currently shown in this tab and overwrite the cloud copy.
                  </p>
                </div>
                <div style={{ paddingTop: "8px", borderTop: "1px solid rgba(64,73,69,0.2)", display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#D4A373" }}>
                  <span className="material-symbols-outlined" style={{ fontSize: "14px" }}>edit_note</span>
                  <span>Preserves current edits</span>
                </div>
              </label>
            </div>

            {/* Modal Actions */}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", paddingTop: "10px", borderTop: "1px solid rgba(64,73,69,0.2)" }}>
              <button
                type="button"
                onClick={() => handleResolveConflict(conflictChoice)}
                style={{
                  padding: "10px 20px",
                  borderRadius: "8px",
                  backgroundColor: conflictChoice === "reload" ? "var(--accent-gold)" : "transparent",
                  color: conflictChoice === "reload" ? "#111412" : "#F0EBDD",
                  border: conflictChoice === "reload" ? "none" : "1px solid rgba(64,73,69,0.5)",
                  fontWeight: 600,
                  fontSize: "14px",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                {conflictChoice === "reload" && <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>sync</span>}
                {conflictChoice === "reload" ? "Reload latest version" : "Keep local edits & overwrite"}
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Shared Footer (Stitch Screen 06) */}
      <footer style={{ backgroundColor: "#111412", borderTop: "1px solid rgba(64,73,69,0.2)", marginTop: "auto", padding: "16px 24px" }}>
        <div style={{ maxWidth: 896, margin: "0 auto", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "11px", letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--outline)" }}>
          <span>Private workspace · ReelFlow</span>
          <div style={{ display: "flex", gap: "24px" }}>
            <Link href="#support" style={{ color: "var(--outline)", textDecoration: "none" }}>Support</Link>
            <Link href="#security" style={{ color: "var(--outline)", textDecoration: "none" }}>Security</Link>
            <Link href="#terms" style={{ color: "var(--outline)", textDecoration: "none" }}>Terms</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
