/**
 * ReelFlow — Remotion Scene Components
 * Professional motion graphics for educational content.
 */
import React from 'react';
import { AbsoluteFill, useCurrentFrame, interpolate, spring, OffthreadVideo, Img } from 'remotion';
import { tokens } from './tokens.js';

const { color, font, spacing, layout, animation, radius, shadow, diagramColors } = tokens;

// â”€â”€â”€ Easing helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function easeOut(frame, start, duration, from, to) {
  return interpolate(frame, [start, start + duration], [from, to], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: t => 1 - Math.pow(1 - t, 3),
  });
}

function springVal(frame, start, { damping = 18, stiffness = 200, mass = 1 } = {}) {
  return spring({
    frame: frame - start,
    fps: 30,
    config: { damping, stiffness, mass },
    durationInFrames: 30,
  });
}

function fadeIn(frame, startFrame, durationFrames = 12) {
  return interpolate(frame, [startFrame, startFrame + durationFrames], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
}

function springBouncy(frame, start) {
  return spring({ frame: frame - start, fps: 30, config: { damping: 12, stiffness: 220, mass: 0.8 }, durationInFrames: 30 });
}

// Animate a numeric string value from 0 up to its final number
function countUp(frame, startFrame, durationFrames, targetValue) {
  const progress = interpolate(frame, [startFrame, startFrame + durationFrames], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: t => 1 - Math.pow(1 - t, 3),
  });
  return Math.round(progress * targetValue);
}

// ─── Visibility & Normalization Helpers ────────────────────────────────────────

/**
 * Only gate an element's reveal on resolvedEvents when at least one reveal event
 * specifically targets that elementId. Unrelated events never lock other items hidden.
 */
function isElementRevealed(resolvedEvents, elementId, frame, sceneStartFrame, actions = ['reveal', 'highlight', 'emphasize']) {
  if (!resolvedEvents || resolvedEvents.length === 0) return true;
  const targeted = resolvedEvents.filter(e =>
    e.targetId === elementId && actions.includes(e.action)
  );
  if (targeted.length === 0) return true;
  return targeted.some(e => frame >= e.startFrame - sceneStartFrame);
}

/**
 * Normalize step objects across Gemini variations ({ label } vs { title, description, step, icon }).
 */
function normalizeStepsList(rawSteps, prefix = 'step') {
  return rawSteps.map((s, idx) => {
    if (typeof s === 'string') {
      return { id: `${prefix}-${idx + 1}`, label: s, detail: '', icon: null };
    }
    const rawId = s?.id || (s?.step !== undefined ? `${prefix}-${String(s.step)}` : `${prefix}-${idx + 1}`);
    const label = s?.label || s?.title || s?.name || s?.heading || s?.text || `Step ${idx + 1}`;
    const detail = s?.detail || s?.description || s?.subtitle || '';
    return {
      ...s,
      id: String(rawId),
      label: String(label),
      detail: detail ? String(detail) : '',
      icon: s?.icon || null,
    };
  });
}

function resolveDisplayHeading(scene, fallback = 'Overview') {
  const title = scene?.title?.trim() || '';
  const kicker = scene?.kicker?.trim() || '';
  if (title && !/^scene\s*\d+$/i.test(title)) return title;
  if (kicker) return kicker;
  return title || fallback;
}

function splitNarrationSentences(narration) {
  return (narration || '')
    .split(/(?<=[.?!])\s+/)
    .map(s => s.trim())
    .filter(Boolean);
}

function resolveSequentialSteps(scene, prefix, labelWordCount = 4) {
  let rawSteps = scene.visual?.data?.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    if (Array.isArray(scene.visual?.data?.stages) && scene.visual.data.stages.length > 0) {
      rawSteps = scene.visual.data.stages;
    } else if (Array.isArray(scene.visual?.data?.items) && scene.visual.data.items.length > 0) {
      rawSteps = scene.visual.data.items;
    } else {
      const sents = splitNarrationSentences(scene.narration);
      if (sents.length >= 2) {
        rawSteps = sents.slice(0, 4).map((sentence, idx) => {
          const words = sentence.split(' ');
          const label = words.slice(0, labelWordCount).join(' ').replace(/[,;:]$/, '');
          const detail = words.length > labelWordCount
            ? words.slice(labelWordCount).join(' ')
            : (prefix === 'step' ? sentence : '');
          return {
            id: `${prefix}-${idx + 1}`,
            label: label.charAt(0).toUpperCase() + label.slice(1),
            detail,
          };
        });
      } else {
        rawSteps = [
          {
            id: `${prefix}-1`,
            label: resolveDisplayHeading(scene, prefix === 'step' ? 'Step 1' : 'Key Step'),
            detail: scene.narration || '',
          },
        ];
      }
    }
  }
  return normalizeStepsList(rawSteps, prefix);
}

function hexToRgba(hex, alpha) {
  const parts = hex.replace('#', '').match(/.{2}/g);
  if (!parts) return `rgba(255,255,255,${alpha})`;
  return `rgba(${parts.map(h => parseInt(h, 16)).join(',')},${alpha})`;
}

const SAFE_CONTAINER_BASE = {
  position: 'absolute',
  top: layout.safeTop,
  bottom: layout.safeBottom,
  left: layout.safeLeft,
  right: layout.safeRight,
  display: 'flex',
  flexDirection: 'column',
  zIndex: 10,
};

// ─── AmbientBackground ───────────────────────────────────────────────────────
// Renders a looping video or image as a full-screen ambient backdrop.
// Used by non-cinematic scenes (algorithm, science-diagram, process, etc.)
// to give visual richness without competing with the foreground content.

export function AmbientBackground({ videoUrl, imageUrl, opacity = 0.85 }) {
  if (videoUrl) {
    return (
      <AbsoluteFill style={{ zIndex: 0 }}>
        <OffthreadVideo
          src={videoUrl}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            filter: 'brightness(0.65)',
            transform: 'scale(1.02)',
            opacity,
          }}
          muted
        />
      </AbsoluteFill>
    );
  }
  if (imageUrl) {
    return (
      <AbsoluteFill style={{ zIndex: 0 }}>
        <Img
          src={imageUrl}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            filter: 'brightness(0.75)',
            transform: 'scale(1.02)',
            opacity,
          }}
        />
      </AbsoluteFill>
    );
  }
  return null;
}

// ─── Scene Background ────────────────────────────────────────────────────────

export function SceneBackground({ scene, gradient = false, accentBar = false, ambientOpacity = 0.85 }) {
  const isCinematic = scene?.visual?.component === 'cinematic';
  const bgVideo = isCinematic ? (scene?.visual?.data?.bgVideoUrl || scene?.visual?.data?.videoUrl) : null;
  const bgImage = scene?.visual?.data?.bgImageUrl || scene?.visual?.data?.imageUrl || null;
  const hasVideo = !!bgVideo;
  const hasImage = !hasVideo && !!bgImage;

  return (
    <AbsoluteFill style={{ background: '#090d16' }}>
      {/* Dark slate canvas base */}
      <div style={{
        position: 'absolute', inset: 0,
        background: 'linear-gradient(180deg, #090d16 0%, #0f172a 100%)',
        zIndex: 0,
      }} />

      {/* Cinematic full-motion background video */}
      {hasVideo && (
        <AmbientBackground videoUrl={bgVideo} opacity={ambientOpacity} />
      )}
      {hasVideo && (
        <div style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, rgba(10,12,20,0.45) 0%, rgba(10,12,20,0.35) 50%, rgba(10,12,20,0.60) 100%)',
          zIndex: 0,
        }} />
      )}

      {/* Real-world contextual photography backdrop for diagram/flow/process scenes */}
      {hasImage && (
        <AmbientBackground imageUrl={bgImage} opacity={0.62} />
      )}
      {hasImage && (
        <div style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, rgba(9,13,22,0.58) 0%, rgba(9,13,22,0.42) 48%, rgba(9,13,22,0.72) 100%)',
          zIndex: 0,
        }} />
      )}

      {/* Technical blueprint grid for crisp diagrammatic precision & depth */}
      <div style={{
        position: 'absolute', inset: 0,
        backgroundImage: 'radial-gradient(circle, rgba(56, 189, 248, 0.14) 1px, transparent 1px)',
        backgroundSize: '32px 32px',
        zIndex: 1,
        pointerEvents: 'none',
      }} />

      {/* Top accent bar for clean section definition */}
      {accentBar && (
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, height: 4,
          background: `linear-gradient(90deg, ${color.accent} 0%, #38bdf8 100%)`,
          zIndex: 3,
        }} />
      )}
    </AbsoluteFill>
  );
}

