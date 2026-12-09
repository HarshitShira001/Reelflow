/**
 * ReelFlow — Design Tokens
 * Consistent visual identity across all Remotion components.
 */

export const tokens = {
  // ─── Colors ─────────────────────────────────────────────────────────────────
  color: {
    background: '#0d1117',       // Dark cinematic base
    surface: 'rgba(255,255,255,0.08)',   // Frosted glass card
    surfaceAlt: 'rgba(255,255,255,0.05)', // Subtler frosted card
    accent: '#00C4B4',           // Teal — primary brand (brightened for dark bg)
    accentLight: 'rgba(0,196,180,0.18)',
    accentDark: '#00857A',
    highlight: '#F59E0B',        // Amber — emphasis
    highlightLight: 'rgba(245,158,11,0.18)',
    text: {
      primary: '#F0F4F8',        // Near-white — readable on dark bg
      secondary: '#A8B8C8',      // Muted blue-grey
      muted: '#6B7A8D',
      onAccent: '#FFFFFF',
      onHighlight: '#1A1A1A',
    },
    caption: {
      bg: 'rgba(10, 12, 20, 0.90)',
      text: '#FFFFFF',
    },
    eliminated: '#4B5563',       // Grey for eliminated elements
    found: '#10B981',            // Green for found/success
    comparing: '#F59E0B',        // Amber for active comparison
    arrow: '#00C4B4',
    edge: 'rgba(255,255,255,0.15)',
    border: 'rgba(255,255,255,0.12)',
  },

  // ─── Typography ──────────────────────────────────────────────────────────────
  font: {
    // System fonts — no external requests during render
    family: {
      primary: "'DM Sans', 'Inter', 'Segoe UI', system-ui, sans-serif",
      mono: "'JetBrains Mono', 'Consolas', monospace",
    },
    size: {
      xs: 28,
      sm: 34,
      md: 42,
      lg: 54,
      xl: 68,
      xxl: 88,
      hero: 108,
    },
    weight: {
      regular: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
      extrabold: 800,
    },
    lineHeight: {
      tight: 1.2,
      normal: 1.5,
      relaxed: 1.7,
    },
  },

  // ─── Spacing ─────────────────────────────────────────────────────────────────
  spacing: {
    xs: 8,
    sm: 16,
    md: 32,
    lg: 48,
    xl: 64,
    xxl: 96,
  },

  // ─── Layout ──────────────────────────────────────────────────────────────────
  layout: {
    width: 1080,
    height: 1920,
    safeTop: 120,
    safeBottom: 220,    // Caption zone + bottom margin
    safeLeft: 60,
    safeRight: 60,
    captionHeight: 180,
    captionBottom: 80,
    contentArea: {
      top: 200,
      bottom: 320,
    },
  },

  // ─── Animation ────────────────────────────────────────────────────────────────
  animation: {
    durationFast: 8,      // frames
    durationNormal: 15,
    durationSlow: 24,
    durationEntrance: 20,
    stagger: 6,           // frames between staggered item reveals
    easeOut: [0.16, 1, 0.3, 1],    // Smooth deceleration
    easeInOut: [0.45, 0, 0.55, 1],
    spring: { damping: 18, stiffness: 200 },
    springBouncy: { damping: 12, stiffness: 220, mass: 0.8 },
    springGentle: { damping: 24, stiffness: 160 },
  },

  // ─── Diagram colors ──────────────────────────────────────────────────────────
  diagramColors: [
    '#00857A', // teal (brand)
    '#3B82F6', // blue
    '#F59E0B', // amber
    '#10B981', // emerald
    '#8B5CF6', // violet
    '#EF4444', // red
    '#06B6D4', // cyan
    '#F97316', // orange
  ],

  // ─── Borders & Radius ────────────────────────────────────────────────────────
  radius: {
    sm: 8,
    md: 16,
    lg: 24,
    xl: 36,
    pill: 999,
  },

  // ─── Shadows ─────────────────────────────────────────────────────────────────
  shadow: {
    sm: '0 2px 8px rgba(0,0,0,0.08)',
    md: '0 8px 24px rgba(0,0,0,0.12)',
    lg: '0 24px 48px rgba(0,0,0,0.18)',
  },
};
