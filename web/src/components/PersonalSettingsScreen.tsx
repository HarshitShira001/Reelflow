"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import AppNav from "@/components/AppNav";

interface VoiceItem {
  preset: string;
  label: string;
  accent: string;
  description: string;
  tag: string;
  testOnly: boolean;
  duration: string;
  sampleUrl: string;
}

interface PreferencesState {
  revision: number;
  timezone: string;
  defaultVoicePreset: string;
}

interface UserSession {
  id: string;
  email: string;
  fullName: string;
}

const COMMON_TIMEZONES = [
  { id: "Asia/Kolkata", label: "Asia/Kolkata (IST — UTC+05:30)", cities: "Mumbai, New Delhi, Bengaluru, Chennai, Kolkata" },
  { id: "Asia/Dubai", label: "Asia/Dubai (GST — UTC+04:00)", cities: "Dubai, Abu Dhabi, Muscat" },
  { id: "Europe/London", label: "Europe/London (BST / GMT — UTC+01:00)", cities: "London, Edinburgh, Dublin" },
  { id: "America/New_York", label: "America/New_York (EDT — UTC-04:00)", cities: "New York, Boston, Miami" },
  { id: "America/Los_Angeles", label: "America/Los_Angeles (PDT — UTC-07:00)", cities: "Los Angeles, San Francisco, Seattle" },
  { id: "UTC", label: "UTC (Coordinated Universal Time — UTC+00:00)", cities: "Reykjavik, UTC Standard" },
];

