"use client";

import React, { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export type ProjectFilter = "all" | "drafts" | "ready" | "scheduled" | "published" | "needs_attention";

export interface ProjectView {
  id: string;
  title: string;
  revision: number;
  draftRevision: number;
  conversationId: string;
  currentStoryboardId: string | null;
  latestReadyVideoId: string | null;
  selectedVideoId: string | null;
  activeJobId: string | null;
  flags: {
    drafts: boolean;
    ready: boolean;
    scheduled: boolean;
    published: boolean;
    needsAttention: boolean;
  };
  createdAt: string;
  updatedAt: string;
  topic?: string | null;
  learningObjective?: string | null;
  durationSeconds?: number | null;
}

interface FilterTab {
  key: ProjectFilter;
  label: string;
}

const FILTER_TABS: FilterTab[] = [
  { key: "all", label: "All" },
  { key: "drafts", label: "Drafts" },
  { key: "ready", label: "Ready" },
  { key: "scheduled", label: "Scheduled" },
  { key: "published", label: "Published" },
  { key: "needs_attention", label: "Needs attention" },
];

function getTopicTheme(topic?: string | null, title?: string | null) {
  const text = `${topic || ""} ${title || ""}`.toLowerCase();
  const hasWord = (word: string) => new RegExp(`\\b${word}\\b`, "i").test(text);
  const hasAny = (words: string[]) => words.some((w) => hasWord(w));

  // 1. Mechanical, Electrical & Appliances (fans, motors, engines, mechanisms)
  if (
    hasAny([
      "fan", "fans", "motor", "engine", "gear", "gears", "machine", "turbine",
      "generator", "compressor", "pump", "battery", "circuit", "inverter", "ac",
      "refrigerator", "mechanical", "mechanism", "electrical", "hardware"
    ])
  ) {
    return {
      category: "Mechanical & Devices",
      icon: "precision_manufacturing",
      accent: "#E5A93C",
      accentBg: "rgba(229, 169, 60, 0.18)",
      gradient: "from-[#2A2113] via-[#1E1912] to-[#111412]",
    };
  }

  // 2. Computer Science, Algorithms & Data Structures
  if (
    hasAny([
      "algorithm", "algorithms", "sort", "sorting", "tree", "graph",
      "recursion", "array", "pointer", "database", "sql", "cache", "compiler",
      "coding", "software", "terminal"
    ]) ||
    text.includes("merge sort") ||
    text.includes("bubble sort") ||
    text.includes("binary search") ||
    text.includes("quick sort")
  ) {
    return {
      category: "Computer Science",
      icon: "terminal",
      accent: "#34D399",
      accentBg: "rgba(52, 211, 153, 0.18)",
      gradient: "from-[#10251B] via-[#131C17] to-[#111412]",
    };
  }

  // 3. Physics, Optics, Light & Energy
  if (
    hasAny([
      "light", "optics", "photon", "laser", "prism", "reflection", "refraction",
      "solar", "energy", "physics", "quantum", "electron", "gravity",
      "thermodynamics", "heat", "radiation", "wave", "frequency"
    ])
  ) {
    return {
      category: "Physics & Optics",
      icon: "flare",
      accent: "#FBBF24",
      accentBg: "rgba(251, 191, 36, 0.18)",
      gradient: "from-[#2A2312] via-[#1D1B13] to-[#111412]",
    };
  }

  // 4. Earth, Atmospheric, Water & Climate
  if (
    hasAny([
      "water", "rain", "cycle", "cloud", "clouds", "evaporation",
      "precipitation", "weather", "climate", "ocean", "river", "wind",
      "atmosphere", "earth", "geology"
    ]) ||
    text.includes("water cycle")
  ) {
    return {
      category: "Earth & Atmospheric",
      icon: "water_drop",
      accent: "#38BDF8",
      accentBg: "rgba(56, 189, 248, 0.18)",
      gradient: "from-[#102431] via-[#121A20] to-[#111412]",
    };
  }

  // 5. Biology, Medical, & Life Sciences
  if (
    hasAny([
      "biology", "photosynthesis", "cell", "cells", "dna", "gene", "virus",
      "bacteria", "heart", "digestion", "organ", "plant", "human", "ecology"
    ])
  ) {
    return {
      category: "Biology & Life Sciences",
      icon: "biotech",
      accent: "#10B981",
      accentBg: "rgba(16, 185, 129, 0.18)",
      gradient: "from-[#11241C] via-[#131C17] to-[#111412]",
    };
  }

  // 6. Astronomy & Space
  if (
    hasAny([
      "space", "moon", "lunar", "orbit", "star", "stars", "planet", "planets",
      "galaxy", "telescope", "cosmos", "astronomy", "nebula"
    ])
  ) {
    return {
      category: "Astronomy & Space",
      icon: "nightlight_round",
      accent: "#A78BFA",
      accentBg: "rgba(167, 139, 250, 0.18)",
      gradient: "from-[#1C1631] via-[#161422] to-[#111412]",
    };
  }

  // 7. Strict AI, Machine Learning & Deep Learning (whole-word check to avoid "explain" matching "ai")
  if (
    hasAny([
      "artificial intelligence", "deep learning", "neural", "neural network",
      "backprop", "backpropagation", "machine learning", "gradient descent",
      "transformer", "transformers", "llm", "gpt"
    ]) ||
    /\bai\b/i.test(text)
  ) {
    return {
      category: "Deep Learning & AI",
      icon: "psychology",
      accent: "#76B5A0",
      accentBg: "rgba(118, 181, 160, 0.18)",
      gradient: "from-[#11241C] via-[#161E1A] to-[#111412]",
    };
  }

  return {
    category: "Science & Education",
    icon: "auto_stories",
    accent: "#E5A93C",
    accentBg: "rgba(229, 169, 60, 0.18)",
    gradient: "from-[#1D2420] via-[#171B19] to-[#111412]",
  };
}

function formatDuration(seconds?: number | null): string {
  if (!seconds || seconds <= 0) return "--:--";
  const totalSec = Math.round(seconds);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatTimeAgo(dateStr: string): string {
  try {
    const diffMs = Date.now() - new Date(dateStr).getTime();
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} min ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} ${diffHr === 1 ? "hour" : "hours"} ago`;
    const diffDays = Math.floor(diffHr / 24);
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays} days ago`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`;
    return new Date(dateStr).toLocaleDateString("en-IN", { month: "short", day: "numeric" });
  } catch {
    return "Recently";
  }
}

const noopSubscribe = () => () => {};
const getSimulatorSnapshot = () =>
  process.env.NODE_ENV !== "production" &&
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("simulator") === "true";
const getSimulatorServerSnapshot = () => false;

export default function DashboardScreen() {
  const router = useRouter();

  // User Profile
  const [userName, setUserName] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userInitials, setUserInitials] = useState<string>("•");
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);

  // View state: 'active' (library grid) vs 'empty' (preview empty state)
  const [viewMode, setViewMode] = useState<"active" | "empty">("active");
  const isSimulatorMode = useSyncExternalStore(
    noopSubscribe,
    getSimulatorSnapshot,
    getSimulatorServerSnapshot
  );

  // Project data & filter
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [activeFilter, setActiveFilter] = useState<ProjectFilter>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Active card context menu
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  // Rename modal
  const [renameTarget, setRenameTarget] = useState<ProjectView | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [isRenaming, setIsRenaming] = useState(false);

  // Delete modal
  const [deleteTarget, setDeleteTarget] = useState<ProjectView | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const userMenuRef = useRef<HTMLDivElement>(null);

  // Load user session details
  useEffect(() => {
    fetch("/api/session")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.user) {
          const resolvedName =
            data.user.name ||
            data.user.fullName ||
            (data.user.email ? data.user.email.split("@")[0] : "Creator");
          setUserName(resolvedName);
          const parts = resolvedName.trim().split(/\s+/);
          const initials =
            parts.length >= 2
              ? `${parts[0][0]}${parts[1][0]}`
              : parts[0] ? parts[0].slice(0, 2) : "C";
          setUserInitials(initials.toUpperCase());
          if (data.user.email) {
            setUserEmail(data.user.email);
          }
        }
      })
      .catch(() => { });
  }, []);

  // Close menus on outside click
  useEffect(() => {
    const handleDocumentClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (userMenuRef.current && !userMenuRef.current.contains(target)) {
        setIsUserMenuOpen(false);
      }
      if (!target.closest("[data-menu-trigger]") && !target.closest("[data-menu-dropdown]")) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener("click", handleDocumentClick);
    return () => document.removeEventListener("click", handleDocumentClick);
  }, []);

  // Fetch projects from API
  const fetchProjects = useCallback(async (filter: ProjectFilter, cursor?: string | null) => {
    if (!cursor) {
      setIsLoading(true);
    } else {
      setIsLoadingMore(true);
    }
    setErrorMessage(null);

    try {
      const params = new URLSearchParams();
      params.set("limit", "12");
      params.set("filter", filter);
      if (cursor) {
        params.set("cursor", cursor);
      }

      const res = await fetch(`/api/projects?${params.toString()}`);
      if (!res.ok) {
        if (res.status === 401) {
          window.location.href = "/sign-in";
          return;
        }
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error?.message || "Unable to load projects from studio server.");
      }

      const json = await res.json();
      const newItems: ProjectView[] = json.data || [];
      const pageInfo = json.page || { nextCursor: null, hasMore: false };

      if (!cursor) {
        setProjects(newItems);
      } else {
        setProjects((prev) => [...prev, ...newItems]);
      }
      setNextCursor(pageInfo.nextCursor);
      setHasMore(pageInfo.hasMore);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error loading projects.";
      setErrorMessage(msg);
    } finally {
      setIsLoading(false);
      setIsLoadingMore(false);
    }
  }, []);

  // Initial fetch and on filter change
  useEffect(() => {
    Promise.resolve().then(() => fetchProjects(activeFilter, null));
  }, [activeFilter, fetchProjects]);

  // Load more pagination
  const handleLoadMore = () => {
    if (!hasMore || !nextCursor || isLoadingMore) return;
    fetchProjects(activeFilter, nextCursor);
  };

  // Create Video
  const handleCreateVideo = async (topicTitle?: string) => {
    setIsCreating(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: topicTitle || "Untitled video" }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error?.message || "Failed to create project.");
      }

      const data = await res.json();
      const newProj: ProjectView = data.data;
      router.push(`/projects/${newProj.id}/idea`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to create project.";
      setErrorMessage(msg);
      setIsCreating(false);
    }
  };

  // Sign out
  const handleSignOut = async () => {
    try {
      await fetch("/api/session/sign-out", { method: "POST" });
    } catch {
      // Ignore network errors on signout
    }
    window.location.href = "/sign-in";
  };

  // Rename Dialog Handlers
  const openRenameModal = (project: ProjectView) => {
    setOpenMenuId(null);
    setRenameTarget(project);
    setRenameTitle(project.title);
    setRenameError(null);
  };

  const handleConfirmRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;

    const trimmed = renameTitle.trim();
    if (!trimmed) {
      setRenameError("Please enter a valid title.");
      return;
    }

    setIsRenaming(true);
    setRenameError(null);

    try {
      const res = await fetch(`/api/projects/${renameTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision: renameTarget.revision,
          title: trimmed,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        if (res.status === 409) {
          setRenameError("This project was updated in another session. Refreshing list...");
          setTimeout(() => {
            setRenameTarget(null);
            fetchProjects(activeFilter, null);
          }, 1500);
          return;
        }
        throw new Error(data?.error?.message || "Failed to rename project.");
      }

      const updatedProj: ProjectView = data.data;
      setProjects((prev) =>
        prev.map((p) => (p.id === updatedProj.id ? updatedProj : p))
      );
      setRenameTarget(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Rename failed.";
      setRenameError(msg);
    } finally {
      setIsRenaming(false);
    }
  };

  // Delete Dialog Handlers
  const openDeleteModal = (project: ProjectView) => {
    setOpenMenuId(null);
    setDeleteTarget(project);
    setDeleteError(null);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;

    setIsDeleting(true);
    setDeleteError(null);

    try {
      const res = await fetch(`/api/projects/${deleteTarget.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision: deleteTarget.revision,
          confirm: true,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (res.status === 409) {
          setDeleteError("This project was modified in another tab. Refreshing list...");
          setTimeout(() => {
            setDeleteTarget(null);
            fetchProjects(activeFilter, null);
          }, 1500);
          return;
        }
        throw new Error(data?.error?.message || "Failed to delete project.");
      }

      setProjects((prev) => prev.filter((p) => p.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Delete failed.";
      setDeleteError(msg);
    } finally {
      setIsDeleting(false);
    }
  };

  // Helper to get card status styling & text
  const getCardPresentation = (p: ProjectView) => {
    const theme = getTopicTheme(p.topic, p.title);
    const duration = formatDuration(p.durationSeconds);
    const displayTitle =
      p.title && p.title !== "Untitled video"
        ? p.title
        : p.topic || "Untitled video";
    const displayDesc = p.learningObjective
      ? p.learningObjective
      : p.topic
        ? p.topic
        : "Custom educational video explainer.";

    if (p.activeJobId) {
      return {
        badgeLabel: "Rendering…",
        badgeClass: "bg-[#2A312D] text-primary border border-primary/20",
        pulseDot: true,
        isRendering: true,
        timecode: duration !== "--:--" ? duration : "0:00",
        tag: theme.category,
        theme,
        displayTitle,
        displayDesc,
        actionLeft: (
          <span className="text-body-sm font-body-sm text-outline flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[16px]">hourglass_top</span>
            Processing queue
          </span>
        ),
        actionRight: (
          <Link href={`/projects/${p.id}/generating`} className="text-label-md font-label-md text-outline hover:text-[#F0EBDD] transition-colors">
            View progress
          </Link>
        ),
      };
    }

    if (p.flags?.ready) {
      return {
        badgeLabel: "Ready",
        badgeClass: "bg-[#1E332B] text-primary border border-[#76B5A0]/25",
        pulseDot: false,
        solidDot: "#76B5A0",
        isRendering: false,
        timecode: duration !== "--:--" ? duration : "1:00",
        tag: theme.category,
        theme,
        displayTitle,
        displayDesc,
        actionLeft: (
          <Link href={`/projects/${p.id}/export`} className="text-body-sm font-body-sm text-primary hover:text-[#aff0d9] flex items-center gap-1.5 font-medium transition-colors">
            <span className="material-symbols-outlined text-[16px]">download</span>
            Export / Download
          </Link>
        ),
        actionRight: (
          <Link href={`/projects/${p.id}/generating`} className="text-label-md font-label-md text-outline hover:text-[#F0EBDD] transition-colors">
            Play video
          </Link>
        ),
      };
    }

    if (p.flags?.scheduled) {
      return {
        badgeLabel: "Scheduled",
        badgeClass: "bg-[#1E332B] text-secondary border border-secondary/20",
        icon: "schedule",
        isRendering: false,
        timecode: duration,
        tag: theme.category,
        theme,
        displayTitle,
        displayDesc,
        actionLeft: (
          <span className="text-label-caps font-label-caps text-on-surface-variant flex items-center gap-1">
            <span className="material-symbols-outlined text-[14px] text-outline">event</span>
            Scheduled reel
          </span>
        ),
        actionRight: (
          <Link href={`/projects/${p.id}/export`} className="text-label-md font-label-md text-outline hover:text-[#F0EBDD] transition-colors">
            Manage
          </Link>
        ),
      };
    }

    if (p.flags?.published) {
      return {
        badgeLabel: "Published",
        badgeClass: "bg-[#1E332B] text-primary border border-[#76B5A0]/30",
        solidDot: "#93d3bd",
        isRendering: false,
        timecode: duration,
        tag: theme.category,
        theme,
        displayTitle,
        displayDesc,
        actionLeft: (
          <Link href={`/projects/${p.id}/export`} className="text-body-sm font-body-sm text-[#F0EBDD] hover:text-primary flex items-center gap-1.5 font-medium transition-colors">
            <span className="material-symbols-outlined text-[16px]">share</span>
            Share
          </Link>
        ),
        actionRight: (
          <Link href={`/projects/${p.id}/export`} className="text-label-md font-label-md text-outline hover:text-[#F0EBDD] transition-colors">
            View details
          </Link>
        ),
      };
    }

    if (p.flags?.needsAttention) {
      return {
        badgeLabel: "Needs attention",
        badgeClass: "bg-[#3B1910]/40 text-tertiary border border-tertiary/25",
        solidDot: "#ffb5a1",
        isNeedsAttention: true,
        timecode: duration,
        tag: theme.category,
        theme,
        displayTitle,
        displayDesc,
        actionLeft: (
          <Link href={`/projects/${p.id}/storyboard`} className="text-body-sm font-body-sm text-tertiary hover:text-tertiary-fixed flex items-center gap-1.5 font-medium transition-colors">
            <span className="material-symbols-outlined text-[16px]">auto_fix_high</span>
            Review
          </Link>
        ),
        actionRight: (
          <Link href={`/projects/${p.id}/idea`} className="text-label-md font-label-md text-outline hover:text-[#F0EBDD] transition-colors">
            Edit draft
          </Link>
        ),
      };
    }

    // Default: Draft
    return {
      badgeLabel: "Draft",
      badgeClass: "bg-[#171A18] text-outline border border-outline-variant/30",
      solidDot: "#89938e",
      isDraft: true,
      timecode: duration,
      tag: theme.category,
      theme,
      displayTitle,
      displayDesc,
      actionLeft: (
        <Link href={`/projects/${p.id}/storyboard`} className="text-body-sm font-body-sm text-primary hover:text-[#aff0d9] flex items-center gap-1.5 font-medium transition-colors">
          <span className="material-symbols-outlined text-[16px]">edit_note</span>
          Edit script
        </Link>
      ),
      actionRight: (
        <Link href={`/projects/${p.id}/idea`} className="text-label-md font-label-md text-outline hover:text-[#F0EBDD] transition-colors">
          Open draft
        </Link>
      ),
    };
  };

  const showEmptyState = viewMode === "empty" || (!isLoading && projects.length === 0);

  return (
    <div className="bg-[#171A18] text-[#F0EBDD] font-body-md min-h-screen flex flex-col antialiased selection:bg-primary-container selection:text-on-primary-container">
      {/* TopAppBar (from Stitch Screen 04) */}
      <header className="w-full bg-surface dark:bg-surface border-b border-outline-variant/30 sticky top-0 z-40">
        <div className="flex justify-between items-center w-full px-space-md md:px-margin-desktop py-space-sm max-w-7xl mx-auto">
          {/* Brand & Navigation Cluster */}
          <div className="flex items-center gap-6">
            <Link className="flex items-center gap-2.5 group" href="/dashboard">
              <div className="w-8 h-8 rounded bg-[#e5a93c]/20 border border-[#e5a93c]/40 flex items-center justify-center text-[#ffc665] group-hover:border-[#ffc665] transition-colors duration-150">
                <span className="material-symbols-outlined text-[19px]">movie_edit</span>
              </div>
              <span className="text-headline-sm font-headline-sm font-medium text-on-surface dark:text-on-surface tracking-tight">
                ReelFlow
              </span>
            </Link>
            {/* Workspace Divider */}
            <span className="hidden sm:inline-block h-4 w-px bg-outline-variant/30" />
            {/* Primary Top Bar Link */}
            <nav className="hidden sm:flex items-center gap-4">
              <Link
                className="text-[#ffc665] font-medium text-label-md font-label-md flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#e5a93c]/15 border border-[#e5a93c]/30"
                href="/dashboard"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#e5a93c]" />
                My videos
              </Link>
            </nav>
          </div>

          {/* Trailing Action & User Avatar */}
          <div className="flex items-center gap-4">
            <a
              className="text-label-md font-label-md text-on-surface-variant dark:text-on-surface-variant hover:text-on-surface dark:hover:text-on-surface transition-colors duration-150 flex items-center gap-1"
              href="#help"
              onClick={(e) => {
                e.preventDefault();
                alert("ReelFlow Studio Help: Need assistance? Reach our engineering team at support@reelflow.ai");
              }}
            >
              <span className="material-symbols-outlined text-[16px]">help</span>
              Help
            </a>

            {/* User Profile Dropdown Anchor */}
            <div className="relative" ref={userMenuRef} id="user-menu-container">
              <button
                className="flex items-center gap-2 p-1 pl-1.5 pr-2 rounded bg-[#222824] border border-[#F0EBDD]/10 hover:border-[#76B5A0]/30 transition-all duration-150 text-left focus:outline-none cursor-pointer"
                id="user-menu-button"
                onClick={() => setIsUserMenuOpen((prev) => !prev)}
              >
                <div className="w-6 h-6 rounded bg-[#304D40] text-primary flex items-center justify-center text-label-caps font-label-caps font-semibold">
                  {userInitials || "•"}
                </div>
                <span className="text-body-sm font-body-sm text-[#F0EBDD] hidden md:inline">
                  {userName || "Account"}
                </span>
                <span className="material-symbols-outlined text-outline text-[16px]">
                  expand_more
                </span>
              </button>

              {/* Dropdown Menu */}
              {isUserMenuOpen && (
                <div
                  className="absolute right-0 mt-2 w-48 bg-[#222824] border border-[#F0EBDD]/10 rounded shadow-xl py-1 z-50"
                  id="user-dropdown"
                >
                  <div className="px-3 py-2 border-b border-[#F0EBDD]/10">
                    <p className="text-label-caps font-label-caps text-outline">WORKSPACE OPERATOR</p>
                    <p className="text-body-sm font-body-sm font-medium text-[#F0EBDD] truncate" title={userEmail || ""}>
                      {userEmail || "Signed in"}
                    </p>
                  </div>
                  <Link
                    className="flex items-center gap-2 px-3 py-2 text-body-sm font-body-sm text-on-surface-variant hover:bg-[#2A312D] hover:text-[#F0EBDD] transition-colors"
                    href="/settings"
                    onClick={() => setIsUserMenuOpen(false)}
                  >
                    <span className="material-symbols-outlined text-[16px]">settings</span>
                    Settings
                  </Link>
                  <Link
                    className="flex items-center gap-2 px-3 py-2 text-body-sm font-body-sm text-on-surface-variant hover:bg-[#2A312D] hover:text-[#F0EBDD] transition-colors"
                    href="/settings"
                    onClick={() => setIsUserMenuOpen(false)}
                  >
                    <span className="material-symbols-outlined text-[16px]">tune</span>
                    Studio Preferences
                  </Link>
                  <div className="h-px bg-[#F0EBDD]/10 my-1" />
                  <button
                    onClick={handleSignOut}
                    className="w-full text-left flex items-center gap-2 px-3 py-2 text-body-sm font-body-sm text-error hover:bg-[#2A312D] transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">logout</span>
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Body Content Canvas */}
      <main className="flex-1 max-w-7xl xl:max-w-[1440px] w-full mx-auto px-4 md:px-8 py-6">
        {/* Error notification banner */}
        {errorMessage && (
          <div className="mb-6 p-4 rounded-lg bg-error-container/40 border border-error/30 text-error flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-body-sm">
              <span className="material-symbols-outlined text-[18px]">error</span>
              <span>{errorMessage}</span>
            </div>
            <button
              onClick={() => fetchProjects(activeFilter, null)}
              className="text-label-caps font-semibold underline hover:text-[#ffdad6] cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Top Action & View State Switcher Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-space-lg border-b border-[#F0EBDD]/[0.08]">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="font-headline-lg text-headline-lg font-medium text-[#F0EBDD] tracking-tight">
                My videos
              </h1>
              <span className="px-2 py-0.5 rounded text-label-caps font-label-caps bg-[#222824] border border-[#F0EBDD]/10 text-on-surface-variant">
                {projects.length} {projects.length === 1 ? "project" : "projects"}
              </span>
            </div>
            <p className="font-body-md text-body-md text-on-surface-variant mt-1">
              Your ideas, turned into explainers.
            </p>
          </div>

          <div className="flex items-center gap-3">
            {/* View State Mode Switcher (Non-Production Simulator Harness Only) */}
            {isSimulatorMode && (
              <div className="bg-[#222824] border border-[#F0EBDD]/10 p-1 rounded flex items-center text-label-caps font-label-caps">
                <button
                  className={`px-2.5 py-1 rounded transition-all flex items-center gap-1 font-medium cursor-pointer ${viewMode === "active"
                    ? "bg-[#e5a93c] text-[#111412] border border-[#e5a93c]"
                    : "text-outline hover:text-on-surface"
                    }`}
                  id="view-active-btn"
                  onClick={() => setViewMode("active")}
                >
                  <span className="material-symbols-outlined text-[13px]">grid_view</span>
                  Active Library
                </button>
                <button
                  className={`px-2.5 py-1 rounded transition-all flex items-center gap-1 cursor-pointer ${viewMode === "empty"
                    ? "bg-[#2D4A3E] text-primary border border-[#76B5A0]/30 font-medium"
                    : "text-outline hover:text-on-surface"
                    }`}
                  id="view-empty-btn"
                  onClick={() => setViewMode("empty")}
                >
                  <span className="material-symbols-outlined text-[13px]">check_box_outline_blank</span>
                  Empty State
                </button>
              </div>
            )}

            {/* Primary CTA Button */}
            <button
              onClick={() => handleCreateVideo()}
              disabled={isCreating}
              className="bg-[#e5a93c] text-[#111412] hover:bg-[#ffc665] px-4 py-2 rounded text-body-md font-body-md font-medium flex items-center gap-2 transition-colors duration-150 shadow-sm font-semibold cursor-pointer disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[18px]">add</span>
              {isCreating ? "Creating…" : "+ Create video"}
            </button>
          </div>
        </div>

        {/* View Mode: Active Library */}
        {!showEmptyState && (
          <section className="pt-space-lg" id="library-section">
            {/* Filter Tabs Bar */}
            <div className="flex items-center justify-between gap-4 mb-space-lg">
              <div className="flex items-center gap-1 overflow-x-auto custom-scrollbar pb-2 sm:pb-0">
                {FILTER_TABS.map((tab) => {
                  const isActive = activeFilter === tab.key;
                  let count = 0;
                  if (tab.key === "all") count = projects.length;
                  else if (tab.key === "drafts") count = projects.filter((p) => p.flags?.drafts).length;
                  else if (tab.key === "ready") count = projects.filter((p) => p.flags?.ready).length;
                  else if (tab.key === "scheduled") count = projects.filter((p) => p.flags?.scheduled).length;
                  else if (tab.key === "published") count = projects.filter((p) => p.flags?.published).length;
                  else if (tab.key === "needs_attention") count = projects.filter((p) => p.flags?.needsAttention).length;

                  return (
                    <button
                      key={tab.key}
                      onClick={() => setActiveFilter(tab.key)}
                      className={`filter-tab px-3 py-1.5 rounded text-label-md font-label-md whitespace-nowrap flex items-center gap-1.5 transition-all cursor-pointer ${isActive
                        ? "bg-[#e5a93c] text-[#111412] border border-[#e5a93c] font-medium"
                        : "text-on-surface-variant hover:text-[#F0EBDD] hover:bg-[#222824]"
                        }`}
                    >
                      {tab.label}
                      <span
                        className={`text-label-caps font-label-caps px-1 rounded ${isActive
                          ? "text-[#111412] font-semibold bg-black/10"
                          : "text-outline"
                          }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Sort indicator */}
              <div className="hidden lg:flex items-center gap-1.5 text-label-caps font-label-caps text-outline">
                <span className="material-symbols-outlined text-[14px]">sort</span>
                <span>SORTED BY RECENT</span>
              </div>
            </div>

            {/* Loading Skeletons */}
            {isLoading && (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <div
                    key={n}
                    className="bg-[#222824] border border-[#F0EBDD]/[0.08] rounded-lg flex flex-col overflow-hidden animate-pulse"
                  >
                    <div className="w-full aspect-[16/10] bg-[#1d201e]" />
                    <div className="p-3.5 space-y-2">
                      <div className="h-3.5 bg-[#2A312D] rounded w-1/3" />
                      <div className="h-5 bg-[#2A312D] rounded w-3/4" />
                      <div className="h-3 bg-[#2A312D] rounded w-full" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Responsive Multi-Column Video Project Grid (Compact Dimensions) */}
            {!isLoading && (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
                {projects.map((project) => {
                  const pres = getCardPresentation(project);
                  const isMenuOpen = openMenuId === project.id;

                  return (
                    <article
                      key={project.id}
                      className="bg-[#222824] border border-[#F0EBDD]/[0.08] hover:border-[#76B5A0]/30 transition-all duration-200 rounded-lg flex flex-col group overflow-hidden shadow-sm hover:shadow-md"
                    >
                      {/* Compact 16:10 Thumbnail Box with Educational Visual Overlay */}
                      <div className={`relative w-full aspect-[16/10] bg-gradient-to-b ${pres.theme.gradient} overflow-hidden border-b border-[#F0EBDD]/[0.08]`}>
                        {/* Dynamic Geometric Motion Graphics Background */}
                        <div className="absolute inset-0 flex items-center justify-center opacity-20 pointer-events-none">
                          <div className="relative w-28 h-28">
                            <div className="absolute inset-0 rounded-full border border-dashed border-[#F0EBDD]/30 animate-[spin_30s_linear_infinite]" />
                            <div className="absolute inset-2.5 rounded-full border border-dotted border-[#76B5A0]/40 animate-[spin_20s_linear_infinite_reverse]" />
                            <div className="absolute inset-6 rounded-full border border-[#E5A93C]/25" />
                          </div>
                        </div>

                        {/* Central Visual Topic Emblem */}
                        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none p-3 text-center">
                          <div
                            className="w-11 h-11 rounded-xl flex items-center justify-center mb-1.5 shadow-md border border-[#F0EBDD]/15 backdrop-blur-md transition-transform duration-300 group-hover:scale-105"
                            style={{ backgroundColor: pres.theme.accentBg, color: pres.theme.accent }}
                          >
                            <span className="material-symbols-outlined text-[22px]">{pres.theme.icon}</span>
                          </div>
                          <span className="text-label-caps font-label-caps text-outline font-semibold tracking-wider uppercase text-[9px]">
                            {pres.theme.category}
                          </span>
                          <span className="text-xs font-medium text-[#F0EBDD] mt-0.5 max-w-[190px] line-clamp-1">
                            {pres.displayTitle}
                          </span>
                        </div>

                        {/* Timecode & Aspect Guide Watermarks */}
                        <div className="absolute top-2.5 left-2.5 flex items-center gap-1 z-10">
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[#111412]/85 backdrop-blur-sm border border-[#F0EBDD]/15 text-[#F0EBDD]">
                            {pres.timecode}
                          </span>
                          <span className="px-1 py-0.5 rounded text-[9px] font-semibold bg-[#111412]/85 border border-[#F0EBDD]/15 text-outline">
                            9:16
                          </span>
                        </div>

                        {/* Card Menu Trigger */}
                        <div className="absolute top-2.5 right-2.5 z-10" data-menu-dropdown>
                          <button
                            data-menu-trigger
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuId(isMenuOpen ? null : project.id);
                            }}
                            className="w-6 h-6 rounded bg-[#111412]/85 border border-[#F0EBDD]/15 text-on-surface-variant hover:text-[#F0EBDD] flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[15px]">more_vert</span>
                          </button>

                          {/* Context Dropdown */}
                          {isMenuOpen && (
                            <div className="absolute right-0 mt-1 w-36 bg-[#2A312D] border border-[#F0EBDD]/10 rounded shadow-xl py-1 z-20">
                              <Link
                                href={`/projects/${project.id}/idea`}
                                className="block px-3 py-1.5 text-xs text-[#F0EBDD] hover:bg-[#304D40]"
                              >
                                Open
                              </Link>
                              <button
                                onClick={() => openRenameModal(project)}
                                className="w-full text-left block px-3 py-1.5 text-xs text-[#F0EBDD] hover:bg-[#304D40] cursor-pointer"
                              >
                                Rename
                              </button>
                              <Link
                                href={`/projects/${project.id}/export`}
                                className="block px-3 py-1.5 text-xs text-[#F0EBDD] hover:bg-[#304D40]"
                              >
                                Download
                              </Link>
                              <div className="h-px bg-[#F0EBDD]/10 my-1" />
                              <button
                                onClick={() => openDeleteModal(project)}
                                className="w-full text-left px-3 py-1.5 text-xs text-error hover:bg-[#304D40] cursor-pointer"
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Live Rendering Overlay Glass Strip */}
                        {pres.isRendering && (
                          <div className="absolute inset-x-2.5 bottom-2 p-2 rounded bg-[#171A18]/90 border border-[#76B5A0]/25 backdrop-blur-sm z-10">
                            <div className="flex items-center justify-between text-[10px] mb-1">
                              <span className="text-primary flex items-center gap-1">
                                <span className="material-symbols-outlined text-[12px] animate-spin">
                                  progress_activity
                                </span>
                                Rendering
                              </span>
                              <span className="text-[#F0EBDD] font-mono text-[10px]">In progress</span>
                            </div>
                            <div className="w-full bg-[#222824] h-1 rounded-full overflow-hidden">
                              <div
                                className="bg-primary-container h-full rounded-full transition-all duration-300 animate-pulse"
                                style={{ width: "70%" }}
                              />
                            </div>
                          </div>
                        )}

                        {/* Issue Alert Badge for Needs Attention */}
                        {pres.isNeedsAttention && (
                          <div className="absolute inset-x-2.5 bottom-2 p-1.5 rounded bg-[#171A18]/90 border border-tertiary-container/30 backdrop-blur-sm flex items-center gap-1.5 z-10">
                            <span className="material-symbols-outlined text-[14px] text-tertiary">
                              warning
                            </span>
                            <div className="text-[10px] leading-tight">
                              <p className="text-[#F0EBDD] font-medium">Attention needed</p>
                            </div>
                          </div>
                        )}

                        {/* Standard Bottom Tag Overlay */}
                        {!pres.isRendering && !pres.isNeedsAttention && (
                          <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between pointer-events-none z-10">
                            <span
                              className={`text-[9px] font-semibold px-1.5 py-0.5 rounded ${pres.isDraft
                                ? "bg-[#171A18]/85 text-on-surface-variant border border-outline-variant/30"
                                : "bg-[#171A18]/85 text-primary border border-primary/20"
                                }`}
                            >
                              {pres.tag}
                            </span>
                            <span className="text-[9px] font-mono text-on-surface-variant/70">
                              1080×1920
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Card Body Metadata & Actions */}
                      <div className="p-3.5 flex-1 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${pres.badgeClass}`}
                            >
                              {pres.pulseDot && (
                                <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                              )}
                              {pres.solidDot && (
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{ backgroundColor: pres.solidDot }}
                                />
                              )}
                              {pres.icon && (
                                <span className="material-symbols-outlined text-[11px]">
                                  {pres.icon}
                                </span>
                              )}
                              {pres.badgeLabel}
                            </span>
                            <span className="text-[11px] text-outline">
                              {formatTimeAgo(project.updatedAt)}
                            </span>
                          </div>
                          <Link href={project.flags?.ready ? `/projects/${project.id}/generating` : `/projects/${project.id}/idea`}>
                            <h2 className="text-sm font-medium text-[#F0EBDD] group-hover:text-primary transition-colors line-clamp-1" title={pres.displayTitle}>
                              {pres.displayTitle}
                            </h2>
                          </Link>
                          <p className="text-xs text-on-surface-variant mt-0.5 line-clamp-1" title={pres.displayDesc}>
                            {pres.displayDesc}
                          </p>
                        </div>

                        <div className="pt-2 mt-2.5 border-t border-[#F0EBDD]/[0.06] flex items-center justify-between gap-2 text-xs">
                          {pres.actionLeft}
                          {pres.actionRight}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Load More Button */}
            {hasMore && (
              <div className="mt-8 flex justify-center">
                <button
                  onClick={handleLoadMore}
                  disabled={isLoadingMore}
                  className="bg-[#222824] border border-[#F0EBDD]/15 hover:border-[#76B5A0]/40 text-[#F0EBDD] px-6 py-2.5 rounded text-body-md font-medium transition-all flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {isLoadingMore ? (
                    <>
                      <span className="material-symbols-outlined text-[18px] animate-spin">
                        progress_activity
                      </span>
                      Loading more videos…
                    </>
                  ) : (
                    <>
                      <span className="material-symbols-outlined text-[18px]">expand_more</span>
                      Load more videos
                    </>
                  )}
                </button>
              </div>
            )}
          </section>
        )}

        {/* Empty State Container (from Stitch Screen 04 lines 628-656) */}
        {showEmptyState && (
          <section className="pt-space-xl" id="empty-state-section">
            <div className="max-w-xl mx-auto text-center py-16 px-6 bg-[#222824] border border-[#F0EBDD]/[0.08] rounded-xl">
              <div className="w-16 h-16 rounded-full bg-[#1E332B] border border-[#76B5A0]/25 mx-auto flex items-center justify-center text-primary mb-6">
                <span className="material-symbols-outlined text-[32px]">video_library</span>
              </div>
              <h2 className="text-headline-md font-headline-md text-[#F0EBDD] font-medium">
                Your first explainer starts here
              </h2>
              <p className="text-body-md font-body-md text-on-surface-variant mt-2 max-w-md mx-auto">
                Transform any scientific hypothesis, academic lecture note, or technical architecture into a cinematic short video.
              </p>

              {/* Prompt suggestion box */}
              <div className="mt-8 p-4 rounded bg-[#171A18] border border-[#F0EBDD]/10 text-left">
                <span className="text-label-caps font-label-caps text-outline block mb-1">
                  SUGGESTED EXPLAINER SEED
                </span>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-body-md font-body-md text-[#F0EBDD]">
                    “How does rain form?”
                  </span>
                  <button
                    onClick={() => handleCreateVideo("How does rain form?")}
                    className="text-label-md font-label-md text-primary hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    Use topic
                    <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                  </button>
                </div>
              </div>

              <div className="mt-8 flex items-center justify-center gap-3">
                <button
                  onClick={() => handleCreateVideo()}
                  className="bg-[#e5a93c] text-[#111412] hover:bg-[#ffc665] px-5 py-2.5 rounded text-body-md font-body-md font-medium transition-colors shadow-sm flex items-center gap-2 font-semibold cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">add</span>
                  Create your first video
                </button>
                <button
                  onClick={() => setViewMode("active")}
                  className="text-body-sm font-body-sm text-outline hover:text-[#F0EBDD] px-3 py-2 cursor-pointer"
                >
                  Return to library
                </button>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* Rename Dialog Modal */}
      {renameTarget && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#222824] border border-[#F0EBDD]/15 rounded-xl max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-headline-sm font-headline-sm font-medium text-[#F0EBDD] mb-2">
              Rename project
            </h3>
            <p className="text-body-sm text-on-surface-variant mb-4">
              Enter a new title for this explainer video.
            </p>

            <form onSubmit={handleConfirmRename}>
              <input
                type="text"
                autoFocus
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
                maxLength={100}
                className="w-full bg-[#171A18] border border-[#F0EBDD]/20 focus:border-primary text-[#F0EBDD] px-3 py-2 rounded text-body-md focus:outline-none mb-2"
                placeholder="Explainer title"
              />

              {renameError && (
                <p className="text-error text-body-sm mb-3">{renameError}</p>
              )}

              <div className="flex justify-end gap-3 mt-4">
                <button
                  type="button"
                  onClick={() => setRenameTarget(null)}
                  disabled={isRenaming}
                  className="px-4 py-2 text-body-sm text-outline hover:text-[#F0EBDD] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRenaming}
                  className="px-4 py-2 bg-[#e5a93c] text-[#111412] hover:bg-[#ffc665] rounded text-body-sm font-medium cursor-pointer font-semibold disabled:opacity-60"
                >
                  {isRenaming ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#222824] border border-error/30 rounded-xl max-w-md w-full p-6 shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-error-container/30 border border-error/40 flex items-center justify-center text-error mb-4">
              <span className="material-symbols-outlined text-[24px]">delete</span>
            </div>
            <h3 className="text-headline-sm font-headline-sm font-medium text-[#F0EBDD] mb-2">
              Delete project?
            </h3>
            <p className="text-body-sm text-on-surface-variant mb-4">
              Are you sure you want to delete <strong className="text-[#F0EBDD]">“{deleteTarget.title}”</strong>? This will permanently remove the project and its scene scripts. This action cannot be undone.
            </p>

            {deleteError && (
              <p className="text-error text-body-sm mb-3">{deleteError}</p>
            )}

            <div className="flex justify-end gap-3 mt-4">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={isDeleting}
                className="px-4 py-2 text-body-sm text-outline hover:text-[#F0EBDD] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="px-4 py-2 bg-error text-on-error hover:bg-[#ffdad6] rounded text-body-sm font-medium cursor-pointer font-semibold disabled:opacity-60"
              >
                {isDeleting ? "Deleting…" : "Delete project"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Footer (from Stitch Screen 04) */}
      <footer className="w-full bg-surface dark:bg-surface border-t border-outline-variant/20 mt-auto">
        <div className="flex flex-col sm:flex-row justify-between items-center w-full px-space-md md:px-margin-desktop py-space-md max-w-7xl mx-auto text-label-caps font-label-caps">
          <div className="text-label-caps font-label-caps text-outline mb-2 sm:mb-0">
            Private workspace · ReelFlow
          </div>
          <div className="flex items-center gap-6">
            <a
              className="text-outline dark:text-outline hover:text-on-surface-variant dark:hover:text-on-surface-variant transition-colors duration-150"
              href="#"
            >
              Support
            </a>
            <a
              className="text-outline dark:text-outline hover:text-on-surface-variant dark:hover:text-on-surface-variant transition-colors duration-150"
              href="#"
            >
              Security
            </a>
            <a
              className="text-outline dark:text-outline hover:text-on-surface-variant dark:hover:text-on-surface-variant transition-colors duration-150"
              href="#"
            >
              Terms
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
