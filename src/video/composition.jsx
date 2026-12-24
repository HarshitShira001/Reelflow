/**
 * ReelFlow — Main Remotion Composition
 * Routes compiled timeline scenes to the correct visual component.
 */
import React from 'react';
import { AbsoluteFill, Sequence, Audio, useCurrentFrame, useVideoConfig, interpolate } from 'remotion';
import {
  TitleScene,
  TakeawayScene,
  FlowScene,
  ComparisonScene,
  BinarySearchScene,
  AlgorithmScene,
  ScienceDiagramScene,
  DiagramScene,
  ChartScene,
  TimelineSceneComponent,
  ProcessScene,
  StatsScene,
  ConceptScene,
  CinematicScene,
} from './scenes.jsx';

// ─── Scene Router ─────────────────────────────────────────────────────────────

function isPlaceholderFlowSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return true;
  return steps.some(s =>
    s?.label === 'Knowledge Synthesis' || s?.label === 'Validated Output'
  );
}

function resolveComponent(planScene) {
  const map = {
    'title':          TitleScene,
    'takeaway':       TakeawayScene,
    'flow':           FlowScene,
    'comparison':     ComparisonScene,
    'binary-search':  BinarySearchScene,
    'algorithm':      AlgorithmScene,
    'science-diagram': ScienceDiagramScene,
    'diagram':        DiagramScene,
    'chart':          ChartScene,
    'timeline':       TimelineSceneComponent,
    'process':        ProcessScene,
    'stats':          StatsScene,
    'concept':        ConceptScene,
    'cinematic':      CinematicScene,
  };
  const componentName = planScene?.visual?.component || 'title';
  const data = planScene?.visual?.data || {};

  // Recover legacy scenes saved as 'flow' with placeholder steps despite rich component data
  if (componentName === 'flow' && isPlaceholderFlowSteps(data.steps)) {
    if ((Array.isArray(data.nodes) && data.nodes.length > 0) || (Array.isArray(data.stages) && data.stages.length > 0)) {
      return ScienceDiagramScene;
    }
    if (data.left || data.right || data.leftHeading || data.rightHeading) {
      return ComparisonScene;
    }
    if ((Array.isArray(data.stats) && data.stats.length > 0) || data.value !== undefined || data.stat !== undefined) {
      return StatsScene;
    }
    if (data.term || data.definition) {
      return ConceptScene;
    }
  }

  return map[componentName] || CinematicScene;
}

// ─── Scene Transition Wrapper ────────────────────────────────────────────────
// Cinematic cross-dissolve with subtle enter/exit scale transition for smooth flow.

function SceneFade({ durationInFrames, children, sceneIndex = 0 }) {
  const frame = useCurrentFrame();
  if (durationInFrames < 4) {
    return <AbsoluteFill>{children}</AbsoluteFill>;
  }
  const FADE_IN = Math.min(12, Math.max(1, Math.floor((durationInFrames - 1) / 3)));
  const FADE_OUT = Math.min(10, Math.max(1, Math.floor((durationInFrames - 1) / 3)));
  const fadeOutStart = Math.max(FADE_IN + 1, durationInFrames - FADE_OUT);

  const opacity = interpolate(
    frame,
    [0, FADE_IN, fadeOutStart, durationInFrames],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Subtle smooth zoom transition across cut boundaries
  const enterScale = interpolate(frame, [0, FADE_IN], [1.03, 1.0], { extrapolateRight: 'clamp' });
  const exitScale = interpolate(frame, [fadeOutStart, durationInFrames], [1.0, 1.02], { extrapolateLeft: 'clamp' });
  const scale = frame < FADE_IN ? enterScale : (frame > fadeOutStart ? exitScale : 1.0);

  return (
    <AbsoluteFill style={{ opacity, transform: `scale(${scale})`, transformOrigin: 'center center' }}>
      {children}
    </AbsoluteFill>
  );
}

// ─── Single Scene with Audio ───────────────────────────────────────────────────

function SceneWithAudio({ sceneData, planScene, allCaptions, sceneStartFrame, durationInFrames, sceneIndex = 0 }) {
  const SceneComponent = resolveComponent(planScene);

  // Filter captions that belong to this scene
  const sceneCaptions = allCaptions.filter(c => c.sceneId === sceneData.sceneId);
  const audioSrc = sceneData.audioDataUri || sceneData.audioPath;

  return (
    <AbsoluteFill>
      {/* Audio for this scene */}
      {audioSrc && (
        <Audio
          src={audioSrc}
          startFrom={0}
          volume={1}
        />
      )}

      {/* Visual component with cinematic transition */}
      <SceneFade durationInFrames={durationInFrames} sceneIndex={sceneIndex}>
        <SceneComponent
          scene={planScene}
          resolvedEvents={sceneData.resolvedEvents || []}
          captions={sceneCaptions}
          sceneStartFrame={sceneStartFrame}
          durationInFrames={durationInFrames}
          sceneIndex={sceneIndex}
        />
      </SceneFade>
    </AbsoluteFill>
  );
}

// ─── Main Composition ─────────────────────────────────────────────────────────

/**
 * Main composition props — passed from renderMedia.
 *
 * @param {Object} props.timeline - CompiledTimeline
 * @param {Object[]} props.plan.scenes - Plan scenes (for visual data)
 */
export function ReelFlowComposition({ timeline, plan }) {
  if (!timeline || !plan) {
    return (
      <AbsoluteFill style={{ background: '#1A1A1A', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <p style={{ color: 'white', fontSize: 48, fontFamily: 'sans-serif' }}>Loading...</p>
      </AbsoluteFill>
    );
  }

  const planSceneMap = new Map(plan.scenes.map(s => [s.id, s]));

  return (
    <AbsoluteFill>
      {timeline.scenes.map((sceneData, sceneIndex) => {
        const planScene = planSceneMap.get(sceneData.sceneId);
        if (!planScene) return null;

        const durationInFrames = sceneData.endFrame - sceneData.startFrame;
        if (durationInFrames <= 0) return null;

        return (
          <Sequence
            key={sceneData.sceneId}
            from={sceneData.startFrame}
            durationInFrames={durationInFrames}
            name={sceneData.sceneId}
          >
            <SceneWithAudio
              sceneData={sceneData}
              planScene={planScene}
              allCaptions={timeline.allCaptions}
              sceneStartFrame={sceneData.startFrame}
              durationInFrames={durationInFrames}
              sceneIndex={sceneIndex}
            />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}

// ─── Remotion Root ────────────────────────────────────────────────────────────

import { Composition, registerRoot } from 'remotion';

export function RemotionRoot() {
  // Default composition — actual values injected at render time
  return (
    <Composition
      id="ReelFlow"
      component={ReelFlowComposition}
      durationInFrames={2700}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={{
        timeline: null,
        plan: null,
      }}
    />
  );
}

registerRoot(RemotionRoot);