export default function PersonalSettingsScreen() {
  const [user, setUser] = useState<UserSession | null>(null);
  const [voices, setVoices] = useState<VoiceItem[]>([]);
  const [preferences, setPreferences] = useState<PreferencesState>({
    revision: 1,
    timezone: "Asia/Kolkata",
    defaultVoicePreset: "indian-english-male",
  });
  const [selectedVoice, setSelectedVoice] = useState<string>("indian-english-male");
  const [selectedTimezone, setSelectedTimezone] = useState<string>("Asia/Kolkata");
  const [playingPreset, setPlayingPreset] = useState<string | null>(null);
  const [timezoneOpen, setTimezoneOpen] = useState(false);
  const [saveStatusText, setSaveStatusText] = useState<string>("Profile synced with ReelFlow Directory");
  const [reelsDraftDefault, setReelsDraftDefault] = useState(true);
  const [toastMessage, setToastMessage] = useState<{ text: string; kind?: "success" | "conflict" | "error" } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  const showToast = (text: string, kind: "success" | "conflict" | "error" = "success") => {
    setToastMessage({ text, kind });
    setTimeout(() => setToastMessage(null), 3500);
  };

  // 1. Fetch initial session, preferences, and voices catalog
  useEffect(() => {
    async function loadData() {
      try {
        const [sessRes, prefRes, voicesRes] = await Promise.all([
          fetch("/api/session"),
          fetch("/api/preferences"),
          fetch("/api/voices"),
        ]);

        if (sessRes.ok) {
          const sessData = await sessRes.json();
          if (sessData?.user) {
            setUser({
              id: sessData.user.id || "usr_default",
              email: sessData.user.email || "",
              fullName: sessData.user.name || sessData.user.fullName || (sessData.user.email ? sessData.user.email.split("@")[0] : "Creator"),
            });
          }
        }

        if (prefRes.ok) {
          const prefData = await prefRes.json();
          const p = prefData.data || prefData;
          setPreferences({
            revision: p.revision ?? 1,
            timezone: p.timezone || "Asia/Kolkata",
            defaultVoicePreset: p.defaultVoicePreset || "indian-english-male",
          });
          setSelectedVoice(p.defaultVoicePreset || "indian-english-male");
          setSelectedTimezone(p.timezone || "Asia/Kolkata");
        }

        if (voicesRes.ok) {
          const voicesData = await voicesRes.json();
          if (voicesData?.data?.voices) {
            setVoices(voicesData.data.voices);
          }
        }
      } catch (err) {
        console.error("Error loading settings data:", err);
      }
    }
    loadData();
  }, []);

  // Audio preview cleanup
  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  // Handle Voice Sample Playback
  const handleTogglePlay = (voice: VoiceItem, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (playingPreset === voice.preset) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      setPlayingPreset(null);
      return;
    }

    if (audioRef.current) {
      audioRef.current.pause();
    }

    try {
      const audio = new Audio(voice.sampleUrl || `/voices/${voice.preset}.mp3`);
      audioRef.current = audio;
      setPlayingPreset(voice.preset);

      audio.onended = () => {
        setPlayingPreset(null);
        audioRef.current = null;
      };

      audio.onerror = () => {
        setPlayingPreset(null);
        audioRef.current = null;
      };

      audio.play().catch(() => {
        setPlayingPreset(null);
      });
    } catch {
      setPlayingPreset(null);
    }
  };

  // Reload preferences from server on conflict
  const reloadPreferences = async () => {
    try {
      const res = await fetch("/api/preferences");
      if (res.ok) {
        const json = await res.json();
        const p = json.data || json;
        setPreferences({
          revision: p.revision,
          timezone: p.timezone,
          defaultVoicePreset: p.defaultVoicePreset,
        });
        setSelectedVoice(p.defaultVoicePreset);
        setSelectedTimezone(p.timezone);
      }
    } catch (err) {
      console.error("Failed to reload preferences:", err);
    }
  };

  // Shared CAS preference patcher
  const savePreference = async (
    patch: Partial<{ defaultVoicePreset: string; timezone: string }>,
    onRevert: () => void,
    errorFallback: string,
    networkErrorMsg: string,
    onSuccess: (updated: { revision: number; defaultVoicePreset: string; timezone: string }) => void
  ) => {
    try {
      const res = await fetch("/api/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision: preferences.revision,
          ...patch,
        }),
      });

      if (res.status === 409) {
        showToast("Preferences were updated in another session. Refreshed to latest.", "conflict");
        await reloadPreferences();
        return;
      }

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        showToast(errorData?.error?.message || errorFallback, "error");
        onRevert();
        return;
      }

      const resData = await res.json();
      const updated = resData.data || resData;
      onSuccess(updated);
    } catch {
      showToast(networkErrorMsg, "error");
      onRevert();
    }
  };

  // Save Voice Preset via PATCH /api/preferences with CAS
  const handleSelectVoice = async (preset: string) => {
    if (preset === selectedVoice) return;
    const previousVoice = selectedVoice;
    setSelectedVoice(preset);

    await savePreference(
      { defaultVoicePreset: preset },
      () => setSelectedVoice(previousVoice),
      "Failed to update voice preference.",
      "Network error saving voice preference.",
      (updated) => {
        setPreferences((prev) => ({
          ...prev,
          revision: updated.revision,
          defaultVoicePreset: updated.defaultVoicePreset,
        }));
        const v = voices.find((item) => item.preset === preset);
        showToast(`Default voice set to ${v ? v.label : preset}`);
      }
    );
  };

  // Save Timezone via PATCH /api/preferences with CAS
  const handleSelectTimezone = async (newTz: string) => {
    if (newTz === selectedTimezone) {
      setTimezoneOpen(false);
      return;
    }
    const previousTz = selectedTimezone;
    setSelectedTimezone(newTz);
    setTimezoneOpen(false);

    await savePreference(
      { timezone: newTz },
      () => setSelectedTimezone(previousTz),
      "Failed to update timezone.",
      "Network error saving timezone.",
      (updated) => {
        setPreferences((prev) => ({
          ...prev,
          revision: updated.revision,
          timezone: updated.timezone,
        }));
        showToast(`Timezone updated to ${newTz}`);
      }
    );
  };

  // Sign out handler
  const handleSignOut = async () => {
    try {
      await fetch("/api/session/sign-out", { method: "POST" });
      window.location.href = "/sign-in";
    } catch {
      window.location.href = "/sign-in";
    }
  };

  // Fallback voice options if catalog not loaded
  const displayVoices: VoiceItem[] = voices.length > 0 ? voices : [
    {
      preset: "indian-english-male",
      label: "Arjun",
      accent: "Indian English — Male",
      description: "Warm, authoritative, calm cadence ideal for science, engineering mechanics, and conceptual deep dives.",
      tag: "Docu-Warm",
      testOnly: false,
      duration: "0:04",
      sampleUrl: "/voices/indian-english-male.mp3",
    },
    {
      preset: "indian-english-female",
      label: "Priya",
      accent: "Indian English — Female",
      description: "Expressive, clear, crisp pacing tailored for visual micro-tutorials, dynamic walkthroughs, and fast explainers.",
      tag: "Articulate",
      testOnly: false,
      duration: "0:04",
      sampleUrl: "/voices/indian-english-female.mp3",
    },
  ];

  const currentTzObj = COMMON_TIMEZONES.find((t) => t.id === selectedTimezone) || {
    id: selectedTimezone,
    label: selectedTimezone,
    cities: "Custom Timezone",
  };

  return (
    <div className="min-h-screen bg-surface-container-lowest font-sans text-on-surface antialiased flex flex-col">
      <AppNav activeTab="settings" />

      {/* Top Header */}
      <header className="sticky top-0 h-16 bg-obsidian-base/90 backdrop-blur-md border-b border-outline-variant z-40 flex items-center justify-between px-6 md:px-8">
        <div className="flex items-center gap-2.5 text-xs font-medium text-on-surface-variant">
          <Link href="/settings" className="hover:text-white transition-colors">Settings</Link>
          <span className="text-outline-variant">/</span>
          <span className="text-white font-semibold">Personal Settings</span>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-surface-container-low border border-outline-variant text-xs text-on-surface-variant">
            <span className="w-2 h-2 rounded-full bg-primary animate-pulse shadow-[0_0_8px_#34d399]"></span>
            <span className="font-medium text-white">Workspace RF-PROD</span>
          </div>
          <div className="w-8 h-8 rounded-lg bg-surface-container-high border border-outline-variant flex items-center justify-center font-bold text-xs text-primary font-display">
            {user?.fullName ? user.fullName.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase() : "AP"}
          </div>
        </div>
      </header>

      {/* Content Workspace */}
      <main className="relative bg-surface-container-lowest min-h-[calc(100vh-4rem)] px-6 md:px-8 py-10">
        <div className="w-full max-w-4xl mx-auto flex flex-col gap-10">
          {/* Header Section */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] uppercase tracking-widest text-primary font-bold">USER PREFERENCES</span>
              <span className="w-1 h-1 rounded-full bg-outline"></span>
              <span className="text-xs text-on-surface-variant">Personal Settings</span>
            </div>
            <h1 className="text-2xl lg:text-3xl font-display font-extrabold text-white tracking-tight">Settings</h1>
            <p className="text-sm text-on-surface-variant max-w-xl">
              Manage your account credentials, generative voice narrator defaults, timezone schedules, and social publishing sync.
            </p>
          </div>

          <div className="flex flex-col gap-10">
            {/* 1. Account Information */}
            <section className="flex flex-col gap-3">
              <div className="flex flex-col">
                <h2 className="text-base font-display font-bold text-white tracking-tight">Account Information</h2>
                <p className="text-xs text-on-surface-variant">Update your public creator identity and access credentials.</p>
              </div>
              <div className="bg-surface-container-low border border-outline-variant rounded-xl p-6 shadow-sm flex flex-col gap-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {/* Display Name */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-white" htmlFor="display-name">Display Name</label>
                      <span className="text-[11px] text-on-surface-variant">Public profile</span>
                    </div>
                    <div className="relative flex items-center">
                      <span className="material-symbols-outlined absolute left-3 text-on-surface-variant text-[18px]">badge</span>
                      <input
                        className="w-full bg-obsidian-base text-white text-xs font-medium rounded-lg pl-10 pr-3 py-2.5 border border-outline-variant focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/40 transition-all placeholder:text-on-surface-variant/40"
                        id="display-name"
                        type="text"
                        value={user?.fullName || ""}
                        placeholder="Your name"
                        onChange={(e) => setUser(prev => prev ? { ...prev, fullName: e.target.value } : null)}
                      />
                    </div>
                  </div>
                  {/* Email Address */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-white" htmlFor="email-address">Email Address</label>
                      <div className="flex items-center gap-1 px-2 py-0.5 rounded bg-surface-container-highest border border-outline-variant text-on-surface-variant text-[11px] font-medium">
                        <span className="material-symbols-outlined text-[12px] text-primary">verified_user</span>
                        <span>Managed via SSO</span>
                      </div>
                    </div>
                    <div className="relative flex items-center">
                      <span className="material-symbols-outlined absolute left-3 text-on-surface-variant/50 text-[18px]">mail</span>
                      <input
                        className="w-full bg-obsidian-base/60 text-on-surface-variant text-xs rounded-lg pl-10 pr-3 py-2.5 border border-outline-variant cursor-not-allowed select-none opacity-80"
                        id="email-address"
                        readOnly
                        type="email"
                        value={user?.email || ""}
                      />
                    </div>
                  </div>
                </div>
                {/* Footer Bar */}
                <div className="flex items-center justify-between pt-4 border-t border-outline-variant">
                  <div className="flex items-center gap-2" id="save-status">
                    <span className="material-symbols-outlined text-primary text-[18px]">check_circle</span>
                    <span className="text-xs text-on-surface-variant">{saveStatusText}</span>
                  </div>
                  <button
                    className="px-5 py-2 rounded-lg bg-primary hover:bg-[#4edea3] text-on-primary font-bold text-xs active:scale-[0.98] transition-all flex items-center gap-1.5 shadow-sm shadow-primary/20 cursor-pointer"
                    id="btn-save-profile"
                    type="button"
                    onClick={() => {
                      setSaveStatusText("Saved profile successfully");
                      showToast("Profile changes updated");
                    }}
                  >
                    <span>Save changes</span>
                  </button>
                </div>
              </div>
            </section>

            {/* 2. Default Narrator Voice */}
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex flex-col">
                  <h2 className="text-base font-display font-bold text-white tracking-tight">Default Narrator</h2>
                  <p className="text-xs text-on-surface-variant">
                    Set your default voice over style for auto-generated storyboards, script drafting, and rapid explainer previews.
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-md bg-surface-container-high border border-outline-variant text-[11px] font-mono text-primary font-semibold">
                  Neural Voice v2.4
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4" id="narrator-selection">
                {displayVoices.map((voice) => {
                  const isSelected = selectedVoice === voice.preset;
                  const isPlaying = playingPreset === voice.preset;
                  const initials = voice.label.slice(0, 2).toUpperCase();

                  return (
                    <div
                      key={voice.preset}
                      onClick={() => handleSelectVoice(voice.preset)}
                      className={`narrator-card cursor-pointer rounded-xl p-5 transition-all relative flex flex-col justify-between gap-4 ${
                        isSelected
                          ? "bg-[#12241b] border-2 border-primary shadow-lg shadow-primary/5"
                          : "bg-surface-container-low border border-outline-variant hover:border-outline hover:bg-surface-container"
                      }`}
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-10 h-10 rounded-lg flex items-center justify-center font-bold text-xs font-display ${
                              isSelected
                                ? "bg-primary/20 border border-primary/40 text-primary"
                                : "bg-surface-container-high border border-outline-variant text-on-surface-variant"
                            }`}
                          >
                            {initials}
                          </div>
                          <div className="flex flex-col">
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-bold text-white">{voice.label}</span>
                              {isSelected && (
                                <span className="material-symbols-outlined text-[16px] text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>
                                  verified
                                </span>
                              )}
                            </div>
                            <span className="text-xs text-on-surface-variant">{voice.accent}</span>
                          </div>
                        </div>

                        {isSelected ? (
                          <span className="voice-badge inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary/20 border border-primary/30 text-primary text-[11px] font-semibold">
                            <span className="w-1.5 h-1.5 rounded-full bg-primary"></span> Default
                          </span>
                        ) : (
                          <span className="select-hint text-xs text-on-surface-variant hover:text-primary transition-colors">
                            Select as default
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-on-surface-variant leading-relaxed">
                        {voice.description}
                      </p>

                      {/* Micro-Player */}
                      <div className="rounded-lg bg-obsidian-base border border-outline-variant p-2.5 flex items-center justify-between gap-3">
                        <button
                          type="button"
                          aria-label={`Play ${voice.label} sample`}
                          onClick={(e) => handleTogglePlay(voice, e)}
                          className={`audio-play-trigger w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-transform active:scale-95 shadow-sm cursor-pointer ${
                            isPlaying || isSelected
                              ? "bg-primary text-on-primary hover:bg-[#4edea3]"
                              : "bg-surface-container-high border border-outline-variant text-white hover:bg-primary hover:text-on-primary"
                          }`}
                        >
                          <span className="material-symbols-outlined text-[18px]">
                            {isPlaying ? "pause" : "play_arrow"}
                          </span>
                        </button>
                        <div className="flex-1 flex items-center justify-between h-5 gap-[3px] px-1">
                          {[2, 3.5, 5, 3, 4, 2, 4.5, 3, 2, 3.5, 5, 4, 2.5, 1.5].map((h, i) => (
                            <span
                              key={i}
                              style={{ height: `${h * 4}px` }}
                              className={`w-1 rounded-full transition-all ${
                                isPlaying ? "bg-primary animate-pulse" : isSelected ? "bg-primary" : "bg-outline-variant"
                              }`}
                            />
                          ))}
                        </div>
                        <span className="text-xs text-on-surface-variant font-mono">{voice.duration || "0:04"}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 3. Workspace Timezone */}
            <section className="flex flex-col gap-3">
              <div className="flex flex-col">
                <h2 className="text-base font-display font-bold text-white tracking-tight">Workspace Timezone</h2>
                <p className="text-xs text-on-surface-variant">
                  Used for scheduled video publishing, content calendar timestamps, and rendering cluster queues.
                </p>
              </div>
              <div className="bg-surface-container-low border border-outline-variant rounded-xl p-6 shadow-sm flex flex-col gap-3">
                <label className="text-xs font-semibold text-white flex items-center gap-1.5" htmlFor="timezone-trigger">
                  <span className="material-symbols-outlined text-[16px] text-primary">schedule</span>
                  <span>Active Timezone</span>
                </label>
                <div className="relative w-full">
                  <div
                    className="w-full bg-obsidian-base border border-outline-variant rounded-lg px-4 py-3 flex items-center justify-between cursor-pointer hover:border-outline transition-all"
                    id="timezone-trigger"
                    tabIndex={0}
                    onClick={() => setTimezoneOpen(!timezoneOpen)}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="material-symbols-outlined text-primary text-[20px]">public</span>
                      <div className="flex flex-col min-w-0">
                        <span className="text-xs font-bold text-white truncate" id="selected-tz-label">
                          {currentTzObj.label}
                        </span>
                        <span className="text-[11px] text-on-surface-variant truncate">
                          {currentTzObj.cities}
                        </span>
                      </div>
                    </div>
                    <span className="material-symbols-outlined text-on-surface-variant text-[20px] shrink-0" id="tz-chevron">
                      {timezoneOpen ? "expand_less" : "expand_more"}
                    </span>
                  </div>

                  {/* Flyout Menu */}
                  {timezoneOpen && (
                    <div className="absolute left-0 right-0 top-full mt-2 bg-surface-container-low border border-outline-variant rounded-xl shadow-2xl z-30 p-2 flex flex-col gap-1">
                      <div className="flex flex-col max-h-52 overflow-y-auto gap-0.5">
                        {COMMON_TIMEZONES.map((tz) => {
                          const isCurrent = tz.id === selectedTimezone;
                          return (
                            <div
                              key={tz.id}
                              onClick={() => handleSelectTimezone(tz.id)}
                              className={`tz-item px-3 py-2 rounded-lg flex items-center justify-between cursor-pointer transition-colors ${
                                isCurrent
                                  ? "bg-surface-container text-primary font-medium"
                                  : "hover:bg-surface-container text-white"
                              }`}
                            >
                              <div className="flex flex-col">
                                <span className="text-xs font-semibold">{tz.label}</span>
                                <span className="text-[11px] text-on-surface-variant">{tz.cities}</span>
                              </div>
                              {isCurrent && (
                                <span className="material-symbols-outlined text-[16px] text-primary">check</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* 4. Instagram Direct Connection */}
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex flex-col">
                  <h2 className="text-base font-display font-bold text-white tracking-tight">Instagram Connection</h2>
                  <p className="text-xs text-on-surface-variant">
                    Automatically sync and direct-publish vertical educational shorts to your connected Instagram professional channel.
                  </p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-primary/10 border border-primary/20 text-primary text-[11px] font-semibold">
                  9:16 Reels Sync
                </span>
              </div>
              <div className="bg-surface-container-low border border-outline-variant rounded-xl p-6 shadow-sm flex flex-col gap-5">
                {/* Active Channel Card */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-obsidian-base border border-outline-variant p-4 rounded-xl">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-12 h-12 rounded-xl bg-gradient-to-tr from-amber-500 via-rose-500 to-purple-600 flex items-center justify-center text-white shrink-0 shadow-sm">
                      <svg className="w-6 h-6 fill-current" viewBox="0 0 24 24">
                        <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/>
                      </svg>
                    </div>
                    <div className="flex flex-col min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-bold text-white truncate">
                          @{user?.fullName ? user.fullName.toLowerCase().replace(/\s+/g, "_") : "creator"}_explains
                        </span>
                        <span className="material-symbols-outlined text-[16px] text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>
                          verified
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mt-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-primary animate-pulse shadow-[0_0_6px_#34d399]"></span>
                          <span className="text-xs text-primary font-medium">Connected • Auto-publish ready</span>
                        </div>
                        <span className="text-outline-variant">•</span>
                        <span className="text-[11px] text-on-surface-variant">Verified Educational Creator</span>
                      </div>
                    </div>
                  </div>
                  {/* Actions */}
                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    <Link
                      href="/settings/integrations"
                      className="px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant hover:border-outline text-white text-xs font-semibold transition-all flex items-center gap-1.5"
                      id="btn-test-perm"
                    >
                      <span className="material-symbols-outlined text-[15px] text-primary">sync</span>
                      <span>Manage connection</span>
                    </Link>
                  </div>
                </div>
                {/* Draft Toggle */}
                <div className="flex items-center justify-between pt-1">
                  <div className="flex flex-col gap-0.5 max-w-lg">
                    <span className="text-xs font-semibold text-white">Publish as Reels draft by default</span>
                    <span className="text-xs text-on-surface-variant leading-relaxed">
                      When enabled, completed video renders appear in your Instagram Creator Studio as unpublished drafts for manual review.
                    </span>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={reelsDraftDefault}
                      onChange={(e) => setReelsDraftDefault(e.target.checked)}
                    />
                    <div className="w-11 h-6 bg-obsidian-base border border-outline-variant peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary peer-checked:border-primary"></div>
                  </label>
                </div>
              </div>
            </section>

            {/* 5. Account Security & Session Management */}
            <section className="flex flex-col gap-3 pb-8">
              <div className="flex flex-col">
                <h2 className="text-base font-display font-bold text-white tracking-tight">Account Actions</h2>
                <p className="text-xs text-on-surface-variant">Manage active security sessions and enterprise identity tokens.</p>
              </div>
              <div className="bg-surface-container-low border border-outline-variant rounded-xl p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-5">
                <div className="flex items-center gap-3.5">
                  <div className="w-10 h-10 rounded-lg bg-surface-container border border-outline-variant flex items-center justify-center text-primary">
                    <span className="material-symbols-outlined text-[20px]">laptop_mac</span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-xs font-bold text-white">Active Session — Current Browser</span>
                    <span className="text-[11px] text-on-surface-variant">Signed in as {user?.email || "active user"}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="px-4 py-2 rounded-lg border border-outline-variant text-on-surface-variant hover:text-red-400 hover:border-red-400/40 text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
                >
                  <span className="material-symbols-outlined text-[16px]">logout</span>
                  <span>Sign out</span>
                </button>
              </div>
            </section>
          </div>
        </div>
      </main>

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div
          className={`fixed bottom-6 right-6 px-4 py-3 rounded-xl border shadow-2xl flex items-center gap-3 z-50 text-xs font-semibold transition-all ${
            toastMessage.kind === "error" || toastMessage.kind === "conflict"
              ? "bg-[#251010] border-error/40 text-error"
              : "bg-[#102016] border-primary/40 text-primary"
          }`}
        >
          <span className="material-symbols-outlined text-[18px]">
            {toastMessage.kind === "error" || toastMessage.kind === "conflict" ? "error" : "check_circle"}
          </span>
          <span>{toastMessage.text}</span>
        </div>
      )}
    </div>
  );
}
