"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import styles from "./SignInScreen.module.css";

type UIState = "default" | "focus" | "submitting" | "error" | "expired";

export default function SignInScreen() {
  const [uiState, setUiState] = useState<UIState>("default");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showErrorBanner, setShowErrorBanner] = useState(false);
  const [showExpiredBanner, setShowExpiredBanner] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [timecode, setTimecode] = useState("00:00:42:18");
  const [serverError, setServerError] = useState<string | null>(null);

  const emailInputRef = useRef<HTMLInputElement>(null);

  // Check URL parameters on mount
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("reason") === "expired") {
      Promise.resolve().then(() => {
        setUiState("expired");
        setShowExpiredBanner(true);
      });
    }
  }, []);

  // Subtle timecode animation for cinematic deck
  useEffect(() => {
    const timer = setInterval(() => {
      const now = new Date();
      const frames = Math.floor(now.getMilliseconds() / 41.6)
        .toString()
        .padStart(2, "0");
      const seconds = now.getSeconds().toString().padStart(2, "0");
      setTimecode(`00:00:${seconds}:${frames}`);
    }, 250);
    return () => clearInterval(timer);
  }, []);

  const handleStateChange = (state: UIState) => {
    setUiState(state);

    if (state === "default") {
      setShowErrorBanner(false);
      setShowExpiredBanner(false);
      setIsSubmitting(false);
      setServerError(null);
    } else if (state === "focus") {
      setShowErrorBanner(false);
      setShowExpiredBanner(false);
      setIsSubmitting(false);
      setServerError(null);
      emailInputRef.current?.focus();
    } else if (state === "submitting") {
      setShowErrorBanner(false);
      setShowExpiredBanner(false);
      setIsSubmitting(true);
      setServerError(null);
    } else if (state === "error") {
      setShowExpiredBanner(false);
      setIsSubmitting(false);
      setShowErrorBanner(true);
    } else if (state === "expired") {
      setShowErrorBanner(false);
      setIsSubmitting(false);
      setShowExpiredBanner(true);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);
    handleStateChange("submitting");

    try {
      const res = await fetch("/api/session/sign-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const data = await res.json();

      if (!res.ok) {
        const msg = data?.error?.message || "Unable to sign in. Check your details or contact your administrator.";
        setServerError(msg);
        handleStateChange("error");
        return;
      }

      // Success — redirect to return URL or dashboard
      const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
      const returnUrl = params?.get("from");
      const target = returnUrl && returnUrl.startsWith("/") && !returnUrl.startsWith("/sign-in") ? returnUrl : "/dashboard";
      window.location.href = target;
    } catch {
      setServerError("Network error. Please check your connection and try again.");
      handleStateChange("error");
    }
  };

  return (
    <div className={styles.pageWrapper}>
      {/* Minimal Top Header */}
      <header className={styles.topHeader}>
        <div className={styles.brandGroup}>
          <span className={`material-symbols-outlined ${styles.brandIcon}`}>
            movie_edit
          </span>
          <span className={styles.brandName}>ReelFlow</span>
        </div>
        <div className={styles.headerRight}>
          <span className={styles.authBadge}>STUDIO AUTH</span>
          <button
            type="button"
            className={styles.helpBtn}
            onClick={() => setHelpOpen(!helpOpen)}
          >
            Help
          </button>
        </div>
      </header>

      {/* Help Banner Modal */}
      {helpOpen && (
        <div
          style={{
            backgroundColor: "var(--surface-container-high)",
            borderBottom: "1px solid var(--accent-gold-border)",
            padding: "12px 32px",
            fontSize: "13px",
            color: "var(--on-surface-variant)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <div>
            <strong style={{ color: "var(--accent-gold)" }}>Studio Auth Help:</strong>{" "}
            This workspace utilizes institutional allowlist authentication. For password reset or account recovery, please contact your workspace administrator.
          </div>
          <button
            type="button"
            onClick={() => setHelpOpen(false)}
            style={{
              color: "var(--outline)",
              cursor: "pointer",
              padding: "4px 8px",
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Main Grid Canvas */}
      <main className={styles.mainCanvas}>
        {/* Left Section: Architectural Brand Visual */}
        <section className={styles.leftSection}>
          <div className={styles.radialGridBg} />

          {/* Headline & Supporting Text Group */}
          <div className={styles.headlineGroup}>
            <div className={styles.engineBadge}>
              <div className={`${styles.pulseDot} animate-pulse`} />
              <span className={styles.engineBadgeText}>Concept-to-Video Engine</span>
            </div>
            <h1 className={styles.mainHeadline}>
              Turn ideas into stories worth watching.
            </h1>
            <p className={styles.subHeadline}>
              Create short educational videos from the concepts you want to explain.
            </p>
          </div>

          {/* Architectural Film Frame Composition */}
          <div className={styles.filmComposition}>
            {/* Frame 3 (Background Offset) */}
            <div className={styles.frameBack}>
              <div className={styles.frameBackHeader}>
                <span>SC_03 // KINEMATIC</span>
                <span>1080p · 24fps</span>
              </div>
            </div>

            {/* Frame 2 (Mid layer) */}
            <div className={styles.frameMid}>
              <div className={styles.frameMidHeader}>
                <span>
                  <span className={styles.passDot} />
                  RENDER PASS 2
                </span>
                <span>16:9 PROPORTION</span>
              </div>
            </div>

            {/* Frame 1 (Primary Active Film Box) */}
            <div className={styles.frameFront}>
              {/* Top Film Header Bar */}
              <div className={styles.filmHeader}>
                <div style={{ display: "flex", alignItems: "center" }}>
                  <span className={styles.canvBadge}>16:9 CANV</span>
                  <span className={styles.filmTimecode}>TC {timecode}</span>
                </div>
                <div className={styles.layerTag}>
                  <span>LAYER 01</span>
                  <div className={styles.layerDot} />
                </div>
              </div>

              {/* Viewport Center with Crop Marks and Waveform Visual */}
              <div className={styles.filmViewport}>
                <div className={styles.guideBoundaries}>
                  <div className={styles.guideCoords}>
                    <span>[X: 0000]</span>
                    <span>[Y: 1080]</span>
                  </div>
                  <div className={styles.guideCoords}>
                    <span>[EXP: REC709]</span>
                    <span>[OPT: 50mm]</span>
                  </div>
                </div>

                {/* Geometric Play Frame Glyph */}
                <div className={styles.playGlyph}>
                  <svg className={styles.playSvg} viewBox="0 0 24 24">
                    <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z" />
                  </svg>
                </div>
                <p className={styles.viewportText}>Documentary Scene Preview</p>
              </div>

              {/* Bottom Audio & Narration Cue Strip */}
              <div className={styles.audioStrip}>
                <div className={styles.audioStripLeft}>
                  <span className={`material-symbols-outlined ${styles.graphicEqIcon}`}>
                    graphic_eq
                  </span>
                  <span className={styles.audioCueText}>Synthesizing voice cue</span>
                </div>
                <div className={styles.waveformBars}>
                  <span className={styles.bar1} />
                  <span className={styles.bar2} />
                  <span className={styles.bar3} />
                  <span className={styles.bar4} />
                  <span className={styles.bar5} />
                </div>
              </div>
            </div>
          </div>

          {/* Studio Craft Attribution Footer */}
          <div className={styles.craftFooter}>
            <span>ARCHIVAL SCRIPT ENGINE</span>
            <span className={styles.footerDot}>•</span>
            <span>TACTILE PRECISION EDITING</span>
            <span className={styles.footerDot}>•</span>
            <span>VERSION 2.4.8-STUDIO</span>
          </div>
        </section>

        {/* Right Section: Compact Elevated Authentication Card */}
        <section className={styles.rightSection}>
          <div className={styles.authCard}>
            <div className={styles.topEdgeHighlight} />

            {/* Header */}
            <div className={styles.cardHeader}>
              <h2 className={styles.cardTitle}>Welcome back</h2>
              <p className={styles.cardSubtitle}>Sign in to continue creating.</p>
            </div>

            {/* Error Banner */}
            {showErrorBanner && (
              <div className={styles.errorBanner}>
                <span className={`material-symbols-outlined ${styles.errorBannerIcon}`}>
                  error
                </span>
                <div>
                  {serverError || "Unable to sign in. Check your details or contact your administrator."}
                </div>
              </div>
            )}

            {/* Expired Session Banner */}
            {showExpiredBanner && (
              <div className={styles.expiredBanner}>
                <span className={`material-symbols-outlined ${styles.expiredBannerIcon}`}>schedule</span>
                <div>
                  <strong>Session Expired</strong>
                  <p style={{ marginTop: "2px", opacity: 0.9 }}>
                    Your workspace session has expired or was revoked. Please sign in again.
                  </p>
                </div>
              </div>
            )}

            {/* Form */}
            <form className={styles.formArea} onSubmit={handleSubmit}>
              {/* Email Field */}
              <div className={styles.fieldGroup}>
                <label className={styles.fieldLabel} htmlFor="email">
                  Email address
                </label>
                <div className={styles.inputWrapper}>
                  <input
                    ref={emailInputRef}
                    id="email"
                    name="email"
                    type="email"
                    placeholder="creator@studio.com"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={styles.textInput}
                  />
                </div>
              </div>

              {/* Password Field */}
              <div className={styles.fieldGroup}>
                <label className={styles.fieldLabel} htmlFor="password">
                  Password
                </label>
                <div className={styles.inputWrapper}>
                  <input
                    id="password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    placeholder="••••••••••••"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={`${styles.textInput} ${styles.textInputWithToggle}`}
                  />
                  <button
                    type="button"
                    aria-label="Toggle password visibility"
                    className={styles.visibilityBtn}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    <span className={`material-symbols-outlined ${styles.visibilityIcon}`}>
                      {showPassword ? "visibility_off" : "visibility"}
                    </span>
                  </button>
                </div>
              </div>

              {/* Submit Button */}
              <div className={styles.submitAction}>
                <button
                  id="submit-btn"
                  type="submit"
                  disabled={isSubmitting}
                  className={styles.submitBtn}
                >
                  {isSubmitting && (
                    <span className={`animate-spin ${styles.spinner}`} />
                  )}
                  <span>{isSubmitting ? "Signing in..." : "Sign in"}</span>
                </button>
              </div>
            </form>

            {/* Recovery Notice */}
            <div className={styles.recoveryNotice}>
              <p>
                Forgot your password or account issues?{" "}
                <Link href="/forgot-password" className={styles.recoveryLink}>
                  Access recovery & help.
                </Link>
              </p>
            </div>

            {/* Pivot to Create Account */}
            <div style={{ textAlign: "center", marginTop: "16px", fontSize: "13px" }}>
              <span style={{ color: "var(--outline)" }}>Need an account? </span>
              <Link
                href="/sign-up"
                style={{
                  color: "var(--accent-gold)",
                  fontWeight: 500,
                  textDecoration: "none",
                }}
              >
                Create account →
              </Link>
            </div>

            {/* Workspace Identity Footer */}
            <div className={styles.workspaceFooterNotice}>
              Private workspace · ReelFlow
            </div>
          </div>

          {/* State Switcher Inspector Bar (non-production only) */}
          {process.env.NODE_ENV !== "production" && (
          <div className={styles.inspectorBar}>
            <span className={styles.inspectorLabel}>STATE:</span>
            <button
              type="button"
              className={`${styles.inspectorBtn} ${
                uiState === "default" ? styles.inspectorBtnActive : ""
              }`}
              onClick={() => handleStateChange("default")}
            >
              Default
            </button>
            <button
              type="button"
              className={`${styles.inspectorBtn} ${
                uiState === "focus" ? styles.inspectorBtnActive : ""
              }`}
              onClick={() => handleStateChange("focus")}
            >
              Focused
            </button>
            <button
              type="button"
              className={`${styles.inspectorBtn} ${
                uiState === "submitting" ? styles.inspectorBtnActive : ""
              }`}
              onClick={() => handleStateChange("submitting")}
            >
              Submitting
            </button>
            <button
              type="button"
              className={`${styles.inspectorBtn} ${
                uiState === "error" ? styles.inspectorBtnActive : ""
              }`}
              onClick={() => handleStateChange("error")}
            >
              Error
            </button>
            <button
              type="button"
              className={`${styles.inspectorBtn} ${
                uiState === "expired" ? styles.inspectorBtnActive : ""
              }`}
              onClick={() => handleStateChange("expired")}
            >
              Expired
            </button>
          </div>
          )}
        </section>
      </main>
    </div>
  );
}
