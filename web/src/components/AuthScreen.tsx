"use client";

import React, { useState, useEffect } from "react";
import styles from "./AuthScreen.module.css";

type PrototypeState = "default" | "validated" | "loading" | "error";
type AuthMode = "create" | "signin";

export default function AuthScreen({ initialMode = "create" }: { initialMode?: AuthMode }) {
  const [authMode, setAuthMode] = useState<AuthMode>(initialMode);
  const [prototypeState, setPrototypeState] = useState<PrototypeState>("default");

  // Form Fields
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  // Visibility toggles
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Errors
  const [errors, setErrors] = useState<{
    fullName?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
  }>({});

  const [isLoading, setIsLoading] = useState(false);
  const [timecode, setTimecode] = useState("00:04:12:08");
  const [helpOpen, setHelpOpen] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // Subtle timecode animation for cinematic deck feel
  useEffect(() => {
    const timer = setInterval(() => {
      const now = new Date();
      const frames = Math.floor(now.getMilliseconds() / 41.6)
        .toString()
        .padStart(2, "0");
      const seconds = now.getSeconds().toString().padStart(2, "0");
      const minutes = now.getMinutes().toString().padStart(2, "0");
      setTimecode(`00:${minutes}:${seconds}:${frames}`);
    }, 200);
    return () => clearInterval(timer);
  }, []);

  const handleStateChange = (state: PrototypeState) => {
    setPrototypeState(state);

    if (state === "default") {
      setFullName("");
      setEmail("");
      setPassword("");
      setConfirmPassword("");
      setErrors({});
      setIsLoading(false);
    } else if (state === "validated") {
      setFullName("Elena Rostova");
      setEmail("elena.rostova@cambridge.edu");
      setPassword("V!deoStory2025");
      setConfirmPassword("V!deoStory2025");
      setErrors({});
      setIsLoading(false);
    } else if (state === "loading") {
      setFullName("Elena Rostova");
      setEmail("elena.rostova@cambridge.edu");
      setPassword("V!deoStory2025");
      setConfirmPassword("V!deoStory2025");
      setErrors({});
      setIsLoading(true);
    } else if (state === "error") {
      setFullName("");
      setEmail("elena@commercial-unverified.com");
      setPassword("short");
      setConfirmPassword("mismatch");
      setErrors({
        fullName: "Please enter your full legal or institutional name.",
        email: "Email domain not found in institutional allowlist registry.",
        password: "Password requires 10+ characters with one numeral.",
        confirmPassword: "Passwords do not match.",
      });
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);

    // Client-side validation
    const newErrors: typeof errors = {};

    if (authMode === "create" && !fullName.trim()) {
      newErrors.fullName = "Please enter your full legal or institutional name.";
    }

    if (!email.trim() || !email.includes("@")) {
      newErrors.email = "Please enter a valid email address.";
    }

    if (password.length < 10 || !/\d/.test(password)) {
      newErrors.password = "Password requires 10+ characters with one numeral.";
    }

    if (authMode === "create" && password !== confirmPassword) {
      newErrors.confirmPassword = "Passwords do not match.";
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      setPrototypeState("error");
      return;
    }

    // Call API
    setErrors({});
    setIsLoading(true);
    setPrototypeState("loading");

    try {
      const endpoint =
        authMode === "create" ? "/api/session/sign-up" : "/api/session/sign-in";

      const payload =
        authMode === "create"
          ? { fullName: fullName.trim(), email: email.trim(), password, confirmPassword }
          : { email: email.trim(), password };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok) {
        const msg = data?.error?.message || "An unexpected error occurred.";
        setServerError(msg);
        setIsLoading(false);
        setPrototypeState("error");
        return;
      }

      // Success — redirect to dashboard
      setPrototypeState("validated");
      setIsLoading(false);
      window.location.href = "/dashboard";
    } catch {
      setServerError("Network error. Please check your connection and try again.");
      setIsLoading(false);
      setPrototypeState("error");
    }
  };

  const isFieldValidated = (val: string, err?: string) => {
    return prototypeState === "validated" || (val.length > 0 && !err);
  };

  return (
    <div className={styles.pageWrapper}>
      {/* Top App Bar */}
      <header className={styles.topAppBar}>
        <div className={styles.brandGroup}>
          <span className={`material-symbols-outlined ${styles.brandIcon}`}>
            movie_edit
          </span>
          <span className={styles.brandName}>ReelFlow</span>
        </div>
        <div className={styles.topRightGroup}>
          <span className={styles.versionBadge}>Archival Suite v0.9</span>
          <button
            type="button"
            className={styles.helpLink}
            onClick={() => setHelpOpen(!helpOpen)}
            aria-label="Toggle Help Information"
          >
            <span>Help</span>
            <span className={`material-symbols-outlined ${styles.helpIcon}`}>
              help_outline
            </span>
          </button>
        </div>
      </header>

      {/* Help Modal / Banner if open */}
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
            <strong style={{ color: "var(--accent-gold)" }}>Allowlist Notice:</strong>{" "}
            Access to this educational archival instance is restricted to approved academic and institutional domains.
            For account provisioning or operator-assisted recovery, contact your system administrator.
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

      {/* Interactive State Dev Switcher Pill (non-production only) */}
      {process.env.NODE_ENV !== "production" && (
      <aside aria-label="Card State Preview" className={styles.devSwitcherBar}>
        <div className={styles.devSwitcherInner}>
          <div className={styles.devSwitcherLabel}>
            <span className={`material-symbols-outlined ${styles.tuneIcon}`}>
              tune
            </span>
            <span className={styles.switcherText}>
              Interactive Prototype State:
            </span>
          </div>
          <div className={styles.stateButtonGroup}>
            <button
              type="button"
              className={`${styles.stateBtn} ${
                prototypeState === "default" ? styles.stateBtnActive : ""
              }`}
              onClick={() => handleStateChange("default")}
            >
              Default
            </button>
            <button
              type="button"
              className={`${styles.stateBtn} ${
                prototypeState === "validated" ? styles.stateBtnActive : ""
              }`}
              onClick={() => handleStateChange("validated")}
            >
              Validated Form
            </button>
            <button
              type="button"
              className={`${styles.stateBtn} ${
                prototypeState === "loading" ? styles.stateBtnActive : ""
              }`}
              onClick={() => handleStateChange("loading")}
            >
              Loading
            </button>
            <button
              type="button"
              className={`${styles.stateBtn} ${
                prototypeState === "error" ? styles.stateBtnActive : ""
              }`}
              onClick={() => handleStateChange("error")}
            >
              Validation Errors
            </button>
          </div>
        </div>
      </aside>
      )}

      {/* Main Studio Content Layout: Two-Column Studio Architecture */}
      <main className={styles.mainLayout}>
        <div className={styles.studioGrid}>
          {/* Left Column: Editorial & Cinematic Visual Frame Anchor (7 Cols) */}
          <section className={styles.leftColumn}>
            {/* Header Branding & Typographic Hierarchy */}
            <div className={styles.headerBranding}>
              <div className={styles.engineBadge}>
                <span className={`${styles.pulseDot} animate-pulse`} />
                EDUCATIONAL EXPLAINER ENGINE
              </div>
              <h1 className={styles.mainHeading}>
                Turn ideas into stories worth watching.
              </h1>
              <p className={styles.mainDescription}>
                Create short educational videos from the concepts you want to explain.
              </p>
            </div>

            {/* Abstract Scene Composition Visual (Studio Letterbox Deck) */}
            <div className={styles.studioDeck}>
              {/* Optical Grid & Filmic Registration Marks */}
              <div className={styles.opticalGrid}>
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
                <div className={styles.opticalGridCell} />
              </div>

              {/* Top Telemetry Header */}
              <div className={styles.deckHeader}>
                <div className={styles.stageInfo}>
                  <span className={`${styles.stageDot} animate-pulse`} />
                  <span className={styles.stageText}>SEQUENCE STAGE: SYNTHESIS</span>
                </div>
                <div className={styles.timecodeInfo}>
                  <span>FPS: 24.00</span>
                  <span className={styles.tcText}>TC {timecode}</span>
                </div>
              </div>

              {/* Overlapping Studio Video Scene Cards */}
              <div className={styles.sceneCardsContainer}>
                {/* Scene 01 Card (Concept Framing) */}
                <div className={styles.sceneCardBack}>
                  <div className={styles.sceneCardHeader}>
                    <span className={styles.sceneTag}>Scene 01</span>
                    <span className={styles.sceneTimecode}>00:00 - 04:20</span>
                  </div>
                  <p className={styles.sceneTitle}>
                    Concept Framing: Entropy &amp; Logic Gates
                  </p>
                  <div className={styles.progressBarContainer}>
                    <div className={styles.progressBarFill} />
                  </div>
                  <div className={styles.sceneMetaRow}>
                    <span>SYNTHESIZING DURATION</span>
                    <span className={styles.durationVal}>4.2s</span>
                  </div>
                </div>

                {/* Scene 02 Card (Key Mechanics) Overlapping Front */}
                <div className={styles.sceneCardFront}>
                  <div className={styles.sceneCardHeader}>
                    <span className={styles.activeTag}>Scene 02 / Active</span>
                    <span className={styles.sceneTimecode} style={{ color: "var(--accent-gold)" }}>
                      Key Mechanics
                    </span>
                  </div>
                  <p className={styles.quoteText}>
                    “Every thermodynamic step dictates bit erasure cost.”
                  </p>
                  <div className={styles.audioPills}>
                    <span className={styles.voicePill}>
                      <span className={`material-symbols-outlined ${styles.voiceIcon}`}>
                        mic
                      </span>
                      Synthesized Voice
                    </span>
                    <span className={styles.pausePill}>
                      [1.2s pause]
                    </span>
                  </div>
                </div>
              </div>

              {/* Bottom Timeline Marker Anchor */}
              <div className={styles.deckFooter}>
                <div className={styles.audioStemInfo}>
                  <span className={`material-symbols-outlined ${styles.equalizerIcon}`}>
                    equalizer
                  </span>
                  <span>AUDIO STEMS: NEUTRAL SAGE (EN-US)</span>
                </div>
                <span className={styles.renderSpec}>1080p ARCHIVE RENDERING</span>
              </div>
            </div>

            {/* Archival Trust Badges */}
            <div className={styles.trustBadgesRow}>
              <span className={styles.trustItem}>
                <span className={`material-symbols-outlined ${styles.trustIcon}`}>
                  verified_user
                </span>
                ACADEMIC INTEGRITY STANDARDS
              </span>
              <span className={styles.trustItem}>
                <span className={`material-symbols-outlined ${styles.trustIcon}`}>
                  lock
                </span>
                RESTRICTED REPOSITORY ACCESS
              </span>
              <span className={styles.trustItem}>
                <span className={`material-symbols-outlined ${styles.trustIcon}`}>
                  shield
                </span>
                FERPA &amp; SOC2 ALIGNED
              </span>
            </div>
          </section>

          {/* Right Column: Elevated Soft Charcoal Registration Card (5 Cols) */}
          <section className={styles.rightColumn}>
            <div className={styles.authCard}>
              {/* Subtle Top Indicator Stripe */}
              <div className={styles.topIndicatorStripe} />

              {/* Card Header */}
              <div className={styles.cardHeader}>
                <h2 className={styles.cardTitle}>
                  {authMode === "create" ? "Create your account" : "Sign in to your account"}
                </h2>
                <p className={styles.cardSubtitle}>
                  {authMode === "create"
                    ? "Get started with ReelFlow."
                    : "Access your private workspace and generation pipeline."}
                </p>
              </div>

              {/* Server Error Banner */}
              {serverError && (
                <div style={{
                  backgroundColor: "rgba(147, 0, 10, 0.25)",
                  border: "1px solid var(--error)",
                  borderRadius: "8px",
                  padding: "10px 14px",
                  margin: "0 0 8px",
                  fontSize: "13px",
                  color: "var(--error)",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                }}>
                  <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>error</span>
                  {serverError}
                </div>
              )}

              {/* Form Area */}
              <form className={styles.formArea} noValidate onSubmit={handleSubmit}>
                {/* Full Name Input (Create Mode Only) */}
                {authMode === "create" && (
                  <div className={styles.fieldGroup}>
                    <label className={styles.fieldLabel} htmlFor="full_name">
                      Full name
                    </label>
                    <div className={styles.inputWrapper}>
                      <input
                        id="full_name"
                        name="full_name"
                        type="text"
                        placeholder="Elena Rostova"
                        value={fullName}
                        onChange={(e) => {
                          setFullName(e.target.value);
                          if (errors.fullName) setErrors({ ...errors, fullName: undefined });
                        }}
                        className={`${styles.textInput} ${
                          errors.fullName
                            ? styles.inputError
                            : isFieldValidated(fullName)
                            ? styles.inputValidated
                            : ""
                        }`}
                      />
                    </div>
                    {errors.fullName && (
                      <p className={styles.errorMessage}>
                        <span className={`material-symbols-outlined ${styles.errorIcon}`}>
                          error
                        </span>
                        {errors.fullName}
                      </p>
                    )}
                  </div>
                )}

                {/* Email Address Input */}
                <div className={styles.fieldGroup}>
                  <label className={styles.fieldLabel} htmlFor="email_address">
                    Email address
                  </label>
                  <div className={styles.inputWrapper}>
                    <input
                      id="email_address"
                      name="email_address"
                      type="email"
                      placeholder="elena@institution.edu"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (errors.email) setErrors({ ...errors, email: undefined });
                      }}
                      className={`${styles.textInput} ${
                        errors.email
                          ? styles.inputError
                          : isFieldValidated(email)
                          ? styles.inputValidated
                          : ""
                      }`}
                    />
                  </div>
                  {errors.email && (
                    <p className={styles.errorMessage}>
                      <span className={`material-symbols-outlined ${styles.errorIcon}`}>
                        error
                      </span>
                      {errors.email}
                    </p>
                  )}
                </div>

                {/* Password Input */}
                <div className={styles.fieldGroup}>
                  <div className={styles.labelRow}>
                    <label className={styles.fieldLabel} htmlFor="password">
                      Password
                    </label>
                    <span className={styles.fieldHint}>Min. 10 chars</span>
                  </div>
                  <div className={styles.inputWrapper}>
                    <input
                      id="password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      placeholder="••••••••••••"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (errors.password) setErrors({ ...errors, password: undefined });
                      }}
                      className={`${styles.textInput} ${styles.inputWithToggle} ${
                        errors.password
                          ? styles.inputError
                          : isFieldValidated(password)
                          ? styles.inputValidated
                          : ""
                      }`}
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
                  {errors.password && (
                    <p className={styles.errorMessage}>
                      <span className={`material-symbols-outlined ${styles.errorIcon}`}>
                        error
                      </span>
                      {errors.password}
                    </p>
                  )}
                </div>

                {/* Confirm Password Input (Create Mode Only) */}
                {authMode === "create" && (
                  <div className={styles.fieldGroup}>
                    <label className={styles.fieldLabel} htmlFor="confirm_password">
                      Confirm password
                    </label>
                    <div className={styles.inputWrapper}>
                      <input
                        id="confirm_password"
                        name="confirm_password"
                        type={showConfirmPassword ? "text" : "password"}
                        placeholder="••••••••••••"
                        value={confirmPassword}
                        onChange={(e) => {
                          setConfirmPassword(e.target.value);
                          if (errors.confirmPassword)
                            setErrors({ ...errors, confirmPassword: undefined });
                        }}
                        className={`${styles.textInput} ${styles.inputWithToggle} ${
                          errors.confirmPassword
                            ? styles.inputError
                            : isFieldValidated(confirmPassword)
                            ? styles.inputValidated
                            : ""
                        }`}
                      />
                      <button
                        type="button"
                        aria-label="Toggle confirm password visibility"
                        className={styles.visibilityBtn}
                        onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      >
                        <span className={`material-symbols-outlined ${styles.visibilityIcon}`}>
                          {showConfirmPassword ? "visibility_off" : "visibility"}
                        </span>
                      </button>
                    </div>
                    {errors.confirmPassword && (
                      <p className={styles.errorMessage}>
                        <span className={`material-symbols-outlined ${styles.errorIcon}`}>
                          error
                        </span>
                        {errors.confirmPassword}
                      </p>
                    )}
                  </div>
                )}

                {/* Primary Action Button */}
                <div className={styles.submitAction}>
                  <button
                    id="submit-btn"
                    type="submit"
                    disabled={isLoading}
                    className={styles.submitButton}
                  >
                    {isLoading && (
                      <svg
                        className={`animate-spin ${styles.spinner}`}
                        fill="none"
                        viewBox="0 0 24 24"
                        xmlns="http://www.w3.org/2000/svg"
                      >
                        <circle
                          style={{ opacity: 0.25 }}
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          style={{ opacity: 0.75 }}
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                          fill="currentColor"
                        />
                      </svg>
                    )}
                    <span>
                      {isLoading
                        ? authMode === "create"
                          ? "Creating account..."
                          : "Signing in..."
                        : authMode === "create"
                        ? "Create account"
                        : "Sign in"}
                    </span>
                  </button>
                </div>
              </form>

              {/* Operator-assisted recovery note for Sign-in mode */}
              {authMode === "signin" && (
                <p className={styles.recoveryNote}>
                  Need password reset? Internal accounts use operator-assisted recovery.
                </p>
              )}

              {/* Pivot Link (Create vs Sign in) */}
              <div className={styles.pivotContainer}>
                <p className={styles.pivotText}>
                  {authMode === "create" ? "Already have an account?" : "Need an account?"}
                  <button
                    type="button"
                    className={styles.pivotLink}
                    onClick={() => {
                      setAuthMode(authMode === "create" ? "signin" : "create");
                      setErrors({});
                    }}
                  >
                    <span>{authMode === "create" ? "Sign in" : "Create account"}</span>
                    <span className={`material-symbols-outlined ${styles.pivotArrow}`}>
                      arrow_forward
                    </span>
                  </button>
                </p>
              </div>

              {/* Institutional Allowlist Policy Disclaimer */}
              <div className={styles.disclaimerSection}>
                <p className={styles.disclaimerText}>
                  Private workspace · Registration subject to institutional allowlist.
                </p>
              </div>
            </div>
          </section>
        </div>
      </main>

      {/* Footer */}
      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <div>Private workspace · ReelFlow</div>
          <nav aria-label="Footer Navigation" className={styles.footerNav}>
            <a href="#support" className={styles.footerLink}>
              Support
            </a>
            <a href="#security" className={styles.footerLink}>
              Security
            </a>
            <a href="#terms" className={styles.footerLink}>
              Terms
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