// ─── Caption Overlay â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export function CaptionOverlay({ captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  const absoluteFrame = frame + sceneStartFrame;

  const activeCaptions = captions.filter(cap =>
    absoluteFrame >= cap.startFrame && absoluteFrame < cap.endFrame
  );

  if (activeCaptions.length === 0) return null;

  const active = activeCaptions[activeCaptions.length - 1];
  const captionAge = absoluteFrame - active.startFrame;
  const opacity = interpolate(captionAge, [0, 4], [0, 1], { extrapolateRight: 'clamp' });

  return (
    <div style={{
      position: 'absolute',
      bottom: layout.captionBottom,
      left: layout.safeLeft,
      right: layout.safeRight,
      display: 'flex',
      justifyContent: 'center',
      zIndex: 100,
    }}>
      <div style={{
        background: color.caption.bg,
        borderRadius: radius.md,
        padding: `${spacing.sm}px ${spacing.md}px`,
        maxWidth: '90%',
        opacity,
        backdropFilter: 'blur(4px)',
      }}>
        <p style={{
          color: color.caption.text,
          fontSize: font.size.sm,
          fontFamily: font.family.primary,
          fontWeight: font.weight.medium,
          lineHeight: font.lineHeight.normal,
          margin: 0,
          textAlign: 'center',
          letterSpacing: '0.01em',
        }}>
          {active.text}
        </p>
      </div>
    </div>
  );
}

// â”€â”€â”€ TITLE / HOOK Scene â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export function TitleScene({ scene, captions, sceneStartFrame }) {
  const frame = useCurrentFrame();

  const titleProgress = springVal(frame, 8, { damping: 16, stiffness: 150 });
  const subtitleOpacity = fadeIn(frame, 20, 15);
  const kickerOpacity = fadeIn(frame, 35, 12);
  const decorOpacity = fadeIn(frame, 0, 20);

  const rawLabels = Array.isArray(scene.visual?.data?.labels) ? scene.visual.data.labels.filter(Boolean) : [];
  const meaningfulLabels = rawLabels.filter(l => !/^scene\s*\d+$/i.test(String(l).trim()));
  const mainLabel = meaningfulLabels[0] || resolveDisplayHeading(scene, 'Video Overview');
  const subLabels = meaningfulLabels.length > 1
    ? meaningfulLabels.slice(1)
    : (scene.kicker && scene.kicker !== mainLabel ? [scene.kicker] : []);

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} gradient accentBar />

      {/* Decorative circle */}
      <div style={{
        position: 'absolute',
        top: 180,
        right: -80,
        width: 400,
        height: 400,
        borderRadius: '50%',
        background: `radial-gradient(circle, ${color.accentLight} 0%, transparent 70%)`,
        opacity: decorOpacity * 0.6,
        zIndex: 2,
      }} />

      {/* Content area */}
      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: spacing.lg,
        zIndex: 10,
      }}>
        {/* Accent pill */}
        <div style={{
          display: 'inline-flex',
          alignSelf: 'flex-start',
          background: color.accent,
          borderRadius: radius.pill,
          padding: `${spacing.xs}px ${spacing.md}px`,
          opacity: kickerOpacity,
        }}>
          <span style={{
            color: color.text.onAccent,
            fontSize: font.size.xs,
            fontFamily: font.family.primary,
            fontWeight: font.weight.semibold,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
          }}>
            {scene.kicker || 'Learn'}
          </span>
        </div>

        {/* Main title */}
        <h1 style={{
          color: color.text.primary,
          fontSize: font.size.xxl,
          fontFamily: font.family.primary,
          fontWeight: font.weight.extrabold,
          lineHeight: font.lineHeight.tight,
          margin: 0,
          transform: `translateY(${interpolate(titleProgress, [0, 1], [40, 0])}px)`,
          opacity: titleProgress,
        }}>
          {mainLabel}
        </h1>

        {/* Sub-labels */}
        {subLabels.map((label, i) => (
          <p key={i} style={{
            color: color.text.secondary,
            fontSize: font.size.md,
            fontFamily: font.family.primary,
            fontWeight: font.weight.medium,
            lineHeight: font.lineHeight.normal,
            margin: 0,
            opacity: subtitleOpacity * (1 - i * 0.2),
          }}>
            {label}
          </p>
        ))}
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// â”€â”€â”€ PROCESS Scene â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Animated step-by-step process with optional cycle arrow, emoji icons, detail text,
// and word-synced reveals driven by resolvedEvents.

