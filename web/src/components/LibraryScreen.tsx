"use client";

import { useState } from "react";
import AppNav from "@/components/AppNav";

type LibraryTab = "voice-presets" | "audio-clips" | "uploads";

export default function LibraryScreen({ projectId }: { projectId?: string }) {
  const [activeTab, setActiveTab] = useState<LibraryTab>("voice-presets");
  const [selectedVoice, setSelectedVoice] = useState<string>("arjun");

  const tabs: { key: LibraryTab; label: string; icon: string }[] = [
    { key: "voice-presets", label: "Voice Presets", icon: "record_voice_over" },
    { key: "audio-clips", label: "Audio Clips", icon: "audiotrack" },
    { key: "uploads", label: "My Uploads", icon: "upload" },
  ];

  const voices = [
    { id: "arjun", name: "Arjun", tag: "Docu-Warm", locale: "Indian English · Male", desc: "Warm, grounded, conversational tone ideal for STEM, history, and scientific explainers with natural pauses.", waveHeights: [2, 3, 5, 4, 2, 4, 1.5, 3.5, 2] },
    { id: "priya", name: "Priya", tag: "Articulate", locale: "Indian English · Female", desc: "Clear, engaging, articulate cadence tailored for conceptual lessons, mathematical proofs, and step-by-step guides.", waveHeights: [1.5, 3, 4, 2, 3, 5, 2, 3, 1] },
  ];

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#171A18", display: "flex", flexDirection: "column" }}>
      {projectId ? (
        <AppNav activeTab="library" projectId={projectId} showBackToVideos />
      ) : (
        <AppNav activeTab="library" />
      )}

      <main style={{ flex: 1, maxWidth: 900, width: "100%", margin: "0 auto", padding: "40px 24px" }}>
        {/* Header */}
        <div style={{ marginBottom: "32px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--accent-gold)", fontSize: "11px", fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "8px" }}>
            <span className="material-symbols-outlined" style={{ fontSize: "16px", color: "var(--accent-gold)" }}>library_music</span>
            Asset Library
          </div>
          <h1 style={{ fontSize: "28px", fontWeight: 500, color: "#F0EBDD", letterSpacing: "-0.4px", marginBottom: "6px" }}>Studio Library</h1>
          <p style={{ fontSize: "14px", color: "var(--outline)" }}>Manage your voice presets, audio assets, and uploaded media.</p>
        </div>

        {/* Tab Bar */}
        <div style={{ display: "flex", gap: "2px", borderBottom: "1px solid rgba(64,73,69,0.3)", marginBottom: "32px" }}>
          {tabs.map(tab => (
            <button key={tab.key} onClick={() => setActiveTab(tab.key)}
              style={{ display: "flex", alignItems: "center", gap: "6px", padding: "10px 16px", fontSize: "13px", fontWeight: 500, cursor: "pointer", border: "none", background: "none", transition: "all 0.15s", borderBottom: activeTab === tab.key ? "2px solid var(--accent-gold)" : "2px solid transparent", color: activeTab === tab.key ? "var(--accent-gold)" : "var(--outline)", marginBottom: "-1px" }}>
              <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>{tab.icon}</span>
              {tab.label}
            </button>
          ))}
        </div>

        {/* Voice Presets Tab */}
        {activeTab === "voice-presets" && (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
              <h2 style={{ fontSize: "16px", fontWeight: 500, color: "#F0EBDD" }}>Narrator voices</h2>
              <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--outline)" }}>Studio Grade Synthesizer</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: "16px" }}>
              {voices.map(voice => {
                const isSelected = selectedVoice === voice.id;
                return (
                  <div key={voice.id} onClick={() => setSelectedVoice(voice.id)}
                    style={{ backgroundColor: isSelected ? "#262118" : "#1E2320", border: isSelected ? "2px solid var(--accent-gold)" : "1px solid rgba(64,73,69,0.3)", borderRadius: "12px", padding: "20px", cursor: "pointer", transition: "all 0.2s" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "12px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                        <div style={{ width: "40px", height: "40px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "14px", fontWeight: 600, ...(isSelected ? { backgroundColor: "#3a2c0f", color: "var(--accent-gold-hover)", border: "1px solid rgba(229,169,60,0.4)" } : { backgroundColor: "var(--surface-container-high)", color: "var(--outline)", border: "1px solid rgba(64,73,69,0.2)" }) }}>
                          {voice.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "2px" }}>
                            <span style={{ fontSize: "15px", fontWeight: 500, color: "#F0EBDD" }}>{voice.name}</span>
                            <span style={{ fontSize: "10px", fontWeight: 600, padding: "1px 6px", borderRadius: "4px", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.3)", color: isSelected ? "var(--accent-gold)" : "var(--outline)" }}>{voice.tag}</span>
                          </div>
                          <span style={{ fontSize: "13px", color: isSelected ? "rgba(255,198,101,0.8)" : "var(--outline)" }}>{voice.locale}</span>
                        </div>
                      </div>
                      {isSelected ? (
                        <div style={{ width: "20px", height: "20px", borderRadius: "50%", backgroundColor: "var(--accent-gold)", display: "flex", alignItems: "center", justifyContent: "center", color: "#111412", flexShrink: 0 }}>
                          <span className="material-symbols-outlined" style={{ fontSize: "14px", fontVariationSettings: "'FILL' 1" }}>check</span>
                        </div>
                      ) : (
                        <div style={{ width: "20px", height: "20px", borderRadius: "50%", border: "1px solid rgba(64,73,69,0.5)", flexShrink: 0 }} />
                      )}
                    </div>
                    <p style={{ fontSize: "13px", color: isSelected ? "rgba(240,235,221,0.9)" : "var(--outline)", lineHeight: 1.6, marginBottom: "16px" }}>{voice.desc}</p>
                    <div style={{ paddingTop: "12px", borderTop: "1px solid rgba(64,73,69,0.2)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <button style={{ display: "flex", alignItems: "center", gap: "6px", padding: "6px 12px", borderRadius: "6px", backgroundColor: "#171A18", border: "1px solid rgba(64,73,69,0.3)", fontSize: "12px", color: isSelected ? "#F0EBDD" : "var(--outline)", cursor: "pointer", transition: "color 0.15s" }}>
                        <span className="material-symbols-outlined" style={{ fontSize: "16px", color: isSelected ? "var(--accent-gold)" : "var(--outline)" }}>play_arrow</span>
                        Preview voice (0:08)
                      </button>
                      {/* Mini waveform */}
                      <div style={{ display: "flex", alignItems: "center", gap: "2px", height: "20px", paddingInline: "8px", opacity: isSelected ? 1 : 0.5 }}>
                        {voice.waveHeights.map((h, i) => (
                          <div key={i} style={{ width: "2px", height: `${h * 4}px`, backgroundColor: isSelected ? "var(--accent-gold)" : "var(--outline)", borderRadius: "1px" }} />
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Audio Clips Tab */}
        {activeTab === "audio-clips" && (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "80px 24px", textAlign: "center" }}>
            <div style={{ width: 64, height: 64, borderRadius: "50%", backgroundColor: "var(--surface-container)", border: "1px solid rgba(64,73,69,0.3)", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: "20px" }}>
              <span className="material-symbols-outlined" style={{ fontSize: "32px", color: "var(--outline)" }}>audiotrack</span>
            </div>
            <h2 style={{ fontSize: "20px", fontWeight: 500, color: "#F0EBDD", marginBottom: "8px" }}>No audio clips yet</h2>
            <p style={{ fontSize: "14px", color: "var(--on-surface-variant)", maxWidth: "360px", lineHeight: 1.6, marginBottom: "24px" }}>
              Upload background music or sound effect clips to use in your videos.
            </p>
            <button style={{ display: "flex", alignItems: "center", gap: "8px", padding: "10px 20px", backgroundColor: "var(--surface-container-high)", border: "1px dashed rgba(64,73,69,0.5)", borderRadius: "8px", color: "var(--on-surface-variant)", fontSize: "13px", cursor: "pointer" }}>
              <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>upload</span>
              Upload audio clip
            </button>
          </div>
        )}

        {/* Uploads Tab */}
        {activeTab === "uploads" && (
          <div>
            <div style={{ border: "2px dashed rgba(64,73,69,0.4)", borderRadius: "12px", padding: "48px 24px", textAlign: "center", marginBottom: "24px", transition: "border-color 0.15s", backgroundColor: "rgba(34,40,36,0.5)" }}>
              <div style={{ width: 48, height: 48, borderRadius: "50%", backgroundColor: "var(--surface-container)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
                <span className="material-symbols-outlined" style={{ fontSize: "24px", color: "var(--outline)" }}>cloud_upload</span>
              </div>
              <h3 style={{ fontSize: "16px", fontWeight: 500, color: "#F0EBDD", marginBottom: "6px" }}>Drag files here to upload</h3>
              <p style={{ fontSize: "13px", color: "var(--outline)", marginBottom: "16px" }}>Supports MP4, MOV, PNG, JPG, SVG — max 500 MB</p>
              <button style={{ padding: "8px 20px", backgroundColor: "var(--surface-container-high)", border: "1px solid rgba(64,73,69,0.4)", borderRadius: "6px", fontSize: "13px", color: "var(--on-surface-variant)", cursor: "pointer" }}>
                Browse files
              </button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "48px 24px", textAlign: "center" }}>
              <span style={{ fontSize: "13px", color: "var(--outline)" }}>No uploads yet. Files you add will appear here.</span>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
