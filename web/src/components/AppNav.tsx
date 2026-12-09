"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import styles from "./AppNav.module.css";

interface AppNavProps {
  activeTab?: "my-videos" | "library" | "publishing" | "settings";
  projectName?: string;
  projectId?: string;
  activeStep?: 1 | 2 | 3 | 4;
  saveStatus?: "saving" | "saved" | "error" | "conflict";
  showBackToVideos?: boolean;
  rightSlot?: React.ReactNode;
}

export default function AppNav({
  activeTab,
  projectName,
  projectId = "p1",
  activeStep,
  saveStatus,
  showBackToVideos = false,
  rightSlot,
}: AppNavProps) {
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [userName, setUserName] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userInitials, setUserInitials] = useState<string>("•");

  useEffect(() => {
    // Cache session in sessionStorage so navigating between pages doesn't
    // re-fetch /api/session on every mount (no visual change — same data).
    const CACHE_KEY = "nav_session_v1";

    function applyUser(user: { name?: string; fullName?: string; email?: string }) {
      const resolvedName =
        user.name ||
        user.fullName ||
        (user.email ? user.email.split("@")[0] : "Creator");
      setUserName(resolvedName);
      const parts = resolvedName.trim().split(/\s+/);
      const initials =
        parts.length >= 2
          ? `${parts[0][0]}${parts[1][0]}`
          : parts[0] ? parts[0].slice(0, 2) : "C";
      setUserInitials(initials.toUpperCase());
      if (user.email) setUserEmail(user.email);
    }

    try {
      const cached = sessionStorage.getItem(CACHE_KEY);
      if (cached) {
        const data = JSON.parse(cached);
        if (data?.user) {
          applyUser(data.user);
          return; // skip network round-trip
        }
      }
    } catch {
      // sessionStorage unavailable — fall through to fetch
    }

    fetch("/api/session")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.user) {
          applyUser(data.user);
          try { sessionStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* quota */ }
        }
      })
      .catch(() => {});
  }, []);

  const steps = [
    { label: "Idea", num: 1, href: `/projects/${projectId}/idea` },
    { label: "Storyboard", num: 2, href: `/projects/${projectId}/storyboard` },
    { label: "Video", num: 3, href: `/projects/${projectId}/generating` },
    { label: "Publish", num: 4, href: `/projects/${projectId}/export` },
  ];

  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        {/* Brand */}
        <div className={styles.left}>
          <Link href="/dashboard" className={styles.brand}>
            <div className={styles.brandIcon}>
              <span className="material-symbols-outlined" style={{ fontSize: "19px" }}>movie_edit</span>
            </div>
            <span className={styles.brandName}>ReelFlow</span>
          </Link>

          {/* Breadcrumb for project screens */}
          {projectName && (
            <>
              <span className={styles.divider} />
              <nav className={styles.breadcrumb}>
                <Link href="/dashboard" className={styles.breadcrumbLink}>My videos</Link>
                <span className={styles.slash}>/</span>
                <span className={styles.breadcrumbCurrent}>{projectName}</span>
              </nav>
            </>
          )}

          {/* Dashboard nav tabs */}
          {activeTab && !projectName && (
            <>
              <span className={styles.divider} />
              <nav className={styles.navTabs}>
                <Link href="/dashboard" className={`${styles.navTab} ${activeTab === "my-videos" ? styles.navTabActive : ""}`}>
                  {activeTab === "my-videos" && <span className={styles.activeDot} />}
                  My videos
                </Link>
                <Link href="/library" className={`${styles.navTab} ${activeTab === "library" ? styles.navTabActive : ""}`}>
                  {activeTab === "library" && <span className={styles.activeDot} />}
                  Library
                </Link>
                <Link href="/publishing" className={`${styles.navTab} ${activeTab === "publishing" ? styles.navTabActive : ""}`}>
                  {activeTab === "publishing" && <span className={styles.activeDot} />}
                  Publishing
                </Link>
                <Link href="/settings" className={`${styles.navTab} ${activeTab === "settings" ? styles.navTabActive : ""}`}>
                  {activeTab === "settings" && <span className={styles.activeDot} />}
                  Settings
                </Link>
              </nav>
            </>
          )}
        </div>

        {/* Center: Stepper for project flows */}
        {activeStep && (
          <div className={styles.stepper}>
            {steps.map((step, i) => {
              const done = step.num < activeStep;
              const current = step.num === activeStep;
              const locked = step.num > activeStep;
              return (
                <React.Fragment key={step.num}>
                  {i > 0 && <span className={styles.stepConnector} />}
                  <Link
                    href={step.href}
                    style={{ textDecoration: "none" }}
                    className={`${styles.step} ${current ? styles.stepActive : done ? styles.stepDone : styles.stepLocked}`}
                  >
                    {done ? (
                      <span className={styles.stepBadgeDone}>
                        <span className="material-symbols-outlined" style={{ fontSize: "14px", fontVariationSettings: "'FILL' 1" }}>check</span>
                      </span>
                    ) : locked ? (
                      <span className={styles.stepBadgeLocked}>
                        <span className="material-symbols-outlined" style={{ fontSize: "13px" }}>lock</span>
                      </span>
                    ) : (
                      <span className={styles.stepBadgeCurrent}>{step.num}</span>
                    )}
                    <span className={styles.stepLabel}>{step.label}</span>
                    {current && <span className={styles.stepActivePill}>Active</span>}
                  </Link>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* Right */}
        <div className={styles.right}>
          {saveStatus && (
            <div className={styles.saveStatus} id="header-autosave-indicator">
              {saveStatus === "saved" && (
                <>
                  <span className="material-symbols-outlined" style={{ fontSize: "14px", color: "var(--accent-gold)" }}>check_circle</span>
                  <span>Saved</span>
                </>
              )}
              {saveStatus === "saving" && (
                <>
                  <span className="material-symbols-outlined" style={{ fontSize: "14px", color: "var(--primary)", animation: "spin 1.4s linear infinite" }}>progress_activity</span>
                  <span>Saving…</span>
                </>
              )}
              {saveStatus === "conflict" && (
                <>
                  <span className="material-symbols-outlined" style={{ fontSize: "14px", color: "var(--outline)" }}>sync_problem</span>
                  <span style={{ color: "var(--on-surface-variant)" }}>Version conflict</span>
                </>
              )}
              {saveStatus === "error" && (
                <>
                  <span style={{ width: "8px", height: "8px", borderRadius: "50%", backgroundColor: "#D4A373", display: "inline-block" }} />
                  <span style={{ color: "#D4A373", fontWeight: 500 }}>Save failed</span>
                </>
              )}
            </div>
          )}
          {showBackToVideos && (
            <Link href="/dashboard" className={styles.backLink}>
              <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>arrow_back</span>
              <span className={styles.backLinkText}>Back to my videos</span>
            </Link>
          )}
          {rightSlot}
          <Link href="#help" className={styles.helpLink}>Help</Link>

          {/* User Profile Menu */}
          <div className={styles.userMenuContainer}>
            <button
              className={styles.userMenuBtn}
              onClick={() => setUserMenuOpen(!userMenuOpen)}
              type="button"
              aria-label="User menu"
            >
              <div className={styles.userAvatar}>{userInitials}</div>
              <span className={styles.userName}>{userName || "Account"}</span>
              <span className="material-symbols-outlined" style={{ fontSize: "16px", color: "var(--outline)" }}>
                {userMenuOpen ? "expand_less" : "expand_more"}
              </span>
            </button>

            {userMenuOpen && (
              <div className={styles.userDropdown}>
                <div className={styles.userDropdownHeader}>
                  <div className={styles.userDropdownRole}>Workspace Operator</div>
                  <div className={styles.userDropdownEmail}>{userEmail || "Signed in"}</div>
                </div>
                <Link
                  href="/settings"
                  className={styles.userDropdownItem}
                  onClick={() => setUserMenuOpen(false)}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>settings</span>
                  Settings
                </Link>
                <Link
                  href="/settings/integrations"
                  className={styles.userDropdownItem}
                  onClick={() => setUserMenuOpen(false)}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>share</span>
                  Instagram
                </Link>
                <Link
                  href="/publishing"
                  className={styles.userDropdownItem}
                  onClick={() => setUserMenuOpen(false)}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>calendar_today</span>
                  Scheduled Queue
                </Link>
                <div className={styles.userDropdownDivider} />
                <Link
                  href="/sign-in"
                  className={styles.userDropdownSignOut}
                  onClick={() => setUserMenuOpen(false)}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>logout</span>
                  Sign out
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
