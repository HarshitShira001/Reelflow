"use client";

import { useState } from "react";
import Link from "next/link";
import styles from "./ForgotPasswordScreen.module.css";

export default function ForgotPasswordScreen() {
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  return (
    <div className={styles.pageWrapper}>
      {/* Header */}
      <header className={styles.header}>
        <div className={styles.brand}>
          <div className={styles.brandIcon}>
            <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>movie_edit</span>
          </div>
          <span className={styles.brandName}>ReelFlow</span>
        </div>
        <div className={styles.headerRight}>
          <div className={styles.securityBadge}>
            <span className={styles.securityDot} />
            <span>SECURITY SUITE</span>
          </div>
          <a href="#help" className={styles.helpLink}>
            Help
            <span className="material-symbols-outlined" style={{ fontSize: "16px" }}>arrow_outward</span>
          </a>
        </div>
      </header>

      {/* Main */}
      <main className={styles.main}>
        <div className={styles.card}>
          {/* Icon + Heading */}
          <div className={styles.cardTop}>
            <div className={styles.lockIcon}>
              <span className="material-symbols-outlined" style={{ fontSize: "24px" }}>lock</span>
            </div>
            <h1 className={styles.heading}>Having trouble accessing your account?</h1>
            <p className={styles.subheading}>Let&apos;s help you get back to your workspace.</p>
          </div>

          {/* Error Banner */}
          {!bannerDismissed && (
            <div className={styles.errorBanner}>
              <span className="material-symbols-outlined" style={{ fontSize: "20px", color: "var(--error)", flexShrink: 0 }}>info</span>
              <div className={styles.bannerText}>
                Unable to sign in. Check your details or contact your administrator.
              </div>
              <button type="button" className={styles.dismissBtn} onClick={() => setBannerDismissed(true)}>
                DISMISS
              </button>
            </div>
          )}

          {/* Steps */}
          <div className={styles.stepsSection}>
            <div className={styles.stepsHeader}>
              <span className={styles.stepsLabel}>Try these steps</span>
              <span className={styles.stepsCode}>REC-02 // IT-SEC</span>
            </div>
            <ol className={styles.stepsList}>
              {[
                { title: "Check your email and password.", sub: "Ensure corporate domain format (e.g., name@organization.org)" },
                { title: "Use your authorized work account.", sub: "Only internal workspace identities hold active video rendering seats." },
                { title: "Contact your administrator if the problem continues.", sub: "Admins manage hardware credentials & team access policy." },
              ].map((step, i) => (
                <li key={i} className={styles.stepItem}>
                  <span className={styles.stepNum}>{i + 1}</span>
                  <div>
                    <p className={styles.stepTitle}>{step.title}</p>
                    <p className={styles.stepSub}>{step.sub}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          {/* Actions */}
          <div className={styles.actions}>
            <Link href="/sign-in" className={styles.backBtn}>
              <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>arrow_back</span>
              Back to sign in
            </Link>
            <p className={styles.adminPrompt}>
              Still having trouble?{" "}
              <button type="button" className={styles.adminLink} onClick={() => setShowAdminModal(true)}>
                Contact your administrator
                <span className="material-symbols-outlined" style={{ fontSize: "14px" }}>contact_support</span>
              </button>
            </p>
          </div>

          {/* Footer note */}
          <div className={styles.cardFooter}>
            <span className={styles.cardFooterLeft}>
              <span className="material-symbols-outlined" style={{ fontSize: "14px", color: "var(--secondary)" }}>verified_user</span>
              SAML 2.0 / SSO Gateway
            </span>
            <span className={styles.cardFooterRight}>PORTAL V2.4</span>
          </div>
        </div>
      </main>

      {/* Admin Modal */}
      {showAdminModal && (
        <div className={styles.modalOverlay} onClick={() => setShowAdminModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div className={styles.modalTitleGroup}>
                <div className={styles.modalIcon}>
                  <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>badge</span>
                </div>
                <h2 className={styles.modalTitle}>Internal Administrator Contact</h2>
              </div>
              <button type="button" className={styles.modalClose} onClick={() => setShowAdminModal(false)}>
                <span className="material-symbols-outlined" style={{ fontSize: "20px" }}>close</span>
              </button>
            </div>
            <p className={styles.modalBody}>
              Access to ReelFlow enterprise studios is provisioned via corporate identity directories.
            </p>
            <div className={styles.modalInfo}>
              <div className={styles.modalInfoRow}>
                <span className={styles.modalInfoLabel}>Direct Identity Desk</span>
                <span className={styles.modalInfoValue}>identity@reelflow.internal</span>
              </div>
              <div className={styles.modalInfoRow} style={{ borderTop: "1px solid rgba(64,73,69,0.2)", paddingTop: "8px" }}>
                <span className={styles.modalInfoLabel}>Internal Ticket Category</span>
                <span className={styles.modalInfoValue}>IT &gt; Video Compute Infrastructure &gt; Seat Allocation</span>
              </div>
            </div>
            <div className={styles.modalActions}>
              <button type="button" className={styles.modalDismiss} onClick={() => setShowAdminModal(false)}>Dismiss</button>
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <span>Private workspace · ReelFlow</span>
          <nav className={styles.footerNav}>
            <a href="#support">Support</a>
            <a href="#security">Security</a>
            <a href="#terms">Terms</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
