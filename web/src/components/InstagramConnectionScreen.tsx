"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import AppNav from "@/components/AppNav";

export type ConnectionUiState = "disconnected" | "connected" | "connecting" | "failure" | "disconnect-dialog";

interface ConnectionData {
  id: string;
  revision: number;
  state: "connected" | "expiring" | "reconnect_required" | "disconnected";
  account: {
    id: string;
    username: string;
    type: "BUSINESS" | "CREATOR";
  } | null;
  destinationEpoch: number;
  expiresAt: string | null;
  publishingAvailable: boolean;
  pendingIntentCount: number;
}

export default function InstagramConnectionScreen() {
  const [realConnection, setRealConnection] = useState<ConnectionData | null>(null);
  const [activeState, setActiveState] = useState<ConnectionUiState>("disconnected");
  const [isConnecting, setIsConnecting] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{ text: string; kind?: "success" | "error" | "conflict" } | null>(null);
  const [nowMs, setNowMs] = useState<number>(0);
  const [isSimulatorMode, setIsSimulatorMode] = useState<boolean>(false);

  const showToast = (text: string, kind: "success" | "error" | "conflict" = "success") => {
    setToastMessage({ text, kind });
    setTimeout(() => setToastMessage(null), 4000);
  };

  // 1. Fetch real connection on mount and parse query params from OAuth callback
  const loadConnection = async () => {
    try {
      const res = await fetch("/api/instagram/connection");
      if (res.ok) {
        const json = await res.json();
        const data: ConnectionData | null = json?.data || null;
        setRealConnection(data);
        setNowMs(Date.now());
        if (data && data.state === "connected" && data.account) {
          setActiveState("connected");
        } else {
          setActiveState("disconnected");
        }
      }
    } catch (err) {
      console.error("Failed to fetch connection:", err);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      await loadConnection();
      if (!active || typeof window === "undefined") return;

      // Parse URL status parameters if returning from Meta OAuth callback
      const params = new URLSearchParams(window.location.search);
      if (process.env.NODE_ENV !== "production" && params.get("simulator") === "true") {
        setIsSimulatorMode(true);
      }
      const status = params.get("status");
      const username = params.get("username");

      if (status === "connected") {
        setActiveState("connected");
        showToast(`Successfully connected @${username || "Instagram account"}`);
      } else if (status === "unsupported_account") {
        setActiveState("failure");
        setErrorMessage("Personal accounts are unsupported. Please switch to an Instagram Creator or Business account.");
        showToast("Personal accounts are unsupported. Please switch to Creator/Business.", "error");
      } else if (status === "conflict") {
        setActiveState("disconnected");
        showToast("This Instagram account is already connected to another workspace.", "conflict");
      } else if (status === "cancelled") {
        setActiveState("disconnected");
        showToast("Instagram authorization was cancelled.");
      } else if (status === "invalid_state" || status === "failed") {
        setActiveState("failure");
        setErrorMessage("Connection handshake interrupted. Please retry authorization.");
        showToast("Connection failed. Please retry authorization.", "error");
      }

      // Clean search params from URL address bar without reloading
      if (status) {
        const cleanUrl = window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // 2. Start OAuth Connect flow (calls I01 POST /api/instagram/connect)
  const handleConnect = async () => {
    setIsConnecting(true);
    setActiveState("connecting");

    try {
      const origin = window.location.origin;
      const res = await fetch("/api/instagram/connect", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
        },
        body: JSON.stringify({}),
      });

      if (res.status === 503) {
        setActiveState("failure");
        setErrorMessage("Instagram integration is currently unavailable.");
        showToast("Instagram integration is currently unavailable.", "error");
        setIsConnecting(false);
        return;
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setActiveState("failure");
        const msg = errJson?.error?.message || "Failed to initiate Instagram connection.";
        setErrorMessage(msg);
        showToast(msg, "error");
        setIsConnecting(false);
        return;
      }

      const resJson = await res.json();
      const authUrl = resJson?.data?.authorizationUrl;
      if (authUrl) {
        // Redirect browser to official Meta/Instagram OAuth dialog
        window.location.href = authUrl;
      } else {
        setActiveState("failure");
        setIsConnecting(false);
      }
    } catch {
      setActiveState("failure");
      setErrorMessage("Network error initiating connection.");
      showToast("Network error initiating connection.", "error");
      setIsConnecting(false);
    }
  };

  // 3. Confirm Disconnect (calls I04 DELETE /api/instagram/connection)
  const handleConfirmDisconnect = async () => {
    if (!realConnection) {
      setActiveState("disconnected");
      return;
    }

    setIsDisconnecting(true);
    try {
      const res = await fetch("/api/instagram/connection", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expectedRevision: realConnection.revision,
          confirmPausePending: true,
        }),
      });

      if (res.status === 409) {
        showToast("Connection state changed concurrently. Reloading...", "conflict");
        await loadConnection();
        setIsDisconnecting(false);
        return;
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        showToast(errJson?.error?.message || "Failed to disconnect Instagram.", "error");
        setIsDisconnecting(false);
        return;
      }

      const resJson = await res.json();
      setRealConnection(resJson.data?.connection || null);
      setActiveState("disconnected");
      showToast("Instagram account disconnected");
    } catch {
      showToast("Network error disconnecting account.", "error");
    } finally {
      setIsDisconnecting(false);
    }
  };

  const displayedUsername = realConnection?.account?.username || "creator_explains";
  const displayedType = realConnection?.account?.type || "Creator";
  const expiryDaysRemaining =
    realConnection?.expiresAt && nowMs > 0
      ? Math.max(0, Math.ceil((new Date(realConnection.expiresAt).getTime() - nowMs) / (1000 * 60 * 60 * 24)))
      : 58;

  return (
    <div className="min-h-screen bg-surface-container-lowest text-on-surface flex flex-col font-sans antialiased">
      <AppNav activeTab="settings" />

      {/* Main Work Area */}
      <div className="flex-1 flex flex-col min-w-0 bg-surface-container-lowest">
        {/* Top Header */}
        <header className="h-16 px-6 md:px-10 border-b border-outline-variant/60 flex items-center justify-between bg-surface-container-lowest/90 backdrop-blur-sm z-10">
          {/* Breadcrumbs */}
          <div className="flex items-center gap-2 text-xs font-medium">
            <Link href="/settings" className="text-outline hover:text-on-surface transition-colors">Settings</Link>
            <span className="text-outline-variant">/</span>
            <Link href="/settings/integrations" className="text-outline hover:text-on-surface transition-colors">Integrations</Link>
            <span className="text-outline-variant">/</span>
            <span className="text-primary font-semibold">Instagram Connection</span>
          </div>
          {/* Right status badge */}
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-surface-container-low border border-outline-variant text-xs text-on-surface-variant">
              <span className="w-2 h-2 rounded-full bg-radiant-amber animate-pulse"></span>
              <span>Workspace RF-PROD</span>
            </div>
          </div>
        </header>

        {/* Main Content Container */}
        <main className="flex-1 p-6 md:p-10 flex flex-col items-center justify-start overflow-y-auto">
          <div className="w-full max-w-4xl flex flex-col">
            {/* Interactive Prototype Preview State Bar (non-production ?simulator=true) */}
            {isSimulatorMode && (
              <div className="w-full mb-8 pb-4 border-b border-outline-variant/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-2 w-2 rounded-full bg-primary"></span>
                  <span className="text-xs uppercase tracking-wider text-outline font-semibold">
                    Prototype Preview State:
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-surface-container-low border border-outline-variant">
                  <button
                    type="button"
                    id="btn-state-disconnected"
                    onClick={() => setActiveState("disconnected")}
                    className={`state-tab-btn px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${activeState === "disconnected"
                      ? "text-white bg-surface-container-high shadow-sm"
                      : "text-outline hover:text-on-surface hover:bg-surface-container"
                      }`}
                  >
                    State A: Disconnected
                  </button>
                  <button
                    type="button"
                    id="btn-state-connected"
                    onClick={() => setActiveState("connected")}
                    className={`state-tab-btn px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${activeState === "connected"
                      ? "text-white bg-surface-container-high shadow-sm"
                      : "text-outline hover:text-on-surface hover:bg-surface-container"
                      }`}
                  >
                    State B: Connected (Active)
                  </button>
                  <button
                    type="button"
                    id="btn-state-connecting"
                    onClick={() => setActiveState("connecting")}
                    className={`state-tab-btn px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${activeState === "connecting"
                      ? "text-white bg-surface-container-high shadow-sm"
                      : "text-outline hover:text-on-surface hover:bg-surface-container"
                      }`}
                  >
                    State C: In Progress
                  </button>
                  <button
                    type="button"
                    id="btn-state-failure"
                    onClick={() => setActiveState("failure")}
                    className={`state-tab-btn px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${activeState === "failure"
                      ? "text-white bg-surface-container-high shadow-sm"
                      : "text-outline hover:text-on-surface hover:bg-surface-container"
                      }`}
                  >
                    State D: Failure
                  </button>
                  <button
                    type="button"
                    id="btn-state-disconnect-dialog"
                    onClick={() => setActiveState("disconnect-dialog")}
                    className={`state-tab-btn px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${activeState === "disconnect-dialog"
                      ? "text-white bg-surface-container-high shadow-sm"
                      : "text-outline hover:text-on-surface hover:bg-surface-container"
                      }`}
                  >
                    State E: Disconnect Dialog
                  </button>
                </div>
              </div>
            )}

            {/* Page Header */}
            <div className="w-full flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2 text-xs font-medium text-outline uppercase tracking-wider">
                  <span>Settings</span>
                  <span>/</span>
                  <span>Integrations</span>
                  <span>/</span>
                  <span className="text-primary">Instagram Connection</span>
                </div>
                <h1 className="font-heading text-2xl md:text-3xl font-bold text-on-surface tracking-tight mt-1">
                  Instagram connection
                </h1>
                <p className="text-sm text-on-surface-variant max-w-xl">
                  Connect your account to publish eligible educational videos as Reels.
                </p>
              </div>
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-surface-container-low border border-outline-variant text-on-surface-variant text-xs self-start md:self-auto">
                <span className="material-symbols-outlined text-primary text-[16px]">verified_user</span>
                <span>OAuth 2.0 Secure Token Handshake • Instagram Graph API</span>
              </div>
            </div>

            {/* Main State Container */}
            <div className="w-full relative min-h-[460px]">
              {/* ======================================================== */}
              {/* STATE A: DISCONNECTED */}
              {/* ======================================================== */}
              {activeState === "disconnected" && (
                <div
                  className="prototype-view flex flex-col items-center text-center p-8 md:p-12 rounded-2xl bg-surface-container-low border border-outline-variant shadow-xl relative overflow-hidden"
                  id="state-disconnected"
                >
                  {/* Subtle glow */}
                  <div className="absolute -top-24 -right-24 w-64 h-64 bg-primary/5 rounded-full blur-3xl pointer-events-none"></div>

                  {/* Instagram Camera Glyph */}
                  <div className="w-16 h-16 rounded-2xl bg-surface-container border border-outline-variant flex items-center justify-center mb-6 shadow-inner relative text-on-surface-variant">
                    <svg className="w-8 h-8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" viewBox="0 0 24 24">
                      <rect height="20" rx="5" ry="5" width="20" x="2" y="2"></rect>
                      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path>
                      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5"></line>
                    </svg>
                    <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-surface-container-low border border-outline-variant flex items-center justify-center text-outline">
                      <span className="material-symbols-outlined text-[12px]">link</span>
                    </span>
                  </div>

                  <h2 className="font-heading text-xl md:text-2xl font-bold text-on-surface mb-2">Connect your Instagram account</h2>
                  <p className="text-sm text-on-surface-variant max-w-lg mb-8 leading-relaxed">
                    Link your Instagram Professional (Creator or Business) account to publish approved 9:16 explainer Reels directly from ReelFlow studio.
                  </p>

                  {/* Primary Action CTA */}
                  <button
                    type="button"
                    onClick={handleConnect}
                    disabled={isConnecting}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-primary hover:bg-mint-spark text-obsidian-base font-semibold text-sm transition-all duration-200 flex items-center gap-2.5 shadow-lg shadow-primary/20 mb-4 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]">lock</span>
                    <span>{isConnecting ? "Connecting…" : "Connect Instagram"}</span>
                  </button>
                  <p className="text-xs text-outline max-w-md mb-8">
                    Authentication is handled directly through Meta&apos;s secure authorization dialog. ReelFlow never sees or stores your Instagram password.
                  </p>

                  {/* Feature Checklist Grid */}
                  <div className="w-full max-w-md pt-6 border-t border-outline-variant/60 flex flex-col gap-3 text-left">
                    <div className="flex items-center gap-3 text-on-surface-variant text-sm">
                      <span className="flex-shrink-0 w-5 h-5 rounded-full bg-primary/15 text-primary flex items-center justify-center">
                        <span className="material-symbols-outlined text-[13px] font-bold">check</span>
                      </span>
                      <span>Direct 9:16 Reels publishing with synced captions</span>
                    </div>
                    <div className="flex items-center gap-3 text-on-surface-variant text-sm">
                      <span className="flex-shrink-0 w-5 h-5 rounded-full bg-primary/15 text-primary flex items-center justify-center">
                        <span className="material-symbols-outlined text-[13px] font-bold">check</span>
                      </span>
                      <span>Cover frame &amp; video description sync</span>
                    </div>
                    <div className="flex items-center gap-3 text-on-surface-variant text-sm">
                      <span className="flex-shrink-0 w-5 h-5 rounded-full bg-primary/15 text-primary flex items-center justify-center">
                        <span className="material-symbols-outlined text-[13px] font-bold">check</span>
                      </span>
                      <span>Token refresh reminders before expiry</span>
                    </div>
                  </div>
                </div>
              )}

              {/* ======================================================== */}
              {/* STATE B: CONNECTED (ACTIVE) */}
              {/* ======================================================== */}
              {activeState === "connected" && (
                <div
                  className="prototype-view flex flex-col p-6 md:p-8 rounded-2xl bg-surface-container-low border border-outline-variant shadow-xl relative overflow-hidden"
                  id="state-connected"
                >
                  {/* Status Top Bar */}
                  <div className="flex flex-wrap items-center justify-between pb-6 border-b border-outline-variant/60 gap-3">
                    <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-full bg-[#13271c] border border-primary/30 text-primary">
                      <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-primary"></span>
                      </span>
                      <span className="text-xs font-semibold tracking-wide">Connected &amp; Active</span>
                    </div>
                    <span className="text-xs text-outline">
                      Verified today at 14:15 IST (Token valid for {expiryDaysRemaining} days)
                    </span>
                  </div>

                  {/* Account Details Bento */}
                  <div className="py-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
                    <div className="flex items-center gap-4">
                      {/* User Profile Avatar */}
                      <div className="relative w-16 h-16 rounded-full overflow-hidden border-2 border-primary/40 flex-shrink-0 bg-surface-container flex items-center justify-center font-bold text-base text-primary">
                        <span className="material-symbols-outlined text-[32px] text-primary">account_circle</span>
                      </div>
                      <div className="flex flex-col">
                        <div className="flex items-center gap-1.5">
                          <span className="font-heading text-lg text-on-surface font-bold">@{displayedUsername}</span>
                          <span className="material-symbols-outlined text-primary text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>verified</span>
                        </div>
                        <span className="text-xs text-on-surface-variant">Instagram {displayedType} Account • Linked to ReelFlow</span>
                        <div className="flex items-center gap-3 mt-1.5 text-outline text-xs">
                          <span className="flex items-center gap-1">
                            <span className="material-symbols-outlined text-[14px]">group</span>
                            48.2k followers
                          </span>
                          <span>•</span>
                          <span className="text-primary">Auto-sync enabled</span>
                        </div>
                      </div>
                    </div>

                    {/* Capability Badge Card */}
                    <div className="p-3.5 rounded-xl bg-surface-container-lowest border border-outline-variant max-w-xs w-full flex flex-col gap-1">
                      <div className="flex items-center gap-2 text-on-surface text-xs font-semibold">
                        <span className="material-symbols-outlined text-primary text-[16px]">movie</span>
                        <span>Publishing permissions</span>
                      </div>
                      <p className="text-[11px] text-outline">
                        Reels publishing permission active • Video metrics read-only
                      </p>
                    </div>
                  </div>

                  {/* Destination Target Preview */}
                  <div className="p-4 rounded-xl bg-surface-container-lowest border border-outline-variant mb-6 flex flex-col md:flex-row items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-lg bg-surface-container border border-outline-variant flex items-center justify-center text-primary">
                        <span className="material-symbols-outlined text-[20px]">video_library</span>
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-on-surface">Recent Target: 9:16 Vertical Video Feed</div>
                        <div className="text-xs text-outline">Primary reel destination configured for auto-uploading final renders</div>
                      </div>
                    </div>
                    <span className="text-xs font-medium text-primary bg-[#13271c] px-2.5 py-1 rounded-md border border-primary/20">Healthy Status</span>
                  </div>

                  {/* Footer Actions */}
                  <div className="pt-4 border-t border-outline-variant/60 flex flex-wrap items-center justify-between gap-4">
                    <button
                      type="button"
                      onClick={handleConnect}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface text-xs font-semibold transition-colors flex items-center gap-2 cursor-pointer border border-outline-variant"
                    >
                      <span className="material-symbols-outlined text-[16px] text-outline">refresh</span>
                      <span>Reconnect account</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveState("disconnect-dialog")}
                      className="min-h-[44px] px-4 py-2 rounded-xl text-error hover:bg-error-container/30 text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">link_off</span>
                      <span>Disconnect Instagram</span>
                    </button>
                  </div>
                </div>
              )}

              {/* ======================================================== */}
              {/* STATE C: CONNECTING IN-PROGRESS */}
              {/* ======================================================== */}
              {activeState === "connecting" && (
                <div
                  className="prototype-view flex flex-col items-center justify-center text-center p-12 md:p-16 rounded-2xl bg-surface-container-low border border-outline-variant shadow-xl"
                  id="state-connecting"
                >
                  <div className="relative w-14 h-14 mb-6 flex items-center justify-center">
                    <div className="absolute inset-0 rounded-full border-2 border-outline-variant"></div>
                    <div className="w-full h-full rounded-full border-2 border-primary border-t-transparent animate-spin"></div>
                    <span className="material-symbols-outlined text-primary text-[20px]">sync</span>
                  </div>
                  <h2 className="font-heading text-xl md:text-2xl font-bold text-on-surface mb-2">Connecting to Instagram…</h2>
                  <p className="text-sm text-on-surface-variant max-w-md mb-4 leading-relaxed">
                    Securely verifying credentials and linked Creator permissions with Meta servers. This will take just a few seconds.
                  </p>
                  <div className="px-3.5 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant text-outline text-xs flex items-center gap-2">
                    <span className="material-symbols-outlined text-[14px] text-primary">info</span>
                    <span>Please keep this window open while verification completes.</span>
                  </div>
                </div>
              )}

              {/* ======================================================== */}
              {/* STATE D: CONNECTION FAILURE */}
              {/* ======================================================== */}
              {activeState === "failure" && (
                <div
                  className="prototype-view flex flex-col p-8 md:p-10 rounded-2xl bg-surface-container-low border border-error/40 shadow-xl relative overflow-hidden"
                  id="state-failure"
                >
                  <div className="flex flex-col md:flex-row items-start gap-6 mb-6">
                    <div className="w-14 h-14 rounded-2xl bg-error-container/20 border border-error/30 flex items-center justify-center flex-shrink-0 text-error">
                      <span className="material-symbols-outlined text-[28px]">error_outline</span>
                    </div>
                    <div className="flex flex-col">
                      <div className="inline-flex items-center gap-2 text-error text-xs uppercase tracking-wider mb-1 font-semibold">
                        <span>Handshake Interrupted</span>
                      </div>
                      <h2 className="font-heading text-xl md:text-2xl font-bold text-on-surface mb-2">We couldn&apos;t connect your account.</h2>
                      <p className="text-sm text-on-surface-variant leading-relaxed mb-4">
                        {errorMessage || "Try connecting again. If the problem continues, return to your publishing settings."}
                      </p>
                      <div className="p-4 rounded-xl bg-surface-container-lowest border border-outline-variant text-on-surface-variant text-xs flex flex-col gap-1.5">
                        <span className="font-semibold text-on-surface flex items-center gap-1.5">
                          <span className="material-symbols-outlined text-radiant-amber text-[16px]">tips_and_updates</span>
                          Troubleshooting guidance:
                        </span>
                        <span className="text-outline">
                          Ensure your Instagram account is set to Professional (Creator or Business) and linked to an authorized Facebook Page with manage permissions.
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="pt-6 border-t border-outline-variant/60 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleConnect}
                      className="min-h-[44px] px-5 py-2.5 rounded-xl bg-primary hover:bg-mint-spark text-obsidian-base font-semibold text-sm transition-all flex items-center gap-2 cursor-pointer shadow-lg shadow-primary/20"
                    >
                      <span className="material-symbols-outlined text-[18px]">replay</span>
                      <span>Try again</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveState("disconnected")}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface text-sm font-semibold transition-colors cursor-pointer border border-outline-variant"
                    >
                      Back to settings
                    </button>
                  </div>
                </div>
              )}

              {/* ======================================================== */}
              {/* STATE E: DISCONNECT DIALOG MODAL */}
              {/* ======================================================== */}
              {activeState === "disconnect-dialog" && (
                <div className="prototype-view flex flex-col relative" id="state-disconnect-dialog">
                  {/* Background preview dummy card */}
                  <div className="p-6 rounded-2xl bg-surface-container-low/50 border border-outline-variant/40 opacity-30 blur-[1px] pointer-events-none mb-4 select-none">
                    <div className="flex items-center gap-4">
                      <div className="w-12 h-12 rounded-full bg-surface-container"></div>
                      <div className="flex flex-col gap-2">
                        <div className="w-32 h-4 bg-surface-container rounded"></div>
                        <div className="w-48 h-3 bg-surface-container/60 rounded"></div>
                      </div>
                    </div>
                  </div>
                  {/* Focused Dialog Card */}
                  <div className="w-full max-w-lg mx-auto p-6 md:p-8 rounded-2xl bg-surface-container-low border border-error/40 shadow-2xl relative z-10">
                    <div className="flex items-center gap-3 text-error mb-4">
                      <div className="w-10 h-10 rounded-xl bg-error-container/20 border border-error/30 flex items-center justify-center">
                        <span className="material-symbols-outlined text-[20px]">warning</span>
                      </div>
                      <h2 className="font-heading text-lg font-bold text-on-surface">Disconnect Instagram account?</h2>
                    </div>
                    <p className="text-sm text-on-surface-variant mb-6 leading-relaxed">
                      Disconnecting <strong className="text-on-surface font-semibold">@{displayedUsername}</strong> will prevent future publishing through this connection until re-authorized. Existing published Reels and scheduled posts will not be modified.
                    </p>
                    <div className="flex flex-col sm:flex-row items-center justify-end gap-3 pt-4 border-t border-outline-variant/60">
                      <button
                        type="button"
                        onClick={() => setActiveState("connected")}
                        className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface text-xs font-semibold transition-colors cursor-pointer border border-outline-variant text-center"
                      >
                        Keep connected
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmDisconnect}
                        disabled={isDisconnecting}
                        className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl bg-error-container hover:bg-red-700 text-white text-xs font-semibold transition-all cursor-pointer text-center flex items-center justify-center gap-2 shadow-lg shadow-error-container/30"
                      >
                        <span className="material-symbols-outlined text-[16px]">link_off</span>
                        <span>{isDisconnecting ? "Disconnecting…" : "Disconnect"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div
          className={`fixed bottom-6 right-6 px-4 py-3 rounded-xl border shadow-2xl flex items-center gap-3 z-50 text-xs font-semibold transition-all ${toastMessage.kind === "error" || toastMessage.kind === "conflict"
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