export function ProcessScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  const palette = diagramColors || [color.accent, '#3B82F6', '#F59E0B', '#10B981', '#8B5CF6', '#EF4444'];
  const { cyclic = false } = scene.visual?.data || {};
  const steps = resolveSequentialSteps(scene, 'step', 4);

  const isRevealed = (stepId) => isElementRevealed(resolvedEvents, stepId, frame, sceneStartFrame);

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} gradient accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
        zIndex: 10,
      }}>
        {/* Scene title */}
        <h2 style={{
          color: color.accent,
          fontSize: font.size.sm,
          fontFamily: font.family.primary,
          fontWeight: font.weight.bold,
          margin: 0,
          marginBottom: spacing.sm,
          textTransform: 'uppercase',
          letterSpacing: '0.07em',
          opacity: fadeIn(frame, 0, 10),
        }}>
          {scene.kicker || scene.title}
        </h2>

        {/* Steps */}
        {steps.map((step, i) => {
          const revealed = isRevealed(step.id);
          const stepColor = palette[i % palette.length];
          const stepProgress = springVal(frame, 4 + i * 7, { damping: 18, stiffness: 170 });
          const isLast = i === steps.length - 1;

          return (
            <React.Fragment key={step.id}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: spacing.md,
                opacity: revealed ? Math.min(1, stepProgress) : 0.15,
                transform: `translateX(${interpolate(revealed ? stepProgress : 0, [0, 1], [-50, 0])}px)`,
              }}>
                {/* Icon circle */}
                <div style={{
                  width: 72,
                  height: 72,
                  borderRadius: '50%',
                  background: revealed ? stepColor : color.border,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  boxShadow: revealed ? `0 8px 24px ${stepColor}44` : 'none',
                  fontSize: step.icon ? 36 : font.size.md,
                  transform: `scale(${revealed ? springBouncy(frame, 4 + i * 7) : 0.5})`,
                }}>
                  {step.icon ? (
                    <span style={{ fontSize: 36 }}>{step.icon}</span>
                  ) : (
                    <span style={{
                      color: '#FFF',
                      fontFamily: font.family.primary,
                      fontWeight: font.weight.bold,
                      fontSize: font.size.md,
                    }}>{i + 1}</span>
                  )}
                </div>

                {/* Label + detail */}
                <div style={{
                  flex: 1,
                  background: revealed ? color.surface : color.surfaceAlt,
                  borderRadius: radius.md,
                  padding: `${spacing.sm}px ${spacing.md}px`,
                  borderLeft: `5px solid ${revealed ? stepColor : color.border}`,
                  boxShadow: revealed ? shadow.sm : 'none',
                }}>
                  <p style={{
                    color: revealed ? color.text.primary : color.text.muted,
                    fontSize: font.size.md,
                    fontFamily: font.family.primary,
                    fontWeight: font.weight.semibold,
                    margin: 0,
                    lineHeight: font.lineHeight.tight,
                  }}>
                    {step.label}
                  </p>
                  {step.detail && revealed && (
                    <p style={{
                      color: color.text.secondary,
                      fontSize: font.size.xs,
                      fontFamily: font.family.primary,
                      fontWeight: font.weight.medium,
                      margin: `${spacing.xs / 2}px 0 0`,
                      lineHeight: font.lineHeight.normal,
                      opacity: fadeIn(frame, 8 + i * 7, 10),
                    }}>
                      {step.detail}
                    </p>
                  )}
                </div>
              </div>

              {/* Connector arrow (vertical line or cycle arrow) */}
              {!isLast && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  paddingLeft: 34,
                  opacity: revealed ? fadeIn(frame, 10 + i * 7, 8) : 0,
                }}>
                  <svg width="8" height="28" viewBox="0 0 8 28">
                    <line x1="4" y1="0" x2="4" y2="20" stroke={stepColor} strokeWidth="3" strokeLinecap="round" />
                    <polygon points="0,16 4,26 8,16" fill={stepColor} />
                  </svg>
                </div>
              )}

              {/* Cyclic: last step curves back up */}
              {isLast && cyclic && revealed && (
                <div style={{
                  display: 'flex',
                  justifyContent: 'center',
                  opacity: fadeIn(frame, 12 + i * 7, 10),
                }}>
                  <div style={{
                    background: color.accentLight,
                    borderRadius: radius.pill,
                    padding: `${spacing.xs / 2}px ${spacing.md}px`,
                  }}>
                    <span style={{
                      color: color.accent,
                      fontSize: font.size.xs * 0.85,
                      fontFamily: font.family.primary,
                      fontWeight: font.weight.semibold,
                    }}>â†º Repeats</span>
                  </div>
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// â”€â”€â”€ STATS Scene â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Animated big-number callouts with count-up animation for numeric values,
// icon support, and word-synced reveals.

export function StatsScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  const palette = [color.accent, '#60A5FA', '#FBBF24', '#34D399'];
  const { illustrative = true } = scene.visual?.data || {};

  let rawItems = scene.visual?.data?.items || scene.visual?.data?.stats;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    if (scene.visual?.data?.value || scene.visual?.data?.stat) {
      rawItems = [{
        id: 'stat-1',
        value: String(scene.visual.data.value || scene.visual.data.stat),
        label: scene.visual.data.label || resolveDisplayHeading(scene, 'Verified Figure'),
        subtext: scene.visual.data.subtext || scene.visual.data.description || '',
        icon: scene.visual.data.icon || '✓',
      }];
    } else {
      rawItems = [{
        id: 'stat-1',
        value: '99%',
        label: resolveDisplayHeading(scene, 'Measured Metric'),
        icon: '✓',
      }];
    }
  }
  const items = rawItems.map((it, idx) => ({
    id: String(it?.id || `stat-${idx + 1}`),
    value: String(it?.value ?? it?.stat ?? '—'),
    label: String(it?.label || it?.title || ''),
    subtext: it?.subtext || it?.description || it?.detail || '',
    icon: it?.icon || null,
  }));

  const bgVideoUrl = scene.visual?.data?.bgVideoUrl || scene.visual?.data?.videoUrl;
  const bgImageUrl = scene.visual?.data?.bgImageUrl || scene.visual?.data?.imageUrl;

  const isRevealed = (itemId) => isElementRevealed(resolvedEvents, itemId, frame, sceneStartFrame, ['reveal', 'emphasize']);

  // Parse a value string to get a numeric component for count-up
  const parseNumeric = (val) => {
    const match = String(val).match(/[\d.]+/);
    return match ? parseFloat(match[0]) : null;
  };

  const formatCountUp = (val, frame, startDelay) => {
    const num = parseNumeric(val);
    if (!num) return String(val);
    const counted = countUp(frame, startDelay, 25, num);
    // Replace first number occurrence with animated count
    return String(val).replace(/[\d.]+/, num < 10 ? counted.toFixed(num % 1 !== 0 ? 1 : 0) : counted.toString());
  };

  const single = items.length === 1;
  const two = items.length === 2;

  return (
    <AbsoluteFill>
      <AbsoluteFill style={{
        background: `linear-gradient(160deg, #0F1724 0%, #0D2340 50%, #0F3A35 100%)`,
      }} />
      {(bgVideoUrl || bgImageUrl) && (
        <AmbientBackground videoUrl={bgVideoUrl} imageUrl={bgImageUrl} opacity={0.48} />
      )}
      {(bgVideoUrl || bgImageUrl) && (
        <div style={{
          position: 'absolute', inset: 0,
          background: 'linear-gradient(180deg, rgba(9,13,22,0.52) 0%, rgba(9,13,22,0.42) 50%, rgba(9,13,22,0.68) 100%)',
          zIndex: 0,
        }} />
      )}

      {/* Subtle grid pattern overlay */}
      <div style={{
        position: 'absolute', inset: 0,
        backgroundImage: `repeating-linear-gradient(0deg, transparent, transparent 79px, rgba(255,255,255,0.03) 80px),
                          repeating-linear-gradient(90deg, transparent, transparent 79px, rgba(255,255,255,0.03) 80px)`,
        opacity: fadeIn(frame, 0, 20),
        zIndex: 1,
      }} />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: spacing.lg,
        zIndex: 10,
      }}>
        {/* Title */}
        <div style={{ opacity: fadeIn(frame, 0, 12) }}>
          <h2 style={{
            color: 'rgba(255,255,255,0.9)',
            fontSize: font.size.sm,
            fontFamily: font.family.primary,
            fontWeight: font.weight.bold,
            margin: 0,
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
          }}>
            {scene.kicker || scene.title}
          </h2>
        </div>

        {/* Stats grid */}
        <div style={{
          display: 'flex',
          flexDirection: single ? 'column' : 'column',
          gap: spacing.md,
          flex: 1,
          justifyContent: 'center',
        }}>
          {items.map((item, i) => {
            const revealed = isRevealed(item.id);
            const itemColor = palette[i % palette.length];
            const startDelay = 5 + i * 8;
            const prog = springVal(frame, startDelay, { damping: 20, stiffness: 180 });

            return (
              <div key={item.id} style={{
                background: 'rgba(9, 13, 22, 0.72)',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: radius.lg,
                padding: `${spacing.md}px ${spacing.lg}px`,
                borderLeft: `6px solid ${itemColor}`,
                display: 'flex',
                alignItems: 'center',
                gap: spacing.md,
                opacity: revealed ? Math.min(1, prog) : 0.1,
                transform: `translateY(${interpolate(revealed ? prog : 0, [0, 1], [40, 0])}px)`,
                backdropFilter: 'blur(8px)',
              }}>
                {/* Icon */}
                {item.icon && (
                  <span style={{
                    fontSize: 56,
                    transform: `scale(${revealed ? springBouncy(frame, startDelay) : 0.3})`,
                    display: 'block',
                  }}>{item.icon}</span>
                )}

                <div style={{ flex: 1 }}>
                  {/* Big animated number */}
                  <div style={{
                    color: itemColor,
                    fontSize: single ? font.size.hero : font.size.xxl,
                    fontFamily: font.family.primary,
                    fontWeight: font.weight.extrabold,
                    lineHeight: 1,
                    letterSpacing: '-0.02em',
                  }}>
                    {revealed ? formatCountUp(item.value, frame, startDelay) : item.value}
                  </div>

                  {/* Label */}
                  <p style={{
                    color: 'rgba(255,255,255,0.88)',
                    fontSize: font.size.sm,
                    fontFamily: font.family.primary,
                    fontWeight: font.weight.semibold,
                    margin: `${spacing.xs}px 0 0`,
                    lineHeight: font.lineHeight.normal,
                    opacity: fadeIn(frame, startDelay + 5, 10),
                  }}>
                    {item.label}
                  </p>
                  {item.subtext && (
                    <p style={{
                      color: color.text.secondary,
                      fontSize: font.size.xs * 0.85,
                      fontFamily: font.family.primary,
                      fontWeight: font.weight.regular,
                      margin: `${spacing.xs / 2}px 0 0`,
                      lineHeight: font.lineHeight.normal,
                      opacity: fadeIn(frame, startDelay + 8, 10),
                    }}>
                      {item.subtext}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {illustrative && (
          <div style={{ opacity: fadeIn(frame, 20, 10) }}>
            <span style={{
              color: 'rgba(255,255,255,0.4)',
              fontSize: font.size.xs * 0.75,
              fontFamily: font.family.primary,
              fontStyle: 'italic',
            }}>Illustrative figures</span>
          </div>
        )}
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// â”€â”€â”€ CONCEPT Scene â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Full-screen term definition with animated card reveal, analogy callout,
// and optional bullet points â€” synced to narration events.

export function ConceptScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  const rawTerm = scene.visual?.data?.term;
  const rawDef = scene.visual?.data?.definition || scene.visual?.data?.detail;
  const rawAnalogy = scene.visual?.data?.analogy;
  const rawBullets = scene.visual?.data?.bullets;

  const term = rawTerm || scene.kicker || scene.title || 'Core Principle';

  const sentences = splitNarrationSentences(scene.narration);

  const definition = rawDef || sentences[0] || scene.narration || 'Key operational concept explained.';
  const analogy = rawAnalogy;
  const bullets = Array.isArray(rawBullets) && rawBullets.length > 0
    ? rawBullets
    : (sentences.length > 1 ? sentences.slice(1, 3) : ['Grounded in verified knowledge sources', 'Eliminates hallucinations through context retrieval']);

  const termProgress = springVal(frame, 5, { damping: 16, stiffness: 160 });
  const defProgress = fadeIn(frame, 18, 15);
  const analogyProgress = fadeIn(frame, 32, 15);

  const isEmphasized = (resolvedEvents || []).some(e =>
    e.action === 'emphasize' && frame >= e.startFrame - sceneStartFrame
  );

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} gradient accentBar />

      {/* Large decorative term initial in background */}
      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        left: layout.safeLeft,
        fontSize: 480,
        fontFamily: font.family.primary,
        fontWeight: font.weight.extrabold,
        color: color.accentLight,
        lineHeight: 1,
        userSelect: 'none',
        opacity: fadeIn(frame, 0, 25) * 0.5,
        transform: `translateY(${interpolate(termProgress, [0, 1], [-40, 0])}px)`,
      }}>
        {(term || '?')[0]}
      </div>

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: spacing.lg,
        zIndex: 10,
      }}>
        {/* Term */}
        <div style={{
          transform: `translateY(${interpolate(termProgress, [0, 1], [30, 0])}px)`,
          opacity: termProgress,
        }}>
          <div style={{
            display: 'inline-flex',
            background: color.accent,
            borderRadius: radius.sm,
            padding: `${spacing.xs / 2}px ${spacing.sm}px`,
            marginBottom: spacing.sm,
          }}>
            <span style={{
              color: '#FFF',
              fontSize: font.size.xs * 0.8,
              fontFamily: font.family.primary,
              fontWeight: font.weight.semibold,
              textTransform: 'uppercase',
              letterSpacing: '0.1em',
            }}>Definition</span>
          </div>
          <h1 style={{
            color: color.text.primary,
            fontSize: font.size.xl,
            fontFamily: font.family.primary,
            fontWeight: font.weight.extrabold,
            margin: 0,
            lineHeight: font.lineHeight.tight,
            transform: isEmphasized ? 'scale(1.03)' : 'scale(1)',
            transition: 'transform 0.3s',
          }}>
            {term}
          </h1>
        </div>

        {/* Definition card */}
        <div style={{
          background: color.surface,
          borderRadius: radius.lg,
          padding: `${spacing.md}px ${spacing.lg}px`,
          boxShadow: shadow.md,
          borderTop: `4px solid ${color.accent}`,
          opacity: defProgress,
          transform: `translateY(${interpolate(defProgress, [0, 1], [20, 0])}px)`,
        }}>
          <p style={{
            color: color.text.primary,
            fontSize: font.size.md,
            fontFamily: font.family.primary,
            fontWeight: font.weight.medium,
            margin: 0,
            lineHeight: font.lineHeight.relaxed,
          }}>
            {definition}
          </p>
        </div>

        {/* Analogy */}
        {analogy && (
          <div style={{
            background: color.highlightLight,
            borderRadius: radius.md,
            padding: `${spacing.sm}px ${spacing.md}px`,
            borderLeft: `5px solid ${color.highlight}`,
            opacity: analogyProgress,
            transform: `translateX(${interpolate(analogyProgress, [0, 1], [-30, 0])}px)`,
            display: 'flex',
            gap: spacing.sm,
            alignItems: 'flex-start',
          }}>
            <span style={{ fontSize: 28, flexShrink: 0 }}>ðŸ’¡</span>
            <p style={{
              color: '#92400E',
              fontSize: font.size.sm,
              fontFamily: font.family.primary,
              fontWeight: font.weight.medium,
              margin: 0,
              lineHeight: font.lineHeight.normal,
            }}>
              {analogy}
            </p>
          </div>
        )}

        {/* Bullet points */}
        {bullets.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            {bullets.map((bullet, i) => (
              <div key={i} style={{
                display: 'flex',
                alignItems: 'center',
                gap: spacing.sm,
                opacity: fadeIn(frame, 36 + i * 8, 10),
                transform: `translateX(${interpolate(fadeIn(frame, 36 + i * 8, 10), [0, 1], [-20, 0])}px)`,
              }}>
                <div style={{
                  width: 10, height: 10,
                  borderRadius: '50%',
                  background: color.accent,
                  flexShrink: 0,
                }} />
                <p style={{
                  color: color.text.secondary,
                  fontSize: font.size.sm,
                  fontFamily: font.family.primary,
                  fontWeight: font.weight.medium,
                  margin: 0,
                }}>
                  {bullet}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── TAKEAWAY Scene ──────────────────────────────────────────────────────────

export function TakeawayScene({ scene, captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  let labels = scene.visual?.data?.labels;
  if (!Array.isArray(labels) || labels.length === 0) {
    const sents = splitNarrationSentences(scene.narration);
    labels = sents.length > 0
      ? sents.slice(0, 3)
      : [scene.kicker || 'Key Takeaway', scene.title || 'Core takeaway'];
  }

  const bgVideoUrl = scene.visual?.data?.bgVideoUrl || scene.visual?.data?.videoUrl;
  const bgImageUrl = scene.visual?.data?.bgImageUrl || scene.visual?.data?.imageUrl;

  return (
    <AbsoluteFill>
      <AbsoluteFill style={{
        background: `linear-gradient(160deg, ${color.accentDark} 0%, ${color.accent} 60%, #00A899 100%)`,
      }} />
      {(bgVideoUrl || bgImageUrl) && (
        <AmbientBackground videoUrl={bgVideoUrl} imageUrl={bgImageUrl} opacity={0.45} />
      )}
      {(bgVideoUrl || bgImageUrl) && (
        <div style={{
          position: 'absolute', inset: 0,
          background: 'linear-gradient(180deg, rgba(9,13,22,0.48) 0%, rgba(9,13,22,0.38) 50%, rgba(9,13,22,0.65) 100%)',
          zIndex: 0,
        }} />
      )}

      {/* Decorative */}
      <div style={{
        position: 'absolute', bottom: -100, left: -100,
        width: 500, height: 500, borderRadius: '50%',
        background: 'rgba(255,255,255,0.06)',
        zIndex: 1,
      }} />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: spacing.xl,
        zIndex: 10,
      }}>
        <div style={{
          opacity: fadeIn(frame, 5, 12),
          display: 'flex',
          alignItems: 'center',
          gap: spacing.sm,
        }}>
          <div style={{
            width: 6, height: 48,
            background: color.highlight,
            borderRadius: radius.pill,
          }} />
          <span style={{
            color: 'rgba(255,255,255,0.8)',
            fontSize: font.size.xs,
            fontFamily: font.family.primary,
            fontWeight: font.weight.semibold,
            textTransform: 'uppercase',
            letterSpacing: '0.1em',
          }}>Key Takeaway</span>
        </div>

        {labels.map((label, i) => {
          const itemProgress = springVal(frame, 8 + i * 6, { damping: 20, stiffness: 180 });
          return (
            <div key={i} style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: spacing.md,
              transform: `translateX(${interpolate(itemProgress, [0, 1], [-60, 0])}px)`,
              opacity: itemProgress,
            }}>
              <div style={{
                width: 12, height: 12,
                borderRadius: '50%',
                background: color.highlight,
                flexShrink: 0,
                marginTop: 10,
              }} />
              <p style={{
                color: '#FFFFFF',
                fontSize: font.size.lg,
                fontFamily: font.family.primary,
                fontWeight: font.weight.semibold,
                lineHeight: font.lineHeight.tight,
                margin: 0,
              }}>
                {label}
              </p>
            </div>
          );
        })}
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── FLOW Scene ──────────────────────────────────────────────────────────

export function FlowScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  let edges = scene.visual?.data?.edges || [];
  const steps = resolveSequentialSteps(scene, 'flow', 5);

  if (!Array.isArray(edges) || edges.length === 0) {
    edges = steps.slice(0, -1).map((s, idx) => ({
      from: s.id,
      to: steps[idx + 1].id,
    }));
  }

  const isRevealed = (stepId) => isElementRevealed(resolvedEvents, stepId, frame, sceneStartFrame, ['reveal', 'highlight', 'emphasize']);

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: spacing.sm,
        zIndex: 10,
      }}>
        {/* Title */}
        <h2 style={{
          color: color.accent,
          fontSize: font.size.sm,
          fontFamily: font.family.primary,
          fontWeight: font.weight.bold,
          margin: 0,
          marginBottom: spacing.md,
          textTransform: 'uppercase',
          letterSpacing: '0.06em',
          opacity: fadeIn(frame, 0, 10),
        }}>
          {scene.kicker || resolveDisplayHeading(scene, 'Key Flow')}
        </h2>

        {/* Steps */}
        {steps.map((step, i) => {
          const revealed = isRevealed(step.id);
          const stepColor = (diagramColors && diagramColors[i % diagramColors.length]) || color.accent;
          const stepProgress = springVal(frame, 5 + i * 7, { damping: 18, stiffness: 160 });
          const isLast = i === steps.length - 1;
          const hasEdgeAfter = !isLast && (edges.some(e => e.from === step.id) || edges.length === 0);

          return (
            <React.Fragment key={step.id}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: spacing.md,
                opacity: revealed ? stepProgress : 0.25,
                transform: `translateX(${interpolate(revealed ? stepProgress : 0, [0, 1], [-40, 0])}px)`,
              }}>
                {/* Step icon or number circle */}
                <div style={{
                  width: 68,
                  height: 68,
                  borderRadius: '50%',
                  background: revealed ? stepColor : color.border,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  boxShadow: revealed ? `0 8px 20px ${stepColor}44` : 'none',
                }}>
                  {step.icon ? (
                    <span style={{ fontSize: 32 }}>{step.icon}</span>
                  ) : (
                    <span style={{
                      color: color.text.onAccent,
                      fontSize: font.size.md,
                      fontFamily: font.family.primary,
                      fontWeight: font.weight.bold,
                    }}>{i + 1}</span>
                  )}
                </div>

                {/* Label + optional detail */}
                <div style={{
                  flex: 1,
                  background: revealed ? 'rgba(15, 23, 42, 0.78)' : color.surfaceAlt,
                  border: `1px solid ${color.border}`,
                  borderRadius: radius.md,
                  padding: `${spacing.sm + 4}px ${spacing.md}px`,
                  boxShadow: revealed ? shadow.md : 'none',
                  borderLeft: `5px solid ${revealed ? stepColor : color.border}`,
                  backdropFilter: 'blur(8px)',
                }}>
                  <p style={{
                    color: revealed ? color.text.primary : color.text.muted,
                    fontSize: font.size.md,
                    fontFamily: font.family.primary,
                    fontWeight: font.weight.semibold,
                    margin: 0,
                    lineHeight: font.lineHeight.tight,
                  }}>
                    {step.label}
                  </p>
                  {step.detail && (
                    <p style={{
                      color: color.text.secondary,
                      fontSize: font.size.xs,
                      fontFamily: font.family.primary,
                      fontWeight: font.weight.medium,
                      margin: `${spacing.xs / 2}px 0 0`,
                      lineHeight: font.lineHeight.normal,
                    }}>
                      {step.detail}
                    </p>
                  )}
                </div>
              </div>

              {/* Arrow connector */}
              {hasEdgeAfter && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  paddingLeft: 30,
                  opacity: revealed ? fadeIn(frame, 10 + i * 7, 8) : 0,
                }}>
                  <div style={{
                    width: 6,
                    height: 28,
                    background: `linear-gradient(180deg, ${stepColor} 0%, ${color.accentLight} 100%)`,
                    borderRadius: 4,
                  }} />
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── COMPARISON Scene ──────────────────────────────────────────────────────────

export function ComparisonScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  const data = scene.visual?.data || {};
  let left = data.left && typeof data.left === 'object' ? data.left : {
    heading: data.leftHeading || '',
    points: Array.isArray(data.leftPoints) ? data.leftPoints : [],
  };
  let right = data.right && typeof data.right === 'object' ? data.right : {
    heading: data.rightHeading || '',
    points: Array.isArray(data.rightPoints) ? data.rightPoints : [],
  };

  if (!left.heading && !left.points?.length && !right.heading && !right.points?.length) {
    left = {
      heading: 'Baseline Approach',
      points: ['Conventional behavior', 'Limited efficiency', 'Static constraints'],
    };
    right = {
      heading: resolveDisplayHeading(scene, 'Key Contrast'),
      points: ['Dynamic mechanism', 'Higher efficiency', 'Balanced cycle'],
    };
  }

  const leftProgress = springVal(frame, 5, { damping: 20, stiffness: 200 });
  const rightProgress = springVal(frame, 12, { damping: 20, stiffness: 200 });

  const renderPanel = (panel, side, progress) => (
    <div style={{
      flex: 1,
      background: side === 'left' ? 'rgba(0, 196, 180, 0.14)' : 'rgba(245, 158, 11, 0.14)',
      border: `1px solid ${side === 'left' ? 'rgba(0, 196, 180, 0.35)' : 'rgba(245, 158, 11, 0.35)'}`,
      borderRadius: radius.lg,
      padding: spacing.lg,
      borderTop: `6px solid ${side === 'left' ? color.accent : color.highlight}`,
      transform: `translateY(${interpolate(progress, [0, 1], [60, 0])}px)`,
      opacity: progress,
      boxShadow: shadow.md,
      backdropFilter: 'blur(8px)',
    }}>
      <h3 style={{
        color: side === 'left' ? '#5EEAD4' : '#FCD34D',
        fontSize: font.size.md,
        fontFamily: font.family.primary,
        fontWeight: font.weight.bold,
        margin: 0,
        marginBottom: spacing.md,
        textAlign: 'center',
      }}>
        {panel.heading || (side === 'left' ? 'Option A' : 'Option B')}
      </h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {(panel.points || []).map((point, i) => (
          <div key={i} style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: spacing.xs,
            opacity: fadeIn(frame, 15 + i * 5, 8),
          }}>
            <span style={{
              color: side === 'left' ? color.accent : color.highlight,
              fontSize: font.size.sm,
              fontWeight: font.weight.bold,
              lineHeight: 1.6,
              flexShrink: 0,
            }}>•</span>
            <p style={{
              color: color.text.primary,
              fontSize: font.size.sm,
              fontFamily: font.family.primary,
              fontWeight: font.weight.medium,
              margin: 0,
              lineHeight: font.lineHeight.normal,
            }}>
              {point}
            </p>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.md,
        zIndex: 10,
      }}>
        <h2 style={{
          color: color.text.primary,
          fontSize: font.size.md,
          fontFamily: font.family.primary,
          fontWeight: font.weight.bold,
          margin: 0,
          opacity: fadeIn(frame, 0, 10),
        }}>
          {scene.kicker || resolveDisplayHeading(scene, 'Comparison')}
        </h2>

        <div style={{
          flex: 1,
          display: 'flex',
          gap: spacing.md,
          alignItems: 'stretch',
        }}>
          {renderPanel(left, 'left', leftProgress)}
          {renderPanel(right, 'right', rightProgress)}
        </div>
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── BINARY SEARCH Scene ──────────────────────────────────────────────────────────

export function BinarySearchScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  let { values = [], target, step = 0, mode = 'setup', low, mid, high, eliminated = [] } = scene.visual?.data || {};

  if (!Array.isArray(values) || values.length === 0) {
    values = [2, 5, 8, 12, 16, 23, 38, 56, 72, 91];
    target = target || 23;
  }

  const headerOpacity = fadeIn(frame, 0, 12);

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: spacing.xl,
      }}>
        {/* Target indicator */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.md,
          opacity: headerOpacity,
        }}>
          <span style={{
            color: color.text.secondary,
            fontSize: font.size.sm,
            fontFamily: font.family.primary,
            fontWeight: font.weight.medium,
          }}>Looking for:</span>
          <div style={{
            background: color.accent,
            borderRadius: radius.md,
            padding: `${spacing.xs}px ${spacing.lg}px`,
          }}>
            <span style={{
              color: color.text.onAccent,
              fontSize: font.size.xl,
              fontFamily: font.family.primary,
              fontWeight: font.weight.bold,
            }}>{target}</span>
          </div>
        </div>

        {/* Array visualization */}
        <div style={{
          display: 'flex',
          justifyContent: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}>
          {values.map((val, i) => {
            const isEliminated = eliminated.includes(val);
            const isMid = i === mid;
            const isLow = i === low;
            const isHigh = i === high;
            const isFound = mode === 'result' && val === target;

            const cellProgress = springVal(frame, 5 + i * 3, { damping: 20, stiffness: 200 });

            let bgColor = color.surface;
            let borderColor = color.border;
            let textColor = color.text.primary;
            let scale = 1;

            if (isFound) {
              bgColor = color.found;
              borderColor = '#059669';
              textColor = '#FFFFFF';
              scale = 1.2;
            } else if (isMid && mode === 'compare') {
              bgColor = color.comparing;
              borderColor = '#D97706';
              textColor = color.text.onHighlight;
              scale = 1.15;
            } else if (isEliminated) {
              bgColor = color.eliminated;
              borderColor = color.border;
              textColor = color.text.muted;
            } else if (isLow || isHigh) {
              borderColor = color.accent;
            }

            return (
              <div key={i} style={{
                width: Math.min(120, (layout.width - 2 * layout.safeLeft - 12 * (values.length - 1)) / values.length),
                height: 120,
                background: bgColor,
                border: `3px solid ${borderColor}`,
                borderRadius: radius.md,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexDirection: 'column',
                transform: `scale(${scale}) translateY(${interpolate(cellProgress, [0, 1], [30, 0])}px)`,
                opacity: cellProgress * (isEliminated ? 0.35 : 1),
                boxShadow: isMid ? shadow.md : 'none',
                transition: 'background 0.3s',
              }}>
                <span style={{
                  color: textColor,
                  fontSize: font.size.lg,
                  fontFamily: font.family.primary,
                  fontWeight: font.weight.bold,
                }}>{val}</span>
                {isMid && mode === 'compare' && (
                  <span style={{
                    color: textColor,
                    fontSize: font.size.xs * 0.8,
                    fontFamily: font.family.primary,
                    fontWeight: font.weight.semibold,
                    marginTop: 4,
                    opacity: 0.9,
                  }}>MID</span>
                )}
                {isFound && (
                  <span style={{
                    color: '#FFFFFF',
                    fontSize: font.size.xs * 0.8,
                    fontFamily: font.family.primary,
                    fontWeight: font.weight.bold,
                    marginTop: 4,
                  }}>FOUND!</span>
                )}
              </div>
            );
          })}
        </div>

        {/* Range indicator */}
        {(low !== undefined && high !== undefined && mode !== 'setup') && (
          <div style={{
            display: 'flex',
            justifyContent: 'center',
            gap: spacing.lg,
            opacity: fadeIn(frame, 15, 10),
          }}>
            <span style={{
              color: color.accent,
              fontSize: font.size.xs,
              fontFamily: font.family.primary,
              fontWeight: font.weight.semibold,
            }}>Search range: index {low} to {high}</span>
          </div>
        )}

        {/* Step indicator */}
        <div style={{
          display: 'flex',
          justifyContent: 'center',
          opacity: fadeIn(frame, 10, 8),
        }}>
          <span style={{
            color: color.text.secondary,
            fontSize: font.size.xs,
            fontFamily: font.family.primary,
            fontWeight: font.weight.medium,
          }}>
            Step {step + 1} â€” {mode === 'setup' ? 'Starting' : mode === 'compare' ? 'Comparing' : 'Found!'}
          </span>
        </div>
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// â”€â”€â”€ DIAGRAM Scene â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export function DiagramScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  let { nodes = [], edges = [], layout: diagramLayout = 'horizontal' } = scene.visual?.data || {};

  if (nodes.length === 0 && Array.isArray(scene.visual?.data?.stages)) {
    nodes = scene.visual.data.stages;
  }
  if (edges.length === 0 && Array.isArray(scene.visual?.data?.flows)) {
    edges = scene.visual.data.flows;
  }
  if (!Array.isArray(nodes) || nodes.length === 0) {
    nodes = [
      { id: 'd1', label: 'Query' },
      { id: 'd2', label: 'Index Search' },
      { id: 'd3', label: 'Response' },
    ];
  }
  if (!Array.isArray(edges) || (edges.length === 0 && nodes.length > 1)) {
    edges = nodes.slice(0, -1).map((n, idx) => ({
      id: `e-${idx + 1}`,
      from: n.id,
      to: nodes[idx + 1].id,
      label: 'Flow',
    }));
  }

  const isNodeRevealed = (nodeId) => isElementRevealed(resolvedEvents, nodeId, frame, sceneStartFrame);

  // Position nodes in a simple layout
  const getNodePos = (i, total) => {
    const contentW = layout.width - layout.safeLeft * 2;
    const contentH = layout.height - layout.contentArea.top - layout.contentArea.bottom - 200;
    const PADDING = 80;

    if (diagramLayout === 'vertical') {
      const step = (contentH - PADDING * 2) / Math.max(1, total - 1);
      return { x: contentW / 2, y: PADDING + i * step };
    }
    if (total <= 3) {
      const step = (contentW - PADDING * 2) / Math.max(1, total - 1);
      return { x: PADDING + i * step, y: contentH / 2 };
    }
    // Grid
    const cols = Math.ceil(Math.sqrt(total));
    const rows = Math.ceil(total / cols);
    const col = i % cols;
    const row = Math.floor(i / cols);
    return {
      x: PADDING + col * ((contentW - PADDING * 2) / Math.max(1, cols - 1)),
      y: PADDING + row * ((contentH - PADDING * 2) / Math.max(1, rows - 1)),
    };
  };

  const positions = nodes.reduce((acc, node, i) => {
    acc[node.id] = getNodePos(i, nodes.length);
    return acc;
  }, {});

  const svgH = 700;
  const svgW = layout.width - layout.safeLeft * 2;

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.md,
        zIndex: 10,
      }}>
        <h2 style={{
          color: color.text.primary,
          fontSize: font.size.md,
          fontFamily: font.family.primary,
          fontWeight: font.weight.bold,
          margin: 0,
          opacity: fadeIn(frame, 0, 10),
        }}>
          {scene.kicker || resolveDisplayHeading(scene, 'Diagram')}
        </h2>

        {/* SVG diagram */}
        <div style={{ flex: 1, position: 'relative' }}>
          <svg width={svgW} height={svgH} style={{ overflow: 'visible' }}>
            {/* Edges */}
            {edges.map((edge, i) => {
              const from = positions[edge.from];
              const to = positions[edge.to];
              if (!from || !to) return null;
              const edgeOpacity = fadeIn(frame, 12 + i * 3, 8);
              return (
                <g key={edge.id} opacity={edgeOpacity}>
                  <defs>
                    <marker id={`arrow-${edge.id}`} markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                      <polygon points="0 0, 10 3.5, 0 7" fill={color.arrow} />
                    </marker>
                  </defs>
                  <line
                    x1={from.x} y1={from.y}
                    x2={to.x} y2={to.y}
                    stroke={color.arrow} strokeWidth="3"
                    markerEnd={`url(#arrow-${edge.id})`}
                    strokeDasharray="8,4"
                  />
                  {edge.label && (
                    <text
                      x={(from.x + to.x) / 2} y={(from.y + to.y) / 2 - 12}
                      textAnchor="middle"
                      fill={color.text.secondary}
                      fontSize={font.size.xs * 0.7}
                      fontFamily={font.family.primary}
                      fontWeight={font.weight.medium}
                    >
                      {edge.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Nodes */}
            {nodes.map((node, i) => {
              const pos = positions[node.id];
              if (!pos) return null;
              const revealed = isNodeRevealed(node.id);
              const nodeProgress = springVal(frame, 5 + i * 6, { damping: 18, stiffness: 180 });
              const scale = revealed ? nodeProgress : 0.3;

              return (
                <g key={node.id} transform={`translate(${pos.x}, ${pos.y})`} opacity={revealed ? nodeProgress : 0.3}>
                  <circle
                    r={52}
                    fill={revealed ? color.accent : color.border}
                    stroke={color.surface}
                    strokeWidth="4"
                  />
                  <text
                    textAnchor="middle"
                    dy="8"
                    fill={color.text.onAccent}
                    fontSize={font.size.xs * 0.85}
                    fontFamily={font.family.primary}
                    fontWeight={font.weight.bold}
                  >
                    {node.label.length > 8 ? node.label.slice(0, 8) + 'â€¦' : node.label}
                  </text>
                  {node.label.length > 0 && (
                    <text
                      textAnchor="middle"
                      dy={76}
                      fill={color.text.secondary}
                      fontSize={font.size.xs * 0.75}
                      fontFamily={font.family.primary}
                      fontWeight={font.weight.semibold}
                    >
                      {node.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── CHART Scene ──────────────────────────────────────────────────────────

export function ChartScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  let { items = [], unit = '', illustrative = true } = scene.visual?.data || {};

  if (!Array.isArray(items) || items.length === 0) {
    items = [
      { id: 'c1', label: 'Without Context', value: 45 },
      { id: 'c2', label: 'With Retrieval', value: 82 },
      { id: 'c3', label: 'Verified Output', value: 98 },
    ];
    unit = unit || '%';
  }

  const maxVal = Math.max(...items.map(i => i.value), 1);
  const barAreaH = 600;
  const barW = Math.min(140, (layout.width - layout.safeLeft * 2 - 60) / items.length - 20);

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.md,
        zIndex: 10,
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{
            color: color.text.primary,
            fontSize: font.size.md,
            fontFamily: font.family.primary,
            fontWeight: font.weight.bold,
            margin: 0,
            opacity: fadeIn(frame, 0, 10),
          }}>
            {scene.kicker || scene.title}
          </h2>
          {illustrative && (
            <span style={{
              color: color.text.muted,
              fontSize: font.size.xs * 0.75,
              fontFamily: font.family.primary,
              fontStyle: 'italic',
              opacity: fadeIn(frame, 5, 8),
            }}>Illustrative</span>
          )}
        </div>

        {/* Bar chart */}
        <div style={{
          flex: 1,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center',
          gap: 20,
          paddingBottom: spacing.xxl,
        }}>
          {items.map((item, i) => {
            const barHeight = (item.value / maxVal) * barAreaH;
            const barProgress = springVal(frame, 8 + i * 5, { damping: 16, stiffness: 120 });
            const animH = barHeight * barProgress;

            return (
              <div key={item.id} style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: spacing.sm,
              }}>
                {/* Value */}
                <span style={{
                  color: color.text.secondary,
                  fontSize: font.size.xs,
                  fontFamily: font.family.primary,
                  fontWeight: font.weight.semibold,
                  opacity: barProgress,
                }}>
                  {item.value}{unit}
                </span>

                {/* Bar */}
                <div style={{
                  width: barW,
                  height: animH,
                  background: `linear-gradient(180deg, ${color.accent} 0%, ${color.accentDark} 100%)`,
                  borderRadius: `${radius.sm}px ${radius.sm}px 0 0`,
                  boxShadow: shadow.sm,
                  minHeight: 4,
                }} />

                {/* Label */}
                <span style={{
                  color: color.text.primary,
                  fontSize: font.size.xs * 0.85,
                  fontFamily: font.family.primary,
                  fontWeight: font.weight.medium,
                  textAlign: 'center',
                  maxWidth: barW + 20,
                  opacity: barProgress,
                }}>
                  {item.label}
                </span>
              </div>
            );
          })}
        </div>

        {/* Baseline */}
        <div style={{
          height: 3,
          background: color.border,
          marginBottom: spacing.xxl,
          borderRadius: 2,
          opacity: fadeIn(frame, 3, 8),
        }} />
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── TIMELINE Scene ──────────────────────────────────────────────────────────

export function TimelineSceneComponent({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  let { items = [] } = scene.visual?.data || {};

  if (!Array.isArray(items) || items.length === 0) {
    items = [
      { id: 't1', label: 'User Query', description: 'Initial prompt submitted' },
      { id: 't2', label: 'Vector Retrieval', description: 'Contextual knowledge chunks retrieved' },
      { id: 't3', label: 'Augmented Output', description: 'Factual and grounded answer produced' },
    ];
  }

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.md,
        zIndex: 10,
      }}>
        <h2 style={{
          color: color.text.primary,
          fontSize: font.size.md,
          fontFamily: font.family.primary,
          fontWeight: font.weight.bold,
          margin: 0,
          opacity: fadeIn(frame, 0, 10),
        }}>
          {scene.kicker || resolveDisplayHeading(scene, 'Diagram')}
        </h2>

        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 0 }}>
          {items.map((item, i) => {
            const itemProgress = springVal(frame, 5 + i * 8, { damping: 18, stiffness: 160 });
            const isLast = i === items.length - 1;

            return (
              <div key={item.id} style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.md }}>
                {/* Timeline line + dot */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0, width: 40 }}>
                  <div style={{
                    width: 20, height: 20, borderRadius: '50%',
                    background: color.accent,
                    border: `4px solid ${color.accentLight}`,
                    transform: `scale(${itemProgress})`,
                    flexShrink: 0,
                  }} />
                  {!isLast && (
                    <div style={{
                      width: 3, height: 60,
                      background: color.accentLight,
                      opacity: itemProgress,
                    }} />
                  )}
                </div>

                {/* Content */}
                <div style={{
                  flex: 1,
                  paddingBottom: spacing.lg,
                  transform: `translateX(${interpolate(itemProgress, [0, 1], [-30, 0])}px)`,
                  opacity: itemProgress,
                }}>
                  <p style={{
                    color: color.text.primary,
                    fontSize: font.size.md,
                    fontFamily: font.family.primary,
                    fontWeight: font.weight.semibold,
                    margin: 0,
                  }}>{item.label}</p>
                  {item.description && (
                    <p style={{
                      color: color.text.secondary,
                      fontSize: font.size.sm,
                      fontFamily: font.family.primary,
                      fontWeight: font.weight.regular,
                      margin: `${spacing.xs}px 0 0`,
                      lineHeight: font.lineHeight.normal,
                    }}>{item.description}</p>

                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── CINEMATIC Scene ──────────────────────────────────────────────────────────
// Full-screen video or visual footage with cinematic text animations and contrast gradient overlays.

export function CinematicScene({ scene, resolvedEvents = [], captions = [], sceneStartFrame = 0 }) {
  const frame = useCurrentFrame();
  const rawLabels = scene?.visual?.data?.labels;
  const headline = scene?.visual?.data?.headline;
  const detail = scene?.visual?.data?.detail;

  const labels = Array.isArray(rawLabels) && rawLabels.length > 0
    ? rawLabels
    : [headline || scene?.kicker || scene?.title, detail].filter(Boolean);

  if (labels.length === 0) {
    labels.push(scene?.kicker || scene?.title || 'Overview');
  }

  const videoUrl = scene?.visual?.data?.videoUrl || scene?.visual?.data?.videoPath || scene?.visual?.data?.bgVideoUrl;
  const imageUrl = scene?.visual?.data?.imageUrl || scene?.visual?.data?.imagePath || scene?.visual?.data?.previewImage || scene?.visual?.data?.bgImageUrl;

  const textOpacity = interpolate(frame, [0, 20], [0, 1], { extrapolateRight: 'clamp' });
  const textY = interpolate(frame, [0, 20], [30, 0], { extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill>
      {/* Full-screen video or image */}
      {videoUrl ? (
        <OffthreadVideo
          src={videoUrl}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
          muted
        />
      ) : imageUrl ? (
        <Img
          src={imageUrl}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      ) : (
        /* Fallback: dark cinematic gradient if no media provided */
        <AbsoluteFill style={{
          background: `linear-gradient(160deg, #0D1B2A 0%, #1B2838 50%, #0D2340 100%)`,
        }} />
      )}

      {/* Dark vignette overlay for text legibility */}
      <AbsoluteFill style={{
        background: 'linear-gradient(to top, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.25) 50%, rgba(0,0,0,0.3) 100%)',
      }} />

      {/* Text overlay */}
      <div style={{
        position: 'absolute',
        bottom: layout.safeBottom + 160,
        left: layout.safeLeft,
        right: layout.safeRight,
        opacity: textOpacity,
        transform: `translateY(${textY}px)`,
      }}>
        {/* Scene kicker */}
        {(scene?.kicker || scene?.title) && (
          <div style={{
            display: 'inline-flex',
            background: color.accent,
            borderRadius: radius.pill,
            padding: `${spacing.xs}px ${spacing.md}px`,
            marginBottom: spacing.sm,
          }}>
            <span style={{
              color: '#FFF',
              fontSize: font.size.xs,
              fontFamily: font.family.primary,
              fontWeight: font.weight.semibold,
              textTransform: 'uppercase',
              letterSpacing: '0.08em',
            }}>
              {scene?.kicker || 'Overview'}
            </span>
          </div>
        )}

        {/* Primary label */}
        {labels.length > 0 && (
          <h1 style={{
            color: '#FFFFFF',
            fontSize: font.size.xl,
            fontFamily: font.family.primary,
            fontWeight: font.weight.extrabold,
            lineHeight: font.lineHeight.tight,
            margin: 0,
            textShadow: '0 2px 12px rgba(0,0,0,0.6)',
          }}>
            {labels[0]}
          </h1>
        )}

        {/* Secondary labels */}
        {labels.slice(1).map((label, i) => (
          <p key={i} style={{
            color: 'rgba(255,255,255,0.85)',
            fontSize: font.size.md,
            fontFamily: font.family.primary,
            fontWeight: font.weight.medium,
            margin: `${spacing.sm}px 0 0`,
            lineHeight: font.lineHeight.normal,
            textShadow: '0 1px 6px rgba(0,0,0,0.5)',
            opacity: interpolate(frame, [20 + i * 8, 32 + i * 8], [0, 1], { extrapolateRight: 'clamp' }),
          }}>
            {label}
          </p>
        ))}
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── ALGORITHM Scene ──────────────────────────────────────────────────────────
// Animated algorithm dry-run supporting both array/partition states and pseudo-code steps.

export function AlgorithmScene({ scene, resolvedEvents = [], captions, sceneStartFrame }) {
  const frame = useCurrentFrame();
  let { steps = [], title: vizTitle, algorithmName } = scene?.visual?.data || {};
  const palette = diagramColors || [color.accent, '#3B82F6', '#F59E0B', '#10B981', '#8B5CF6'];

  if (!Array.isArray(steps) || steps.length === 0) {
    steps = [
      { id: 'step-1', code: 'query_vector = embed(user_query)', label: 'Embed Query', detail: 'Convert prompt to vector' },
      { id: 'step-2', code: 'docs = vector_db.similarity_search(query_vector, k=3)', label: 'Retrieve Context', detail: 'Find top-k relevant knowledge chunks' },
      { id: 'step-3', code: 'response = llm.generate(prompt=query, context=docs)', label: 'Synthesize Output', detail: 'Generate grounded answer with citations' },
    ];
  }

  const isHighlighted = (stepId) => {
    if (!resolvedEvents || resolvedEvents.length === 0) return true;
    return resolvedEvents.some(e =>
      (e.action === 'reveal' || e.action === 'highlight' || e.action === 'emphasize') &&
      e.targetId === stepId &&
      frame >= e.startFrame - sceneStartFrame
    );
  };

  const renderArrayRow = (arr, rowLabel, step, stepColor, rowKey) => {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const comparing = new Set(step.comparing || []);
    const swapping = new Set(step.swapping || []);
    const sorted = new Set(step.sorted || []);
    const highlightSet = new Set(step.highlight || []);

    return (
      <div key={rowKey} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        {rowLabel && (
          <span style={{
            color: color.text.muted,
            fontSize: font.size.xs * 0.72,
            fontFamily: font.family.mono,
            minWidth: 74,
          }}>
            {rowLabel}
          </span>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {arr.map((val, idx) => {
            const isSwap = swapping.has(idx);
            const isComp = comparing.has(idx);
            const isSorted = sorted.has(idx) || step.action === 'complete';
            const isHi = highlightSet.has(idx);
            const cellBg = isSwap
              ? 'rgba(239,68,68,0.28)'
              : isComp
                ? 'rgba(245,158,11,0.28)'
                : isSorted
                  ? 'rgba(16,185,129,0.28)'
                  : isHi
                    ? hexToRgba(stepColor, 0.28)
                    : 'rgba(255,255,255,0.08)';
            const cellBorder = isSwap
              ? '#EF4444'
              : isComp
                ? '#F59E0B'
                : isSorted
                  ? '#10B981'
                  : isHi
                    ? stepColor
                    : color.border;
            const splitGap = step.splitAt !== undefined && idx === step.splitAt ? 14 : 0;

            return (
              <div
                key={`${rowKey}-${idx}`}
                style={{
                  minWidth: 48,
                  height: 48,
                  padding: '0 10px',
                  marginLeft: splitGap,
                  borderRadius: radius.sm,
                  background: cellBg,
                  border: `2px solid ${cellBorder}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: color.text.primary,
                  fontFamily: font.family.mono,
                  fontSize: font.size.xs * 0.95,
                  fontWeight: 700,
                }}
              >
                {val}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const headerOpacity = interpolate(frame, [0, 15], [0, 1], { extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        ...SAFE_CONTAINER_BASE,
        gap: spacing.sm,
        zIndex: 1,
      }}>
        {/* Header */}
        <div style={{ opacity: headerOpacity }}>
          <div style={{
            display: 'inline-flex',
            background: color.accent,
            borderRadius: radius.sm,
            padding: `${spacing.xs / 2}px ${spacing.sm}px`,
            marginBottom: spacing.xs,
          }}>
            <span style={{
              color: '#FFF',
              fontSize: font.size.xs * 0.8,
              fontFamily: font.family.primary,
              fontWeight: font.weight.semibold,
              textTransform: 'uppercase',
              letterSpacing: '0.08em',
            }}>{algorithmName || 'Algorithm'}</span>
          </div>
          <h2 style={{
            color: color.text.primary,
            fontSize: font.size.lg,
            fontFamily: font.family.primary,
            fontWeight: font.weight.extrabold,
            margin: 0,
            lineHeight: font.lineHeight.tight,
          }}>
            {vizTitle || scene?.kicker || scene?.title}
          </h2>
        </div>

        {/* Algorithm steps */}
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          flex: 1,
          overflowY: 'hidden',
        }}>
          {steps.map((step, i) => {
            const highlighted = isHighlighted(step.id);
            const stepColor = palette[i % palette.length];
            const stepProg = spring({
              frame: frame - (4 + i * 6),
              fps: 30,
              config: { damping: 18, stiffness: 170 },
              durationInFrames: 25,
            });
            const hasArrays =
              Array.isArray(step.array) ||
              Array.isArray(step.leftArray) ||
              Array.isArray(step.rightArray) ||
              Array.isArray(step.resultArray);
            const subtext = step.description || step.detail;

            return (
              <div key={step.id} style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: spacing.sm,
                opacity: highlighted ? Math.min(1, stepProg) : 0.25,
                transform: `translateX(${interpolate(highlighted ? stepProg : 0, [0, 1], [-40, 0])}px)`,
              }}>
                {/* Step index */}
                <div style={{
                  width: 36,
                  height: 36,
                  borderRadius: radius.sm,
                  background: highlighted ? stepColor : color.border,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  fontSize: font.size.xs * 0.85,
                  color: '#FFF',
                  fontFamily: font.family.mono,
                  fontWeight: 700,
                }}>
                  {i + 1}
                </div>

                {/* Step block */}
                <div style={{
                  flex: 1,
                  background: highlighted
                    ? hexToRgba(stepColor, 0.15)
                    : color.surface,
                  border: `2px solid ${highlighted ? stepColor : color.border}`,
                  borderRadius: radius.md,
                  padding: `${spacing.xs + 2}px ${spacing.sm}px`,
                }}>
                  <code style={{
                    color: highlighted ? color.text.primary : color.text.muted,
                    fontSize: font.size.sm * 0.9,
                    fontFamily: font.family.mono,
                    fontWeight: highlighted ? 600 : 400,
                    display: 'block',
                    lineHeight: 1.4,
                  }}>
                    {step.code || step.label}
                  </code>
                  {subtext && highlighted && (
                    <p style={{
                      color: color.text.secondary,
                      fontSize: font.size.xs * 0.85,
                      fontFamily: font.family.primary,
                      margin: `${spacing.xs / 2}px 0 0`,
                      lineHeight: font.lineHeight.normal,
                    }}>
                      {subtext}
                    </p>
                  )}
                  {hasArrays && (
                    <div style={{ marginTop: 4 }}>
                      {renderArrayRow(step.array, step.splitAt !== undefined ? 'split' : null, step, stepColor, `${step.id}-arr`)}
                      {renderArrayRow(step.leftArray, 'left', step, stepColor, `${step.id}-left`)}
                      {renderArrayRow(step.rightArray, 'right', step, stepColor, `${step.id}-right`)}
                      {renderArrayRow(step.resultArray, 'merged', step, stepColor, `${step.id}-res`)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}

// ─── SCIENCE DIAGRAM Scene ────────────────────────────────────────────────────
// SVG-based animated science diagram supporting both nodes/arrows and stages/flows.

export function ScienceDiagramScene({ scene, resolvedEvents = [], captions = [], sceneStartFrame = 0 }) {
  const frame = useCurrentFrame();
  const rawNodes = scene?.visual?.data?.nodes || scene?.visual?.data?.stages || [];
  const rawArrows = scene?.visual?.data?.arrows || scene?.visual?.data?.flows || [];
  const palette = diagramColors || [color.accent, '#3B82F6', '#F59E0B', '#10B981', '#8B5CF6', '#EF4444'];

  const SVG_W = 900;
  const SVG_H = 1100;

  const ICON_MAP = {
    user: '👤',
    database: '💾',
    db: '💾',
    cpu: '⚡',
    ai: '🤖',
    robot: '🤖',
    brain: '🧠',
    search: '🔍',
    doc: '📄',
    document: '📄',
    file: '📄',
    check: '✅',
    lock: '🔒',
    cloud: '☁️',
    server: '🖥️',
    network: '🌐',
    code: '💻',
  };

  const getIcon = (icon, fallback) => {
    if (!icon) return fallback;
    const k = String(icon).toLowerCase().trim();
    return ICON_MAP[k] || (k.length <= 2 ? icon : fallback);
  };

  let nodes = rawNodes.map((n, idx) => ({
    id: n.id || `node-${idx + 1}`,
    label: n.label || n.title || `Stage ${idx + 1}`,
    x: typeof n.x === 'number' ? n.x : (20 + idx * 30),
    y: typeof n.y === 'number' ? n.y : 50,
    icon: getIcon(n.icon, null),
    description: n.description || n.detail,
  }));

  if (nodes.length === 0) {
    nodes = [
      { id: 's1', label: 'User Query', x: 20, y: 50, icon: '👤' },
      { id: 's2', label: 'Vector DB', x: 50, y: 50, icon: '💾' },
      { id: 's3', label: 'LLM Gen', x: 80, y: 50, icon: '⚡' },
    ];
  }

  let arrows = rawArrows.map((a, idx) => ({
    id: a.id || `arrow-${idx + 1}`,
    from: a.from || (nodes[idx] ? nodes[idx].id : nodes[0]?.id),
    to: a.to || (nodes[idx + 1] ? nodes[idx + 1].id : nodes[nodes.length - 1]?.id),
    label: a.label || '',
  }));

  if (arrows.length === 0 && nodes.length > 1) {
    arrows = nodes.slice(0, -1).map((n, idx) => ({
      id: `arrow-${idx + 1}`,
      from: n.id,
      to: nodes[idx + 1].id,
      label: '',
    }));
  }

  const isRevealed = (nodeId) => isElementRevealed(resolvedEvents, nodeId, frame, sceneStartFrame);

  const headerOpacity = interpolate(frame, [0, 12], [0, 1], { extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill>
      <SceneBackground scene={scene} accentBar />

      <div style={{
        position: 'absolute',
        top: layout.safeTop,
        bottom: layout.safeBottom,
        left: layout.safeLeft,
        right: layout.safeRight,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.md,
        zIndex: 10,
      }}>
        {/* Header */}
        <div style={{ opacity: headerOpacity }}>
          <span style={{
            color: color.accent,
            fontSize: font.size.xs,
            fontFamily: font.family.primary,
            fontWeight: font.weight.bold,
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
          }}>Science Diagram</span>
          <h2 style={{
            color: color.text.primary,
            fontSize: font.size.xl,
            fontFamily: font.family.primary,
            fontWeight: font.weight.extrabold,
            margin: `${spacing.xs}px 0 0`,
            lineHeight: font.lineHeight.tight,
          }}>
            {scene?.kicker || scene?.title}
          </h2>
        </div>

        {/* SVG diagram */}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            style={{ width: '100%', maxHeight: '80%' }}
          >
            <defs>
              <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="10" refY="3.5" orient="auto">
                <polygon points="0 0, 10 3.5, 0 7" fill={color.accent} />
              </marker>
            </defs>

            {/* Arrows */}
            {arrows.map((arrow, ai) => {
              const fromNode = nodes.find(n => n.id === arrow.from);
              const toNode = nodes.find(n => n.id === arrow.to);
              if (!fromNode || !toNode) return null;
              const arrowProgress = interpolate(frame, [15 + ai * 8, 25 + ai * 8], [0, 1], {
                extrapolateLeft: 'clamp',
                extrapolateRight: 'clamp',
              });
              const x1 = (fromNode.x / 100) * SVG_W;
              const y1 = (fromNode.y / 100) * SVG_H;
              const x2 = (toNode.x / 100) * SVG_W;
              const y2 = (toNode.y / 100) * SVG_H;
              const len = Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2) || 1;
              const nx = (x2 - x1) / len;
              const ny = (y2 - y1) / len;
              const ex = x1 + nx * len * arrowProgress;
              const ey = y1 + ny * len * arrowProgress;

              return (
                <g key={`arrow-${ai}`} opacity={arrowProgress}>
                  <line
                    x1={x1} y1={y1} x2={ex} y2={ey}
                    stroke={color.accent}
                    strokeWidth={3}
                    markerEnd={arrowProgress >= 0.95 ? 'url(#arrowhead)' : undefined}
                    strokeLinecap="round"
                  />
                  {arrow.label && arrowProgress > 0.5 && (
                    <text
                      x={(x1 + ex) / 2}
                      y={(y1 + ey) / 2 - 12}
                      fill={color.text.secondary}
                      fontSize={22}
                      textAnchor="middle"
                      fontFamily="sans-serif"
                    >
                      {arrow.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Nodes */}
            {nodes.map((node, ni) => {
              const revealed = isRevealed(node.id);
              const nodeColor = palette[ni % palette.length];
              const nx = (node.x / 100) * SVG_W;
              const ny = (node.y / 100) * SVG_H;
              const nodeProg = spring({
                frame: frame - (3 + ni * 7),
                fps: 30,
                config: { damping: 14, stiffness: 180 },
                durationInFrames: 25,
              });
              const scale = revealed ? Math.min(1, nodeProg) : 0.3;

              return (
                <g key={node.id} transform={`translate(${nx},${ny}) scale(${scale})`} style={{ transformOrigin: `${nx}px ${ny}px` }}>
                  {/* Circle */}
                  <circle r={60} fill={revealed ? nodeColor : color.border} opacity={0.9} />
                  {/* Icon or letter */}
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={node.icon ? 48 : 36}
                    fill="#FFF"
                    fontFamily="sans-serif"
                    fontWeight="bold"
                  >
                    {node.icon || (node.label || '?')[0]}
                  </text>
                  {/* Label below */}
                  <text
                    textAnchor="middle"
                    y={80}
                    fontSize={24}
                    fill={revealed ? color.text.primary : color.text.muted}
                    fontFamily="sans-serif"
                    fontWeight="600"
                  >
                    {node.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      <CaptionOverlay captions={captions} sceneStartFrame={sceneStartFrame} />
    </AbsoluteFill>
  );
}
