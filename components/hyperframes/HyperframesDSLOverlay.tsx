/**
 * HyperframesDSLOverlay
 *
 * Renders a HyperframesDSL config as a transparent caption overlay using
 * pure DOM/CSS — no iframe, no eval, no GSAP. The same DSL is consumed by
 * `drawDSLCaption` in hyperframesCanvasRenderer.ts so preview matches export.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ClipKeyframe, HyperframesDSL } from '../../types';
import {
  DSL_COMP_W, DSL_COMP_H,
  evaluateTracks,
  splitText,
  staggerOffset,
  transformText,
  mixHexColors,
  activeWordIndex,
  syntheticWordTimings,
  type WordTiming,
} from '../../utils/hyperframesDSL';
import { resolveHyperframesDSLChannels } from '../../utils/keyframeChannels';

interface Props {
  dsl: HyperframesDSL;
  text: string;
  sourceTime: number;
  eventStartTime: number;
  eventEndTime?: number;
  wordTimings?: WordTiming[];
  isPlaying: boolean;
  containerWidth: number;
  containerHeight: number;
  onMouseDown?: (e: React.MouseEvent) => void;
  divRef?: React.RefObject<HTMLDivElement>;
  style?: React.CSSProperties;
  keyframes?: ClipKeyframe[];
  channelTime?: number;
}

function computeScale(w: number, h: number) {
  return Math.min(w / DSL_COMP_W, h / DSL_COMP_H);
}

export default function HyperframesDSLOverlay({
  dsl,
  text,
  sourceTime,
  eventStartTime,
  eventEndTime,
  wordTimings,
  isPlaying,
  containerWidth,
  containerHeight,
  onMouseDown,
  divRef,
  style,
  keyframes,
  channelTime,
}: Props) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  // Drives re-render at ~60fps during playback so transforms update smoothly
  // (parent's React updates are too coarse — same trick as HyperframesCaptionOverlay)
  const [tick, setTick] = useState(0);
  const rafRef = useRef<number | null>(null);
  const baselineRef = useRef({ time: sourceTime, wallclock: performance.now(), playing: isPlaying });

  useEffect(() => {
    baselineRef.current = { time: sourceTime, wallclock: performance.now(), playing: isPlaying };
    if (!isPlaying) {
      if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
      setTick(t => t + 1);
      return;
    }
    if (rafRef.current != null) return;
    const loop = () => { rafRef.current = requestAnimationFrame(loop); setTick(t => t + 1); };
    rafRef.current = requestAnimationFrame(loop);
    return () => {
      if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    };
  }, [sourceTime, isPlaying]);

  // Effective playhead — extrapolate from baseline during playback
  const effectiveSource = useMemo(() => {
    const b = baselineRef.current;
    if (!b.playing) return sourceTime;
    return b.time + (performance.now() - b.wallclock) / 1000;
    // tick is intentionally a dependency to force re-eval each rAF
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, sourceTime]);

  const offset = Math.max(0, effectiveSource - eventStartTime);
  const resolvedDSL = useMemo(
    () => resolveHyperframesDSLChannels(dsl, keyframes, channelTime ?? offset),
    [dsl, keyframes, channelTime, offset],
  );
  const scale = computeScale(containerWidth, containerHeight);

  const { units, lines, wordsPerLine } = useMemo(
    () => splitText(text || '', resolvedDSL.split, 40),
    [text, resolvedDSL.split],
  );

  const totalUnits = units.length;
  const stagger   = resolvedDSL.stagger ?? 0;
  const duration  = resolvedDSL.duration;
  const staggerFn = resolvedDSL.staggerFn ?? 'linear';

  // Karaoke
  const ws = useMemo(() => (text || '').split(/\s+/).filter(Boolean), [text]);
  const timings = wordTimings && wordTimings.length
    ? wordTimings
    : syntheticWordTimings(ws, eventStartTime, eventEndTime ?? eventStartTime + 10);
  const activeWord = activeWordIndex(timings, effectiveSource);

  // ── Position container ────────────────────────────────────────────────────
  // We render in 1920x1080 author space then transform-scale to fit container.
  const baseX = DSL_COMP_W / 2;
  const baseY = DSL_COMP_H - resolvedDSL.layout.bottom;
  const align = resolvedDSL.layout.align ?? 'center';

  // Per-line render: assemble units into lines for positioning
  const lineUnits = useMemo(() => {
    if (resolvedDSL.split === 'element' || resolvedDSL.split === 'line') {
      // each unit IS a line
      return units.map((u, i) => ({ line: u.text, units: [u], lineIndex: i }));
    }
    // word/letter — group by lineIndex
    const map = new Map<number, typeof units>();
    units.forEach(u => {
      if (!map.has(u.lineIndex)) map.set(u.lineIndex, []);
      map.get(u.lineIndex)!.push(u);
    });
    return Array.from(map.entries()).map(([lineIndex, us]) => ({
      line: lines[lineIndex] ?? '',
      units: us,
      lineIndex,
    }));
  }, [units, lines, resolvedDSL.split]);

  const fontSize = resolvedDSL.style.fontSize ?? 80;
  const lineHeight = (resolvedDSL.layout.lineHeight ?? 1.15) * fontSize;
  const totalLines = lineUnits.length;

  const fontFamily = resolvedDSL.style.fontFamily ?? 'Inter';
  const fontWeight = resolvedDSL.style.fontWeight ?? '700';
  const baseColor  = resolvedDSL.style.color ?? '#ffffff';
  const tt = resolvedDSL.style.textTransform ?? 'none';

  // ── Effects → CSS shadows / strokes ───────────────────────────────────────
  const baseTextShadow = useMemo(() => {
    const parts: string[] = [];
    if (resolvedDSL.effects?.shadow) {
      const s = resolvedDSL.effects.shadow;
      parts.push(`${s.offsetX ?? 0}px ${s.offsetY ?? 2}px ${s.blur}px ${s.color}`);
    }
    if (resolvedDSL.effects?.glow) {
      const g = resolvedDSL.effects.glow;
      parts.push(`0 0 ${g.blur}px ${g.color}`);
    }
    return parts.join(', ');
  }, [resolvedDSL.effects?.shadow, resolvedDSL.effects?.glow]);

  const strokeStyles: React.CSSProperties = useMemo(() => {
    if (!resolvedDSL.effects?.stroke || resolvedDSL.effects.stroke.width <= 0) return {};
    const w = resolvedDSL.effects.stroke.width;
    const c = resolvedDSL.effects.stroke.color;
    return {
      WebkitTextStroke: `${w}px ${c}`,
      paintOrder: 'stroke fill',
    };
  }, [resolvedDSL.effects?.stroke]);

  // RGB split jitter — needs current time
  const rgbSplitTransforms = useMemo(() => {
    if (!resolvedDSL.effects?.rgbSplit) return null;
    const r = resolvedDSL.effects.rgbSplit;
    const jitter = r.jitter ?? 0;
    const freq = r.jitterFreq ?? 8;
    const t = effectiveSource;
    const jx = jitter > 0 ? (Math.sin(t * freq * 6.28) * jitter) : 0;
    const jy = jitter > 0 ? (Math.cos(t * freq * 7.13) * jitter) : 0;
    return {
      red:  { x: r.redOffset[0]  + jx, y: r.redOffset[1]  + jy },
      blue: { x: r.blueOffset[0] - jx, y: r.blueOffset[1] - jy },
    };
  }, [resolvedDSL.effects?.rgbSplit, effectiveSource]);

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div
      ref={(el) => {
        wrapperRef.current = el;
      }}
      onMouseDown={onMouseDown}
      style={{
        position: 'absolute', inset: 0,
        width: containerWidth, height: containerHeight,
        pointerEvents: 'auto', cursor: 'grab',
        overflow: 'hidden', background: 'transparent',
        ...style,
      }}
    >
      {/* Author-space stage scaled to container */}
      <div
        style={{
          position: 'absolute',
          width: DSL_COMP_W, height: DSL_COMP_H,
          left: '50%', top: '50%',
          transform: `translate(-50%, -50%) scale(${scale})`,
          transformOrigin: 'center center',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: 0, right: 0,
            bottom: resolvedDSL.layout.bottom,
            display: 'flex',
            flexDirection: 'column',
            alignItems: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center',
            textAlign: align,
            gap: 0,
            paddingLeft: align === 'left' ? 60 : 0,
            paddingRight: align === 'right' ? 60 : 0,
          }}
        >
          <div
            ref={(el) => {
              if (divRef) (divRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
            }}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center',
              width: 'fit-content',
            }}
          >
            {lineUnits.map(({ units: lineUs, lineIndex }) => (
              <div
                key={lineIndex}
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  gap: 0,
                  justifyContent: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center',
                  lineHeight: `${lineHeight}px`,
                  whiteSpace: 'nowrap',
                }}
              >
                {lineUs.map((u, idx) => {
                const isLastUnitOnLine = idx === lineUs.length - 1;
                const nextUnit = lineUs[idx + 1];
                const t0 = staggerOffset(u.globalIndex, totalUnits, stagger, staggerFn);
                const unitTime = offset - t0;
                const v = evaluateTracks(resolvedDSL.tracks, duration, unitTime, effectiveSource, u.globalIndex);

                const wordIdxForUnit = resolvedDSL.split === 'word' || resolvedDSL.split === 'letter'
                  ? (u.wordIndex ?? u.globalIndex)
                  : -1;
                const isActiveWord = resolvedDSL.karaoke?.enabled && wordIdxForUnit === activeWord;
                const isPastWord   = resolvedDSL.karaoke?.enabled && wordIdxForUnit >= 0 && wordIdxForUnit < activeWord;

                let color = baseColor;
                if (v.colorMix !== undefined && v.colorPair) {
                  color = mixHexColors(v.colorPair[0], v.colorPair[1], v.colorMix) || color;
                }
                if (isActiveWord && resolvedDSL.karaoke?.color) color = resolvedDSL.karaoke.color;

                const opacity = v.opacity * (isPastWord ? (resolvedDSL.karaoke?.pastOpacity ?? 1) : 1);
                const karaokeScale = isActiveWord && resolvedDSL.karaoke?.scale ? resolvedDSL.karaoke.scale : 1;

                const transform = [
                  `translate(${v.translateX}px, ${v.translateY}px)`,
                  `scale(${v.scaleX * karaokeScale}, ${v.scaleY * karaokeScale})`,
                  `rotate(${v.rotate}deg)`,
                  v.skewX ? `skewX(${v.skewX}deg)` : '',
                  v.skewY ? `skewY(${v.skewY}deg)` : '',
                ].filter(Boolean).join(' ');

                const filter = v.blur > 0 ? `blur(${v.blur}px)` : undefined;

                // Karaoke glow + bg
                const activeShadow = isActiveWord && resolvedDSL.karaoke?.glow
                  ? `0 0 ${resolvedDSL.karaoke.glow.blur}px ${resolvedDSL.karaoke.glow.color}` + (baseTextShadow ? `, ${baseTextShadow}` : '')
                  : baseTextShadow;

                const activeBg = isActiveWord && resolvedDSL.karaoke?.background?.color !== 'transparent' && resolvedDSL.karaoke?.background
                  ? {
                      backgroundColor: resolvedDSL.karaoke.background.color,
                      padding: `${resolvedDSL.karaoke.background.padY}px ${resolvedDSL.karaoke.background.padX}px`,
                      borderRadius: 6,
                    }
                  : {};

                const charText = transformText(u.text, tt);

                const padRight = resolvedDSL.split === 'word' && !isLastUnitOnLine
                  ? '0.3em'
                  : resolvedDSL.split === 'letter' && nextUnit?.localIndex === 0
                    ? '0.3em'
                    : 0;

                const baseUnitStyle: React.CSSProperties = {
                  display: 'inline-block',
                  fontFamily, fontWeight, fontSize, color,
                  letterSpacing: resolvedDSL.style.letterSpacing ?? 0,
                  opacity,
                  transform,
                  transformOrigin: 'center center',
                  filter,
                  textShadow: activeShadow || undefined,
                  willChange: 'transform, opacity',
                  paddingRight: padRight,
                  ...strokeStyles,
                  ...activeBg,
                };

                // RGB split: render two color-channel ghosts behind the main char
                if (rgbSplitTransforms) {
                  return (
                    <span key={`${u.lineIndex}_${u.globalIndex}_${u.localIndex}`} style={{ position: 'relative', display: 'inline-block', paddingRight: padRight }}>
                      <span style={{
                        ...baseUnitStyle,
                        position: 'absolute', inset: 0, paddingRight: 0,
                        color: '#ff0044',
                        transform: `${transform} translate(${rgbSplitTransforms.red.x}px, ${rgbSplitTransforms.red.y}px)`,
                        mixBlendMode: 'screen',
                      }}>{charText}</span>
                      <span style={{
                        ...baseUnitStyle,
                        position: 'absolute', inset: 0, paddingRight: 0,
                        color: '#00ddff',
                        transform: `${transform} translate(${rgbSplitTransforms.blue.x}px, ${rgbSplitTransforms.blue.y}px)`,
                        mixBlendMode: 'screen',
                      }}>{charText}</span>
                      <span style={{ ...baseUnitStyle, paddingRight: 0, position: 'relative' }}>{charText}</span>
                    </span>
                  );
                }

                return (
                  <span key={`${u.lineIndex}_${u.globalIndex}_${u.localIndex}`} style={baseUnitStyle}>{charText}</span>
                );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
