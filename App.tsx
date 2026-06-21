import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { loadHotkeyOverrides, getAllBindings, matchesBinding } from './utils/hotkeys';
import { createPortal } from 'react-dom';
import Timeline from './components/Timeline';
import ChatPanel from './components/ChatPanel';
import TranscriptPanel from './components/TranscriptPanel';
import PropertiesPanel from './components/PropertiesPanel';
import MediaBin from './components/MediaBin';
import ViewportOverlay from './components/ViewportOverlay';
import ExportModal from './components/ExportModal';
import SettingsPanel from './components/SettingsPanel';
import GraphEditor from './components/GraphEditor';
import { ProjectState, Segment, ChatMessage, ProcessingStatus, MediaItem, TransitionType, Transition, SubtitleStyle, TitleStyle, TitleLayer, AnalysisEvent, ViewportSettings, ClipKeyframe, ExportSettings, AspectRatioPreset, SubtitleTemplate, REMOTION_FPS, VibeCutTracker, TrackedFrame, TrackingMode, KeywordEmphasis, TextAnimation, RemovedWord, PivotKeyframe, ColorCorrection, ColorGrading, ChannelDef, SplineMaskLayer, SplineMaskVertex } from './types';
import { DEFAULT_COLOR_CORRECTION, buildCSSFilter, buildSVGFilterMarkup, buildCanvasFilter, needsAdvancedCorrection, applyAdvancedCorrection, isDefaultCC } from './utils/colorCorrection';
import { DEFAULT_COLOR_GRADING, isGradingDefault, migrateColorCorrection } from './utils/colorGradingDefaults';
import { applyColorGradingToImageData } from './utils/colorGradingExport';
import ColorGradingCanvas from './components/ColorGradingCanvas';
import RemotionPreview from './components/remotion/RemotionPreview';
import TemplateManager from './components/remotion/TemplateManager';
import TransitionPanel from './components/TransitionPanel';
import { renderTransition as renderTransitionCanvas } from './utils/transitionRenderer';
import AnimatedText from './components/remotion/AnimatedText';
import HyperframesCaptionOverlay from './components/hyperframes/HyperframesCaptionOverlay';
import HyperframesDSLOverlay from './components/hyperframes/HyperframesDSLOverlay';
import GraphicLayerOverlay from './components/GraphicLayerOverlay';
import GraphicLayerPanel from './components/GraphicLayerPanel';
import { analyzeVideoContent, generateVibeEdit, chatWithVideoContext, transcribeAudio, performDeepAnalysis, detectPersonPosition, detectFillerWords, detectFillersFromTranscript, redetectFillerWords, redetectFillersFromTranscript, FillerDetection } from './services/geminiService';
import FillerConfirmModal from './components/FillerConfirmModal';
import type { FillerDetectionWithMedia } from './components/FillerConfirmModal';
import { YoutubeImportModal } from './components/YoutubeImportModal';
import ContentLibraryPage from './pages/ContentLibraryPage';
import { GeneratedShort, contentDB } from './services/contentDatabase';
import PublishPanel from './components/PublishPanel';
import { generateSocialPackages, buildSocialPackagesPrompt, importSocialPackagesFromJson } from './services/contentAIService';
import { getInterpolatedTransform, ASPECT_RATIO_PRESETS, calculateCropRegion, getInterpolatedPivot } from './utils/interpolation';
import { resolveGradientStops, buildGradientCSS } from './utils/gradientUtils';
import { drawSubtitleOnCanvas } from './utils/canvasSubtitleRenderer';
import { drawHyperframesCaption } from './utils/hyperframesCanvasRenderer';
import { drawGraphicLayers, preloadGraphicImages } from './utils/graphicLayerCanvas';
import { applyTemplateVariablesToDSL, getDefaultTemplateVariables, inferHyperframeTemplateManifest } from './utils/hyperframesTemplateManifest';
import { BUILTIN_CHANNELS, getInterpolatedChannelValue, templateChannelsFromDSL } from './utils/keyframeChannels';
import { activeMaskForSegmentAtTime, applyMaskClipToCanvas, maskChannelsFor, maskValueAtTime } from './utils/maskRender';
import { analyzeAndGenerateKeyframes, TrackingSegment, captureTemplateFromVideo, trackManualTrackers, generateStabilizationKeyframes, generateFollowKeyframes, scanAndGenerateThresholdKeyframes, detectPersonInFrame } from './services/templateTrackingService';
import { fullScanAndCenter, trackHeadForPivot, headTrackForPivot } from './services/trackingBridge';
import TrackingPanel from './components/TrackingPanel';
import ChannelBox from './components/ChannelBox';
import { AudioMixerPanel } from './components/AudioMixerPanel';
import { createDefaultAudioMixer } from './utils/audioMixerDefaults';
import { buildAudioChain } from './utils/audioProcessingChain';
import type { AudioChain } from './utils/audioProcessingChain';
import type { AudioMixerState } from './types';
import RenderQueuePanel from './components/RenderQueuePanel';
import MusicLibraryPanel, { MusicGenerationContext, MusicTrack } from './components/MusicLibraryPanel';
import SequenceColorPanel, { SequenceHistogramData } from './components/SequenceColorPanel';
import { renderQueue } from './services/renderQueue';
import type { RendererDeps } from './services/offlineRenderer';
import TrackerOverlay from './components/TrackerOverlay';
import GizmoOverlay from './components/GizmoOverlay';
import StockBrowser from './components/StockBrowser';
import ResizeHandle from './components/ResizeHandle';
import { getSessionLog, getSessionTotal, clearSession, onCostUpdate, offCostUpdate, initCostTracker, trackExternalCost, CostEntry } from './services/costTracker';
import { getAudioBuffer, getAudioBufferLowRes, getPreviewAudioBuffer, snapFillerRange, snapClipBoundaries, clearAudioBufferCache, findSilenceGaps } from './utils/audioAnalysis';
import { crossfadeVolumes } from './utils/audioCrossfade';
import { autoWrapDialogueText } from './utils/autoWrapText';
import { startHealthPolling, stopHealthPolling, onStatusChange } from './services/serverHealth';
import { loadGoogleFont } from './services/googleFontsService';
import { listSavedProjects, saveProjectToFile, loadProjectFromFile, deleteProjectFile, exportAllData, importAllData, SavedProjectInfo } from './services/saveApi';
import { drawTransformedMedia } from './utils/videoTransformCanvas';
import { PreviewCacheManager, PreviewCacheRange, PreviewCacheSummary, buildCutPreviewRanges, makePreviewCacheSignature } from './utils/previewCacheManager';
import { VIBECUT_BUILD_INFO, formatBuildStamp } from './utils/version';
import { uploadLocalVideoToCache } from './utils/localVideoImport';

const INITIAL_SUBTITLE_STYLE: SubtitleStyle = {
  fontFamily: 'Arial',
  fontSize: 57,
  color: '#ffffff',
  backgroundColor: '#000000',
  backgroundOpacity: 0.8,
  backgroundType: 'rounded',
  boxBorderColor: '#ffffff',
  boxBorderWidth: 0,
  boxBorderRadius: 8,
  bottomOffset: 10,
  textAlign: 'center',
  bold: false,
  italic: false
};

const INITIAL_TITLE_STYLE: TitleStyle = {
  fontFamily: 'Arial',
  fontSize: 20,
  color: '#ffffff',
  backgroundColor: '#6366f1',
  backgroundOpacity: 0.9,
  backgroundType: 'rounded',
  boxBorderColor: '#818cf8',
  boxBorderWidth: 2,
  boxBorderRadius: 12,
  topOffset: 15,
  textAlign: 'center',
  bold: true,
  italic: false
};

const INITIAL_STATE: ProjectState = {
  library: [],
  segments: [],
  currentTime: 0,
  isPlaying: false,
  activeSegmentIndex: 0,
  loopMode: false,
  subtitleStyle: INITIAL_SUBTITLE_STYLE,
  titleStyle: INITIAL_TITLE_STYLE,
  titleLayer: null,
  activeSubtitleTemplate: null,
  activeTitleTemplate: null,
  activeKeywordAnimation: null,
  removedWords: [],
  sequenceColorCorrection: undefined,
  sequenceColorKeyframes: [],
  dialogueLayerVisible: true,
  titlesLayerVisible: true,
  graphicLayers: [],
  graphicLayersVisible: true,
  maskLayers: [],
};

const cleanMusicText = (text: string, max = 160) => {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trim()}...` : cleaned;
};

const inferMusicCueRole = (
  text: string,
  timelineStart: number,
  timelineEnd: number,
  totalDuration: number,
  index: number,
  total: number
): MusicGenerationContext['cues'][number]['role'] => {
  const lower = text.toLowerCase();
  if (timelineStart <= 3.5 || index === 0) return 'hook';
  if (timelineEnd >= totalDuration - 4 || index === total - 1) return 'mic_drop';
  if (/[?!]/.test(text) || /\b(why|what if|but|however|struggle|fear|pain|lost|broken)\b/.test(lower)) return 'tension';
  if (/\b(therefore|this is why|listen|remember|truth|jesus|god|grace|hope|faith|freedom|changed|breakthrough|promise|calling)\b/.test(lower)) return 'lift';
  if (timelineStart >= totalDuration * 0.75) return 'resolve';
  return 'build';
};

const buildCurrentEditMusicContext = (project: ProjectState, durationSec: number): MusicGenerationContext | null => {
  const visualSegments = project.segments
    .filter(seg => seg.type !== 'audio' && seg.type !== 'blank' && seg.endTime > seg.startTime)
    .slice()
    .sort((a, b) => a.timelineStart - b.timelineStart || (a.track || 0) - (b.track || 0));

  if (visualSegments.length === 0) return null;

  const mediaById = new Map(project.library.map(media => [media.id, media]));
  const finiteDuration = Number.isFinite(durationSec) && durationSec > 0
    ? durationSec
    : Math.max(...visualSegments.map(seg => seg.timelineStart + (seg.endTime - seg.startTime)), 0);

  const cuts = visualSegments.map(seg => ({
    time: Math.max(0, seg.timelineStart),
    endTime: Math.max(seg.timelineStart, seg.timelineStart + (seg.endTime - seg.startTime)),
    sourceStart: seg.startTime,
    sourceEnd: seg.endTime,
    description: cleanMusicText(seg.description || mediaById.get(seg.mediaId)?.name || 'video clip', 90),
  }));

  const cueDrafts: Array<{ time: number; endTime: number; text: string }> = [];
  for (const seg of visualSegments) {
    const media = mediaById.get(seg.mediaId);
    const dialogueEvents = media?.analysis?.events?.filter(evt =>
      evt.type === 'dialogue' &&
      evt.endTime > seg.startTime &&
      evt.startTime < seg.endTime &&
      cleanMusicText(evt.details, 220)
    ) || [];

    for (const evt of dialogueEvents) {
      const localStart = Math.max(0, evt.startTime - seg.startTime);
      const localEnd = Math.max(localStart, Math.min(seg.endTime - seg.startTime, evt.endTime - seg.startTime));
      cueDrafts.push({
        time: seg.timelineStart + localStart,
        endTime: seg.timelineStart + localEnd,
        text: cleanMusicText(evt.details, 170),
      });
    }
  }

  const cues = cueDrafts
    .sort((a, b) => a.time - b.time || a.endTime - b.endTime)
    .slice(0, 24)
    .map((cue, index, arr) => ({
      ...cue,
      role: inferMusicCueRole(cue.text, cue.time, cue.endTime, finiteDuration, index, arr.length),
    }));

  const title = cleanMusicText(project.titleLayer?.text || '', 120);
  const summarySource = cues.length > 0
    ? cues.map(cue => cue.text).join(' ')
    : cuts.map(cut => cut.description).join(' -> ');

  return {
    durationSec: Math.max(30, Math.min(180, Math.round(finiteDuration || 30))),
    title: title || undefined,
    summary: cleanMusicText(summarySource, 650),
    cues,
    cuts,
  };
};

const SEQUENCE_COLOR_CHANNELS: ChannelDef[] = [
  { id: 'exposure', label: 'Exposure', color: '#f97316', defaultValue: 0, step: 1 },
  { id: 'brightness', label: 'Brightness', color: '#facc15', defaultValue: 100, unit: '%', step: 1 },
  { id: 'contrast', label: 'Contrast', color: '#ffffff', defaultValue: 100, unit: '%', step: 1 },
  { id: 'highlights', label: 'Highlights', color: '#fde68a', defaultValue: 0, step: 1 },
  { id: 'shadows', label: 'Shadows', color: '#64748b', defaultValue: 0, step: 1 },
  { id: 'saturation', label: 'Saturation', color: '#22c55e', defaultValue: 100, unit: '%', step: 1 },
  { id: 'temperature', label: 'Temperature', color: '#fb923c', defaultValue: 0, step: 1 },
  { id: 'tint', label: 'Tint', color: '#d946ef', defaultValue: 0, step: 1 },
  { id: 'hueRotate', label: 'Hue Rotate', color: '#38bdf8', defaultValue: 0, unit: 'deg', step: 1 },
  { id: 'gamma', label: 'Gamma', color: '#a78bfa', defaultValue: 1, step: 0.01 },
];

const SEQUENCE_COLOR_FIELDS = SEQUENCE_COLOR_CHANNELS.map(ch => ch.id as keyof ColorCorrection);

const makeId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 9)}`;

const smoothClosedMaskVertices = (vertices: SplineMaskVertex[]): SplineMaskVertex[] => {
  if (vertices.length < 3) return vertices;
  const tension = 1 / 6;
  return vertices.map((vertex, index) => {
    const prev = vertices[(index - 1 + vertices.length) % vertices.length];
    const next = vertices[(index + 1) % vertices.length];
    const dx = (next.x - prev.x) * tension;
    const dy = (next.y - prev.y) * tension;
    return {
      ...vertex,
      handleInX: -dx,
      handleInY: -dy,
      handleOutX: dx,
      handleOutY: dy,
    };
  });
};

const cubicPoint = (
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  t: number
) => {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
};

const splitMaskCurveAt = (prev: SplineMaskVertex, next: SplineMaskVertex, t: number) => {
  const clampedT = Math.max(0.001, Math.min(0.999, t));
  const p0 = { x: prev.x, y: prev.y };
  const p1 = { x: prev.x + (prev.handleOutX ?? 0), y: prev.y + (prev.handleOutY ?? 0) };
  const p2 = { x: next.x + (next.handleInX ?? 0), y: next.y + (next.handleInY ?? 0) };
  const p3 = { x: next.x, y: next.y };
  const lerp = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
    x: a.x + (b.x - a.x) * clampedT,
    y: a.y + (b.y - a.y) * clampedT,
  });
  const p01 = lerp(p0, p1);
  const p12 = lerp(p1, p2);
  const p23 = lerp(p2, p3);
  const p012 = lerp(p01, p12);
  const p123 = lerp(p12, p23);
  const p0123 = lerp(p012, p123);

  return {
    prev: { ...prev, handleOutX: p01.x - p0.x, handleOutY: p01.y - p0.y },
    inserted: {
      id: makeId('v'),
      x: p0123.x,
      y: p0123.y,
      handleInX: p012.x - p0123.x,
      handleInY: p012.y - p0123.y,
      handleOutX: p123.x - p0123.x,
      handleOutY: p123.y - p0123.y,
    } as SplineMaskVertex,
    next: { ...next, handleInX: p23.x - p3.x, handleInY: p23.y - p3.y },
  };
};

const nearestMaskCurvePoint = (
  mask: SplineMaskLayer,
  point: { x: number; y: number },
  samplesPerSegment = 48
) => {
  if (mask.vertices.length < 2) return null;
  let best = { segmentIndex: 0, t: 0.5, distanceSq: Number.POSITIVE_INFINITY };
  mask.vertices.forEach((vertex, index) => {
    const next = mask.vertices[(index + 1) % mask.vertices.length];
    const p0 = { x: vertex.x, y: vertex.y };
    const p1 = { x: vertex.x + (vertex.handleOutX ?? 0), y: vertex.y + (vertex.handleOutY ?? 0) };
    const p2 = { x: next.x + (next.handleInX ?? 0), y: next.y + (next.handleInY ?? 0) };
    const p3 = { x: next.x, y: next.y };
    for (let step = 1; step < samplesPerSegment; step++) {
      const t = step / samplesPerSegment;
      const candidate = cubicPoint(p0, p1, p2, p3, t);
      const dx = candidate.x - point.x;
      const dy = candidate.y - point.y;
      const distanceSq = dx * dx + dy * dy;
      if (distanceSq < best.distanceSq) best = { segmentIndex: index, t, distanceSq };
    }
  });
  return best;
};

const sampleMaskPath = (mask: SplineMaskLayer, samplesPerCurve = 10): Array<{ x: number; y: number }> => {
  if (mask.vertices.length < 3) return mask.vertices.map(v => ({ x: v.x, y: v.y }));
  const points: Array<{ x: number; y: number }> = [];
  mask.vertices.forEach((vertex, index) => {
    const next = mask.vertices[(index + 1) % mask.vertices.length];
    const p0 = { x: vertex.x, y: vertex.y };
    const p1 = { x: vertex.x + (vertex.handleOutX ?? 0), y: vertex.y + (vertex.handleOutY ?? 0) };
    const p2 = { x: next.x + (next.handleInX ?? 0), y: next.y + (next.handleInY ?? 0) };
    const p3 = { x: next.x, y: next.y };
    for (let step = index === 0 ? 0 : 1; step <= samplesPerCurve; step++) {
      points.push(cubicPoint(p0, p1, p2, p3, step / samplesPerCurve));
    }
  });
  return points;
};

const maskSvgPath = (mask: SplineMaskLayer, width: number, height: number) => {
  if (mask.vertices.length === 0) return '';
  const [first, ...rest] = mask.vertices;
  const commands = [`M ${(first.x / 100) * width} ${(first.y / 100) * height}`];
  let prev = first;
  for (const vertex of rest) {
    commands.push(`C ${((prev.x + (prev.handleOutX ?? 0)) / 100) * width} ${((prev.y + (prev.handleOutY ?? 0)) / 100) * height}, ${((vertex.x + (vertex.handleInX ?? 0)) / 100) * width} ${((vertex.y + (vertex.handleInY ?? 0)) / 100) * height}, ${(vertex.x / 100) * width} ${(vertex.y / 100) * height}`);
    prev = vertex;
  }
  commands.push(`C ${((prev.x + (prev.handleOutX ?? 0)) / 100) * width} ${((prev.y + (prev.handleOutY ?? 0)) / 100) * height}, ${((first.x + (first.handleInX ?? 0)) / 100) * width} ${((first.y + (first.handleInY ?? 0)) / 100) * height}, ${(first.x / 100) * width} ${(first.y / 100) * height} Z`);
  return commands.join(' ');
};

const maskClipPathForElement = (
  mask: SplineMaskLayer,
  fitLeft: number,
  fitTop: number,
  fitW: number,
  fitH: number,
  safeW: number,
  safeH: number
) => {
  if (fitW <= 0 || fitH <= 0) return undefined;
  const sampled = sampleMaskPath(mask, 12).map(point => {
    const x = ((point.x / 100) * safeW - fitLeft) / fitW * 100;
    const y = ((point.y / 100) * safeH - fitTop) / fitH * 100;
    return `${x.toFixed(2)}% ${y.toFixed(2)}%`;
  });
  return sampled.length >= 3 ? `polygon(${sampled.join(', ')})` : undefined;
};

const maskSvgMaskForElement = (
  mask: SplineMaskLayer,
  fitLeft: number,
  fitTop: number,
  fitW: number,
  fitH: number,
  safeW: number,
  safeH: number
) => {
  if (fitW <= 0 || fitH <= 0 || mask.vertices.length < 3 || mask.feather <= 0) return undefined;
  const toLocal = (vertex: SplineMaskVertex): SplineMaskVertex => ({
    ...vertex,
    x: (((vertex.x / 100) * safeW - fitLeft) / fitW) * 100,
    y: (((vertex.y / 100) * safeH - fitTop) / fitH) * 100,
    handleInX: ((vertex.handleInX ?? 0) / 100 * safeW / fitW) * 100,
    handleInY: ((vertex.handleInY ?? 0) / 100 * safeH / fitH) * 100,
    handleOutX: ((vertex.handleOutX ?? 0) / 100 * safeW / fitW) * 100,
    handleOutY: ((vertex.handleOutY ?? 0) / 100 * safeH / fitH) * 100,
  });
  const localMask = { ...mask, vertices: mask.vertices.map(toLocal) };
  const path = maskSvgPath(localMask, fitW, fitH);
  const blur = Math.max(0.1, mask.feather / 2);
  const pad = Math.ceil(mask.feather * 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(fitW)}" height="${Math.ceil(fitH)}" viewBox="0 0 ${fitW} ${fitH}"><defs><filter id="f" x="${-pad}" y="${-pad}" width="${fitW + pad * 2}" height="${fitH + pad * 2}" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="${blur}"/></filter></defs><rect width="100%" height="100%" fill="black" fill-opacity="0"/><path d="${path}" fill="white" filter="url(#f)"/></svg>`;
  const encoded = typeof window !== 'undefined' && window.btoa
    ? window.btoa(svg)
    : '';
  return encoded ? `url("data:image/svg+xml;base64,${encoded}")` : `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
};

const maskToKeyframeValues = (mask: SplineMaskLayer): Record<string, number> => ({
  ...mask.vertices.reduce((values, vertex) => {
    values[`vertex_${vertex.id}_x`] = vertex.x;
    values[`vertex_${vertex.id}_y`] = vertex.y;
    values[`vertex_${vertex.id}_handle_in_x`] = vertex.handleInX ?? 0;
    values[`vertex_${vertex.id}_handle_in_y`] = vertex.handleInY ?? 0;
    values[`vertex_${vertex.id}_handle_out_x`] = vertex.handleOutX ?? 0;
    values[`vertex_${vertex.id}_handle_out_y`] = vertex.handleOutY ?? 0;
    return values;
  }, {} as Record<string, number>),
  mask_feather: mask.feather,
  mask_opacity: mask.opacity,
});

const cloneMaskLayer = (mask: SplineMaskLayer): SplineMaskLayer => ({
  ...mask,
  vertices: mask.vertices.map(vertex => ({ ...vertex })),
  keyframes: mask.keyframes?.map(kf => ({
    ...kf,
    values: kf.values ? { ...kf.values } : undefined,
    keyframeConfig: kf.keyframeConfig ? JSON.parse(JSON.stringify(kf.keyframeConfig)) : undefined,
  })) ?? [],
});

const cloneMaskLayers = (masks: SplineMaskLayer[] | undefined): SplineMaskLayer[] =>
  (masks || []).map(cloneMaskLayer);

const upsertMaskKeyframeValues = (
  mask: SplineMaskLayer,
  clipTime: number,
  values: Record<string, number>
): ClipKeyframe[] => {
  const existing = mask.keyframes || [];
  const channels = maskChannelsFor(mask);
  const existingIdx = existing.findIndex(kf => Math.abs(kf.time - clipTime) < 0.01);
  const keyframeConfig = channels.reduce((config, channel) => ({
    ...config,
    [channel.id]: existingIdx >= 0 && existing[existingIdx].keyframeConfig?.[channel.id]
      ? existing[existingIdx].keyframeConfig![channel.id]
      : { inTangent: { x: -0.3, y: 0 }, outTangent: { x: 0.3, y: 0 } },
  }), {} as NonNullable<ClipKeyframe['keyframeConfig']>);
  const nextKf: ClipKeyframe = {
    ...(existingIdx >= 0 ? existing[existingIdx] : { translateX: 0, translateY: 0, scale: 1, rotation: 0 }),
    time: clipTime,
    values,
    keyframeConfig,
  };
  return existingIdx >= 0
    ? existing.map((kf, i) => i === existingIdx ? nextKf : kf)
    : [...existing, nextKf].sort((a, b) => a.time - b.time);
};

type MaskVertexDragState = {
  maskId: string;
  vertexIds: string[];
  startClientX: number;
  startClientY: number;
  rectWidth: number;
  rectHeight: number;
  startVertices: SplineMaskVertex[];
  useKeyframes: boolean;
  clipTime: number;
  startValues: Record<string, number>;
};

type MaskHandleDragState = {
  maskId: string;
  vertexId: string;
  handle: 'in' | 'out';
  startClientX: number;
  startClientY: number;
  rectWidth: number;
  rectHeight: number;
  startVertex: SplineMaskVertex;
  useKeyframes: boolean;
  clipTime: number;
  startValues: Record<string, number>;
  mirrorOpposite: boolean;
};

type SourceRemovalCut = {
  id: string;
  kind: 'silence' | 'breath';
  mediaId: string;
  mediaName?: string;
  start: number;
  end: number;
  timelineTime: number;
};

type ProgressiveCutReview = {
  kind: 'silence' | 'breath';
  cuts: SourceRemovalCut[];
  index: number;
  approvedIds: string[];
  // Snapshot taken when review starts, so each step can recompute the live preview
  // (original + approved cuts + the one currently under review) and so Cancel restores.
  originalSegments: Segment[];
  originalLibrary: MediaItem[];
};

function sequenceColorAtTime(
  base: ColorCorrection | undefined,
  keyframes: ClipKeyframe[] | undefined,
  time: number
): ColorCorrection | undefined {
  if (!base && (!keyframes || keyframes.length === 0)) return undefined;
  const seed = base ?? DEFAULT_COLOR_CORRECTION;
  if (!keyframes || keyframes.length === 0) return seed;

  const keyed = new Set<string>();
  for (const kf of keyframes) {
    Object.keys(kf.keyframeConfig ?? {}).forEach(ch => keyed.add(ch));
    Object.keys(kf.values ?? {}).forEach(ch => keyed.add(ch));
  }

  const next: ColorCorrection = { ...seed };
  for (const channel of SEQUENCE_COLOR_CHANNELS) {
    if (!keyed.has(channel.id)) continue;
    (next as any)[channel.id] = getInterpolatedChannelValue(
      keyframes,
      time,
      { ...channel, defaultValue: (seed as any)[channel.id] ?? channel.defaultValue }
    );
  }
  return next;
}

function colorCorrectionToKeyframeValues(cc: ColorCorrection): Record<string, number> {
  return SEQUENCE_COLOR_FIELDS.reduce((values, field) => {
    values[field] = cc[field];
    return values;
  }, {} as Record<string, number>);
}

function applyColorCorrectionToCanvasFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cc?: ColorCorrection
) {
  if (!cc || isDefaultCC(cc)) return;

  const tmp = document.createElement('canvas');
  tmp.width = width;
  tmp.height = height;
  const tmpCtx = tmp.getContext('2d');
  if (!tmpCtx) return;

  tmpCtx.filter = buildCanvasFilter(cc);
  tmpCtx.drawImage(ctx.canvas, 0, 0, width, height);
  tmpCtx.filter = 'none';
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(tmp, 0, 0);

  if (needsAdvancedCorrection(cc)) {
    const imgData = ctx.getImageData(0, 0, width, height);
    applyAdvancedCorrection(imgData, cc);
    ctx.putImageData(imgData, 0, 0);
  }
}

function combineCssFilters(...filters: Array<string | undefined>): string | undefined {
  const active = filters.filter(Boolean) as string[];
  return active.length ? active.join(' ') : undefined;
}

// --- Auto-center utilities (used by handleCenterPerson + autoCenterSegment) ---

async function seekAndCaptureFrame(
  videoEl: HTMLVideoElement,
  targetTime: number,
  timeoutMs = 5000
): Promise<Blob | null> {
  await new Promise<void>((resolve) => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      videoEl.removeEventListener('seeked', onSeeked);
      resolve();
    };
    const onSeeked = () => {
      if (videoEl.readyState >= 2) {
        finish();
      } else {
        let attempts = 0;
        const poll = () => {
          if (resolved) return;
          if (videoEl.readyState >= 2 || attempts >= 50) finish();
          else { attempts++; setTimeout(poll, 10); }
        };
        setTimeout(poll, 10);
      }
    };
    if (Math.abs(videoEl.currentTime - targetTime) < 0.01 && videoEl.readyState >= 2) {
      finish();
      return;
    }
    videoEl.addEventListener('seeked', onSeeked);
    videoEl.currentTime = targetTime;
    setTimeout(finish, timeoutMs);
  });

  if (videoEl.videoWidth === 0 || videoEl.videoHeight === 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = videoEl.videoWidth;
  canvas.height = videoEl.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(videoEl, 0, 0);
  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

function computeCenterTranslation(
  detection: { centerX: number; centerY: number },
  videoNativeW: number,
  videoNativeH: number,
  previewAspectRatio: string
): { translateX: number; translateY: number } {
  const videoAR = videoNativeW / videoNativeH;
  const arPreset = previewAspectRatio !== 'custom'
    ? ASPECT_RATIO_PRESETS[previewAspectRatio]
    : null;
  const cropAR = arPreset ? arPreset.ratio : videoAR;

  const visibleFractionX = Math.min(1, cropAR / videoAR);
  const visibleFractionY = Math.min(1, videoAR / cropAR);

  const translateX = -(detection.centerX - 50);
  const translateY = -(detection.centerY - 50);

  const maxShiftX = Math.max(5, (1 - visibleFractionX) * 50);
  const maxShiftY = Math.max(5, (1 - visibleFractionY) * 50);

  return {
    translateX: Math.max(-maxShiftX, Math.min(maxShiftX, translateX)),
    translateY: Math.max(-maxShiftY, Math.min(maxShiftY, translateY)),
  };
}

function App() {
  const [project, setProject] = useState<ProjectState>(INITIAL_STATE);
  const projectRef = useRef(project);
  useEffect(() => { projectRef.current = project; }, [project]);
  const safeZoneRef = useRef<HTMLDivElement>(null);
  // Gizmo element refs — assigned to the subtitle/title container divs for bounding rect measurement
  const subtitleGizmoRef = useRef<HTMLDivElement | null>(null);
  const titleGizmoRef = useRef<HTMLDivElement | null>(null);
  const [showGizmos, setShowGizmos] = useState(true);
  const [clipTransformLocked, setClipTransformLocked] = useState(false);
  const [pivotTrackingProgress, setPivotTrackingProgress] = useState<{ progress: number; label: string } | null>(null);

  // Register render queue deps provider (always supplies fresh state)
  useEffect(() => {
    renderQueue.setDepsProvider(() => ({
      segments: projectRef.current.segments,
      globalKeyframes: globalKeyframesRef.current,
      titleLayer: projectRef.current.titleLayers?.[0] || null,
      subtitleStyle: projectRef.current.subtitleStyle || {} as any,
      titleStyle: (projectRef.current as any).titleStyle || projectRef.current.subtitleStyle || {},
      activeSubtitleTemplate: (projectRef.current as any).activeSubtitleTemplate || null,
      activeTitleTemplate: (projectRef.current as any).activeTitleTemplate || null,
      activeKeywordAnimation: (projectRef.current as any).activeKeywordAnimation || null,
      removedWords: (projectRef.current as any).removedWords || [],
      library: projectRef.current.library,
      videoRefs: videoRefs.current,
      audioContext: audioContextRef.current || new AudioContext(),
      audioSourcesRef: audioSourcesRef.current,
      safeZoneHeight: safeZoneRef.current?.getBoundingClientRect().height || viewportSize.height,
      audioMixer: (projectRef.current as any).audioMixer || undefined,
      getCombinedTransform,
      setIsExporting: (v: boolean) => { isExportingRef.current = v; setIsExporting(v); },
      dialogueLayerVisible: projectRef.current.dialogueLayerVisible,
      titlesLayerVisible: projectRef.current.titlesLayerVisible,
      getSequenceColorCorrection: (time: number) => sequenceColorAtTime(
        projectRef.current.sequenceColorCorrection,
        projectRef.current.sequenceColorKeyframes,
        time
      ),
      maskLayers: projectRef.current.maskLayers || [],
    }));
  });

  // Register render queue deps provider (always supplies fresh state)
  useEffect(() => {
    renderQueue.setDepsProvider(() => ({
      segments: projectRef.current.segments,
      globalKeyframes: globalKeyframesRef.current,
      titleLayer: projectRef.current.titleLayers?.[0] || null,
      subtitleStyle: projectRef.current.subtitleStyle || {} as any,
      titleStyle: (projectRef.current as any).titleStyle || projectRef.current.subtitleStyle || {},
      activeSubtitleTemplate: (projectRef.current as any).activeSubtitleTemplate || null,
      activeTitleTemplate: (projectRef.current as any).activeTitleTemplate || null,
      activeKeywordAnimation: (projectRef.current as any).activeKeywordAnimation || null,
      removedWords: (projectRef.current as any).removedWords || [],
      library: projectRef.current.library,
      videoRefs: videoRefs.current,
      audioContext: audioContextRef.current || new AudioContext(),
      audioSourcesRef: audioSourcesRef.current,
      safeZoneHeight: safeZoneRef.current?.getBoundingClientRect().height || viewportSize.height,
      audioMixer: (projectRef.current as any).audioMixer || undefined,
      getCombinedTransform,
      setIsExporting: (v: boolean) => { isExportingRef.current = v; setIsExporting(v); },
      dialogueLayerVisible: projectRef.current.dialogueLayerVisible,
      titlesLayerVisible: projectRef.current.titlesLayerVisible,
      getSequenceColorCorrection: (time: number) => sequenceColorAtTime(
        projectRef.current.sequenceColorCorrection,
        projectRef.current.sequenceColorKeyframes,
        time
      ),
      maskLayers: projectRef.current.maskLayers || [],
    }));
  });

  // Server health polling — shows banner when backend is unreachable
  useEffect(() => {
    startHealthPolling();
    const unsub = onStatusChange(setServerStatus);
    return () => { stopHealthPolling(); unsub(); };
  }, []);

  // Auto-export short from URL parameter (?exportShort=shortId)
  // Used by "Export All" to open each short in its own browser tab.
  // handleExportShort is defined later in this component body, but useEffect
  // callbacks run AFTER render completes, so it's already initialized by then.
  // We use a ref so the effect doesn't need handleExportShort in its deps.
  const handleExportShortRef = useRef<((short: GeneratedShort) => Promise<void>) | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shortId = params.get('exportShort');
    if (!shortId) return;
    // Clean URL without reloading
    window.history.replaceState({}, '', window.location.pathname);
    // Load short from IndexedDB and auto-export
    contentDB.getShort(shortId).then(short => {
      if (!short) {
        console.warn(`[Auto-Export] Short "${shortId}" not found in database`);
        return;
      }
      const fn = handleExportShortRef.current;
      if (fn) {
        console.log(`[Auto-Export] Loading short "${short.title}" from URL param`);
        fn(short);
      } else {
        console.error('[Auto-Export] handleExportShort ref not yet set');
      }
    }).catch(e => console.error('[Auto-Export] Failed:', e));
  }, []);

  // Cost tracker: load persisted data + subscribe to updates
  useEffect(() => {
    const sync = () => { setCostTotal(getSessionTotal()); setCostLog(getSessionLog()); };
    initCostTracker().then(sync);
    onCostUpdate(sync);
    return () => offCostUpdate(sync);
  }, []);

  // Migration helper: unwrap project state that was accidentally nested under a 'project' key
  // due to the old bug where contentDB.getProject()'s { project, globalKeyframes } wrapper
  // was spread directly into the state instead of spreading the inner 'project' value.
  const unwrapProjectState = (state: any): any => {
    let p = state;
    while (
      p?.project &&
      typeof p.project === 'object' &&
      !Array.isArray(p.project) &&
      (!p.library || p.library.length === 0) &&
      (!p.segments || p.segments.length === 0) &&
      (p.project.library?.length > 0 || p.project.segments?.length > 0 || p.project.project)
    ) {
      console.log('[Migration] Unwrapping nested project state (legacy save bug)');
      p = p.project;
    }
    return p;
  };

  const rehydrateLoadedProject = async (state: any): Promise<ProjectState> => {
    const loaded = unwrapProjectState(state);
    const projectToLoad: any = {
      ...INITIAL_STATE,
      ...loaded,
      isPlaying: false,
    };

    const library = Array.isArray(projectToLoad.library) ? projectToLoad.library : [];
    if (library.length === 0) {
      if (Array.isArray(projectToLoad.segments) && projectToLoad.segments.some((seg: Segment) => seg.type !== 'blank')) {
        projectToLoad.segments = projectToLoad.segments.filter((seg: Segment) => seg.type === 'blank');
        (projectToLoad as any)._rehydrationWarning = 'Removed timeline clips because the saved project did not include any restorable media.';
      }
      return projectToLoad as ProjectState;
    }

    const blobs = await contentDB.getAllMediaBlobs().catch(() => new Map<string, { blob: Blob; name: string; mimeType: string }>());
    let shortSourceByTitle: Map<string, string> | null = null;

    const normalizeTitle = (value: unknown) => String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

    const getShortSourceByTitle = async () => {
      if (shortSourceByTitle) return shortSourceByTitle;
      const map = new Map<string, string>();

      try {
        const dbShorts = await contentDB.getAllShorts();
        dbShorts.forEach(short => {
          const key = normalizeTitle(short.title);
          if (key && short.videoId) map.set(key, short.videoId);
        });
      } catch (e) {
        console.warn('[ProjectLoad] Could not read IndexedDB shorts for recovery:', e);
      }

      try {
        const listRes = await fetch('/api/saves/shorts');
        if (listRes.ok) {
          const files = await listRes.json();
          for (const file of files) {
            const videoId = file.videoId;
            if (!videoId) continue;
            const dataRes = await fetch(`/api/saves/shorts/${encodeURIComponent(videoId)}`);
            if (!dataRes.ok) continue;
            const data = await dataRes.json();
            const sourceVideoId = data.videoId || videoId;
            (data.shorts || []).forEach((short: any) => {
              const key = normalizeTitle(short.title);
              if (key && sourceVideoId) map.set(key, sourceVideoId);
            });
          }
        }
      } catch (e) {
        console.warn('[ProjectLoad] Could not read saved shorts files for recovery:', e);
      }

      shortSourceByTitle = map;
      return map;
    };

    projectToLoad.library = await Promise.all(library.map(async (item: any) => {
      if (item.file instanceof Blob) {
        return {
          ...item,
          url: URL.createObjectURL(item.file),
        };
      }

      const blobData = blobs.get(item.id);
      if (blobData?.blob) {
        const file = new File([blobData.blob], blobData.name || item.name || item.id, { type: blobData.mimeType || item.file?.type || 'video/mp4' });
        return {
          ...item,
          file,
          url: URL.createObjectURL(file),
        };
      }

      let youtubeVideoId = item.youtubeVideoId;
      if (!youtubeVideoId) {
        const sourceMap = await getShortSourceByTitle();
        youtubeVideoId = sourceMap.get(normalizeTitle(item.name));
      }

      if (youtubeVideoId) {
        try {
          const cacheRes = await fetch(`/api/local-cache?videoId=${encodeURIComponent(youtubeVideoId)}`);
          const cache = await cacheRes.json();
          if (cache?.hasVideo) {
            const videoRes = await fetch(`/api/local-video?videoId=${encodeURIComponent(youtubeVideoId)}`);
            if (videoRes.ok) {
              const blob = await videoRes.blob();
              const file = new File([blob], item.name || `${youtubeVideoId}.mp4`, { type: blob.type || 'video/mp4' });
              contentDB.saveMediaBlob(item.id, file).catch(e => console.warn('[MediaBlob] save failed:', e));
              return {
                ...item,
                youtubeVideoId,
                file,
                url: URL.createObjectURL(file),
              };
            }
          }
        } catch (e) {
          console.warn('[ProjectLoad] Could not restore YouTube cached media:', youtubeVideoId, e);
        }
      }

      const preservedUrl = typeof item.url === 'string' && !item.url.startsWith('blob:') ? item.url : '';
      return {
        ...item,
        url: preservedUrl,
      };
    }));

    const hasUsableMediaSource = (item: any) => {
      if (item.file instanceof Blob && item.url) return true;
      if (typeof item.url !== 'string' || !item.url) return false;
      if (item.url.startsWith('blob:')) return false;
      return item.url.startsWith('/') || item.url.startsWith('http:') || item.url.startsWith('https:') || item.url.startsWith('data:');
    };

    const missingMedia = projectToLoad.library.filter((item: any) => !hasUsableMediaSource(item));
    if (missingMedia.length > 0) {
      console.warn('[ProjectLoad] Some media could not be rehydrated:', missingMedia.map((m: any) => m.name || m.id));
      const missingIds = new Set(missingMedia.map((m: any) => m.id));
      projectToLoad.library = projectToLoad.library.filter((item: any) => !missingIds.has(item.id));
      if (Array.isArray(projectToLoad.segments)) {
        const before = projectToLoad.segments.length;
        projectToLoad.segments = projectToLoad.segments.filter((seg: Segment) => !missingIds.has(seg.mediaId));
        const removed = before - projectToLoad.segments.length;
        if (removed > 0) {
          console.warn(`[ProjectLoad] Removed ${removed} timeline clip(s) whose media could not be restored.`);
        }
      }
      (projectToLoad as any)._rehydrationWarning = `Removed ${missingMedia.length} missing media item(s) from this project because their source blobs or cached files could not be restored.`;
    }

    const imageMediaIds = new Set(
      projectToLoad.library
        .filter((item: any) => !!item.isImage || (item.file instanceof Blob && (
          item.file.type?.startsWith('image/') ||
          /\.(jpg|jpeg|png|gif|webp|bmp|avif|heic|heif)$/i.test(item.file.name || item.name || '')
        )))
        .map((item: any) => item.id)
    );
    if (imageMediaIds.size > 0 && Array.isArray(projectToLoad.segments)) {
      projectToLoad.segments = projectToLoad.segments.map((seg: Segment) =>
        imageMediaIds.has(seg.mediaId) && seg.type !== 'audio'
          ? { ...seg, audioLinked: false }
          : seg
      );
    }

    return projectToLoad as ProjectState;
  };

  // Persistence Loading (with migration for new fields)
  useEffect(() => {
    clearAudioBufferCache(); // Clear stale audio caches from any prior session
    contentDB.getProject().then(async saved => {
      if (saved) {
        // getProject() returns { project: ProjectState, globalKeyframes: [...] }
        // Previously this was spread directly (bug): ...saved would add a 'project' key into state
        // and leave library/segments at INITIAL_STATE defaults (empty).
        const { project: rawProject, globalKeyframes: savedGlobalKeyframes } = saved;
        const savedProject = await rehydrateLoadedProject(unwrapProjectState(rawProject));

        setProject({
          ...INITIAL_STATE,
          ...savedProject,
          activeSubtitleTemplate: savedProject.activeSubtitleTemplate ?? null,
          activeTitleTemplate: savedProject.activeTitleTemplate ?? null,
          activeKeywordAnimation: savedProject.activeKeywordAnimation ?? null,
          dialogueLayerVisible: savedProject.dialogueLayerVisible ?? true,
          titlesLayerVisible: savedProject.titlesLayerVisible ?? true,
        });
        // Restore global keyframes if any were saved
        if (savedGlobalKeyframes?.length) {
          setGlobalKeyframes(savedGlobalKeyframes);
        }
        // Pre-load any Google Fonts used in the saved project
        if (savedProject.subtitleStyle?.fontFamily) loadGoogleFont(savedProject.subtitleStyle.fontFamily);
        if (savedProject.titleLayers) {
          for (const tl of savedProject.titleLayers) {
            if (tl.style?.fontFamily) loadGoogleFont(tl.style.fontFamily);
          }
        }
        console.log('Project loaded from storage');
      }
    });
  }, []);

  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: '1', role: 'model', text: 'Welcome to VibeCut Pro. Upload clips to the Media Bin to begin editing.', timestamp: new Date() }
  ]);
  const [status, setStatus] = useState<ProcessingStatus>(ProcessingStatus.IDLE);
  const [transcriptionJobs, setTranscriptionJobs] = useState<Map<string, { status: string; progress?: string; mediaId: string }>>(new Map());
  const [isExporting, setIsExporting] = useState(false);
  const isExportingRef = useRef(false); // Ref version readable inside playback engine closure
  const [centeringProgress, setCenteringProgress] = useState('');
  const [outOfZoneThreshold, setOutOfZoneThreshold] = useState(0); // % distance from center before centering (0=always follow)
  const [scanSmooth, setScanSmooth] = useState(false);             // Apply Gaussian smoothing after scan
  const [scanSmoothAmount, setScanSmoothAmount] = useState(50);    // Smoothing strength 0-100
  const [matchPrevPos, setMatchPrevPos] = useState(true);            // Smooth adjacent jump cuts in the global tracking curve
  const [blendDurationFrames, setBlendDurationFrames] = useState(20); // Frames used for each jump-cut smoothing bridge
  const [scanProgress, setScanProgress] = useState('');
  const [scanMethod, setScanMethod] = useState<'python' | 'browser' | ''>(''); // Which tracking engine is active
  const [showScanPanel, setShowScanPanel] = useState(false);
  const scanButtonRef = useRef<HTMLButtonElement>(null);
  const [fillerProgress, setFillerProgress] = useState('');
  const [showCostPanel, setShowCostPanel] = useState(false);
  const [costTotal, setCostTotal] = useState(0);
  const [costLog, setCostLog] = useState<CostEntry[]>([]);
  const [trackingProgress, setTrackingProgress] = useState<{ progress: number; label: string } | null>(null);
  const [trackingMode, setTrackingMode] = useState<TrackingMode>('idle');
  const [selectedTrackerId, setSelectedTrackerId] = useState<string | null>(null);
  const [selectedGraphicLayerId, setSelectedGraphicLayerId] = useState<string | null>(null);
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [maskPenActive, setMaskPenActive] = useState(false);
  const [maskDrawingSegmentId, setMaskDrawingSegmentId] = useState<string | null>(null);
  const [maskDraftPoints, setMaskDraftPoints] = useState<SplineMaskVertex[]>([]);
  const [selectedMaskVertexIds, setSelectedMaskVertexIds] = useState<string[]>([]);
  const [maskInsertVertexMode, setMaskInsertVertexMode] = useState(false);
  const [maskVertexDrag, setMaskVertexDrag] = useState<MaskVertexDragState | null>(null);
  const [maskHandleDrag, setMaskHandleDrag] = useState<MaskHandleDragState | null>(null);
  const [maskHandleScale, setMaskHandleScale] = useState(100);
  const [maskHandleUnifiedDrag, setMaskHandleUnifiedDrag] = useState(true);
  const handleSelectGraphicLayer = useCallback((id: string | null) => {
    setSelectedGraphicLayerId(id);
    if (id) setTransformTarget('graphic_' + id);
  }, []);
  const trackingTemplatesRef = useRef<Map<string, ImageData>>(new Map());
  const trackingAbortRef = useRef<AbortController | null>(null);
  const autoCenteringRef = useRef(false);
  const [autoCenterOnImport, setAutoCenterOnImport] = useState(false);
  const [trackingZoom, setTrackingZoom] = useState(1);
  const [trackingPan, setTrackingPan] = useState({ x: 0, y: 0 });
  const [editPrompt, setEditPrompt] = useState('');

  // Selected track for targeted clip insertion (null = auto-place on new track)
  const [selectedInsertTrack, setSelectedInsertTrack] = useState<number | null>(null);

  // Left Panel State (Media Bin vs Properties)
  const [activeLeftTab, setActiveLeftTab] = useState<'media' | 'stock' | 'music' | 'sequenceColor' | 'mask' | 'properties'>('media');

  // Right Panel State
  const [activeRightTab, setActiveRightTab] = useState<'transcript' | 'templates' | 'tracking' | 'transitions' | 'channels' | 'render' | 'audio' | 'publish'>('transitions');

  // Publish panel data — populated when a short is exported from the Content Library
  // so the PUBLISH tab can show its social media package for copy-paste.
  const [exportedShortPublishInfo, setExportedShortPublishInfo] = useState<{
    shortId: string;
    shortTitle: string;
    socialPackage?: import('./services/contentDatabase').SocialPackage;
    sourceVideoUrl?: string;
  } | null>(null);
  const [isRegeneratingPublishSocial, setIsRegeneratingPublishSocial] = useState(false);
  const [publishExternalSocialJson, setPublishExternalSocialJson] = useState('');
  const [isPublishCopying, setIsPublishCopying] = useState(false);

  // Resizable Panel Sizes (persisted to localStorage)
  const [leftPanelWidth, setLeftPanelWidth] = useState(() =>
    parseInt(localStorage.getItem('vibecut-leftPanelWidth') || '256'));
  const [rightPanelWidth, setRightPanelWidth] = useState(() =>
    parseInt(localStorage.getItem('vibecut-rightPanelWidth') || '320'));
  const [bottomPanelHeight, setBottomPanelHeight] = useState(() =>
    parseInt(localStorage.getItem('vibecut-bottomPanelHeight') || '500'));

  // Persist resizable panel sizes to localStorage (debounced)
  useEffect(() => {
    const timer = setTimeout(() => {
      localStorage.setItem('vibecut-leftPanelWidth', String(leftPanelWidth));
      localStorage.setItem('vibecut-rightPanelWidth', String(rightPanelWidth));
      localStorage.setItem('vibecut-bottomPanelHeight', String(bottomPanelHeight));
    }, 300);
    return () => clearTimeout(timer);
  }, [leftPanelWidth, rightPanelWidth, bottomPanelHeight]);

  const handleLeftResize = useCallback((delta: number) => {
    setLeftPanelWidth(prev => Math.max(200, Math.min(500, prev + delta)));
  }, []);
  const handleRightResize = useCallback((delta: number) => {
    setRightPanelWidth(prev => Math.max(200, Math.min(600, prev - delta)));
  }, []);
  const handleBottomResize = useCallback((delta: number) => {
    setBottomPanelHeight(prev => Math.max(150, Math.min(800, prev - delta)));
  }, []);

  // Reset zoom/pan when leaving tracking tab
  useEffect(() => {
    if (activeRightTab !== 'tracking') {
      setTrackingZoom(1);
      setTrackingPan({ x: 0, y: 0 });
    }
  }, [activeRightTab]);

  const [showAnalysisModal, setShowAnalysisModal] = useState(false);
  const [selectedMediaId, setSelectedMediaId] = useState<string | null>(null);

  // Selection State
  const [selectedSegmentIds, setSelectedSegmentIds] = useState<string[]>([]);
  const [selectedTransition, setSelectedTransition] = useState<{ segId: string; side: 'in' | 'out' } | null>(null);

  // Dialogue Selection { mediaId, eventIndex }
  const [selectedDialogues, setSelectedDialogues] = useState<Array<{ mediaId: string; index: number }>>([]);
  const selectedDialogue = selectedDialogues[0] || null;

  // Title Selection
  const [isTitleSelected, setIsTitleSelected] = useState(false);

  const [isCaching, setIsCaching] = useState(false);
  const [rippleMode, setRippleMode] = useState(true);
  const [snappingEnabled, setSnappingEnabled] = useState(true);
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [isSaving, setIsSaving] = useState(false);
  const [showProjectMenu, setShowProjectMenu] = useState(false);
  const [savedProjects, setSavedProjects] = useState<Array<{ id: string; name: string; savedAt: number; segmentCount: number; duration: number }>>([]);
  const [projectName, setProjectName] = useState('');
  const [showLoadMenu, setShowLoadMenu] = useState(false);
  const [fileProjects, setFileProjects] = useState<SavedProjectInfo[]>([]);
  const loadMenuBtnRef = useRef<HTMLButtonElement>(null);
  const projectMenuBtnRef = useRef<HTMLButtonElement>(null);
  const [loadMenuRect, setLoadMenuRect] = useState<DOMRect | null>(null);
  const [projectMenuRect, setProjectMenuRect] = useState<DOMRect | null>(null);
  const [showYoutubeModal, setShowYoutubeModal] = useState(false);
  const [showFillerModal, setShowFillerModal] = useState(false);
  const [fillerDetections, setFillerDetections] = useState<FillerDetectionWithMedia[]>([]);
  const [activePage, setActivePage] = useState<'editor' | 'library'>('editor');
  const [serverStatus, setServerStatus] = useState<'connected' | 'disconnected' | 'connecting'>('connecting');

  // Viewport & Export Settings
  const [viewportSettings, setViewportSettings] = useState<ViewportSettings>({
    previewAspectRatio: '9:16',
    showOverlay: true,
    overlayOpacity: 0.6
  });
  const [showExportModal, setShowExportModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showGraphEditor, setShowGraphEditor] = useState(false);
  const [activeBottomTab, setActiveBottomTab] = useState<'timeline' | 'graph'>('timeline');
  const [viewportMode, setViewportMode] = useState<'standard' | 'remotion'>('standard');

  // Undo/Redo history (generic union type)
  type UndoAction =
    | { type: 'keyframes'; segmentId: string; keyframes: ClipKeyframe[] }
    | { type: 'dialogueEvent'; mediaId: string; index: number; event: AnalysisEvent }
    | { type: 'dialogueEvents'; mediaId: string; events: AnalysisEvent[] }
    | { type: 'subtitleTemplate'; template: SubtitleTemplate | null }
    | { type: 'subtitleStyle'; style: SubtitleStyle }
    | { type: 'keywordAnimation'; animation: TextAnimation | null }
    | { type: 'segments'; segments: Segment[] }
    | { type: 'fillerClean'; segments: Segment[]; library: MediaItem[] }
    | { type: 'transcriptEdit'; segments: Segment[]; removedWords: RemovedWord[]; library?: MediaItem[] }
    | { type: 'transcriptRestore'; segments: Segment[]; removedWords: RemovedWord[]; library?: MediaItem[] }
    | { type: 'titleLayer'; titleLayer: TitleLayer }
    | { type: 'colorCorrection'; segmentId: string; colorCorrection: ColorCorrection | undefined }
    | { type: 'colorGrading'; segmentId: string; colorGrading: ColorGrading | undefined }
    | { type: 'sequenceColorCorrection'; colorCorrection: ColorCorrection | undefined }
    | { type: 'sequenceColorKeyframes'; keyframes: ClipKeyframe[] | undefined }
    | { type: 'maskLayers'; maskLayers: SplineMaskLayer[] };

  const [undoStack, setUndoStack] = useState<UndoAction[]>([]);
  const [redoStack, setRedoStack] = useState<UndoAction[]>([]);

  // Global/Root transform keyframes (affects all clips)
  const [globalKeyframes, setGlobalKeyframes] = useState<ClipKeyframe[]>([]);
  const globalKeyframesRef = useRef<ClipKeyframe[]>(globalKeyframes);
  useEffect(() => { globalKeyframesRef.current = globalKeyframes; }, [globalKeyframes]);

  // Transform target: 'global' for root transform, or segment ID for individual clip
  const [transformTarget, setTransformTarget] = useState<'global' | string>('global');
  const parseSubtitleTransformTarget = (target: string): { mediaId: string; index: number } | null => {
    if (!target.startsWith('subtitle_')) return null;
    const rest = target.slice('subtitle_'.length);
    const cut = rest.lastIndexOf('_');
    if (cut <= 0) return null;
    const index = parseInt(rest.slice(cut + 1), 10);
    if (!Number.isFinite(index)) return null;
    return { mediaId: rest.slice(0, cut), index };
  };
  const markKeyedChannels = (kf: ClipKeyframe, channels: Array<'translateX' | 'translateY' | 'scale' | 'rotation' | 'volume' | 'pivotX' | 'pivotY'>): ClipKeyframe => ({
    ...kf,
    keyframeConfig: channels.reduce((config, ch) => {
      if (config[ch]) return config;
      return {
        ...config,
        [ch]: { inTangent: { x: -0.3, y: 0 }, outTangent: { x: 0.3, y: 0 } },
      };
    }, { ...(kf.keyframeConfig ?? {}) } as NonNullable<ClipKeyframe['keyframeConfig']>),
  });

  // Viewport dragging state
  const [isViewportDragging, setIsViewportDragging] = useState(false);
  const [viewportDragStart, setViewportDragStart] = useState({ x: 0, y: 0 });
  const [viewportDragStartTransform, setViewportDragStartTransform] = useState({ translateX: 0, translateY: 0 });

  // Subtitle viewport drag state
  const [subtitleDragState, setSubtitleDragState] = useState<{
    mediaId: string; index: number;
    startX: number; startY: number;
    origTx: number; origTy: number;
  } | null>(null);

  // Title viewport drag state
  const [titleDragState, setTitleDragState] = useState<{
    startX: number; startY: number;
    origTx: number; origTy: number;
  } | null>(null);

  // Debounced undo capture for continuous style changes (sliders)
  const styleUndoCaptured = useRef<boolean>(false);
  const styleUndoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Debounced undo capture for color correction slider changes
  const ccUndoCaptured = useRef<boolean>(false);
  const ccUndoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequenceCcUndoCaptured = useRef<boolean>(false);
  const sequenceCcUndoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Debounced undo capture for color grading changes
  const cgUndoCaptured = useRef<boolean>(false);
  const cgUndoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Matte preview mode for HSL Qualifier
  const [mattePreviewing, setMattePreviewing] = useState(false);

  // We now manage a map of video refs for multi-track playback
  const videoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  // Image refs keyed by mediaId (not segment id) — multiple segments may share the same image.
  const imageRefs = useRef<Map<string, HTMLImageElement>>(new Map());
  const histogramCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sequenceHistogram, setSequenceHistogram] = useState<SequenceHistogramData | null>(null);
  const overlayRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const transitionCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewCacheRef = useRef(new PreviewCacheManager());
  const [previewCacheSummary, setPreviewCacheSummary] = useState<PreviewCacheSummary>({ status: 'idle', cachedFrames: 0, totalFrames: 0 });
  const [previewAutoCache, setPreviewAutoCache] = useState(false);
  // When on, playback paints cached frames over the video during cached ranges
  // (visual-only; bypasses live decode around tight cuts). Audio/export untouched.
  // Default OFF: the frame-hold logic is the primary anti-black-frame mechanism.
  // The overlay only gap-fills during seeks and can freeze on a low-res cached
  // frame, so it's opt-in now.
  const [previewCacheOverlay, setPreviewCacheOverlay] = useState(false);
  const previewOverlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Sure-fire anti-black bridge: always holds a snapshot of the last good frame so
  // the viewport can reveal it (instead of black) while the active clip's video is
  // mid-seek/decoding at a cut.
  const bridgeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Progress while buffering streamed (STR) clips fully into memory (→ DL).
  const [bufferingMedia, setBufferingMedia] = useState<{ done: number; total: number } | null>(null);

  // Single-source playback engine (beta). When on, the viewport uses ONE <video>
  // per source video that plays continuously and only seeks at the gaps between
  // same-source clips — instead of one element per clip. Eliminates the decoder
  // contention/black frames/audio drops you get with many same-source cuts.
  const [smoothPlayback, setSmoothPlayback] = useState(false);
  const smoothPlaybackRef = useRef(smoothPlayback);
  smoothPlaybackRef.current = smoothPlayback;
  // One <video> element per source media id, owned by whichever clip is active.
  const mediaVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  // Signature the current cache frames were built against. When it differs from
  // the live previewCacheSignature, the cache is stale (an edit changed the edit).
  const [cachedSignature, setCachedSignature] = useState<string | null>(null);

  // Audio Context for Export
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourcesRef = useRef<WeakMap<HTMLVideoElement, MediaElementAudioSourceNode>>(new WeakMap());
  // Audio mixer chain for real-time preview & metering
  const audioChainRef = useRef<AudioChain | null>(null);
  const [audioAnalyserNode, setAudioAnalyserNode] = useState<AnalyserNode | null>(null);
  // Per-segment GainNodes for volume control through Web Audio chain
  const audioGainNodesRef = useRef<Map<string, GainNode>>(new Map());
  const previewAudioEngineRef = useRef<{ sources: AudioBufferSourceNode[]; mediaIds: Set<string>; generation: number } | null>(null);
  const previewAudioGenerationRef = useRef(0);
  const previewAudioHandledMediaIdsRef = useRef<Set<string>>(new Set());

  const viewportContainerRef = useRef<HTMLDivElement>(null);
  const viewportOuterRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [canvasPan, setCanvasPan] = useState({ x: 0, y: 0 });
  const userHasZoomedRef = useRef(false);
  const canvasPanStartRef = useRef<{ startX: number; startY: number; startPanX: number; startPanY: number } | null>(null);

  // Fixed logical canvas dimensions based on the aspect-ratio preset.
  // The canvas is always its native output resolution (e.g. 1080x1920 for 9:16);
  // canvasZoom scales it down to fit the viewport container.
  const cropDims = useMemo(() => {
    const arPreset = viewportSettings.previewAspectRatio !== 'custom'
      ? ASPECT_RATIO_PRESETS[viewportSettings.previewAspectRatio]
      : null;
    if (arPreset) return { width: arPreset.width, height: arPreset.height };
    if (viewportSize.width === 0 || viewportSize.height === 0) return { width: 1920, height: 1080 };
    return viewportSize;
  }, [viewportSize, viewportSettings.previewAspectRatio]);

  // safeZone: the export AR region. Centered inside the larger canvas pad so the user
  // can see video extending beyond the export crop.
  const safeZone = useMemo(() => ({
    w: cropDims.width,
    h: cropDims.height,
    x: 0,
    y: 0,
  }), [cropDims]);

  // canvasDims: the full pannable canvas. Larger than safeZone so overflowing video
  // (e.g. when dragged) is visible behind the stationary safe-zone overlay.
  // Square canvas with dim = 2× the larger safe-zone side. Big enough to contain
  // any video sized to cover the safe zone, plus pan-room. Square shape ensures
  // the safe zone forms a visible "porthole" with dark mask around it.
  const canvasDims = useMemo(() => {
    const m = Math.max(safeZone.w, safeZone.h) * 2;
    return { w: m, h: m };
  }, [safeZone]);

  // Computed Sequence Info
  const contentDuration = useMemo(() => {
    if (project.segments.length === 0) return 0;
    const maxTime = Math.max(...project.segments.map(s => {
      const end = s.timelineStart + (s.endTime - s.startTime);
      return isNaN(end) ? 0 : end;
    }));
    return isFinite(maxTime) ? maxTime : 0;
  }, [project.segments]);

  const musicGenerationContext = useMemo(
    () => buildCurrentEditMusicContext(project, contentDuration),
    [project, contentDuration]
  );

  const sequenceColorFilterId = 'sequence-color-filter';
  const sequenceColorCorrection = sequenceColorAtTime(
    project.sequenceColorCorrection,
    project.sequenceColorKeyframes,
    project.currentTime
  );
  const hasSequenceColorCorrection = !!sequenceColorCorrection && !isDefaultCC(sequenceColorCorrection);
  const sequenceColorCssFilter = hasSequenceColorCorrection && sequenceColorCorrection
    ? buildCSSFilter(
        sequenceColorCorrection,
        needsAdvancedCorrection(sequenceColorCorrection) ? sequenceColorFilterId : undefined
      )
    : undefined;

  const safeSetTimelineZoom = (z: number) => {
    if (!isNaN(z) && isFinite(z) && z > 0) {
      setTimelineZoom(z);
    } else {
      console.warn('Attempted to set invalid zoom:', z);
    }
  };

  const timelineViewDuration = useMemo(() => {
    return Math.max(contentDuration + 5, 30); // Min 30s view, always some padding
  }, [contentDuration]);

  useEffect(() => {
    if (contentDuration > 300 && timelineZoom <= 1.01) {
      setTimelineZoom(Math.min(500, Math.max(1, contentDuration / 90)));
    }
  }, [contentDuration, timelineZoom]);

  // Map of mediaId → File for waveform rendering in Timeline
  const mediaFilesMap = useMemo(
    () => new Map(project.library.filter(m => (m.file?.size || 0) > 0).map(m => [m.id, m.file])),
    [project.library]
  );

  // Fallback audio sources for media without a local File blob (e.g. exported
  // shorts are stream-backed): lets the timeline waveform decode via server
  // extraction (youtubeVideoId) or the stream URL instead of showing a placeholder.
  const mediaAudioInfoMap = useMemo(
    () => new Map(project.library.map(m => [m.id, { youtubeVideoId: m.youtubeVideoId, url: m.url, isImage: m.isImage }])),
    [project.library]
  );

  // Identify active segments at the current time (Logical)
  const activeSegments = useMemo(() => {
    return project.segments.filter(s =>
      project.currentTime >= s.timelineStart &&
      project.currentTime < (s.timelineStart + (s.endTime - s.startTime))
    ).sort((a, b) => a.track - b.track);
  }, [project.segments, project.currentTime]);

  // Identify segments to render (Active + Preload) to avoid black frames on cut
  // During export, use a larger lookahead window but NOT all segments — rendering all
  // simultaneously causes OOM crashes with many silence-cut segments from large files.
  const renderedSegments = useMemo(() => {
    const upcomingVisualCuts = project.segments.filter(s => (
      s.type !== 'audio' &&
      s.type !== 'blank' &&
      s.timelineStart > project.currentTime &&
      s.timelineStart < project.currentTime + 2
    )).length;
    const denseCutPlayback = upcomingVisualCuts >= 5;
    // Mount FEWER same-source <video> elements when there are many tight cuts. A big
    // lookahead (6s of 1s clips = ~8 simultaneous video decoders on one source) chokes
    // the browser and makes dense-cut playback stutter. The bridge canvas covers any
    // black gap and the audio scheduler handles audio, so we don't need a deep preload.
    const LOOKAHEAD = isExporting ? 6.0 : denseCutPlayback ? 1.5 : 3.0;
    const RECENT_GRACE = isExporting ? 0.5 : denseCutPlayback ? 0.25 : 0.4;
    return project.segments.filter(s => {
      const duration = s.endTime - s.startTime;
      const timelineEnd = s.timelineStart + duration;
      const isActive = project.currentTime >= s.timelineStart && project.currentTime < timelineEnd;
      const isUpcoming = s.timelineStart > project.currentTime && s.timelineStart < (project.currentTime + LOOKAHEAD);
      const isRecentlyFinished = timelineEnd > (project.currentTime - RECENT_GRACE) && timelineEnd <= project.currentTime;
      return isActive || isUpcoming || isRecentlyFinished;
    }).sort((a, b) => a.track - b.track);
  }, [project.segments, project.currentTime, isExporting]);

  // Single-source engine grouping: one entry per unique visual media id. Each entry
  // carries the segment that should drive it right now (the active one, else the
  // nearest, for preload). Same-source clips collapse to ONE <video>.
  const renderedMedia = useMemo(() => {
    const byMedia = new Map<string, Segment[]>();
    for (const seg of renderedSegments) {
      if (seg.type === 'audio' || seg.type === 'blank') continue;
      byMedia.set(seg.mediaId, [...(byMedia.get(seg.mediaId) || []), seg]);
    }
    return [...byMedia.entries()].map(([mediaId, segs]) => {
      const active = segs.find(s => project.currentTime >= s.timelineStart && project.currentTime < s.timelineStart + (s.endTime - s.startTime)) || null;
      const display = active || [...segs].sort((a, b) =>
        Math.abs(a.timelineStart - project.currentTime) - Math.abs(b.timelineStart - project.currentTime))[0];
      const media = project.library.find(m => m.id === mediaId) || null;
      return { mediaId, segs, active, display, media };
    });
  }, [renderedSegments, project.currentTime, project.library]);

  useEffect(() => {
    if (activeLeftTab !== 'sequenceColor') return;

    const scopeSeg = [...activeSegments].reverse().find(s => s.type !== 'audio' && s.type !== 'blank');
    if (!scopeSeg) {
      setSequenceHistogram(null);
      return;
    }

    const media = project.library.find(m => m.id === scopeSeg.mediaId);
    const video = videoRefs.current.get(scopeSeg.id);
    const image = imageRefs.current.get(scopeSeg.mediaId);
    const source = image || (video && video.readyState >= 2 ? video : null);
    const sourceWidth = image?.naturalWidth || video?.videoWidth || 0;
    const sourceHeight = image?.naturalHeight || video?.videoHeight || 0;

    if (!source || !sourceWidth || !sourceHeight) {
      setSequenceHistogram(null);
      return;
    }

    try {
      const canvas = histogramCanvasRef.current || document.createElement('canvas');
      histogramCanvasRef.current = canvas;
      const targetWidth = 160;
      const targetHeight = Math.max(1, Math.round(targetWidth * (sourceHeight / sourceWidth)));
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.clearRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
      const { data } = ctx.getImageData(0, 0, targetWidth, targetHeight);
      const bins = 64;
      const luma = Array(bins).fill(0);
      const red = Array(bins).fill(0);
      const green = Array(bins).fill(0);
      const blue = Array(bins).fill(0);

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const li = Math.min(bins - 1, Math.floor((0.2126 * r + 0.7152 * g + 0.0722 * b) / 256 * bins));
        luma[li]++;
        red[Math.min(bins - 1, Math.floor(r / 256 * bins))]++;
        green[Math.min(bins - 1, Math.floor(g / 256 * bins))]++;
        blue[Math.min(bins - 1, Math.floor(b / 256 * bins))]++;
      }

      setSequenceHistogram({
        luma,
        red,
        green,
        blue,
        pixelCount: targetWidth * targetHeight,
        sourceLabel: media?.name || scopeSeg.description || 'Current frame',
      });
    } catch (err) {
      console.warn('[SequenceColor] Failed to sample histogram:', err);
      setSequenceHistogram(null);
    }
  }, [activeLeftTab, activeSegments, project.currentTime, project.library]);

  const normalizeImportedShortSegments = useCallback((segments: GeneratedShort['segments'], sourceDuration: number) => {
    const finiteDuration = Number.isFinite(sourceDuration) && sourceDuration > 0 ? sourceDuration : 0;
    const shouldScale = segments.some(seg => {
      const maxTime = Math.max(seg.startTime || 0, seg.endTime || 0);
      return maxTime > 10000 || (finiteDuration > 0 && maxTime > finiteDuration * 100 && maxTime / 1000 <= finiteDuration + 5);
    });
    if (!shouldScale) return segments;
    console.warn('[Playback] Normalizing imported short timestamps from milliseconds to seconds.');
    return segments.map(seg => ({
      ...seg,
      startTime: seg.startTime / 1000,
      endTime: seg.endTime / 1000,
    }));
  }, []);

  const normalizeTranscriptSegments = useCallback((segments: any[], sourceDuration: number) => {
    if (!segments.length) return segments;
    const finiteDuration = Number.isFinite(sourceDuration) && sourceDuration > 0 ? sourceDuration : 0;
    const maxEnd = Math.max(...segments.map(seg => (seg.start || 0) + (seg.duration || 0)));
    const shouldScale = maxEnd > 10000 && (!finiteDuration || maxEnd / 1000 <= finiteDuration + 60);
    if (!shouldScale) return segments;
    console.warn('[Playback] Normalizing transcript segment timestamps from milliseconds to seconds.');
    return segments.map(seg => ({
      ...seg,
      start: seg.start / 1000,
      duration: seg.duration / 1000,
      wordTimings: Array.isArray(seg.wordTimings)
        ? seg.wordTimings.map((wt: any) => ({ ...wt, start: wt.start / 1000, end: wt.end / 1000 }))
      : seg.wordTimings,
    }));
  }, []);

  const clampDialogueEventToOwnRange = useCallback((event: AnalysisEvent): AnalysisEvent => {
    if (!Array.isArray(event.wordTimings) || event.wordTimings.length === 0) return event;

    const wordTimings = event.wordTimings
      .map(wt => ({
        ...wt,
        start: Math.max(event.startTime, wt.start),
        end: Math.min(event.endTime, wt.end),
      }))
      .filter(wt => wt.text && wt.end > wt.start);

    if (wordTimings.length === 0) return event;

    return {
      ...event,
      details: wordTimings.map(wt => wt.text).join(' '),
      wordTimings,
    };
  }, []);

  const normalizeDialogueEventRanges = useCallback((events: AnalysisEvent[]) => {
    const ordered = [...events].sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
    const fixed: AnalysisEvent[] = [];

    for (const event of ordered) {
      const next = { ...event };
      if (!Number.isFinite(next.startTime) || !Number.isFinite(next.endTime) || next.endTime <= next.startTime) {
        continue;
      }

      while (fixed.length > 0) {
        const prev = fixed[fixed.length - 1];
        if (prev.endTime <= next.startTime) break;

        const trimmedPrev = { ...prev, endTime: next.startTime };
        // Keep any trim result with positive duration. The 30ms floor was
        // silently dropping legitimate short words like "I" / "ok" / "no".
        if (trimmedPrev.endTime - trimmedPrev.startTime > 0) {
          fixed[fixed.length - 1] = clampDialogueEventToOwnRange(trimmedPrev);
          break;
        }
        fixed.pop();
      }

      if (next.endTime - next.startTime > 0) {
        fixed.push(clampDialogueEventToOwnRange(next));
      }
    }

    return fixed;
  }, [clampDialogueEventToOwnRange]);

  // Compute z-indices for overlapping segments — outgoing (left) clip must be on top
  // This ensures z-index survives React re-renders (vs dynamic DOM manipulation)
  const segmentZIndices = useMemo(() => {
    // Higher track number = higher z-index, matching timeline layer order.
    const trackZ = (track: number) => (track || 0) * 10;
    const zMap = new Map<string, number>();
    renderedSegments.forEach(seg => {
      zMap.set(seg.id, trackZ(seg.track || 0));
    });

    // For each segment that overlaps the next clip, boost its z-index (outgoing on top)
    renderedSegments.forEach(seg => {
      if (seg.type === 'audio' || seg.type === 'blank') return;
      const segEnd = seg.timelineStart + (seg.endTime - seg.startTime);

      // Find overlapping neighbor (incoming clip that starts before this clip ends)
      const neighbor = renderedSegments.find(s =>
        s.id !== seg.id && s.type !== 'audio' && s.type !== 'blank' &&
        (s.track || 0) === (seg.track || 0) &&
        s.timelineStart > seg.timelineStart && s.timelineStart < segEnd
      );

      if (neighbor && project.currentTime >= neighbor.timelineStart && project.currentTime < segEnd) {
        // During the overlap region: outgoing (left/earlier) clip on top
        const baseZ = trackZ(seg.track || 0);
        zMap.set(seg.id, baseZ + 2);
        zMap.set(neighbor.id, baseZ + 1);
      }
    });

    return zMap;
  }, [renderedSegments, project.currentTime]);

  // Find the top-most visual media for "Main" analysis/transcript context
  const currentTopMedia = useMemo(() => {
    if (selectedSegmentIds.length === 1) {
      const seg = project.segments.find(s => s.id === selectedSegmentIds[0]);
      // Skip audio-only segments — they have no analysis, so they should not
      // override the visual context used for subtitle/dialogue display.
      if (seg && seg.type !== 'audio') return project.library.find(m => m.id === seg.mediaId);
    }

    if (activeSegments.length > 0) {
      // Use top-most VISUAL segment (ignore audio-only) for subtitle/analysis context
      const visualSegments = activeSegments.filter(s => s.type !== 'audio');
      const topSeg = visualSegments.length > 0
        ? visualSegments[visualSegments.length - 1]
        : activeSegments[activeSegments.length - 1];
      return project.library.find(m => m.id === topSeg.mediaId);
    }
    return project.library.find(m => m.id === selectedMediaId);
  }, [activeSegments, project.library, selectedMediaId, selectedSegmentIds, project.segments]);

  // Debugging: Log what the UI thinks is the "Active" media
  console.log('[App Render] Library Size:', project.library.length);
  console.log('[App Render] Selected ID:', selectedMediaId);
  console.log('[App Render] Current Top Media:', currentTopMedia ? currentTopMedia.name : 'None');
  if (currentTopMedia?.analysis) {
    console.log('[App Render] Analysis Events:', currentTopMedia.analysis.events.length);
  }

  // Identify currently selected segment object for properties panel
  const primarySelectedSegment = useMemo(() => {
    if (selectedTransition) {
      return project.segments.find(s => s.id === selectedTransition.segId) || null;
    }
    if (selectedSegmentIds.length === 1) {
      return project.segments.find(s => s.id === selectedSegmentIds[0]) || null;
    }
    return null;
  }, [selectedSegmentIds, selectedTransition, project.segments]);

  // Get analysis for the selected segment's media
  const selectedMediaAnalysis = useMemo(() => {
    if (!primarySelectedSegment) return null;
    const media = project.library.find(m => m.id === primarySelectedSegment.mediaId);
    return media?.analysis || null;
  }, [primarySelectedSegment, project.library]);

  // Subtitles (always from track 0 / dialogue track, not the topmost visual)
  // When B-roll (track 1+) overlaps dialogue (track 0), we must still show the
  // dialogue captions — they come from the track 0 media, not the B-roll media.
  const activeDialogueSeg = useMemo(() => {
    const visualSegments = activeSegments.filter(s => s.type !== 'audio');
    return visualSegments.find(s => (s.track || 0) === 0) ?? visualSegments[0] ?? null;
  }, [activeSegments]);

  const activeSubtitleEvent = useMemo(() => {
    if (!activeDialogueSeg) return null;

    const media = project.library.find(m => m.id === activeDialogueSeg.mediaId);
    if (!media?.analysis) return null;

    const sourceTime = activeDialogueSeg.startTime + (project.currentTime - activeDialogueSeg.timelineStart);
    const match = media.analysis.events.find((e: any) =>
      e.type === 'dialogue' && sourceTime >= e.startTime && sourceTime < e.endTime
    );
    if (match) console.log('[App] Overlay match:', match.details, 'Time:', sourceTime.toFixed(2));
    return match;
  }, [activeDialogueSeg, project.currentTime, project.library]);

  const getDialogueFadeOpacity = useCallback((event: AnalysisEvent, sourceTime: number) => {
    let opacity = 1;
    const fadeIn = Math.max(0, event.fadeInDuration ?? 0);
    const fadeOut = Math.max(0, event.fadeOutDuration ?? 0);
    if (fadeIn > 0) {
      opacity = Math.min(opacity, Math.max(0, Math.min(1, (sourceTime - event.startTime) / fadeIn)));
    }
    if (fadeOut > 0) {
      opacity = Math.min(opacity, Math.max(0, Math.min(1, (event.endTime - sourceTime) / fadeOut)));
    }
    return opacity;
  }, []);

  // Get the specific selected dialogue event object for Properties
  const selectedDialogueEvent = useMemo(() => {
    if (!selectedDialogue) return null;
    const media = project.library.find(m => m.id === selectedDialogue.mediaId);
    if (!media) console.warn('[App] Media not found for dialog:', selectedDialogue.mediaId);
    const event = media?.analysis?.events[selectedDialogue.index] || null;
    console.log('[App] Resolved Selected Dialog Event:', event);
    return event;
  }, [selectedDialogue, project.library]);

  // Effective Subtitle Style for the Properties Panel and selected item
  const effectiveSubtitleStyle = useMemo(() => {
    return selectedDialogueEvent?.styleOverride || project.subtitleStyle;
  }, [selectedDialogueEvent, project.subtitleStyle]);

  const isSubtitleUnlinked = !!selectedDialogueEvent?.styleOverride;

  const isTemplateUnlinked = !!selectedDialogueEvent?.templateOverride;

  const effectiveSubtitleTemplate = useMemo(() => {
    return selectedDialogueEvent?.templateOverride || project.activeSubtitleTemplate;
  }, [selectedDialogueEvent, project.activeSubtitleTemplate]);

  const previewCacheSignature = useMemo(() => makePreviewCacheSignature(
    project.segments,
    globalKeyframes,
    project.sequenceColorKeyframes,
    project.maskLayers,
  ), [project.segments, globalKeyframes, project.sequenceColorKeyframes, project.maskLayers]);

  const cutPreviewRanges = useMemo(
    () => buildCutPreviewRanges(project.segments),
    [project.segments]
  );

  const makeGraphPreviewRange = useCallback((): PreviewCacheRange | null => {
    const makeRange = (start: number, end: number, label: string): PreviewCacheRange | null => {
      const safeStart = Math.max(0, Math.min(start, contentDuration));
      const safeEnd = Math.max(safeStart, Math.min(end, contentDuration));
      if (safeEnd - safeStart < 0.1) return null;
      return {
        id: `graph-${transformTarget}-${safeStart.toFixed(3)}-${safeEnd.toFixed(3)}`,
        label,
        start: safeStart,
        end: safeEnd,
        reason: 'graph',
      };
    };

    if (transformTarget === 'global' || transformTarget === 'sequence_color') {
      return makeRange(project.currentTime - 1, project.currentTime + 3, `${transformTarget === 'global' ? 'Global' : 'Sequence color'} graph preview`);
    }

    if (transformTarget === 'title_layer' && project.titleLayer) {
      return makeRange(
        Math.max(project.titleLayer.startTime, project.currentTime - 1),
        Math.min(project.titleLayer.endTime, project.currentTime + 3),
        'Title graph preview',
      );
    }

    if (transformTarget.startsWith('mask_')) {
      const mask = project.maskLayers?.find(m => m.id === transformTarget.slice(5));
      const seg = mask ? project.segments.find(s => s.id === mask.segmentId) : null;
      if (seg) {
        const segEnd = seg.timelineStart + (seg.endTime - seg.startTime);
        return makeRange(
          Math.max(seg.timelineStart, project.currentTime - 1),
          Math.min(segEnd, project.currentTime + 3),
          `Mask preview: ${mask?.name || 'Mask'}`,
        );
      }
    }

    const targetSegment = project.segments.find(s => s.id === transformTarget) || primarySelectedSegment;
    if (targetSegment) {
      const segEnd = targetSegment.timelineStart + (targetSegment.endTime - targetSegment.startTime);
      const media = project.library.find(m => m.id === targetSegment.mediaId);
      return makeRange(
        Math.max(targetSegment.timelineStart, project.currentTime - 1),
        Math.min(segEnd, project.currentTime + 3),
        `Graph preview: ${media?.name?.slice(0, 28) || targetSegment.description || 'Clip'}`,
      );
    }

    return makeRange(project.currentTime - 1, project.currentTime + 3, 'Graph preview');
  }, [contentDuration, primarySelectedSegment, project.currentTime, project.library, project.maskLayers, project.segments, project.titleLayer, transformTarget]);

  const runPreviewCache = useCallback(async (ranges: PreviewCacheRange[]) => {
    const validRanges = ranges.filter(range => range.end - range.start > 0.1);
    if (validRanges.length === 0) {
      setPreviewCacheSummary({ status: 'idle', cachedFrames: 0, totalFrames: 0 });
      return;
    }

    setCachedSignature(previewCacheSignature);
    await previewCacheRef.current.cacheRanges({
      ranges: validRanges,
      segments: project.segments,
      mediaItems: project.library,
      signature: previewCacheSignature,
      fps: 12,
      maxWidth: 640,
      onProgress: setPreviewCacheSummary,
    });
  }, [previewCacheSignature, project.library, project.segments]);

  const handleCacheAroundCuts = useCallback(() => {
    if (cutPreviewRanges.length === 0) {
      alert('No tight video cuts found to cache.');
      return;
    }
    runPreviewCache(cutPreviewRanges);
  }, [cutPreviewRanges, runPreviewCache]);

  const handleCacheGraphRange = useCallback(() => {
    const range = makeGraphPreviewRange();
    if (!range) {
      alert('No graph preview range available to cache.');
      return;
    }
    runPreviewCache([range]);
  }, [makeGraphPreviewRange, runPreviewCache]);

  const handleClearPreviewCache = useCallback(() => {
    previewCacheRef.current.clear();
    setPreviewCacheSummary(previewCacheRef.current.getSummary());
    setCachedSignature(null);
  }, []);

  // Buffer streamed (STR) clips fully into browser memory, converting them to
  // blob-backed (DL) media so seeks at cuts are instant (no black frame). This is
  // the heavy "download into the editor" step: it fetches each stream-backed source
  // file once and swaps its URL for an in-memory blob URL.
  const handleBufferStreamedMedia = useCallback(async () => {
    const streamed = projectRef.current.library.filter(m =>
      !m.isImage && !!m.url && m.url.startsWith('/api/') && (!(m.file?.size) || m.file.size === 0)
    );
    if (streamed.length === 0) {
      alert('All video clips are already buffered into memory (no streamed clips to download).');
      return;
    }
    setBufferingMedia({ done: 0, total: streamed.length });
    try {
      for (let i = 0; i < streamed.length; i++) {
        const m = streamed[i];
        try {
          const res = await fetch(m.url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const file = new File([blob], `${m.name || 'video'}.mp4`, { type: blob.type || 'video/mp4' });
          const blobUrl = URL.createObjectURL(blob);
          setProject(prev => ({
            ...prev,
            library: prev.library.map(it => it.id === m.id ? { ...it, file, url: blobUrl } : it),
          }));
          contentDB.saveMediaBlob(m.id, file).catch(() => {});
          console.log(`[Buffer] Buffered ${m.name} (${(blob.size / 1024 / 1024).toFixed(0)}MB) into memory → DL`);
        } catch (e) {
          console.warn('[Buffer] Failed to buffer media', m.id, e);
        }
        setBufferingMedia({ done: i + 1, total: streamed.length });
      }
    } finally {
      setBufferingMedia(null);
    }
  }, []);

  // True when we have cached frames but the edit has changed since they were built.
  const previewCacheStale = previewCacheSummary.status !== 'caching'
    && previewCacheSummary.cachedFrames > 0
    && cachedSignature != null
    && cachedSignature !== previewCacheSignature;

  useEffect(() => {
    if (!previewAutoCache || activeBottomTab !== 'graph' || project.isPlaying) return;
    const timer = window.setTimeout(() => {
      const range = makeGraphPreviewRange();
      if (range) runPreviewCache([range]);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [activeBottomTab, makeGraphPreviewRange, previewAutoCache, project.isPlaying, previewCacheSignature, runPreviewCache]);

  // Preview cache playback overlay — a GAP FILLER. It only paints a cached frame
  // when the active clip's live <video> is NOT actually painting (mid-seek / not
  // ready), e.g. for the instant after a cut. The rest of the time it stays hidden
  // so the smooth, full-rate live video shows through (painting low-res ~12fps
  // cache frames over good video looked like dropped frames). Visual-only: never
  // touches audio or export, and only for "plain" clips so the cached raw frame
  // matches the styled preview.
  useEffect(() => {
    const canvas = previewOverlayCanvasRef.current;
    if (!canvas) return;
    const hide = () => { if (canvas.style.display !== 'none') canvas.style.display = 'none'; };

    if (!previewCacheOverlay || previewCacheStale || !project.isPlaying) { hide(); return; }

    const time = project.currentTime;

    // Topmost visual segment active at the playhead.
    let best: Segment | null = null;
    let bestZ = -Infinity;
    for (const seg of project.segments) {
      if (seg.type === 'audio' || seg.type === 'blank') continue;
      const end = seg.timelineStart + (seg.endTime - seg.startTime);
      if (time < seg.timelineStart || time >= end) continue;
      const z = segmentZIndices.get(seg.id) ?? (seg.track || 0) * 10;
      if (z >= bestZ) { bestZ = z; best = seg; }
    }
    if (!best) { hide(); return; }

    // Only fill when the live video for this clip isn't painting a frame right now
    // (mid-seek / not enough data). If it's painting fine, let it show — no overlay.
    const liveEl = videoRefs.current.get(best.id);
    const livePainting = !!liveEl &&
      liveEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      liveEl.videoWidth > 0 &&
      !liveEl.seeking;
    if (livePainting) { hide(); return; }

    // Skip anything where the raw cached frame would not match the styled preview.
    const clipTime = time - best.timelineStart;
    const tx = getCombinedTransform(best.keyframes, clipTime, time);
    const hasTransform = tx.translateX !== 0 || tx.translateY !== 0 || tx.scale !== 1 || tx.rotation !== 0;
    const hasGrading = best.colorGrading && !isGradingDefault(best.colorGrading);
    const hasCorrection = !!best.colorCorrection;
    const hasMask = !!activeMaskForSegmentAtTime(project.maskLayers, best.id, clipTime);
    // Don't paint over an active transition (the transition canvas owns those frames).
    const segDur = best.endTime - best.startTime;
    const inTransitionIn = best.transitionIn ? clipTime < best.transitionIn.duration : false;
    const inTransitionOut = best.transitionOut ? clipTime > segDur - best.transitionOut.duration : false;
    if (hasTransform || hasGrading || hasCorrection || hasMask || inTransitionIn || inTransitionOut) { hide(); return; }

    const frame = previewCacheRef.current.getFrameAt(time, previewCacheSignature, best.id, project.isPlaying ? 0.05 : 0.09);
    if (!frame) { hide(); return; }

    const W = Math.max(1, Math.round(safeZone.w));
    const H = Math.max(1, Math.round(safeZone.h));
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) { hide(); return; }

    // Cover-fit the raw frame into the safe zone (matches the video element's cover fit).
    const scale = Math.max(W / frame.width, H / frame.height);
    const dw = frame.width * scale;
    const dh = frame.height * scale;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(frame.bitmap, (W - dw) / 2, (H - dh) / 2, dw, dh);
    if (canvas.style.display !== 'block') canvas.style.display = 'block';
  }, [project.currentTime, project.isPlaying, previewCacheOverlay, previewCacheStale, previewCacheSignature, project.segments, project.maskLayers, segmentZIndices, safeZone.w, safeZone.h]);

  // Playback Engine
  useEffect(() => {
    let animationFrameId: number;
    let lastTime = performance.now();

    const engineLoop = () => {
      const p = projectRef.current;
      if (!p.isPlaying) return;

      const now = performance.now();
      let dt = (now - lastTime) / 1000;
      lastTime = now;

      let nextTime = p.currentTime + dt;

      // Master Clock Logic:
      // During export use a wall-clock timer (dt-based) so the canvas render loop
      // advances at a perfectly steady rate with no video-induced jumps.
      // During normal preview, slave to the active video for drift-free playback.
      const activeSeg = isExportingRef.current ? null : p.segments.find(s =>
        p.currentTime >= s.timelineStart &&
        p.currentTime < (s.timelineStart + (s.endTime - s.startTime))
      );

      if (activeSeg) {
        const vid = videoRefs.current.get(activeSeg.id);
        // Only slave to video if it's actually playing and progressing
        if (vid && !vid.paused && !vid.seeking && vid.readyState > 2) {
          const calculatedTime = activeSeg.timelineStart + (vid.currentTime - activeSeg.startTime);
          // Sanity check: Ensure we don't jump wildly (e.g. loops/seeks might cause issues if not handled)
          // Also never allow time to go backward — a freshly-started video after a tight cut will
          // briefly report its preload position (seg.startTime) before advancing, which would send
          // calculatedTime behind p.currentTime and cause the edit to loop back on itself.
          if (Math.abs(calculatedTime - nextTime) < 1.0 && calculatedTime >= p.currentTime) {
            nextTime = calculatedTime;
          }
        }
      }

      const durationLimit = Math.max(...p.segments.map(s => s.timelineStart + (s.endTime - s.startTime)), 0);

      if (nextTime >= durationLimit && durationLimit > 0) {
        if (p.loopMode) {
          setProject(prev => ({ ...prev, currentTime: 0 }));
        } else {
          setProject(prev => ({ ...prev, isPlaying: false, currentTime: durationLimit }));
        }
      } else {
        setProject(prev => ({ ...prev, currentTime: nextTime }));
      }
      animationFrameId = requestAnimationFrame(engineLoop);
    };

    if (project.isPlaying) {
      lastTime = performance.now();
      animationFrameId = requestAnimationFrame(engineLoop);
    }

    return () => cancelAnimationFrame(animationFrameId);
  }, [project.isPlaying]);

  // Sync Video Elements & Handle Transitions
  useLayoutEffect(() => {
    // In single-source (beta) mode the engine below drives VISUAL clips; this effect
    // still runs to handle audio-only segments (music) and blank cards.
    const betaMode = smoothPlaybackRef.current;
    // Track whether any segment needs canvas-based transition rendering this frame
    let canvasUsed = false;
    const segmentEnd = (s: Segment) => s.timelineStart + (s.endTime - s.startTime);
    const tightSameMediaCutBefore = (seg: Segment) => project.segments.some(s =>
      s.id !== seg.id &&
      s.mediaId === seg.mediaId &&
      s.type === seg.type &&
      (s.track || 0) === (seg.track || 0) &&
      Math.abs(segmentEnd(s) - seg.timelineStart) < 0.04
    );
    const tightSameMediaCutAfter = (seg: Segment) => project.segments.some(s =>
      s.id !== seg.id &&
      s.mediaId === seg.mediaId &&
      s.type === seg.type &&
      (s.track || 0) === (seg.track || 0) &&
      Math.abs(s.timelineStart - segmentEnd(seg)) < 0.04
    );

    renderedSegments.forEach(seg => {
      // In beta mode the single-source engine owns VISUAL clips; here only drive
      // audio-only segments (and skip the rest).
      if (betaMode && seg.type !== 'audio') return;
      const videoEl = videoRefs.current.get(seg.id);
      const overlayEl = overlayRefs.current.get(seg.id);
      const media = project.library.find(m => m.id === seg.mediaId);

      if (videoEl && media) {
        // Determine if this segment is ACTIVE or PRELOADING
        const duration = seg.endTime - seg.startTime;
        const timelineEnd = seg.timelineStart + duration;
        const isActive = project.currentTime >= seg.timelineStart && project.currentTime < timelineEnd;

        // Track the app-authored media URL separately. Browser src/attribute
        // reflection may normalize relative URLs, and comparing against that can
        // accidentally reload the same clip on every timeline tick.
        if (videoEl.dataset.vibecutMediaUrl !== media.url) {
          videoEl.dataset.vibecutMediaUrl = media.url;
          videoEl.src = media.url;
          videoEl.load();
        }
        videoEl.preload = 'auto';

        // Ensure audio is routed through the Web Audio processing chain for ALL
        // rendered segments (including preloading), so the GainNode exists before
        // the segment becomes active. This prevents videoEl.volume=0 (set during
        // preloading) from silencing the MediaElementSource when it's captured.
        ensureAudioRouting(videoEl, seg.id);

        if (!isActive) {
          const activeSuccessor = renderedSegments.find(s =>
            s.id !== seg.id &&
            s.type !== 'audio' &&
            s.type !== 'blank' &&
            (s.track || 0) === (seg.track || 0) &&
            project.currentTime >= s.timelineStart &&
            project.currentTime < s.timelineStart + (s.endTime - s.startTime)
          );
          const successorEl = activeSuccessor ? videoRefs.current.get(activeSuccessor.id) : null;
          // A clip mid-seek paints black even when readyState still reports a stale
          // "ready". Treat seeking as NOT ready so we keep holding the previous frame
          // until the incoming frame actually lands (fixes black frame at cuts).
          const successorReady = !!successorEl &&
            successorEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
            successorEl.videoWidth > 0 &&
            !successorEl.seeking;
          const holdFinishedFrame =
            seg.type !== 'audio' &&
            seg.type !== 'blank' &&
            !!activeSuccessor &&
            activeSuccessor.timelineStart >= timelineEnd &&
            timelineEnd <= project.currentTime &&
            project.currentTime - timelineEnd < 1.0 &&
            !successorReady;

          if (holdFinishedFrame) {
            // Just pause and show the frame where it already is (it played to ~end).
            // Do NOT seek it to hold — seeking it backward makes the held element
            // paint black mid-seek, which is the very black frame we're trying to
            // bridge. Only seek as a last resort if it's wildly out of this clip's
            // range (shouldn't happen during normal playback).
            if (!videoEl.paused) videoEl.pause();
            const outOfRange = videoEl.currentTime < seg.startTime - 0.05 || videoEl.currentTime > seg.endTime + 0.25;
            if (outOfRange && !videoEl.seeking) {
              try { videoEl.currentTime = Math.max(seg.startTime, seg.endTime - 0.001); } catch { /* media may not be seekable */ }
            }
            videoEl.style.opacity = '1';
            videoEl.style.visibility = 'visible';
            setSegmentVolume(videoEl, seg.id, 0);
            return;
          }

          // --- PRELOADING STATE ---
          const preloadTarget = seg.startTime.toFixed(3);
          // Force the seeked frame to actually DECODE & PRESENT. A paused, hidden,
          // seeked <video> often won't decode its frame until it's shown, so starting
          // playback close to a cut reaches the cut before the frame exists → black.
          // A one-shot muted play→pause after the seek forces the browser to present
          // the frame now (only paused again if the clip is still upcoming).
          const warmDecode = () => {
            const el = videoEl;
            const pr = el.play();
            const settle = () => {
              if (projectRef.current.currentTime < seg.timelineStart) {
                try { el.pause(); } catch { /* ok */ }
              }
            };
            if (pr && typeof pr.then === 'function') pr.then(settle).catch(() => {});
            else settle();
          };
          // Only warm the clip that's about to become active, and NOT when many
          // clips are mounted (e.g. after cutting into lots of small clips) — warming
          // many same-source elements at once contends for the decoder and makes the
          // black frame WORSE. Distant/dense preloads just seek (no forced play).
          const shouldWarm = (seg.timelineStart - project.currentTime) < 1.2 && renderedSegments.length <= 4;
          if (videoEl.dataset.vibecutPreloadTarget !== preloadTarget && !videoEl.seeking) {
            const onSeeked = () => {
              videoEl.removeEventListener('seeked', onSeeked);
              if (shouldWarm && videoEl.dataset.vibecutWarmedFor !== preloadTarget) {
                videoEl.dataset.vibecutWarmedFor = preloadTarget;
                warmDecode();
              }
            };
            try {
              videoEl.addEventListener('seeked', onSeeked, { once: true });
              videoEl.currentTime = seg.startTime;
              videoEl.dataset.vibecutPreloadTarget = preloadTarget;
            } catch {
              videoEl.removeEventListener('seeked', onSeeked);
              const seekWhenReady = () => {
                videoEl.removeEventListener('loadedmetadata', seekWhenReady);
                try {
                  videoEl.addEventListener('seeked', onSeeked, { once: true });
                  videoEl.currentTime = seg.startTime;
                  videoEl.dataset.vibecutPreloadTarget = preloadTarget;
                } catch { /* media may still not be seekable */ }
              };
              videoEl.addEventListener('loadedmetadata', seekWhenReady, { once: true });
            }
          }
          if (videoEl.readyState < HTMLMediaElement.HAVE_CURRENT_DATA && videoEl.networkState === HTMLMediaElement.NETWORK_IDLE) {
            try { videoEl.load(); } catch { /* ok */ }
          }
          if (!videoEl.paused) videoEl.pause();
          if (seg.type !== 'audio') videoEl.style.opacity = '0';
          setSegmentVolume(videoEl, seg.id, 0);
          return;
        }

        // --- ACTIVE STATE ---
        const sourceTime = seg.startTime + (project.currentTime - seg.timelineStart);
        if (seg.type !== 'audio') {
          videoEl.style.opacity = '1';
          videoEl.style.visibility = 'visible';
        }

        if (project.isPlaying) {
          if (videoEl.paused) videoEl.play().catch(() => { });
          // Tighter tolerance during export to minimise visible drift at cut boundaries
          const resyncThreshold = isExporting ? 0.1 : 0.5;
          if (Math.abs(videoEl.currentTime - sourceTime) > resyncThreshold) {
            videoEl.currentTime = sourceTime;
          }
        } else {
          if (!videoEl.paused) videoEl.pause();
          if (trackingMode !== 'tracking' && !autoCenteringRef.current) {
            videoEl.currentTime = sourceTime;
          }
        }

        // --- AUDIO-ONLY SEGMENT: overlap-aware crossfade + solo fades ---
        if (seg.type === 'audio') {
          const relTime = project.currentTime - seg.timelineStart;
          const segEnd = seg.timelineStart + duration;
          const clipTransform = getInterpolatedTransform(seg.keyframes, relTime);
          let audioVolume = clipTransform.volume;

          // --- Overlap-aware crossfade (same-track only) ---
          // Find overlapping audio neighbor AFTER this clip on the same track (this is outgoing)
          const audioOverlapNext = project.segments.find(s =>
            s.id !== seg.id && s.type === 'audio' &&
            (s.track || 0) === (seg.track || 0) &&
            s.timelineStart > seg.timelineStart && s.timelineStart < segEnd
          ) || null;

          // Check if a PREVIOUS audio clip on the same track overlaps us (this is incoming)
          const audioOverlapPrev = project.segments.find(s =>
            s.id !== seg.id && s.type === 'audio' &&
            (s.track || 0) === (seg.track || 0) &&
            s.timelineStart < seg.timelineStart &&
            (s.timelineStart + (s.endTime - s.startTime)) > seg.timelineStart
          ) || null;

          let outgoingCrossfade = false;
          let incomingCrossfade = false;

          if (audioOverlapNext) {
            // THIS CLIP IS THE OUTGOING (LEFT) — volume fades 1→0 over overlap
            const overlapStart = audioOverlapNext.timelineStart;
            const overlapDuration = segEnd - overlapStart;
            if (overlapDuration > 0 && project.currentTime >= overlapStart) {
              const progress = (project.currentTime - overlapStart) / overlapDuration;
              const curve = seg.transitionOut?.audioCurve || 'linear';
              const { outgoing } = crossfadeVolumes(progress, curve);
              audioVolume *= outgoing;
              outgoingCrossfade = true;
            }
          }

          if (audioOverlapPrev) {
            // THIS CLIP IS THE INCOMING (RIGHT) — volume fades 0→1 over overlap
            const predEnd = audioOverlapPrev.timelineStart + (audioOverlapPrev.endTime - audioOverlapPrev.startTime);
            const overlapStart = seg.timelineStart;
            const overlapDuration = predEnd - overlapStart;
            if (overlapDuration > 0 && project.currentTime < predEnd) {
              const progress = (project.currentTime - overlapStart) / overlapDuration;
              const curve = audioOverlapPrev.transitionOut?.audioCurve || 'linear';
              const { incoming } = crossfadeVolumes(progress, curve);
              audioVolume *= incoming;
              incomingCrossfade = true;
            }
          }

          // Solo fades (transitionIn/Out) at non-overlapping edges
          if (!incomingCrossfade && seg.transitionIn && relTime < seg.transitionIn.duration) {
            const progress = Math.max(0, Math.min(1, relTime / seg.transitionIn.duration));
            audioVolume *= progress;
          }
          if (!outgoingCrossfade && seg.transitionOut && relTime > (duration - seg.transitionOut.duration)) {
            const remaining = duration - relTime;
            const progress = Math.max(0, Math.min(1, remaining / seg.transitionOut.duration));
            audioVolume *= progress;
          }

          // Micro-fades at edges (always apply for click prevention)
          const AUDIO_FADE_SEC = 0.03;
          const edgeFadeIn = tightSameMediaCutBefore(seg) ? 0.005 : AUDIO_FADE_SEC;
          const edgeFadeOut = tightSameMediaCutAfter(seg) ? 0.005 : AUDIO_FADE_SEC;
          if (relTime < edgeFadeIn) audioVolume *= relTime / edgeFadeIn;
          if (relTime > duration - edgeFadeOut) audioVolume *= Math.max(0, (duration - relTime) / edgeFadeOut);

          if (previewAudioHandledMediaIdsRef.current.has(seg.mediaId)) {
            setSegmentVolume(videoEl, seg.id, 0);
          } else {
            setSegmentVolume(videoEl, seg.id, Math.max(0, audioVolume));
          }
          return; // Skip all visual transition logic
        }

        // --- VIDEO SEGMENT with unlinked audio: mute the video element ---
        if (seg.audioLinked === false && seg.type !== 'audio') {
          // Audio is on the separate audio segment, mute this video
          // (the audio segment handles its own volume above)
        }

        // --- Transition Logic ---
        let opacity = 1;
        let overlayOpacity = 0;
        let overlayColor = 'white';
        let videoBlendMode = 'normal';
        let overlayBlendMode = 'normal';
        let segUsedCanvas = false;

        const relTime = project.currentTime - seg.timelineStart;
        const segEnd = seg.timelineStart + duration;
        const activeVideoReady =
          seg.type === 'blank' ||
          (
            videoEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
            videoEl.videoWidth > 0 &&
            !videoEl.seeking
          );
        // Match the predecessor-hold window (1.0s, see holdFinishedFrame) so the
        // incoming clip stays hidden and the previous frame stays held for the whole
        // seek — a mismatched shorter window would unhide a still-seeking (black)
        // clip on top of the held frame.
        const holdPredecessor = renderedSegments.find(s =>
          s.id !== seg.id &&
          s.type !== 'audio' &&
          s.type !== 'blank' &&
          (s.track || 0) === (seg.track || 0) &&
          s.timelineStart + (s.endTime - s.startTime) <= project.currentTime &&
          project.currentTime - (s.timelineStart + (s.endTime - s.startTime)) < 1.0
        );
        const suppressActiveVideoUntilReady =
          seg.type !== 'audio' &&
          seg.type !== 'blank' &&
          relTime < 1.0 &&
          !activeVideoReady &&
          !!holdPredecessor;

        // Determine active transition — overlap-aware
        // KEY PRINCIPLE: Only the OUTGOING (left) clip drives cross-transitions.
        // It renders ON TOP and the transition reveals the incoming clip below.
        // The incoming clip just renders at full opacity underneath — no transition processing.
        // When clips overlap with NO explicit transition, a default crossfade is applied.
        let activeTransition: Transition | null = null;
        let activeProgress = 0;
        let isIntro = true;
        let overlapNeighborEl: HTMLVideoElement | null = null;
        let isCrossTransitionDriver = false;

        // Find ANY overlapping neighbor AFTER this clip on same track (this clip would be outgoing)
        const overlapNeighborOut = project.segments.find(s =>
          s.id !== seg.id && s.type !== 'audio' && s.type !== 'blank' &&
          s.track === seg.track &&
          s.timelineStart > seg.timelineStart && s.timelineStart < segEnd
        ) || null;

        // Check if this clip is the INCOMING clip in an overlap (a previous clip overlaps us)
        const overlappingPredecessor = project.segments.find(s =>
          s.id !== seg.id && s.type !== 'audio' && s.type !== 'blank' &&
          s.track === seg.track &&
          s.timelineStart < seg.timelineStart &&
          (s.timelineStart + (s.endTime - s.startTime)) > seg.timelineStart
        );
        // The incoming clip is passive if the predecessor is driving the cross-transition
        const isIncomingInCrossTransition = !!overlappingPredecessor;

        if (overlapNeighborOut) {
          // THIS CLIP IS THE OUTGOING (LEFT) CLIP — it drives the cross-transition
          const overlapStart = overlapNeighborOut.timelineStart;
          const overlapEnd = segEnd;
          const overlapDuration = overlapEnd - overlapStart;
          if (overlapDuration > 0 && project.currentTime >= overlapStart) {
            const overlapProgress = (project.currentTime - overlapStart) / overlapDuration;
            // Use explicit transition if set, otherwise default to a crossfade
            activeTransition = seg.transitionOut || { type: 'CROSSFADE' as any, duration: overlapDuration };
            // Progress 0→1 where 0 = outgoing fully visible, 1 = incoming fully revealed
            activeProgress = Math.max(0, Math.min(1, overlapProgress));
            isIntro = false;
            isCrossTransitionDriver = true;
            overlapNeighborEl = videoRefs.current.get(overlapNeighborOut.id) || null;
          }
        } else if (isIncomingInCrossTransition) {
          // THIS CLIP IS THE INCOMING (RIGHT) CLIP — skip transition, just render at full opacity
          // The outgoing clip handles the cross-transition.
          // Z-index is handled by segmentZIndices in the JSX render.
          // No active transition — render at full opacity
        } else if (seg.transitionIn && relTime < seg.transitionIn.duration) {
          // SOLO TRANSITION IN (no overlap — fade from black)
          activeTransition = seg.transitionIn;
          activeProgress = Math.max(0, Math.min(1, relTime / seg.transitionIn.duration));
          isIntro = true;
        } else if (seg.transitionOut && relTime > (duration - seg.transitionOut.duration)) {
          // SOLO TRANSITION OUT (no overlap — fade to black)
          const remaining = duration - relTime;
          activeTransition = seg.transitionOut;
          activeProgress = Math.max(0, Math.min(1, remaining / seg.transitionOut.duration));
          isIntro = false;
        }

        // Z-index for cross-transitions is handled by segmentZIndices in the JSX render
        // (dynamic DOM manipulation was unreliable — React re-renders would overwrite it)

        if (activeTransition) {
          const type = activeTransition.type;
          // Simple DOM-based transitions: fades, dips, dissolves
          const isSimpleDom = type === 'FADE' || type === 'CROSSFADE' || type === 'NONE'
            || type === 'DIP_TO_BLACK' || type === 'DIP_TO_WHITE'
            || type === 'FADE_BLACK' || type === 'FADE_WHITE'
            || type.startsWith('DISSOLVE_');

          if (isSimpleDom) {
            if (type === 'DIP_TO_BLACK' || type === 'DIP_TO_WHITE' || type === 'FADE_BLACK' || type === 'FADE_WHITE') {
              const color = activeTransition.color || (type.includes('BLACK') ? '#000000' : '#ffffff');
              overlayColor = color;
              if (isCrossTransitionDriver) {
                // Cross-transition: dip overlay appears then disappears across the overlap
                overlayOpacity = 1 - Math.abs(activeProgress * 2 - 1);
                // Outgoing clip stays visible, incoming clip shows through overlay
              } else {
                overlayOpacity = 1 - Math.abs(activeProgress * 2 - 1);
              }
              overlayBlendMode = activeTransition.blendMode || 'normal';
            } else if (type === 'FADE' || type === 'CROSSFADE') {
              if (isCrossTransitionDriver) {
                // Outgoing clip on top: fade from 1→0, revealing incoming clip below
                opacity = 1 - activeProgress;
              } else {
                // Solo transition
                opacity = activeProgress;
              }
            } else if (type.startsWith('DISSOLVE_')) {
              if (isCrossTransitionDriver) {
                opacity = 1 - activeProgress;
              } else {
                opacity = activeProgress;
              }
              videoBlendMode = activeTransition.blendMode || 'screen';
            }
          } else {
            // Complex transition — render on canvas
            const tCanvas = transitionCanvasRef.current;
            const vw = videoEl.videoWidth;
            const vh = videoEl.videoHeight;
            const cw = viewportContainerRef.current?.clientWidth || 0;
            const ch = viewportContainerRef.current?.clientHeight || 0;
            if (tCanvas && videoEl.readyState >= 2 && vw > 0 && vh > 0 && cw > 0 && ch > 0) {
              const ctx = tCanvas.getContext('2d');
              if (ctx) {
                canvasUsed = true;
                segUsedCanvas = true;

                if (tCanvas.width !== cw || tCanvas.height !== ch) {
                  tCanvas.width = cw;
                  tCanvas.height = ch;
                }

                // Helper: capture a video element frame to an offscreen canvas
                // Letterbox areas are left transparent so V1 shows through beneath B-roll
                const captureFrame = (el: HTMLVideoElement) => {
                  const fc = document.createElement('canvas');
                  fc.width = cw; fc.height = ch;
                  const fctx = fc.getContext('2d')!;
                  const evw = el.videoWidth, evh = el.videoHeight;
                  if (evw === 0 || evh === 0) return fc;
                  const ear = evw / evh, car = cw / ch;
                  let dw: number, dh: number, dx: number, dy: number;
                  if (car > ear) { dh = ch; dw = ch * ear; dx = (cw - dw) / 2; dy = 0; }
                  else { dw = cw; dh = cw / ear; dx = 0; dy = (ch - dh) / 2; }
                  fctx.drawImage(el, dx, dy, dw, dh);
                  return fc;
                };

                const thisFrame = captureFrame(videoEl);
                // Capture neighbor frame for cross-transitions
                const neighborFrame = overlapNeighborEl && overlapNeighborEl.readyState >= 2
                  ? captureFrame(overlapNeighborEl) : null;

                // For B-roll solo transitions, capture the current V1 frame to use as the
                // background instead of black, so wipe/shape effects show correctly over V1
                const isBRollSegment = seg.track > 0 && seg.audioLinked === false && seg.type !== 'audio';
                let v1BackgroundFrame: HTMLCanvasElement | null = null;
                if (isBRollSegment && !isCrossTransitionDriver) {
                  const v1Seg = project.segments.find(s =>
                    s.track === 0 &&
                    project.currentTime >= s.timelineStart &&
                    project.currentTime < s.timelineStart + (s.endTime - s.startTime)
                  );
                  if (v1Seg) {
                    const v1El = videoRefs.current.get(v1Seg.id);
                    if (v1El && v1El.readyState >= 2) {
                      v1BackgroundFrame = captureFrame(v1El);
                    }
                  }
                }

                tCanvas.style.display = 'block';
                tCanvas.style.zIndex = '50';

                if (isCrossTransitionDriver) {
                  // CROSS-TRANSITION: this clip is outgoing (on top)
                  // outFrame = this clip (going away), inFrame = neighbor (being revealed)
                  // progress 0→1: outgoing disappears, incoming appears
                  renderTransitionCanvas({
                    ctx,
                    width: cw,
                    height: ch,
                    outFrame: thisFrame,
                    inFrame: neighborFrame,
                    progress: activeProgress,
                    transition: activeTransition,
                  });
                } else {
                  // SOLO TRANSITION: for B-roll use V1 as background so effects show
                  // correctly; for V1 segments use null (fade from/to black)
                  renderTransitionCanvas({
                    ctx,
                    width: cw,
                    height: ch,
                    outFrame: isIntro ? v1BackgroundFrame : thisFrame,
                    inFrame: isIntro ? thisFrame : v1BackgroundFrame,
                    progress: activeProgress,
                    transition: activeTransition,
                  });
                }

                // Hide both video elements — canvas shows the composited result
                videoEl.style.opacity = '0';
                if (overlapNeighborEl) overlapNeighborEl.style.opacity = '0';
              }
            }
          }
        }

        // Apply DOM-based video styles (only when canvas isn't handling this segment's transition)
        if (!segUsedCanvas) {
          videoEl.style.opacity = suppressActiveVideoUntilReady ? '0' : opacity.toString();
          videoEl.style.visibility = suppressActiveVideoUntilReady ? 'hidden' : 'visible';
          videoEl.style.mixBlendMode = videoBlendMode;
        }

        if (overlayEl) {
          overlayEl.style.opacity = overlayOpacity.toString();
          overlayEl.style.backgroundColor = overlayColor;
          overlayEl.style.mixBlendMode = overlayBlendMode;
        }

        // --- Audio: keyframed volume + transition crossfade + micro-fade ---
        const clipTime = project.currentTime - seg.timelineStart;
        const clipTransform = getInterpolatedTransform(seg.keyframes, clipTime);
        let audioVolume = clipTransform.volume; // from keyframes, defaults to 1.0

        // Audio crossfade during visual transitions (intro: 0→1, outro: 1→0)
        if (activeTransition && activeTransition.type !== 'NONE') {
          audioVolume *= activeProgress;
        }

        // Micro-fades at segment edges to prevent clicks. Tight same-source cuts
        // get a much shorter fade so words do not dip at every silence/breath cut.
        const AUDIO_FADE_SEC = 0.03;
        const edgeFadeIn = tightSameMediaCutBefore(seg) ? 0.005 : AUDIO_FADE_SEC;
        const edgeFadeOut = tightSameMediaCutAfter(seg) ? 0.005 : AUDIO_FADE_SEC;
        if (relTime < edgeFadeIn) {
          audioVolume *= relTime / edgeFadeIn;
        }
        if (relTime > duration - edgeFadeOut) {
          audioVolume *= Math.max(0, (duration - relTime) / edgeFadeOut);
        }
        // If audio is unlinked, mute the video element (audio plays from separate audio segment)
        if (seg.audioLinked === false) {
          setSegmentVolume(videoEl, seg.id, 0);
        } else if (previewAudioHandledMediaIdsRef.current.has(seg.mediaId)) {
          setSegmentVolume(videoEl, seg.id, 0);
        } else {
          setSegmentVolume(videoEl, seg.id, Math.max(0, audioVolume));
        }
      }
    });

    // Hide transition canvas if no segment needed it this frame
    const tCanvas = transitionCanvasRef.current;
    if (tCanvas && !canvasUsed) {
      tCanvas.style.display = 'none';
    }

    // --- Sure-fire anti-black bridge ---
    // Keep a hidden snapshot of the topmost active clip's CURRENT good frame. The
    // moment that clip's <video> stops painting (mid-seek/decode at a cut, or a
    // scrub seek), reveal the snapshot instead of letting the viewport flash black.
    // A bitmap is instantly available and can't "un-paint", so this is deterministic.
    const bridge = bridgeCanvasRef.current;
    // Only bridge during PLAYBACK. When paused/scrubbing, the live video must show
    // each sought frame — freezing a snapshot would make scrubbing show a still.
    // Beta engine doesn't need the bridge (continuous playback, minimal seeks).
    if (bridge && !canvasUsed && project.isPlaying && !betaMode) {
      let act: Segment | null = null;
      let actZ = -Infinity;
      for (const s of renderedSegments) {
        if (s.type === 'audio' || s.type === 'blank') continue;
        const end = s.timelineStart + (s.endTime - s.startTime);
        if (project.currentTime < s.timelineStart || project.currentTime >= end) continue;
        const z = segmentZIndices.get(s.id) ?? (s.track || 0) * 10;
        if (z >= actZ) { actZ = z; act = s; }
      }
      const actEl = act ? videoRefs.current.get(act.id) : null;
      const painting = !!actEl &&
        actEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        actEl.videoWidth > 0 &&
        !actEl.seeking;
      const W = Math.max(1, Math.round(safeZone.w));
      const H = Math.max(1, Math.round(safeZone.h));
      if (painting && actEl) {
        // Refresh the snapshot with the current good frame, but keep it hidden so
        // the live (full-rate, styled) video shows.
        if (bridge.width !== W) bridge.width = W;
        if (bridge.height !== H) bridge.height = H;
        const bctx = bridge.getContext('2d');
        if (bctx) {
          const sc = Math.max(W / actEl.videoWidth, H / actEl.videoHeight);
          const dw = actEl.videoWidth * sc;
          const dh = actEl.videoHeight * sc;
          try { bctx.drawImage(actEl, (W - dw) / 2, (H - dh) / 2, dw, dh); bridge.dataset.has = '1'; } catch { /* tainted/none */ }
        }
        if (bridge.style.display !== 'none') bridge.style.display = 'none';
      } else if (act && bridge.dataset.has === '1') {
        // Gap: the active clip isn't painting — reveal the last good frame.
        if (bridge.style.display !== 'block') bridge.style.display = 'block';
      } else if (bridge.style.display !== 'none') {
        bridge.style.display = 'none';
      }
    } else if (bridge && bridge.style.display !== 'none') {
      bridge.style.display = 'none';
    }
  }, [project.currentTime, renderedSegments, project.isPlaying, project.library]);

  // ─── Single-source playback engine (beta) ──────────────────────────────────
  // One <video> per source media. Plays continuously; only seeks at gaps between
  // same-source clips, so consecutive cuts of one sermon play smoothly with no
  // per-clip element churn. Native element audio (synced, full quality). Subtitles
  // and titles render in their own DOM layer (unaffected). Cross-source crossfades
  // use opacity on the two media elements. (Per-clip color/masks/B-roll come later.)
  useLayoutEffect(() => {
    if (!smoothPlaybackRef.current) return;
    const SEEK_JUMP = 0.34; // only seek when the source time jumps more than this

    for (const { mediaId, active, media } of renderedMedia) {
      const el = mediaVideoRefs.current.get(mediaId);
      if (!el || !media || media.isImage) continue;

      // Keep src in sync without needless reloads.
      if (el.dataset.vibecutMediaUrl !== media.url) {
        el.dataset.vibecutMediaUrl = media.url;
        el.src = media.url;
        el.load();
      }
      el.preload = 'auto';

      if (!active) {
        // Not on screen right now — pause and hide, but keep it loaded for a fast
        // re-entry. Do NOT seek (avoids churn).
        if (!el.paused) el.pause();
        el.style.opacity = '0';
        el.muted = true;
        continue;
      }

      // Expose the active element to the playback clock (engine slaves to it via
      // videoRefs.get(activeSeg.id)) and to histogram/tracker lookups.
      videoRefs.current.set(active.id, el);

      const sourceTime = active.startTime + (project.currentTime - active.timelineStart);

      // Crossfade opacity: if another clip overlaps this one, fade by overlap progress.
      let opacity = 1;
      const segEnd = active.timelineStart + (active.endTime - active.startTime);
      if (active.transitionIn && project.currentTime - active.timelineStart < active.transitionIn.duration) {
        opacity = Math.max(0, Math.min(1, (project.currentTime - active.timelineStart) / active.transitionIn.duration));
      }
      if (active.transitionOut && segEnd - project.currentTime < active.transitionOut.duration) {
        opacity = Math.min(opacity, Math.max(0, (segEnd - project.currentTime) / active.transitionOut.duration));
      }
      el.style.opacity = String(opacity);
      el.style.visibility = 'visible';

      if (project.isPlaying) {
        if (el.paused) el.play().catch(() => {});
        // Seek ONLY on a real jump. Contiguous same-source cuts (gap≈0) keep playing
        // with no seek — this is the whole point of the single-source engine.
        if (Math.abs(el.currentTime - sourceTime) > SEEK_JUMP) {
          el.currentTime = sourceTime;
        }
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - sourceTime) > 0.02) el.currentTime = sourceTime;
      }

      // Native audio (synced, full quality).
      const vol = Math.max(0, getInterpolatedTransform(active.keyframes, project.currentTime - active.timelineStart).volume ?? 1);
      el.muted = vol <= 0 || active.audioLinked === false;
      el.volume = Math.min(1, vol);
    }
  }, [project.currentTime, renderedMedia, project.isPlaying, smoothPlayback]);

  // Clean up refs
  useEffect(() => {
    const currentIds = new Set(renderedSegments.map(s => s.id));
    for (const [id, videoEl] of videoRefs.current) {
      if (!currentIds.has(id)) {
        try { videoEl.pause(); } catch { /* ok */ }
        videoRefs.current.delete(id);
      }
    }
    for (const [id] of overlayRefs.current) {
      if (!currentIds.has(id)) overlayRefs.current.delete(id);
    }
  }, [renderedSegments]);

  // Keyboard Listeners — driven by the user-configurable hotkeys system (utils/hotkeys.ts)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      // Load bindings fresh each event so Settings changes take effect immediately
      const bindings = getAllBindings(loadHotkeyOverrides());

      // Undo/Redo (fixed — not rebindable)
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
          return;
        }
        if (e.key === 'y' || (e.key === 'z' && e.shiftKey)) {
          e.preventDefault();
          handleRedo();
          return;
        }
      }

      // Play / Pause
      if (matchesBinding(e, bindings['play-pause'])) {
        e.preventDefault();
        setProject(p => ({ ...p, isPlaying: !p.isPlaying }));
        return;
      }

      // Rewind 5s
      if (matchesBinding(e, bindings['rewind'])) {
        e.preventDefault();
        setProject(p => ({ ...p, isPlaying: false, currentTime: Math.max(0, p.currentTime - 5) }));
        return;
      }

      // Skip Forward 5s
      if (matchesBinding(e, bindings['forward'])) {
        e.preventDefault();
        setProject(p => ({ ...p, isPlaying: false, currentTime: p.currentTime + 5 }));
        return;
      }

      // Don't intercept Delete/Backspace when graph editor has focus — it handles its own keyframe deletion
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const inGraphEditor = document.activeElement?.closest('[data-graph-editor]');
        if (inGraphEditor) return;
      }

      // Delete selected clip / subtitle / graphic layer (leaves a gap)
      if (matchesBinding(e, bindings['delete-selected'])) {
        if (selectedGraphicLayerId) {
          setProject(p => ({ ...p, graphicLayers: (p.graphicLayers ?? []).filter(g => g.id !== selectedGraphicLayerId) }));
          setSelectedGraphicLayerId(null);
        } else if (selectedMaskId) {
          const mask = (project.maskLayers || []).find(m => m.id === selectedMaskId);
          if (mask) {
            pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
            const selectedVertices = new Set(selectedMaskVertexIds);
            const remainingVertices = mask.vertices.filter(vertex => !selectedVertices.has(vertex.id));
            if (selectedVertices.size > 0 && remainingVertices.length >= 3) {
              setProject(p => ({
                ...p,
                maskLayers: (p.maskLayers || []).map(m => m.id === mask.id ? { ...m, vertices: remainingVertices } : m),
              }));
              setSelectedMaskVertexIds([]);
            } else if (selectedVertices.size === 0) {
              setProject(p => ({ ...p, maskLayers: (p.maskLayers || []).filter(m => m.id !== mask.id) }));
              setSelectedMaskId(null);
              setSelectedMaskVertexIds([]);
            }
          }
        } else if (selectedSegmentIds.length > 0) {
          performDelete(selectedSegmentIds, false);
        } else if (selectedDialogue) {
          handleDeleteDialogue(selectedDialogue.mediaId, selectedDialogue.index);
        }
      }

      // Ripple delete — closes gap after deletion (Mac "Delete" key = Backspace)
      if (matchesBinding(e, bindings['ripple-delete'])) {
        if (selectedGraphicLayerId) {
          setProject(p => ({ ...p, graphicLayers: (p.graphicLayers ?? []).filter(g => g.id !== selectedGraphicLayerId) }));
          setSelectedGraphicLayerId(null);
        } else if (selectedMaskId) {
          const mask = (project.maskLayers || []).find(m => m.id === selectedMaskId);
          if (mask) {
            pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
            const selectedVertices = new Set(selectedMaskVertexIds);
            const remainingVertices = mask.vertices.filter(vertex => !selectedVertices.has(vertex.id));
            if (selectedVertices.size > 0 && remainingVertices.length >= 3) {
              setProject(p => ({
                ...p,
                maskLayers: (p.maskLayers || []).map(m => m.id === mask.id ? { ...m, vertices: remainingVertices } : m),
              }));
              setSelectedMaskVertexIds([]);
            } else if (selectedVertices.size === 0) {
              setProject(p => ({ ...p, maskLayers: (p.maskLayers || []).filter(m => m.id !== mask.id) }));
              setSelectedMaskId(null);
              setSelectedMaskVertexIds([]);
            }
          }
        } else if (selectedSegmentIds.length > 0) {
          performDelete(selectedSegmentIds, true);
        } else if (selectedDialogue) {
          handleDeleteDialogue(selectedDialogue.mediaId, selectedDialogue.index);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [project.maskLayers, selectedDialogue, selectedGraphicLayerId, selectedMaskId, selectedMaskVertexIds, selectedSegmentIds, undoStack, redoStack]);

  // Viewport size — track outer wrapper size via ResizeObserver so overlays stay centered when panels resize
  useEffect(() => {
    const outer = viewportOuterRef.current;
    if (!outer) {
      setViewportSize({ width: 0, height: 0 });
      return;
    }

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setViewportSize(prev => (prev.width === Math.round(width) && prev.height === Math.round(height)) ? prev : { width: Math.round(width), height: Math.round(height) });
        }
      }
    });
    ro.observe(outer);

    // Initial measurement
    setViewportSize({ width: outer.clientWidth, height: outer.clientHeight });

    return () => ro.disconnect();
  }, [activePage]); // Re-run when page changes

  // Reset to auto-fit when aspect ratio changes
  useEffect(() => { userHasZoomedRef.current = false; }, [viewportSettings.previewAspectRatio]);

  // Auto-fit canvas to viewport whenever size changes — until the user manually zooms/pans.
  // Portrait: snap to height. Landscape: fit to screen.
  // Uses actual rendered container size (getBoundingClientRect) to avoid ResizeObserver timing skew.
  useEffect(() => {
    if (userHasZoomedRef.current || safeZone.w <= 0 || safeZone.h <= 0) return;
    const rect = viewportContainerRef.current?.getBoundingClientRect();
    const cw = rect?.width ?? viewportSize.width;
    const ch = rect?.height ?? viewportSize.height;
    if (cw <= 0 || ch <= 0) return;
    const fitZoom = ch / safeZone.h;
    setCanvasZoom(fitZoom);
    setCanvasPan({ x: 0, y: 0 });
  }, [safeZone, viewportSize]);

  // Push an undo action onto the stack
  const pushUndo = (action: UndoAction) => {
    setUndoStack(prev => [...prev.slice(-49), action]);
    setRedoStack([]);
  };

  // Handler for updating segment keyframes (with undo support)
  const handleUpdateKeyframes = (segmentId: string, keyframes: ClipKeyframe[], skipUndo = false) => {
    if (segmentId === 'global') {
      if (!skipUndo) {
        pushUndo({ type: 'keyframes', segmentId: 'global', keyframes: globalKeyframes });
      }
      setGlobalKeyframes(keyframes);
      return;
    }

    if (!skipUndo) {
      const currentSegment = project.segments.find(s => s.id === segmentId);
      if (currentSegment) {
        pushUndo({ type: 'keyframes', segmentId, keyframes: currentSegment.keyframes || [] });
      }
    }

    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId ? { ...s, keyframes } : s
      )
    }));
  };

  const hasTranslateChannel = (kf: ClipKeyframe) =>
    !!kf.keyframeConfig?.translateX ||
    !!kf.keyframeConfig?.translateY ||
    Math.abs(kf.translateX ?? 0) > 0.0001 ||
    Math.abs(kf.translateY ?? 0) > 0.0001;

  const keyframeChannelValue = (kf: ClipKeyframe, channel: 'translateX' | 'translateY') =>
    channel === 'translateX' ? (kf.translateX ?? 0) : (kf.translateY ?? 0);

  const applyAutoTangentsToTranslateKeys = (keyframes: ClipKeyframe[], targetTimes: number[]) => {
    if (keyframes.length < 2 || targetTimes.length === 0) return keyframes;

    const sorted = [...keyframes].sort((a, b) => a.time - b.time);
    const targetTimeKeys = new Set(targetTimes.map(t => t.toFixed(3)));
    const indicesToSmooth = new Set<number>();

    sorted.forEach((kf, index) => {
      if (targetTimeKeys.has(kf.time.toFixed(3))) {
        indicesToSmooth.add(index);
        if (index > 0) indicesToSmooth.add(index - 1);
        if (index < sorted.length - 1) indicesToSmooth.add(index + 1);
      }
    });

    if (indicesToSmooth.size === 0) return sorted;

    const channels: Array<'translateX' | 'translateY'> = ['translateX', 'translateY'];
    for (const channel of channels) {
      for (const index of indicesToSmooth) {
        const kf = sorted[index];
        const prev = index > 0 ? sorted[index - 1] : null;
        const next = index < sorted.length - 1 ? sorted[index + 1] : null;
        const currentVal = keyframeChannelValue(kf, channel);
        let inTangent = { x: -0.3, y: 0 };
        let outTangent = { x: 0.3, y: 0 };

        if (prev && next) {
          const prevVal = keyframeChannelValue(prev, channel);
          const nextVal = keyframeChannelValue(next, channel);
          const dtPrev = Math.max(0.001, kf.time - prev.time);
          const dtNext = Math.max(0.001, next.time - kf.time);
          const slopePrev = (currentVal - prevVal) / dtPrev;
          const slopeNext = (nextVal - currentVal) / dtNext;

          if (slopePrev * slopeNext < 0) {
            inTangent = { x: -dtPrev * 0.33, y: 0 };
            outTangent = { x: dtNext * 0.33, y: 0 };
          } else {
            const avgSlope = (nextVal - prevVal) / Math.max(0.001, next.time - prev.time);
            inTangent = { x: -dtPrev * 0.33, y: -dtPrev * 0.33 * avgSlope };
            outTangent = { x: dtNext * 0.33, y: dtNext * 0.33 * avgSlope };
          }
        } else if (prev) {
          const prevVal = keyframeChannelValue(prev, channel);
          const dt = Math.max(0.001, kf.time - prev.time);
          const slope = (currentVal - prevVal) / dt;
          inTangent = { x: -dt * 0.33, y: -dt * 0.33 * slope };
          outTangent = { x: 0.33, y: 0 };
        } else if (next) {
          const nextVal = keyframeChannelValue(next, channel);
          const dt = Math.max(0.001, next.time - kf.time);
          const slope = (nextVal - currentVal) / dt;
          inTangent = { x: -0.33, y: 0 };
          outTangent = { x: dt * 0.33, y: dt * 0.33 * slope };
        }

        const config = sorted[index].keyframeConfig || {};
        const channelConfig = config[channel] || {};
        sorted[index] = {
          ...sorted[index],
          keyframeConfig: {
            ...config,
            [channel]: {
              ...channelConfig,
              inTangent,
              outTangent,
            },
          },
        };
      }
    }

    return sorted;
  };

  const stabilizeAutoCenterKeyframes = (keyframes: ClipKeyframe[]) => {
    const sorted = keyframes
      .filter(kf => Number.isFinite(kf.time) && Number.isFinite(kf.translateX) && Number.isFinite(kf.translateY))
      .map(kf => ({
        ...kf,
        translateX: Math.max(-45, Math.min(45, kf.translateX)),
        translateY: Math.max(-25, Math.min(25, kf.translateY)),
      }))
      .sort((a, b) => a.time - b.time);

    if (sorted.length <= 2) return sorted;

    const withoutSpikes = sorted.filter((kf, index) => {
      if (index === 0 || index === sorted.length - 1) return true;
      const prev = sorted[index - 1];
      const next = sorted[index + 1];
      const neighborGapX = Math.abs(prev.translateX - next.translateX);
      const neighborGapY = Math.abs(prev.translateY - next.translateY);
      const spikeX = Math.abs(kf.translateX - prev.translateX) > 8 && Math.abs(kf.translateX - next.translateX) > 8 && neighborGapX < 4;
      const spikeY = Math.abs(kf.translateY - prev.translateY) > 8 && Math.abs(kf.translateY - next.translateY) > 8 && neighborGapY < 4;
      return !spikeX && !spikeY;
    });

    if (withoutSpikes.length <= 2) return withoutSpikes;

    const MAX_PAN_PER_SECOND_X = 18;
    const MAX_PAN_PER_SECOND_Y = 10;
    const velocityLimited = withoutSpikes.map(kf => ({ ...kf }));
    for (let i = 1; i < velocityLimited.length; i++) {
      const prev = velocityLimited[i - 1];
      const curr = velocityLimited[i];
      const dt = Math.max(1 / REMOTION_FPS, curr.time - prev.time);
      const maxX = MAX_PAN_PER_SECOND_X * dt;
      const maxY = MAX_PAN_PER_SECOND_Y * dt;
      const dx = curr.translateX - prev.translateX;
      const dy = curr.translateY - prev.translateY;
      velocityLimited[i] = {
        ...curr,
        translateX: prev.translateX + Math.max(-maxX, Math.min(maxX, dx)),
        translateY: prev.translateY + Math.max(-maxY, Math.min(maxY, dy)),
      };
    }

    return velocityLimited.map((kf, index) => {
      if (index === 0 || index === velocityLimited.length - 1) return kf;
      const prev = velocityLimited[index - 1];
      const next = velocityLimited[index + 1];
      return {
        ...kf,
        translateX: (prev.translateX + kf.translateX * 2 + next.translateX) / 4,
        translateY: (prev.translateY + kf.translateY * 2 + next.translateY) / 4,
      };
    });
  };

  const replaceGlobalTranslateRange = (
    timelineKeyframes: ClipKeyframe[],
    replaceRange: { start: number; end: number },
    pushUndoSnapshot = true
  ): ClipKeyframe[] => {
    const SNAP = 0.01;
    const existingGlobal = globalKeyframesRef.current;
    if (pushUndoSnapshot) {
      pushUndo({ type: 'keyframes', segmentId: 'global', keyframes: existingGlobal.map(kf => ({ ...kf })) });
    }

    const keyframesToMerge = [...timelineKeyframes].sort((a, b) => a.time - b.time);
    let merged = existingGlobal.filter(kf =>
      kf.time < replaceRange.start - SNAP ||
      kf.time > replaceRange.end + SNAP ||
      !hasTranslateChannel(kf)
    );

    for (const incoming of keyframesToMerge) {
      const existingIdx = merged.findIndex(kf => Math.abs(kf.time - incoming.time) < SNAP);
      if (existingIdx >= 0) {
        merged[existingIdx] = markKeyedChannels({
          ...merged[existingIdx],
          time: incoming.time,
          translateX: incoming.translateX,
          translateY: incoming.translateY,
        }, ['translateX', 'translateY']);
      } else {
        const base = getInterpolatedTransform(existingGlobal, incoming.time);
        merged.push(markKeyedChannels({
          time: incoming.time,
          translateX: incoming.translateX,
          translateY: incoming.translateY,
          scale: base.scale,
          rotation: base.rotation,
          volume: base.volume,
          pivotX: base.pivotX,
          pivotY: base.pivotY,
        }, ['translateX', 'translateY']));
      }
    }

    merged = applyAutoTangentsToTranslateKeys(
      merged.sort((a, b) => a.time - b.time),
      keyframesToMerge.map(kf => kf.time)
    );
    globalKeyframesRef.current = merged;
    setGlobalKeyframes(merged);
    setTransformTarget('global');
    return merged;
  };

  const makeGlobalAutoCenterKeys = (seg: Segment, rawTrackingKeyframes: ClipKeyframe[]) => {
    const stableTracking = applyAutoTangentsToTranslateKeys(
      stabilizeAutoCenterKeyframes(rawTrackingKeyframes),
      rawTrackingKeyframes.map(kf => kf.time)
    );
    if (stableTracking.length === 0) return { stableTracking, globalKeys: [] as ClipKeyframe[] };

    const segDuration = seg.endTime - seg.startTime;
    const timelineStart = seg.timelineStart;
    const timelineEnd = timelineStart + segDuration;

    // All tracking output now lives ONLY on the global root transform — no per-clip
    // keyframes. Previously we wrote both (raw to clip + matching/continuity to global),
    // which fought each other and pulled the subject off-center. Per the user's
    // request: keep it simple — global keyframes only, shifted from clip-time to
    // timeline-time. Scan All can then smooth the full global curve across cuts.
    const globalKeys = stableTracking.map(kf => ({
      ...kf,
      time: Math.min(timelineEnd, timelineStart + kf.time),
    }));

    return { stableTracking, globalKeys };
  };

  const smoothJumpCutsInGlobalKeys = (
    inputKeys: ClipKeyframe[],
    scannedSegments: Segment[],
  ): ClipKeyframe[] => {
    if (inputKeys.length < 2 || scannedSegments.length < 2 || blendDurationFrames <= 0) {
      return inputKeys;
    }

    const SNAP = 0.002;
    const frame = 1 / REMOTION_FPS;
    const maxGap = 0.25;
    const bridgeSeconds = Math.max(4, blendDurationFrames) / REMOTION_FPS;
    const sourceKeys = [...inputKeys].sort((a, b) => a.time - b.time);
    let result = [...sourceKeys];
    const segs = [...scannedSegments].sort((a, b) => a.timelineStart - b.timelineStart);

    const makeTranslateKey = (time: number, translateX: number, translateY: number): ClipKeyframe => {
      const base = getInterpolatedTransform(globalKeyframesRef.current, time);
      return markKeyedChannels({
        time,
        translateX,
        translateY,
        scale: base.scale,
        rotation: base.rotation,
        volume: base.volume,
        pivotX: base.pivotX,
        pivotY: base.pivotY,
      }, ['translateX', 'translateY']);
    };

    for (let i = 0; i < segs.length - 1; i++) {
      const prev = segs[i];
      const next = segs[i + 1];
      const prevEnd = prev.timelineStart + (prev.endTime - prev.startTime);
      const nextStart = next.timelineStart;
      const gap = nextStart - prevEnd;

      if ((prev.track ?? 0) !== (next.track ?? 0)) continue;
      if (gap < -0.01 || gap > maxGap) continue;

      const cut = nextStart;
      const prevDuration = prev.endTime - prev.startTime;
      const nextDuration = next.endTime - next.startTime;
      const lead = Math.min(bridgeSeconds / 2, Math.max(frame, prevDuration * 0.45));
      const tail = Math.min(bridgeSeconds / 2, Math.max(frame, nextDuration * 0.45));
      const start = Math.max(prev.timelineStart, cut - lead);
      const end = Math.min(next.timelineStart + nextDuration, cut + tail);
      if (end - start < frame * 2) continue;

      const startTransform = getInterpolatedTransform(sourceKeys, start);
      const endTransform = getInterpolatedTransform(sourceKeys, end);
      const dx = endTransform.translateX - startTransform.translateX;
      const dy = endTransform.translateY - startTransform.translateY;
      if (Math.hypot(dx, dy) < 0.35) continue;

      result = result.filter(kf => kf.time < start - SNAP || kf.time > end + SNAP || !hasTranslateChannel(kf));

      const sampleCount = 5;
      for (let sample = 0; sample < sampleCount; sample++) {
        const t = sample / (sampleCount - 1);
        const eased = t * t * (3 - 2 * t);
        const time = start + (end - start) * t;
        result.push(makeTranslateKey(
          time,
          startTransform.translateX + dx * eased,
          startTransform.translateY + dy * eased,
        ));
      }
    }

    const deduped = new Map<string, ClipKeyframe>();
    for (const kf of result.sort((a, b) => a.time - b.time)) {
      deduped.set(kf.time.toFixed(3), kf);
    }
    const sorted = [...deduped.values()].sort((a, b) => a.time - b.time);
    return applyAutoTangentsToTranslateKeys(sorted, sorted.filter(hasTranslateChannel).map(kf => kf.time));
  };

  const applyAutoCenterLayers = (
    seg: Segment,
    rawTrackingKeyframes: ClipKeyframe[],
    options?: {
      pushUndoSnapshot?: boolean;
      clipKeyframeOverrides?: Map<string, ClipKeyframe[]>;
    }
  ) => {
    const { stableTracking, globalKeys } = makeGlobalAutoCenterKeys(seg, rawTrackingKeyframes);
    if (stableTracking.length === 0) return stableTracking;

    const segDuration = seg.endTime - seg.startTime;
    const timelineStart = seg.timelineStart;
    const timelineEnd = timelineStart + segDuration;

    if (options?.pushUndoSnapshot !== false) {
      pushUndo({ type: 'keyframes', segmentId: 'global', keyframes: globalKeyframesRef.current.map(kf => ({ ...kf })) });
    }

    // CLEAR any existing per-clip keyframes on this segment so they don't fight
    // with the global track. Old projects scanned under the two-layer system
    // get cleaned up automatically the next time you re-scan.
    if (seg.keyframes && seg.keyframes.length > 0) {
      setProject(prev => ({
        ...prev,
        segments: prev.segments.map(s => s.id === seg.id ? { ...s, keyframes: [] } : s),
      }));
    }
    options?.clipKeyframeOverrides?.set(seg.id, []);

    replaceGlobalTranslateRange(globalKeys, { start: timelineStart, end: timelineEnd }, false);
    setTransformTarget('global');
    return stableTracking;
  };

  // Handler for updating segment color correction (with debounced undo)
  const handleColorCorrectionChange = (segmentId: string, field: keyof ColorCorrection, value: number) => {
    // Capture undo snapshot on first change in a drag
    if (!ccUndoCaptured.current) {
      const seg = project.segments.find(s => s.id === segmentId);
      if (seg) {
        pushUndo({ type: 'colorCorrection', segmentId, colorCorrection: seg.colorCorrection ? { ...seg.colorCorrection } : undefined });
        ccUndoCaptured.current = true;
      }
    }
    if (ccUndoTimer.current) clearTimeout(ccUndoTimer.current);
    ccUndoTimer.current = setTimeout(() => { ccUndoCaptured.current = false; }, 500);

    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s => {
        if (s.id !== segmentId) return s;
        const cc = s.colorCorrection ?? { ...DEFAULT_COLOR_CORRECTION };
        return { ...s, colorCorrection: { ...cc, [field]: value } };
      })
    }));
  };

  const handleResetColorCorrection = (segmentId: string) => {
    const seg = project.segments.find(s => s.id === segmentId);
    if (seg) {
      pushUndo({ type: 'colorCorrection', segmentId, colorCorrection: seg.colorCorrection ? { ...seg.colorCorrection } : undefined });
    }
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId ? { ...s, colorCorrection: undefined } : s
      )
    }));
  };

  // Handler for updating full color grading (Phase 2 — WebGL pipeline)
  const handleColorGradingChange = (segmentId: string, grading: ColorGrading) => {
    if (!cgUndoCaptured.current) {
      const seg = project.segments.find(s => s.id === segmentId);
      if (seg) {
        pushUndo({ type: 'colorGrading', segmentId, colorGrading: seg.colorGrading ? { ...seg.colorGrading } : undefined });
        cgUndoCaptured.current = true;
      }
    }
    if (cgUndoTimer.current) clearTimeout(cgUndoTimer.current);
    cgUndoTimer.current = setTimeout(() => { cgUndoCaptured.current = false; }, 500);

    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId ? { ...s, colorGrading: grading } : s
      )
    }));
  };

  const handleResetColorGrading = (segmentId: string) => {
    const seg = project.segments.find(s => s.id === segmentId);
    if (seg) {
      pushUndo({ type: 'colorGrading', segmentId, colorGrading: seg.colorGrading ? { ...seg.colorGrading } : undefined });
    }
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId ? { ...s, colorGrading: undefined } : s
      )
    }));
    setMattePreviewing(false);
  };

  const handleSequenceColorCorrectionChange = (field: keyof ColorCorrection, value: number) => {
    if (!sequenceCcUndoCaptured.current) {
      pushUndo({
        type: 'sequenceColorCorrection',
        colorCorrection: project.sequenceColorCorrection ? { ...project.sequenceColorCorrection } : undefined,
      });
      sequenceCcUndoCaptured.current = true;
    }
    if (sequenceCcUndoTimer.current) clearTimeout(sequenceCcUndoTimer.current);
    sequenceCcUndoTimer.current = setTimeout(() => { sequenceCcUndoCaptured.current = false; }, 500);

    setProject(prev => {
      const cc = prev.sequenceColorCorrection ?? { ...DEFAULT_COLOR_CORRECTION };
      return { ...prev, sequenceColorCorrection: { ...cc, [field]: value } };
    });
  };

  const handleResetSequenceColorCorrection = () => {
    pushUndo({
      type: 'sequenceColorCorrection',
      colorCorrection: project.sequenceColorCorrection ? { ...project.sequenceColorCorrection } : undefined,
    });
    setProject(prev => ({ ...prev, sequenceColorCorrection: undefined }));
  };

  const handleUpdateSequenceColorKeyframes = (keyframes: ClipKeyframe[]) => {
    setProject(prev => ({ ...prev, sequenceColorKeyframes: keyframes }));
  };

  const handleAddSequenceColorKeyframe = () => {
    const t = project.currentTime;
    const current = sequenceColorAtTime(
      project.sequenceColorCorrection,
      project.sequenceColorKeyframes,
      t
    ) ?? DEFAULT_COLOR_CORRECTION;
    const existing = project.sequenceColorKeyframes || [];
    pushUndo({ type: 'sequenceColorKeyframes', keyframes: existing.map(kf => ({ ...kf, values: { ...(kf.values ?? {}) } })) });

    const existingIdx = existing.findIndex(kf => Math.abs(kf.time - t) < 0.01);
    const keyframeConfig = SEQUENCE_COLOR_CHANNELS.reduce((config, channel) => ({
      ...config,
      [channel.id]: existingIdx >= 0 && existing[existingIdx].keyframeConfig?.[channel.id]
        ? existing[existingIdx].keyframeConfig![channel.id]
        : { inTangent: { x: -0.3, y: 0 }, outTangent: { x: 0.3, y: 0 } },
    }), {} as NonNullable<ClipKeyframe['keyframeConfig']>);
    const nextKf: ClipKeyframe = {
      ...(existingIdx >= 0 ? existing[existingIdx] : { translateX: 0, translateY: 0, scale: 1, rotation: 0 }),
      time: t,
      values: colorCorrectionToKeyframeValues(current),
      keyframeConfig,
    };
    const next = existingIdx >= 0
      ? existing.map((kf, i) => i === existingIdx ? nextKf : kf)
      : [...existing, nextKf].sort((a, b) => a.time - b.time);
    setProject(prev => ({ ...prev, sequenceColorKeyframes: next }));
    setTransformTarget('sequence_color');
    setActiveBottomTab('graph');
  };

  const handleOpenSequenceColorGraph = () => {
    setTransformTarget('sequence_color');
    setActiveBottomTab('graph');
  };

  const selectedMask = useMemo(
    () => (project.maskLayers || []).find(mask => mask.id === selectedMaskId) || null,
    [project.maskLayers, selectedMaskId]
  );

  const maskPanelSegment = useMemo(
    () => primarySelectedSegment || (selectedMask ? project.segments.find(seg => seg.id === selectedMask.segmentId) || null : null),
    [primarySelectedSegment, project.segments, selectedMask]
  );

  const selectedSegmentMasks = useMemo(
    () => maskPanelSegment ? (project.maskLayers || []).filter(mask => mask.segmentId === maskPanelSegment.id) : [],
    [project.maskLayers, maskPanelSegment]
  );

  const viewportEditableMasks = useMemo(() => {
    const segmentIds = new Set<string>();
    activeSegments.forEach(seg => { if (seg.type !== 'audio') segmentIds.add(seg.id); });
    selectedSegmentIds.forEach(id => segmentIds.add(id));
    if (selectedMask?.segmentId) segmentIds.add(selectedMask.segmentId);
    return (project.maskLayers || []).filter(mask => segmentIds.has(mask.segmentId) && mask.vertices.length >= 3);
  }, [activeSegments, project.maskLayers, selectedMask?.segmentId, selectedSegmentIds]);

  useEffect(() => {
    setSelectedMaskVertexIds(prev => {
      if (!selectedMask) return prev.length ? [] : prev;
      const validVertexIds = new Set(selectedMask.vertices.map(vertex => vertex.id));
      const next = prev.filter(id => validVertexIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [selectedMask?.id, selectedMask?.vertices.length]);

  const updateMaskLayer = (maskId: string, patch: Partial<SplineMaskLayer>) => {
    setProject(prev => ({
      ...prev,
      maskLayers: (prev.maskLayers || []).map(mask => mask.id === maskId ? { ...mask, ...patch } : mask),
    }));
  };

  const selectMaskInViewport = (mask: SplineMaskLayer, vertexIds: string[] = []) => {
    setSelectedMaskId(mask.id);
    setSelectedMaskVertexIds(vertexIds);
    setTransformTarget(`mask_${mask.id}`);
    setSelectedSegmentIds([mask.segmentId]);
    setSelectedTransition(null);
    setSelectedDialogues([]);
    setIsTitleSelected(false);
    setSelectedGraphicLayerId(null);
    setMaskPenActive(false);
    setMaskDrawingSegmentId(null);
    setMaskDraftPoints([]);
    setMaskInsertVertexMode(false);
    setActiveLeftTab('mask');
  };

  const maskEditVertexIds = (mask: SplineMaskLayer) => {
    const selected = selectedMaskId === mask.id ? selectedMaskVertexIds.filter(id => mask.vertices.some(v => v.id === id)) : [];
    return selected.length > 0 ? selected : mask.vertices.map(vertex => vertex.id);
  };

  const updateMaskVerticesWithUndo = (maskId: string, updater: (vertices: SplineMaskVertex[]) => SplineMaskVertex[]) => {
    pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
    setProject(prev => ({
      ...prev,
      maskLayers: (prev.maskLayers || []).map(mask =>
        mask.id === maskId ? { ...mask, vertices: updater(mask.vertices.map(vertex => ({ ...vertex }))) } : mask
      ),
    }));
  };

  const maskClipTime = (mask: SplineMaskLayer) => {
    const seg = project.segments.find(s => s.id === mask.segmentId);
    return seg ? Math.max(0, project.currentTime - seg.timelineStart) : project.currentTime;
  };

  const applyMaskHandleOperation = (mask: SplineMaskLayer, operation: 'smooth' | 'unify' | 'break' | 'flatten' | 'corner' | 'scale') => {
    if (operation === 'break') {
      setMaskHandleUnifiedDrag(false);
      return;
    }
    const editIds = new Set(maskEditVertexIds(mask));
    const transformVertices = (vertices: SplineMaskVertex[]) => {
      const smoothed = operation === 'smooth' ? smoothClosedMaskVertices(vertices) : vertices;
      return vertices.map((vertex, index) => {
        if (!editIds.has(vertex.id)) return vertex;
        if (operation === 'smooth') return { ...vertex, ...smoothed[index] };
        if (operation === 'flatten' || operation === 'corner') {
          return { ...vertex, handleInX: 0, handleInY: 0, handleOutX: 0, handleOutY: 0 };
        }
        if (operation === 'scale') {
          const scale = maskHandleScale / 100;
          return {
            ...vertex,
            handleInX: (vertex.handleInX ?? 0) * scale,
            handleInY: (vertex.handleInY ?? 0) * scale,
            handleOutX: (vertex.handleOutX ?? 0) * scale,
            handleOutY: (vertex.handleOutY ?? 0) * scale,
          };
        }
        if (operation === 'unify') {
          const outX = ((vertex.handleOutX ?? 0) - (vertex.handleInX ?? 0)) / 2;
          const outY = ((vertex.handleOutY ?? 0) - (vertex.handleInY ?? 0)) / 2;
          return { ...vertex, handleInX: -outX, handleInY: -outY, handleOutX: outX, handleOutY: outY };
        }
        return vertex;
      });
    };

    const clipTime = maskClipTime(mask);
    if (mask.keyframes?.length) {
      const displayMask = maskValueAtTime(mask, clipTime);
      const updatedMask = { ...displayMask, vertices: transformVertices(displayMask.vertices.map(vertex => ({ ...vertex }))) };
      pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
      updateMaskLayer(mask.id, {
        keyframes: upsertMaskKeyframeValues(mask, clipTime, maskToKeyframeValues(updatedMask)),
      });
      return;
    }

    updateMaskVerticesWithUndo(mask.id, transformVertices);
  };

  const insertMaskVertex = (mask: SplineMaskLayer, insertAt?: { segmentIndex: number; t: number }) => {
    if (mask.vertices.length < 2) return;
    const clipTime = maskClipTime(mask);
    const displayMask = maskValueAtTime(mask, clipTime);
    const selectedIds = selectedMaskId === mask.id ? selectedMaskVertexIds : [];
    const insertAfterId = selectedIds[0] || displayMask.vertices[displayMask.vertices.length - 1]?.id;
    const selectedInsertIndex = Math.max(0, displayMask.vertices.findIndex(vertex => vertex.id === insertAfterId));
    const insertIndex = insertAt?.segmentIndex ?? selectedInsertIndex;
    const nextIndex = (insertIndex + 1) % displayMask.vertices.length;
    const split = splitMaskCurveAt(displayMask.vertices[insertIndex], displayMask.vertices[nextIndex], insertAt?.t ?? 0.5);
    const nextVertices = displayMask.vertices.flatMap((vertex, index) => {
      if (index === insertIndex) return [split.prev, split.inserted];
      if (index === nextIndex) return [split.next];
      return [vertex];
    });

    pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
    setProject(prev => ({
      ...prev,
      maskLayers: (prev.maskLayers || []).map(layer => {
        if (layer.id !== mask.id) return layer;
        const updatedLayer = { ...layer, vertices: nextVertices.map(vertex => ({ ...vertex })) };
        if (layer.keyframes?.length) {
          return {
            ...updatedLayer,
            keyframes: upsertMaskKeyframeValues(updatedLayer, clipTime, maskToKeyframeValues({ ...updatedLayer, vertices: nextVertices })),
          };
        }
        return updatedLayer;
      }),
    }));
    setSelectedMaskId(mask.id);
    setSelectedMaskVertexIds([split.inserted.id]);
    setMaskInsertVertexMode(false);
  };

  const insertMaskVertexAtViewportPoint = (
    mask: SplineMaskLayer,
    e: React.MouseEvent<SVGPathElement>,
    displayMask: SplineMaskLayer
  ) => {
    const rect = safeZoneRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const point = {
      x: ((e.clientX - rect.left) / rect.width) * 100,
      y: ((e.clientY - rect.top) / rect.height) * 100,
    };
    const nearest = nearestMaskCurvePoint(displayMask, point);
    if (!nearest) return;
    insertMaskVertex(mask, nearest);
  };

  const removeSelectedMaskVertices = (mask: SplineMaskLayer) => {
    const selected = selectedMaskId === mask.id ? selectedMaskVertexIds.filter(id => mask.vertices.some(v => v.id === id)) : [];
    if (selected.length === 0 || mask.vertices.length - selected.length < 3) return;
    const selectedSet = new Set(selected);
    pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
    setProject(prev => ({
      ...prev,
      maskLayers: (prev.maskLayers || []).map(layer =>
        layer.id === mask.id
          ? { ...layer, vertices: layer.vertices.filter(vertex => !selectedSet.has(vertex.id)) }
          : layer
      ),
    }));
    setSelectedMaskVertexIds([]);
  };

  const createMaskLayer = (segment: Segment, vertices?: SplineMaskVertex[]) => {
    const existingCount = (project.maskLayers || []).filter(mask => mask.segmentId === segment.id).length;
    const mask: SplineMaskLayer = {
      id: makeId('mask'),
      segmentId: segment.id,
      name: `Mask ${existingCount + 1}`,
      enabled: true,
      closed: true,
      feather: 0,
      opacity: 100,
      vertices: vertices || [
        { id: makeId('v'), x: 25, y: 25 },
        { id: makeId('v'), x: 75, y: 25 },
        { id: makeId('v'), x: 75, y: 75 },
        { id: makeId('v'), x: 25, y: 75 },
      ],
      keyframes: [],
    };
    setProject(prev => ({ ...prev, maskLayers: [...(prev.maskLayers || []), mask] }));
    setSelectedMaskId(mask.id);
    setSelectedMaskVertexIds([]);
    setTransformTarget(`mask_${mask.id}`);
    setActiveBottomTab('graph');
    return mask;
  };

  const startMaskCurveTool = (segment?: Segment | null) => {
    const target = segment || primarySelectedSegment || renderedSegments.find(seg => seg.type !== 'audio');
    if (!target) {
      setActiveLeftTab('mask');
      setMaskPenActive(false);
      setMaskDrawingSegmentId(null);
      setMaskDraftPoints([]);
      return;
    }
    if (!selectedSegmentIds.includes(target.id)) {
      setSelectedSegmentIds([target.id]);
    }
    const nextActive = !(maskPenActive && maskDrawingSegmentId === target.id);
    setActiveLeftTab('mask');
    setMaskPenActive(nextActive);
    setMaskDrawingSegmentId(nextActive ? target.id : null);
    setMaskDraftPoints([]);
    setMaskInsertVertexMode(false);
    setSelectedMaskId(null);
    setSelectedMaskVertexIds([]);
  };

  const finishDraftMask = (segmentId = maskDrawingSegmentId, points = maskDraftPoints) => {
    const seg = project.segments.find(s => s.id === segmentId);
    if (!seg || points.length < 3) return;
    createMaskLayer(seg, smoothClosedMaskVertices(points));
    setMaskPenActive(false);
    setMaskDrawingSegmentId(null);
    setMaskDraftPoints([]);
  };

  const handleAddMaskKeyframe = (mask: SplineMaskLayer) => {
    const clipTime = maskClipTime(mask);
    const currentMask = maskValueAtTime(mask, clipTime);
    pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
    const next = upsertMaskKeyframeValues(mask, clipTime, maskToKeyframeValues(currentMask));
    updateMaskLayer(mask.id, { keyframes: next });
    setSelectedMaskId(mask.id);
    setSelectedMaskVertexIds([]);
    setTransformTarget(`mask_${mask.id}`);
    setActiveBottomTab('graph');
  };

  const handleOpenMaskGraph = (mask: SplineMaskLayer) => {
    setSelectedMaskId(mask.id);
    setSelectedMaskVertexIds([]);
    setTransformTarget(`mask_${mask.id}`);
    setActiveBottomTab('graph');
  };

  const handleMaskPathMouseDown = (
    e: React.MouseEvent<SVGPathElement>,
    mask: SplineMaskLayer,
    displayMask: SplineMaskLayer
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (maskInsertVertexMode) {
      insertMaskVertexAtViewportPoint(mask, e, displayMask);
      return;
    }
    selectMaskInViewport(mask, []);
  };

  const handleMaskVertexDoubleClick = (
    e: React.MouseEvent<SVGCircleElement>,
    mask: SplineMaskLayer,
    displayMask: SplineMaskLayer
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    selectMaskInViewport(mask, displayMask.vertices.map(vertex => vertex.id));
    setMaskVertexDrag(null);
  };

  const handleMaskVertexMouseDown = (
    e: React.MouseEvent<SVGCircleElement>,
    mask: SplineMaskLayer,
    displayMask: SplineMaskLayer,
    vertex: SplineMaskVertex,
    clipTime: number
  ) => {
    if (e.button !== 0) return;
    const rect = safeZoneRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.detail > 1) {
      selectMaskInViewport(mask, displayMask.vertices.map(v => v.id));
      setMaskVertexDrag(null);
      return;
    }

    const isMultiSelect = e.shiftKey || e.metaKey || e.ctrlKey;
    const currentSelectedIds = selectedMaskId === mask.id ? selectedMaskVertexIds : [];
    const clickedSelectedVertex = currentSelectedIds.includes(vertex.id);
    const nextSelectedIds = isMultiSelect
      ? (clickedSelectedVertex
        ? currentSelectedIds.filter(id => id !== vertex.id)
        : [...currentSelectedIds, vertex.id])
      : (clickedSelectedVertex && currentSelectedIds.length > 1 ? currentSelectedIds : [vertex.id]);
    const dragVertexIds = nextSelectedIds.length > 0 ? nextSelectedIds : [vertex.id];

    selectMaskInViewport(mask, dragVertexIds);
    pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
    setMaskVertexDrag({
      maskId: mask.id,
      vertexIds: dragVertexIds,
      startClientX: e.clientX,
      startClientY: e.clientY,
      rectWidth: rect.width,
      rectHeight: rect.height,
      startVertices: displayMask.vertices.map(v => ({ ...v })),
      useKeyframes: (mask.keyframes?.length || 0) > 0,
      clipTime,
      startValues: maskToKeyframeValues(displayMask),
    });
  };

  useEffect(() => {
    if (!maskVertexDrag) return;
    const handleMove = (e: MouseEvent) => {
      const dx = ((e.clientX - maskVertexDrag.startClientX) / maskVertexDrag.rectWidth) * 100;
      const dy = ((e.clientY - maskVertexDrag.startClientY) / maskVertexDrag.rectHeight) * 100;
      const selectedVertices = new Set(maskVertexDrag.vertexIds);
      const startVertexMap = new Map(maskVertexDrag.startVertices.map(vertex => [vertex.id, vertex]));

      setProject(prev => ({
        ...prev,
        maskLayers: (prev.maskLayers || []).map(mask => {
          if (mask.id !== maskVertexDrag.maskId) return mask;
          if (maskVertexDrag.useKeyframes) {
            const values = { ...maskVertexDrag.startValues };
            for (const vertexId of selectedVertices) {
              const startVertex = startVertexMap.get(vertexId);
              if (!startVertex) continue;
              values[`vertex_${vertexId}_x`] = Math.max(0, Math.min(100, startVertex.x + dx));
              values[`vertex_${vertexId}_y`] = Math.max(0, Math.min(100, startVertex.y + dy));
            }
            return {
              ...mask,
              keyframes: upsertMaskKeyframeValues(mask, maskVertexDrag.clipTime, values),
            };
          }
          return {
            ...mask,
            vertices: mask.vertices.map(vertex => {
              if (!selectedVertices.has(vertex.id)) return vertex;
              const startVertex = startVertexMap.get(vertex.id);
              if (!startVertex) return vertex;
              return {
                ...vertex,
                x: Math.max(0, Math.min(100, startVertex.x + dx)),
                y: Math.max(0, Math.min(100, startVertex.y + dy)),
              };
            }),
          };
        }),
      }));
    };
    const handleUp = () => setMaskVertexDrag(null);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [maskVertexDrag]);

  const handleMaskHandleMouseDown = (
    e: React.MouseEvent<SVGCircleElement>,
    mask: SplineMaskLayer,
    vertex: SplineMaskVertex,
    handle: 'in' | 'out',
    clipTime: number
  ) => {
    if (e.button !== 0) return;
    const rect = safeZoneRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    selectMaskInViewport(mask, [vertex.id]);
    pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
    setMaskHandleDrag({
      maskId: mask.id,
      vertexId: vertex.id,
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      rectWidth: rect.width,
      rectHeight: rect.height,
      startVertex: { ...vertex },
      useKeyframes: (mask.keyframes?.length || 0) > 0,
      clipTime,
      startValues: maskToKeyframeValues(maskValueAtTime(mask, clipTime)),
      mirrorOpposite: maskHandleUnifiedDrag && !e.altKey,
    });
  };

  useEffect(() => {
    if (!maskHandleDrag) return;
    const handleMove = (e: MouseEvent) => {
      const dx = ((e.clientX - maskHandleDrag.startClientX) / maskHandleDrag.rectWidth) * 100;
      const dy = ((e.clientY - maskHandleDrag.startClientY) / maskHandleDrag.rectHeight) * 100;
      const nextHandleX = (maskHandleDrag.handle === 'in' ? (maskHandleDrag.startVertex.handleInX ?? 0) : (maskHandleDrag.startVertex.handleOutX ?? 0)) + dx;
      const nextHandleY = (maskHandleDrag.handle === 'in' ? (maskHandleDrag.startVertex.handleInY ?? 0) : (maskHandleDrag.startVertex.handleOutY ?? 0)) + dy;
      setProject(prev => ({
        ...prev,
        maskLayers: (prev.maskLayers || []).map(mask => {
          if (mask.id !== maskHandleDrag.maskId) return mask;
          if (maskHandleDrag.useKeyframes) {
            const values = { ...maskHandleDrag.startValues };
            if (maskHandleDrag.handle === 'in') {
              values[`vertex_${maskHandleDrag.vertexId}_handle_in_x`] = nextHandleX;
              values[`vertex_${maskHandleDrag.vertexId}_handle_in_y`] = nextHandleY;
              if (maskHandleDrag.mirrorOpposite) {
                values[`vertex_${maskHandleDrag.vertexId}_handle_out_x`] = -nextHandleX;
                values[`vertex_${maskHandleDrag.vertexId}_handle_out_y`] = -nextHandleY;
              }
            } else {
              values[`vertex_${maskHandleDrag.vertexId}_handle_out_x`] = nextHandleX;
              values[`vertex_${maskHandleDrag.vertexId}_handle_out_y`] = nextHandleY;
              if (maskHandleDrag.mirrorOpposite) {
                values[`vertex_${maskHandleDrag.vertexId}_handle_in_x`] = -nextHandleX;
                values[`vertex_${maskHandleDrag.vertexId}_handle_in_y`] = -nextHandleY;
              }
            }
            return {
              ...mask,
              keyframes: upsertMaskKeyframeValues(mask, maskHandleDrag.clipTime, values),
            };
          }
          return {
            ...mask,
            vertices: mask.vertices.map(vertex => {
              if (vertex.id !== maskHandleDrag.vertexId) return vertex;
              if (maskHandleDrag.handle === 'in') {
                return {
                  ...vertex,
                  handleInX: nextHandleX,
                  handleInY: nextHandleY,
                  ...(maskHandleDrag.mirrorOpposite ? { handleOutX: -nextHandleX, handleOutY: -nextHandleY } : {}),
                };
              }
              return {
                ...vertex,
                handleOutX: nextHandleX,
                handleOutY: nextHandleY,
                ...(maskHandleDrag.mirrorOpposite ? { handleInX: -nextHandleX, handleInY: -nextHandleY } : {}),
              };
            }),
          };
        }),
      }));
    };
    const handleUp = () => setMaskHandleDrag(null);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [maskHandleDrag]);

  const handleViewportMaskPoint = (e: React.MouseEvent, surfaceEl?: HTMLElement | null) => {
    if (!maskPenActive && !maskDrawingSegmentId) return false;
    const targetSeg = maskDrawingSegmentId
      ? project.segments.find(s => s.id === maskDrawingSegmentId)
      : primarySelectedSegment || [...activeSegments].reverse().find(seg => seg.type !== 'audio') || renderedSegments.find(seg => seg.type !== 'audio');
    if (!targetSeg) {
      setActiveLeftTab('mask');
      e.preventDefault();
      return true;
    }

    if (maskDrawingSegmentId !== targetSeg.id) {
      setMaskDrawingSegmentId(targetSeg.id);
      setSelectedSegmentIds([targetSeg.id]);
    }

    const rect = surfaceEl?.getBoundingClientRect() || safeZoneRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      e.preventDefault();
      return true;
    }
    const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    if (maskDraftPoints.length >= 3) {
      const first = maskDraftPoints[0];
      const distance = Math.hypot(first.x - x, first.y - y);
      if (distance < 4) {
        finishDraftMask(targetSeg.id, maskDraftPoints);
        e.preventDefault();
        return true;
      }
    }
    setMaskDraftPoints(prev => [...prev, { id: makeId('v'), x, y }]);
    e.preventDefault();
    return true;
  };

  // Combine global and clip transforms
  const getCombinedTransform = (clipKeyframes: ClipKeyframe[] | undefined, clipTime: number, timelineTime: number) => {
    const globalTransform = getInterpolatedTransform(globalKeyframes, timelineTime);
    const clipTransform = getInterpolatedTransform(clipKeyframes, clipTime);

    // Combine: first apply global, then clip (additive for translate, multiplicative for scale)
    // Pivot is clip-level only (not combined with global)
    return {
      translateX: globalTransform.translateX + clipTransform.translateX,
      translateY: globalTransform.translateY + clipTransform.translateY,
      scale: globalTransform.scale * clipTransform.scale,
      rotation: globalTransform.rotation + clipTransform.rotation,
      pivotX: clipTransform.pivotX,
      pivotY: clipTransform.pivotY
    };
  };

  // Apply an undo/redo action, pushing the inverse onto the other stack
  const applyUndoAction = (action: UndoAction, pushToStack: (a: UndoAction) => void) => {
    switch (action.type) {
      case 'keyframes': {
        if (action.segmentId === 'global') {
          pushToStack({ type: 'keyframes', segmentId: 'global', keyframes: globalKeyframes });
          setGlobalKeyframes(action.keyframes);
        } else if (action.segmentId === 'title_layer') {
          pushToStack({ type: 'keyframes', segmentId: 'title_layer', keyframes: project.titleLayer?.keyframes || [] });
          handleUpdateTitleLayer({ keyframes: action.keyframes });
        } else {
          const seg = project.segments.find(s => s.id === action.segmentId);
          if (seg) {
            pushToStack({ type: 'keyframes', segmentId: action.segmentId, keyframes: seg.keyframes || [] });
            handleUpdateKeyframes(action.segmentId, action.keyframes, true);
          }
        }
        break;
      }
      case 'dialogueEvent': {
        const media = project.library.find(m => m.id === action.mediaId);
        const currentEvent = media?.analysis?.events[action.index];
        if (currentEvent) {
          pushToStack({ type: 'dialogueEvent', mediaId: action.mediaId, index: action.index, event: { ...currentEvent } });
          handleUpdateDialogue(action.mediaId, action.index, action.event);
        }
        break;
      }
      case 'dialogueEvents': {
        const media = project.library.find(m => m.id === action.mediaId);
        if (media?.analysis) {
          pushToStack({ type: 'dialogueEvents', mediaId: action.mediaId, events: [...media.analysis.events] });
          setProject(prev => ({
            ...prev,
            library: prev.library.map(m =>
              m.id === action.mediaId && m.analysis
                ? { ...m, analysis: { ...m.analysis, events: action.events } }
                : m
            )
          }));
        }
        break;
      }
      case 'subtitleTemplate': {
        pushToStack({ type: 'subtitleTemplate', template: project.activeSubtitleTemplate });
        setProject(p => ({ ...p, activeSubtitleTemplate: action.template }));
        break;
      }
      case 'subtitleStyle': {
        pushToStack({ type: 'subtitleStyle', style: { ...project.subtitleStyle } });
        setProject(p => ({ ...p, subtitleStyle: action.style }));
        break;
      }
      case 'keywordAnimation': {
        pushToStack({ type: 'keywordAnimation', animation: project.activeKeywordAnimation });
        setProject(p => ({ ...p, activeKeywordAnimation: action.animation }));
        break;
      }
      case 'segments': {
        pushToStack({ type: 'segments', segments: [...project.segments] });
        setProject(prev => ({ ...prev, segments: action.segments }));
        break;
      }
      case 'fillerClean': {
        pushToStack({
          type: 'fillerClean',
          segments: [...project.segments],
          library: project.library.map(m => ({ ...m, analysis: m.analysis ? { ...m.analysis, events: [...m.analysis.events] } : null }))
        });
        setProject(prev => ({ ...prev, segments: action.segments, library: action.library }));
        break;
      }
      case 'titleLayer': {
        if (project.titleLayer) {
          pushToStack({ type: 'titleLayer', titleLayer: { ...project.titleLayer } });
          setProject(prev => ({ ...prev, titleLayer: action.titleLayer }));
        }
        break;
      }
      case 'colorCorrection': {
        const seg = project.segments.find(s => s.id === action.segmentId);
        if (seg) {
          pushToStack({ type: 'colorCorrection', segmentId: action.segmentId, colorCorrection: seg.colorCorrection });
          setProject(prev => ({
            ...prev,
            segments: prev.segments.map(s =>
              s.id === action.segmentId ? { ...s, colorCorrection: action.colorCorrection } : s
            )
          }));
        }
        break;
      }
      case 'colorGrading': {
        const seg = project.segments.find(s => s.id === action.segmentId);
        if (seg) {
          pushToStack({ type: 'colorGrading', segmentId: action.segmentId, colorGrading: seg.colorGrading });
          setProject(prev => ({
            ...prev,
            segments: prev.segments.map(s =>
              s.id === action.segmentId ? { ...s, colorGrading: action.colorGrading } : s
            )
          }));
        }
        break;
      }
      case 'sequenceColorCorrection': {
        pushToStack({ type: 'sequenceColorCorrection', colorCorrection: project.sequenceColorCorrection });
        setProject(prev => ({ ...prev, sequenceColorCorrection: action.colorCorrection }));
        break;
      }
      case 'sequenceColorKeyframes': {
        pushToStack({ type: 'sequenceColorKeyframes', keyframes: project.sequenceColorKeyframes });
        setProject(prev => ({ ...prev, sequenceColorKeyframes: action.keyframes }));
        break;
      }
      case 'maskLayers': {
        pushToStack({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
        setProject(prev => ({ ...prev, maskLayers: cloneMaskLayers(action.maskLayers) }));
        setSelectedMaskVertexIds([]);
        setMaskVertexDrag(null);
        setMaskHandleDrag(null);
        break;
      }
      case 'transcriptEdit':
      case 'transcriptRestore': {
        pushToStack({
          type: action.type,
          segments: [...project.segments],
          removedWords: project.removedWords ? [...project.removedWords] : [],
          library: project.library.map(m => ({ ...m, analysis: m.analysis ? { ...m.analysis, events: m.analysis.events.map(e => ({ ...e })) } : null }))
        });
        setProject(prev => ({
          ...prev,
          segments: action.segments,
          removedWords: action.removedWords,
          library: action.library ? action.library : prev.library
        }));
        break;
      }
    }
  };

  // Undo handler
  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const action = undoStack[undoStack.length - 1];
    setUndoStack(prev => prev.slice(0, -1));
    applyUndoAction(action, (a) => setRedoStack(prev => [...prev, a]));
  };

  // Redo handler
  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const action = redoStack[redoStack.length - 1];
    setRedoStack(prev => prev.slice(0, -1));
    applyUndoAction(action, (a) => setUndoStack(prev => [...prev, a]));
  };

  // Viewport drag handlers for repositioning clips
  const handleViewportMouseDown = (e: React.MouseEvent) => {
    // Only on left click
    if (e.button !== 0) return;
    if (maskPenActive) {
      handleViewportMaskPoint(e);
      return;
    }
    if (handleViewportMaskPoint(e)) return;
    if (activeLeftTab === 'mask' && selectedMaskId) {
      if (maskInsertVertexMode) setMaskInsertVertexMode(false);
      setSelectedMaskVertexIds([]);
      setMaskVertexDrag(null);
      setMaskHandleDrag(null);
      e.preventDefault();
      return;
    }
    if (clipTransformLocked) {
      e.preventDefault();
      return;
    }

    // Can drag if we have a global transform selected or a clip selected
    const viewportTargetSegment = project.segments.find(s => s.id === transformTarget) || primarySelectedSegment;
    const canDrag = transformTarget === 'global' || viewportTargetSegment;
    if (!canDrag) return;

    let currentTransform;
    if (transformTarget === 'global') {
      currentTransform = getInterpolatedTransform(globalKeyframes, project.currentTime);
    } else {
      if (!viewportTargetSegment) return;
      const clipTime = project.currentTime - viewportTargetSegment.timelineStart;
      currentTransform = getInterpolatedTransform(viewportTargetSegment.keyframes, clipTime);
    }

    setIsViewportDragging(true);
    setViewportDragStart({ x: e.clientX, y: e.clientY });
    setViewportDragStartTransform({ translateX: currentTransform.translateX, translateY: currentTransform.translateY });
    e.preventDefault();
  };

  const handleViewportMouseMove = (e: React.MouseEvent) => {
    if (maskPenActive || maskVertexDrag || maskHandleDrag) return;

    // Subtitle drag takes priority — use crop region dims for 1:1 mapping
    if (subtitleDragState && cropDims.width > 0) {
      const dx = (e.clientX - subtitleDragState.startX) / canvasZoom / cropDims.width * 100;
      const dy = (e.clientY - subtitleDragState.startY) / canvasZoom / cropDims.height * 100;
      const media = project.library.find(m => m.id === subtitleDragState.mediaId);
      const evt = media?.analysis?.events[subtitleDragState.index];
      if (evt) {
        const subTime = getSubtitleGizmoTime(subtitleDragState.mediaId, evt);
        const newKfs = upsertKeyframe(evt.keyframes, subTime, {
          translateX: subtitleDragState.origTx + dx,
          translateY: subtitleDragState.origTy + dy,
        }, ['translateX', 'translateY']);
        handleUpdateDialogue(subtitleDragState.mediaId, subtitleDragState.index, {
          ...evt,
          keyframes: newKfs,
        });
      }
      return;
    }

    // Title drag — update keyframe at current time
    if (titleDragState && cropDims.width > 0 && project.titleLayer) {
      const dx = (e.clientX - titleDragState.startX) / canvasZoom / cropDims.width * 100;
      const dy = (e.clientY - titleDragState.startY) / canvasZoom / cropDims.height * 100;
      const newTx = titleDragState.origTx + dx;
      const newTy = titleDragState.origTy + dy;
      const t = project.currentTime - project.titleLayer.startTime;
      const existingKfs = project.titleLayer.keyframes || [];
      const existingIdx = existingKfs.findIndex(kf => Math.abs(kf.time - t) < 0.01);
      const baseKf: ClipKeyframe = existingIdx >= 0 ? existingKfs[existingIdx]
        : { time: t, translateX: 0, translateY: 0, scale: 1, rotation: 0 };
      const updatedKf = markKeyedChannels({ ...baseKf, time: t, translateX: newTx, translateY: newTy }, ['translateX', 'translateY']);
      const newKfs = existingIdx >= 0
        ? existingKfs.map((kf, i) => i === existingIdx ? updatedKf : kf)
        : [...existingKfs, updatedKf].sort((a, b) => a.time - b.time);
      handleUpdateTitleLayer({ keyframes: newKfs });
      return;
    }

    if (!isViewportDragging || viewportSize.width === 0) return;

    // Divide screen-space delta by canvasZoom to get canvas-space delta
    const dx = (e.clientX - viewportDragStart.x) / canvasZoom;
    const dy = (e.clientY - viewportDragStart.y) / canvasZoom;

    // Convert pixel delta to percentage of video display area (object-contain),
    // matching the coordinate space used by tracking keyframes (% of video native dims)
    const viewportTargetSegment = project.segments.find(s => s.id === transformTarget) || primarySelectedSegment;
    const dragVideoEl = viewportTargetSegment ? videoRefs.current.get(viewportTargetSegment.id) : null;
    const dragVW = dragVideoEl?.videoWidth || 1920;
    const dragVH = dragVideoEl?.videoHeight || 1080;
    const dragVideoAR = dragVW / dragVH;
    const dragContainerAR = safeZone.w / (safeZone.h || 1);
    const dragDisplayW = dragContainerAR > dragVideoAR ? safeZone.h * dragVideoAR : safeZone.w;
    const dragDisplayH = dragContainerAR > dragVideoAR ? safeZone.h : safeZone.w / dragVideoAR;
    const deltaX = (dx / dragDisplayW) * 100;
    const deltaY = (dy / dragDisplayH) * 100;

    const newTranslateX = viewportDragStartTransform.translateX + deltaX;
    const newTranslateY = viewportDragStartTransform.translateY + deltaY;

    if (transformTarget === 'global') {
      // Update global keyframes
      const keyframes = [...globalKeyframes];
      const existingIdx = keyframes.findIndex(kf => Math.abs(kf.time - project.currentTime) < 0.05);

      if (existingIdx >= 0) {
        keyframes[existingIdx] = markKeyedChannels({
          ...keyframes[existingIdx],
          translateX: newTranslateX,
          translateY: newTranslateY
        }, ['translateX', 'translateY']);
      } else {
        const currentTransform = getInterpolatedTransform(globalKeyframes, project.currentTime);
        keyframes.push(markKeyedChannels({
          time: project.currentTime,
          translateX: newTranslateX,
          translateY: newTranslateY,
          scale: currentTransform.scale,
          rotation: currentTransform.rotation
        }, ['translateX', 'translateY']));
        keyframes.sort((a, b) => a.time - b.time);
      }

      setGlobalKeyframes(keyframes);
    } else if (viewportTargetSegment) {
      // Update clip keyframes
      const clipTime = project.currentTime - viewportTargetSegment.timelineStart;
      const keyframes = [...(viewportTargetSegment.keyframes || [])];

      const existingIdx = keyframes.findIndex(kf => Math.abs(kf.time - clipTime) < 0.05);

      if (existingIdx >= 0) {
        keyframes[existingIdx] = markKeyedChannels({
          ...keyframes[existingIdx],
          translateX: newTranslateX,
          translateY: newTranslateY
        }, ['translateX', 'translateY']);
      } else {
        const currentTransform = getInterpolatedTransform(viewportTargetSegment.keyframes, clipTime);
        keyframes.push(markKeyedChannels({
          time: clipTime,
          translateX: newTranslateX,
          translateY: newTranslateY,
          scale: currentTransform.scale,
          rotation: currentTransform.rotation
        }, ['translateX', 'translateY']));
        keyframes.sort((a, b) => a.time - b.time);
      }

      setProject(prev => ({
        ...prev,
          segments: prev.segments.map(s =>
          s.id === viewportTargetSegment.id ? { ...s, keyframes } : s
        )
      }));
    }
  };

  const handleViewportMouseUp = () => {
    setIsViewportDragging(false);
    setSubtitleDragState(null);
    setTitleDragState(null);
  };

  // Tracking zoom: wheel to zoom-about-point, middle-drag to pan
  const handleTrackingWheel = useCallback((e: React.WheelEvent) => {
    if (activeRightTab !== 'tracking') return;
    e.preventDefault();
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    // Zoom-about-point
    const workspaceX = (mouseX - trackingPan.x) / trackingZoom;
    const workspaceY = (mouseY - trackingPan.y) / trackingZoom;

    const delta = -Math.sign(e.deltaY) * 0.15;
    const newZoom = Math.max(0.5, Math.min(8, trackingZoom + delta));

    const newPanX = mouseX - workspaceX * newZoom;
    const newPanY = mouseY - workspaceY * newZoom;

    setTrackingZoom(newZoom);
    setTrackingPan({ x: newPanX, y: newPanY });
  }, [activeRightTab, trackingZoom, trackingPan]);

  const trackingPanRef = useRef<{ startX: number; startY: number; startPanX: number; startPanY: number } | null>(null);

  const handleTrackingPanStart = useCallback((e: React.MouseEvent) => {
    // Middle mouse button or Alt+left click for panning
    if (activeRightTab !== 'tracking' || trackingZoom === 1) return;
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      trackingPanRef.current = {
        startX: e.clientX, startY: e.clientY,
        startPanX: trackingPan.x, startPanY: trackingPan.y,
      };
      const handleMove = (me: MouseEvent) => {
        if (!trackingPanRef.current) return;
        setTrackingPan({
          x: trackingPanRef.current.startPanX + (me.clientX - trackingPanRef.current.startX),
          y: trackingPanRef.current.startPanY + (me.clientY - trackingPanRef.current.startY),
        });
      };
      const handleUp = () => {
        trackingPanRef.current = null;
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
      };
      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    }
  }, [activeRightTab, trackingZoom, trackingPan]);

  // Canvas pan (middle-mouse or Alt+left) — active in non-tracking tabs
  const handleCanvasPanStart = useCallback((e: React.MouseEvent) => {
    if (activeRightTab === 'tracking') return;
    if (e.button !== 1 && !(e.button === 0 && e.altKey)) return;
    e.preventDefault();
    userHasZoomedRef.current = true;
    canvasPanStartRef.current = { startX: e.clientX, startY: e.clientY, startPanX: canvasPan.x, startPanY: canvasPan.y };
    const handleMove = (me: MouseEvent) => {
      if (!canvasPanStartRef.current) return;
      setCanvasPan({
        x: canvasPanStartRef.current.startPanX + (me.clientX - canvasPanStartRef.current.startX),
        y: canvasPanStartRef.current.startPanY + (me.clientY - canvasPanStartRef.current.startY),
      });
    };
    const handleUp = () => {
      canvasPanStartRef.current = null;
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  }, [activeRightTab, canvasPan]);

  // Canvas wheel zoom — zoom about the mouse cursor position
  const handleViewportWheel = useCallback((e: React.WheelEvent) => {
    if (activeRightTab === 'tracking') { handleTrackingWheel(e); return; }
    e.preventDefault();
    userHasZoomedRef.current = true;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const newZoom = Math.max(0.05, Math.min(20, canvasZoom * factor));
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const mx = e.clientX - rect.left - viewportSize.width / 2;
    const my = e.clientY - rect.top - viewportSize.height / 2;
    const ratio = newZoom / canvasZoom;
    setCanvasPan(p => ({ x: mx - ratio * (mx - p.x), y: my - ratio * (my - p.y) }));
    setCanvasZoom(newZoom);
  }, [activeRightTab, handleTrackingWheel, canvasZoom, viewportSize]);

  // Get current clip time for graph editor (time within the selected segment)
  const graphEditorClipTime = useMemo(() => {
    if (!primarySelectedSegment) return 0;
    const localTime = project.currentTime - primarySelectedSegment.timelineStart;
    return Math.max(0, localTime);
  }, [primarySelectedSegment, project.currentTime]);

  // Get segment duration for graph editor
  const graphEditorSegmentDuration = useMemo(() => {
    if (!primarySelectedSegment) return 0;
    return primarySelectedSegment.endTime - primarySelectedSegment.startTime;
  }, [primarySelectedSegment]);

  const getExportBaseName = useCallback(() => {
    const candidates = [
      projectName,
      project.titleLayer?.text,
      project.library.find(item => item.id === selectedMediaId)?.name,
      project.library[0]?.name,
      primarySelectedSegment?.description,
    ];
    const name = candidates.find(value => typeof value === 'string' && value.trim().length > 0)?.trim();
    return name || 'VibeCut Export';
  }, [primarySelectedSegment?.description, project.library, project.titleLayer?.text, projectName, selectedMediaId]);

  // Add export to offline render queue
  const handleAddToRenderQueue = (settings: ExportSettings) => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    renderQueue.addJob(settings, getExportBaseName());
    setActiveRightTab('render');
  };

  // Maintain real-time audio processing chain (EQ, compressor, limiter, master volume).
  // Always active so playback audio is routed through the mixer effects.
  useEffect(() => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    const ctx = audioContextRef.current;
    const mixer = project.audioMixer || createDefaultAudioMixer();

    // Build new processing chain
    const oldChain = audioChainRef.current;
    const chain = buildAudioChain(ctx, mixer.effects, mixer.masterVolume);
    chain.output.connect(ctx.destination);
    audioChainRef.current = chain;
    setAudioAnalyserNode(chain.analyser);

    // Reconnect all existing per-segment gain nodes to new chain input
    for (const [, gain] of audioGainNodesRef.current) {
      try { gain.disconnect(); } catch { /* already disconnected */ }
      gain.connect(chain.input);
    }

    // Destroy old chain (disconnects its internal nodes)
    if (oldChain) oldChain.destroy();

    return () => {
      if (audioChainRef.current) {
        audioChainRef.current.destroy();
        audioChainRef.current = null;
      }
    };
  }, [project.audioMixer]);

  const stopPreviewAudioEngine = useCallback(() => {
    previewAudioGenerationRef.current += 1;
    const engine = previewAudioEngineRef.current;
    if (engine) {
      engine.sources.forEach(source => {
        try { source.stop(); } catch { /* already stopped */ }
        try { source.disconnect(); } catch { /* already disconnected */ }
      });
    }
    previewAudioEngineRef.current = null;
    previewAudioHandledMediaIdsRef.current = new Set();
  }, []);

  // The dense-cut audio scheduler plays decoded buffers on a fixed wall-clock,
  // while the visual clock slaves to the (stuttering) video element. Over a long
  // sequence these drift apart, so the scheduled audio finishes before the visuals
  // — "no sound at the end". Disabled in favour of the video element's own audio
  // (perfectly synced). The single-source engine uses native audio by design, so
  // this scheduler is being retired.
  const USE_DENSE_AUDIO_SCHEDULER = false;
  useEffect(() => {
    if (!project.isPlaying || isExportingRef.current || !USE_DENSE_AUDIO_SCHEDULER) {
      stopPreviewAudioEngine();
      return;
    }

    const ctx = audioContextRef.current;
    const chain = audioChainRef.current;
    if (!ctx || !chain) return;
    if (ctx.state === 'suspended') ctx.resume();

    const startTimeline = project.currentTime;
    const startCtxTime = ctx.currentTime;
    const lookaheadEnd = Math.max(...project.segments.map(s => s.timelineStart + (s.endTime - s.startTime)), 0);
    const candidateSegments = project.segments
      .filter(seg =>
        seg.type !== 'audio' &&
        seg.type !== 'blank' &&
        seg.audioLinked !== false &&
        seg.timelineStart + (seg.endTime - seg.startTime) > startTimeline &&
        seg.timelineStart < lookaheadEnd
      )
      .sort((a, b) => a.timelineStart - b.timelineStart);

    const denseMediaIds = new Set<string>();
    const byMediaTrack = new Map<string, Segment[]>();
    for (const seg of candidateSegments) {
      const key = `${seg.mediaId}:${seg.track || 0}`;
      byMediaTrack.set(key, [...(byMediaTrack.get(key) || []), seg]);
    }
    byMediaTrack.forEach(segments => {
      let tightCount = 0;
      for (let i = 0; i < segments.length - 1; i++) {
        const left = segments[i];
        const right = segments[i + 1];
        const leftEnd = left.timelineStart + (left.endTime - left.startTime);
        if (left.mediaId === right.mediaId && Math.abs(right.timelineStart - leftEnd) < 0.04) tightCount++;
      }
      if (tightCount >= 5) denseMediaIds.add(segments[0].mediaId);
    });

    if (denseMediaIds.size === 0) {
      stopPreviewAudioEngine();
      return;
    }

    const generation = ++previewAudioGenerationRef.current;
    const sources: AudioBufferSourceNode[] = [];
    previewAudioHandledMediaIdsRef.current = new Set();
    previewAudioEngineRef.current = { sources, mediaIds: denseMediaIds, generation };

    (async () => {
      for (const mediaId of denseMediaIds) {
        if (generation !== previewAudioGenerationRef.current) return;
        const media = project.library.find(m => m.id === mediaId);
        if (!media) continue;
        const file = media.file && media.file.size > 0
          ? media.file
          : new File([], media.name || `${media.youtubeVideoId || media.id}.mp4`, { type: 'video/mp4' });
        let buffer: AudioBuffer;
        try {
          buffer = await getPreviewAudioBuffer(`preview_engine_${mediaId}`, file, media.youtubeVideoId);
        } catch (err) {
          console.warn('[PreviewAudio] Could not decode source audio:', media.name, err);
          denseMediaIds.delete(mediaId);
          continue;
        }
        if (generation !== previewAudioGenerationRef.current) return;

        const segments = candidateSegments.filter(seg => seg.mediaId === mediaId);
        let scheduledForMedia = false;
        for (const seg of segments) {
          const timelineNow = startTimeline + Math.max(0, ctx.currentTime - startCtxTime);
          const segDuration = Math.max(0, seg.endTime - seg.startTime);
          const elapsed = Math.max(0, timelineNow - seg.timelineStart);
          const remaining = segDuration - elapsed;
          if (remaining <= 0.01) continue;

          const when = ctx.currentTime + Math.max(0, seg.timelineStart - timelineNow);
          const offset = Math.max(0, seg.startTime + elapsed);
          const duration = Math.min(remaining, Math.max(0, buffer.duration - offset));
          if (duration <= 0.01) continue;

          const source = ctx.createBufferSource();
          source.buffer = buffer;
          const gain = ctx.createGain();
          const clipTime = elapsed;
          const transform = getInterpolatedTransform(seg.keyframes, clipTime);
          const volume = Math.max(0, transform.volume ?? 1);
          const fade = Math.min(0.005, duration / 4);
          gain.gain.setValueAtTime(0, when);
          gain.gain.linearRampToValueAtTime(volume, when + fade);
          gain.gain.setValueAtTime(volume, Math.max(when + fade, when + duration - fade));
          gain.gain.linearRampToValueAtTime(0, when + duration);
          source.connect(gain);
          gain.connect(chain.input);
          source.start(when, offset, duration);
          source.onended = () => {
            try { source.disconnect(); } catch {}
            try { gain.disconnect(); } catch {}
          };
          sources.push(source);
          scheduledForMedia = true;
        }
        if (scheduledForMedia && generation === previewAudioGenerationRef.current) {
          previewAudioHandledMediaIdsRef.current = new Set([...previewAudioHandledMediaIdsRef.current, mediaId]);
        }
      }
    })();

    return () => {
      if (previewAudioEngineRef.current?.generation === generation) {
        stopPreviewAudioEngine();
      }
    };
  }, [project.isPlaying, stopPreviewAudioEngine]);

  // Ensure a video element's audio is routed through the Web Audio processing chain.
  // Returns the per-segment GainNode for volume control (or null if routing failed).
  const ensureAudioRouting = useCallback((videoEl: HTMLVideoElement, segId: string): GainNode | null => {
    const ctx = audioContextRef.current;
    const chain = audioChainRef.current;
    if (!ctx || !chain) return null;

    // Resume suspended AudioContext (browser autoplay policy)
    if (ctx.state === 'suspended') ctx.resume();

    // Get or create MediaElementAudioSourceNode (can only be created once per element)
    let source = audioSourcesRef.current.get(videoEl);
    let isNewSource = false;
    if (!source) {
      try {
        source = ctx.createMediaElementSource(videoEl);
        audioSourcesRef.current.set(videoEl, source);
        isNewSource = true;
      } catch (e) {
        // Already created by another path (e.g. legacy export), or element not ready
        return audioGainNodesRef.current.get(segId) || null;
      }
    }

    // Once audio is captured by Web Audio, native volume must stay at 1.0 —
    // volume control is handled entirely by the GainNode below.
    // (Preloading may have set videoEl.volume = 0 before routing was established.)
    videoEl.volume = 1;

    // Get or create per-segment GainNode
    let gain = audioGainNodesRef.current.get(segId);
    if (!gain || isNewSource) {
      // If the video element was recreated (e.g. React re-mount), the old gain node
      // is connected to a dead source — replace it with a fresh one.
      if (gain) {
        try { gain.disconnect(); } catch { /* ok */ }
      }
      gain = ctx.createGain();
      gain.gain.value = 0; // Start silent, playback loop sets actual volume
      audioGainNodesRef.current.set(segId, gain);
      source.connect(gain);
      gain.connect(chain.input);
    }

    return gain;
  }, []);

  // Set volume for a segment, using Web Audio GainNode if available, else videoEl.volume fallback
  const setSegmentVolume = useCallback((videoEl: HTMLVideoElement, segId: string, volume: number) => {
    const gain = audioGainNodesRef.current.get(segId);
    if (gain) {
      gain.gain.value = volume;
    } else {
      videoEl.volume = Math.max(0, Math.min(1, volume));
    }
  }, []);

  // Export video with animations (real-time playback capture) — legacy, kept as fallback
  const handleExportVideo = async (settings: ExportSettings) => {
    console.log('[Export] Starting REAL-TIME export:', settings);

    // Capture safe zone height from DOM BEFORE export mode changes layout
    const measuredSafeZoneHeight = safeZoneRef.current?.getBoundingClientRect().height || 0;

    // 0. Render ALL segments so their video elements exist for audio connection
    isExportingRef.current = true;
    setIsExporting(true);
    // Wait for React to render the initial window of segment video elements
    await new Promise(r => setTimeout(r, 300));

    // 1. Audio Setup
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    const actx = audioContextRef.current;
    if (actx.state === 'suspended') await actx.resume();

    const dest = actx.createMediaStreamDestination();
    // Track which video elements have been connected to the export dest stream.
    // Audio sources are connected lazily in the render loop as segments enter the
    // lookahead window — this avoids creating all <video> elements at once, which
    // causes OOM crashes when a large file has many silence-cut segments.
    const exportAudioConnected = new WeakSet<HTMLVideoElement>();

    const connectExportAudio = (vid: HTMLVideoElement, segId: string) => {
      if (exportAudioConnected.has(vid)) return;
      exportAudioConnected.add(vid);
      let source = audioSourcesRef.current.get(vid);
      if (!source) {
        try {
          source = actx.createMediaElementSource(vid);
          audioSourcesRef.current.set(vid, source);
          source.connect(actx.destination);
        } catch (e) {
          console.warn('[Export] Audio source creation failed for segment', segId, e);
          return;
        }
      }
      try { source.connect(dest); } catch (e) {
        console.warn('[Export] Audio dest connect failed for segment', segId, e);
      }
    };

    // 2. Visual Setup
    const preset = ASPECT_RATIO_PRESETS[settings.aspectRatio];
    const baseRes = settings.resolution === '4K' ? 2160 : settings.resolution === '1080p' ? 1080 : 720;

    let outputWidth: number, outputHeight: number;
    if (preset.ratio > 1) {
      outputHeight = baseRes;
      outputWidth = Math.round(baseRes * preset.ratio);
    } else {
      outputWidth = Math.round(baseRes * preset.ratio);
      outputHeight = baseRes;
    }

    const canvas = document.createElement('canvas');
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const ctx = canvas.getContext('2d')!;

    // Use actual DOM-measured safe zone height for accurate scaling.
    // Falls back to computed value if ref wasn't available.
    let safeZoneHeight = measuredSafeZoneHeight;
    if (safeZoneHeight <= 0) {
      safeZoneHeight = viewportSize.height || 360;
      const arPresetExport = viewportSettings.previewAspectRatio !== 'custom'
        ? ASPECT_RATIO_PRESETS[viewportSettings.previewAspectRatio]
        : null;
      if (arPresetExport && viewportSize.width > 0 && viewportSize.height > 0) {
        const cr = viewportSize.width / viewportSize.height;
        if (cr > arPresetExport.ratio) {
          safeZoneHeight = viewportSize.height;
        } else {
          safeZoneHeight = viewportSize.width / arPresetExport.ratio;
        }
      }
    }

    // 3. Recorder Setup
    const canvasStream = canvas.captureStream(settings.fps);
    const combinedStream = new MediaStream([
      ...canvasStream.getVideoTracks(),
      ...dest.stream.getAudioTracks()
    ]);

    const mediaRecorder = new MediaRecorder(combinedStream, {
      mimeType: 'video/webm;codecs=vp9',
      videoBitsPerSecond: settings.bitrateMbps * 1000000
    });

    const chunks: Blob[] = [];
    mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    mediaRecorder.onstop = () => {
      const blob = new Blob(chunks, { type: 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = getExportBaseName().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'VibeCut_Export';
      a.download = `${safeName}.${settings.format === 'mp4' ? 'mp4' : 'webm'}`;
      a.click();
      URL.revokeObjectURL(url);

      // Cleanup: revert to start
      isExportingRef.current = false;
      setIsExporting(false);
      setProject(p => ({ ...p, isPlaying: false, currentTime: 0 }));
    };

    // 4. Pre-seek all videos active at t=0 and wait for readyState >= 2 before
    //    starting the recorder. Prevents black/blank frames at the very start.
    setProject(p => ({ ...p, isPlaying: false, currentTime: 0 }));
    await new Promise(r => setTimeout(r, 150)); // let React re-render + sync effect fire

    const segsAtStart = project.segments.filter(s =>
      0 >= s.timelineStart && 0 < s.timelineStart + (s.endTime - s.startTime)
    );

    await Promise.all(segsAtStart.map(seg => new Promise<void>(resolve => {
      const vid = videoRefs.current.get(seg.id);
      if (!vid) { resolve(); return; }
      vid.pause();
      vid.currentTime = seg.startTime;
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const checkReady = () => { if (vid.readyState >= 2) finish(); else setTimeout(checkReady, 20); };
      vid.addEventListener('seeked', checkReady, { once: true });
      setTimeout(finish, 3000);
    })));

    // Keep a copy of the last successfully drawn frame to prevent black flashes
    // when a video element hasn't seeked to the right time yet at cut boundaries.
    const lastGoodFrame = document.createElement('canvas');
    lastGoodFrame.width = outputWidth;
    lastGoodFrame.height = outputHeight;
    const lastGoodCtx = lastGoodFrame.getContext('2d')!;

    // Pre-draw the first frame to canvas and prime lastGoodFrame so
    // the recorder never starts with a black canvas.
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, outputWidth, outputHeight);
    segsAtStart.forEach(seg => {
      const media = project.library.find(m => m.id === seg.mediaId);
      const img = media?.isImage ? imageRefs.current.get(seg.mediaId) : null;
      const vid = videoRefs.current.get(seg.id);
      const source = img || vid;
      const sourceWidth = img?.naturalWidth || vid?.videoWidth || 0;
      const sourceHeight = img?.naturalHeight || vid?.videoHeight || 0;
      if (!source || !sourceWidth || !sourceHeight || (!img && vid && vid.readyState < 2)) return;
      const transform = getCombinedTransform(seg.keyframes, 0, 0);
      const coverScale = Math.max(outputWidth / sourceWidth, outputHeight / sourceHeight);
      const dw = sourceWidth * coverScale;
      const dh = sourceHeight * coverScale;
      drawTransformedMedia(ctx, source, outputWidth, outputHeight, dw, dh, transform);
    });
    lastGoodCtx.clearRect(0, 0, outputWidth, outputHeight);
    lastGoodCtx.drawImage(canvas, 0, 0); // Prime with real first frame

    // 5. Start recorder and playback
    mediaRecorder.start();
    setProject(p => ({ ...p, isPlaying: true }));

    const totalDuration = contentDuration;
    const exportStartTime = performance.now();

    // Pre-allocate reusable tmpCanvas for transition rendering (avoid creating per-frame)
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = outputWidth;
    tmpCanvas.height = outputHeight;
    const tmpCtx = tmpCanvas.getContext('2d')!;

    // Track previous segment's last frame for crossfade transitions
    let prevSegmentFrame: ImageData | null = null;
    let prevSegmentCanvas: HTMLCanvasElement | null = null;

    let exportFrameCount = 0;
    let hfSubtitleDrawCount = 0;  // counts how many times the HF canvas path has been taken

    const renderLoop = () => {
      // Use monotonic clock for smooth, jitter-free timing
      const currentTime = (performance.now() - exportStartTime) / 1000;

      if (currentTime >= totalDuration) {
        setTimeout(() => {
          if (mediaRecorder.state === 'recording') mediaRecorder.stop();
        }, 500);
        return;
      }

      exportFrameCount++;

      // Find ALL active segments (Multi-track support)
      const activeSegments = projectRef.current.segments
        .filter(s => currentTime >= s.timelineStart && currentTime < (s.timelineStart + (s.endTime - s.startTime)))
        .sort((a, b) => (a.track || 0) - (b.track || 0));

      // Lazily connect audio for any rendered segment whose video element now exists.
      // This handles the sliding-window approach: segments are rendered as they enter
      // the lookahead window, so we connect their audio on first appearance.
      videoRefs.current.forEach((vid, segId) => {
        connectExportAudio(vid, segId);
      });

      // Diagnostic logging (first 5 frames + every 60th frame)
      const shouldLog = exportFrameCount <= 5 || exportFrameCount % 60 === 0;
      if (exportFrameCount === 1) {
        // Full template dump on frame 1 — tells us definitively if hyperframes is present
        const tpl = projectRef.current.activeSubtitleTemplate;
        console.log(`[Export START] activeSubtitleTemplate=${tpl?.name || 'null'} | hasHF=${!!tpl?.hyperframes} | hfSrc=${tpl?.hyperframes?.compositionSrc || 'n/a'} | varCount=${tpl?.hyperframes ? Object.keys(tpl.hyperframes.variables).length : 0}`);
      }
      if (shouldLog) {
        console.log(`[Export Frame ${exportFrameCount}] t=${currentTime.toFixed(3)}s, activeSegs=${activeSegments.length}, template=${projectRef.current.activeSubtitleTemplate?.name || 'NONE'}`);
      }

      // Check if any segment has video ready — if not, hold the last good frame
      // to prevent black flashes at cut boundaries while video seeks.
      const anyVideoReady = activeSegments.some(s => {
        const media = projectRef.current.library.find(m => m.id === s.mediaId);
        if (media?.isImage) {
          const img = imageRefs.current.get(s.mediaId);
          return !!img && img.complete && img.naturalWidth > 0;
        }
        const v = videoRefs.current.get(s.id);
        return v && v.readyState >= 2;
      });

      if (anyVideoReady || activeSegments.length === 0) {
        // Clear to black only when we have video to draw (or no segments at all)
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, outputWidth, outputHeight);
      } else {
        // No video ready yet — redraw last good frame to avoid black flash
        ctx.drawImage(lastGoodFrame, 0, 0);
      }

      // Track drawn subtitles to prevent stacking when multiple segments
      // from the same source overlap (e.g. after filler removal)
      const drawnSubKeys = new Set<string>();

      activeSegments.forEach(activeSeg => {
        const mediaForSeg = projectRef.current.library.find(m => m.id === activeSeg.mediaId);
        const img = mediaForSeg?.isImage ? imageRefs.current.get(activeSeg.mediaId) : null;
        const vid = videoRefs.current.get(activeSeg.id);
        const clipTime = currentTime - activeSeg.timelineStart;
        const segDuration = activeSeg.endTime - activeSeg.startTime;

        // --- VIDEO DRAWING ---
        if ((vid && vid.readyState >= 2) || img) {
          const transform = getCombinedTransform(activeSeg.keyframes, clipTime, currentTime);
          const renderedMaskForExport = activeMaskForSegmentAtTime(projectRef.current.maskLayers, activeSeg.id, clipTime);
          const source = img || vid!;
          const sourceWidth = img?.naturalWidth || vid?.videoWidth || 0;
          const sourceHeight = img?.naturalHeight || vid?.videoHeight || 0;
          if (!sourceWidth || !sourceHeight) return;

          // --- Transition handling for export ---
          let transitionActive = false;
          let transitionProgress = 0;
          let activeTransition: Transition | undefined;
          let isTransitionIn = false;

          // Check intro transition
          if (activeSeg.transitionIn && clipTime < activeSeg.transitionIn.duration) {
            transitionActive = true;
            transitionProgress = Math.max(0, Math.min(1, clipTime / activeSeg.transitionIn.duration));
            activeTransition = activeSeg.transitionIn;
            isTransitionIn = true;
          }
          // Check outro transition
          if (activeSeg.transitionOut && clipTime > (segDuration - activeSeg.transitionOut.duration)) {
            transitionActive = true;
            const remaining = segDuration - clipTime;
            transitionProgress = 1 - Math.max(0, Math.min(1, remaining / activeSeg.transitionOut.duration));
            activeTransition = activeSeg.transitionOut;
            isTransitionIn = false;
          }

          // Color grading / correction for export
          const hasGrading = activeSeg.colorGrading && !isGradingDefault(activeSeg.colorGrading);
          const ccFilter = !hasGrading && activeSeg.colorCorrection && !isDefaultCC(activeSeg.colorCorrection)
            ? buildCanvasFilter(activeSeg.colorCorrection) : 'none';
          const ccAdvanced = !hasGrading && activeSeg.colorCorrection && needsAdvancedCorrection(activeSeg.colorCorrection);

          if (transitionActive && activeTransition && activeTransition.type !== 'NONE') {
            if (shouldLog) console.log(`[Export] Transition: ${activeTransition.type}, progress=${transitionProgress.toFixed(2)}, isIn=${isTransitionIn}`);
            // Draw video frame to reusable tmpCanvas (with transforms applied)
            tmpCtx.clearRect(0, 0, outputWidth, outputHeight);
            const coverScale = Math.max(outputWidth / sourceWidth, outputHeight / sourceHeight);
            const drawWidth = sourceWidth * coverScale;
            const drawHeight = sourceHeight * coverScale;
            tmpCtx.save();
            applyMaskClipToCanvas(tmpCtx, renderedMaskForExport, outputWidth, outputHeight);
            if (renderedMaskForExport) tmpCtx.globalAlpha = Math.max(0, Math.min(1, renderedMaskForExport.opacity / 100));
            if (ccFilter !== 'none') tmpCtx.filter = ccFilter;
            drawTransformedMedia(tmpCtx, source, outputWidth, outputHeight, drawWidth, drawHeight, transform);
            tmpCtx.restore();
            tmpCtx.filter = 'none';
            // Apply advanced pixel corrections (temperature/tint/gamma) or full grading
            if (hasGrading && activeSeg.colorGrading) {
              const imgData = tmpCtx.getImageData(0, 0, outputWidth, outputHeight);
              applyColorGradingToImageData(imgData, activeSeg.colorGrading);
              tmpCtx.putImageData(imgData, 0, 0);
            } else if (ccAdvanced && activeSeg.colorCorrection) {
              const imgData = tmpCtx.getImageData(0, 0, outputWidth, outputHeight);
              applyAdvancedCorrection(imgData, activeSeg.colorCorrection);
              tmpCtx.putImageData(imgData, 0, 0);
            }

            // For crossfade: use previous segment's last frame if available
            if (isTransitionIn) {
              const outFrame = (activeTransition.type === 'CROSSFADE' && prevSegmentCanvas) ? prevSegmentCanvas : null;
              renderTransitionCanvas({
                ctx, width: outputWidth, height: outputHeight,
                outFrame, inFrame: tmpCanvas,
                progress: transitionProgress, transition: activeTransition,
              });
            } else {
              renderTransitionCanvas({
                ctx, width: outputWidth, height: outputHeight,
                outFrame: tmpCanvas, inFrame: null,
                progress: transitionProgress, transition: activeTransition,
              });
              // Capture this frame for potential crossfade into next segment
              if (!prevSegmentCanvas) {
                prevSegmentCanvas = document.createElement('canvas');
                prevSegmentCanvas.width = outputWidth;
                prevSegmentCanvas.height = outputHeight;
              }
              const pCtx = prevSegmentCanvas.getContext('2d')!;
              pCtx.clearRect(0, 0, outputWidth, outputHeight);
              pCtx.drawImage(tmpCanvas, 0, 0);
            }
          } else {
            // Normal draw (no transition)
            ctx.save();
            if (ccFilter !== 'none') ctx.filter = ccFilter;
            const coverScale = Math.max(outputWidth / sourceWidth, outputHeight / sourceHeight);
            const drawWidth = sourceWidth * coverScale;
            const drawHeight = sourceHeight * coverScale;
            applyMaskClipToCanvas(ctx, renderedMaskForExport, outputWidth, outputHeight);
            if (renderedMaskForExport) ctx.globalAlpha = Math.max(0, Math.min(1, renderedMaskForExport.opacity / 100));
            drawTransformedMedia(ctx, source, outputWidth, outputHeight, drawWidth, drawHeight, transform);
            ctx.restore();
            ctx.filter = 'none';
            // Apply full color grading or advanced pixel corrections
            if (hasGrading && activeSeg.colorGrading) {
              const imgData = ctx.getImageData(0, 0, outputWidth, outputHeight);
              applyColorGradingToImageData(imgData, activeSeg.colorGrading);
              ctx.putImageData(imgData, 0, 0);
            } else if (ccAdvanced && activeSeg.colorCorrection) {
              const imgData = ctx.getImageData(0, 0, outputWidth, outputHeight);
              applyAdvancedCorrection(imgData, activeSeg.colorCorrection);
              ctx.putImageData(imgData, 0, 0);
            }

            // Capture current frame for potential crossfade with next segment
            if (!prevSegmentCanvas) {
              prevSegmentCanvas = document.createElement('canvas');
              prevSegmentCanvas.width = outputWidth;
              prevSegmentCanvas.height = outputHeight;
            }
            const pCtx = prevSegmentCanvas.getContext('2d')!;
            pCtx.clearRect(0, 0, outputWidth, outputHeight);
            pCtx.drawImage(ctx.canvas, 0, 0);
          }
        }

        // --- SUBTITLE DRAWING (outside vid.readyState guard — subtitles should render even if video is buffering) ---
        applyColorCorrectionToCanvasFrame(
          ctx,
          outputWidth,
          outputHeight,
          sequenceColorAtTime(
            projectRef.current.sequenceColorCorrection,
            projectRef.current.sequenceColorKeyframes,
            currentTime
          )
        );

        const media = projectRef.current.dialogueLayerVisible ? projectRef.current.library.find(m => m.id === activeSeg.mediaId) : null;
        if (media && media.analysis) {
          const mediaTime = activeSeg.startTime + clipTime;
          const subtitle = media.analysis.events.find(e =>
            e.type === 'dialogue' && mediaTime >= e.startTime && mediaTime < e.endTime
          );

          // Deduplicate: skip if this exact subtitle was already drawn by another segment
          const subKey = subtitle ? `${activeSeg.mediaId}_${subtitle.startTime}_${subtitle.endTime}` : null;
          const subAlreadyDrawn = subKey ? drawnSubKeys.has(subKey) : false;
          if (subKey) drawnSubKeys.add(subKey);

          if (shouldLog) {
            if (subtitle) {
              const subTemplate = subtitle.templateOverride || projectRef.current.activeSubtitleTemplate;
              const kwAnim = subtitle.keywordAnimation || subTemplate?.keywordAnimation || projectRef.current.activeKeywordAnimation || null;
              const hasOverride = !!subtitle.templateOverride;
              const overrideHasHF = !!subtitle.templateOverride?.hyperframes;
              const globalTpl = projectRef.current.activeSubtitleTemplate;
              const globalHasHF = !!globalTpl?.hyperframes;
              const templateSource = hasOverride ? 'EVENT_OVERRIDE' : (globalTpl ? 'GLOBAL' : 'NONE');
              console.log(`[Export] Subtitle: "${subtitle.details.slice(0, 50)}" | src=${templateSource} | template=${subTemplate?.name || 'NONE'} | hf=${!!subTemplate?.hyperframes} | override(has=${hasOverride}, hf=${overrideHasHF}, name=${subtitle.templateOverride?.name || '-'}) | global(name=${globalTpl?.name || '-'}, hf=${globalHasHF}) | hfSrc=${subTemplate?.hyperframes?.compositionSrc?.split('/').pop() || '-'} | frame=${Math.round((mediaTime - subtitle.startTime) * settings.fps)}`);
            } else {
              console.log(`[Export] No subtitle at mediaTime=${mediaTime.toFixed(3)}, events=${media.analysis.events.filter(e => e.type === 'dialogue').length}`);
            }
          }

          if (subtitle && !subAlreadyDrawn) {
            // Resolve template and style (same logic as viewport)
            const subTemplate = subtitle.templateOverride || projectRef.current.activeSubtitleTemplate;
            const sourceStyle = subtitle.styleOverride || projectRef.current.subtitleStyle;

            // Animation frame (local to subtitle event)
            const sourceTime = activeSeg.startTime + clipTime;
            const localFrame = Math.round((sourceTime - subtitle.startTime) * settings.fps);
            const timeOffset  = sourceTime - subtitle.startTime;
            const subtitleFadeOpacity = getDialogueFadeOpacity(subtitle, sourceTime);

            // ── Hyperframes canvas renderer ─────────────────────────────
            if (subTemplate?.hyperframes) {
              hfSubtitleDrawCount++;
              // Diagnostic: log first 5 HF renders (independent of frame number)
              if (hfSubtitleDrawCount <= 5) {
                console.log(`[HF Export #${hfSubtitleDrawCount}] frame=${exportFrameCount} subtitle="${subtitle.details.slice(0,30)}" | src=${subTemplate.hyperframes.compositionSrc.split('/').pop()} | timeOffset=${timeOffset.toFixed(3)} | mediaTime=${mediaTime.toFixed(3)}`);
                // TEMP DEBUG: yellow bar at TOP of frame — doesn't cover subtitle area.
                // Visible in exported video → confirms HF draw path IS being entered.
                // If you see yellow at the top but no captions at the bottom: renderer bug.
                // If you don't see yellow: subTemplate.hyperframes is falsy (template issue).
                ctx.save();
                ctx.resetTransform();
                ctx.globalAlpha = 1;
                ctx.globalCompositeOperation = 'source-over';
                ctx.fillStyle = '#ffff00';
                ctx.fillRect(0, 0, outputWidth, 40); // top 40px strip
                ctx.restore();
              }
              try {
                ctx.save();
                ctx.globalAlpha = subtitleFadeOpacity;
                drawHyperframesCaption({
                  ctx,
                  text: subtitle.details,
                  config: subTemplate.hyperframes,
                  timeOffset,
                  mediaTime,
                  subtitleStart: subtitle.startTime,
                  subtitleEnd: subtitle.endTime,
                  wordTimings: subtitle.wordTimings,
                  outputWidth,
                  outputHeight,
                  keyframes: subtitle.keyframes,
                  channelTime: timeOffset,
                });
                ctx.restore();
                // Pixel check: verify text was drawn in subtitle area
                if (hfSubtitleDrawCount <= 3) {
                  try {
                    const sampleX = Math.max(0, Math.round(outputWidth / 2 - 100));
                    const sampleY = Math.max(0, outputHeight - 200);
                    const pixels = ctx.getImageData(sampleX, sampleY, 200, 150);
                    let brightPixels = 0;
                    for (let pi = 0; pi < pixels.data.length; pi += 4) {
                      // Count bright (likely text) pixels: R>150 && G>150 && B>150
                      if (pixels.data[pi] > 150 && pixels.data[pi+1] > 150 && pixels.data[pi+2] > 150) brightPixels++;
                    }
                    console.log(`[HF Export #${hfSubtitleDrawCount}] Pixel check: ${brightPixels} bright pixels in subtitle zone (${sampleX},${sampleY} 200x150) — ${brightPixels > 0 ? 'TEXT VISIBLE ✓' : 'INVISIBLE ✗'}`);
                  } catch (_pixErr) { /* canvas may be tainted */ }
                }
              } catch (hfErr) {
                ctx.restore();
                console.error('[HF Export] drawHyperframesCaption threw:', hfErr);
                // Fallback: draw plain text so subtitle is never invisible
                ctx.save();
                ctx.globalAlpha = subtitleFadeOpacity;
                ctx.globalCompositeOperation = 'source-over';
                ctx.font = `bold ${Math.round(outputHeight * 0.074)}px Impact, Arial`;
                ctx.fillStyle = '#ffffff';
                ctx.strokeStyle = '#000000';
                ctx.lineWidth = Math.round(outputHeight * 0.003);
                ctx.lineJoin = 'round';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'alphabetic';
                ctx.shadowColor = '#000000';
                ctx.shadowBlur = 8;
                ctx.strokeText(subtitle.details, outputWidth / 2, outputHeight - Math.round(outputHeight * 0.074));
                ctx.fillText(subtitle.details, outputWidth / 2, outputHeight - Math.round(outputHeight * 0.074));
                ctx.restore();
              }
            } else {
              // ── Standard canvas subtitle renderer ───────────────────────

              // Calculate interpolated transform for this frame
              let kfTransform = { translateX: 0, translateY: 0, scale: 1, rotation: 0 };
              if (subtitle.keyframes && subtitle.keyframes.length > 0) {
                const subTime = sourceTime - subtitle.startTime;
                kfTransform = getInterpolatedTransform(subtitle.keyframes, subTime);
              }

              // Base offsets
              const evtTx = subtitle.translateX || 0;
              const evtTy = subtitle.translateY || 0;

              const subAnim = subTemplate?.animation || null;

              // Resolve keyword animation cascade
              const kwAnim = subtitle.keywordAnimation || subTemplate?.keywordAnimation || projectRef.current.activeKeywordAnimation || null;

              drawSubtitleOnCanvas({
                ctx,
                text: subtitle.details,
                style: sourceStyle,
                templateStyle: subTemplate?.style || null,
                animation: subAnim,
                frame: localFrame,
                fps: settings.fps,
                outputWidth,
                outputHeight,
                viewportSafeZoneHeight: safeZoneHeight,
                totalTx: evtTx + kfTransform.translateX,
                totalTy: evtTy + kfTransform.translateY,
                totalScale: kfTransform.scale,
                totalRotation: kfTransform.rotation,
                wordEmphases: subtitle.wordEmphases,
                keywordAnimation: kwAnim,
                wordTimings: subtitle.wordTimings,
                sourceTime,
                eventStartTime: subtitle.startTime,
                eventEndTime: subtitle.endTime,
                globalOpacity: subtitleFadeOpacity,
              });
            }
          }
        }
      });

      // --- TITLE DRAWING (outside segment loop — titles are global) ---
      const titleLayer = projectRef.current.titleLayer;
      if (titleLayer && projectRef.current.titlesLayerVisible && currentTime >= titleLayer.startTime && currentTime < titleLayer.endTime) {
        const titleStyle = titleLayer.style || projectRef.current.titleStyle;
        const titleTemplate = projectRef.current.activeTitleTemplate;
        const titleAnim = titleLayer.animation || titleTemplate?.animation || null;

        const titleClipTime = currentTime - titleLayer.startTime;
        const titleDuration = titleLayer.endTime - titleLayer.startTime;
        const titleLocalFrame = Math.round(titleClipTime * settings.fps);

        // Fade-in / fade-out opacity
        let titleOpacity = 1;
        if (titleLayer.fadeInDuration > 0 && titleClipTime < titleLayer.fadeInDuration) {
          titleOpacity = titleClipTime / titleLayer.fadeInDuration;
        }
        if (titleLayer.fadeOutDuration > 0 && titleClipTime > (titleDuration - titleLayer.fadeOutDuration)) {
          titleOpacity = (titleDuration - titleClipTime) / titleLayer.fadeOutDuration;
        }

        // Keyframe transforms
        let titleKfTransform = { translateX: 0, translateY: 0, scale: 1, rotation: 0 };
        if (titleLayer.keyframes && titleLayer.keyframes.length > 0) {
          titleKfTransform = getInterpolatedTransform(titleLayer.keyframes, titleClipTime);
        }

        if (shouldLog) {
          console.log(`[Export] Title: "${titleLayer.text.slice(0, 40)}" opacity=${titleOpacity.toFixed(2)} frame=${titleLocalFrame}`);
        }

        drawSubtitleOnCanvas({
          ctx,
          text: titleLayer.text,
          style: titleStyle as any,
          templateStyle: titleTemplate?.style || null,
          animation: titleAnim,
          frame: titleLocalFrame,
          fps: settings.fps,
          outputWidth,
          outputHeight,
          viewportSafeZoneHeight: safeZoneHeight,
          totalTx: titleKfTransform.translateX,
          totalTy: titleKfTransform.translateY,
          totalScale: titleKfTransform.scale,
          totalRotation: titleKfTransform.rotation,
          topOffset: (titleStyle as any).topOffset ?? 15,
          globalOpacity: titleOpacity,
        });
      }

      // --- GRAPHIC LAYERS DRAWING (DSL-driven independent overlays) ---
      const graphicLayers = projectRef.current.graphicLayers ?? [];
      if (graphicLayers.length > 0 && projectRef.current.graphicLayersVisible !== false) {
        drawGraphicLayers({
          ctx,
          layers: graphicLayers,
          mediaTime: currentTime,
          outputWidth,
          outputHeight,
        });
      }

      // Save this frame as the last good frame (for fallback at cut boundaries)
      if (anyVideoReady) {
        lastGoodCtx.clearRect(0, 0, outputWidth, outputHeight);
        lastGoodCtx.drawImage(canvas, 0, 0);
      }

      requestAnimationFrame(renderLoop);
    };

    // Preload any image-source graphic nodes so per-frame draws are synchronous
    if (projectRef.current.graphicLayers?.length) {
      await preloadGraphicImages(projectRef.current.graphicLayers);
    }

    renderLoop();
  };


  // Handlers
  const isAudioFile = (file: File) => (
    file.type.startsWith('audio/') ||
    /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|wma|aiff|aif)$/i.test(file.name)
  );
  const isImageFile = (file: File) => (
    file.type.startsWith('image/') ||
    /\.(jpg|jpeg|png|gif|webp|bmp|avif|heic|heif)$/i.test(file.name)
  );
  // Default duration shown for a still image when first imported. User can extend
  // it like any other clip by trimming on the timeline.
  const DEFAULT_IMAGE_DURATION = 5;

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []) as File[];
    const newItems: MediaItem[] = [];
    for (const file of files) {
      const url = URL.createObjectURL(file);
      const isAudioOnly = isAudioFile(file);
      const isImage = isImageFile(file);

      let duration = 10;
      if (isImage) {
        // Just probe the image to confirm it loads (and so the URL stays valid).
        // Duration is virtual — defaults to DEFAULT_IMAGE_DURATION.
        const img = new Image();
        img.src = url;
        try {
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error(`Failed to load image: ${file.name}`));
          });
          duration = DEFAULT_IMAGE_DURATION;
        } catch (e) {
          console.warn('[Import] Image load failed:', e);
          continue;
        }
      } else {
        // Use <audio> for audio files, <video> for video files
        const el = document.createElement(isAudioOnly ? 'audio' : 'video');
        el.src = url;
        await new Promise(r => el.onloadedmetadata = r);
        duration = (el.duration && isFinite(el.duration)) ? el.duration : 10;
      }

      newItems.push({
        id: Math.random().toString(36).substr(2, 9),
        file,
        url,
        duration,
        name: file.name,
        analysis: null,
        isAudioOnly,
        isImage,
      });
    }
    // Persist blobs to IndexedDB BEFORE updating project state so they're
    // guaranteed to exist if the user saves + refreshes immediately after upload.
    await Promise.all(newItems.map(item =>
      item.file ? contentDB.saveMediaBlob(item.id, item.file).catch(e => console.warn('[MediaBlob] save failed:', e)) : Promise.resolve()
    ));
    setProject(prev => ({ ...prev, library: [...prev.library, ...newItems] }));
  };

  // Extract YouTube video ID from URL (client-side helper)
  const extractYoutubeVideoId = (url: string): string | null => {
    const patterns = [
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
      /^([a-zA-Z0-9_-]{11})$/,
    ];
    for (const p of patterns) {
      const m = url.match(p);
      if (m) return m[1];
    }
    return null;
  };

  const handleYoutubeImport = async (url: string, download: boolean, manualFile?: File) => {
    console.log('[Import] Starting import...', { url, download, manualFile });
    setStatus(ProcessingStatus.TRANSCRIBING);
    try {
      if (!download && manualFile && !url.trim()) {
        const localVideoId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        const videoTitle = manualFile.name.replace(/\.[^.]+$/, '') || manualFile.name;
        const videoUrl = URL.createObjectURL(manualFile);

        const cacheData = await uploadLocalVideoToCache(localVideoId, manualFile);

        const video = document.createElement('video');
        video.src = videoUrl;
        let duration = 10;
        try {
          await new Promise((resolve) => {
            const timeout = setTimeout(() => resolve(null), 5000);
            video.onloadedmetadata = () => { clearTimeout(timeout); resolve(null); };
            video.onerror = () => { clearTimeout(timeout); resolve(null); };
          });
          if (video.duration && isFinite(video.duration)) duration = video.duration;
        } catch { /* keep fallback duration */ }

        const newItem: MediaItem = {
          id: Math.random().toString(36).substr(2, 9),
          file: manualFile,
          url: videoUrl,
          duration,
          name: videoTitle,
          youtubeVideoId: cacheData.videoId || localVideoId,
          transcriptSource: 'none',
          analysis: {
            summary: 'Imported local video. Transcribe with AssemblyAI to generate word-level timings.',
            events: [],
            generatedAt: new Date()
          }
        };

        setProject(prev => ({ ...prev, library: [...prev.library, newItem] }));
        contentDB.saveMediaBlob(newItem.id, manualFile).catch(e => console.warn('[MediaBlob] save failed:', e));
        setSelectedMediaId(newItem.id);
        setActiveRightTab('transcript');
        setShowYoutubeModal(false);
        console.log('[Import] Local file import complete!');
        setStatus(ProcessingStatus.IDLE);
        return;
      }

      const videoId = extractYoutubeVideoId(url);

      // Check local cache first (skip YouTube entirely if cached)
      if (videoId && download) {
        try {
          const cacheRes = await fetch(`/api/local-cache?videoId=${videoId}`);
          const cache = await cacheRes.json();

          if (cache.hasVideo) {
            console.log(`[Import] Found local cache for ${videoId}. Loading locally...`);

            // Load video from local cache
            const localVideoRes = await fetch(`/api/local-video?videoId=${videoId}`);
            if (localVideoRes.ok) {
              const blob = await localVideoRes.blob();
              const videoUrl = URL.createObjectURL(blob);
              let videoTitle = "YouTube Video";

              // Load cached AssemblyAI transcript if available
              let processedEvents: AnalysisEvent[] = [];
              let transcriptSource: 'youtube' | 'assemblyai' | 'none' = 'none';

              if (cache.hasTranscript) {
                try {
                  const transcriptRes = await fetch(`/api/local-transcript?videoId=${videoId}`);
                  const cachedTranscript = await transcriptRes.json();
                  if (cachedTranscript.events && cachedTranscript.events.length > 0) {
                    processedEvents = cachedTranscript.events;
                    transcriptSource = (cachedTranscript.source as any) || 'assemblyai';
                    console.log(`[Import] Loaded cached ${transcriptSource} transcript: ${processedEvents.length} events`);
                  }
                } catch (e) {
                  console.warn('[Import] Failed to load cached transcript:', e);
                }
              }

              // If no cached transcript, try YouTube transcript as fallback
              if (processedEvents.length === 0) {
                try {
                  const ytResult = await fetchYoutubeTranscript(url);
                  processedEvents = ytResult.events;
                  videoTitle = ytResult.title;
                  transcriptSource = 'youtube';
                } catch { /* will have no transcript */ }
              }

              // Get duration
              const video = document.createElement('video');
              video.src = videoUrl;
              let duration = 0;
              try {
                await new Promise((resolve) => {
                  const timeout = setTimeout(() => resolve(null), 5000);
                  video.onloadedmetadata = () => { clearTimeout(timeout); resolve(null); };
                  video.onerror = () => { clearTimeout(timeout); resolve(null); };
                });
                duration = video.duration || 0;
              } catch { /* ignore */ }
              if (!duration || isNaN(duration)) {
                duration = processedEvents.length > 0 ? processedEvents[processedEvents.length - 1].endTime : 10;
              }

              const file = new File([blob], `${videoTitle}.mp4`, { type: 'video/mp4' });
              const newItem: MediaItem = {
                id: Math.random().toString(36).substr(2, 9),
                file, url: videoUrl, duration, name: videoTitle,
                youtubeVideoId: videoId,
                transcriptSource,
                analysis: processedEvents.length > 0 ? { summary: `Loaded from local cache (${transcriptSource})`, events: processedEvents, generatedAt: new Date() } : null,
              };

              setProject(prev => ({ ...prev, library: [...prev.library, newItem] }));
              if (newItem.file) contentDB.saveMediaBlob(newItem.id, newItem.file).catch(e => console.warn('[MediaBlob] save failed:', e));
              setSelectedMediaId(newItem.id);
              setActiveRightTab('transcript');
              setShowYoutubeModal(false);
              console.log('[Import] Import from local cache complete!');
              setStatus(ProcessingStatus.IDLE);
              return;
            }
          }
        } catch (cacheErr) {
          console.warn('[Import] Local cache check failed (continuing with YouTube):', cacheErr);
        }
      }

      // Standard YouTube import flow (no local cache)
      let processedEvents: AnalysisEvent[] = [];
      let videoTitle = "YouTube Video";
      let transcriptWarning = '';

      try {
        const ytResult = await fetchYoutubeTranscript(url);
        processedEvents = ytResult.events;
        videoTitle = ytResult.title;
        if (ytResult.warning) transcriptWarning = ytResult.warning;
      } catch (transcriptErr) {
        transcriptWarning = transcriptErr instanceof Error ? transcriptErr.message : String(transcriptErr);
        console.warn('[Import] Transcript fetch failed (continuing without transcript):', transcriptWarning);
      }

      // 2. Handle Media (Download or Upload placeholder)
      let file: File;
      let videoUrl: string;
      let cachedVideoId: string | undefined;

      if (download) {
        console.log('[Import] Starting download fetch...');
        const downloadRes = await fetch(`/api/download?url=${encodeURIComponent(url)}&_t=${Date.now()}`);
        console.log('[Import] Download response status:', downloadRes.status);

        if (!downloadRes.ok) {
          const errText = await downloadRes.text();
          throw new Error(`Download failed: ${downloadRes.status} ${errText}`);
        }

        console.log('[Import] Download starting blob conversion...');
        const blob = await downloadRes.blob();
        console.log('[Import] Blob received size:', blob.size);

        file = new File([blob], `${videoTitle}.mp4`, { type: 'video/mp4' });
        videoUrl = URL.createObjectURL(blob);
      } else if (manualFile) {
        file = manualFile;
        videoUrl = URL.createObjectURL(manualFile);
        const localCacheId = videoId || `local_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        const cacheData = await uploadLocalVideoToCache(localCacheId, manualFile);
        cachedVideoId = cacheData.videoId || localCacheId;
      } else {
        alert("For manual mode, please select a file.");
        setStatus(ProcessingStatus.IDLE);
        return;
      }

      console.log('[Import] Getting video duration...');
      const video = document.createElement('video');
      video.src = videoUrl;

      let duration = 0;
      try {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => resolve(null), 5000);
          video.onloadedmetadata = () => { clearTimeout(timeout); resolve(null); };
          video.onerror = () => { clearTimeout(timeout); reject(new Error('Video format not supported or corrupt')); };
        });
        duration = video.duration || 0;
      } catch (e) {
        console.warn('Could not determine video duration:', e);
      }
      console.log('[Import] Duration determined:', duration);

      if (!duration || isNaN(duration)) {
        duration = processedEvents.length > 0 ? processedEvents[processedEvents.length - 1].endTime : 10;
      }

      const newItem: MediaItem = {
        id: Math.random().toString(36).substr(2, 9),
        file,
        url: videoUrl,
        duration: duration,
        name: videoTitle,
        youtubeVideoId: cachedVideoId || videoId || undefined,
        transcriptSource: processedEvents.length > 0 ? 'youtube' : 'none',
        analysis: {
          summary: "Imported from YouTube",
          events: processedEvents,
          generatedAt: new Date()
        }
      };

      setProject(prev => ({ ...prev, library: [...prev.library, newItem] }));
      if (newItem.file) contentDB.saveMediaBlob(newItem.id, newItem.file).catch(e => console.warn('[MediaBlob] save failed:', e));
      setSelectedMediaId(newItem.id);
      setActiveRightTab('transcript');
      setShowYoutubeModal(false);
      console.log('[Import] Import complete!');

      if (transcriptWarning) {
        setTimeout(() => {
          alert(`Video imported, but transcript could not be fetched.\n\nReason: ${transcriptWarning}\n\nTip: Try updating yt-dlp ("yt-dlp -U" in terminal), or upload a YouTube cookie export in the import dialog's Advanced Options. Any filename is fine; .txt and .json exports are accepted.`);
        }, 100);
      }

    } catch (e) {
      console.error('[Import] Error:', e);
      alert(`Import failed: ${e instanceof Error ? e.message : 'Unknown error'}`);
    } finally {
      setStatus(ProcessingStatus.IDLE);
    }
  };

  // Helper: Fetch and process YouTube transcript
  const fetchYoutubeTranscript = async (url: string): Promise<{ events: AnalysisEvent[]; title: string; warning?: string }> => {
    console.log('[Import] Fetching transcript...');
    const transcriptRes = await fetch(`/api/transcript?url=${encodeURIComponent(url)}&_t=${Date.now()}`);
    const transcriptData = await transcriptRes.json();

    if (transcriptData.error) {
      return { events: [], title: "YouTube Video", warning: transcriptData.error };
    }

    const videoTitle = transcriptData.title || "YouTube Video";
    const events: AnalysisEvent[] = [];
    let warning: string | undefined;

    if (transcriptData.segments && transcriptData.segments.length > 0) {
      transcriptData.segments.forEach((seg: any) => {
        let text = seg.text || "";
        text = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (!text) return;

        const words = text.split(/\s+/);
        const segDurationMs = Math.abs(Number(seg.duration));
        const segStartMs = Number(seg.start);

        const rawWordTimings = Array.isArray(seg.wordTimings) && seg.wordTimings.length > 0
          ? seg.wordTimings
          : seg.isKaraoke
            ? [{ text, start: segStartMs, end: segStartMs + segDurationMs, confidence: 1 }]
            : [];

        if (rawWordTimings.length > 0) {
          rawWordTimings.forEach((wt: any) => {
            const wordText = String(wt.text || '').trim();
            const wordStart = Number(wt.start);
            const wordEnd = Number(wt.end);
            if (!wordText || !Number.isFinite(wordStart) || !Number.isFinite(wordEnd) || wordEnd <= wordStart) return;
            events.push({
              type: 'dialogue',
              startTime: wordStart,
              endTime: wordEnd,
              label: 'speech',
              details: wordText,
              wordTimings: [{ text: wordText, start: wordStart, end: wordEnd, confidence: wt.confidence ?? 1 }]
            });
          });
        } else if (words.length > 1) {
          const durationPerWord = segDurationMs / words.length;
          words.forEach((w: string, i: number) => {
            events.push({ type: 'dialogue', startTime: segStartMs + (i * durationPerWord), endTime: segStartMs + ((i + 1) * durationPerWord), label: 'speech', details: w });
          });
        } else {
          events.push({ type: 'dialogue', startTime: segStartMs, endTime: segStartMs + segDurationMs, label: 'speech', details: text });
        }
      });
    } else {
      warning = 'No caption segments found for this video.';
    }

    // Post-Process: Combine rapid/short words into readable "Slides"
    const processedEvents: AnalysisEvent[] = [];
    if (events.length > 0) {
      let buffer: AnalysisEvent[] = [events[0]];
      for (let i = 1; i < events.length; i++) {
        const current = events[i];
        const prev = buffer[buffer.length - 1];
        const isContiguous = (current.startTime - prev.endTime) < 0.1;
        const bufferDuration = prev.endTime - buffer[0].startTime;
        const combinedDuration = current.endTime - buffer[0].startTime;
        const wordCount = buffer.length;

        const isDuplicate = current.details.trim().toLowerCase() === prev.details.trim().toLowerCase();
        const isOverlap = current.startTime < prev.endTime;
        if (isDuplicate && isOverlap) { prev.endTime = Math.max(prev.endTime, current.endTime); continue; }

        if (isContiguous && (bufferDuration < 0.5 || wordCount < 3) && combinedDuration < 1.2) {
          buffer.push(current);
        } else {
          processedEvents.push({ type: 'dialogue', startTime: buffer[0].startTime, endTime: buffer[buffer.length - 1].endTime, label: 'speech', details: buffer.map(e => e.details).join(' ') });
          buffer = [current];
        }
      }
      if (buffer.length > 0) {
        processedEvents.push({ type: 'dialogue', startTime: buffer[0].startTime, endTime: buffer[buffer.length - 1].endTime, label: 'speech', details: buffer.map(e => e.details).join(' ') });
      }
    }

    return { events: processedEvents, title: videoTitle, warning };
  };

  // Transcribe media with AssemblyAI (SSE progress)
  const handleTranscribeWithAssemblyAI = async (mediaId: string) => {
    const item = project.library.find(m => m.id === mediaId);
    if (!item) return;

    // Update job status
    setTranscriptionJobs(prev => {
      const next = new Map(prev);
      next.set(mediaId, { status: 'starting', mediaId });
      return next;
    });

    try {
      let response: Response;

      if (item.youtubeVideoId) {
        // YouTube video — use locally cached file via videoId
        const formData = new FormData();
        formData.append('videoId', item.youtubeVideoId);
        response = await fetch('/api/transcribe', { method: 'POST', body: formData });
      } else {
        // Local file upload — send the file itself
        const formData = new FormData();
        formData.append('file', item.file);
        response = await fetch('/api/transcribe', { method: 'POST', body: formData });
      }

      if (!response.ok && !response.headers.get('content-type')?.includes('text/event-stream')) {
        const err = await response.json();
        throw new Error(err.error || 'Transcription request failed');
      }

      // Read SSE stream
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      if (!reader) throw new Error('No response stream');

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const data = JSON.parse(line.slice(6));

            // Update job progress
            setTranscriptionJobs(prev => {
              const next = new Map(prev);
              next.set(mediaId, { status: data.status, progress: data.detail, mediaId });
              return next;
            });

            if (data.status === 'completed' && data.events) {
              if (data.cost?.estimatedCost) {
                const durationSec = Number(data.cost.durationSec || 0);
                const usageDescription = durationSec > 0
                  ? `${Math.round(durationSec)} sec @ $${Number(data.cost.rateUsdPerHour || 0).toFixed(2)}/hr`
                  : 'AssemblyAI completed transcription';
                trackExternalCost(
                  'AssemblyAI Transcription',
                  data.cost.model || 'universal-3-pro',
                  Number(data.cost.estimatedCost),
                  usageDescription,
                  data.cost.billingUrl
                );
              }

              // Hot-swap transcript events on the MediaItem
              setProject(prev => ({
                ...prev,
                library: prev.library.map(m =>
                  m.id === mediaId
                    ? {
                      ...m,
                      transcriptSource: 'assemblyai' as const,
                      analysis: {
                        summary: `Transcribed with AssemblyAI (${data.wordCount} words)`,
                        events: data.events,
                        generatedAt: new Date(),
                      },
                    }
                    : m
                ),
              }));

              // Clean up job after a delay
              setTimeout(() => {
                setTranscriptionJobs(prev => {
                  const next = new Map(prev);
                  next.delete(mediaId);
                  return next;
                });
              }, 3000);
            }

            if (data.status === 'error') {
              throw new Error(data.detail || 'Transcription failed');
            }
          } catch (parseErr) {
            if (parseErr instanceof Error && parseErr.message !== 'Transcription failed' && !parseErr.message.startsWith('AssemblyAI')) {
              console.warn('[Transcribe] SSE parse error:', parseErr);
            } else {
              throw parseErr;
            }
          }
        }
      }
    } catch (err) {
      console.error('[Transcribe] Error:', err);
      alert(`Transcription failed: ${err instanceof Error ? err.message : 'Unknown error'}`);

      setTranscriptionJobs(prev => {
        const next = new Map(prev);
        next.set(mediaId, { status: 'error', progress: err instanceof Error ? err.message : 'Unknown error', mediaId });
        return next;
      });

      // Clean up error state after a delay
      setTimeout(() => {
        setTranscriptionJobs(prev => {
          const next = new Map(prev);
          next.delete(mediaId);
          return next;
        });
      }, 5000);
    }
  };

  // Add a saved music-library track to the current timeline as an audio clip.
  // Fetches the file from the server, builds an audio MediaItem, persists the blob,
  // and drops it on an audio track via the existing import path.
  const handleAddMusicTrackToTimeline = async (track: MusicTrack) => {
    try {
      const resp = await fetch(track.url);
      if (!resp.ok) throw new Error('Could not load track from library');
      const blob = await resp.blob();
      const file = new File([blob], `${track.name}.mp3`, { type: blob.type || 'audio/mpeg' });
      const url = URL.createObjectURL(file);
      let duration = track.durationSec || 30;
      try {
        const el = document.createElement('audio');
        el.src = url;
        await new Promise<void>((r) => { el.onloadedmetadata = () => r(); el.onerror = () => r(); });
        if (el.duration && isFinite(el.duration)) duration = el.duration;
      } catch {}
      const item: MediaItem = {
        id: Math.random().toString(36).substr(2, 9),
        file,
        url,
        duration,
        name: track.name,
        analysis: null,
        isAudioOnly: true,
      };
      await contentDB.saveMediaBlob(item.id, file).catch(e => console.warn('[Music] blob save failed:', e));
      setProject(prev => ({ ...prev, library: [...prev.library, item] }));
      // Defer so the new library item is in state before we place it on the timeline.
      setTimeout(() => handleAddToTimeline(item, 'audio'), 0);
    } catch (e: any) {
      alert('Could not add track: ' + (e.message || e));
    }
  };

  const handleAddToTimeline = (item: MediaItem, importMode: 'both' | 'video' | 'audio' = 'both') => {
    // Snapshot before inserting so the add can be undone
    pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });

    const insertionTime = project.currentTime;
    const isImage = !!item.isImage || isImageFile(item.file);
    const isAudio = !isImage && (importMode === 'audio' || !!item.isAudioOnly || isAudioFile(item.file));
    const videoOnly = importMode === 'video' || isImage;

    let targetTrack = 0;

    if (selectedInsertTrack !== null && !isAudio) {
      // User has locked a specific video track — insert there at the cursor
      targetTrack = selectedInsertTrack;
    } else if (isAudio) {
      const usedTracks = project.segments.map(s => s.track || 0);
      targetTrack = usedTracks.length > 0 ? Math.max(...usedTracks) + 1 : 1;
    } else {
      // Default: place on a new track above all existing video tracks
      const existingVideoTracks = project.segments
        .filter(s => s.type !== 'audio')
        .map(s => s.track);
      targetTrack = existingVideoTracks.length > 0 ? Math.max(...existingVideoTracks) + 1 : 0;
    }

    const newSeg: Segment = {
      id: Math.random().toString(36).substr(2, 9),
      type: isAudio ? 'audio' : undefined,
      mediaId: item.id,
      startTime: 0,
      endTime: item.duration,
      timelineStart: insertionTime,
      track: targetTrack,
      description: item.name,
      color: `hsl(${Math.random() * 360}, 60%, 40%)`,
      // Video-only and still images have no linked audio lane.
      ...(videoOnly ? { audioLinked: false } : {}),
    };
    setProject(prev => ({ ...prev, segments: [...prev.segments, newSeg] }));
    safeSetTimelineZoom(1);

    // Auto-center person at start and end of the clip (if enabled)
    if (autoCenterOnImport && !isAudio) {
      setTimeout(() => autoCenterSegment(newSeg.id, newSeg.startTime, newSeg.endTime, newSeg.timelineStart), 0);
    }
  };

  const handleSwapMedia = (newItem: MediaItem) => {
    if (selectedSegmentIds.length !== 1) return;
    pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });
    const segId = selectedSegmentIds[0];
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segId
          ? { ...s, mediaId: newItem.id, startTime: 0, endTime: newItem.duration, description: newItem.name }
          : s
      )
    }));
  };

  const handleAddStockToLibrary = async (downloadUrl: string, name: string, duration: number, isPhoto: boolean) => {
    try {
      const proxyUrl = `/api/pexels/download?url=${encodeURIComponent(downloadUrl)}`;
      const response = await fetch(proxyUrl);
      if (!response.ok) throw new Error('Download failed');
      const blob = await response.blob();
      const file = new File([blob], name + (isPhoto ? '.jpg' : '.mp4'), {
        type: isPhoto ? 'image/jpeg' : 'video/mp4'
      });
      const url = URL.createObjectURL(blob);

      const newItem: MediaItem = {
        id: Math.random().toString(36).substr(2, 9),
        file,
        url,
        duration,
        name,
        analysis: null,
        isImage: isPhoto,
      };

      setProject(prev => ({
        ...prev,
        library: [...prev.library, newItem]
      }));
      if (newItem.file) contentDB.saveMediaBlob(newItem.id, newItem.file).catch(e => console.warn('[MediaBlob] save failed:', e));

      handleAddToTimeline(newItem);
    } catch (err) {
      console.error('Stock download error:', err);
      alert('Failed to download stock clip. Try again.');
    }
  };

  const handleInsertBlank = (insertionTime: number) => {
    const duration = 2; // Default 2 seconds for a blank card
    let targetTrack = 0;
    while (true) {
      const collision = project.segments.some(s =>
        s.track === targetTrack &&
        !(s.timelineStart + (s.endTime - s.startTime) <= insertionTime + 0.01 ||
          s.timelineStart >= insertionTime + duration - 0.01)
      );
      if (!collision) break;
      targetTrack++;
      if (targetTrack > 10) break; // Arbitrary high limit
    }

    const newBlankSeg: Segment = {
      id: Math.random().toString(36).substr(2, 9),
      type: 'blank',
      mediaId: '', // Blanks don't have underlying media
      startTime: 0,
      endTime: duration,
      timelineStart: insertionTime,
      track: targetTrack,
      description: 'Blank Dialog',
      customText: '',
      color: '#444444' // Neutral dark gray for blanks
    };

    pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });
    setProject(prev => ({ ...prev, segments: [...prev.segments, newBlankSeg] }));
  };

  const handleInsertTitle = (insertionTime: number = project.currentTime) => {
    setProject(prev => ({
      ...prev,
      titleLayer: prev.titleLayer ? prev.titleLayer : {
        id: `title-${Date.now()}`,
        text: 'New Title',
        startTime: insertionTime,
        endTime: insertionTime + 3,
        fadeInDuration: 0.2,
        fadeOutDuration: 0.2,
      },
    }));
    setIsTitleSelected(true);
  };

  const handleInsertDialogue = (insertionTime: number = project.currentTime) => {
    // Find media under playhead
    const topSeg = project.segments
      .filter(s => s.timelineStart <= insertionTime && (s.timelineStart + s.endTime - s.startTime) > insertionTime)
      .sort((a, b) => b.track - a.track)[0];

    if (!topSeg || topSeg.type === 'blank') {
      alert("Please place the playhead over a valid media clip to insert a dialogue.");
      return;
    }

    setProject(prev => {
      const mediaIndex = prev.library.findIndex(m => m.id === topSeg.mediaId);
      if (mediaIndex === -1) return prev;

      const sourceTime = topSeg.startTime + (insertionTime - topSeg.timelineStart);

      const newLib = [...prev.library];
      const currentMedia = newLib[mediaIndex];
      const newAnalysis = currentMedia.analysis ? { ...currentMedia.analysis } : { events: [], summary: '', generatedAt: new Date() };
      if (!newAnalysis.events) newAnalysis.events = [];

      const newEvent: AnalysisEvent = {
        startTime: sourceTime,
        endTime: sourceTime + 2,
        type: 'dialogue',
        label: 'Unknown',
        details: 'New Dialogue',
      };

      newAnalysis.events = [...newAnalysis.events, newEvent].sort((a, b) => a.startTime - b.startTime);
      newLib[mediaIndex] = { ...currentMedia, analysis: newAnalysis as any };
      return { ...prev, library: newLib };
    });
  };

  // ============ TRACKING PANEL HANDLERS ============
  const TRACKER_COLORS = ['#00ff00', '#00ffff', '#ff00ff', '#ffff00', '#ff9900', '#adff2f', '#00bfff'];

  const handlePlaceTracker = (videoX: number, videoY: number) => {
    if (!primarySelectedSegment) return;
    const trackers = primarySelectedSegment.trackers || [];
    const newTracker: VibeCutTracker = {
      id: `tracker_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      color: TRACKER_COLORS[trackers.length % TRACKER_COLORS.length],
      x: videoX,
      y: videoY,
      patchSize: 32,
      searchWindow: 60,
      sensitivity: 50,
      type: trackingMode === 'placing-stabilizer' ? 'stabilizer' : 'parent',
      isActive: true,
    };

    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === primarySelectedSegment.id
          ? { ...s, trackers: [...(s.trackers || []), newTracker] }
          : s
      ),
    }));

    // Capture template from current video frame
    const videoEl = videoRefs.current.get(primarySelectedSegment.id);
    if (videoEl) {
      captureTemplateFromVideo(newTracker, videoEl, trackingTemplatesRef.current);
    }

    setSelectedTrackerId(newTracker.id);
    setTrackingMode('reviewing'); // Exit placement mode after placing
  };

  const handleTrackerDrag = (trackerId: string, newVideoX: number, newVideoY: number) => {
    if (!primarySelectedSegment) return;
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === primarySelectedSegment.id
          ? {
            ...s,
            trackers: (s.trackers || []).map((t: VibeCutTracker) => t.id === trackerId ? { ...t, x: newVideoX, y: newVideoY } : t),
            // Clear tracking data when tracker is repositioned — old data is no longer valid
            trackingData: undefined,
          }
          : s
      ),
    }));
    // Re-capture template at new position
    const videoEl = videoRefs.current.get(primarySelectedSegment.id);
    const tracker = primarySelectedSegment.trackers?.find(t => t.id === trackerId);
    if (videoEl && tracker) {
      captureTemplateFromVideo({ ...tracker, x: newVideoX, y: newVideoY }, videoEl, trackingTemplatesRef.current);
    }
  };

  const handleUpdateTracker = (segmentId: string, trackerId: string, updates: Partial<VibeCutTracker>) => {
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId
          ? {
            ...s,
            trackers: (s.trackers || []).map((t: VibeCutTracker) => t.id === trackerId ? { ...t, ...updates } : t),
            // Don't clear tracking data when settings change — existing data is still valid
            // for display/review. Template re-capture handles future tracking runs.
          }
          : s
      ),
    }));
    // Re-capture template when patch size changes (for future tracking runs)
    if (updates.patchSize !== undefined) {
      const segment = project.segments.find(s => s.id === segmentId);
      const tracker = segment?.trackers?.find(t => t.id === trackerId);
      const videoEl = videoRefs.current.get(segmentId);
      if (tracker && videoEl) {
        captureTemplateFromVideo({ ...tracker, ...updates }, videoEl, trackingTemplatesRef.current);
      }
    }
  };

  const handleDeleteTracker = (segmentId: string, trackerId: string) => {
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId
          ? {
            ...s,
            trackers: (s.trackers || []).filter((t: VibeCutTracker) => t.id !== trackerId),
            trackingData: (s.trackingData || []).map(frame => ({
              ...frame,
              trackers: frame.trackers.filter(t => t.id !== trackerId),
            })),
          }
          : s
      ),
    }));
    trackingTemplatesRef.current.delete(trackerId);
    if (selectedTrackerId === trackerId) setSelectedTrackerId(null);
  };

  const handleClearTrackingData = (segmentId: string) => {
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId ? { ...s, trackingData: undefined } : s
      ),
    }));
    setTrackingMode('reviewing');
  };

  const handleClearTracking = (segmentId: string) => {
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s =>
        s.id === segmentId ? { ...s, trackers: [], trackingData: undefined } : s
      ),
    }));
    setSelectedTrackerId(null);
    setTrackingMode('idle');
    trackingTemplatesRef.current.clear();
  };

  const handleStartTracking = async (segmentId: string) => {
    const segment = project.segments.find(s => s.id === segmentId);
    if (!segment || !segment.trackers?.length) return;

    const videoEl = videoRefs.current.get(segmentId);
    if (!videoEl) return;

    // Stop playback — tracking service owns the video element
    setProject(prev => ({ ...prev, isPlaying: false }));

    // Create abort controller
    const abort = new AbortController();
    trackingAbortRef.current = abort;

    // Resume support: if we have existing tracking data, continue from last frame
    // Fresh start: begin from the current viewing time (where the user placed trackers),
    // NOT segment.startTime — avoids seeking away from the placement frame & using wrong template
    const existingData = segment.trackingData || [];
    const isResuming = existingData.length > 0;
    const currentMediaTime = segment.startTime + (project.currentTime - segment.timelineStart);
    const resumeTime = isResuming
      ? existingData[existingData.length - 1].time
      : Math.max(segment.startTime, Math.min(segment.endTime, currentMediaTime));

    // If resuming, update tracker positions to their last known positions
    // so the service initializes from the right spot
    let trackersForService = segment.trackers;
    if (isResuming) {
      const lastFrame = existingData[existingData.length - 1];
      trackersForService = segment.trackers.map((t: VibeCutTracker) => {
        const lastPos = lastFrame.trackers.find((ft: { id: string; x: number; y: number }) => ft.id === t.id);
        return lastPos ? { ...t, x: lastPos.x, y: lastPos.y } : t;
      });
    }

    setTrackingMode('tracking');
    setTrackingProgress({ progress: 0, label: isResuming ? 'Resuming...' : 'Starting...' });

    // Accumulate frames locally, flush to state periodically to reduce re-render churn
    let pendingFrames: typeof existingData = [];
    let lastFlushTime = 0;
    const FLUSH_INTERVAL = 300; // ms — flush state every 300ms

    const flushFrames = () => {
      if (pendingFrames.length === 0) return;
      const framesToFlush = pendingFrames;
      pendingFrames = [];
      const lastFrame = framesToFlush[framesToFlush.length - 1];
      setProject((prev: ProjectState) => ({
        ...prev,
        currentTime: segment.timelineStart + (lastFrame.time - segment.startTime),
        segments: prev.segments.map(s =>
          s.id === segmentId
            ? { ...s, trackingData: [...(s.trackingData || []), ...framesToFlush] }
            : s
        ),
      }));
    };

    try {
      const results = await trackManualTrackers(
        videoEl,
        { startTime: resumeTime, endTime: segment.endTime },
        trackersForService,
        trackingTemplatesRef.current,
        {
          onProgress: (p, l) => setTrackingProgress({ progress: p, label: l }),
          onFrame: (frame) => {
            pendingFrames.push(frame);
            const now = performance.now();
            if (now - lastFlushTime > FLUSH_INTERVAL) {
              lastFlushTime = now;
              flushFrames();
            }
          },
          signal: abort.signal,
        }
      );

      // Final flush + complete data
      const allData = [...existingData, ...results.slice(isResuming ? 1 : 0)];
      setProject(prev => ({
        ...prev,
        segments: prev.segments.map(s =>
          s.id === segmentId ? { ...s, trackingData: allData } : s
        ),
      }));
      setTrackingMode('reviewing');
    } catch (e) {
      // Flush any pending frames on abort/error
      flushFrames();
      if (abort.signal.aborted) {
        setTrackingMode('reviewing');
      } else {
        console.error('[Tracking] Failed:', e);
        setTrackingMode('reviewing');
      }
    } finally {
      setTrackingProgress(null);
      trackingAbortRef.current = null;
    }
  };

  const handleStopTracking = () => {
    trackingAbortRef.current?.abort();
  };

  // ── Head Pivot Tracking ──
  const handleTrackHeadPivot = async (segmentId: string, applyToAll: boolean) => {
    const targetSegments = applyToAll
      ? project.segments.filter(s => selectedSegmentIds.includes(s.id))
      : project.segments.filter(s => s.id === segmentId);

    if (targetSegments.length === 0) return;

    // Determine crop aspect ratio from current viewport/export settings
    const arPreset = ASPECT_RATIO_PRESETS[viewportSettings.previewAspectRatio];
    const cropAR = arPreset ? arPreset.ratio : 9 / 16;

    for (const seg of targetSegments) {
      const media = project.library.find(m => m.id === seg.mediaId);
      const videoEl = videoRefs.current.get(seg.id);
      if (!videoEl) {
        console.warn('[App] handleTrackHeadPivot: no video element for segment', seg.id);
        continue;
      }

      setPivotTrackingProgress({ progress: 0, label: 'Starting head tracker...' });

      const pivotKfs = await trackHeadForPivot(
        media?.file ?? null,
        videoEl,
        { startTime: seg.startTime, endTime: seg.endTime },
        cropAR,
        (progress, label) => setPivotTrackingProgress({ progress, label }),
        media?.youtubeVideoId,
      );

      setPivotTrackingProgress(null);

      if (!pivotKfs || pivotKfs.length === 0) {
        console.warn('[App] handleTrackHeadPivot: no keyframes for segment', seg.id);
        continue;
      }

      console.log(`[App] handleTrackHeadPivot: applying ${pivotKfs.length} pivot kfs to segment ${seg.id}`);

      // Apply to subtitle events in this media that overlap the segment
      const mediaItem = project.library.find(m => m.id === seg.mediaId);
      if (mediaItem?.analysis?.events) {
        const updatedEvents: AnalysisEvent[] = mediaItem.analysis.events.map(evt => {
          if (evt.type !== 'dialogue') return evt;
          if (evt.endTime <= seg.startTime || evt.startTime >= seg.endTime) return evt;

          // Re-key pivot keyframes relative to this subtitle event
          const evtPivotKfs: PivotKeyframe[] = pivotKfs
            .filter(kf => {
              const absTime = seg.startTime + kf.time;
              return absTime >= evt.startTime - 0.05 && absTime <= evt.endTime + 0.05;
            })
            .map(kf => ({
              time: Math.round(Math.max(0, seg.startTime + kf.time - evt.startTime) * 1000) / 1000,
              x: kf.x,
              y: kf.y,
            }));

          if (evtPivotKfs.length === 0) return evt;
          return { ...evt, pivotKeyframes: evtPivotKfs };
        });

        setProject(p => ({
          ...p,
          library: p.library.map(m =>
            m.id === seg.mediaId
              ? { ...m, analysis: m.analysis ? { ...m.analysis, events: updatedEvents } : m.analysis }
              : m
          ),
        }));
      }

      // Apply to title layer if it overlaps the segment
      if (project.titleLayer) {
        const tl = project.titleLayer;
        if (tl.startTime < seg.endTime && tl.endTime > seg.startTime) {
          const titlePivotKfs: PivotKeyframe[] = pivotKfs
            .filter(kf => {
              const absTime = seg.startTime + kf.time;
              return absTime >= tl.startTime && absTime <= tl.endTime;
            })
            .map(kf => ({
              time: Math.round(Math.max(0, seg.startTime + kf.time - tl.startTime) * 1000) / 1000,
              x: kf.x,
              y: kf.y,
            }));
          if (titlePivotKfs.length > 0) {
            setProject(p => ({
              ...p,
              titleLayer: p.titleLayer ? { ...p.titleLayer, pivotKeyframes: titlePivotKfs } : null,
            }));
          }
        }
      }
    }
  };

  // Strip unchecked channels from keyframes: set to defaults, then remove pure-default keyframes
  const stripUncheckedChannels = (keyframes: ClipKeyframe[], channels: Set<string>): ClipKeyframe[] => {
    console.log('[StripChannels] Active bake channels:', [...channels], '| Input keyframes:', keyframes.length);
    const result = keyframes.map(kf => ({
      ...kf,
      translateX: channels.has('translateX') ? kf.translateX : 0,
      translateY: channels.has('translateY') ? kf.translateY : 0,
      scale: channels.has('scale') ? kf.scale : 1,
      rotation: channels.has('rotation') ? kf.rotation : 0,
      pivotX: channels.has('pivotX') ? (kf.pivotX ?? 50) : 50,
      pivotY: channels.has('pivotY') ? (kf.pivotY ?? 50) : 50,
    })).filter(kf =>
      kf.translateX !== 0 || kf.translateY !== 0 || kf.scale !== 1 || kf.rotation !== 0 ||
      (kf.pivotX !== undefined && kf.pivotX !== 50) || (kf.pivotY !== undefined && kf.pivotY !== 50)
    );
    console.log('[StripChannels] Output keyframes:', result.length, '| Sample:', result[0] ? { tX: result[0].translateX.toFixed(3), tY: result[0].translateY.toFixed(3), s: result[0].scale.toFixed(3), r: result[0].rotation.toFixed(3) } : 'none');
    return result;
  };

  const handleApplyStabilization = (segmentId: string, channels?: Set<string>) => {
    const segment = project.segments.find(s => s.id === segmentId);
    if (!segment?.trackingData || !segment.trackers) return;

    const videoEl = videoRefs.current.get(segmentId);
    const vw = videoEl?.videoWidth || 1920;
    const vh = videoEl?.videoHeight || 1080;

    const stabTrackerIds = segment.trackers.filter(t => t.type === 'stabilizer' && t.isActive).map(t => t.id);
    if (stabTrackerIds.length === 0) return;

    // Step 1: Generate ALL keyframes
    const allKeyframes = generateStabilizationKeyframes(
      segment.trackingData, stabTrackerIds,
      { startTime: segment.startTime, endTime: segment.endTime },
      vw, vh
    );

    // Step 2: Strip unchecked channels and remove pure-default keyframes
    const bake = channels || new Set(['translateX', 'translateY', 'scale', 'rotation']);
    const keyframes = stripUncheckedChannels(allKeyframes, bake);

    if (keyframes.length > 0) {
      handleUpdateKeyframes(segmentId, keyframes);
      handleClearTrackingData(segmentId);
      setTransformTarget(segmentId);
      setActiveBottomTab('graph');
    }
  };

  const handleApplyToSegment = (segmentId: string, trackerId: string, channels?: Set<string>) => {
    const segment = project.segments.find(s => s.id === segmentId);
    if (!segment?.trackingData) return;

    const videoEl = videoRefs.current.get(segmentId);
    const vw = videoEl?.videoWidth || 1920;
    const vh = videoEl?.videoHeight || 1080;

    const allKeyframes = generateFollowKeyframes(
      segment.trackingData, trackerId,
      { startTime: segment.startTime, endTime: segment.endTime },
      vw, vh
    );

    const bake = channels || new Set(['translateX', 'translateY', 'scale', 'rotation']);
    const keyframes = stripUncheckedChannels(allKeyframes, bake);

    if (keyframes.length > 0) {
      handleUpdateKeyframes(segmentId, keyframes);
      handleClearTrackingData(segmentId);
      setTransformTarget(segmentId);
      setActiveBottomTab('graph');
    }
  };

  const handleApplyToTitle = (segmentId: string, trackerId: string, channels?: Set<string>) => {
    const segment = project.segments.find(s => s.id === segmentId);
    if (!segment?.trackingData || !project.titleLayer) return;

    const videoEl = videoRefs.current.get(segmentId);
    const vw = videoEl?.videoWidth || 1920;
    const vh = videoEl?.videoHeight || 1080;

    const allKeyframes = generateFollowKeyframes(
      segment.trackingData, trackerId,
      { startTime: segment.startTime, endTime: segment.endTime },
      vw, vh
    );

    const bake = channels || new Set(['translateX', 'translateY', 'scale', 'rotation']);
    const keyframes = stripUncheckedChannels(allKeyframes, bake);

    if (keyframes.length > 0) {
      handleUpdateTitleLayer({ keyframes });
      handleClearTrackingData(segmentId);
      setTransformTarget('title_layer');
      setActiveBottomTab('graph');
    }
  };

  // Escape key to cancel placement mode
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (trackingMode === 'placing-stabilizer' || trackingMode === 'placing-parent')) {
        setTrackingMode('reviewing');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [trackingMode]);

  // ============ GIZMO HANDLERS ============

  // Helper: find-or-create keyframe at current time for a given keyframes array
  const upsertKeyframe = (
    keyframes: ClipKeyframe[] | undefined,
    t: number,
    updates: Partial<ClipKeyframe>,
    keyedChannels: Array<'translateX' | 'translateY' | 'scale' | 'rotation' | 'volume' | 'pivotX' | 'pivotY'> = []
  ): ClipKeyframe[] => {
    const kfs = keyframes || [];
    const existingIdx = kfs.findIndex(kf => Math.abs(kf.time - t) < 0.01);
    const baseKf: ClipKeyframe = existingIdx >= 0
      ? kfs[existingIdx]
      : { time: t, translateX: 0, translateY: 0, scale: 1, rotation: 0 };
    // If inserting new keyframe, interpolate current values as base
    if (existingIdx < 0 && kfs.length > 0) {
      const interp = getInterpolatedTransform(kfs, t);
      baseKf.translateX = interp.translateX;
      baseKf.translateY = interp.translateY;
      baseKf.scale = interp.scale;
      baseKf.rotation = interp.rotation;
      baseKf.pivotX = interp.pivotX;
      baseKf.pivotY = interp.pivotY;
    }
    const updatedKf = markKeyedChannels({ ...baseKf, time: t, ...updates }, keyedChannels);
    if (existingIdx >= 0) {
      return kfs.map((kf, i) => i === existingIdx ? updatedKf : kf);
    }
    return [...kfs, updatedKf].sort((a, b) => a.time - b.time);
  };

  // Determine what the gizmo is targeting and get relevant state
  const getGizmoTarget = (): {
    type: 'clip' | 'subtitle' | 'title' | 'global' | null;
    segmentId?: string;
    mediaId?: string;
    eventIndex?: number;
  } => {
    // Title selected
    if (transformTarget === 'title_layer' && project.titleLayer) {
      return { type: 'title' };
    }
    // Subtitle selected
    if (transformTarget?.startsWith('subtitle_') && activeSubtitleEvent) {
      const parsed = parseSubtitleTransformTarget(transformTarget);
      if (parsed) return { type: 'subtitle', mediaId: parsed.mediaId, eventIndex: parsed.index };
    }
    // Clip selected
    const targetSegment = project.segments.find(s => s.id === transformTarget) || primarySelectedSegment;
    if (clipTransformLocked && targetSegment && transformTarget !== 'global') {
      return { type: null };
    }
    if (targetSegment && transformTarget !== 'global' && !transformTarget?.startsWith('graphic_')) {
      return { type: 'clip', segmentId: targetSegment.id };
    }
    // Global — show gizmo if there's an active clip to visualize against
    if (transformTarget === 'global') {
      if (clipTransformLocked) return { type: null };
      return { type: 'global' };
    }
    return { type: null };
  };

  const getSubtitleGizmoTime = (mediaId: string, evt: AnalysisEvent): number => {
    const seg = activeSegments.find(s => s.mediaId === mediaId && s.type !== 'audio')
      ?? project.segments.find(s =>
        s.mediaId === mediaId &&
        s.type !== 'audio' &&
        project.currentTime >= s.timelineStart &&
        project.currentTime < s.timelineStart + (s.endTime - s.startTime)
      )
      ?? activeDialogueSeg;
    const sourceTime = seg ? seg.startTime + (project.currentTime - seg.timelineStart) : evt.startTime;
    return Math.max(0, sourceTime - evt.startTime);
  };

  // onTranslate receives ABSOLUTE translate values (startTranslate + pixelDelta)
  const handleGizmoTranslate = (newTx: number, newTy: number) => {
    const target = getGizmoTarget();
    if (target.type === 'global') {
      const newKfs = upsertKeyframe(globalKeyframes, project.currentTime, { translateX: newTx, translateY: newTy }, ['translateX', 'translateY']);
      handleUpdateKeyframes('global', newKfs, true);
    } else if (target.type === 'clip' && target.segmentId) {
      const seg = project.segments.find(s => s.id === target.segmentId);
      if (!seg) return;
      const clipTime = project.currentTime - seg.timelineStart;
      const newKfs = upsertKeyframe(seg.keyframes, clipTime, {
        translateX: newTx,
        translateY: newTy,
      }, ['translateX', 'translateY']);
      handleUpdateKeyframes(target.segmentId, newKfs, true);
    } else if (target.type === 'title' && project.titleLayer) {
      const t = project.currentTime - project.titleLayer.startTime;
      const newKfs = upsertKeyframe(project.titleLayer.keyframes, t, {
        translateX: newTx,
        translateY: newTy,
      }, ['translateX', 'translateY']);
      handleUpdateTitleLayer({ keyframes: newKfs });
    } else if (target.type === 'subtitle' && target.mediaId !== undefined && target.eventIndex !== undefined) {
      const media = project.library.find(m => m.id === target.mediaId);
      const evt = media?.analysis?.events[target.eventIndex!];
      if (!evt) return;
      const subTime = getSubtitleGizmoTime(target.mediaId, evt);
      const newKfs = upsertKeyframe(evt.keyframes, subTime, {
        translateX: newTx,
        translateY: newTy,
      }, ['translateX', 'translateY']);
      handleUpdateDialogue(target.mediaId!, target.eventIndex!, { ...evt, keyframes: newKfs });
    }
  };

  const handleGizmoScale = (newScale: number) => {
    const target = getGizmoTarget();
    if (target.type === 'global') {
      const newKfs = upsertKeyframe(globalKeyframes, project.currentTime, { scale: newScale }, ['scale']);
      handleUpdateKeyframes('global', newKfs, true);
    } else if (target.type === 'clip' && target.segmentId) {
      const seg = project.segments.find(s => s.id === target.segmentId);
      if (!seg) return;
      const clipTime = project.currentTime - seg.timelineStart;
      const newKfs = upsertKeyframe(seg.keyframes, clipTime, { scale: newScale }, ['scale']);
      handleUpdateKeyframes(target.segmentId, newKfs, true);
    } else if (target.type === 'title' && project.titleLayer) {
      const t = project.currentTime - project.titleLayer.startTime;
      const newKfs = upsertKeyframe(project.titleLayer.keyframes, t, { scale: newScale }, ['scale']);
      handleUpdateTitleLayer({ keyframes: newKfs });
    } else if (target.type === 'subtitle' && target.mediaId !== undefined && target.eventIndex !== undefined) {
      const media = project.library.find(m => m.id === target.mediaId);
      const evt = media?.analysis?.events[target.eventIndex!];
      if (!evt) return;
      const subTime = getSubtitleGizmoTime(target.mediaId, evt);
      const newKfs = upsertKeyframe(evt.keyframes, subTime, { scale: newScale }, ['scale']);
      handleUpdateDialogue(target.mediaId!, target.eventIndex!, { ...evt, keyframes: newKfs });
    }
  };

  const handleGizmoRotate = (newRotation: number) => {
    const target = getGizmoTarget();
    if (target.type === 'global') {
      const newKfs = upsertKeyframe(globalKeyframes, project.currentTime, { rotation: newRotation }, ['rotation']);
      handleUpdateKeyframes('global', newKfs, true);
    } else if (target.type === 'clip' && target.segmentId) {
      const seg = project.segments.find(s => s.id === target.segmentId);
      if (!seg) return;
      const clipTime = project.currentTime - seg.timelineStart;
      const newKfs = upsertKeyframe(seg.keyframes, clipTime, { rotation: newRotation }, ['rotation']);
      handleUpdateKeyframes(target.segmentId, newKfs, true);
    } else if (target.type === 'title' && project.titleLayer) {
      const t = project.currentTime - project.titleLayer.startTime;
      const newKfs = upsertKeyframe(project.titleLayer.keyframes, t, { rotation: newRotation }, ['rotation']);
      handleUpdateTitleLayer({ keyframes: newKfs });
    } else if (target.type === 'subtitle' && target.mediaId !== undefined && target.eventIndex !== undefined) {
      const media = project.library.find(m => m.id === target.mediaId);
      const evt = media?.analysis?.events[target.eventIndex!];
      if (!evt) return;
      const subTime = getSubtitleGizmoTime(target.mediaId, evt);
      const newKfs = upsertKeyframe(evt.keyframes, subTime, { rotation: newRotation }, ['rotation']);
      handleUpdateDialogue(target.mediaId!, target.eventIndex!, { ...evt, keyframes: newKfs });
    }
  };

  const handleGizmoPivotMove = (newPivotX: number, newPivotY: number) => {
    const target = getGizmoTarget();
    if (target.type === 'global') {
      const newKfs = upsertKeyframe(globalKeyframes, project.currentTime, {
        pivotX: newPivotX, pivotY: newPivotY,
      }, ['pivotX', 'pivotY']);
      handleUpdateKeyframes('global', newKfs, true);
    } else if (target.type === 'clip' && target.segmentId) {
      const seg = project.segments.find(s => s.id === target.segmentId);
      if (!seg) return;
      const clipTime = project.currentTime - seg.timelineStart;
      const newKfs = upsertKeyframe(seg.keyframes, clipTime, {
        pivotX: newPivotX, pivotY: newPivotY,
      }, ['pivotX', 'pivotY']);
      handleUpdateKeyframes(target.segmentId, newKfs, true);
    } else if (target.type === 'title' && project.titleLayer) {
      const t = project.currentTime - project.titleLayer.startTime;
      const newKfs = upsertKeyframe(project.titleLayer.keyframes, t, {
        pivotX: newPivotX, pivotY: newPivotY,
      }, ['pivotX', 'pivotY']);
      handleUpdateTitleLayer({ keyframes: newKfs });
    } else if (target.type === 'subtitle' && target.mediaId !== undefined && target.eventIndex !== undefined) {
      const media = project.library.find(m => m.id === target.mediaId);
      const evt = media?.analysis?.events[target.eventIndex!];
      if (!evt) return;
      const subTime = getSubtitleGizmoTime(target.mediaId, evt);
      const newKfs = upsertKeyframe(evt.keyframes, subTime, {
        pivotX: newPivotX, pivotY: newPivotY,
      }, ['pivotX', 'pivotY']);
      handleUpdateDialogue(target.mediaId!, target.eventIndex!, { ...evt, keyframes: newKfs });
    }
  };

  const handleGizmoDragStart = () => {
    const target = getGizmoTarget();
    if (target.type === 'global') {
      pushUndo({ type: 'keyframes', segmentId: 'global', keyframes: globalKeyframes });
    } else if (target.type === 'clip' && target.segmentId) {
      const seg = project.segments.find(s => s.id === target.segmentId);
      if (seg) pushUndo({ type: 'keyframes', segmentId: target.segmentId, keyframes: seg.keyframes || [] });
    } else if (target.type === 'title' && project.titleLayer) {
      pushUndo({ type: 'keyframes', segmentId: 'title_layer', keyframes: project.titleLayer.keyframes || [] });
    } else if (target.type === 'subtitle' && target.mediaId !== undefined && target.eventIndex !== undefined) {
      const media = project.library.find(m => m.id === target.mediaId);
      const evt = media?.analysis?.events[target.eventIndex!];
      if (evt) pushUndo({ type: 'dialogueEvent', mediaId: target.mediaId!, index: target.eventIndex!, event: { ...evt } });
    }
  };

  const handleGizmoDragEnd = () => {
    // Drag end — undo snapshot was already taken on drag start
  };

  // ============ AUTO-PIVOT TO HEAD ============

  const [autoPivotProgress, setAutoPivotProgress] = useState<{ progress: number; label: string } | null>(null);

  const handleAutoPivotToHead = async (scope: 'selected' | 'all') => {
    const segmentsToProcess = scope === 'all'
      ? project.segments.filter(s => s.type !== 'audio' && s.type !== 'blank')
      : primarySelectedSegment && primarySelectedSegment.type !== 'audio' && primarySelectedSegment.type !== 'blank'
        ? [primarySelectedSegment]
        : [];

    if (segmentsToProcess.length === 0) return;

    // Push a single undo entry that captures all segments (one Ctrl+Z to revert)
    pushUndo({ type: 'segments', segments: [...project.segments] });

    setAutoPivotProgress({ progress: 0, label: 'Starting head detection...' });

    for (let i = 0; i < segmentsToProcess.length; i++) {
      const seg = segmentsToProcess[i];
      const videoEl = videoRefs.current.get(seg.id);
      if (!videoEl) continue;

      const mediaItem = project.library.find(m => m.id === seg.mediaId);
      const videoFile = mediaItem?.file || null;

      const segLabel = segmentsToProcess.length > 1 ? ` (${i + 1}/${segmentsToProcess.length})` : '';

      const result = await headTrackForPivot(
        videoEl,
        { startTime: seg.startTime, endTime: seg.endTime },
        videoFile,
        (p, label) => setAutoPivotProgress({ progress: (i + p) / segmentsToProcess.length, label: label + segLabel }),
      );

      if (result && result.keyframes.length > 0) {
        // Merge pivot keyframes with existing keyframes (preserve transform values)
        const existingKfs = seg.keyframes || [];
        let mergedKfs = [...existingKfs];
        for (const pivotKf of result.keyframes) {
          const existingIdx = mergedKfs.findIndex(kf => Math.abs(kf.time - pivotKf.time) < 0.01);
          if (existingIdx >= 0) {
            // Existing keyframe at this time — just update pivot
            mergedKfs[existingIdx] = { ...mergedKfs[existingIdx], pivotX: pivotKf.pivotX, pivotY: pivotKf.pivotY };
          } else {
            // New time — interpolate existing transform values and add pivot
            const interp = getInterpolatedTransform(existingKfs, pivotKf.time);
            mergedKfs.push({
              time: pivotKf.time,
              translateX: interp.translateX,
              translateY: interp.translateY,
              scale: interp.scale,
              rotation: interp.rotation,
              pivotX: pivotKf.pivotX,
              pivotY: pivotKf.pivotY,
            });
          }
        }
        mergedKfs.sort((a, b) => a.time - b.time);
        handleUpdateKeyframes(seg.id, mergedKfs, true);
      }
    }

    setAutoPivotProgress(null);
    setActiveBottomTab('graph');
  };

  // Clean segment text by removing words at removedWordIndices, and re-index keywords
  const cleanSegmentText = (text: string, removedIndices?: number[], keywords?: KeywordEmphasis[]): { text: string; keywords: KeywordEmphasis[] } => {
    if (!removedIndices || removedIndices.length === 0) return { text, keywords: keywords || [] };
    const words = text.split(/\s+/);
    const removedSet = new Set(removedIndices);
    const kept: string[] = [];
    const indexMap = new Map<number, number>(); // old index -> new index
    for (let i = 0; i < words.length; i++) {
      if (!removedSet.has(i)) {
        indexMap.set(i, kept.length);
        kept.push(words[i]);
      }
    }
    const reindexed = (keywords || [])
      .filter(kw => !removedSet.has(kw.wordIndex))
      .map(kw => ({ ...kw, wordIndex: indexMap.get(kw.wordIndex) ?? kw.wordIndex }));
    return { text: kept.join(' '), keywords: reindexed };
  };

  // Export Short from Content Library to Editor
  const resolveKeywordsForEvent = (eventText: string, shortSegments: { startTime: number; endTime: number; keywords?: KeywordEmphasis[] }[], clipStartTime: number, clipEndTime: number): KeywordEmphasis[] => {
    const eventWords = eventText.split(/\s+/);
    const allKeywords: KeywordEmphasis[] = [];
    for (const seg of shortSegments) {
      if (!seg.keywords || seg.endTime <= clipStartTime || seg.startTime >= clipEndTime) continue;
      for (const kw of seg.keywords) {
        if (!kw.enabled) continue;
        const kwNorm = kw.word.toLowerCase().replace(/[.,!?;:'"()]/g, '');
        const idx = eventWords.findIndex((w, i) =>
          w.toLowerCase().replace(/[.,!?;:'"()]/g, '') === kwNorm &&
          !allKeywords.some(ak => ak.wordIndex === i)
        );
        if (idx >= 0) {
          allKeywords.push({ word: kw.word, wordIndex: idx, enabled: true, color: kw.color });
        }
      }
    }
    return allKeywords;
  };

  const getCaptionWordsForClip = (segments: any[], clipStart: number, clipEnd: number) => {
    const words: Array<{ text: string; start: number; end: number; confidence?: number }> = [];

    for (const seg of segments) {
      const segStart = Number(seg.start);
      const segEnd = segStart + Number(seg.duration);
      if (!Number.isFinite(segStart) || !Number.isFinite(segEnd) || segEnd <= clipStart || segStart >= clipEnd) {
        continue;
      }

      const wordTimings = (seg.wordTimings || []).filter((wt: any) => wt && wt.text);
      if (wordTimings.length > 0) {
        for (const wt of wordTimings) {
          const text = String(wt.text || '').trim();
          const rawStart = Number(wt.start);
          const rawEnd = Number(wt.end);
          if (!text || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
          if (rawEnd <= clipStart || rawStart >= clipEnd) continue;

          const start = Math.max(clipStart, rawStart);
          const end = Math.min(clipEnd, rawEnd);
          if (end > start) {
            words.push({ text, start, end, confidence: wt.confidence ?? 1 });
          }
        }
        continue;
      }

      const segmentWords = String(seg.text || '').split(/\s+/).filter(Boolean);
      if (segmentWords.length === 0 || segEnd <= segStart) continue;

      const perWord = (segEnd - segStart) / segmentWords.length;
      segmentWords.forEach((text, index) => {
        const rawStart = segStart + index * perWord;
        const rawEnd = rawStart + perWord;
        if (rawEnd <= clipStart || rawStart >= clipEnd) return;

        const start = Math.max(clipStart, rawStart);
        const end = Math.min(clipEnd, rawEnd);
        if (end > start) {
          words.push({ text, start, end, confidence: 0 });
        }
      });
    }

    const deduped: Array<{ text: string; start: number; end: number; confidence?: number }> = [];
    const seen = new Set<string>();
    for (const word of words.sort((a, b) => a.start - b.start || a.end - b.end)) {
      const key = `${word.text.toLowerCase()}_${word.start.toFixed(3)}_${word.end.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(word);
    }

    return deduped;
  };

  const appendCaptionChunksFromWords = (
    target: AnalysisEvent[],
    words: Array<{ text: string; start: number; end: number; confidence?: number }>,
    cleanedSegments: { startTime: number; endTime: number; keywords?: KeywordEmphasis[] }[]
  ) => {
    if (words.length === 0) return;

    const timedWords: Array<{ text: string; start: number; end: number; confidence?: number }> = [];
    let lastEnd = words[0].start;

    for (const word of words) {
      const text = String(word.text || '').trim();
      if (!text || !Number.isFinite(word.start) || !Number.isFinite(word.end)) continue;

      const start = Math.max(word.start, lastEnd);
      const end = word.end > start ? word.end : start + 0.03;
      if (end - start < 0.03) continue;

      timedWords.push({ text, start, end, confidence: word.confidence ?? 1 });
      lastEnd = end;
    }

    const chunks: Array<Array<{ text: string; start: number; end: number; confidence?: number }>> = [];
    let chunk: Array<{ text: string; start: number; end: number; confidence?: number }> = [];

    for (const word of timedWords) {
      const previous = chunk[chunk.length - 1];
      const gap = previous ? word.start - previous.end : 0;
      const wouldBeDuration = chunk.length > 0 ? word.end - chunk[0].start : word.end - word.start;
      const shouldFlush = chunk.length >= 3 || (chunk.length > 0 && gap > 0.35) || (chunk.length >= 2 && wouldBeDuration > 1.2);

      if (shouldFlush) {
        chunks.push(chunk);
        chunk = [];
      }

      chunk.push(word);

    }

    if (chunk.length > 0) chunks.push(chunk);

    chunks.forEach((captionWords, index) => {
      if (captionWords.length === 0) return;

      const text = captionWords.map(w => w.text).join(' ').trim();
      const chunkStart = captionWords[0].start;
      const lastWordEnd = captionWords[captionWords.length - 1].end;
      const nextStart = chunks[index + 1]?.[0]?.start;
      const chunkEnd = nextStart && nextStart - lastWordEnd <= 0.2
        ? nextStart
        : Math.min(nextStart ?? Number.POSITIVE_INFINITY, lastWordEnd + 0.08);

      if (!text || chunkEnd <= chunkStart) return;

      target.push({
        type: 'dialogue',
        startTime: chunkStart,
        endTime: chunkEnd,
        label: 'speech',
        details: text,
        wordEmphases: resolveKeywordsForEvent(text, cleanedSegments, chunkStart, chunkEnd),
        wordTimings: captionWords,
      });
    });
  };

  const getClipKaraokeWords = (clipSeg: { startTime: number; endTime: number; wordTimings?: Array<{ text: string; start: number; end: number; confidence?: number }> }) => {
    if (!Array.isArray(clipSeg.wordTimings) || clipSeg.wordTimings.length === 0) return [];
    return clipSeg.wordTimings
      .filter(w => w.text && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start)
      .map(w => ({
        text: w.text,
        start: Math.max(clipSeg.startTime, w.start),
        end: Math.min(clipSeg.endTime, w.end),
        confidence: w.confidence ?? 1,
      }))
      .filter(w => w.end > w.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
  };

  const appendCaptionChunksFromBuffer = (
    target: AnalysisEvent[],
    buffer: any[],
    cleanedSegments: { startTime: number; endTime: number; keywords?: KeywordEmphasis[] }[]
  ) => {
    if (buffer.length === 0) return;

    const start = buffer[0].start;
    const end = buffer[buffer.length - 1].start + buffer[buffer.length - 1].duration;
    const collectedWordTimings = buffer
      .flatMap(seg => seg.wordTimings || [])
      .filter((wt: any) => wt && wt.text && Number.isFinite(wt.start) && Number.isFinite(wt.end) && wt.end > wt.start)
      .sort((a: any, b: any) => a.start - b.start || a.end - b.end);

    const rawTimedWords = collectedWordTimings.length > 0
      ? collectedWordTimings
      : (() => {
          const words = buffer.map(seg => seg.text).join(' ').split(/\s+/).filter(Boolean);
          const per = (end - start) / Math.max(1, words.length);
          return words.map((text, index) => ({
            text,
            start: start + index * per,
            end: start + (index + 1) * per,
            confidence: 0,
          }));
        })();

    const timedWords: Array<{ text: string; start: number; end: number; confidence?: number }> = [];
    const seenWordKeys = new Set<string>();
    let lastWordEnd = start;
    for (const rawWord of rawTimedWords) {
      const text = String(rawWord.text || '').trim();
      if (!text) continue;
      const key = `${text.toLowerCase()}_${Number(rawWord.start).toFixed(3)}_${Number(rawWord.end).toFixed(3)}`;
      if (seenWordKeys.has(key)) continue;
      seenWordKeys.add(key);

      const wordStart = Math.max(start, Number(rawWord.start), lastWordEnd);
      const rawEnd = Math.min(end, Number(rawWord.end));
      const wordEnd = rawEnd > wordStart ? rawEnd : Math.min(end, wordStart + 0.03);
      if (wordEnd - wordStart < 0.03) continue;

      timedWords.push({
        text,
        start: wordStart,
        end: wordEnd,
        confidence: rawWord.confidence ?? 1,
      });
      lastWordEnd = wordEnd;
    }

    if (timedWords.length === 0) return;

    let index = 0;
    while (index < timedWords.length) {
      const remaining = timedWords.length - index;
      const take = remaining <= 4 ? remaining : 3;
      const chunk = timedWords.slice(index, index + take);
      const text = chunk.map((w: any) => w.text).join(' ').trim();
      if (text) {
        const chunkStart = chunk[0].start;
        const chunkEnd = chunk[chunk.length - 1].end;
        target.push({
          type: 'dialogue',
          startTime: chunkStart,
          endTime: chunkEnd,
          label: 'speech',
          details: text,
          wordEmphases: resolveKeywordsForEvent(text, cleanedSegments, chunkStart, chunkEnd),
          wordTimings: chunk,
        });
      }
      index += take;
    }
  };

  const handlePublishCopySocialPrompt = async () => {
    if (!exportedShortPublishInfo) return;
    setIsPublishCopying(true);
    try {
      const short = await contentDB.getShort(exportedShortPublishInfo.shortId);
      if (!short) { alert('Short not found in library.'); return; }
      const result = await buildSocialPackagesPrompt([short]);
      if (result.success && result.prompt) {
        let copied = false;
        try {
          await navigator.clipboard.writeText(result.prompt);
          copied = true;
        } catch {
          const ta = document.createElement('textarea');
          ta.value = result.prompt;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          copied = document.execCommand('copy');
          document.body.removeChild(ta);
        }
        if (copied) {
          alert('Social package prompt copied to clipboard! Paste this into ChatGPT or Claude.');
        } else {
          console.log('Generated social prompt:\n', result.prompt);
          alert('Could not copy to clipboard. The prompt has been logged to the browser console (F12).');
        }
      } else {
        alert('Failed to generate social prompt: ' + (result.error || 'Unknown error'));
      }
    } catch (err: any) {
      alert('Generation failed: ' + err.message);
    } finally {
      setIsPublishCopying(false);
    }
  };

  const handlePublishImportSocialJson = async () => {
    if (!publishExternalSocialJson.trim() || !exportedShortPublishInfo) return;
    try {
      const short = await contentDB.getShort(exportedShortPublishInfo.shortId);
      if (!short) { alert('Short not found in library.'); return; }
      const result = await importSocialPackagesFromJson(publishExternalSocialJson, [short]);
      if (result.success && result.shorts?.[0]?.socialPackage) {
        setExportedShortPublishInfo(info => info ? ({ ...info, socialPackage: result.shorts![0].socialPackage }) : info);
        setPublishExternalSocialJson('');
        alert('Social package imported successfully.');
      } else {
        alert('Failed to import social packages: ' + (result.error || 'Unknown error'));
      }
    } catch (err: any) {
      alert('Import failed: ' + err.message);
    }
  };

  const handleExportShort = async (short: GeneratedShort, onProgress?: (label: string, pct: number) => void) => {
    console.log('[Export Short] Starting export...', short);
    setStatus(ProcessingStatus.TRANSCRIBING);

    // Stage timing so a slow/failed export reveals exactly which step is the
    // bottleneck in the console: [Export Short][timing] <stage>: <ms> (total <ms>).
    // Also drives the per-short progress bar in the Content Library.
    const exportT0 = performance.now();
    let lastStageT = exportT0;
    // progress(label, pct): set the bar before a step (so the label tells the user
    // what is happening during a long wait). stage(label, pct): log timing AFTER a
    // step completes and advance the bar.
    const progress = (label: string, pct: number) => onProgress?.(label, pct);
    const stage = (label: string, pct?: number) => {
      const now = performance.now();
      console.log(`[Export Short][timing] ${label}: ${(now - lastStageT).toFixed(0)}ms (total ${(now - exportT0).toFixed(0)}ms)`);
      lastStageT = now;
      if (pct != null) onProgress?.(label, pct);
    };
    progress('Checking source…', 4);
    // Race a promise against a timeout so a single slow step can't hang the whole
    // export forever. Used to bound the optional snap-to-silence audio decode.
    const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      Promise.race([
        p,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
      ]);

    try {
      // 0. Verify backend is reachable before attempting any downloads
      try {
        const ping = await fetch('/api/health');
        if (!ping.ok) throw new Error('unhealthy');
      } catch {
        throw new Error(
          'Backend server is not running.\n' +
          'Start it with: npm run server\n' +
          '(or use START.sh / the Electron launcher)'
        );
      }

      // 1. Get the source video info from Content Library DB
      let videoRecord = await contentDB.getVideo(short.videoId);
      if (!videoRecord && short.videoTitle) {
        // The short's videoId can go stale (e.g. a re-import on a flaky network
        // created a new id while the short still points at the old one). Recover the
        // correct record by matching the source title in the library.
        try {
          const all = await contentDB.getAllVideos();
          const byTitle = all.find(v => v.title && v.title === short.videoTitle);
          if (byTitle) {
            console.warn('[Export Short] videoId mismatch — matched source by title:', byTitle.id);
            videoRecord = byTitle;
          }
        } catch (e) {
          console.warn('[Export Short] Title-match lookup failed:', e);
        }
      }
      if (!videoRecord) {
        // The browser-side VideoRecord can be missing even when the source exists
        // on the server — e.g. local-import recovery on slow/proxy networks (seen in
        // Germany) saves the file + transcript server-side but loses the IndexedDB
        // record. Reconstruct a minimal record from the short; downstream cache/
        // library resolution still verifies the actual media is available.
        const vid = short.videoId || '';
        const isLocal = vid.startsWith('local_');
        if (!vid) throw new Error('Source video not found in library (short has no videoId).');
        videoRecord = {
          id: vid,
          url: isLocal ? `/api/local-video?videoId=${vid}` : `https://www.youtube.com/watch?v=${vid}`,
          title: short.videoTitle || short.title || 'Source video',
          channelName: '',
          thumbnailUrl: '',
          duration: short.totalDuration || 0,
          importedAt: new Date(),
          categories: [],
        } as typeof videoRecord;
        console.warn('[Export Short] VideoRecord missing in contentDB — reconstructed from short:', videoRecord);
      }

      // 1.5. Populate PUBLISH tab info so the editor can show the social package
      setExportedShortPublishInfo({
        shortId: short.id,
        shortTitle: short.title,
        socialPackage: short.socialPackage,
        sourceVideoUrl: videoRecord.url,
      });

      // 2. Try local cache first, fall back to asking the backend to create it.
      let videoUrl = '';
      let file: File | null = null;
      const isLocalLibraryVideo = videoRecord.url.startsWith('/api/local-video') || videoRecord.id.startsWith('local_');
      const videoId = isLocalLibraryVideo ? videoRecord.id : extractYoutubeVideoId(videoRecord.url);
      let usedCache = false;

      const loadSourceFromExistingMedia = async (): Promise<boolean> => {
        if (!videoId) return false;
        const sourceMedia = project.library.find(media =>
          media.youtubeVideoId === videoId ||
          media.name === videoRecord.title ||
          media.name === short.videoTitle
        );
        if (!sourceMedia || sourceMedia.isImage) return false;

        let sourceFile = sourceMedia.file || null;
        if (!sourceFile || sourceFile.size < 1024) {
          try {
            const stored = await contentDB.getMediaBlob(sourceMedia.id);
            if (stored?.blob && stored.blob.size >= 1024) {
              sourceFile = new File(
                [stored.blob],
                stored.name || sourceMedia.name || `${videoId}.mp4`,
                { type: stored.mimeType || 'video/mp4' }
              );
            }
          } catch (idbErr) {
            console.warn('[Export Short] IndexedDB source recovery failed:', idbErr);
          }
        }

        if ((!sourceFile || sourceFile.size < 1024) && sourceMedia.url && !sourceMedia.url.startsWith('/api/local-video')) {
          try {
            const sourceRes = await fetch(sourceMedia.url);
            const sourceBlob = await sourceRes.blob();
            if (sourceBlob.size >= 1024) {
              sourceFile = new File([sourceBlob], sourceMedia.name || `${videoId}.mp4`, { type: sourceBlob.type || 'video/mp4' });
            }
          } catch (urlErr) {
            console.warn('[Export Short] Source media URL recovery failed:', urlErr);
          }
        }

        if (!sourceFile || sourceFile.size < 1024) return false;
        file = sourceFile;
        videoUrl = URL.createObjectURL(sourceFile);
        usedCache = true;
        console.log(`[Export Short] Using existing editor media for ${videoId}; skipping YouTube cache/download.`);
        return true;
      };

      if (videoId) {
        try {
          const cacheRes = await fetch(`/api/local-cache?videoId=${videoId}`);
          const cache = await cacheRes.json();
          if (cache.hasVideo) {
            console.log(`[Export Short] Found local cache for ${videoId}. Using stream URL.`);
            videoUrl = `/api/local-video?videoId=${videoId}`;
            usedCache = true;
          }
        } catch (e) {
          console.warn('[Export Short] Local cache check failed, falling back to download:', e);
        }
      }

      if (!usedCache) {
        await loadSourceFromExistingMedia();
      }

      if (!usedCache && isLocalLibraryVideo) {
        throw new Error(
          'Local source video is missing from VibeCut\'s cache. Re-import the local video in the Content Library, then transcribe/export again.'
        );
      }

      if (!usedCache) {
        console.log('[Export Short] Ensuring source video is cached:', videoRecord.url);
        progress('Downloading source video…', 12);
        let ensureRes: Response;
        try {
          ensureRes = await fetch(`/api/ensure-video-cache?url=${encodeURIComponent(videoRecord.url)}&_t=${Date.now()}`);
        } catch (fetchErr) {
          throw new Error(`Download fetch failed (network error — server may have crashed or timed out): ${fetchErr instanceof Error ? fetchErr.message : fetchErr}`);
        }

        if (!ensureRes.ok) {
          const errText = await ensureRes.text();
          throw new Error(
            `Video cache failed: ${ensureRes.status} ${errText}\n\n` +
            'I could not find this source video in the current editor media either. ' +
            'Re-import the source video with a local file, or upload fresh YouTube cookies in the YouTube import dialog.'
          );
        }

        // The server caches the file before streaming — once we have headers,
        // the local cache is ready. Cancel the body (avoids loading hundreds of
        // MB into browser memory) and load from the local cache URL instead.
        const ensured = await ensureRes.json();
        const cachedVideoId = ensured.videoId || videoId;

        if (cachedVideoId) {
          console.log('[Export Short] Using ensured local cache stream:', cachedVideoId, ensured);
          videoUrl = `/api/local-video?videoId=${cachedVideoId}`;
        } else {
          // Fallback: read the original response body (old behaviour)
          throw new Error('Video cache completed but did not return a videoId.');
        }
      }

      if (!videoUrl) {
        throw new Error('Could not resolve a local video URL for this short.');
      }
      if (!file) file = new File([], `${short.title}.mp4`, { type: 'video/mp4' });
      console.log('[Export Short] Using video URL:', videoUrl, usedCache ? '(cache/existing)' : '(downloaded)');
      stage(usedCache ? 'Source ready (cached)' : 'Source downloaded', 35);

      // 3. Get video duration
      const video = document.createElement('video');
      video.src = videoUrl;
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => resolve(null), 5000);
        video.onloadedmetadata = () => {
          clearTimeout(timeout);
          resolve(null);
        };
        video.onerror = () => {
          clearTimeout(timeout);
          reject(new Error('Video format not supported'));
        };
      });
      const duration = video.duration || short.totalDuration || 60;
      stage('Reading video…', 45);

      // 3.5. Snap clip boundaries to audio silence using directional search
      // Searches BEFORE clip start and AFTER clip end for silence gaps,
      // with 20ms padding to preserve word onset/release phonemes.
      // This decodes the FULL source audio (in-browser or via server ffmpeg) and
      // is only a nicety — so it's time-boxed. If it can't finish quickly we keep
      // the raw boundaries and let the import proceed rather than hang forever.
      let snappedShortSegments = normalizeImportedShortSegments(short.segments, duration);
      progress('Cleaning cut points…', 55);
      try {
        if (file.size > 0) {
          const audioBuffer = await withTimeout(
            getAudioBuffer(`short_export_${short.id}`, file, videoId || undefined),
            10000,
            'snap-to-silence audio decode',
          );
          snappedShortSegments = snappedShortSegments.map(seg => {
            const snapped = snapClipBoundaries(audioBuffer, seg.startTime, seg.endTime, 0.4);
            return {
              ...seg,
              startTime: snapped.startTime,
              endTime: snapped.endTime,
            };
          });
          console.log('[Export Short] Snapped clip boundaries to silence (directional)');
        } else {
          console.log('[Export Short] Skipping snap-to-silence for stream-backed cached video.');
        }
      } catch (e) {
        console.warn('[Export Short] Skipping snap-to-silence (best-effort):', e instanceof Error ? e.message : e);
      }
      stage('Cut points cleaned', 65);

      // 3.6. Remove source-time overlaps between consecutive clips
      // After snapping, adjacent clips may overlap — trim so each moment plays exactly once.
      for (let i = 1; i < snappedShortSegments.length; i++) {
        const prev = snappedShortSegments[i - 1];
        const curr = snappedShortSegments[i];
        if (curr.startTime < prev.endTime) {
          const mid = (curr.startTime + prev.endTime) / 2;
          snappedShortSegments[i - 1] = { ...prev, endTime: mid };
          snappedShortSegments[i] = { ...curr, startTime: mid };
        }
      }

      // 4. Get granular transcript segments and GROUP them into slides (Karaoke style)
      const allVideoSegmentsRaw = await contentDB.getSegmentsByVideoId(short.videoId);
      const allVideoSegments = normalizeTranscriptSegments(allVideoSegmentsRaw, duration);
      console.log('[ExportShort] VideoId:', short.videoId);
      console.log('[ExportShort] allVideoSegments from DB:', allVideoSegments.length, allVideoSegments.slice(0, 3));
      console.log('[ExportShort] short.segments (clips):', short.segments);

      // Pre-clean segments: apply word removal before processing
      const cleanedSegments = snappedShortSegments.map(seg => {
        const cleaned = cleanSegmentText(seg.text, seg.removedWordIndices, seg.keywords);
        const removed = new Set(seg.removedWordIndices || []);
        const wordTimings = seg.wordTimings?.filter((_, wordIndex) => !removed.has(wordIndex));
        return { ...seg, text: cleaned.text, keywords: cleaned.keywords, wordTimings };
      });

      const analysisEvents: AnalysisEvent[] = [];
      const claimedTimeRanges = new Set<string>(); // Track claimed word time ranges to prevent duplicates

      // Helper: expand a DB segment into per-word events, clamped to clip boundaries
      const expandWordsForClip = (seg: any, clipStart: number, clipEnd: number) => {
        const wordEvents: { start: number; end: number; text: string }[] = [];
        const wordTimings = (seg.wordTimings || []).filter((wt: any) => wt && wt.text);
        if (wordTimings.length > 0) {
          for (const wt of wordTimings) {
            const word = wt.text.trim();
            if (!word) continue;
            // Skip words outside this clip's boundaries
            if (wt.end <= clipStart || wt.start >= clipEnd) continue;
            wordEvents.push({ start: wt.start, end: wt.end, text: word });
          }
        } else {
          // No word timings (e.g. YouTube transcript) — synthesize evenly
          const allWords = (seg.text || '').split(/\s+/).filter(Boolean);
          if (allWords.length === 0) return wordEvents;
          const per = seg.duration / allWords.length;
          for (let i = 0; i < allWords.length; i++) {
            const s = seg.start + i * per;
            const e = s + per;
            // Skip words outside this clip's boundaries
            if (e <= clipStart || s >= clipEnd) continue;
            wordEvents.push({ start: s, end: e, text: allWords[i] });
          }
        }
        return wordEvents;
      };

      cleanedSegments.forEach((clipSeg, clipIdx) => {
        console.log(`[ExportShort] Processing clip ${clipIdx}: ${clipSeg.startTime}s - ${clipSeg.endTime}s`);
        // Find all granular segments that overlap this clip
        const clipRaw = allVideoSegments.filter(s => {
          const segEnd = s.start + s.duration;
          return segEnd > clipSeg.startTime && s.start < clipSeg.endTime;
        });
        console.log(`[ExportShort] Clip ${clipIdx} matched ${clipRaw.length} segments`);

        if (short.captionMode !== 'none' && short.captionMode === 'words') {
          const words = getClipKaraokeWords(clipSeg);
          if (words.length === 0) {
            throw new Error(`Clip "${clipSeg.text || `${clipSeg.startTime.toFixed(2)}-${clipSeg.endTime.toFixed(2)}s`}" is missing karaoke timings. Re-import JSON with karaokeTimings before exporting to the timeline.`);
          }
          for (const w of words) {
            const key = `${w.start.toFixed(3)}_${w.end.toFixed(3)}`;
            if (claimedTimeRanges.has(key)) continue;
            claimedTimeRanges.add(key);
            analysisEvents.push({
              type: 'dialogue',
              startTime: w.start,
              endTime: w.end,
              label: 'speech',
              details: w.text,
              wordEmphases: resolveKeywordsForEvent(w.text, cleanedSegments, w.start, w.end),
              wordTimings: [w],
            });
          }
        }
      });

      // Sentences mode (or if words mode already handled above)
      if (short.captionMode !== 'words' && short.captionMode !== 'none') {
        cleanedSegments.forEach((clipSeg) => {
          const clipWords = getClipKaraokeWords(clipSeg);
          if (clipWords.length === 0) {
            throw new Error(`Clip "${clipSeg.text || `${clipSeg.startTime.toFixed(2)}-${clipSeg.endTime.toFixed(2)}s`}" is missing karaoke timings. Re-import JSON with karaokeTimings before exporting to the timeline.`);
          }
          appendCaptionChunksFromWords(analysisEvents, clipWords, cleanedSegments);
        });
      }

      // Fallback: This usually happens if DB is empty or logic fails
      // Use the short.segments directly with SOURCE VIDEO times
      if (analysisEvents.length === 0) {
        console.log('[ExportShort] Fallback triggered - using cleanedSegments directly');
        cleanedSegments.forEach(seg => {
          analysisEvents.push({
            type: 'dialogue',
            startTime: seg.startTime,
            endTime: seg.endTime,
            label: 'speech',
            details: seg.text,
            wordEmphases: seg.keywords?.filter(k => k.enabled) || []
          });
        });
      }

      const normalizedAnalysisEvents = normalizeDialogueEventRanges(analysisEvents);
      console.log('[ExportShort] Final analysisEvents count:', normalizedAnalysisEvents.length, normalizedAnalysisEvents);
      stage('Building captions…', 80);

      // 5. Create MediaItem
      const newMediaItem: MediaItem = {
        id: Math.random().toString(36).substr(2, 9),
        file,
        url: videoUrl,
        duration: duration,
        name: short.title,
        youtubeVideoId: videoId || undefined,
        analysis: {
          summary: `AI Short: ${short.prompt || 'Auto-generated'}`,
          events: normalizedAnalysisEvents,
          generatedAt: new Date()
        }
      };

      // 6. Add to library — persist blob immediately so it survives save+refresh
      // Reset to a fresh scene: replace library/segments rather than appending,
      // so existing timeline clips don't overlap the imported short.
      if (newMediaItem.file?.size > 0) contentDB.saveMediaBlob(newMediaItem.id, newMediaItem.file).catch(e => console.warn('[MediaBlob] save failed:', e));
      setProject(prev => ({ ...prev, library: [newMediaItem], segments: [] }));

      // 7. Create timeline segments from the short clips
      // startTime/endTime = position in SOURCE VIDEO (for playback)
      // timelineStart = position on TIMELINE (for display)
      const clipCount = snappedShortSegments.length;
      const FADE_DURATION = 1.0;  // Fade-from/to-black duration
      let timelinePosition = 0;
      const newSegments: Segment[] = snappedShortSegments.map((clipSeg, index) => {
        const clipDuration = clipSeg.endTime - clipSeg.startTime;
        // Apply fade/crossfade transitions between clips
        const transitionIn: Transition | undefined =
          index === 0
            ? { type: 'FADE' as TransitionType, duration: FADE_DURATION, easing: 'easeOut' }       // First clip: fade from black
            : undefined;
        const transitionOut: Transition | undefined =
          index === clipCount - 1
            ? { type: 'FADE' as TransitionType, duration: FADE_DURATION, easing: 'easeIn' }    // Last clip: fade to black
            : undefined;

        // Clips butt up against each other with no overlap

        const segment: Segment = {
          id: Math.random().toString(36).substr(2, 9),
          mediaId: newMediaItem.id,
          // Use ORIGINAL source video times for correct video playback
          startTime: clipSeg.startTime,
          endTime: clipSeg.endTime,
          // Timeline position is where this clip appears in the edit
          timelineStart: timelinePosition,
          track: 0,
          description: `${short.title} - Clip ${index + 1}`,
          color: `hsl(${280 + index * 20}, 60%, 40%)`, // Purple-ish gradient
          transitionIn,
          transitionOut,
        };
        timelinePosition += clipDuration; // Advance to end of this clip
        return segment;
      });

      // 7.6. Import into editor FIRST (user sees clips immediately)
      const titleLayer: TitleLayer = {
        id: Math.random().toString(36).substr(2, 9),
        text: short.hookTitle || short.title,
        startTime: 0,
        endTime: 4,
        fadeInDuration: 0.5,
        fadeOutDuration: 0.5,
        style: INITIAL_TITLE_STYLE,
        keyframes: []
      };

      // 7.6. Set default subtitle animation if none is active
      // "Fade Up" — gentle fade with upward slide, renders well on short-form content
      const defaultSubtitleTemplate = !project.activeSubtitleTemplate ? {
        id: `preset_live_short_${Date.now()}`,
        name: 'Fade Up',
        style: {} as import('react').CSSProperties,
        animation: {
          id: `anim_short_${Date.now()}`,
          name: 'Fade Up Animation',
          duration: 1.5,
          scope: 'line' as const,
          stagger: 0.2,
          effects: [
            { id: 'su1', type: 'opacity' as const, from: 0, to: 1, startAt: 0, endAt: 0.6, easing: 'easeOut' as const },
            { id: 'su2', type: 'translateY' as const, from: 20, to: 0, startAt: 0, endAt: 0.6, easing: 'easeOut' as const },
          ],
        },
      } : null;

      // 7.7. Download and place approved B-roll on V2
      const bRollMediaItems: MediaItem[] = [];
      const bRollSegments: Segment[] = [];
      const approvedBRoll = (short.bRollSuggestions || []).filter(
        s => s.approved && s.pexelsResults && s.pexelsResults.length > 0
      );

      if (approvedBRoll.length > 0) {
        console.log(`[Export Short] Downloading ${approvedBRoll.length} B-roll clips...`);
        progress(`Fetching B-roll (${approvedBRoll.length})…`, 88);
        for (const broll of approvedBRoll) {
          try {
            const selectedVideo = broll.pexelsResults![(broll.selectedVideoIndex ?? 0)];
            if (!selectedVideo?.videoFileUrl) continue;

            // Download via server proxy
            const dlRes = await fetch(`/api/pexels/download?url=${encodeURIComponent(selectedVideo.videoFileUrl)}`);
            if (!dlRes.ok) { console.warn('[Export Short] B-roll download failed:', dlRes.status); continue; }
            const brollBlob = await dlRes.blob();
            const brollFile = new File([brollBlob], `broll_${broll.searchQuery.replace(/\s+/g, '_')}.mp4`, { type: 'video/mp4' });
            const brollUrl = URL.createObjectURL(brollBlob);

            // Probe duration
            const brollVideo = document.createElement('video');
            brollVideo.src = brollUrl;
            await new Promise(r => { brollVideo.onloadedmetadata = r; setTimeout(r, 3000); });
            const brollDuration = brollVideo.duration && isFinite(brollVideo.duration) ? brollVideo.duration : broll.duration;

            const brollMediaItem: MediaItem = {
              id: Math.random().toString(36).substr(2, 9),
              file: brollFile,
              url: brollUrl,
              duration: brollDuration,
              name: `B-Roll: ${broll.searchQuery}`,
              analysis: null,
            };
            bRollMediaItems.push(brollMediaItem);

            // Calculate timeline position: find V1 segment for this clip index
            const v1Seg = newSegments[broll.clipIndex];
            if (!v1Seg) continue;
            const brollTimelineStart = v1Seg.timelineStart + broll.offsetInClip;
            const brollEndTime = Math.min(broll.duration, brollDuration);

            bRollSegments.push({
              id: Math.random().toString(36).substr(2, 9),
              mediaId: brollMediaItem.id,
              startTime: 0,
              endTime: brollEndTime,
              timelineStart: brollTimelineStart,
              track: 1, // V2 — renders on top of V1
              description: `B-Roll: ${broll.searchQuery}`,
              color: '#0d9488', // teal
              audioLinked: false, // No audio from B-roll
              transitionIn: { type: 'FADE' as TransitionType, duration: 0.3, easing: 'easeOut' },
              transitionOut: { type: 'FADE' as TransitionType, duration: 0.3, easing: 'easeIn' },
            });
            console.log(`[Export Short] B-roll placed: "${broll.searchQuery}" at ${brollTimelineStart.toFixed(1)}s on V2`);
          } catch (e) {
            console.warn(`[Export Short] B-roll "${broll.searchQuery}" failed:`, e);
          }
        }
      }

      setProject(prev => ({
        ...prev,
        library: [newMediaItem, ...bRollMediaItems],
        segments: [...newSegments, ...bRollSegments],
        titleLayer: titleLayer,
        ...(defaultSubtitleTemplate ? { activeSubtitleTemplate: defaultSubtitleTemplate } : {}),
      }));
      // Use the short's title as the project name so quick-save labels it correctly
      setProjectName(short.title);
      // Persist blobs for all new media items
      [newMediaItem, ...bRollMediaItems].forEach(item => {
        if (item.file?.size > 0) contentDB.saveMediaBlob(item.id, item.file).catch(e => console.warn('[MediaBlob] save failed:', e));
      });

      // Switch to editor view so user sees the imported clips
      setSelectedMediaId(newMediaItem.id);
      setActiveRightTab('transcript');
      setActivePage('editor');
      safeSetTimelineZoom(1);
      console.log('[Export Short] Clips imported into editor.');
      stage('Imported to timeline', 100);

      // Auto-center person at start and end of each clip (if enabled)
      if (autoCenterOnImport) {
        setTimeout(async () => {
          for (const seg of newSegments) {
            await autoCenterSegment(seg.id, seg.startTime, seg.endTime, seg.timelineStart);
          }
        }, 0);
      }

      console.log('[Export Short] Export complete!');

    } catch (e) {
      console.error('[Export Short] Error:', e);
      alert(`Export failed: ${e instanceof Error ? e.message : 'Unknown error'}`);
    } finally {
      setStatus(ProcessingStatus.IDLE);
    }
  };

  // Expose handleExportShort to the auto-export effect (which runs once on mount,
  // before this function is defined within the same render).
  handleExportShortRef.current = handleExportShort;

  const prepareShortForRender = async (short: GeneratedShort): Promise<{ deps: RendererDeps; name: string } | null> => {
    // 1. Get source video
    const videoRecord = await contentDB.getVideo(short.videoId);
    if (!videoRecord) throw new Error(`Source video not found for "${short.title}"`);

    // 2. Load video blob (cache or download)
    let blob: Blob | undefined;
    const isLocalLibraryVideo = videoRecord.url.startsWith('/api/local-video') || videoRecord.id.startsWith('local_');
    const videoId = isLocalLibraryVideo ? videoRecord.id : extractYoutubeVideoId(videoRecord.url);
    if (videoId) {
      try {
        const cacheRes = await fetch(`/api/local-cache?videoId=${videoId}`);
        const cache = await cacheRes.json();
        if (cache.hasVideo) {
          const localVideoRes = await fetch(`/api/local-video?videoId=${videoId}`);
          if (localVideoRes.ok) blob = await localVideoRes.blob();
        }
      } catch { /* fall through to download */ }
    }
    if (!blob && isLocalLibraryVideo) {
      throw new Error(`Local source video is missing from VibeCut's cache for "${short.title}". Re-import the local video in the Content Library, then export again.`);
    }
    if (!blob) {
      const downloadRes = await fetch(`/api/download?url=${encodeURIComponent(videoRecord.url)}&_t=${Date.now()}`);
      if (!downloadRes.ok) throw new Error(`Download failed for "${short.title}": ${downloadRes.status}`);
      blob = await downloadRes.blob();
    }

    const file = new File([blob], `${short.title}.mp4`, { type: 'video/mp4' });
    const videoUrl = URL.createObjectURL(blob);

    // 3. Get duration
    const video = document.createElement('video');
    video.src = videoUrl;
    await new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(null), 5000);
      video.onloadedmetadata = () => { clearTimeout(timeout); resolve(null); };
      video.onerror = () => { clearTimeout(timeout); resolve(null); };
    });
    const duration = video.duration || short.totalDuration || 60;

    // 3.5. Snap clip boundaries to silence
    let snappedSegments = normalizeImportedShortSegments(short.segments, duration);
    try {
      const audioBuffer = await getAudioBuffer(`short_batch_${short.id}`, file, videoId || undefined);
      snappedSegments = snappedSegments.map(seg => {
        const snapped = snapClipBoundaries(audioBuffer, seg.startTime, seg.endTime, 0.4);
        return { ...seg, startTime: snapped.startTime, endTime: snapped.endTime };
      });
    } catch { /* skip snap */ }

    // 3.6. Remove source-time overlaps between consecutive clips
    for (let i = 1; i < snappedSegments.length; i++) {
      const prev = snappedSegments[i - 1];
      const curr = snappedSegments[i];
      if (curr.startTime < prev.endTime) {
        const mid = (curr.startTime + prev.endTime) / 2;
        snappedSegments[i - 1] = { ...prev, endTime: mid };
        snappedSegments[i] = { ...curr, startTime: mid };
      }
    }

    // 4. Build analysis events (same logic as handleExportShort)
    const allVideoSegmentsRaw = await contentDB.getSegmentsByVideoId(short.videoId);
    const allVideoSegments = normalizeTranscriptSegments(allVideoSegmentsRaw, duration);
    const cleanedSegments = snappedSegments.map(seg => {
      const cleaned = cleanSegmentText(seg.text, seg.removedWordIndices, seg.keywords);
      const removed = new Set(seg.removedWordIndices || []);
      const wordTimings = seg.wordTimings?.filter((_, wordIndex) => !removed.has(wordIndex));
      return { ...seg, text: cleaned.text, keywords: cleaned.keywords, wordTimings };
    });

    const analysisEvents: AnalysisEvent[] = [];
    const claimedTimeRanges2 = new Set<string>();

    // Helper: expand a DB segment into per-word events, clamped to clip boundaries
    const expandWordsForClip2 = (seg: any, clipStart: number, clipEnd: number) => {
      const wordEvents: { start: number; end: number; text: string }[] = [];
      const wordTimings = (seg.wordTimings || []).filter((wt: any) => wt && wt.text);
      if (wordTimings.length > 0) {
        for (const wt of wordTimings) {
          const word = wt.text.trim();
          if (!word) continue;
          if (wt.end <= clipStart || wt.start >= clipEnd) continue;
          wordEvents.push({ start: wt.start, end: wt.end, text: word });
        }
      } else {
        const allWords = (seg.text || '').split(/\s+/).filter(Boolean);
        if (allWords.length === 0) return wordEvents;
        const per = seg.duration / allWords.length;
        for (let i = 0; i < allWords.length; i++) {
          const s = seg.start + i * per;
          const e = s + per;
          if (e <= clipStart || s >= clipEnd) continue;
          wordEvents.push({ start: s, end: e, text: allWords[i] });
        }
      }
      return wordEvents;
    };

    cleanedSegments.forEach((clipSeg) => {
      const clipRaw = allVideoSegments.filter(s => {
        const segEnd = s.start + s.duration;
        return segEnd > clipSeg.startTime && s.start < clipSeg.endTime;
      });

      if (short.captionMode !== 'none' && short.captionMode === 'words') {
        const words = getClipKaraokeWords(clipSeg);
        if (words.length === 0) {
          throw new Error(`Clip "${clipSeg.text || `${clipSeg.startTime.toFixed(2)}-${clipSeg.endTime.toFixed(2)}s`}" is missing karaoke timings. Re-import JSON with karaokeTimings before exporting to the timeline.`);
        }
        for (const w of words) {
          const key = `${w.start.toFixed(3)}_${w.end.toFixed(3)}`;
          if (claimedTimeRanges2.has(key)) continue;
          claimedTimeRanges2.add(key);
          analysisEvents.push({
            type: 'dialogue', startTime: w.start, endTime: w.end, label: 'speech',
            details: w.text, wordEmphases: resolveKeywordsForEvent(w.text, cleanedSegments, w.start, w.end),
            wordTimings: [w],
          });
        }
      }
    });

    if (short.captionMode !== 'words' && short.captionMode !== 'none') {
      cleanedSegments.forEach((clipSeg) => {
        const clipWords = getClipKaraokeWords(clipSeg);
        if (clipWords.length === 0) {
          throw new Error(`Clip "${clipSeg.text || `${clipSeg.startTime.toFixed(2)}-${clipSeg.endTime.toFixed(2)}s`}" is missing karaoke timings. Re-import JSON with karaokeTimings before exporting to the timeline.`);
        }
        appendCaptionChunksFromWords(analysisEvents, clipWords, cleanedSegments);
      });
    }

    if (analysisEvents.length === 0) {
      cleanedSegments.forEach(seg => {
        analysisEvents.push({
          type: 'dialogue', startTime: seg.startTime, endTime: seg.endTime, label: 'speech',
          details: seg.text, wordEmphases: seg.keywords?.filter(k => k.enabled) || [],
        });
      });
    }

    const normalizedAnalysisEvents = normalizeDialogueEventRanges(analysisEvents);

    // 5. Create MediaItem
    const newMediaItem: MediaItem = {
      id: Math.random().toString(36).substr(2, 9),
      file, url: videoUrl, duration, name: short.title,
      youtubeVideoId: videoId || undefined,
      analysis: { summary: `AI Short: ${short.prompt || 'Auto-generated'}`, events: normalizedAnalysisEvents, generatedAt: new Date() },
    };
    await contentDB.saveMediaBlob(newMediaItem.id, file).catch(() => {});

    // 6. Build timeline segments
    const FADE_DURATION = 1.0;
    const clipCount = snappedSegments.length;
    let timelinePosition = 0;
    const newSegments: Segment[] = snappedSegments.map((clipSeg, index) => {
      const clipDuration = clipSeg.endTime - clipSeg.startTime;
      const segment: Segment = {
        id: Math.random().toString(36).substr(2, 9),
        mediaId: newMediaItem.id,
        startTime: clipSeg.startTime, endTime: clipSeg.endTime,
        timelineStart: timelinePosition, track: 0,
        description: `${short.title} - Clip ${index + 1}`,
        color: `hsl(${280 + index * 20}, 60%, 40%)`,
        transitionIn: index === 0 ? { type: 'FADE' as TransitionType, duration: FADE_DURATION, easing: 'easeOut' } : undefined,
        transitionOut: index === clipCount - 1 ? { type: 'FADE' as TransitionType, duration: FADE_DURATION, easing: 'easeIn' } : undefined,
      };
      timelinePosition += clipDuration;
      return segment;
    });

    // 7. Title layer
    const titleLayer: TitleLayer = {
      id: Math.random().toString(36).substr(2, 9),
      text: short.hookTitle || short.title,
      startTime: 0, endTime: 4, fadeInDuration: 0.5, fadeOutDuration: 0.5,
      style: INITIAL_TITLE_STYLE, keyframes: [],
    };

    // 8. Default subtitle animation
    const defaultSubtitleTemplate = {
      id: `preset_batch_${Date.now()}`, name: 'Fade Up', style: {} as React.CSSProperties,
      animation: {
        id: `anim_batch_${Date.now()}`, name: 'Fade Up Animation', duration: 1.5, scope: 'line' as const, stagger: 0.2,
        effects: [
          { id: 'su1', type: 'opacity' as const, from: 0, to: 1, startAt: 0, endAt: 0.6, easing: 'easeOut' as const },
          { id: 'su2', type: 'translateY' as const, from: 20, to: 0, startAt: 0, endAt: 0.6, easing: 'easeOut' as const },
        ],
      },
    };

    // 9. Download B-roll
    const bRollMediaItems: MediaItem[] = [];
    const bRollSegments: Segment[] = [];
    const approvedBRoll = (short.bRollSuggestions || []).filter(s => s.approved && s.pexelsResults?.length);
    for (const broll of approvedBRoll) {
      try {
        const selectedVideo = broll.pexelsResults![(broll.selectedVideoIndex ?? 0)];
        if (!selectedVideo?.videoFileUrl) continue;
        const dlRes = await fetch(`/api/pexels/download?url=${encodeURIComponent(selectedVideo.videoFileUrl)}`);
        if (!dlRes.ok) continue;
        const brollBlob = await dlRes.blob();
        const brollFile = new File([brollBlob], `broll_${broll.searchQuery.replace(/\s+/g, '_')}.mp4`, { type: 'video/mp4' });
        const brollUrl = URL.createObjectURL(brollBlob);
        const brollVideo = document.createElement('video');
        brollVideo.src = brollUrl;
        await new Promise(r => { brollVideo.onloadedmetadata = r; setTimeout(r, 3000); });
        const brollDuration = brollVideo.duration && isFinite(brollVideo.duration) ? brollVideo.duration : broll.duration;
        const brollMediaItem: MediaItem = {
          id: Math.random().toString(36).substr(2, 9), file: brollFile, url: brollUrl,
          duration: brollDuration, name: `B-Roll: ${broll.searchQuery}`, analysis: null,
        };
        bRollMediaItems.push(brollMediaItem);
        const v1Seg = newSegments[broll.clipIndex];
        if (!v1Seg) continue;
        bRollSegments.push({
          id: Math.random().toString(36).substr(2, 9), mediaId: brollMediaItem.id,
          startTime: 0, endTime: Math.min(broll.duration, brollDuration),
          timelineStart: v1Seg.timelineStart + broll.offsetInClip, track: 1,
          description: `B-Roll: ${broll.searchQuery}`, color: '#0d9488', audioLinked: false,
          transitionIn: { type: 'FADE' as TransitionType, duration: 0.3, easing: 'easeOut' },
          transitionOut: { type: 'FADE' as TransitionType, duration: 0.3, easing: 'easeIn' },
        });
        await contentDB.saveMediaBlob(brollMediaItem.id, brollFile).catch(() => {});
      } catch { /* skip failed b-roll */ }
    }

    // 10. Build self-contained deps snapshot
    const allLibrary = [newMediaItem, ...bRollMediaItems];
    const allSegments = [...newSegments, ...bRollSegments];

    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }

    const deps: RendererDeps = {
      segments: allSegments,
      globalKeyframes: [],
      titleLayer,
      subtitleStyle: project.subtitleStyle || {} as any,
      titleStyle: (project as any).titleStyle || project.subtitleStyle || {},
      activeSubtitleTemplate: (project as any).activeSubtitleTemplate || defaultSubtitleTemplate,
      activeTitleTemplate: (project as any).activeTitleTemplate || null,
      activeKeywordAnimation: (project as any).activeKeywordAnimation || null,
      removedWords: [],
      library: allLibrary,
      videoRefs: new Map(), // OfflineRenderer creates its own pool from library URLs
      audioContext: audioContextRef.current,
      audioSourcesRef: new WeakMap(),
      safeZoneHeight: safeZoneRef.current?.getBoundingClientRect().height || 720,
      audioMixer: (project as any).audioMixer || undefined,
      getCombinedTransform,
      setIsExporting: (v: boolean) => { isExportingRef.current = v; setIsExporting(v); },
      dialogueLayerVisible: project.dialogueLayerVisible,
      titlesLayerVisible: project.titlesLayerVisible,
      getSequenceColorCorrection: (time: number) => sequenceColorAtTime(
        project.sequenceColorCorrection,
        project.sequenceColorKeyframes,
        time
      ),
      maskLayers: project.maskLayers || [],
    };

    return { deps, name: short.title };
  };

  // Export All Shorts — prepare each short and add all to render queue
  const handleExportAllShorts = async (shorts: GeneratedShort[], settings: ExportSettings) => {
    console.log(`[Export All] Starting batch export of ${shorts.length} shorts...`);
    setStatus(ProcessingStatus.TRANSCRIBING);

    let queued = 0;
    const errors: string[] = [];

    for (let i = 0; i < shorts.length; i++) {
      const short = shorts[i];
      try {
        console.log(`[Export All] Preparing ${i + 1}/${shorts.length}: "${short.title}"`);
        const result = await prepareShortForRender(short);
        if (result) {
          renderQueue.addJob(settings, `${result.name}`, result.deps);
          queued++;
          console.log(`[Export All] Queued: "${result.name}"`);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Unknown error';
        console.error(`[Export All] Failed to prepare "${short.title}":`, msg);
        errors.push(`${short.title}: ${msg}`);
      }
    }

    setStatus(ProcessingStatus.IDLE);
    setActiveRightTab('render');
    setActivePage('editor');

    if (errors.length > 0) {
      alert(`Queued ${queued}/${shorts.length} shorts for export.\n\nFailed:\n${errors.join('\n')}`);
    } else {
      console.log(`[Export All] All ${queued} shorts queued successfully.`);
    }
  };

  const handleSplit = (time: number) => {
    const splitTime = Math.max(0, Math.round(time * REMOTION_FPS) / REMOTION_FPS);
    const frameMargin = 1 / (REMOTION_FPS * 2);
    const segmentsToSplit = project.segments.filter(s =>
      splitTime > s.timelineStart + frameMargin &&
      splitTime < (s.timelineStart + (s.endTime - s.startTime)) - frameMargin
    );
    if (segmentsToSplit.length === 0) return;

    // Save undo snapshot before modifying segments
    pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });

    setProject(prev => {
      let newSegments = [...prev.segments];
      segmentsToSplit.forEach(seg => {
        const splitPointTimeline = splitTime;
        const splitPointSource = seg.startTime + (splitPointTimeline - seg.timelineStart);
        // Keep the ORIGINAL id on the RIGHT half (seg2). The playhead parks at the
        // cut, so seg2 is the active half — reusing its id means React preserves that
        // <video> element instead of remounting it, avoiding a stream re-buffer
        // (waveform/audio "reload") and a black frame on the clip you're looking at.
        // Only the now-inactive left half (seg1) gets a fresh element.
        const seg1 = { ...seg, id: Math.random().toString(36).substr(2, 9), endTime: splitPointSource, transitionOut: undefined };
        const seg2 = { ...seg, startTime: splitPointSource, timelineStart: splitPointTimeline, transitionIn: undefined };
        newSegments = newSegments.filter(s => s.id !== seg.id);
        newSegments.push(seg1, seg2);
      });
      // Park the playhead exactly on the (frame-snapped) cut so the razor line and
      // the playhead always coincide — otherwise a sub-frame playhead time would
      // cut on the nearest frame but stay drawn slightly off the cut.
      return { ...prev, segments: newSegments, currentTime: splitTime };
    });
  };

  const handleUpdateSegments = (updatedSegments: Segment[]) => {
    setProject(prev => {
      let newSegs = [...prev.segments];
      for (const updated of updatedSegments) {
        newSegs = newSegs.map(s => s.id === updated.id ? updated : s);
      }
      return { ...prev, segments: newSegs };
    });
  };

  const handleUpdateTransition = (segId: string, side: 'in' | 'out', transition: Transition | undefined) => {
    setProject(prev => {
      const segIndex = prev.segments.findIndex(s => s.id === segId);
      if (segIndex === -1) return prev;

      const seg = prev.segments[segIndex];
      const updatedSegments = [...prev.segments];

      updatedSegments[segIndex] = {
        ...seg,
        [side === 'in' ? 'transitionIn' : 'transitionOut']: transition
      };

      return { ...prev, segments: updatedSegments };
    });
    // Clear the transition selection after removal so the panel reverts to clip properties
    if (transition === undefined) {
      setSelectedTransition(null);
    }
  };

  const handleDeleteTitleLayer = () => {
    setProject(prev => ({ ...prev, titleLayer: null }));
    setIsTitleSelected(false);
  };

  // --- Audio Unlink/Link ---
  const handleUnlinkAudio = (segId: string) => {
    setProject(prev => {
      const segIndex = prev.segments.findIndex(s => s.id === segId);
      if (segIndex === -1) return prev;
      const seg = prev.segments[segIndex];
      if (seg.type === 'audio' || seg.type === 'blank') return prev; // already audio-only or blank
      if (seg.audioLinked === false) return prev; // already unlinked

      const audioSegId = `audio_${seg.id}_${Date.now()}`;
      const audioSeg: Segment = {
        ...seg,
        id: audioSegId,
        type: 'audio',
        audioLinked: false,
        linkedSegmentId: seg.id,
        // Audio segments don't need video-specific data
        trackers: undefined,
        trackingData: undefined,
        // Reset transitions — user can add audio fades separately
        transitionIn: undefined,
        transitionOut: undefined,
        color: '#22c55e', // green for audio
      };

      const updatedSegments = [...prev.segments];
      updatedSegments[segIndex] = {
        ...seg,
        audioLinked: false,
        linkedSegmentId: audioSegId,
      };
      updatedSegments.push(audioSeg);

      return { ...prev, segments: updatedSegments };
    });
  };

  const handleRelinkAudio = (segId: string) => {
    setProject(prev => {
      const seg = prev.segments.find(s => s.id === segId);
      if (!seg) return prev;

      // Find the counterpart
      let videoSeg: Segment | undefined;
      let audioSeg: Segment | undefined;

      if (seg.type === 'audio') {
        audioSeg = seg;
        videoSeg = prev.segments.find(s => s.id === seg.linkedSegmentId);
      } else {
        videoSeg = seg;
        audioSeg = prev.segments.find(s => s.id === seg.linkedSegmentId && s.type === 'audio');
      }

      if (!videoSeg || !audioSeg) return prev;

      // Remove audio segment, restore video segment's audio link
      const updatedSegments = prev.segments
        .filter(s => s.id !== audioSeg!.id)
        .map(s => s.id === videoSeg!.id ? {
          ...s,
          audioLinked: undefined, // back to default (linked)
          linkedSegmentId: undefined,
        } : s);

      return { ...prev, segments: updatedSegments };
    });
  };

  const handleDeleteTrack = (trackId: number) => {
    if (trackId === 0) return;
    pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });
    setProject(prev => {
      // Collect IDs of segments on the deleted track
      const deletedIds = new Set(prev.segments.filter(s => (s.track || 0) === trackId).map(s => s.id));
      // Remove segments on deleted track + orphaned linked segments
      let newSegments = prev.segments.filter(s => {
        if ((s.track || 0) === trackId) return false;
        if (s.linkedSegmentId && deletedIds.has(s.linkedSegmentId)) return false;
        return true;
      });
      // Renumber tracks above the gap to fill it
      newSegments = newSegments.map(s => {
        const t = s.track || 0;
        return t > trackId ? { ...s, track: t - 1 } : s;
      });
      return { ...prev, segments: newSegments };
    });
    setSelectedSegmentIds([]);
  };

  const handleSwapTracks = (trackA: number, trackB: number) => {
    if (trackA === trackB) return;
    // Prevent swapping between audio-only and video tracks
    const aIsAudioOnly = project.segments.some(s => (s.track || 0) === trackA && s.type === 'audio')
      && !project.segments.some(s => (s.track || 0) === trackA && s.type !== 'audio');
    const bIsAudioOnly = project.segments.some(s => (s.track || 0) === trackB && s.type === 'audio')
      && !project.segments.some(s => (s.track || 0) === trackB && s.type !== 'audio');
    if (aIsAudioOnly !== bIsAudioOnly) return; // Don't swap across categories
    pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s => {
        const t = s.track || 0;
        if (t === trackA) return { ...s, track: trackB };
        if (t === trackB) return { ...s, track: trackA };
        return s;
      })
    }));
  };

  const handleSwapAudioTracks = (trackA: number, trackB: number) => {
    if (trackA === trackB) return;
    pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });
    setProject(prev => ({
      ...prev,
      segments: prev.segments.map(s => {
        if (s.type !== 'audio') return s;
        const t = s.track || 0;
        if (t === trackA) return { ...s, track: trackB };
        if (t === trackB) return { ...s, track: trackA };
        return s;
      })
    }));
  };

  // Insert-style track reorder. `position` is relative to targetId.
  // Renumbers tracks within a category (video or audio-only) using a two-pass
  // remap (via a high temp range) to avoid collisions with the other category's
  // numbered tracks. `filter` decides which segments belong to this category.
  const moveTrackInsert = (
    sourceId: number,
    targetId: number,
    position: 'above' | 'below',
    filter: (s: Segment, allOnTrack: Segment[]) => boolean,
  ) => {
    if (sourceId === targetId) return;
    const segs = project.segments;
    // Collect the ordered list of trackIds in this category
    const trackToSegs = new Map<number, Segment[]>();
    for (const s of segs) {
      const t = s.track || 0;
      if (!trackToSegs.has(t)) trackToSegs.set(t, []);
      trackToSegs.get(t)!.push(s);
    }
    const categoryTracks: number[] = [];
    for (const [t, list] of trackToSegs.entries()) {
      if (list.some(s => filter(s, list))) categoryTracks.push(t);
    }
    categoryTracks.sort((a, b) => a - b);
    if (!categoryTracks.includes(sourceId) || !categoryTracks.includes(targetId)) return;

    // Reorder
    const without = categoryTracks.filter(t => t !== sourceId);
    const targetIdx = without.indexOf(targetId);
    const insertAt = position === 'above' ? targetIdx : targetIdx + 1;
    without.splice(insertAt, 0, sourceId);
    // If the order didn't actually change, bail
    if (without.every((t, i) => t === categoryTracks[i])) return;

    // Build remap oldTrackId -> newTrackId (same set, new order)
    const remap = new Map<number, number>();
    without.forEach((oldId, i) => remap.set(oldId, categoryTracks[i]));

    pushUndo({ type: 'segments', segments: segs.map(s => ({ ...s })) });
    // Two-pass: shift affected segments into a high temp range first to avoid
    // colliding with each other during in-place renumbering.
    const TEMP_BASE = 100000;
    const stagedSegs = segs.map(s => {
      const t = s.track || 0;
      if (!remap.has(t)) return s;
      // Only move segments that actually belong to this category
      const trackSegs = trackToSegs.get(t) || [];
      if (!filter(s, trackSegs)) return s;
      return { ...s, track: TEMP_BASE + t };
    });
    const finalSegs = stagedSegs.map(s => {
      const t = s.track || 0;
      if (t < TEMP_BASE) return s;
      const origId = t - TEMP_BASE;
      const newId = remap.get(origId);
      return newId == null ? s : { ...s, track: newId };
    });
    setProject(prev => ({ ...prev, segments: finalSegs }));
  };

  const handleMoveVideoTrack = (sourceId: number, targetId: number, position: 'above' | 'below') => {
    // A track is "video" if it has any non-audio segment on it.
    moveTrackInsert(sourceId, targetId, position, (_s, list) => list.some(x => x.type !== 'audio'));
  };

  const handleMoveAudioTrack = (sourceId: number, targetId: number, position: 'above' | 'below') => {
    // Audio-only track: only audio segments on it. Renumber only the audio segments.
    moveTrackInsert(
      sourceId,
      targetId,
      position,
      (s, list) => s.type === 'audio' && list.every(x => x.type === 'audio'),
    );
  };

  const handleSegmentSelect = (seg: Segment, isMulti: boolean) => {
    setSelectedTransition(null);
    setSelectedDialogues([]); // Deselect dialogue
    setIsTitleSelected(false); // Deselect title
    // Don't change right tab — keep whatever the user has open
    if (isMulti) {
      setSelectedSegmentIds(prev => prev.includes(seg.id) ? prev.filter(id => id !== seg.id) : [...prev, seg.id]);
    } else {
      setSelectedSegmentIds([seg.id]);
      // Auto-select clip as transform target in Graph Editor
      setTransformTarget(seg.id);
    }
  };

  const handleTransitionSelect = (segId: string, side: 'in' | 'out', x: number, y: number) => {
    setSelectedSegmentIds([segId]);
    setSelectedDialogues([]); // Deselect dialogue
    setIsTitleSelected(false); // Deselect title
    setSelectedTransition({ segId, side });
    setActiveRightTab('transitions');
    setActiveLeftTab('properties');
  };

  const handleDialogueSelect = (mediaId: string, index: number, isShift?: boolean) => {
    console.log('[App] Dialog Selected:', { mediaId, index, isShift });
    setSelectedSegmentIds([]); // Deselect clips
    setSelectedTransition(null);
    setIsTitleSelected(false); // Deselect title
    if (isShift && selectedDialogues.length > 0 && selectedDialogues[0].mediaId === mediaId) {
      // Add to selection (if not already selected), keep sorted by index
      setSelectedDialogues(prev => {
        if (prev.some(d => d.index === index)) return prev;
        return [...prev, { mediaId, index }].sort((a, b) => a.index - b.index);
      });
    } else {
      setSelectedDialogues([{ mediaId, index }]);
    }
    setTransformTarget(`subtitle_${mediaId}_${index}`);
  };

  const handleTitleSelect = (title: TitleLayer) => {
    console.log('[App] Title Selected:', title);
    setSelectedSegmentIds([]);
    setSelectedTransition(null);
    setSelectedDialogues([]);
    setIsTitleSelected(true);
    setTransformTarget('title_layer');
  };

  // Helper: re-run overlap normalization only when the time range actually
  // changed. Avoids reordering events on pure text/style edits where the user
  // expects index stability.
  const maybeNormalizeAfterEdit = useCallback(
    (oldEvt: AnalysisEvent, newEvt: AnalysisEvent, allEvents: AnalysisEvent[]) => {
      const timeChanged =
        oldEvt.startTime !== newEvt.startTime ||
        oldEvt.endTime !== newEvt.endTime;
      if (!timeChanged) return allEvents;
      return normalizeDialogueEventRanges(allEvents);
    },
    [normalizeDialogueEventRanges]
  );

  // Helper to update specific event properties deep in the library structure
  const updateSelectedEvent = (updater: (evt: AnalysisEvent) => AnalysisEvent) => {
    if (!selectedDialogue) return;
    setProject(prev => {
      const newLibrary = prev.library.map(media => {
        if (media.id !== selectedDialogue.mediaId || !media.analysis) return media;
        const oldEvt = media.analysis.events[selectedDialogue.index];
        if (!oldEvt) return media;

        const updatedEvt = updater(oldEvt);
        const newEvents = [...media.analysis.events];
        newEvents[selectedDialogue.index] = updatedEvt;

        return {
          ...media,
          analysis: {
            ...media.analysis,
            events: maybeNormalizeAfterEdit(oldEvt, updatedEvt, newEvents),
          },
        };
      });
      return { ...prev, library: newLibrary };
    });
  };

  const handleUpdateDialogue = (mediaId: string, index: number, newEvent: AnalysisEvent) => {
    setProject(prev => {
      const newLibrary = prev.library.map(media => {
        if (media.id !== mediaId || !media.analysis) return media;
        const oldEvt = media.analysis.events[index];
        if (!oldEvt) return media;

        const newEvents = [...media.analysis.events];
        newEvents[index] = newEvent;

        return {
          ...media,
          analysis: {
            ...media.analysis,
            events: maybeNormalizeAfterEdit(oldEvt, newEvent, newEvents),
          },
        };
      });
      return { ...prev, library: newLibrary };
    });
  };

  const handleDeleteDialogue = (mediaId: string, index: number) => {
    setProject(prev => {
      const newLibrary = prev.library.map(media => {
        if (media.id !== mediaId || !media.analysis) return media;
        const newEvents = [...media.analysis.events];
        // Remove the event
        newEvents.splice(index, 1);

        return {
          ...media,
          analysis: { ...media.analysis, events: newEvents }
        };
      });
      return { ...prev, library: newLibrary };
    });
    // Deselect if we deleted the selected one or if selection index invalid
    if (selectedDialogue?.mediaId === mediaId) {
      setSelectedDialogues([]);
    }
  };

  const handleUpdateDialogueText = (newText: string) => {
    if (selectedDialogue) {
      const media = project.library.find(m => m.id === selectedDialogue.mediaId);
      const current = media?.analysis?.events[selectedDialogue.index];
      if (current) {
        pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
      }
    }
    updateSelectedEvent(evt => ({ ...evt, details: newText }));
  };

  const handleUpdateDialogueFade = (updates: { fadeInDuration?: number; fadeOutDuration?: number }) => {
    if (!selectedDialogue) return;
    const media = project.library.find(m => m.id === selectedDialogue.mediaId);
    const current = media?.analysis?.events[selectedDialogue.index];
    if (current) {
      pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
    }
    updateSelectedEvent(evt => ({
      ...evt,
      ...(updates.fadeInDuration !== undefined ? { fadeInDuration: Math.max(0, updates.fadeInDuration) || undefined } : {}),
      ...(updates.fadeOutDuration !== undefined ? { fadeOutDuration: Math.max(0, updates.fadeOutDuration) || undefined } : {}),
    }));
  };

  const handleAutoWrapDialogue = () => {
    if (!selectedDialogue) return;
    const media = project.library.find(m => m.id === selectedDialogue.mediaId);
    const current = media?.analysis?.events[selectedDialogue.index];
    if (!current || current.type !== 'dialogue') return;

    // Compute max width from safe zone
    const szWidth = safeZoneRef.current?.getBoundingClientRect().width || viewportSize.width || 640;
    const maxWidth = szWidth * 0.9; // 90% to account for padding

    const style = current.styleOverride || project.subtitleStyle;
    const newText = autoWrapDialogueText(
      current.details,
      style.fontSize || 16,
      style.fontFamily || 'Arial',
      maxWidth,
      style.bold,
    );

    if (newText !== current.details) {
      pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
      updateSelectedEvent(evt => ({ ...evt, details: newText }));
    }
  };

  const handleToggleSubtitleKeyword = (wordIndex: number, word: string) => {
    if (!currentTopMedia || !activeSubtitleEvent) return;
    const evtIndex = currentTopMedia.analysis?.events.indexOf(activeSubtitleEvent) ?? -1;
    if (evtIndex < 0) return;

    const existing = activeSubtitleEvent.wordEmphases || [];
    const found = existing.findIndex(k => k.wordIndex === wordIndex);

    let updated: KeywordEmphasis[];
    if (found >= 0) {
      // Toggle: if enabled, disable; if disabled, remove entirely
      if (existing[found].enabled) {
        updated = existing.map((k, i) => i === found ? { ...k, enabled: false } : k);
      } else {
        updated = existing.filter((_, i) => i !== found);
      }
    } else {
      // Add new keyword
      const cleanWord = word.toLowerCase().replace(/[.,!?;:'"()]/g, '');
      updated = [...existing, { word: cleanWord, wordIndex, enabled: true }];
    }

    handleUpdateDialogue(currentTopMedia.id, evtIndex, {
      ...activeSubtitleEvent,
      wordEmphases: updated,
    });
  };

  const handleUpdateKeywordAnimation = (animation: TextAnimation | null) => {
    if (isTemplateUnlinked && selectedDialogue) {
      // Unlinked: update per-event keywordAnimation
      const media = project.library.find(m => m.id === selectedDialogue.mediaId);
      const current = media?.analysis?.events[selectedDialogue.index];
      if (current) {
        pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
        updateSelectedEvent(evt => ({ ...evt, keywordAnimation: animation || undefined }));
      }
    } else {
      // Linked: update global activeKeywordAnimation
      pushUndo({ type: 'keywordAnimation', animation: project.activeKeywordAnimation });
      setProject(p => ({ ...p, activeKeywordAnimation: animation }));
    }
  };

  const handleUpdateSubtitleStyle = (newStyle: Partial<SubtitleStyle>) => {
    // Debounced undo: capture state on first change, reset after 500ms idle
    if (!styleUndoCaptured.current) {
      styleUndoCaptured.current = true;
      if (isSubtitleUnlinked && selectedDialogue) {
        const media = project.library.find(m => m.id === selectedDialogue.mediaId);
        const current = media?.analysis?.events[selectedDialogue.index];
        if (current) {
          pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
        }
      } else {
        pushUndo({ type: 'subtitleStyle', style: { ...project.subtitleStyle } });
      }
    }
    if (styleUndoTimer.current) clearTimeout(styleUndoTimer.current);
    styleUndoTimer.current = setTimeout(() => { styleUndoCaptured.current = false; }, 500);

    if (isSubtitleUnlinked) {
      // Update the override on the specific event
      updateSelectedEvent(evt => ({
        ...evt,
        styleOverride: { ...(evt.styleOverride || project.subtitleStyle), ...newStyle }
      }));
    } else {
      // Update global style
      setProject(prev => ({
        ...prev,
        subtitleStyle: { ...prev.subtitleStyle, ...newStyle }
      }));
    }
  };

  const handleUpdateTitleLayer = (updates: Partial<TitleLayer>) => {
    if (!project.titleLayer) return;
    setProject(prev => {
      if (!prev.titleLayer) return prev;
      const updated = { ...prev, titleLayer: { ...prev.titleLayer, ...updates } };
      // Auto-seek to title start when animation changes so user sees it
      if ('animation' in updates && prev.titleLayer) {
        updated.currentTime = Math.max(0, prev.titleLayer.startTime - 0.1);
        updated.isPlaying = false;
      }
      return updated;
    });
  };

  const handleToggleSubtitleUnlink = () => {
    if (!selectedDialogue) return;
    const media = project.library.find(m => m.id === selectedDialogue.mediaId);
    const current = media?.analysis?.events[selectedDialogue.index];
    if (current) {
      pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
    }

    if (isSubtitleUnlinked) {
      // Revert to Global (Remove Override)
      updateSelectedEvent(evt => {
        const { styleOverride, ...rest } = evt;
        return rest;
      });
    } else {
      // Unlink (Create Override by copying global)
      updateSelectedEvent(evt => ({
        ...evt,
        styleOverride: { ...project.subtitleStyle }
      }));
    }
  };

  const handleToggleTemplateUnlink = () => {
    if (!selectedDialogue) return;
    const media = project.library.find(m => m.id === selectedDialogue.mediaId);
    const current = media?.analysis?.events[selectedDialogue.index];
    if (current) {
      pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
    }

    if (isTemplateUnlinked) {
      // Revert to Global (Remove Override)
      updateSelectedEvent(evt => {
        const { templateOverride, ...rest } = evt;
        return rest;
      });
    } else {
      // Unlink (Create Override by copying global template)
      if (project.activeSubtitleTemplate) {
        updateSelectedEvent(evt => ({
          ...evt,
          templateOverride: { ...project.activeSubtitleTemplate! }
        }));
      }
    }
  };

  /**
   * Apply a template scoped to the currently selected dialogue event.
   * Used by the AI generator — picking a variant for a specific clip should
   * affect ONLY that clip's caption, not all dialogue globally.
   * Falls back to global if no event is selected.
   */
  const handleApplyTemplateScoped = (template: SubtitleTemplate) => {
    if (selectedDialogue && selectedDialogueEvent) {
      const media = project.library.find(m => m.id === selectedDialogue.mediaId);
      const current = media?.analysis?.events[selectedDialogue.index];
      if (current) {
        pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
      }
      updateSelectedEvent(evt => ({ ...evt, templateOverride: template }));
    } else {
      pushUndo({ type: 'subtitleTemplate', template: project.activeSubtitleTemplate });
      setProject(p => ({ ...p, activeSubtitleTemplate: template }));
    }
    const seekTarget = getAnimationSeekTarget();
    if (seekTarget !== null) {
      setProject(p => ({ ...p, currentTime: seekTarget, isPlaying: false }));
    }
  };

  const handleUpdateSubtitleTemplate = (template: SubtitleTemplate) => {
    if (isTemplateUnlinked) {
      // Push undo for per-event template change
      if (selectedDialogue) {
        const media = project.library.find(m => m.id === selectedDialogue.mediaId);
        const current = media?.analysis?.events[selectedDialogue.index];
        if (current) {
          pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
        }
      }
      // Update only the override on this specific event
      updateSelectedEvent(evt => ({
        ...evt,
        templateOverride: template
      }));
    } else {
      // Push undo for global template change
      pushUndo({ type: 'subtitleTemplate', template: project.activeSubtitleTemplate });
      // Update global template
      setProject(p => ({ ...p, activeSubtitleTemplate: template }));
    }

    // Auto-seek to subtitle start so user can see the animation play
    const seekTarget = getAnimationSeekTarget();
    if (seekTarget !== null) {
      setProject(p => ({ ...p, currentTime: seekTarget, isPlaying: false }));
    }
  };

  /** Find the best time to seek to so the user can preview a subtitle animation */
  const getAnimationSeekTarget = (): number | null => {
    // If a specific subtitle is selected, seek to its start
    if (selectedDialogueEvent) {
      const topSeg = activeSegments[activeSegments.length - 1];
      if (topSeg) {
        // Convert source time back to timeline time
        const timelineTime = topSeg.timelineStart + (selectedDialogueEvent.startTime - topSeg.startTime);
        return Math.max(0, timelineTime - 0.1); // Slight offset so animation starts fresh
      }
    }
    // If there's an active subtitle on screen, seek to its start
    if (activeSubtitleEvent) {
      const topSeg = activeSegments[activeSegments.length - 1];
      if (topSeg) {
        const timelineTime = topSeg.timelineStart + (activeSubtitleEvent.startTime - topSeg.startTime);
        return Math.max(0, timelineTime - 0.1);
      }
    }
    // If there are any subtitle events at all, seek to the first one
    const firstMedia = project.library.find(m => m.analysis?.events.some(e => e.type === 'dialogue'));
    if (firstMedia?.analysis) {
      const firstDialogue = firstMedia.analysis.events.find(e => e.type === 'dialogue');
      if (firstDialogue) {
        const seg = project.segments.find(s => s.mediaId === firstMedia.id);
        if (seg) {
          const timelineTime = seg.timelineStart + (firstDialogue.startTime - seg.startTime);
          return Math.max(0, timelineTime - 0.1);
        }
      }
    }
    return null;
  };

  const handleMergeDialogues = () => {
    if (selectedDialogues.length < 2) return;
    const mediaId = selectedDialogues[0].mediaId;
    if (!selectedDialogues.every(d => d.mediaId === mediaId)) return;

    const media = project.library.find(m => m.id === mediaId);
    if (!media?.analysis) return;

    const indices = selectedDialogues.map(d => d.index).sort((a, b) => a - b);
    const events = indices.map(i => media.analysis!.events[i]);

    // Push full events array for undo
    pushUndo({ type: 'dialogueEvents', mediaId, events: [...media.analysis.events] });

    const merged: AnalysisEvent = {
      startTime: events[0].startTime,
      endTime: events[events.length - 1].endTime,
      type: 'dialogue',
      label: events[0].label,
      details: events.map(e => e.details).join(' '),
      styleOverride: events[0].styleOverride,
      templateOverride: events[0].templateOverride,
      translateX: events[0].translateX,
      translateY: events[0].translateY,
    };

    const newEvents = [...media.analysis.events];
    newEvents[indices[0]] = merged;
    // Remove remaining merged events in reverse order
    for (let i = indices.length - 1; i > 0; i--) {
      newEvents.splice(indices[i], 1);
    }

    // Merge collapses N events into one — the merged event's range spans the
    // original union, which can now overlap whatever followed the last merged
    // event. Run full normalization to butt those up.
    const normalizedEvents = normalizeDialogueEventRanges(newEvents);
    const mergedStart = merged.startTime;
    const newIndex = normalizedEvents.findIndex(
      e => e.type === 'dialogue' && e.startTime === mergedStart,
    );

    setProject(prev => ({
      ...prev,
      library: prev.library.map(m =>
        m.id === mediaId && m.analysis
          ? { ...m, analysis: { ...m.analysis, events: normalizedEvents } }
          : m
      )
    }));
    setSelectedDialogues([{ mediaId, index: newIndex >= 0 ? newIndex : indices[0] }]);
  };

  const performDelete = (idsToDelete: string[], ripple: boolean) => {
    // Save undo snapshot before deleting
    const segmentsExist = project.segments.some(s => idsToDelete.includes(s.id));
    if (segmentsExist) {
      pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });
    }

    setProject(prev => {
      const segmentsToDelete = prev.segments.filter(s => idsToDelete.includes(s.id));
      if (segmentsToDelete.length === 0) return prev;
      segmentsToDelete.sort((a, b) => b.timelineStart - a.timelineStart);

      let newSegments = [...prev.segments];
      const deletedIdSet = new Set(segmentsToDelete.map(s => s.id));
      segmentsToDelete.forEach(seg => {
        const deletedDuration = seg.endTime - seg.startTime;
        const deletedStart = seg.timelineStart;
        const deletedTrack = seg.track || 0;
        newSegments = newSegments.filter(s => s.id !== seg.id);
        if (ripple) {
          newSegments = newSegments.map(s => {
            if (s.timelineStart > deletedStart + 0.001 && (s.track || 0) === deletedTrack) {
              return { ...s, timelineStart: s.timelineStart - deletedDuration };
            }
            return s;
          });
        }
      });
      // Clean up orphaned audio links: if the deleted segment was the unlinked
      // audio counterpart, keep the video muted (audioLinked: false) but clear
      // linkedSegmentId so the A1 lane filter can hide the ghost reference.
      newSegments = newSegments.map(s => {
        if (s.linkedSegmentId && deletedIdSet.has(s.linkedSegmentId) && s.type !== 'audio') {
          return { ...s, linkedSegmentId: undefined };
        }
        return s;
      });
      return { ...prev, segments: newSegments };
    });
    setSelectedSegmentIds([]);
    setSelectedTransition(null);
  };

  // --- Actions ---
  const handlePlayPause = () => {
    if (project.currentTime >= contentDuration && contentDuration > 0) {
      setProject(p => ({ ...p, currentTime: 0, isPlaying: true }));
      return;
    }
    setProject(p => ({ ...p, isPlaying: !p.isPlaying }));
  };

  const jumpFrame = (frames: number) => setProject(p => ({ ...p, isPlaying: false, currentTime: Math.max(0, p.currentTime + (frames / 30)) }));

  const jumpClip = (direction: 'next' | 'prev') => {
    setProject(p => {
      const points = new Set<number>([0, contentDuration]);
      p.segments.forEach(s => { points.add(s.timelineStart); points.add(s.timelineStart + (s.endTime - s.startTime)); });
      const sorted = Array.from(points).sort((a, b) => a - b);
      let target = direction === 'next' ? sorted.find(t => t > p.currentTime + 0.01) : [...sorted].reverse().find(t => t < p.currentTime - 0.01);
      return { ...p, isPlaying: false, currentTime: target ?? (direction === 'next' ? contentDuration : 0) };
    });
  };

  const handleDeepAnalyze = async (mediaId: string, customPrompt: string = "") => {
    const media = project.library.find(m => m.id === mediaId);
    if (!media) return;
    setStatus(ProcessingStatus.DEEP_ANALYZING);
    const hasDialogue = media.analysis?.events.some(e => e.type === 'dialogue');

    // If we already have dialogue (e.g. from YouTube), ask if we should skip audio analysis
    let skipAudio = false;
    if (hasDialogue) {
      // Simple heuristic: If it has > 5 dialogue events, it's likely a full transcript
      const count = media.analysis!.events.filter(e => e.type === 'dialogue').length;
      if (count > 5) {
        // In a real app we'd ask the user. For now, we assume we want to KEEP the good transcript.
        skipAudio = true;
      }
    }

    try {
      const analysis = await performDeepAnalysis(media.file, media.duration, customPrompt, media.analysis, { skipAudio });
      // Auto-wrap dialogue for portrait aspect ratio
      if (viewportSettings.previewAspectRatio === '9:16') {
        const szWidth = safeZoneRef.current?.getBoundingClientRect().width || 200;
        const maxWidth = szWidth * 0.9;
        const style = project.subtitleStyle;
        if (analysis && analysis.events) {
          for (const event of analysis.events) {
            if (event.type === 'dialogue') {
              event.details = autoWrapDialogueText(
                event.details,
                style.fontSize || 16,
                style.fontFamily || 'Arial',
                maxWidth,
                style.bold,
              );
            }
          }
        }
      }
      setProject(prev => ({
        ...prev,
        library: prev.library.map(m => m.id === mediaId ? { ...m, analysis } : m)
      }));
    } catch (e) {
      console.error(e);
      alert("Deep analysis failed. Please try again.");
    } finally {
      setStatus(ProcessingStatus.IDLE);
    }
  };

  const handleVibeEdit = async () => {
    const activeMedia = project.library.find(m => m.id === selectedMediaId) || currentTopMedia;
    if (!activeMedia || !editPrompt) return;
    setStatus(ProcessingStatus.EDITING);
    try {
      const newSegs = await generateVibeEdit(activeMedia.file, editPrompt, activeMedia.duration, activeMedia.analysis);
      let cursor = 0;
      const mappedSegs = newSegs.map(s => {
        const seg = { ...s, mediaId: activeMedia.id, timelineStart: cursor, track: 0 };
        cursor += (s.endTime - s.startTime);
        return seg;
      });
      setProject(prev => ({ ...prev, segments: mappedSegs, currentTime: 0 }));
    } catch (e) { console.error(e); } finally { setStatus(ProcessingStatus.IDLE); }
  };

  const autoCenterSegment = async (segmentId: string, startTime: number, endTime: number, timelineStart?: number) => {
    autoCenteringRef.current = true;
    setStatus(ProcessingStatus.CENTERING);
    setCenteringProgress('Waiting for video to load...');

    try {
      // Move playhead to this segment so its <video> element gets rendered
      if (timelineStart !== undefined) {
        setProject(prev => ({ ...prev, currentTime: timelineStart + 0.01 }));
        await new Promise(r => setTimeout(r, 50)); // Let React render
      }

      // Wait for the video element to appear and load (React render + video decode)
      let videoEl: HTMLVideoElement | null = null;
      const MAX_WAIT = 10000;
      const POLL = 100;
      let waited = 0;

      while (waited < MAX_WAIT) {
        videoEl = videoRefs.current.get(segmentId) || null;
        if (videoEl && videoEl.readyState >= 2) break;
        await new Promise(r => setTimeout(r, POLL));
        waited += POLL;
      }

      if (!videoEl || videoEl.readyState < 2) {
        console.warn('[AutoCenter] Video not ready after timeout, skipping');
        return;
      }

      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      if (vw === 0 || vh === 0) return;

      const clipDuration = endTime - startTime;
      const MARGIN = 0.1;
      const keyframes: ClipKeyframe[] = [];

      // Center at start
      setCenteringProgress('Analyzing start of clip...');
      const startBlob = await seekAndCaptureFrame(videoEl, startTime + MARGIN);
      if (startBlob) {
        const det = await detectPersonPosition(startBlob);
        if (det.personVisible && det.confidence >= 30) {
          const t = computeCenterTranslation(det, vw, vh, viewportSettings.previewAspectRatio);
          keyframes.push({ time: MARGIN, translateX: t.translateX, translateY: t.translateY, scale: 1, rotation: 0 });
        }
      }

      // Center at end
      if (clipDuration > 0.5) {
        setCenteringProgress('Analyzing end of clip...');
        const endBlob = await seekAndCaptureFrame(videoEl, endTime - MARGIN);
        if (endBlob) {
          const det = await detectPersonPosition(endBlob);
          if (det.personVisible && det.confidence >= 30) {
            const t = computeCenterTranslation(det, vw, vh, viewportSettings.previewAspectRatio);
            keyframes.push({ time: clipDuration - MARGIN, translateX: t.translateX, translateY: t.translateY, scale: 1, rotation: 0 });
          }
        }
      }

      if (keyframes.length > 0) {
        const seg = project.segments.find(s => s.id === segmentId) ?? {
          id: segmentId,
          mediaId: '',
          startTime,
          endTime,
          timelineStart: timelineStart ?? 0,
          track: 0,
          description: 'Auto-centered clip',
          color: '#3b82f6',
        } as Segment;
        const trackingKeys = applyAutoCenterLayers(seg, keyframes);
        setCenteringProgress(`Done! (${trackingKeys.length} tracking keyframe${trackingKeys.length > 1 ? 's' : ''} created)`);
      } else {
        setCenteringProgress('No person detected');
      }

      // Seek back to clip start
      videoEl.currentTime = startTime;
    } catch (e) {
      console.error('[AutoCenter] Error:', e);
    } finally {
      autoCenteringRef.current = false;
      await new Promise(r => setTimeout(r, 800));
      setStatus(ProcessingStatus.IDLE);
      setCenteringProgress('');
    }
  };

  const handleCenterPerson = async () => {
    const currentTime = project.currentTime;
    const activeSegment = project.segments.find(seg =>
      currentTime >= seg.timelineStart &&
      currentTime < seg.timelineStart + (seg.endTime - seg.startTime)
    );

    if (!activeSegment) {
      alert('No clip under the playhead. Move the playhead to a clip first.');
      return;
    }

    setStatus(ProcessingStatus.CENTERING);
    setCenteringProgress('Capturing frame...');

    try {
      const videoEl = videoRefs.current.get(activeSegment.id);
      if (!videoEl || videoEl.readyState < 2) {
        alert('Video not ready. Please wait for the clip to load.');
        setStatus(ProcessingStatus.IDLE);
        setCenteringProgress('');
        return;
      }

      const clipTime = currentTime - activeSegment.timelineStart;
      const frameBlob = await seekAndCaptureFrame(videoEl, activeSegment.startTime + clipTime);
      if (!frameBlob) throw new Error('Frame capture failed');

      setCenteringProgress('Analyzing person position...');
      const detection = await detectPersonPosition(frameBlob);

      if (!detection.personVisible || detection.confidence < 30) {
        alert(`No person detected (confidence: ${detection.confidence}%). Try a different frame.`);
        setStatus(ProcessingStatus.IDLE);
        setCenteringProgress('');
        return;
      }

      const translation = computeCenterTranslation(
        detection, videoEl.videoWidth, videoEl.videoHeight, viewportSettings.previewAspectRatio
      );

      const existing = activeSegment.keyframes ? [...activeSegment.keyframes] : [];
      const clipKey = {
        time: clipTime,
        ...translation,
        scale: 1,
        rotation: 0,
      };
      const filtered = existing.filter(kf => Math.abs(kf.time - clipTime) > 0.01);
      const updated = applyAutoTangentsToTranslateKeys(
        [...filtered, clipKey].sort((a, b) => a.time - b.time),
        [clipTime]
      );
      handleUpdateKeyframes(activeSegment.id, updated);
      setCenteringProgress('Done!');
    } catch (e) {
      console.error('[CenterPerson] Error:', e);
      alert(`Center Person failed: ${e instanceof Error ? e.message : 'Unknown error'}`);
    } finally {
      setStatus(ProcessingStatus.IDLE);
      setCenteringProgress('');
    }
  };

  // ── Gaussian smoothing for scan-generated keyframes ──────────────
  const smoothScannedKeyframes = (kfs: ClipKeyframe[], amount: number): ClipKeyframe[] => {
    const n = kfs.length;
    if (n < 3 || amount === 0) return kfs;
    const maxRadius = Math.max(2, Math.floor(n / 3));
    const radius = Math.max(1, Math.round((amount / 100) * maxRadius));
    const sigma = radius / 2.0;
    return kfs.map((kf, i) => {
      let wSum = 0, wTotal = 0;
      for (let j = Math.max(0, i - radius); j <= Math.min(n - 1, i + radius); j++) {
        const w = Math.exp(-(Math.abs(i - j) ** 2) / (2 * sigma * sigma));
        wSum += kfs[j].translateX * w;
        wTotal += w;
      }
      return { ...kf, translateX: wTotal > 0 ? wSum / wTotal : kf.translateX };
    });
  };

  // ── Scan & Center (template-based, zero tokens) ──────────────────

  /**
   * Scan a single clip through all frames using template matching (no AI, no tokens).
   * Generates keyframes when the person is more than `outOfZoneThreshold` percent
   * away from center (0 = always follow, 28 = only at the 9:16 zone boundary).
   */
  const scanAndCenterClip = async (segmentId: string) => {
    const seg = project.segments.find(s => s.id === segmentId);
    if (!seg) return;

    setStatus(ProcessingStatus.SCANNING);
    setScanProgress('Waiting for video...');

    try {
      // Move playhead to clip so its <video> element gets rendered
      setProject(prev => ({ ...prev, currentTime: seg.timelineStart + 0.01 }));
      await new Promise(r => setTimeout(r, 80));

      let videoEl: HTMLVideoElement | null = null;
      const MAX_WAIT = 10000;
      const POLL = 100;
      let waited = 0;
      while (waited < MAX_WAIT) {
        videoEl = videoRefs.current.get(segmentId) || null;
        if (videoEl && videoEl.readyState >= 2) break;
        await new Promise(r => setTimeout(r, POLL));
        waited += POLL;
      }

      if (!videoEl || videoEl.readyState < 2) {
        alert('Video not ready. Please wait for the clip to load.');
        return;
      }

      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const segment: TrackingSegment = { startTime: seg.startTime, endTime: seg.endTime };

      // Get the File object from the media library for Python tracker upload
      const mediaItem = project.library.find(m => m.id === seg.mediaId);
      const videoFile = mediaItem?.file || null;

      // --- Try Python-enhanced full pipeline first (no API key needed) ---
      setScanMethod('python');
      setScanProgress('Trying Python tracker (MediaPipe + OpenCV)...');
      const pythonResult = await fullScanAndCenter(
        videoEl,
        segment,
        outOfZoneThreshold,
        videoFile,
        (progress, label) => setScanProgress(`${label} (${Math.round(progress * 100)}%)`),
        mediaItem?.youtubeVideoId,
        mediaItem?.id,
      );

      let keyframes: ClipKeyframe[] = [];
      let triggerCount = 0;
      let frameCount = 0;
      let method = 'browser';

      if (pythonResult && pythonResult.keyframes.length > 0) {
        // Python tracker handled detection + tracking in one shot
        keyframes = pythonResult.keyframes;
        triggerCount = pythonResult.triggerCount;
        frameCount = pythonResult.frameCount;
        method = pythonResult.method;
        console.log(`[ScanCenter] Python tracker: ${keyframes.length} keyframes, ${triggerCount} triggers, method=${method}`);
      } else {
        // Fall back to browser-based auto-detect tracking (no API key needed)
        setScanMethod('browser');
        setScanProgress('Detecting person (browser)...');
        console.log('[ScanCenter] Python tracker unavailable, falling back to browser auto-detect');

        // Detect person using skin-tone + motion analysis (no API key)
        const detection = await detectPersonInFrame(videoEl, seg.startTime);
        const personPixelX = detection ? detection.x : vw / 2;
        const personPixelY = detection ? detection.y : vh * 0.4;
        console.log(`[ScanCenter] Browser person detect: (${personPixelX.toFixed(0)}, ${personPixelY.toFixed(0)}) ${detection ? `conf=${detection.confidence.toFixed(0)}%` : '(center fallback)'}`);

        setScanProgress('Tracking person (browser canvas)...');
        const browserResult = await scanAndGenerateThresholdKeyframes(
          videoEl, segment, personPixelX, personPixelY, outOfZoneThreshold,
          (progress, label) => setScanProgress(`${label} (${Math.round(progress * 100)}%)`)
        );
        keyframes = browserResult.keyframes;
        triggerCount = browserResult.triggerCount;
        frameCount = browserResult.frameCount;
        method = 'browser-autodetect';
      }

      if (keyframes.length === 0) {
        alert('Scan complete — no trackable positions found. Try a different clip.');
        return;
      }

      const methodLabel = method.includes('mediapipe') || method.includes('python') || method.includes('optical_flow')
        ? 'Python (MediaPipe + OpenCV)'
        : 'Browser (Canvas)';
      const finalKeyframes = scanSmooth ? smoothScannedKeyframes(keyframes, scanSmoothAmount) : keyframes;
      const trackingKeys = applyAutoCenterLayers(seg, finalKeyframes);
      const smoothNote = scanSmooth ? `\n• Smoothed at ${scanSmoothAmount}%` : '';
      const msg = `Scan complete!\n\n• Engine: ${methodLabel}\n• ${trackingKeys.length} clip tracking keyframes added\n• Matching layer added at the clip boundary\n• ${triggerCount} centering event${triggerCount !== 1 ? 's' : ''}\n• ${frameCount} frames scanned${smoothNote}\n\nCheck the clip tracking keys plus the Global matching keys in the graph.`;
      setScanProgress(`Done — ${keyframes.length} keyframes, ${triggerCount} centering events`);
      alert(msg);
    } catch (e) {
      console.error('[ScanCenter] Error:', e);
      alert(`Scan & Center failed: ${e instanceof Error ? e.message : 'Unknown error'}`);
    } finally {
      setStatus(ProcessingStatus.IDLE);
      setScanProgress('');
      setScanMethod('');
    }
  };

  /**
   * Scan all clips on the timeline sequentially.
   */
  const scanAndCenterAllClips = async () => {
    const videoSegs = project.segments
      .filter(s => s.type === 'video' || !s.type)
      .slice()
      .sort((a, b) => a.timelineStart - b.timelineStart);
    if (videoSegs.length === 0) return;

    setStatus(ProcessingStatus.SCANNING);
    pushUndo({ type: 'keyframes', segmentId: 'global', keyframes: globalKeyframesRef.current.map(kf => ({ ...kf })) });
    const scannedGlobalKeys: ClipKeyframe[] = [];
    const scannedSegments: Segment[] = [];
    for (let i = 0; i < videoSegs.length; i++) {
      setScanProgress(`Scanning clip ${i + 1}/${videoSegs.length}...`);
      const seg = videoSegs[i];

      // Bring video into view
      setProject(prev => ({ ...prev, currentTime: seg.timelineStart + 0.01 }));
      await new Promise(r => setTimeout(r, 100));

      let videoEl: HTMLVideoElement | null = null;
      let waited = 0;
      while (waited < 10000) {
        videoEl = videoRefs.current.get(seg.id) || null;
        if (videoEl && videoEl.readyState >= 2) break;
        await new Promise(r => setTimeout(r, 100));
        waited += 100;
      }
      if (!videoEl || videoEl.readyState < 2) continue;

      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const segment: TrackingSegment = { startTime: seg.startTime, endTime: seg.endTime };
      const mediaItem = project.library.find(m => m.id === seg.mediaId);
      const videoFile = mediaItem?.file || null;
      try {
        // Try Python-enhanced full pipeline first (no API key needed)
        setScanMethod('python');
        setScanProgress(`Clip ${i + 1}/${videoSegs.length}: trying Python tracker...`);
        const pythonResult = await fullScanAndCenter(
          videoEl, segment, outOfZoneThreshold, videoFile,
          (progress, label) => setScanProgress(`Clip ${i + 1}/${videoSegs.length}: ${label}`),
          mediaItem?.youtubeVideoId,
          mediaItem?.id,
        );

        let keyframes: ClipKeyframe[] = [];
        let triggerCount = 0;
        let method = 'browser';

        if (pythonResult && pythonResult.keyframes.length > 0) {
          keyframes = pythonResult.keyframes;
          triggerCount = pythonResult.triggerCount;
          method = pythonResult.method;
        } else {
          // Fall back to browser-based auto-detect tracking (no API key needed)
          setScanMethod('browser');
          setScanProgress(`Clip ${i + 1}/${videoSegs.length}: detecting person (browser)...`);
          console.log(`[ScanAll] Clip ${i + 1}: Python tracker unavailable, falling back to browser auto-detect`);

          // Detect person using skin-tone + motion analysis (no API key)
          const detection = await detectPersonInFrame(videoEl, seg.startTime);
          const personPixelX = detection ? detection.x : vw / 2;
          const personPixelY = detection ? detection.y : vh * 0.4;

          setScanProgress(`Clip ${i + 1}/${videoSegs.length}: tracking (browser canvas)...`);
          const browserResult = await scanAndGenerateThresholdKeyframes(
            videoEl, segment, personPixelX, personPixelY, outOfZoneThreshold,
            (progress, label) => setScanProgress(`Clip ${i + 1}/${videoSegs.length}: ${label}`)
          );
          keyframes = browserResult.keyframes;
          triggerCount = browserResult.triggerCount;
          method = 'browser-autodetect';
        }

        if (keyframes.length > 0) {
          const finalKfs = scanSmooth ? smoothScannedKeyframes(keyframes, scanSmoothAmount) : keyframes;
          const { stableTracking, globalKeys } = makeGlobalAutoCenterKeys(seg, finalKfs);
          if (stableTracking.length > 0 && globalKeys.length > 0) {
            scannedGlobalKeys.push(...globalKeys);
            scannedSegments.push(seg);
          }
        }
        console.log(`[ScanAll] Clip ${i + 1}: ${triggerCount} centering events, ${keyframes.length} keyframes (${method})${scanSmooth ? ` (smoothed ${scanSmoothAmount}%)` : ''}`);
      } catch (e) {
        console.error(`[ScanAll] Clip ${i + 1} failed:`, e);
      }
    }

    if (scannedGlobalKeys.length > 0 && scannedSegments.length > 0) {
      const keysToWrite = matchPrevPos
        ? smoothJumpCutsInGlobalKeys(scannedGlobalKeys, scannedSegments)
        : scannedGlobalKeys;
      const rangeStart = Math.min(...scannedSegments.map(seg => seg.timelineStart));
      const rangeEnd = Math.max(...scannedSegments.map(seg => seg.timelineStart + (seg.endTime - seg.startTime)));
      replaceGlobalTranslateRange(keysToWrite, { start: rangeStart, end: rangeEnd }, false);

      const scannedIds = new Set(scannedSegments.map(seg => seg.id));
      setProject(prev => ({
        ...prev,
        segments: prev.segments.map(seg =>
          scannedIds.has(seg.id) && seg.keyframes?.length ? { ...seg, keyframes: [] } : seg
        ),
      }));
    }

    setScanProgress(`All ${videoSegs.length} clips scanned`);
    setTransformTarget('global');
    await new Promise(r => setTimeout(r, 1500));
    setStatus(ProcessingStatus.IDLE);
    setScanProgress('');
    setScanMethod('');
  };

  // ── Filler Word Removal ──────────────────────────────────────────

  /** Merge overlapping filler ranges so removeSourceRange doesn't double-cut */
  const mergeOverlappingFillers = (fillers: FillerDetectionWithMedia[]): FillerDetectionWithMedia[] => {
    const sorted = [...fillers].sort((a, b) => a.startTime - b.startTime);
    const merged: FillerDetectionWithMedia[] = [];
    for (const f of sorted) {
      const last = merged[merged.length - 1];
      if (last && last.mediaId === f.mediaId && f.startTime <= last.endTime) {
        last.endTime = Math.max(last.endTime, f.endTime);
        last.text += ' + ' + f.text;
      } else {
        merged.push({ ...f });
      }
    }
    return merged;
  };

  /** Filter and re-zero keyframes to a sub-range of the original clip */
  const filterKeyframesForRange = (
    keyframes: ClipKeyframe[] | undefined,
    newStartInClip: number,
    newEndInClip: number
  ): ClipKeyframe[] | undefined => {
    if (!keyframes || keyframes.length === 0) return undefined;
    const filtered = keyframes
      .filter(kf => kf.time >= newStartInClip && kf.time <= newEndInClip)
      .map(kf => ({ ...kf, time: kf.time - newStartInClip }));
    return filtered.length > 0 ? filtered : undefined;
  };

  /**
   * Remove a source-time range from all segments of a given media.
   * Handles: filler at start, end, middle (split), or covering entire segment.
   */
  const removeSourceRange = (
    segments: Segment[],
    mediaId: string,
    fillerStart: number,
    fillerEnd: number
  ): Segment[] => {
    const result: Segment[] = [];
    const MIN_DURATION = 0.05; // ~1.5 frames at 30fps

    for (const seg of segments) {
      if (seg.mediaId !== mediaId) {
        result.push(seg);
        continue;
      }

      const overlapStart = Math.max(seg.startTime, fillerStart);
      const overlapEnd = Math.min(seg.endTime, fillerEnd);

      if (overlapStart >= overlapEnd) {
        // No overlap with this segment
        result.push(seg);
        continue;
      }

      // Filler covers entire segment → remove it
      if (fillerStart <= seg.startTime && fillerEnd >= seg.endTime) {
        continue;
      }

      // Filler at the START of segment
      if (fillerStart <= seg.startTime && fillerEnd < seg.endTime) {
        const newDur = seg.endTime - fillerEnd;
        if (newDur < MIN_DURATION) continue;
        result.push({
          ...seg,
          id: Math.random().toString(36).substr(2, 9),
          startTime: fillerEnd,
          // Update timelineStart to the old timeline position of fillerEnd so rippleCloseGaps
          // can correctly remap B-roll positions after silence removal
          timelineStart: seg.timelineStart + (fillerEnd - seg.startTime),
          keyframes: filterKeyframesForRange(seg.keyframes, fillerEnd - seg.startTime, seg.endTime - seg.startTime),
          trackingData: undefined,
        });
        continue;
      }

      // Filler at the END of segment
      if (fillerStart > seg.startTime && fillerEnd >= seg.endTime) {
        const newDur = fillerStart - seg.startTime;
        if (newDur < MIN_DURATION) continue;
        result.push({
          ...seg,
          id: Math.random().toString(36).substr(2, 9),
          endTime: fillerStart,
          keyframes: filterKeyframesForRange(seg.keyframes, 0, fillerStart - seg.startTime),
          trackingData: undefined,
        });
        continue;
      }

      // Filler in the MIDDLE → split into two
      const dur1 = fillerStart - seg.startTime;
      const dur2 = seg.endTime - fillerEnd;

      if (dur1 >= MIN_DURATION) {
        result.push({
          ...seg,
          id: Math.random().toString(36).substr(2, 9),
          endTime: fillerStart,
          transitionOut: undefined,
          keyframes: filterKeyframesForRange(seg.keyframes, 0, fillerStart - seg.startTime),
          trackingData: undefined,
        });
      }
      if (dur2 >= MIN_DURATION) {
        result.push({
          ...seg,
          id: Math.random().toString(36).substr(2, 9),
          startTime: fillerEnd,
          // Update timelineStart to old timeline position of fillerEnd so rippleCloseGaps
          // builds correct v1Map for B-roll repositioning
          timelineStart: seg.timelineStart + (fillerEnd - seg.startTime),
          transitionIn: undefined,
          keyframes: filterKeyframesForRange(seg.keyframes, fillerEnd - seg.startTime, seg.endTime - seg.startTime),
          trackingData: undefined,
        });
      }
    }

    return result;
  };

  /**
   * After remove-silence / filler-clean splits a tracked segment into pieces,
   * ensure transform keyframe continuity across consecutive same-media segments
   * on the same track. Without this, the subject jumps at every cut point because
   * each piece's keyframes are independent and the subject may have moved during
   * the removed section.
   */
  const ensureKeyframeContinuity = (segments: Segment[]): Segment[] => {
    // Group segment indices by track
    const byTrack = new Map<number, number[]>();
    segments.forEach((seg, i) => {
      const track = seg.track ?? 0;
      if (!byTrack.has(track)) byTrack.set(track, []);
      byTrack.get(track)!.push(i);
    });

    const result = segments.map(s => ({ ...s }));

    for (const [, indices] of byTrack) {
      // Sort by timeline position
      const sorted = [...indices].sort((a, b) => segments[a].timelineStart - segments[b].timelineStart);

      for (let i = 1; i < sorted.length; i++) {
        const prevIdx = sorted[i - 1];
        const currIdx = sorted[i];
        const prevSeg = result[prevIdx];
        const currSeg = result[currIdx];

        // Only bridge same-media segments where both have keyframes
        if (prevSeg.mediaId !== currSeg.mediaId) continue;
        if (!prevSeg.keyframes?.length || !currSeg.keyframes?.length) continue;

        // End transform of previous segment (already includes any earlier offsets)
        const prevDuration = prevSeg.endTime - prevSeg.startTime;
        const prevEnd = getInterpolatedTransform(prevSeg.keyframes, prevDuration);

        // Start transform of current segment (not yet offset)
        const currStart = getInterpolatedTransform(currSeg.keyframes, 0);

        const dX = prevEnd.translateX - currStart.translateX;
        const dY = prevEnd.translateY - currStart.translateY;
        const dS = prevEnd.scale - currStart.scale;
        const dR = prevEnd.rotation - currStart.rotation;

        if (Math.abs(dX) < 0.001 && Math.abs(dY) < 0.001 && Math.abs(dS) < 0.001 && Math.abs(dR) < 0.001) continue;

        result[currIdx] = {
          ...currSeg,
          keyframes: currSeg.keyframes.map(kf => ({
            ...kf,
            translateX: kf.translateX + dX,
            translateY: kf.translateY + dY,
            scale: kf.scale + dS,
            rotation: kf.rotation + dR,
          }))
        };
      }
    }

    return result;
  };

  /** Pack segments sequentially per track with no gaps.
   * B-roll overlay segments (track > 0, audioLinked === false, non-audio) are excluded
   * from pack-from-zero and instead repositioned to stay aligned with V1 content. */
  const rippleCloseGaps = (segments: Segment[]): Segment[] => {
    // Identify B-roll: unlinked video overlays on V2+ tracks
    const isBRoll = (s: Segment) => s.track > 0 && s.audioLinked === false && s.type !== 'audio';
    const bRollSegs = segments.filter(isBRoll);
    const regularSegs = segments.filter(s => !isBRoll(s));

    const tracks = new Map<number, Segment[]>();
    for (const seg of regularSegs) {
      const list = tracks.get(seg.track) || [];
      list.push(seg);
      tracks.set(seg.track, list);
    }

    const result: Segment[] = [];

    // Ripple-close V1 (track 0) first and record the position mapping
    const v1Sorted = (tracks.get(0) || []).sort((a, b) => a.timelineStart - b.timelineStart);
    let v1Cursor = 0;
    const v1Map: Array<{ oldStart: number; oldEnd: number; newStart: number }> = [];
    for (const seg of v1Sorted) {
      const dur = seg.endTime - seg.startTime;
      v1Map.push({ oldStart: seg.timelineStart, oldEnd: seg.timelineStart + dur, newStart: v1Cursor });
      result.push({ ...seg, timelineStart: v1Cursor });
      v1Cursor += dur;
    }

    // Ripple-close all other regular tracks (linked audio, etc.)
    for (const [track, trackSegs] of tracks) {
      if (track === 0) continue;
      const sorted = [...trackSegs].sort((a, b) => a.timelineStart - b.timelineStart);
      let cursor = 0;
      for (const seg of sorted) {
        const dur = seg.endTime - seg.startTime;
        result.push({ ...seg, timelineStart: cursor });
        cursor += dur;
      }
    }

    // Reposition B-roll by mapping through V1's position changes
    for (const broll of bRollSegs) {
      let newPos = broll.timelineStart;
      if (v1Map.length > 0) {
        // Find the last V1 segment whose oldStart <= broll position, map proportionally
        for (const entry of v1Map) {
          if (entry.oldStart <= broll.timelineStart) {
            const offset = Math.min(broll.timelineStart - entry.oldStart, entry.oldEnd - entry.oldStart);
            newPos = entry.newStart + offset;
          }
        }
      }
      result.push({ ...broll, timelineStart: newPos });
    }

    return result;
  };

  /** Remove or trim subtitle events that overlap filler regions */
  const updateSubtitleEvents = (
    library: MediaItem[],
    mediaId: string,
    fillers: FillerDetectionWithMedia[]
  ): MediaItem[] => {
    return library.map(media => {
      if (media.id !== mediaId || !media.analysis) return media;

      const sorted = [...fillers].sort((a, b) => a.startTime - b.startTime);

      let events = media.analysis.events.filter(evt => {
        if (evt.type !== 'dialogue') return true;
        // Remove events entirely contained within a filler
        return !sorted.some(f => f.startTime <= evt.startTime && f.endTime >= evt.endTime);
      });

      events = events.map(evt => {
        if (evt.type !== 'dialogue') return evt;

        let { startTime, endTime } = evt;
        let modified = false;

        for (const filler of sorted) {
          // Filler overlaps start of event
          if (filler.startTime <= startTime && filler.endTime > startTime && filler.endTime < endTime) {
            startTime = filler.endTime;
            modified = true;
          }
          // Filler overlaps end of event
          if (filler.startTime > startTime && filler.startTime < endTime && filler.endTime >= endTime) {
            endTime = filler.startTime;
            modified = true;
          }
          // Filler entirely within event → shrink duration
          if (filler.startTime > startTime && filler.endTime < endTime) {
            endTime -= (filler.endTime - filler.startTime);
            modified = true;
          }
        }

        if (!modified) return evt;
        if (endTime <= startTime) return null; // collapsed to nothing
        return { ...evt, startTime, endTime };
      }).filter(Boolean) as AnalysisEvent[];

      // Filler removal shifts startTime/endTime on multiple events. Even though
      // each event is trimmed in isolation here, the shifts can collide — run
      // normalization so adjacent chunks butt up cleanly afterward.
      const normalized = normalizeDialogueEventRanges(events);
      return { ...media, analysis: { ...media.analysis, events: normalized } };
    });
  };

  /** Save filler detections to MediaItem cache in the library */
  const cacheFillerDetections = (mediaId: string, detections: FillerDetection[]) => {
    setProject(prev => ({
      ...prev,
      library: prev.library.map(m =>
        m.id === mediaId ? { ...m, fillerDetections: detections.map(d => ({ startTime: d.startTime, endTime: d.endTime, text: d.text, type: d.type })) } : m
      )
    }));
  };

  /** Step 1: Detect fillers via AI (uses cache if available), then show confirmation modal */
  const handleCleanFillers = async () => {
    const mediaIdsOnTimeline = [...new Set(project.segments.map(s => s.mediaId))];
    const mediaItems = mediaIdsOnTimeline
      .map(id => project.library.find(m => m.id === id))
      .filter(Boolean) as MediaItem[];

    if (mediaItems.length === 0) return;

    setStatus(ProcessingStatus.CLEANING_FILLERS);
    setFillerProgress('Starting...');

    try {
      const allDetections: FillerDetectionWithMedia[] = [];

      for (let i = 0; i < mediaItems.length; i++) {
        const media = mediaItems[i];
        const prefix = mediaItems.length > 1 ? `[${i + 1}/${mediaItems.length}] ` : '';

        // Prefer transcript-based detection (~35x cheaper than video upload)
        const dialogueEvents = media.analysis?.events?.filter(e => e.type === 'dialogue') || [];
        let detections: FillerDetection[];

        if (dialogueEvents.length > 0) {
          setFillerProgress(`${prefix}Analyzing transcript for "${media.name}"...`);
          detections = await detectFillersFromTranscript(
            dialogueEvents.map(e => ({ startTime: e.startTime, endTime: e.endTime, text: e.details, wordTimings: e.wordTimings })),
            (msg) => setFillerProgress(`${prefix}${msg}`)
          );
        } else {
          // No transcript available — fall back to video upload
          setFillerProgress(`${prefix}Uploading "${media.name}" (no transcript)...`);
          detections = await detectFillerWords(media.file, media.duration, (msg) => {
            setFillerProgress(`${prefix}${msg}`);
          });
        }

        // Cache results on the MediaItem
        cacheFillerDetections(media.id, detections);

        setFillerProgress(`${prefix}Found ${detections.length} fillers`);
        for (const d of detections) {
          allDetections.push({ ...d, mediaId: media.id, mediaName: media.name });
        }
      }

      if (allDetections.length === 0) {
        alert('No filler words detected in any clip.');
        return;
      }

      setFillerDetections(allDetections);
      setShowFillerModal(true);
    } catch (e) {
      console.error('[CleanFillers] Detection failed:', e);
      alert(`Filler detection failed: ${e instanceof Error ? e.message : 'Unknown error'}`);
    } finally {
      setStatus(ProcessingStatus.IDLE);
      setFillerProgress('');
    }
  };

  /** Re-detect: run a second-pass AI analysis looking for missed fillers (prefers transcript) */
  const handleRedetectFillers = async () => {
    setShowFillerModal(false);

    const mediaIdsOnTimeline = [...new Set(project.segments.map(s => s.mediaId))];
    const mediaItems = mediaIdsOnTimeline
      .map(id => project.library.find(m => m.id === id))
      .filter(Boolean) as MediaItem[];

    if (mediaItems.length === 0) return;

    setStatus(ProcessingStatus.CLEANING_FILLERS);
    setFillerProgress('Re-analyzing for missed fillers...');

    try {
      const allDetections: FillerDetectionWithMedia[] = [];

      for (let i = 0; i < mediaItems.length; i++) {
        const media = mediaItems[i];
        const prefix = mediaItems.length > 1 ? `[${i + 1}/${mediaItems.length}] ` : '';
        const existing = media.fillerDetections || [];

        setFillerProgress(`${prefix}Re-analyzing "${media.name}"...`);

        // Prefer transcript-based re-detection (~35x cheaper than video upload)
        const dialogueEvents = media.analysis?.events?.filter(e => e.type === 'dialogue') || [];
        let newDetections: FillerDetection[];

        if (dialogueEvents.length > 0) {
          newDetections = await redetectFillersFromTranscript(
            dialogueEvents.map(e => ({ startTime: e.startTime, endTime: e.endTime, text: e.details, wordTimings: e.wordTimings })),
            existing,
            (msg) => setFillerProgress(`${prefix}${msg}`)
          );
        } else {
          // No transcript — fall back to video upload re-detection
          newDetections = await redetectFillerWords(media.file, media.duration, existing, (msg) => {
            setFillerProgress(`${prefix}${msg}`);
          });
        }

        // Merge with existing and update cache
        const merged = [...existing, ...newDetections].sort((a, b) => a.startTime - b.startTime);
        cacheFillerDetections(media.id, merged);

        setFillerProgress(`${prefix}Found ${newDetections.length} additional fillers`);
        for (const d of merged) {
          allDetections.push({ ...d, mediaId: media.id, mediaName: media.name });
        }
      }

      if (allDetections.length === 0) {
        alert('No filler words detected (including re-analysis).');
        return;
      }

      setFillerDetections(allDetections);
      setShowFillerModal(true);
    } catch (e) {
      console.error('[RedetectFillers] Failed:', e);
      alert(`Re-detection failed: ${e instanceof Error ? e.message : 'Unknown error'}`);
    } finally {
      setStatus(ProcessingStatus.IDLE);
      setFillerProgress('');
    }
  };

  /** Step 2: Apply filler removal after user confirms in modal */
  const handleConfirmFillerClean = async (selectedFillers: FillerDetectionWithMedia[]) => {
    setShowFillerModal(false);
    setFillerDetections([]);

    if (selectedFillers.length === 0) return;

    // Save undo snapshot
    pushUndo({
      type: 'fillerClean',
      segments: project.segments.map(s => ({ ...s })),
      library: project.library.map(m => ({
        ...m,
        analysis: m.analysis ? { ...m.analysis, events: m.analysis.events.map(e => ({ ...e })) } : null
      }))
    });

    // Merge overlapping fillers per media
    const merged = mergeOverlappingFillers(selectedFillers);

    // Group by mediaId
    const fillersByMedia = new Map<string, FillerDetectionWithMedia[]>();
    for (const f of merged) {
      const list = fillersByMedia.get(f.mediaId) || [];
      list.push(f);
      fillersByMedia.set(f.mediaId, list);
    }

    // Pre-decode audio buffers for snap-to-silence
    const audioBuffers = new Map<string, AudioBuffer>();
    for (const [mediaId] of fillersByMedia) {
      const media = project.library.find(m => m.id === mediaId);
      if (media?.file) {
        try {
          audioBuffers.set(mediaId, await getAudioBuffer(mediaId, media.file, media.youtubeVideoId));
        } catch (e) {
          console.warn(`[SnapToSilence] Failed to decode audio for ${mediaId}:`, e);
        }
      }
    }

    setProject(prev => {
      let newSegments = [...prev.segments];

      // Process each media's fillers (descending so indices stay stable)
      for (const [mediaId, fillers] of fillersByMedia) {
        const audioBuf = audioBuffers.get(mediaId);
        // Collect all wordTimings from this media's events for precise boundary lookup
        const media = prev.library.find(m => m.id === mediaId);
        const allWordTimings = media?.analysis?.events
          ?.filter(e => e.type === 'dialogue' && e.wordTimings?.length)
          .flatMap(e => e.wordTimings!) || [];

        // Sort word timings by start time for gap-based snapping
        const sortedWordTimings = [...allWordTimings].sort((a, b) => a.start - b.start);

        const sortedDesc = [...fillers].sort((a, b) => b.startTime - a.startTime);
        for (const filler of sortedDesc) {
          let start = filler.startTime;
          let end = filler.endTime;

          if (sortedWordTimings.length > 1) {
            // === Word-gap precision (same approach as handleSplit) ===
            // Find words that fall within the filler's time range
            const matchingWords = sortedWordTimings.filter(w =>
              w.start >= start - 0.05 && w.end <= end + 0.05
            );

            if (matchingWords.length > 0) {
              // For repeated words ("the the"), use word timings to find the exact duplicate
              // instead of naive midpoint — keep the first occurrence, remove from second onward
              let fillerWords = matchingWords;
              if (filler.type === 'repeated' && matchingWords.length >= 2) {
                // Keep first half of matched words, remove second half
                const halfIdx = Math.ceil(matchingWords.length / 2);
                fillerWords = matchingWords.slice(halfIdx);
              }

              const firstFillerWord = fillerWords[0];
              const lastFillerWord = fillerWords[fillerWords.length - 1];

              // Find the gap BEFORE the first filler word (between previous word and filler)
              const prevWordIdx = sortedWordTimings.findIndex(w => w === firstFillerWord) - 1;
              if (prevWordIdx >= 0) {
                const gapStart = sortedWordTimings[prevWordIdx].end;
                const gapEnd = firstFillerWord.start;
                // Snap to midpoint of the gap (lands in silence between words)
                start = gapEnd > gapStart ? (gapStart + gapEnd) / 2 : firstFillerWord.start;
              } else {
                start = firstFillerWord.start;
              }

              // Find the gap AFTER the last filler word (between filler and next word)
              const nextWordIdx = sortedWordTimings.findIndex(w => w === lastFillerWord) + 1;
              if (nextWordIdx < sortedWordTimings.length) {
                const gapStart = lastFillerWord.end;
                const gapEnd = sortedWordTimings[nextWordIdx].start;
                // Snap to midpoint of the gap (lands in silence between words)
                end = gapEnd > gapStart ? (gapStart + gapEnd) / 2 : lastFillerWord.end;
              } else {
                end = lastFillerWord.end;
              }
            } else {
              // No matching words found — fall back to repeated-word midpoint heuristic
              if (filler.type === 'repeated') {
                start = (start + end) / 2;
              }
              // Fall back to audio silence snap
              if (audioBuf) {
                const snapped = snapFillerRange(audioBuf, start, end);
                start = snapped.startTime;
                end = snapped.endTime;
              }
            }
          } else {
            // No word timings available — use legacy approach
            if (filler.type === 'repeated') {
              start = (start + end) / 2;
            }
            // Snap cut points to silence boundaries for clean audio edges
            if (audioBuf) {
              const snapped = snapFillerRange(audioBuf, start, end);
              start = snapped.startTime;
              end = snapped.endTime;
            }
          }

          newSegments = removeSourceRange(newSegments, mediaId, start, end);
        }
      }

      // Ripple-close all gaps
      newSegments = rippleCloseGaps(newSegments);
      // Bridge tracking keyframe gaps so subject doesn't jump at cut points
      newSegments = ensureKeyframeContinuity(newSegments);

      // Update subtitle events
      let newLibrary = [...prev.library];
      for (const [mediaId, fillers] of fillersByMedia) {
        newLibrary = updateSubtitleEvents(newLibrary, mediaId, fillers);
      }

      return { ...prev, segments: newSegments, library: newLibrary, currentTime: 0 };
    });

    setSelectedSegmentIds([]);
    setSelectedDialogues([]);
  };

  const [removingSilences, setRemovingSilences] = useState(false);
  const [silenceThreshold, setSilenceThreshold] = useState(0.3);
  // Volume sensitivity: multiplier on noise floor. Lower = catches softer sounds as silence.
  const [silenceSensitivity, setSilenceSensitivity] = useState(3.0);
  // Inward padding from detected gap edges, in ms. Lower = removes more of the gap.
  const [silencePaddingMs, setSilencePaddingMs] = useState(20);
  const [silenceProgressiveReview, setSilenceProgressiveReview] = useState(true);
  const [showSilencePanel, setShowSilencePanel] = useState(false);
  const silenceButtonRef = useRef<HTMLButtonElement>(null);
  const [showPausePanel, setShowPausePanel] = useState(false);
  const [pauseCleanMode, setPauseCleanMode] = useState<'smart' | 'word' | 'audio'>('smart');
  const [pausePanelPos, setPausePanelPos] = useState<{ x: number; y: number } | null>(null);
  const pauseButtonRef = useRef<HTMLButtonElement>(null);
  const pausePanelDragRef = useRef<{ dx: number; dy: number } | null>(null);

  // Remove Breaths state — uses karaoke word timings rather than audio energy.
  // Faster, no decode needed; precise because ASR word boundaries are exact.
  const [removingBreaths, setRemovingBreaths] = useState(false);
  const [breathMinGapMs, setBreathMinGapMs] = useState(150);
  const [breathMaxGapMs, setBreathMaxGapMs] = useState(2000);
  const [breathPaddingMs, setBreathPaddingMs] = useState(15);
  const [breathProgressiveReview, setBreathProgressiveReview] = useState(true);
  const [minCutSpacingMs, setMinCutSpacingMs] = useState(350);
  const [progressiveCutReview, setProgressiveCutReview] = useState<ProgressiveCutReview | null>(null);
  // Draggable position for the review card. null = default (bottom-centre). Once the
  // user drags it, we switch to absolute top/left so it stays where they put it.
  const [reviewCardPos, setReviewCardPos] = useState<{ x: number; y: number } | null>(null);
  const reviewCardDragRef = useRef<{ dx: number; dy: number } | null>(null);
  const startReviewCardDrag = (e: React.PointerEvent) => {
    // Ignore drags that start on a button (so Cancel etc. still work).
    if ((e.target as HTMLElement).closest('button')) return;
    const card = (e.currentTarget as HTMLElement).closest('[data-review-card]') as HTMLElement | null;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    reviewCardDragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    const onMove = (ev: PointerEvent) => {
      if (!reviewCardDragRef.current) return;
      const x = ev.clientX - reviewCardDragRef.current.dx;
      const y = ev.clientY - reviewCardDragRef.current.dy;
      // Clamp so it can't be dragged fully off-screen.
      const maxX = window.innerWidth - 80;
      const maxY = window.innerHeight - 40;
      setReviewCardPos({ x: Math.max(-380, Math.min(maxX, x)), y: Math.max(0, Math.min(maxY, y)) });
    };
    const onUp = () => {
      reviewCardDragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const [showBreathPanel, setShowBreathPanel] = useState(false);
  const breathButtonRef = useRef<HTMLButtonElement>(null);

  const startPausePanelDrag = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button,input,label')) return;
    const panel = (e.currentTarget as HTMLElement).closest('[data-pause-panel]') as HTMLElement | null;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    pausePanelDragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    const onMove = (ev: PointerEvent) => {
      if (!pausePanelDragRef.current) return;
      const x = ev.clientX - pausePanelDragRef.current.dx;
      const y = ev.clientY - pausePanelDragRef.current.dy;
      const maxX = window.innerWidth - 80;
      const maxY = window.innerHeight - 48;
      setPausePanelPos({ x: Math.max(8, Math.min(maxX, x)), y: Math.max(8, Math.min(maxY, y)) });
    };
    const onUp = () => {
      pausePanelDragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const targetSegmentsForPauseClean = (selectedOnly?: boolean) =>
    selectedOnly && selectedSegmentIds.length > 0
      ? project.segments.filter(s => selectedSegmentIds.includes(s.id))
      : project.segments;

  const hasWordTimedPauseSource = (selectedOnly?: boolean) => {
    const targetSegments = targetSegmentsForPauseClean(selectedOnly);
    return targetSegments.some(seg => {
      const media = project.library.find(m => m.id === seg.mediaId);
      return !!media?.analysis?.events?.some(e => e.type === 'dialogue' && e.wordTimings?.length);
    });
  };

  const handleCleanPauses = async (selectedOnly?: boolean) => {
    const mode = pauseCleanMode === 'smart'
      ? (hasWordTimedPauseSource(selectedOnly) ? 'word' : 'audio')
      : pauseCleanMode;

    if (mode === 'word') {
      await handleRemoveBreaths(selectedOnly);
    } else {
      await handleRemoveSilences(selectedOnly);
    }
  };

  const handleRemoveSilences = async (selectedOnly?: boolean) => {
    if (project.segments.length === 0 || removingSilences) return;
    setRemovingSilences(true);
    setShowSilencePanel(false);
    setShowPausePanel(false);

    try {
      // Use selected segments if requested and any are selected, otherwise all segments
      const targetSegments = selectedOnly && selectedSegmentIds.length > 0
        ? project.segments.filter(s => selectedSegmentIds.includes(s.id))
        : project.segments;

      // Collect unique mediaIds from target segments
      const mediaIds = [...new Set(targetSegments.map(s => s.mediaId))];

      // Decode audio for each media (try full-res, fall back to low-res for large files).
      // Collect per-media failure reasons so we can give a useful error if everything fails.
      const audioBuffers = new Map<string, AudioBuffer>();
      const failures: Array<{ name: string; reason: string }> = [];
      let imageCount = 0;
      for (const mediaId of mediaIds) {
        const media = project.library.find(m => m.id === mediaId);
        if (!media) {
          failures.push({ name: mediaId, reason: 'media not found in library' });
          continue;
        }
        if (media.isImage) {
          imageCount++;
          failures.push({ name: media.name, reason: 'image (no audio track)' });
          continue;
        }
        try {
          let file = media.file;
          // Recover from IndexedDB first — survives reload. Blob URLs (media.url)
          // don't, so fetching them after reload returns 0 bytes.
          if (!file || !file.size) {
            try {
              const stored = await contentDB.getMediaBlob(media.id);
              if (stored?.blob && stored.blob.size > 0) {
                file = new File([stored.blob], stored.name || media.name || 'media', { type: stored.mimeType || 'video/mp4' });
                console.log(`[RemoveSilences] Recovered ${file.size} bytes from IndexedDB for ${media.name}`);
              }
            } catch (idbErr) {
              console.warn(`[RemoveSilences] IndexedDB recovery failed for ${media.name}:`, idbErr);
            }
          }
          // Last resort: blob URL (works if same page session)
          if ((!file || !file.size) && media.url) {
            try {
              const resp = await fetch(media.url);
              const blob = await resp.blob();
              if (blob.size > 0) {
                file = new File([blob], media.name || 'media', { type: blob.type });
              }
            } catch {}
          }
          if (!file || !file.size) {
            failures.push({ name: media.name, reason: 'file lost (blob URL expired after reload, and no IndexedDB copy — re-import the source)' });
            continue;
          }
          try {
            audioBuffers.set(mediaId, await getAudioBuffer(mediaId, file, media.youtubeVideoId));
          } catch (fullResErr) {
            try {
              audioBuffers.set(mediaId, await getAudioBufferLowRes(mediaId, file, media.youtubeVideoId));
            } catch (lowResErr: any) {
              failures.push({ name: media.name, reason: `decode failed: ${lowResErr?.message || lowResErr}` });
            }
          }
        } catch (e: any) {
          failures.push({ name: media?.name || mediaId, reason: `unexpected: ${e?.message || e}` });
        }
      }

      if (audioBuffers.size === 0) {
        const lines = failures.slice(0, 8).map(f => `• ${f.name}: ${f.reason}`).join('\n');
        const more = failures.length > 8 ? `\n…and ${failures.length - 8} more.` : '';
        const allImages = imageCount > 0 && imageCount === failures.length;
        const headline = allImages
          ? 'All timeline clips are images — there\'s no audio to remove silences from.'
          : 'No audio could be decoded from the timeline clips.';
        alert(`${headline}\n\n${lines}${more}`);
        return;
      }

      // Find silence gaps for each media
      const gapsByMedia = new Map<string, Array<{ start: number; end: number }>>();
      let totalGaps = 0;
      let totalDuration = 0;

      for (const [mediaId, audioBuf] of audioBuffers) {
        // Only scan within the source ranges actually used by target segments
        const mediaSegments = targetSegments.filter(s => s.mediaId === mediaId);
        const gaps = findSilenceGaps(audioBuf, silenceThreshold, silencePaddingMs, silenceSensitivity);

        // Filter gaps to only those that fall within target segment source ranges
        const relevantGaps = gaps.filter(gap =>
          mediaSegments.some(seg =>
            gap.start < seg.endTime && gap.end > seg.startTime
          )
        );
        const protectedGaps = enforceMinimumCutSpacing(relevantGaps, minCutSpacingMs / 1000);

        if (protectedGaps.length > 0) {
          gapsByMedia.set(mediaId, protectedGaps);
          totalGaps += protectedGaps.length;
          totalDuration += protectedGaps.reduce((sum, g) => sum + (g.end - g.start), 0);
        }
      }

      if (totalGaps === 0) {
        alert(`No silence gaps found (>${(silenceThreshold * 1000).toFixed(0)}ms).`);
        return;
      }

      const cuts = cutsFromGaps('silence', gapsByMedia);
      if (silenceProgressiveReview) {
        startProgressiveCutReview('silence', cuts);
      } else {
        applyRemovalCuts(cuts, 'RemoveSilences');
      }
    } finally {
      setRemovingSilences(false);
    }
  };

  // Generic helper: merge a set of {start,end} ranges into a sorted, non-overlapping list.
  const mergeOverlappingRanges = (ranges: Array<{ start: number; end: number }>): Array<{ start: number; end: number }> => {
    if (ranges.length <= 1) return [...ranges];
    const sorted = [...ranges].sort((a, b) => a.start - b.start);
    const out: Array<{ start: number; end: number }> = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const last = out[out.length - 1];
      const r = sorted[i];
      if (r.start <= last.end) {
        last.end = Math.max(last.end, r.end);
      } else {
        out.push({ ...r });
      }
    }
    return out;
  };

  const enforceMinimumCutSpacing = (
    ranges: Array<{ start: number; end: number }>,
    minSpacingSec: number
  ): Array<{ start: number; end: number }> => {
    if (ranges.length <= 1 || minSpacingSec <= 0) return [...ranges];
    const sorted = [...ranges].sort((a, b) => a.start - b.start);
    const accepted: Array<{ start: number; end: number }> = [];

    for (const range of sorted) {
      const last = accepted[accepted.length - 1];
      if (!last || range.start - last.end >= minSpacingSec) {
        accepted.push({ ...range });
        continue;
      }

      const lastDur = last.end - last.start;
      const rangeDur = range.end - range.start;
      if (rangeDur > lastDur) accepted[accepted.length - 1] = { ...range };
    }

    return accepted;
  };

  const cutsFromGaps = (
    kind: 'silence' | 'breath',
    gapsByMedia: Map<string, Array<{ start: number; end: number }>>
  ): SourceRemovalCut[] => {
    const cuts: SourceRemovalCut[] = [];
    for (const [mediaId, gaps] of gapsByMedia) {
      const media = project.library.find(m => m.id === mediaId);
      gaps.forEach((gap, index) => {
        const timelineSegment = project.segments
          .filter(seg => seg.mediaId === mediaId && gap.start < seg.endTime && gap.end > seg.startTime)
          .sort((a, b) => a.timelineStart - b.timelineStart)[0];
        const timelineTime = timelineSegment
          ? timelineSegment.timelineStart + Math.max(0, gap.start - timelineSegment.startTime)
          : gap.start;
        cuts.push({
          id: `${kind}_${mediaId}_${index}_${gap.start.toFixed(3)}_${gap.end.toFixed(3)}`,
          kind,
          mediaId,
          mediaName: media?.name,
          start: gap.start,
          end: gap.end,
          timelineTime,
        });
      });
    }
    return cuts.sort((a, b) => a.timelineTime - b.timelineTime);
  };

  // Pure transform: given segments + library and a list of cuts, return the result
  // of removing those source ranges (ripple-closed). No state mutation — used both
  // by the final apply AND by the live preview during progressive review.
  const computeRemovalResult = (
    segments: Segment[],
    library: MediaItem[],
    cuts: SourceRemovalCut[],
  ): { segments: Segment[]; library: MediaItem[] } => {
    const cutsByMedia = new Map<string, SourceRemovalCut[]>();
    for (const cut of cuts) {
      const list = cutsByMedia.get(cut.mediaId) || [];
      list.push(cut);
      cutsByMedia.set(cut.mediaId, list);
    }
    let newSegments = [...segments];
    for (const [mediaId, mediaCuts] of cutsByMedia) {
      const sortedDesc = [...mediaCuts].sort((a, b) => b.start - a.start);
      for (const cut of sortedDesc) {
        newSegments = removeSourceRange(newSegments, mediaId, cut.start, cut.end);
      }
    }
    newSegments = rippleCloseGaps(newSegments);
    newSegments = ensureKeyframeContinuity(newSegments);
    let newLibrary = [...library];
    for (const [mediaId, mediaCuts] of cutsByMedia) {
      const asFillers = mediaCuts.map(c => ({ startTime: c.start, endTime: c.end, mediaId, text: '', type: 'filler' as const }));
      newLibrary = updateSubtitleEvents(newLibrary, mediaId, asFillers);
    }
    return { segments: newSegments, library: newLibrary };
  };

  const applyRemovalCuts = (cuts: SourceRemovalCut[], logLabel: string) => {
    if (cuts.length === 0) return;

    pushUndo({
      type: 'segments',
      segments: project.segments.map(s => ({ ...s })),
    });

    setProject(prev => {
      const { segments, library } = computeRemovalResult(prev.segments, prev.library, cuts);
      return { ...prev, segments, library, currentTime: 0 };
    });

    setSelectedSegmentIds([]);
    setSelectedDialogues([]);

    const totalDuration = cuts.reduce((sum, c) => sum + (c.end - c.start), 0);
    console.log(`[${logLabel}] Removed ${cuts.length} cuts (${totalDuration.toFixed(1)}s total)`);
  };

  // Live preview for a single review step: show the timeline with all APPROVED cuts
  // plus the one currently under review applied, and park the playhead just before
  // the join. The user presses play themselves to audition — we never auto-play.
  const previewReviewCut = (review: ProgressiveCutReview, index: number, approvedIds: string[]) => {
    const current = review.cuts[index];
    if (!current) return;
    const approvedCuts = review.cuts.filter(c => approvedIds.includes(c.id));
    const previewCuts = [...approvedCuts, current];
    const { segments, library } = computeRemovalResult(review.originalSegments, review.originalLibrary, previewCuts);
    // Earlier approved cuts shift everything left by their total duration, so the
    // current cut's join lands at its original timeline position minus that.
    const removedBefore = approvedCuts
      .filter(c => c.timelineTime < current.timelineTime)
      .reduce((sum, c) => sum + (c.end - c.start), 0);
    const joinTime = current.timelineTime - removedBefore;
    // Park exactly 10 frames before the join so the user can play into the cut.
    const park = Math.max(0, joinTime - 10 / REMOTION_FPS);
    setProject(prev => ({ ...prev, segments, library, currentTime: park, isPlaying: false }));
  };

  const startProgressiveCutReview = (kind: 'silence' | 'breath', cuts: SourceRemovalCut[]) => {
    if (cuts.length === 0) return;
    const originalSegments = project.segments.map(s => ({ ...s }));
    const originalLibrary = project.library;
    // One undo snapshot for the whole review session.
    pushUndo({ type: 'segments', segments: originalSegments });
    const review: ProgressiveCutReview = { kind, cuts, index: 0, approvedIds: [], originalSegments, originalLibrary };
    setProgressiveCutReview(review);
    setSelectedSegmentIds([]);
    setSelectedDialogues([]);
    setTimeout(() => previewReviewCut(review, 0, []), 0);
  };

  const advanceProgressiveCutReview = (approve: boolean) => {
    setProgressiveCutReview(prev => {
      if (!prev) return prev;
      const current = prev.cuts[prev.index];
      const approvedIds = approve && current ? [...prev.approvedIds, current.id] : prev.approvedIds;
      const nextIndex = prev.index + 1;
      if (nextIndex >= prev.cuts.length) {
        // Finalize: commit original + approved cuts (no extra undo — start already pushed one).
        const approvedCuts = prev.cuts.filter(c => approvedIds.includes(c.id));
        setTimeout(() => {
          setProject(p => {
            const { segments, library } = computeRemovalResult(prev.originalSegments, prev.originalLibrary, approvedCuts);
            return { ...p, segments, library, currentTime: 0, isPlaying: false };
          });
          const total = approvedCuts.reduce((sum, c) => sum + (c.end - c.start), 0);
          console.log(`[CleanPausesReview:${prev.kind}] Kept ${approvedCuts.length}/${prev.cuts.length} cuts (${total.toFixed(1)}s)`);
        }, 0);
        return null;
      }
      setTimeout(() => previewReviewCut(prev, nextIndex, approvedIds), 0);
      return { ...prev, approvedIds, index: nextIndex };
    });
  };

  // Cancel: restore the original timeline exactly as it was before review started.
  const cancelProgressiveCutReview = () => {
    setProgressiveCutReview(prev => {
      if (prev) {
        setProject(p => ({ ...p, segments: prev.originalSegments, library: prev.originalLibrary, currentTime: 0, isPlaying: false }));
      }
      return null;
    });
  };

  // Find inter-word gaps from karaoke timings — these are the "breath" / pause moments.
  // Returns ranges in SOURCE-media time, identical shape to findSilenceGaps output.

  const findBreathGapsFromWords = (
    wordTimings: Array<{ text: string; start: number; end: number }>,
    minGapMs: number,
    maxGapMs: number,
    paddingMs: number,
    boundsStart: number,
    boundsEnd: number,
  ): Array<{ start: number; end: number }> => {
    const out: Array<{ start: number; end: number }> = [];
    if (!wordTimings || wordTimings.length < 2) return out;
    const sorted = [...wordTimings].sort((a, b) => a.start - b.start);
    const padSec = paddingMs / 1000;
    const minSec = minGapMs / 1000;
    const maxSec = maxGapMs / 1000;
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const gap = b.start - a.end;
      if (gap < minSec) continue;
      if (gap > maxSec) continue;
      const start = a.end + padSec;
      const end = b.start - padSec;
      // Clamp to the segment's source range so we never cut beyond it.
      const clampedStart = Math.max(start, boundsStart);
      const clampedEnd = Math.min(end, boundsEnd);
      if (clampedStart < clampedEnd) {
        out.push({ start: clampedStart, end: clampedEnd });
      }
    }
    return out;
  };

  const handleRemoveBreaths = async (selectedOnly?: boolean) => {
    if (project.segments.length === 0 || removingBreaths) return;
    setRemovingBreaths(true);
    setShowBreathPanel(false);
    setShowPausePanel(false);

    try {
      const targetSegments = selectedOnly && selectedSegmentIds.length > 0
        ? project.segments.filter(s => selectedSegmentIds.includes(s.id))
        : project.segments;

      // Group target source ranges by mediaId so we can scan word timings once per media.
      const sourceRangesByMedia = new Map<string, Array<{ start: number; end: number }>>();
      for (const seg of targetSegments) {
        if (seg.type === 'audio' || seg.type === 'blank') continue;
        const arr = sourceRangesByMedia.get(seg.mediaId) || [];
        arr.push({ start: seg.startTime, end: seg.endTime });
        sourceRangesByMedia.set(seg.mediaId, arr);
      }

      const gapsByMedia = new Map<string, Array<{ start: number; end: number }>>();
      let totalGaps = 0;
      let totalDuration = 0;
      const noTranscript: string[] = [];

      for (const [mediaId, ranges] of sourceRangesByMedia) {
        const media = project.library.find(m => m.id === mediaId);
        if (!media?.analysis?.events) { noTranscript.push(media?.name || mediaId); continue; }
        const allWords = media.analysis.events
          .filter(e => e.type === 'dialogue' && e.wordTimings?.length)
          .flatMap(e => e.wordTimings!);
        if (allWords.length < 2) { noTranscript.push(media.name); continue; }

        // Compute gaps PER range so we only remove from regions actually on the timeline.
        const allGaps: Array<{ start: number; end: number }> = [];
        for (const r of ranges) {
          const gaps = findBreathGapsFromWords(allWords, breathMinGapMs, breathMaxGapMs, breathPaddingMs, r.start, r.end);
          for (const g of gaps) allGaps.push(g);
        }
        // De-dup overlapping ranges across segment chunks
        const merged = enforceMinimumCutSpacing(mergeOverlappingRanges(allGaps), minCutSpacingMs / 1000);
        if (merged.length > 0) {
          gapsByMedia.set(mediaId, merged);
          totalGaps += merged.length;
          totalDuration += merged.reduce((s, g) => s + (g.end - g.start), 0);
        }
      }

      if (totalGaps === 0) {
        const tail = noTranscript.length > 0
          ? `\n\nClips with no word-level transcript:\n${noTranscript.slice(0, 5).map(n => `• ${n}`).join('\n')}${noTranscript.length > 5 ? `\n…and ${noTranscript.length - 5} more` : ''}`
          : '';
        alert(`No breath gaps found between ${breathMinGapMs}–${breathMaxGapMs}ms. Try lowering "Min gap" or raising "Max gap".${tail}`);
        return;
      }

      const cuts = cutsFromGaps('breath', gapsByMedia);
      if (breathProgressiveReview) {
        startProgressiveCutReview('breath', cuts);
      } else {
        applyRemovalCuts(cuts, 'RemoveBreaths');
      }
    } finally {
      setRemovingBreaths(false);
    }
  };

  const handleRemoveTranscriptWords = async (words: RemovedWord[]) => {
    if (words.length === 0) return;

    pushUndo({
      type: 'transcriptEdit',
      segments: project.segments.map(s => ({ ...s })),
      removedWords: project.removedWords ? [...project.removedWords] : [],
      library: project.library.map(m => ({
        ...m,
        analysis: m.analysis ? { ...m.analysis, events: m.analysis.events.map(e => ({ ...e })) } : null
      }))
    });

    // Pre-decode audio buffers for snap-to-silence
    const mediaIdsToProcess = [...new Set(words.map(w => w.mediaId))];
    const audioBuffers = new Map<string, AudioBuffer>();
    for (const mediaId of mediaIdsToProcess) {
      const media = project.library.find(m => m.id === mediaId);
      if (media?.file) {
        try {
          audioBuffers.set(mediaId, await getAudioBuffer(mediaId, media.file, media.youtubeVideoId));
        } catch (e) {
          console.warn(`[SnapToSilence] Failed to decode audio for ${mediaId}:`, e);
        }
      }
    }

    setProject(prev => {
      let newSegments = [...prev.segments];

      // Remove overlapping segments backwards
      const sortedWords = [...words].sort((a, b) => b.startTime - a.startTime);
      for (const word of sortedWords) {
        let start = word.startTime;
        let end = word.endTime;

        const audioBuf = audioBuffers.get(word.mediaId);
        if (audioBuf) {
          const snapped = snapFillerRange(audioBuf, start, end);
          start = snapped.startTime;
          end = snapped.endTime;
        }

        newSegments = removeSourceRange(newSegments, word.mediaId, start, end);
      }

      newSegments = rippleCloseGaps(newSegments);
      // Bridge tracking keyframe gaps so subject doesn't jump at cut points
      newSegments = ensureKeyframeContinuity(newSegments);

      // Create fake 'filler' detections out of these words to update the subtitle events
      let newLibrary = [...prev.library];
      const itemsByMedia = new Map<string, FillerDetectionWithMedia[]>();
      for (const word of sortedWords) {
        const list = itemsByMedia.get(word.mediaId) || [];
        const mediaName = prev.library.find(m => m.id === word.mediaId)?.name || '';
        list.push({
          startTime: word.startTime,
          endTime: word.endTime,
          text: word.text,
          type: 'filler',
          mediaId: word.mediaId,
          mediaName
        });
        itemsByMedia.set(word.mediaId, list);
      }

      for (const [mediaId, fillers] of itemsByMedia) {
        newLibrary = updateSubtitleEvents(newLibrary, mediaId, fillers);
      }

      return {
        ...prev,
        segments: newSegments,
        library: newLibrary,
        removedWords: [...(prev.removedWords || []), ...words]
      };
    });
  };

  const handleRestoreTranscriptWord = (wordId: string) => {
    const word = project.removedWords?.find(w => w.id === wordId);
    if (!word) return;

    pushUndo({
      type: 'transcriptRestore',
      segments: project.segments.map(s => ({ ...s })),
      removedWords: project.removedWords ? [...project.removedWords] : [],
      library: project.library.map(m => ({
        ...m,
        analysis: m.analysis ? { ...m.analysis, events: m.analysis.events.map(e => ({ ...e })) } : null
      }))
    });

    setProject(prev => {
      const newSeg: Segment = {
        id: Math.random().toString(36).substr(2, 9),
        mediaId: word.mediaId,
        startTime: word.startTime,
        endTime: word.endTime,
        timelineStart: prev.currentTime,
        track: 0,
        description: `Restored: ${word.text}`,
        color: '#8b5cf6'
      };

      let newSegments = [...prev.segments, newSeg];
      newSegments.sort((a, b) => a.timelineStart - b.timelineStart);
      newSegments = rippleCloseGaps(newSegments);

      return {
        ...prev,
        segments: newSegments,
        removedWords: prev.removedWords.filter(w => w.id !== wordId)
      };
    });
  };

  const handleChat = async (text: string) => {
    const userMsg: ChatMessage = {
      id: Date.now().toString(),
      role: 'user',
      text,
      timestamp: new Date()
    };
    setMessages(prev => [...prev, userMsg]);
    setIsChatLoading(true);

    try {
      const historyForModel = messages.map(m => ({
        role: m.role === 'model' ? 'model' : 'user',
        parts: [{ text: m.text }]
      }));

      const activeMedia = project.library.find(m => m.id === selectedMediaId) || currentTopMedia;

      const responseText = await chatWithVideoContext(historyForModel, text, activeMedia?.file || null);

      const modelMsg: ChatMessage = {
        id: (Date.now() + 1).toString(),
        role: 'model',
        text: responseText,
        timestamp: new Date()
      };
      setMessages(prev => [...prev, modelMsg]);

    } catch (e) {
      console.error("Chat error", e);
      const errorMsg: ChatMessage = {
        id: (Date.now() + 1).toString(),
        role: 'model',
        text: "Sorry, I encountered an error. Please try again.",
        timestamp: new Date()
      };
      setMessages(prev => [...prev, errorMsg]);
    } finally {
      setIsChatLoading(false);
    }
  };

  // Helper to build text-shadow CSS from style effects
  // Returns main effects for the text element plus separate blend-mode layers
  const buildTextEffects = (s: SubtitleStyle | TitleStyle) => {
    // Build individual effect strings
    const textDropShadow = (s.textShadowBlur && s.textShadowBlur > 0 || s.textShadowOffsetX || s.textShadowOffsetY)
      ? `${s.textShadowOffsetX || 0}px ${s.textShadowOffsetY || 0}px ${s.textShadowBlur || 0}px ${s.textShadowColor || '#000000'}`
      : null;

    const textGlow = (s.glowBlur && s.glowBlur > 0)
      ? `0 0 ${s.glowBlur}px ${s.glowColor || '#00ff00'}, 0 0 ${s.glowBlur * 1.5}px ${s.glowColor || '#00ff00'}`
      : null;

    const backdropDropShadow = (s.backdropShadowBlur && s.backdropShadowBlur > 0 || s.backdropShadowOffsetX || s.backdropShadowOffsetY)
      ? `${s.backdropShadowOffsetX || 0}px ${s.backdropShadowOffsetY || 0}px ${s.backdropShadowBlur || 0}px ${s.backdropShadowColor || '#000000'}`
      : null;

    const backdropGlow = (s.backdropGlowBlur && s.backdropGlowBlur > 0)
      ? `0 0 ${s.backdropGlowBlur}px ${s.backdropGlowColor || '#00ff00'}, 0 0 ${s.backdropGlowBlur * 1.5}px ${s.backdropGlowColor || '#00ff00'}`
      : null;

    const innerGlowShadow = (s.innerGlowBlur && s.innerGlowBlur > 0)
      ? `inset 0 0 ${s.innerGlowBlur}px ${s.innerGlowColor || '#ffffff'}`
      : null;

    // Text gradient — pass as CSS variable so AnimatedText applies it to child spans only
    let gradientProps: Record<string, any> = {};
    if (s.gradientType && s.gradientType !== 'none') {
      const stops = resolveGradientStops(s);
      if (stops) {
        gradientProps = {
          '--text-gradient': buildGradientCSS(s.gradientType as 'linear' | 'radial', stops, s.gradientAngle),
        };
      }
    }

    // Text outline/stroke
    let strokeProps: React.CSSProperties = {};
    if (s.outlineWidth && s.outlineWidth > 0) {
      strokeProps = {
        WebkitTextStrokeWidth: `${s.outlineWidth}px`,
        WebkitTextStrokeColor: s.outlineColor || '#000000',
      } as React.CSSProperties;
    }

    // Split effects: normal blend → main element, non-normal blend → separate layers
    const mainTextShadows: string[] = [];
    const mainBoxShadows: string[] = [];
    const layers: Array<{
      type: 'text-shadow' | 'box-shadow';
      value: string;
      blendMode: string;
    }> = [];

    if (textDropShadow) {
      if (s.shadowBlendMode && s.shadowBlendMode !== 'normal') {
        layers.push({ type: 'text-shadow', value: textDropShadow, blendMode: s.shadowBlendMode });
      } else {
        mainTextShadows.push(textDropShadow);
      }
    }

    if (textGlow) {
      if (s.glowBlendMode && s.glowBlendMode !== 'normal') {
        layers.push({ type: 'text-shadow', value: textGlow, blendMode: s.glowBlendMode });
      } else {
        mainTextShadows.push(textGlow);
      }
    }

    if (backdropDropShadow) {
      if (s.backdropShadowBlendMode && s.backdropShadowBlendMode !== 'normal') {
        layers.push({ type: 'box-shadow', value: backdropDropShadow, blendMode: s.backdropShadowBlendMode });
      } else {
        mainBoxShadows.push(backdropDropShadow);
      }
    }

    if (backdropGlow) {
      if (s.backdropGlowBlendMode && s.backdropGlowBlendMode !== 'normal') {
        layers.push({ type: 'box-shadow', value: backdropGlow, blendMode: s.backdropGlowBlendMode });
      } else {
        mainBoxShadows.push(backdropGlow);
      }
    }

    if (innerGlowShadow) {
      if (s.innerGlowBlendMode && s.innerGlowBlendMode !== 'normal') {
        layers.push({ type: 'box-shadow', value: innerGlowShadow, blendMode: s.innerGlowBlendMode });
      } else {
        mainBoxShadows.push(innerGlowShadow);
      }
    }

    return {
      textShadow: mainTextShadows.length > 0 ? mainTextShadows.join(', ') : undefined,
      boxShadow: mainBoxShadows.length > 0 ? mainBoxShadows.join(', ') : undefined,
      ...gradientProps,
      ...strokeProps,
      layers,
    };
  };

  // Helper to generate dynamic styles for subtitle
  // displayScale = sz.h / 1080 in the viewport so text/borders scale with the safe zone.
  // The canonical reference is 1080px: fontSize=72 means 72px at 1080p height.
  const getSubtitleStyles = (s: SubtitleStyle | undefined, displayScale = 1) => {
    if (!s) return { container: {} as React.CSSProperties, text: {} as React.CSSProperties, blendLayers: [] as React.CSSProperties[] };

    const base: React.CSSProperties = {
      position: 'absolute',
      bottom: `${s.bottomOffset}%`,
      left: 0,
      right: 0,
      textAlign: s.textAlign,
      pointerEvents: 'none',
      zIndex: 9999,
      display: 'flex',
      justifyContent: s.textAlign === 'left' ? 'flex-start' : s.textAlign === 'right' ? 'flex-end' : 'center',
      paddingLeft: '5%',
      paddingRight: '5%',
      isolation: 'isolate' as any,
    };

    const effects = buildTextEffects(s);
    const { layers: effectLayers, ...mainEffects } = effects;

    const textStyle: React.CSSProperties = {
      fontFamily: s.fontFamily,
      fontSize: `${s.fontSize * displayScale}px`,
      color: s.color,
      fontWeight: s.bold ? 'bold' : 'normal',
      fontStyle: s.italic ? 'italic' : 'normal',
      textTransform: (s.textTransform && s.textTransform !== 'none') ? s.textTransform : undefined,
      lineHeight: 1.4,
      padding: `${8 * displayScale}px ${16 * displayScale}px`,
      whiteSpace: 'pre-wrap',
      ...mainEffects,
    };

    if (s.backgroundType === 'box') {
      textStyle.backgroundColor = hexToRgba(s.backgroundColor, s.backgroundOpacity);
      textStyle.border = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
      textStyle.borderRadius = `${s.boxBorderRadius * displayScale}px`;
    } else if (s.backgroundType === 'rounded') {
      textStyle.backgroundColor = hexToRgba(s.backgroundColor, s.backgroundOpacity);
      textStyle.borderRadius = `${s.boxBorderRadius * displayScale}px`;
      textStyle.border = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
    } else if (s.backgroundType === 'stripe') {
      textStyle.backgroundColor = hexToRgba(s.backgroundColor, s.backgroundOpacity);
      textStyle.width = '100%';
      textStyle.borderTop = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
      textStyle.borderBottom = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
      base.paddingLeft = 0;
      base.paddingRight = 0;
    } else if (s.backgroundType === 'outline') {
      // Text outline via stroke (already in effects), plus fallback shadow outline
      if (!s.outlineWidth || s.outlineWidth === 0) {
        const outlineColor = s.backgroundColor || '#000000';
        const existingShadows = textStyle.textShadow ? textStyle.textShadow + ', ' : '';
        textStyle.textShadow = existingShadows +
          `-1px -1px 0 ${outlineColor}, 1px -1px 0 ${outlineColor}, -1px 1px 0 ${outlineColor}, 1px 1px 0 ${outlineColor}`;
      }
    } else if (s.backgroundType === 'none') {
      // No background - keep any user-set effects, add default shadow only if no effects set
      if (!mainEffects.textShadow) {
        textStyle.textShadow = '0px 2px 4px rgba(0,0,0,0.5)';
      }
    }

    // Apply blend mode to backdrop if set
    if (s.backdropBlendMode && s.backdropBlendMode !== 'normal') {
      textStyle.mixBlendMode = s.backdropBlendMode as any;
    }

    // Build blend-mode layers: each is an absolutely-positioned copy that renders
    // only one effect with its own mixBlendMode
    const blendLayers: React.CSSProperties[] = effectLayers.map((layer) => ({
      ...textStyle,
      // Reset all shadows, then set only this layer's effect
      textShadow: layer.type === 'text-shadow' ? layer.value : 'none',
      boxShadow: layer.type === 'box-shadow' ? layer.value : 'none',
      // For text-shadow layers: make text invisible (shadow-only)
      ...(layer.type === 'text-shadow' ? {
        color: 'transparent',
        WebkitTextFillColor: 'transparent',
        WebkitTextStrokeWidth: '0px',
        backgroundImage: 'none',
        '--text-gradient': undefined,
      } as any : {}),
      // For box-shadow layers: hide text but keep box shape
      ...(layer.type === 'box-shadow' ? {
        color: 'transparent',
        WebkitTextFillColor: 'transparent',
        WebkitTextStrokeWidth: '0px',
        backgroundImage: 'none',
        '--text-gradient': undefined,
      } as any : {}),
      mixBlendMode: layer.blendMode as any,
      gridArea: '1 / 1 / 2 / 2' as const,
      pointerEvents: 'none' as const,
    }));

    return { container: base, text: textStyle, blendLayers };
  };

  const getTitleStyles = (s: TitleStyle | undefined, opacity: number, displayScale = 1) => {
    if (!s) return { container: {} as React.CSSProperties, text: {} as React.CSSProperties, blendLayers: [] as React.CSSProperties[] };

    const base: React.CSSProperties = {
      position: 'absolute',
      top: `${s.topOffset}%`,
      left: 0,
      right: 0,
      textAlign: s.textAlign,
      pointerEvents: 'none',
      zIndex: 10000,
      display: 'flex',
      justifyContent: s.textAlign === 'left' ? 'flex-start' : s.textAlign === 'right' ? 'flex-end' : 'center',
      paddingLeft: '5%',
      paddingRight: '5%',
      opacity: opacity,
      isolation: 'isolate' as any,
    };

    const effects = buildTextEffects(s);
    const { layers: effectLayers, ...mainEffects } = effects;

    const textStyle: React.CSSProperties = {
      fontFamily: s.fontFamily,
      fontSize: `${s.fontSize * displayScale}px`,
      color: s.color,
      fontWeight: s.bold ? 'bold' : 'normal',
      fontStyle: s.italic ? 'italic' : 'normal',
      textTransform: (s.textTransform && s.textTransform !== 'none') ? s.textTransform : undefined,
      lineHeight: 1.4,
      padding: `${12 * displayScale}px ${24 * displayScale}px`,
      whiteSpace: 'pre-wrap',
      ...mainEffects,
    };

    if (s.backgroundType === 'box') {
      textStyle.backgroundColor = hexToRgba(s.backgroundColor, s.backgroundOpacity);
      textStyle.border = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
      textStyle.borderRadius = `${s.boxBorderRadius * displayScale}px`;
    } else if (s.backgroundType === 'rounded') {
      textStyle.backgroundColor = hexToRgba(s.backgroundColor, s.backgroundOpacity);
      textStyle.borderRadius = `${s.boxBorderRadius * displayScale}px`;
      textStyle.border = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
    } else if (s.backgroundType === 'stripe') {
      textStyle.backgroundColor = hexToRgba(s.backgroundColor, s.backgroundOpacity);
      textStyle.width = '100%';
      textStyle.borderTop = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
      textStyle.borderBottom = `${s.boxBorderWidth * displayScale}px solid ${s.boxBorderColor}`;
      base.paddingLeft = 0;
      base.paddingRight = 0;
    } else if (s.backgroundType === 'outline') {
      if (!s.outlineWidth || s.outlineWidth === 0) {
        const outlineColor = s.backgroundColor || '#000000';
        const existingShadows = textStyle.textShadow ? textStyle.textShadow + ', ' : '';
        textStyle.textShadow = existingShadows +
          `-1px -1px 0 ${outlineColor}, 1px -1px 0 ${outlineColor}, -1px 1px 0 ${outlineColor}, 1px 1px 0 ${outlineColor}`;
      }
    } else if (s.backgroundType === 'none') {
      if (!mainEffects.textShadow) {
        textStyle.textShadow = '0px 4px 8px rgba(0,0,0,0.6)';
      }
    }

    if (s.backdropBlendMode && s.backdropBlendMode !== 'normal') {
      textStyle.mixBlendMode = s.backdropBlendMode as any;
    }

    const blendLayers: React.CSSProperties[] = effectLayers.map((layer) => ({
      ...textStyle,
      textShadow: layer.type === 'text-shadow' ? layer.value : 'none',
      boxShadow: layer.type === 'box-shadow' ? layer.value : 'none',
      ...(layer.type === 'text-shadow' ? {
        color: 'transparent',
        WebkitTextFillColor: 'transparent',
        WebkitTextStrokeWidth: '0px',
        backgroundImage: 'none',
        '--text-gradient': undefined,
      } as any : {}),
      ...(layer.type === 'box-shadow' ? {
        color: 'transparent',
        WebkitTextFillColor: 'transparent',
        WebkitTextStrokeWidth: '0px',
        backgroundImage: 'none',
        '--text-gradient': undefined,
      } as any : {}),
      mixBlendMode: layer.blendMode as any,
      gridArea: '1 / 1 / 2 / 2' as const,
      pointerEvents: 'none' as const,
    }));

    return { container: base, text: textStyle, blendLayers };
  };

  const hexToRgba = (hex: string, alpha: number) => {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };

  // Resolve style for the currently displayed subtitle
  const displayStyle = activeSubtitleEvent?.styleOverride || project.subtitleStyle;
  const styles = getSubtitleStyles(displayStyle);

  // Show Content Library page if active
  if (activePage === 'library') {
    return <ContentLibraryPage
      onNavigateToEditor={() => setActivePage('editor')}
      onExportShort={handleExportShort}
      autoCenterOnImport={autoCenterOnImport}
      onToggleAutoCenter={setAutoCenterOnImport}
      project={project}
      onProjectLoad={async (loaded) => setProject(await rehydrateLoadedProject(loaded))}
    />;
  }

  return (
    <div className="flex h-screen w-screen bg-[#121212] text-gray-200 overflow-hidden relative font-sans">

      {/* Server disconnected banner */}
      {serverStatus === 'disconnected' && (
        <div className="fixed top-0 left-0 right-0 z-[9999] bg-red-600 text-white text-center py-1.5 text-sm font-medium">
          Backend server unreachable — reconnecting...
        </div>
      )}

      {/* Scan & Center progress banner — always visible while scanning */}
      {status === ProcessingStatus.SCANNING && (
        <div className="fixed bottom-0 left-0 right-0 z-[500] bg-cyan-900/95 border-t border-cyan-500 px-4 py-2 flex items-center gap-3">
          <svg className="w-4 h-4 text-cyan-300 animate-spin flex-shrink-0" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
          </svg>
          <span className="text-cyan-200 text-sm font-medium">Scan & Center:</span>
          {scanMethod && (
            <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
              scanMethod === 'python'
                ? 'bg-green-600/80 text-green-100'
                : 'bg-yellow-600/80 text-yellow-100'
            }`}>
              {scanMethod === 'python' ? 'Python' : 'Browser'}
            </span>
          )}
          <span className="text-white text-sm flex-1">{scanProgress || 'Scanning...'}</span>
          <span className="text-cyan-400 text-xs">0 AI tokens used</span>
        </div>
      )}

      {/* Top Navigation Bar */}


      {/* LEFT: Media Bin / Properties Panel */}
      <div className="flex-shrink-0 flex flex-col bg-[#1e1e1e]" style={{ width: leftPanelWidth }}>
        {/* Tab bar */}
        <div className="flex border-b border-[#333] bg-[#252525]">
          <button onClick={() => setActiveLeftTab('media')} className={`flex-1 py-2 text-xs font-bold ${activeLeftTab === 'media' ? 'bg-[#333] text-blue-400 border-b-2 border-blue-400' : 'text-gray-400 hover:text-white'}`}>MEDIA</button>
          <button onClick={() => setActiveLeftTab('stock')} className={`flex-1 py-2 text-xs font-bold ${activeLeftTab === 'stock' ? 'bg-[#333] text-green-400 border-b-2 border-green-400' : 'text-gray-400 hover:text-white'}`}>STOCK</button>
          <button onClick={() => setActiveLeftTab('music')} className={`flex-1 py-2 text-xs font-bold ${activeLeftTab === 'music' ? 'bg-[#333] text-emerald-400 border-b-2 border-emerald-400' : 'text-gray-400 hover:text-white'}`}>MUSIC</button>
          <button onClick={() => setActiveLeftTab('sequenceColor')} className={`flex-1 py-2 text-xs font-bold ${activeLeftTab === 'sequenceColor' ? 'bg-[#333] text-indigo-400 border-b-2 border-indigo-400' : 'text-gray-400 hover:text-white'}`}>COLOR</button>
          <button onClick={() => setActiveLeftTab('mask')} className={`flex-1 py-2 text-xs font-bold ${activeLeftTab === 'mask' ? 'bg-[#333] text-cyan-400 border-b-2 border-cyan-400' : 'text-gray-400 hover:text-white'}`}>MASK</button>
          <button onClick={() => setActiveLeftTab('properties')} className={`flex-1 py-2 text-xs font-bold ${activeLeftTab === 'properties' ? 'bg-[#333] text-orange-400 border-b-2 border-orange-400' : 'text-gray-400 hover:text-white'}`}>PROPERTIES</button>
        </div>
        {/* Content */}
        {/* Insert-track banner — shown when a track is targeted */}
        {selectedInsertTrack !== null && (
          <div className="flex items-center justify-between px-2 py-1 bg-blue-600/20 border-b border-blue-500/40 text-[10px] text-blue-300 font-medium">
            <span>Adding to <strong>V{selectedInsertTrack + 1}</strong> at cursor</span>
            <button
              onClick={() => setSelectedInsertTrack(null)}
              className="text-blue-400 hover:text-white ml-2 font-bold"
              title="Clear track lock"
            >✕</button>
          </div>
        )}
        <div className="flex-1 overflow-hidden">
          {activeLeftTab === 'media' && (
            <MediaBin
              items={project.library}
              onUpload={handleUpload}
              onAddToTimeline={handleAddToTimeline}
              onSelect={m => setSelectedMediaId(m.id)}
              onYoutubeClick={() => setShowYoutubeModal(true)}
              swapActive={selectedSegmentIds.length === 1}
              onSwapMedia={handleSwapMedia}
            />
          )}
          {activeLeftTab === 'music' && (
            <MusicLibraryPanel
              onAddToTimeline={handleAddMusicTrackToTimeline}
              musicContext={musicGenerationContext}
            />
          )}
          {activeLeftTab === 'stock' && (
            <StockBrowser
              transcript={currentTopMedia?.analysis?.events
                ?.filter(e => e.type === 'dialogue')
                .map(e => e.details)
                .join(' ') || ''}
              onAddToLibrary={handleAddStockToLibrary}
            />
          )}
          {activeLeftTab === 'sequenceColor' && (
            <SequenceColorPanel
              colorCorrection={sequenceColorCorrection}
              keyframes={project.sequenceColorKeyframes || []}
              keyframeCount={project.sequenceColorKeyframes?.length || 0}
              currentTime={project.currentTime}
              histogram={sequenceHistogram}
              onChange={handleSequenceColorCorrectionChange}
              onAddKey={handleAddSequenceColorKeyframe}
              onOpenGraph={handleOpenSequenceColorGraph}
              onReset={handleResetSequenceColorCorrection}
            />
          )}
          {activeLeftTab === 'mask' && (
            <div className="h-full overflow-y-auto p-3 space-y-3 text-xs text-gray-300">
              <div>
                <h3 className="text-sm font-bold text-white">Spline Masks</h3>
                <p className="text-[11px] text-gray-500 mt-1">Attach a closed-loop mask to the selected clip. Vertices, feather, and opacity are keyable in the Graph Editor.</p>
              </div>
              {!maskPanelSegment ? (
                <div className="rounded border border-[#333] bg-[#252525] p-3 text-gray-500">Select a video clip to create a mask layer.</div>
              ) : (
                <>
                  <div className="flex gap-2">
                    <button
                      onClick={() => createMaskLayer(maskPanelSegment)}
                      className="flex-1 px-2 py-1.5 rounded bg-cyan-700 text-white hover:bg-cyan-600 font-bold"
                    >
                      + Spline Mask
                    </button>
                    <button
                      onClick={() => startMaskCurveTool(maskPanelSegment)}
                      className={`flex-1 px-2 py-1.5 rounded font-bold ${maskPenActive && maskDrawingSegmentId === maskPanelSegment.id ? 'bg-yellow-600 text-white' : 'bg-[#333] text-cyan-300 hover:bg-[#3a3a3a]'}`}
                    >
                      Pen Tool
                    </button>
                  </div>
                  <button
                    onClick={() => setClipTransformLocked(prev => !prev)}
                    className={`w-full px-2 py-1.5 rounded border font-bold ${clipTransformLocked ? 'bg-red-600/70 text-white border-red-400/60' : 'bg-[#252525] text-gray-300 border-[#444] hover:bg-[#333] hover:text-white'}`}
                    title="Locks viewport clip transform selection/dragging while you edit masks on this clip."
                  >
                    {clipTransformLocked ? 'Clip Transform Locked' : 'Lock Clip Transform'}
                  </button>
                  {maskPenActive && maskDrawingSegmentId === maskPanelSegment.id && (
                    <div className="rounded border border-yellow-500/40 bg-yellow-500/10 p-2 text-yellow-200">
                      Click curve anchors in the viewer. Click near the first point or press Finish after 3+ points to close the mask.
                      <div className="flex gap-2 mt-2">
                        <button onClick={() => finishDraftMask()} disabled={maskDraftPoints.length < 3} className="px-2 py-1 rounded bg-yellow-600 disabled:bg-[#333] disabled:text-gray-600 text-white">Finish</button>
                        <button onClick={() => { setMaskPenActive(false); setMaskDrawingSegmentId(null); setMaskDraftPoints([]); }} className="px-2 py-1 rounded bg-[#333] text-gray-300">Cancel</button>
                      </div>
                    </div>
                  )}
                  <div className="space-y-2">
                    {selectedSegmentMasks.length === 0 && <div className="text-gray-500">No masks on this clip yet.</div>}
                    {selectedSegmentMasks.map(mask => {
                      const active = selectedMaskId === mask.id;
                      const activeSelectedVertexCount = active ? selectedMaskVertexIds.filter(id => mask.vertices.some(v => v.id === id)).length : 0;
                      return (
                        <div key={mask.id} className={`rounded border p-2 space-y-2 ${active ? 'border-cyan-500 bg-cyan-500/10' : 'border-[#333] bg-[#252525]'}`}>
                          <div className="flex items-center gap-2">
                            <button onClick={() => selectMaskInViewport(mask, [])} className="flex-1 text-left font-bold text-white">{mask.name}</button>
                            <button onClick={() => updateMaskLayer(mask.id, { enabled: mask.enabled === false })} className="px-2 py-0.5 rounded bg-[#333] text-[10px]">{mask.enabled === false ? 'Off' : 'On'}</button>
                            <button
                              onClick={() => {
                                pushUndo({ type: 'maskLayers', maskLayers: cloneMaskLayers(project.maskLayers) });
                                setProject(prev => ({ ...prev, maskLayers: (prev.maskLayers || []).filter(m => m.id !== mask.id) }));
                                if (selectedMaskId === mask.id) {
                                  setSelectedMaskId(null);
                                  setSelectedMaskVertexIds([]);
                                }
                              }}
                              className="px-2 py-0.5 rounded bg-red-900/40 text-red-300 text-[10px]"
                            >
                              Delete
                            </button>
                          </div>
                          <label className="block text-gray-400">Feather {mask.feather}px</label>
                          <input type="range" min={0} max={300} value={mask.feather} onChange={e => updateMaskLayer(mask.id, { feather: Number(e.target.value) })} className="w-full accent-cyan-500" />
                          <label className="block text-gray-400">Opacity {mask.opacity}%</label>
                          <input type="range" min={0} max={100} value={mask.opacity} onChange={e => updateMaskLayer(mask.id, { opacity: Number(e.target.value) })} className="w-full accent-cyan-500" />
                          <div className="flex gap-2">
                            <button onClick={() => handleAddMaskKeyframe(mask)} className="flex-1 px-2 py-1 rounded bg-cyan-700 text-white">+ Mask Key</button>
                            <button onClick={() => handleOpenMaskGraph(mask)} className="flex-1 px-2 py-1 rounded bg-[#333] text-cyan-300">Graph</button>
                          </div>
                          {active && (
                            <div className="rounded border border-[#334155] bg-[#111827]/60 p-2 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-cyan-200">Vertices</span>
                                <span className="text-[10px] text-gray-500">{activeSelectedVertexCount || 'No'} selected</span>
                              </div>
                              <div className="grid grid-cols-2 gap-1">
                                <button
                                  onClick={() => {
                                    setSelectedMaskId(mask.id);
                                    setMaskInsertVertexMode(prev => !prev);
                                    setMaskPenActive(false);
                                    setMaskDrawingSegmentId(null);
                                    setMaskDraftPoints([]);
                                  }}
                                  className={`px-2 py-1 rounded ${maskInsertVertexMode ? 'bg-yellow-600 text-white' : 'bg-cyan-700 text-white'}`}
                                  title="Turn on, then click the mask curve in the viewer to insert a vertex exactly there."
                                >
                                  {maskInsertVertexMode ? 'Click Curve...' : '+ Insert Vertex'}
                                </button>
                                <button
                                  onClick={() => removeSelectedMaskVertices(mask)}
                                  disabled={activeSelectedVertexCount === 0 || mask.vertices.length - activeSelectedVertexCount < 3}
                                  className="px-2 py-1 rounded bg-red-900/50 text-red-200 disabled:bg-[#252525] disabled:text-gray-600"
                                  title="Remove selected vertices. A closed mask must keep at least 3 vertices."
                                >
                                  - Remove Vertex
                                </button>
                              </div>
                              {maskInsertVertexMode && (
                                <div className="rounded border border-yellow-500/40 bg-yellow-500/10 p-2 text-[10px] text-yellow-200">
                                  Click anywhere on the mask outline in the viewer to insert a vertex at that spot. Click empty space to cancel.
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-cyan-200">Bezier Handles</span>
                                <button
                                  onClick={() => setMaskHandleUnifiedDrag(prev => !prev)}
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${maskHandleUnifiedDrag ? 'bg-cyan-700 text-white' : 'bg-[#333] text-gray-300'}`}
                                  title="When on, dragging one tangent mirrors the opposite tangent. Hold Alt while dragging for a temporary broken move."
                                >
                                  {maskHandleUnifiedDrag ? 'Unified Drag' : 'Broken Drag'}
                                </button>
                              </div>
                              <div className="grid grid-cols-2 gap-1">
                                <button
                                  onClick={() => setSelectedMaskVertexIds(mask.vertices.map(vertex => vertex.id))}
                                  className="px-2 py-1 rounded bg-[#243b53] text-cyan-100"
                                >
                                  Select All Points
                                </button>
                                <button
                                  onClick={() => setSelectedMaskVertexIds([])}
                                  className="px-2 py-1 rounded bg-[#333] text-gray-200"
                                >
                                  Clear Selection
                                </button>
                              </div>
                              <div className="grid grid-cols-2 gap-1">
                                <button onClick={() => applyMaskHandleOperation(mask, 'smooth')} className="px-2 py-1 rounded bg-[#243b53] text-cyan-100">Smooth</button>
                                <button onClick={() => applyMaskHandleOperation(mask, 'unify')} className="px-2 py-1 rounded bg-[#243b53] text-cyan-100">Unify</button>
                                <button onClick={() => applyMaskHandleOperation(mask, 'break')} className="px-2 py-1 rounded bg-[#333] text-gray-200">Break</button>
                                <button onClick={() => applyMaskHandleOperation(mask, 'flatten')} className="px-2 py-1 rounded bg-[#333] text-gray-200">Flatten</button>
                                <button
                                  onClick={() => applyMaskHandleOperation(mask, 'corner')}
                                  className="px-2 py-1 rounded bg-[#3b2f1f] text-amber-100"
                                  title="Make the selected vertex or vertices sharp corners by zeroing both tangent handles."
                                >
                                  Corner
                                </button>
                              </div>
                              <label className="flex items-center justify-between text-gray-400">
                                <span>Scale Handles</span>
                                <span className="font-mono text-cyan-300">{maskHandleScale}%</span>
                              </label>
                              <div className="flex items-center gap-2">
                                <input
                                  type="range"
                                  min={0}
                                  max={250}
                                  step={5}
                                  value={maskHandleScale}
                                  onChange={e => setMaskHandleScale(Number(e.target.value))}
                                  className="flex-1 accent-cyan-500"
                                />
                                <button onClick={() => applyMaskHandleOperation(mask, 'scale')} className="px-2 py-1 rounded bg-cyan-700 text-white">Apply</button>
                              </div>
                            </div>
                          )}
                          <div className="text-[10px] text-gray-500">
                            {mask.vertices.length} vertices · {mask.keyframes?.length || 0} key(s)
                            {active && selectedMaskVertexIds.length > 0 ? ` · ${selectedMaskVertexIds.length} selected` : ''}
                          </div>
                          {active && (
                            <div className="text-[10px] text-cyan-300/80">
                              Click the mask outline in the viewer to select it. Drag points to reshape; Shift/Ctrl-click points for multi-select.
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
          {activeLeftTab === 'properties' && selectedGraphicLayerId && (() => {
            const gl = project.graphicLayers?.find(g => g.id === selectedGraphicLayerId);
            if (!gl) return null;
            return (
              <GraphicLayerPanel
                layer={gl}
                onUpdate={(patch) => setProject(p => ({
                  ...p,
                  graphicLayers: (p.graphicLayers ?? []).map(g => g.id === selectedGraphicLayerId ? { ...g, ...patch } : g),
                }))}
                onDelete={() => {
                  setProject(p => ({ ...p, graphicLayers: (p.graphicLayers ?? []).filter(g => g.id !== selectedGraphicLayerId) }));
                  setSelectedGraphicLayerId(null);
                }}
              />
            );
          })()}
          {activeLeftTab === 'properties' && (
            <PropertiesPanel
              selectedSegment={primarySelectedSegment}
              selectedTransition={selectedTransition}
              selectedDialogue={selectedDialogue}
              selectedDialogueText={selectedDialogueEvent?.details || ""}
              subtitleStyle={isSubtitleUnlinked ? (selectedDialogueEvent?.styleOverride || project.subtitleStyle) : project.subtitleStyle}
              isSubtitleUnlinked={isSubtitleUnlinked}
              selectedDialogueFadeInDuration={selectedDialogueEvent?.fadeInDuration ?? 0}
              selectedDialogueFadeOutDuration={selectedDialogueEvent?.fadeOutDuration ?? 0}
              mediaAnalysis={selectedMediaAnalysis}
              onUpdateSegment={(s: Segment) => handleUpdateSegments([s])}
              onUpdateTransition={handleUpdateTransition}
              onUpdateDialogueText={handleUpdateDialogueText}
              onUpdateDialogueFade={handleUpdateDialogueFade}
              onAutoWrapDialogue={handleAutoWrapDialogue}
              onUpdateSubtitleStyle={handleUpdateSubtitleStyle}
              onToggleSubtitleUnlink={handleToggleSubtitleUnlink}
              onAnalyze={performDeepAnalysis}
              isProcessing={status !== ProcessingStatus.IDLE}
              isTitleSelected={isTitleSelected}
              titleLayer={project.titleLayer}
              onUpdateTitleLayer={handleUpdateTitleLayer}
              onDeleteTitleLayer={handleDeleteTitleLayer}
              activeSubtitleTemplate={effectiveSubtitleTemplate}
              isTemplateUnlinked={isTemplateUnlinked}
              onUpdateSubtitleTemplate={handleUpdateSubtitleTemplate}
              onToggleTemplateUnlink={handleToggleTemplateUnlink}
              activeKeywordAnimation={isTemplateUnlinked ? (selectedDialogueEvent?.keywordAnimation || project.activeKeywordAnimation) : project.activeKeywordAnimation}
              onUpdateKeywordAnimation={handleUpdateKeywordAnimation}
              wordEmphases={selectedDialogueEvent?.wordEmphases}
              onUpdateWordEmphases={selectedDialogue ? (emphases: KeywordEmphasis[]) => {
                const media = project.library.find(m => m.id === selectedDialogue.mediaId);
                const evt = media?.analysis?.events[selectedDialogue.index];
                if (evt) {
                  handleUpdateDialogue(selectedDialogue.mediaId, selectedDialogue.index, {
                    ...evt,
                    wordEmphases: emphases,
                  });
                }
              } : undefined}
              currentVolume={primarySelectedSegment ? getInterpolatedTransform(primarySelectedSegment.keyframes, project.currentTime - primarySelectedSegment.timelineStart).volume : undefined}
              onAddVolumeKey={(segId: string, volume: number) => {
                const seg = project.segments.find(s => s.id === segId);
                if (!seg) return;
                const clipTime = project.currentTime - seg.timelineStart;
                const currentVals = getInterpolatedTransform(seg.keyframes, clipTime);
                const newKf: ClipKeyframe = {
                  time: clipTime,
                  translateX: currentVals.translateX,
                  translateY: currentVals.translateY,
                  scale: currentVals.scale,
                  rotation: currentVals.rotation,
                  volume,
                  keyframeConfig: {
                    volume: {
                      inTangent: { x: -0.3, y: 0 },
                      outTangent: { x: 0.3, y: 0 },
                    },
                  },
                };
                const existing = seg.keyframes || [];
                const filtered = existing.filter(kf => Math.abs(kf.time - clipTime) >= 0.01);
                const updated = [...filtered, newKf].sort((a, b) => a.time - b.time);
                handleUpdateSegments([{ ...seg, keyframes: updated }]);
              }}
              onColorCorrectionChange={handleColorCorrectionChange}
              onResetColorCorrection={handleResetColorCorrection}
              onColorGradingChange={handleColorGradingChange}
              onResetColorGrading={handleResetColorGrading}
              mattePreviewing={mattePreviewing}
              onMattePreview={setMattePreviewing}
            />
          )}
        </div>
      </div>

      {/* Left Panel Resize Handle */}
      <ResizeHandle direction="horizontal" onResize={handleLeftResize} onDoubleClick={() => setLeftPanelWidth(256)} />

      {/* VERTICAL TOOLBAR */}
      <div className="w-12 flex-shrink-0 bg-[#1e1e1e] border-r border-[#333] flex flex-col items-center py-4 gap-3 z-50 overflow-y-auto">

        {/* Basic Tools */}
        <button title="Selection Tool (V)" className={`p-2 rounded hover:text-white bg-[#333] text-blue-400`}>
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M7 2l12 11.2-5.8.5 3.3 7.3-2.25 1-3.2-7.4-4.4 5V2z" /></svg>
        </button>
        <button title="Razor Tool (C)" onClick={() => handleSplit(project.currentTime)} className="p-2 rounded text-gray-400 hover:text-white hover:bg-[#333]">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.121 15.536c-1.171 1.952-3.07 1.952-4.242 0-1.172-1.953-1.172-5.119 0-7.072 1.171-1.952 3.07-1.952 4.242 0M8 10.5h4m-4 3h4m9-1.5a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        </button>
        <button
          title="Transform Gizmo (G) — toggle viewport gizmo for selected clip"
          onClick={() => {
            if (transformTarget !== 'global') {
              // Toggle off — go back to global
              setTransformTarget('global');
            } else {
              // Toggle on — auto-select the active clip at playhead
              const visualSegs = activeSegments.filter(s => s.type !== 'audio');
              const topSeg = visualSegs.length > 0 ? visualSegs[visualSegs.length - 1] : activeSegments[activeSegments.length - 1];
              if (topSeg) {
                setTransformTarget(topSeg.id);
                setSelectedSegmentIds([topSeg.id]);
              } else if (project.segments.length > 0) {
                setTransformTarget(project.segments[0].id);
                setSelectedSegmentIds([project.segments[0].id]);
              }
            }
          }}
          className={`p-2 rounded ${transformTarget !== 'global' ? 'bg-[#333] text-orange-400' : 'text-gray-400 hover:text-white hover:bg-[#333]'}`}
        >
          {/* Move/transform icon */}
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 2v20M2 12h20M7 7l-5 5 5 5M17 7l5 5-5 5M7 7L12 2l5 5M7 17l5 5 5-5" />
          </svg>
        </button>

        <div className="w-8 h-px bg-[#444] my-1" />

        {/* Insert Options */}
        <button title="Insert Blank Video Clip" onClick={() => handleInsertBlank(project.currentTime)} className="p-2 rounded text-gray-400 hover:text-white hover:bg-[#333]">
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-2 10h-4v4h-2v-4H7v-2h4V7h2v4h4v2z" /></svg>
        </button>
        <button title="Insert Blank Title" onClick={() => handleInsertTitle(project.currentTime)} className="p-2 rounded text-gray-400 hover:text-white hover:bg-[#333]">
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M5 4v3h5.5v12h3V7H19V4z" /></svg>
        </button>
        <button title="Insert Blank Dialogue" onClick={() => handleInsertDialogue(project.currentTime)} className="p-2 rounded text-gray-400 hover:text-white hover:bg-[#333]">
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M21 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1zm-4 6V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z" /></svg>
        </button>

        <div className="w-8 h-px bg-[#444] my-1" />

        {/* AI Tools */}
        <button
          title={status === ProcessingStatus.CENTERING ? (centeringProgress || 'Centering...') : 'Center Person (AI – current frame)'}
          onClick={handleCenterPerson}
          disabled={project.segments.length === 0 || status !== ProcessingStatus.IDLE}
          className="p-2 rounded text-teal-400 hover:text-white hover:bg-[#333] disabled:opacity-50">
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z" /></svg>
        </button>

        {/* Scan & Center — zero-token template tracking */}
        <button
          ref={scanButtonRef}
          title={status === ProcessingStatus.SCANNING ? (scanProgress || 'Scanning...') : `Scan & Center (${outOfZoneThreshold}% threshold) — click to configure`}
          onClick={() => {
            if (status !== ProcessingStatus.SCANNING) {
              setShowScanPanel(p => !p);
            }
          }}
          disabled={project.segments.length === 0 || status === ProcessingStatus.SCANNING}
          className={`p-2 rounded hover:text-white hover:bg-[#333] disabled:opacity-40 ${status === ProcessingStatus.SCANNING ? 'text-cyan-300 animate-pulse' : 'text-cyan-500'}`}>
          {/* Scan / radar icon */}
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="2" fill="currentColor" />
            <path strokeLinecap="round" d="M12 12 L19.5 4.5" opacity="0.5"/>
            <path strokeLinecap="round" d="M12 3a9 9 0 100 18A9 9 0 0012 3z" />
            <path strokeLinecap="round" d="M12 7a5 5 0 100 10A5 5 0 0012 7z" opacity="0.5" />
          </svg>
        </button>

        {/* Scan settings popover — fixed-position to escape toolbar overflow clipping */}
        {showScanPanel && (() => {
          const rect = scanButtonRef.current?.getBoundingClientRect();
          const top = rect ? rect.top : 200;
          return (
            <div
              style={{ position: 'fixed', left: 60, top: Math.max(8, Math.min(top, window.innerHeight - 300)), zIndex: 300 }}
              className="w-64 bg-[#1e1e1e] border border-[#444] rounded-lg shadow-2xl p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white">Scan & Auto-Center</span>
                <button onClick={() => setShowScanPanel(false)} className="text-gray-500 hover:text-white text-xs">✕</button>
              </div>
              <p className="text-[10px] text-gray-400 leading-tight">
                Uses template tracking — <span className="text-green-400 font-semibold">0 AI tokens</span>. Scans every 100ms and generates keyframes only when the person exits the 9:16 zone past the threshold.
              </p>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300">Deadband from center</label>
                  <span className="text-xs font-mono text-cyan-400">{outOfZoneThreshold}%</span>
                </div>
                <input
                  type="range" min={0} max={28} step={1}
                  value={outOfZoneThreshold}
                  onChange={e => setOutOfZoneThreshold(Number(e.target.value))}
                  className="w-full accent-cyan-500 h-1.5 cursor-pointer"
                />
                <div className="flex justify-between text-[9px] text-gray-500">
                  <span>0% — always follow</span>
                  <span>28% — at boundary</span>
                </div>
              </div>

              {/* Smooth adjacent jump cuts in the global tracking curve */}
              <div className="flex flex-col gap-1 pt-1 border-t border-[#333]">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 cursor-pointer select-none" onClick={() => setMatchPrevPos(v => !v)}>
                    <div className={`w-7 h-4 rounded-full transition-colors relative flex-shrink-0 ${matchPrevPos ? 'bg-cyan-600' : 'bg-[#444]'}`}>
                      <div className={`absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-transform ${matchPrevPos ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                    </div>
                    <span className="text-xs text-gray-300" title="Builds one smoothed global tracking curve across adjacent cuts, easing before and after each jump cut instead of snapping at the edit point.">Smooth jump cuts</span>
                  </label>
                  {matchPrevPos && <span className="text-xs font-mono text-cyan-400">{blendDurationFrames}f</span>}
                </div>
                {matchPrevPos && (
                  <>
                    <input
                      type="range" min={4} max={60} step={1}
                      value={blendDurationFrames}
                      onChange={e => setBlendDurationFrames(Number(e.target.value))}
                      className="w-full h-1.5 cursor-pointer"
                      style={{ accentColor: '#22d3ee' }}
                    />
                    <div className="flex justify-between text-[9px] text-gray-500">
                      <span>4f</span>
                      <span>20f</span>
                      <span>60f</span>
                    </div>
                  </>
                )}
              </div>

              {/* Smooth keyframes toggle */}
              <div className="flex flex-col gap-1 pt-1">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 cursor-pointer select-none" onClick={() => setScanSmooth(v => !v)}>
                    <div className={`w-7 h-4 rounded-full transition-colors relative flex-shrink-0 ${scanSmooth ? 'bg-emerald-600' : 'bg-[#444]'}`}>
                      <div className={`absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-transform ${scanSmooth ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                    </div>
                    <span className="text-xs text-gray-300">Smooth keyframes</span>
                  </label>
                  {scanSmooth && <span className="text-xs font-mono text-emerald-400">{scanSmoothAmount}%</span>}
                </div>
                {scanSmooth && (
                  <>
                    <input
                      type="range" min={1} max={100} step={1}
                      value={scanSmoothAmount}
                      onChange={e => setScanSmoothAmount(Number(e.target.value))}
                      className="w-full h-1.5 cursor-pointer"
                      style={{ accentColor: '#34d399' }}
                    />
                    <div className="flex justify-between text-[9px] text-gray-500">
                      <span>1% — subtle</span>
                      <span>50% — natural</span>
                      <span>100% — heavy</span>
                    </div>
                  </>
                )}
              </div>

              <div className="border-t border-[#333] pt-2 flex flex-col gap-1.5">
                <button
                  onClick={async () => {
                    setShowScanPanel(false);
                    const seg = project.segments.find(s =>
                      project.currentTime >= s.timelineStart &&
                      project.currentTime < s.timelineStart + (s.endTime - s.startTime)
                    ) || primarySelectedSegment;
                    if (!seg) { alert('No clip selected or under playhead.'); return; }
                    await scanAndCenterClip(seg.id);
                  }}
                  disabled={project.segments.length === 0}
                  className="w-full py-1.5 px-2 bg-cyan-700 hover:bg-cyan-600 text-white text-xs rounded disabled:opacity-50 flex items-center gap-1.5">
                  <svg className="w-3 h-3 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                  Scan Current Clip
                </button>
                <button
                  onClick={async () => {
                    setShowScanPanel(false);
                    await scanAndCenterAllClips();
                  }}
                  disabled={project.segments.length === 0}
                  className="w-full py-1.5 px-2 bg-[#2a3a3a] hover:bg-[#334] border border-cyan-800 text-cyan-300 text-xs rounded disabled:opacity-50 flex items-center gap-1.5">
                  <svg className="w-3 h-3 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 10h16M4 14h16M4 18h16" /></svg>
                  Scan All Clips
                </button>
              </div>

              {scanProgress && (
                <div className="text-[10px] text-cyan-300 bg-[#0a1a1a] rounded px-2 py-1 mt-1">
                  {scanProgress}
                </div>
              )}
            </div>
          );
        })()}

        <button
          title={status === ProcessingStatus.CLEANING_FILLERS ? (fillerProgress || 'Detecting contextual fillers...') : 'Clean Fillers'}
          onClick={handleCleanFillers}
          disabled={project.segments.length === 0 || status !== ProcessingStatus.IDLE}
          className="p-2 rounded text-amber-400 hover:text-white hover:bg-[#333] disabled:opacity-50">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
        </button>

        <button
          ref={pauseButtonRef}
          title={(removingSilences || removingBreaths) ? 'Cleaning pauses...' : 'Clean Pauses - tighten silence and breath gaps'}
          onClick={() => {
            if (!removingSilences && !removingBreaths) setShowPausePanel(p => !p);
          }}
          disabled={project.segments.length === 0 || removingSilences || removingBreaths || status !== ProcessingStatus.IDLE}
          className={`p-2 rounded hover:text-white hover:bg-[#333] disabled:opacity-50 ${(removingSilences || removingBreaths) ? 'text-teal-300 animate-pulse' : 'text-teal-400'}`}>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
          </svg>
        </button>

        {showPausePanel && (() => {
          const rect = pauseButtonRef.current?.getBoundingClientRect();
          const hasSelection = selectedSegmentIds.length > 0;
          const smartUsesWords = hasWordTimedPauseSource(hasSelection);
          const activeMode = pauseCleanMode === 'smart' ? (smartUsesWords ? 'word gaps' : 'audio silence') : (pauseCleanMode === 'word' ? 'word gaps' : 'audio silence');
          const defaultX = rect ? rect.left + 44 : 60;
          const defaultY = 72;
          // Portalled to document.body so overflow-hidden / stacking-context on the
          // toolbar's ancestors cannot clip or trap the fixed panel.
          return createPortal(
            <div
              data-pause-panel
              className="fixed z-[9950] w-80 max-h-[calc(100vh-96px)] bg-[#1c1c1c] border border-[#333] rounded-lg shadow-2xl flex flex-col overflow-hidden"
              style={pausePanelPos ? { left: pausePanelPos.x, top: pausePanelPos.y } : { left: defaultX, top: defaultY }}
              onClick={e => e.stopPropagation()}
            >
              <div
                onPointerDown={startPausePanelDrag}
                className="flex items-center justify-between border-b border-[#2a2a2a] px-3 py-2 cursor-move select-none"
                title="Drag to move this panel"
              >
                <div>
                  <div className="text-xs font-semibold text-teal-300"><span className="mr-1 rounded bg-[#2a2a2a] px-1 text-[9px] text-gray-400">Drag</span> Clean Pauses</div>
                  <div className="text-[10px] text-gray-500">Smart mode will use {activeMode}.</div>
                </div>
                <button onClick={() => setShowPausePanel(false)} className="text-gray-500 hover:text-white text-xs">{'x'}</button>
              </div>

              <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2">

              <div className="grid grid-cols-3 gap-1 rounded bg-[#111] p-1">
                {(['smart', 'word', 'audio'] as const).map(mode => (
                  <button
                    key={mode}
                    onClick={() => setPauseCleanMode(mode)}
                    className={`rounded px-2 py-1 text-[10px] font-semibold ${pauseCleanMode === mode ? 'bg-teal-700 text-white' : 'text-gray-400 hover:bg-[#2a2a2a] hover:text-white'}`}
                  >
                    {mode === 'smart' ? 'Smart' : mode === 'word' ? 'Word Gaps' : 'Audio'}
                  </button>
                ))}
              </div>

              <p className="text-[10px] text-gray-500 leading-snug">
                One tool for tightening dead air, breaths, and short gaps. Word Gaps uses transcript timings when available; Audio uses waveform silence detection when transcript timings are missing.
              </p>

              {(pauseCleanMode === 'smart' || pauseCleanMode === 'word') && (
                <div className="rounded border border-teal-900/50 bg-teal-950/10 p-2 flex flex-col gap-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-teal-300">Word Gap Settings</div>
                  <div className="text-[10px] text-gray-500 leading-snug">
                    Word gaps are the spaces between transcript words. Shorter than the minimum is usually normal speech rhythm; longer than the maximum is usually an intentional pause.
                  </div>
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300" title="Gaps shorter than this are left alone so the edit does not become choppy.">Ignore gaps shorter than</label>
                    <span className="text-xs font-mono text-teal-400">{breathMinGapMs}ms</span>
                  </div>
                  <input type="range" min={50} max={1000} step={10} value={breathMinGapMs} onChange={e => setBreathMinGapMs(Number(e.target.value))} className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300" title="Gaps longer than this are treated as intentional pauses and left alone.">Ignore gaps longer than</label>
                    <span className="text-xs font-mono text-teal-400">{breathMaxGapMs}ms</span>
                  </div>
                  <input type="range" min={500} max={10000} step={100} value={breathMaxGapMs} onChange={e => setBreathMaxGapMs(Number(e.target.value))} className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300">Word padding</label>
                    <span className="text-xs font-mono text-teal-400">{breathPaddingMs}ms</span>
                  </div>
                  <input type="range" min={0} max={100} step={5} value={breathPaddingMs} onChange={e => setBreathPaddingMs(Number(e.target.value))} className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
                </div>
              )}

              {(pauseCleanMode === 'smart' || pauseCleanMode === 'audio') && (
                <div className="rounded border border-purple-900/50 bg-purple-950/10 p-2 flex flex-col gap-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-purple-300">Audio Silence Settings</div>
                  <div className="text-[10px] text-gray-500 leading-snug">
                    Audio mode removes quiet waveform regions. The minimum controls how long silence must last before it becomes a suggested cut.
                  </div>
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300" title="Quiet regions shorter than this are ignored.">Ignore silence shorter than</label>
                    <span className="text-xs font-mono text-purple-400">{(silenceThreshold * 1000).toFixed(0)}ms</span>
                  </div>
                  <input type="range" min={30} max={2000} step={10} value={silenceThreshold * 1000} onChange={e => setSilenceThreshold(Number(e.target.value) / 1000)} className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#c084fc' }} />
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300">Sensitivity</label>
                    <span className="text-xs font-mono text-purple-400">{silenceSensitivity.toFixed(1)}x</span>
                  </div>
                  <input type="range" min={1.2} max={5.0} step={0.1} value={silenceSensitivity} onChange={e => setSilenceSensitivity(Number(e.target.value))} className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#c084fc' }} />
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300">Audio padding</label>
                    <span className="text-xs font-mono text-purple-400">{silencePaddingMs}ms</span>
                  </div>
                  <input type="range" min={0} max={100} step={5} value={silencePaddingMs} onChange={e => setSilencePaddingMs(Number(e.target.value))} className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#c084fc' }} />
                </div>
              )}

              <div className="border-t border-[#333] pt-2 flex flex-col gap-2">
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input
                    type="checkbox"
                    checked={pauseCleanMode === 'audio' ? silenceProgressiveReview : breathProgressiveReview}
                    onChange={e => {
                      setSilenceProgressiveReview(e.target.checked);
                      setBreathProgressiveReview(e.target.checked);
                    }}
                    className="accent-teal-400"
                  />
                  Review cuts one-by-one
                </label>
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300">Min spacing between cuts</label>
                  <span className="text-xs font-mono text-teal-400">{minCutSpacingMs}ms</span>
                </div>
                <input type="range" min={150} max={1500} step={50} value={minCutSpacingMs} onChange={e => setMinCutSpacingMs(Number(e.target.value))} className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
              </div>

              <div className="border-t border-[#333] pt-2 flex flex-col gap-1.5">
                {hasSelection && (
                  <button
                    onClick={() => handleCleanPauses(true)}
                    disabled={removingSilences || removingBreaths}
                    className="w-full py-1.5 px-2 bg-teal-700 hover:bg-teal-600 text-white text-xs rounded disabled:opacity-50">
                    Clean Selected ({selectedSegmentIds.length} clip{selectedSegmentIds.length !== 1 ? 's' : ''})
                  </button>
                )}
                <button
                  onClick={() => handleCleanPauses(false)}
                  disabled={removingSilences || removingBreaths}
                  className="w-full py-1.5 px-2 bg-[#2a3a3a] hover:bg-[#334] border border-teal-800 text-teal-300 text-xs rounded disabled:opacity-50">
                  Clean All Clips
                </button>
              </div>
              </div>
            </div>,
            document.body,
          );
        })()}

        {showBreathPanel && (() => {
          const rect = breathButtonRef.current?.getBoundingClientRect();
          const top = rect ? rect.top : 400;
          const hasSelection = selectedSegmentIds.length > 0;
          return (
            <div
              className="fixed left-[3.25rem] z-[150] w-72 bg-[#1c1c1c] border border-[#333] rounded-lg shadow-2xl p-3 flex flex-col gap-2"
              style={{ top: Math.max(8, top - 8) }}
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-[#2a2a2a] pb-1.5">
                <div className="text-xs font-semibold text-teal-300">Remove Breaths</div>
                <button onClick={() => setShowBreathPanel(false)} className="text-gray-500 hover:text-white text-xs">{'✕'}</button>
              </div>
              <p className="text-[10px] text-gray-500 leading-snug">
                Detects gaps <em>between words</em> using the karaoke transcript timings — no audio decode required. Faster and more precise than silence detection. Requires a word-level transcript on the clip.
              </p>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300">Min gap</label>
                  <span className="text-xs font-mono text-teal-400">{breathMinGapMs}ms</span>
                </div>
                <input type="range" min={50} max={1000} step={10}
                  value={breathMinGapMs} onChange={e => setBreathMinGapMs(Number(e.target.value))}
                  className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
                <div className="flex justify-between text-[9px] text-gray-500">
                  <span>50ms — micro-pause</span>
                  <span>150ms — breaths</span>
                  <span>1000ms</span>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300" title="Skip gaps bigger than this — they're usually intentional pauses, not breaths.">Max gap</label>
                  <span className="text-xs font-mono text-teal-400">{breathMaxGapMs}ms</span>
                </div>
                <input type="range" min={500} max={10000} step={100}
                  value={breathMaxGapMs} onChange={e => setBreathMaxGapMs(Number(e.target.value))}
                  className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
                <div className="flex justify-between text-[9px] text-gray-500">
                  <span>500ms</span>
                  <span>2000ms — default</span>
                  <span>10s — anything</span>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300" title="Trim from each edge of the gap to protect adjacent word starts/ends.">Edge padding</label>
                  <span className="text-xs font-mono text-teal-400">{breathPaddingMs}ms</span>
                </div>
                <input type="range" min={0} max={100} step={5}
                  value={breathPaddingMs} onChange={e => setBreathPaddingMs(Number(e.target.value))}
                  className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
                <div className="flex justify-between text-[9px] text-gray-500">
                  <span>0ms</span>
                  <span>15ms — default</span>
                  <span>100ms — safe</span>
                </div>
              </div>

              <div className="border-t border-[#333] pt-2 flex flex-col gap-2">
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input
                    type="checkbox"
                    checked={breathProgressiveReview}
                    onChange={e => setBreathProgressiveReview(e.target.checked)}
                    className="accent-teal-400"
                  />
                  Review cuts one-by-one
                </label>
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300" title="Suggested cuts closer than this are filtered so the edit does not become jumpy.">Min spacing between cuts</label>
                    <span className="text-xs font-mono text-teal-400">{minCutSpacingMs}ms</span>
                  </div>
                  <input type="range" min={150} max={1500} step={50}
                    value={minCutSpacingMs} onChange={e => setMinCutSpacingMs(Number(e.target.value))}
                    className="w-full h-1.5 cursor-pointer" style={{ accentColor: '#2dd4bf' }} />
                </div>
              </div>

              <div className="border-t border-[#333] pt-2 flex flex-col gap-1.5">
                {hasSelection && (
                  <button
                    onClick={() => handleRemoveBreaths(true)}
                    disabled={removingBreaths}
                    className="w-full py-1.5 px-2 bg-teal-700 hover:bg-teal-600 text-white text-xs rounded disabled:opacity-50 flex items-center gap-1.5">
                    Remove from Selected ({selectedSegmentIds.length} clip{selectedSegmentIds.length !== 1 ? 's' : ''})
                  </button>
                )}
                <button
                  onClick={() => handleRemoveBreaths(false)}
                  disabled={removingBreaths}
                  className="w-full py-1.5 px-2 bg-[#2a3a3a] hover:bg-[#334] border border-teal-800 text-teal-300 text-xs rounded disabled:opacity-50 flex items-center gap-1.5">
                  Remove from All Clips
                </button>
              </div>
            </div>
          );
        })()}

        {showSilencePanel && (() => {
          const rect = silenceButtonRef.current?.getBoundingClientRect();
          const top = rect ? rect.top : 400;
          const hasSelection = selectedSegmentIds.length > 0;
          return (
            <div
              style={{ position: 'fixed', left: 60, top: Math.max(8, Math.min(top, window.innerHeight - 220)), zIndex: 300 }}
              className="w-64 bg-[#1e1e1e] border border-[#444] rounded-lg shadow-2xl p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white">Remove Silences</span>
                <button onClick={() => setShowSilencePanel(false)} className="text-gray-500 hover:text-white text-xs">{'\u2715'}</button>
              </div>
              <p className="text-[10px] text-gray-400 leading-tight">
                Detects silence gaps using audio energy analysis — <span className="text-green-400 font-semibold">no AI tokens</span>. Cuts are snapped to zero-crossings with 20ms padding to avoid clipping speech.
              </p>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300">Min silence duration</label>
                  <span className="text-xs font-mono text-purple-400">{(silenceThreshold * 1000).toFixed(0)}ms</span>
                </div>
                <input
                  type="range" min={30} max={2000} step={10}
                  value={silenceThreshold * 1000}
                  onChange={e => setSilenceThreshold(Number(e.target.value) / 1000)}
                  className="w-full h-1.5 cursor-pointer"
                  style={{ accentColor: '#c084fc' }}
                />
                <div className="flex justify-between text-[9px] text-gray-500">
                  <span>30ms — between words</span>
                  <span>300ms</span>
                  <span>2000ms — paragraph gaps</span>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300" title="How quiet a sound must be to count as silence. Lower = more sensitive.">Sensitivity</label>
                  <span className="text-xs font-mono text-purple-400">{silenceSensitivity.toFixed(1)}×</span>
                </div>
                <input
                  type="range" min={1.2} max={5.0} step={0.1}
                  value={silenceSensitivity}
                  onChange={e => setSilenceSensitivity(Number(e.target.value))}
                  className="w-full h-1.5 cursor-pointer"
                  style={{ accentColor: '#c084fc' }}
                />
                <div className="flex justify-between text-[9px] text-gray-500">
                  <span>1.2× — aggressive</span>
                  <span>3.0× — default</span>
                  <span>5.0× — only true silence</span>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-300" title="Trim this much off each edge of every silence to protect against cutting into speech.">Edge padding</label>
                  <span className="text-xs font-mono text-purple-400">{silencePaddingMs}ms</span>
                </div>
                <input
                  type="range" min={0} max={100} step={5}
                  value={silencePaddingMs}
                  onChange={e => setSilencePaddingMs(Number(e.target.value))}
                  className="w-full h-1.5 cursor-pointer"
                  style={{ accentColor: '#c084fc' }}
                />
                <div className="flex justify-between text-[9px] text-gray-500">
                  <span>0ms — cut everything</span>
                  <span>20ms — default</span>
                  <span>100ms — safe</span>
                </div>
              </div>

              <div className="border-t border-[#333] pt-2 flex flex-col gap-2">
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input
                    type="checkbox"
                    checked={silenceProgressiveReview}
                    onChange={e => setSilenceProgressiveReview(e.target.checked)}
                    className="accent-purple-400"
                  />
                  Review cuts one-by-one
                </label>
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-gray-300" title="Suggested cuts closer than this are filtered so the edit does not become jumpy.">Min spacing between cuts</label>
                    <span className="text-xs font-mono text-purple-400">{minCutSpacingMs}ms</span>
                  </div>
                  <input
                    type="range" min={150} max={1500} step={50}
                    value={minCutSpacingMs}
                    onChange={e => setMinCutSpacingMs(Number(e.target.value))}
                    className="w-full h-1.5 cursor-pointer"
                    style={{ accentColor: '#c084fc' }}
                  />
                </div>
              </div>

              <div className="border-t border-[#333] pt-2 flex flex-col gap-1.5">
                {hasSelection && (
                  <button
                    onClick={() => handleRemoveSilences(true)}
                    disabled={removingSilences}
                    className="w-full py-1.5 px-2 bg-purple-700 hover:bg-purple-600 text-white text-xs rounded disabled:opacity-50 flex items-center gap-1.5">
                    <svg className="w-3 h-3 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                    Remove from Selected ({selectedSegmentIds.length} clip{selectedSegmentIds.length !== 1 ? 's' : ''})
                  </button>
                )}
                <button
                  onClick={() => handleRemoveSilences(false)}
                  disabled={removingSilences}
                  className={`w-full py-1.5 px-2 text-xs rounded disabled:opacity-50 flex items-center gap-1.5 ${hasSelection ? 'bg-[#2a2a3a] hover:bg-[#334] border border-purple-800 text-purple-300' : 'bg-purple-700 hover:bg-purple-600 text-white'}`}>
                  <svg className="w-3 h-3 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 10h16M4 14h16M4 18h16" /></svg>
                  Remove from All Clips
                </button>
              </div>
            </div>
          );
        })()}

      </div>

      {/* MIDDLE: Editor */}
      <div className="flex-1 flex flex-col min-w-0">
        <div className="flex-1 flex min-h-0">

          {/* Program Monitor */}
          <div className="flex-1 bg-black flex flex-col relative overflow-hidden">
            {/* Top Navigation Bar */}
            <div className="flex-shrink-0 flex items-center justify-end gap-2 px-2 py-1.5 bg-[#1a1a1a] border-b border-[#333] z-50">
              {/* New Scene */}
              <button
                onClick={() => {
                  if (!window.confirm('Start a new scene? This will clear all clips, media, and timeline content. Your style presets and animation templates will be preserved.')) return;
                  setProject(prev => {
                    // Clean up stored blobs for all cleared media items
                    prev.library.forEach(m => contentDB.deleteMediaBlob(m.id).catch(() => {}));
                    return {
                      ...INITIAL_STATE,
                      subtitleStyle: prev.subtitleStyle,
                      titleStyle: prev.titleStyle,
                      activeSubtitleTemplate: prev.activeSubtitleTemplate,
                      activeTitleTemplate: prev.activeTitleTemplate,
                      activeKeywordAnimation: prev.activeKeywordAnimation,
                    };
                  });
                  setGlobalKeyframes([]);
                  setExportedShortPublishInfo(null);
                }}
                className="px-2 py-1 text-xs rounded font-medium bg-[#2a1a1a] text-red-400 hover:text-red-300 hover:bg-[#3a1a1a] border border-red-900/50"
                title="Clear scene content, keep style presets"
              >
                New Scene
              </button>
              {/* Quick Save (IndexedDB + file) */}
              <button
                onClick={async () => {
                  setIsSaving(true);
                  try {
                    await contentDB.saveProject(project, globalKeyframes);
                    // Also save to disk for portability
                    saveProjectToFile(projectName.trim() || 'autosave', project).catch(e => console.warn('File save failed:', e));
                    setTimeout(() => setIsSaving(false), 1000);
                  } catch (e) {
                    console.error(e);
                    setIsSaving(false);
                    alert('Save failed');
                  }
                }}
                disabled={isSaving}
                className={`px-3 py-1 text-xs rounded font-medium flex items-center gap-1 ${isSaving ? 'bg-green-600 text-white' : 'bg-[#333] text-gray-300 hover:text-white hover:bg-[#444]'}`}
              >
                {isSaving ? 'Saved!' : 'Save'}
              </button>
              {/* Load Menu */}
              <div className="relative">
                <button
                  ref={loadMenuBtnRef}
                  onClick={async () => {
                    if (!showLoadMenu) {
                      try {
                        const list = await listSavedProjects();
                        setFileProjects(list);
                      } catch { setFileProjects([]); }
                      setLoadMenuRect(loadMenuBtnRef.current?.getBoundingClientRect() ?? null);
                    }
                    setShowLoadMenu(p => !p);
                  }}
                  className="px-2 py-1 text-xs rounded font-medium bg-[#333] text-gray-300 hover:text-white hover:bg-[#444]"
                >
                  Load ▾
                </button>
                {showLoadMenu && loadMenuRect && createPortal(
                  <>
                  <div className="fixed inset-0 z-[9990]" onClick={() => setShowLoadMenu(false)} />
                  <div className="fixed w-72 bg-[#1a1a1a] border border-[#444] rounded-lg shadow-2xl z-[9991] overflow-hidden" style={{ top: loadMenuRect.bottom + 4, right: window.innerWidth - loadMenuRect.right }} onClick={e => e.stopPropagation()}>
                    <div className="text-[10px] font-bold text-gray-500 uppercase tracking-widest px-3 pt-2 pb-1">Saved Files (saves/projects/)</div>
                    <div className="max-h-64 overflow-y-auto">
                      {fileProjects.length === 0 ? (
                        <div className="px-3 pb-3 text-xs text-gray-600">No saved project files yet</div>
                      ) : (
                        fileProjects.map(fp => (
                          <div key={fp.filename} className="flex items-center gap-2 px-3 py-1.5 hover:bg-[#252525] group">
                            <button
                              onClick={async () => {
                                try {
                                  const loaded = await loadProjectFromFile(fp.name);
                                  if (loaded) {
                                    const restored = await rehydrateLoadedProject(loaded as unknown);
                                    setProject(restored);
                                    setShowLoadMenu(false);
                                  }
                                } catch (err) {
                                  console.error('Load failed:', err);
                                  alert('Failed to load project file');
                                }
                              }}
                              className="flex-1 text-left min-w-0"
                            >
                              <div className="text-xs text-gray-200 font-medium truncate">{fp.name}</div>
                              <div className="text-[10px] text-gray-500">
                                {fp.segmentCount} clips &middot; {fp.duration.toFixed(1)}s &middot; {new Date(fp.savedAt).toLocaleDateString()}
                              </div>
                            </button>
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                try {
                                  await deleteProjectFile(fp.name);
                                  const list = await listSavedProjects();
                                  setFileProjects(list);
                                } catch (err) {
                                  console.error('Delete failed:', err);
                                }
                              }}
                              className="text-gray-600 hover:text-red-400 opacity-0 group-hover:opacity-100 text-xs px-1"
                              title="Delete"
                            >
                              ✕
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                  </>,
                  document.body
                )}
              </div>
              {/* Project Menu */}
              <div className="relative">
                <button
                  ref={projectMenuBtnRef}
                  onClick={async () => {
                    if (!showProjectMenu) {
                      const list = await contentDB.listProjects();
                      setSavedProjects(list);
                      setProjectMenuRect(projectMenuBtnRef.current?.getBoundingClientRect() ?? null);
                    }
                    setShowProjectMenu(p => !p);
                  }}
                  className="px-2 py-1 text-xs rounded font-medium bg-[#333] text-gray-300 hover:text-white hover:bg-[#444]"
                >
                  Projects ▾
                </button>
                {showProjectMenu && projectMenuRect && createPortal(
                  <>
                  <div className="fixed inset-0 z-[9990]" onClick={() => setShowProjectMenu(false)} />
                  <div className="fixed w-72 bg-[#1a1a1a] border border-[#444] rounded-lg shadow-2xl z-[9991] overflow-hidden" style={{ top: projectMenuRect.bottom + 4, right: window.innerWidth - projectMenuRect.right }} onClick={e => e.stopPropagation()}>
                    {/* Save As (to file + IndexedDB) */}
                    <div className="p-3 border-b border-[#333]">
                      <div className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mb-1.5">Save As</div>
                      <div className="flex gap-1.5">
                        <input
                          value={projectName}
                          onChange={e => setProjectName(e.target.value)}
                          placeholder="Project name..."
                          className="flex-1 bg-[#111] border border-[#444] rounded px-2 py-1 text-xs text-white focus:border-blue-500 outline-none"
                          onKeyDown={e => {
                            if (e.key === 'Enter' && projectName.trim()) {
                              const name = projectName.trim();
                              Promise.all([
                                contentDB.saveNamedProject(name, project),
                                saveProjectToFile(name, project).catch(err => console.warn('File save failed:', err)),
                              ]).then(() => {
                                setProjectName('');
                                contentDB.listProjects().then(setSavedProjects);
                              });
                            }
                          }}
                        />
                        <button
                          onClick={() => {
                            if (!projectName.trim()) return;
                            const name = projectName.trim();
                            Promise.all([
                              contentDB.saveNamedProject(name, project),
                              saveProjectToFile(name, project).catch(err => console.warn('File save failed:', err)),
                            ]).then(() => {
                              setProjectName('');
                              contentDB.listProjects().then(setSavedProjects);
                            });
                          }}
                          disabled={!projectName.trim()}
                          className="px-2 py-1 text-xs rounded bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40 font-medium"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                    {/* Saved Projects List (IndexedDB) */}
                    <div className="max-h-48 overflow-y-auto">
                      <div className="text-[10px] font-bold text-gray-500 uppercase tracking-widest px-3 pt-2 pb-1">Saved Projects (Browser)</div>
                      {savedProjects.length === 0 ? (
                        <div className="px-3 pb-3 text-xs text-gray-600">No saved projects yet</div>
                      ) : (
                        savedProjects.map(p => (
                          <div key={p.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-[#252525] group">
                            <button
                              onClick={async () => {
                                const loaded = await contentDB.loadNamedProject(p.id);
                                if (loaded) {
                                  const restored = await rehydrateLoadedProject(loaded);
                                  setProject(restored);
                                  setShowProjectMenu(false);
                                }
                              }}
                              className="flex-1 text-left min-w-0"
                            >
                              <div className="text-xs text-gray-200 font-medium truncate">{p.name}</div>
                              <div className="text-[10px] text-gray-500">
                                {p.segmentCount} clips &middot; {p.duration.toFixed(1)}s &middot; {new Date(p.savedAt).toLocaleDateString()}
                              </div>
                            </button>
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                await contentDB.deleteNamedProject(p.id);
                                const list = await contentDB.listProjects();
                                setSavedProjects(list);
                              }}
                              className="text-gray-600 hover:text-red-400 opacity-0 group-hover:opacity-100 text-xs px-1"
                              title="Delete"
                            >
                              ✕
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                    {/* File Import/Export */}
                    <div className="border-t border-[#333] p-2 flex flex-col gap-1.5">
                      <div className="flex gap-1.5">
                        <button
                          onClick={() => {
                            const data = JSON.stringify(
                              { ...project, isPlaying: false, library: project.library.map(m => ({ ...m, file: undefined })) },
                              null,
                              2
                            );
                            const blob = new Blob([data], { type: 'application/json' });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `vibecut-project-${new Date().toISOString().slice(0, 10)}.json`;
                            a.click();
                            URL.revokeObjectURL(url);
                            setShowProjectMenu(false);
                          }}
                          className="flex-1 px-2 py-1.5 text-xs rounded bg-[#252525] text-gray-300 hover:text-white hover:bg-[#333] font-medium text-center"
                        >
                          Export .json
                        </button>
                        <button
                          onClick={() => {
                            const input = document.createElement('input');
                            input.type = 'file';
                            input.accept = '.json';
                            input.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
                            document.body.appendChild(input);
                            const cleanup = () => { try { document.body.removeChild(input); } catch {} };
                            input.addEventListener('cancel', cleanup);
                            input.onchange = async (e) => {
                              const file = (e.target as HTMLInputElement).files?.[0];
                              cleanup();
                              if (!file) return;
                              try {
                                const text = await file.text();
                                const imported = JSON.parse(text) as ProjectState;
                                setProject(await rehydrateLoadedProject(imported));
                                setShowProjectMenu(false);
                              } catch (err) {
                                console.error('Import failed:', err);
                                alert('Failed to import project file');
                              }
                            };
                            input.click();
                          }}
                          className="flex-1 px-2 py-1.5 text-xs rounded bg-[#252525] text-gray-300 hover:text-white hover:bg-[#333] font-medium text-center"
                        >
                          Import .json
                        </button>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          onClick={async () => {
                            try {
                              const blob = await exportAllData();
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = `vibecut-full-export-${new Date().toISOString().slice(0, 10)}.json`;
                              a.click();
                              URL.revokeObjectURL(url);
                              setShowProjectMenu(false);
                            } catch (err) {
                              console.error('Export all failed:', err);
                              alert('Failed to export all data');
                            }
                          }}
                          className="flex-1 px-2 py-1.5 text-xs rounded bg-green-900/50 text-green-300 hover:text-white hover:bg-green-800/50 font-medium text-center"
                        >
                          Export All Data
                        </button>
                        <button
                          onClick={() => {
                            const input = document.createElement('input');
                            input.type = 'file';
                            input.accept = '.json';
                            input.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
                            document.body.appendChild(input);
                            const cleanup = () => { try { document.body.removeChild(input); } catch {} };
                            input.addEventListener('cancel', cleanup);
                            input.onchange = async (e) => {
                              const file = (e.target as HTMLInputElement).files?.[0];
                              cleanup();
                              if (!file) return;
                              try {
                                const text = await file.text();
                                const bundle = JSON.parse(text);
                                const result = await importAllData(bundle);
                                alert(`Imported ${result.projectCount} projects, ${result.shortsCount} shorts files`);
                                setShowProjectMenu(false);
                              } catch (err) {
                                console.error('Import all failed:', err);
                                alert('Failed to import data bundle');
                              }
                            };
                            input.click();
                          }}
                          className="flex-1 px-2 py-1.5 text-xs rounded bg-green-900/50 text-green-300 hover:text-white hover:bg-green-800/50 font-medium text-center"
                        >
                          Import All Data
                        </button>
                      </div>
                    </div>
                  </div>
                  </>,
                  document.body
                )}
              </div>
              <div className="w-px h-6 bg-[#444] mx-1"></div>
              <button
                onClick={() => setActivePage('editor')}
                className={`px-3 py-1 text-xs rounded font-medium ${activePage === 'editor' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                  }`}
              >
                Video Editor
              </button>
              <button
                onClick={() => setActivePage('library')}
                className={`px-3 py-1 text-xs rounded font-medium ${activePage === 'library' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                  }`}
              >
                Content Library
              </button>
              <div
                className="block max-w-[170px] truncate rounded border border-[#333] bg-[#181818] px-2 py-1 text-[10px] font-mono text-gray-500"
                title={[
                  `Frontend: ${formatBuildStamp(VIBECUT_BUILD_INFO)}`,
                  `Built: ${new Date(VIBECUT_BUILD_INFO.builtAt).toLocaleString()}`,
                ].join('\n')}
              >
                {formatBuildStamp(VIBECUT_BUILD_INFO)}
              </div>
            </div>
            {/* Tracking Progress Overlay — only show for auto-tracking, not manual (viewport stays visible during manual) */}
            {trackingProgress && trackingMode !== 'tracking' && (
              <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
                <div className="bg-[#1a1a1a] border border-[#444] rounded-xl p-6 w-80 shadow-2xl">
                  <div className="text-center mb-4">
                    <div className="text-2xl mb-2">🎯</div>
                    <h3 className="text-white font-bold text-sm">Auto-Tracking Speaker</h3>
                    <p className="text-gray-400 text-xs mt-1">{trackingProgress.label}</p>
                  </div>
                  <div className="w-full bg-[#333] rounded-full h-3 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-indigo-500 to-blue-500 rounded-full transition-all duration-200"
                      style={{ width: `${Math.round(trackingProgress.progress * 100)}%` }}
                    />
                  </div>
                  <div className="text-center mt-2 text-xs text-gray-500 font-mono">
                    {Math.round(trackingProgress.progress * 100)}%
                  </div>
                </div>
              </div>
            )}
            {viewportMode === 'standard' ? (
              <div ref={viewportOuterRef} className="flex-1 relative overflow-hidden flex items-center justify-center bg-black">
              <div
                ref={viewportContainerRef}
                className="relative overflow-hidden group w-full h-full"
                style={{
                  cursor: (maskPenActive || maskInsertVertexMode) ? 'crosshair' : (trackingMode === 'placing-stabilizer' || trackingMode === 'placing-parent') ? 'crosshair' : canvasPanStartRef.current ? 'grabbing' : (transformTarget === 'global' || primarySelectedSegment) ? (isViewportDragging ? 'grabbing' : 'grab') : 'default',
                }}
                onMouseDown={(e: React.MouseEvent) => {
                  if (maskPenActive) {
                    handleViewportMouseDown(e);
                    return;
                  }
                  handleCanvasPanStart(e);
                  handleTrackingPanStart(e);
                  handleViewportMouseDown(e);
                }}
                onMouseMove={handleViewportMouseMove}
                onMouseUp={handleViewportMouseUp}
                onMouseLeave={handleViewportMouseUp}
                onWheel={handleViewportWheel}
              >
                {/* Canvas div — larger pannable region. Safe zone (export AR) is centered inside.
                    Panned and zoomed via CSS transform. */}
                <div
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: canvasDims.w,
                    height: canvasDims.h,
                    transform: `translate(calc(-50% + ${canvasPan.x}px), calc(-50% + ${canvasPan.y}px)) scale(${canvasZoom})`,
                    transformOrigin: 'center center',
                    overflow: 'visible',
                  }}
                >
                {hasSequenceColorCorrection && sequenceColorCorrection && needsAdvancedCorrection(sequenceColorCorrection) && (
                  <svg width="0" height="0" style={{ position: 'absolute' }}>
                    <defs dangerouslySetInnerHTML={{ __html: buildSVGFilterMarkup(sequenceColorCorrection, sequenceColorFilterId) }} />
                  </svg>
                )}

                {/* Safe zone wrapper — centered inside canvas, this is the export AR region.
                    Video segments live in here so dragging them overflows visibly into the canvas pad. */}
                <div
                  className="absolute"
                  style={{
                    left: (canvasDims.w - safeZone.w) / 2,
                    top: (canvasDims.h - safeZone.h) / 2,
                    width: safeZone.w,
                    height: safeZone.h,
                    overflow: 'visible',
                  }}
                >

                {/* Zoom wrapper — scales video + tracker overlay together when in tracking tab */}
                <div
                  className="absolute inset-0"
                  style={{
                    transform: activeRightTab === 'tracking' && trackingZoom !== 1
                      ? `translate(${trackingPan.x}px, ${trackingPan.y}px) scale(${trackingZoom})`
                      : undefined,
                    transformOrigin: '0 0',
                    width: '100%',
                    height: '100%',
                  }}
                >
                  {renderedSegments.length > 0 ? (
                    smoothPlayback ? (
                    <>
                      {/* SINGLE-SOURCE ENGINE (beta): one <video> per source media. */}
                      {renderedMedia.map(({ mediaId, media, active, display }) => {
                        if (!media) return null;
                        const el = mediaVideoRefs.current.get(mediaId);
                        const vw = el?.videoWidth || 1920;
                        const vh = el?.videoHeight || 1080;
                        const ar = vw / vh;
                        const safeAR = safeZone.w / (safeZone.h || 1);
                        const fitW = ar >= safeAR ? safeZone.h * ar : safeZone.w;
                        const fitH = ar >= safeAR ? safeZone.h : safeZone.w / ar;
                        const fitLeft = (safeZone.w - fitW) / 2;
                        const fitTop = (safeZone.h - fitH) / 2;
                        const z = (display?.track || 0) * 10;
                        const baseOpacity = active ? 1 : 0;
                        return (
                          <div key={`media-${mediaId}`} className="absolute" style={{ left: fitLeft, top: fitTop, width: fitW, height: fitH, zIndex: z }}>
                            {media.isImage ? (
                              <img ref={el2 => { if (el2) imageRefs.current.set(mediaId, el2); }} src={media.url} alt="" draggable={false} className="w-full h-full object-contain pointer-events-none" style={{ opacity: baseOpacity }} />
                            ) : (
                              <video ref={el2 => { if (el2) mediaVideoRefs.current.set(mediaId, el2); }} src={media.url} className="w-full h-full object-contain pointer-events-none" preload="auto" playsInline style={{ opacity: baseOpacity }} />
                            )}
                          </div>
                        );
                      })}
                      {/* Blank cards (per-segment) */}
                      {renderedSegments.filter(s => s.type === 'blank').map(seg => {
                        const isActive = project.currentTime >= seg.timelineStart && project.currentTime < seg.timelineStart + (seg.endTime - seg.startTime);
                        return (
                          <div key={`blank-${seg.id}`} className="absolute inset-0 flex items-center justify-center p-8 text-center" style={{ backgroundColor: seg.color || '#444444', zIndex: (seg.track || 0) * 10, opacity: isActive ? 1 : 0, color: '#fff', fontSize: '48px', fontWeight: 'bold' }}>
                            {seg.customText || ''}
                          </div>
                        );
                      })}
                      {/* Audio-only segments — hidden elements driven by the audio path of the legacy sync */}
                      {renderedSegments.filter(s => s.type === 'audio').map(seg => (
                        <video key={`audio-${seg.id}`} ref={el => { if (el) videoRefs.current.set(seg.id, el); }} src={project.library.find(m => m.id === seg.mediaId)?.url} className="hidden" preload="auto" playsInline muted={false} />
                      ))}
                    </>
                    ) : (
                    renderedSegments.map((seg, index) => {
                      // Get combined transform (global + clip)
                      const clipTime = project.currentTime - seg.timelineStart;
                      const transform = getCombinedTransform(seg.keyframes, clipTime, project.currentTime);
                      const renderedMaskForSeg = activeMaskForSegmentAtTime(project.maskLayers, seg.id, clipTime);
                      const segDuration = seg.endTime - seg.startTime;
                      const segTimelineEnd = seg.timelineStart + segDuration;
                      const isActiveAtPlayhead = project.currentTime >= seg.timelineStart && project.currentTime < segTimelineEnd;

                      const videoEl = videoRefs.current.get(seg.id);
                      const mediaForSeg = project.library.find(m => m.id === seg.mediaId);
                      const isImageSeg = !!mediaForSeg?.isImage;
                      // For image segments, dimensions come from a cached <img>, not <video>.
                      const imgEl = isImageSeg ? imageRefs.current.get(seg.mediaId) : null;
                      const vw = videoEl?.videoWidth || imgEl?.naturalWidth || 1920;
                      const vh = videoEl?.videoHeight || imgEl?.naturalHeight || 1080;
                      const videoAR = vw / vh;

                      // Audio-only segments: hidden video element for audio playback only
                      if (seg.type === 'audio') {
                        return (
                          <video
                            key={seg.id}
                            ref={el => { if (el) videoRefs.current.set(seg.id, el); }}
                            src={project.library.find(m => m.id === seg.mediaId)?.url}
                            className="hidden"
                            preload="auto"
                            playsInline
                            muted={false}
                          />
                        );
                      }

                      // Size the video element to COVER the safe zone using natural AR.
                      // Larger dim exceeds safe zone → video overflows into the canvas pad,
                      // visible behind the stationary safe-zone overlay when panned.
                      const safeAR = safeZone.w / (safeZone.h || 1);
                      const fitW = videoAR >= safeAR ? safeZone.h * videoAR : safeZone.w;
                      const fitH = videoAR >= safeAR ? safeZone.h : safeZone.w / videoAR;
                      const fitLeft = (safeZone.w - fitW) / 2;
                      const fitTop = (safeZone.h - fitH) / 2;
                      const maskClipPath = renderedMaskForSeg
                        ? renderedMaskForSeg.feather > 0
                          ? undefined
                          : maskClipPathForElement(renderedMaskForSeg, fitLeft, fitTop, fitW, fitH, safeZone.w, safeZone.h)
                        : undefined;
                      const maskImage = renderedMaskForSeg?.feather
                        ? maskSvgMaskForElement(renderedMaskForSeg, fitLeft, fitTop, fitW, fitH, safeZone.w, safeZone.h)
                        : undefined;
                      const txParts: string[] = [];
                      if (transform.translateX !== 0 || transform.translateY !== 0) {
                        txParts.push(`translate(${transform.translateX * fitW / 100}px, ${transform.translateY * fitH / 100}px)`);
                      }
                      if (transform.scale !== 1) txParts.push(`scale(${transform.scale})`);
                      if (transform.rotation !== 0) txParts.push(`rotate(${transform.rotation}deg)`);
                      const cssTransform = txParts.length > 0 ? txParts.join(' ') : 'none';

                      return (
                        <div
                          key={seg.id}
                          className="absolute"
                          style={{
                            left: fitLeft,
                            top: fitTop,
                            width: fitW,
                            height: fitH,
                            zIndex: segmentZIndices.get(seg.id) ?? (seg.track || 0) * 10,
                            opacity: isImageSeg && !isActiveAtPlayhead ? 0 : (renderedMaskForSeg ? renderedMaskForSeg.opacity / 100 : undefined),
                            visibility: isImageSeg && !isActiveAtPlayhead ? 'hidden' : undefined,
                            clipPath: maskClipPath,
                            WebkitClipPath: maskClipPath,
                            maskImage,
                            WebkitMaskImage: maskImage,
                            maskMode: maskImage ? 'alpha' : undefined,
                            maskSize: maskImage ? '100% 100%' : undefined,
                            WebkitMaskSize: maskImage ? '100% 100%' : undefined,
                            maskPosition: maskImage ? '0 0' : undefined,
                            WebkitMaskPosition: maskImage ? '0 0' : undefined,
                            maskRepeat: maskImage ? 'no-repeat' : undefined,
                            WebkitMaskRepeat: maskImage ? 'no-repeat' : undefined,
                          }}
                        >
                          {seg.type === 'blank' ? (
                            <div
                              className="w-full h-full flex items-center justify-center p-8 text-center"
                              style={{
                                backgroundColor: seg.color || '#444444',
                                color: '#ffffff',
                                fontSize: '48px',
                                fontWeight: 'bold',
                                fontFamily: 'system-ui, -apple-system, sans-serif'
                              }}
                            >
                              <div style={{ transform: cssTransform, transformOrigin: `${transform.pivotX}% ${transform.pivotY}%` }}>
                                {seg.customText || ''}
                              </div>
                            </div>
                          ) : isImageSeg ? (
                            <img
                              ref={el => { if (el) imageRefs.current.set(seg.mediaId, el); }}
                              src={mediaForSeg?.url}
                              alt=""
                              draggable={false}
                              className="w-full h-full object-contain pointer-events-none"
                              style={{
                                transform: cssTransform,
                                transformOrigin: `${transform.pivotX}% ${transform.pivotY}%`,
                                filter: combineCssFilters(
                                  seg.colorCorrection && !isDefaultCC(seg.colorCorrection)
                                    ? buildCSSFilter(seg.colorCorrection, needsAdvancedCorrection(seg.colorCorrection) ? `cc-filter-${seg.id}` : undefined)
                                    : undefined,
                                  sequenceColorCssFilter
                                ),
                              }}
                            />
                          ) : (
                            <>
                              {/* Hidden video element for decode/playback */}
                              <video
                                ref={el => { if (el) videoRefs.current.set(seg.id, el); }}
                                src={project.library.find(m => m.id === seg.mediaId)?.url}
                                className={seg.colorGrading && !isGradingDefault(seg.colorGrading) ? 'hidden' : 'w-full h-full object-contain pointer-events-none'}
                                preload="auto"
                                playsInline
                                style={seg.colorGrading && !isGradingDefault(seg.colorGrading) ? undefined : {
                                  transform: cssTransform,
                                  transformOrigin: `${transform.pivotX}% ${transform.pivotY}%`,
                                  filter: combineCssFilters(
                                    seg.colorCorrection && !isDefaultCC(seg.colorCorrection)
                                      ? buildCSSFilter(seg.colorCorrection, needsAdvancedCorrection(seg.colorCorrection) ? `cc-filter-${seg.id}` : undefined)
                                      : undefined,
                                    sequenceColorCssFilter
                                  ),
                                }}
                                muted={false}
                              />
                              {/* WebGL grading canvas — shown when color grading is active */}
                              {seg.colorGrading && !isGradingDefault(seg.colorGrading) && (
                                <ColorGradingCanvas
                                  videoElement={videoRefs.current.get(seg.id) || null}
                                  grading={seg.colorGrading}
                                  mattePreviewing={mattePreviewing}
                                  className="w-full h-full object-contain pointer-events-none"
                                  style={{
                                    transform: cssTransform,
                                    transformOrigin: `${transform.pivotX}% ${transform.pivotY}%`,
                                    filter: sequenceColorCssFilter,
                                  }}
                                />
                              )}
                              {/* SVG filter for Phase 1 CC (only when no Phase 2 grading) */}
                              {!(seg.colorGrading && !isGradingDefault(seg.colorGrading)) && seg.colorCorrection && needsAdvancedCorrection(seg.colorCorrection) && (
                                <svg width="0" height="0" style={{ position: 'absolute' }}>
                                  <defs dangerouslySetInnerHTML={{ __html: buildSVGFilterMarkup(seg.colorCorrection, `cc-filter-${seg.id}`) }} />
                                </svg>
                              )}
                            </>
                          )}
                          {/* Dynamic Wash Overlay */}
                          <div
                            ref={el => { if (el) overlayRefs.current.set(seg.id, el); }}
                            className="absolute inset-0 pointer-events-none opacity-0"
                            style={{ backgroundColor: 'white' }}
                          />
                        </div>
                      );
                    })
                    )
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center text-gray-600 text-sm">No Active Clip</div>
                  )}

                  {/* Anti-black bridge — reveals the last good frame while the active
                      clip's video is mid-seek at a cut (above video, below subtitles). */}
                  <canvas
                    ref={bridgeCanvasRef}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                    style={{ display: 'none', zIndex: 95 }}
                  />

                  {/* Preview Cache Overlay — paints cached frames during cached playback ranges
                      (visual-only; sits above video, below subtitles/titles at z 500). */}
                  <canvas
                    ref={previewOverlayCanvasRef}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                    style={{ display: 'none', zIndex: 100 }}
                  />

                  {/* Transition Canvas Overlay — renders complex transitions (wipes, shapes, etc.) */}
                  <canvas
                    ref={transitionCanvasRef}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                    style={{ display: 'none', zIndex: 50 }}
                  />

                  {/* Tracker Overlay — interactive tracker placement & visualization */}
                  {primarySelectedSegment && (primarySelectedSegment.trackers?.length || trackingMode === 'placing-stabilizer' || trackingMode === 'placing-parent') ? (
                    <TrackerOverlay
                      trackers={primarySelectedSegment.trackers || []}
                      trackingData={primarySelectedSegment.trackingData}
                      currentTime={project.currentTime}
                      segmentStartTime={primarySelectedSegment.startTime}
                      segmentTimelineStart={primarySelectedSegment.timelineStart}
                      videoWidth={videoRefs.current.get(primarySelectedSegment.id)?.videoWidth || 1920}
                      videoHeight={videoRefs.current.get(primarySelectedSegment.id)?.videoHeight || 1080}
                      viewportSize={{ width: safeZone.w, height: safeZone.h }}
                      selectedTrackerId={selectedTrackerId}
                      trackingMode={trackingMode}
                      onTrackerClick={setSelectedTrackerId}
                      onTrackerDrag={handleTrackerDrag}
                      onPlaceTracker={handlePlaceTracker}
                      zoom={trackingZoom}
                    />
                  ) : null}
                  {maskDraftPoints.length > 0 && (
                    <svg className="absolute inset-0 pointer-events-none" style={{ zIndex: 90, overflow: 'visible' }} viewBox={`0 0 ${safeZone.w} ${safeZone.h}`}>
                      <g>
                        <polyline points={maskDraftPoints.map(v => `${(v.x / 100) * safeZone.w},${(v.y / 100) * safeZone.h}`).join(' ')} fill="none" stroke="#facc15" strokeWidth="2" />
                        {maskDraftPoints.length >= 3 && (
                          <line
                            x1={(maskDraftPoints[maskDraftPoints.length - 1].x / 100) * safeZone.w}
                            y1={(maskDraftPoints[maskDraftPoints.length - 1].y / 100) * safeZone.h}
                            x2={(maskDraftPoints[0].x / 100) * safeZone.w}
                            y2={(maskDraftPoints[0].y / 100) * safeZone.h}
                            stroke="#facc15"
                            strokeWidth="1"
                            strokeDasharray="4 4"
                          />
                        )}
                        {maskDraftPoints.map((v, i) => (
                          <circle key={v.id} cx={(v.x / 100) * safeZone.w} cy={(v.y / 100) * safeZone.h} r={i === 0 ? 7 : 5} fill={i === 0 ? '#facc15' : '#fde68a'} stroke="#020617" strokeWidth="2" />
                        ))}
                      </g>
                    </svg>
                  )}
                </div>

                {/* Viewport Aspect Ratio Overlay — moved below to cover full canvas (porthole effect) */}

                {/* Safe zone wrapper — constrains subtitles & titles to aspect ratio */}
                {(() => {
                  // viewportContainerRef is sized to safeZone.w × safeZone.h (locked),
                  // so all overlays inside use x=0, y=0 — no offset needed within the container.
                  const sz = { w: safeZone.w, h: safeZone.h, x: 0, y: 0 };
                  return [
                    <div key="safe-zone" ref={safeZoneRef} style={{ position: 'absolute', left: sz.x, top: sz.y, width: sz.w, height: sz.h, pointerEvents: 'none', zIndex: 500 }}>

                      {/* Animated Subtitle Overlay */}
                      {activeSubtitleEvent && project.dialogueLayerVisible && (() => {
                        // Scale all px values (font size, borders, padding) so the viewport
                        // preview is proportional to the 1080px canonical reference.
                        // This makes the preview match the export at any window size.
                        const displayScale = sz.h / 1080;
                        const scaledStyles = getSubtitleStyles(displayStyle, displayScale);
                        const subTemplate = activeSubtitleEvent.templateOverride || project.activeSubtitleTemplate;
                        const subAnim = subTemplate?.animation;
                        const subTx = activeSubtitleEvent.translateX || 0;
                        const subTy = activeSubtitleEvent.translateY || 0;
                        // Use pixel-based transform (percentage of crop region) for 1:1 drag mapping
                        const subTransform = (subTx !== 0 || subTy !== 0) ? `translate(${subTx * sz.w / 100}px, ${subTy * sz.h / 100}px)` : undefined;

                        // Find event index for drag
                        const subtitleMedia = activeDialogueSeg
                          ? project.library.find(m => m.id === activeDialogueSeg.mediaId)
                          : currentTopMedia;
                        const subEvtIndex = subtitleMedia?.analysis?.events.indexOf(activeSubtitleEvent) ?? -1;

                        const handleSubtitleMouseDown = (e: React.MouseEvent) => {
                          e.stopPropagation();
                          if (!subtitleMedia || subEvtIndex < 0) return;
                          // Select this subtitle so Properties Panel shows it
                          setSelectedSegmentIds([]);
                          setSelectedTransition(null);
                          setIsTitleSelected(false);
                          setSelectedDialogues([{ mediaId: subtitleMedia.id, index: subEvtIndex }]);
                          setTransformTarget(`subtitle_${subtitleMedia.id}_${subEvtIndex}`);
                          pushUndo({ type: 'dialogueEvent', mediaId: subtitleMedia.id, index: subEvtIndex, event: { ...activeSubtitleEvent } });
                          const subTime = getSubtitleGizmoTime(subtitleMedia.id, activeSubtitleEvent);
                          const startTransform = getInterpolatedTransform(activeSubtitleEvent.keyframes, subTime);
                          setSubtitleDragState({
                            mediaId: subtitleMedia.id, index: subEvtIndex,
                            startX: e.clientX, startY: e.clientY,
                            origTx: startTransform.translateX,
                            origTy: startTransform.translateY,
                          });
                        };

                        // Viewport click handler for selecting segments
                        const handleViewportMouseDown = (e: React.MouseEvent) => {
                          // Only handle if left click and not dragging subtitle/title
                          if (e.button !== 0 || subtitleDragState || titleDragState) return;
                          if (clipTransformLocked || selectedMaskId || selectedMaskVertexIds.length > 0) return;

                          // If clicking on subtitle/title, their handlers stopPropagation, so we only get here if clicking "background" video
                          if (activeSegments.length > 0) {
                            const topSeg = activeSegments[activeSegments.length - 1];
                            if (!selectedSegmentIds.includes(topSeg.id)) {
                              handleSegmentSelect({ metaKey: e.metaKey || e.ctrlKey, shiftKey: e.shiftKey } as any, topSeg.id);
                            }
                          }
                        };

                        // Attach this handler to the safe zone container
                        // We need to attach it to the parent or ensuring the parent has it

                        const subtitleSourceTime = activeDialogueSeg
                          ? activeDialogueSeg.startTime + (project.currentTime - activeDialogueSeg.timelineStart)
                          : activeSubtitleEvent.startTime;
                        const subtitleFadeOpacity = getDialogueFadeOpacity(activeSubtitleEvent, subtitleSourceTime);

                        // Apply keyframe-based transforms on top of drag offset
                        let subKfTransform = '';
                        let subPivotX = 50;
                        let subPivotY = 50;
                        if (activeSubtitleEvent.keyframes && activeSubtitleEvent.keyframes.length > 0) {
                          const subTime = subtitleSourceTime - activeSubtitleEvent.startTime;
                          const kfTransform = getInterpolatedTransform(activeSubtitleEvent.keyframes, subTime);
                          const kfParts: string[] = [];
                          if (kfTransform.translateX !== 0 || kfTransform.translateY !== 0) {
                            kfParts.push(`translate(${kfTransform.translateX * sz.w / 100}px, ${kfTransform.translateY * sz.h / 100}px)`);
                          }
                          if (kfTransform.scale !== 1) kfParts.push(`scale(${kfTransform.scale})`);
                          if (kfTransform.rotation !== 0) kfParts.push(`rotate(${kfTransform.rotation}deg)`);
                          subKfTransform = kfParts.join(' ');
                          subPivotX = kfTransform.pivotX;
                          subPivotY = kfTransform.pivotY;
                        }

                        const fullSubTransform = [subTransform, subKfTransform].filter(Boolean).join(' ') || undefined;

                        // Compute pivot-aware transform-origin for rotation/scale
                        let subPivotOrigin: string | undefined;
                        if (activeSubtitleEvent.pivotKeyframes && activeSubtitleEvent.pivotKeyframes.length > 0) {
                          const sourceTimePivot = activeDialogueSeg ? activeDialogueSeg.startTime + (project.currentTime - activeDialogueSeg.timelineStart) : 0;
                          const subTimePivot = sourceTimePivot - activeSubtitleEvent.startTime;
                          const pivot = getInterpolatedPivot(activeSubtitleEvent.pivotKeyframes, subTimePivot);
                          if (pivot && safeZoneRef.current && subtitleGizmoRef.current) {
                            const safeRect = safeZoneRef.current.getBoundingClientRect();
                            const elemRect = subtitleGizmoRef.current.getBoundingClientRect();
                            const pivPxX = (pivot.x / 100) * safeRect.width;
                            const pivPxY = (pivot.y / 100) * safeRect.height;
                            subPivotOrigin = `${pivPxX - (elemRect.left - safeRect.left)}px ${pivPxY - (elemRect.top - safeRect.top)}px`;
                          }
                        }

                        const containerStyle = {
                          ...scaledStyles.container,
                          transform: fullSubTransform,
                          transformOrigin: subPivotOrigin ?? `${subPivotX}% ${subPivotY}%`,
                          pointerEvents: 'auto' as const,
                          cursor: subtitleDragState ? 'grabbing' : 'grab',
                          opacity: subtitleFadeOpacity,
                        };
                        const hyperframesOverlayStyle: React.CSSProperties = {
                          zIndex: 9999,
                          transform: fullSubTransform,
                          transformOrigin: subPivotOrigin ?? `${subPivotX}% ${subPivotY}%`,
                          pointerEvents: 'auto',
                          cursor: subtitleDragState ? 'grabbing' : 'grab',
                          opacity: subtitleFadeOpacity,
                        };

                        // Resolve keyword animation cascade
                        const kwAnim = activeSubtitleEvent.keywordAnimation || subTemplate?.keywordAnimation || project.activeKeywordAnimation || null;
                        const subtitleRenderKey = `${activeSubtitleEvent.startTime.toFixed(3)}_${activeSubtitleEvent.endTime.toFixed(3)}_${activeSubtitleEvent.details}`;

                        // ── Hyperframes caption branch ────────────────────
                        if (subTemplate?.hyperframes) {
                          const hfSourceTime = activeDialogueSeg
                            ? activeDialogueSeg.startTime + (project.currentTime - activeDialogueSeg.timelineStart)
                            : 0;
                          // DSL takes precedence over URL-based compositions
                          if (subTemplate.hyperframes.dsl) {
                            return (
                              <HyperframesDSLOverlay
                                key={`hfdsl_${subtitleRenderKey}`}
                                dsl={subTemplate.hyperframes.dsl}
                                text={activeSubtitleEvent.details}
                                sourceTime={hfSourceTime}
                                eventStartTime={activeSubtitleEvent.startTime}
                                eventEndTime={activeSubtitleEvent.endTime}
                                wordTimings={activeSubtitleEvent.wordTimings}
                                isPlaying={project.isPlaying}
                                containerWidth={sz.w}
                                containerHeight={sz.h}
                                keyframes={activeSubtitleEvent.keyframes}
                                channelTime={Math.max(0, hfSourceTime - activeSubtitleEvent.startTime)}
                                onMouseDown={handleSubtitleMouseDown}
                                divRef={subtitleGizmoRef}
                                style={hyperframesOverlayStyle}
                              />
                            );
                          }
                          return (
                            <HyperframesCaptionOverlay
                              key={`hf_${subtitleRenderKey}`}
                              config={subTemplate.hyperframes}
                              text={activeSubtitleEvent.details}
                              sourceTime={hfSourceTime}
                              eventStartTime={activeSubtitleEvent.startTime}
                              eventEndTime={activeSubtitleEvent.endTime}
                              wordTimings={activeSubtitleEvent.wordTimings}
                              isPlaying={project.isPlaying}
                              containerWidth={sz.w}
                              containerHeight={sz.h}
                              onMouseDown={handleSubtitleMouseDown}
                              divRef={subtitleGizmoRef}
                              style={hyperframesOverlayStyle}
                            />
                          );
                        }

                        if (subAnim && subAnim.effects.length > 0) {
                          const sourceTime = activeDialogueSeg ? activeDialogueSeg.startTime + (project.currentTime - activeDialogueSeg.timelineStart) : 0;
                          const localFrame = Math.round((sourceTime - activeSubtitleEvent.startTime) * REMOTION_FPS);
                          const { fontSize: _tfs, ...tplStyleNoSize } = subTemplate?.style || {};
                          const mergedStyle = subTemplate ? { ...tplStyleNoSize, ...scaledStyles.text } : scaledStyles.text;
                          return (
                            <div key={`anim_${subtitleRenderKey}`} ref={subtitleGizmoRef} style={containerStyle} onMouseDown={handleSubtitleMouseDown}>
                              <div style={{ display: 'grid' }}>
                                {scaledStyles.blendLayers.map((layerStyle, i) => (
                                  <AnimatedText
                                    key={`blend-${i}`}
                                    text={activeSubtitleEvent.details}
                                    animation={subAnim}
                                    style={layerStyle}
                                    frame={localFrame}
                                    fps={REMOTION_FPS}
                                    wordEmphases={activeSubtitleEvent.wordEmphases}
                                    keywordAnimation={kwAnim || undefined}
                                  />
                                ))}
                                <AnimatedText
                                  text={activeSubtitleEvent.details}
                                  animation={subAnim}
                                  style={{ ...mergedStyle, gridArea: '1 / 1 / 2 / 2' }}
                                  frame={localFrame}
                                  fps={REMOTION_FPS}
                                  wordEmphases={activeSubtitleEvent.wordEmphases}
                                  keywordAnimation={kwAnim || undefined}
                                  onWordClick={handleToggleSubtitleKeyword}
                                  wordHighlightStyle={displayStyle}
                                  sourceTime={sourceTime}
                                  eventStartTime={activeSubtitleEvent.startTime}
                                  eventEndTime={activeSubtitleEvent.endTime}
                                  wordTimings={activeSubtitleEvent.wordTimings}
                                />
                              </div>
                            </div>
                          );
                        }
                        // Fallback: plain text (no template applied)
                        // If word highlight is enabled, use AnimatedText with a no-op animation so it
                        // can measure word positions and render the highlight box.
                        const sourceTimeFb = activeDialogueSeg ? activeDialogueSeg.startTime + (project.currentTime - activeDialogueSeg.timelineStart) : 0;
                        if (displayStyle.wordHighlightEnabled) {
                          const noOpAnim = { scope: 'word' as const, effects: [], duration: 0, stagger: 0 };
                          return (
                            <div key={`plain_hl_${subtitleRenderKey}`} ref={subtitleGizmoRef} style={containerStyle} onMouseDown={handleSubtitleMouseDown}>
                              <AnimatedText
                                text={activeSubtitleEvent.details}
                                animation={noOpAnim}
                                style={scaledStyles.text}
                                frame={0}
                                fps={REMOTION_FPS}
                                wordEmphases={activeSubtitleEvent.wordEmphases}
                                onWordClick={handleToggleSubtitleKeyword}
                                wordHighlightStyle={displayStyle}
                                sourceTime={sourceTimeFb}
                                eventStartTime={activeSubtitleEvent.startTime}
                                eventEndTime={activeSubtitleEvent.endTime}
                                wordTimings={activeSubtitleEvent.wordTimings}
                              />
                            </div>
                          );
                        }
                        // Extract gradient for per-word application (can't use backgroundClip on box element)
                        const textGradientVal = (scaledStyles.text as any)['--text-gradient'] as string | undefined;
                        const gradientFill: React.CSSProperties = textGradientVal ? {
                          backgroundImage: textGradientVal,
                          WebkitBackgroundClip: 'text',
                          backgroundClip: 'text',
                          WebkitTextFillColor: 'transparent',
                          color: 'transparent',
                        } as React.CSSProperties : {};
                        return (
                          <div key={`plain_${subtitleRenderKey}`} ref={subtitleGizmoRef} style={containerStyle} onMouseDown={handleSubtitleMouseDown}>
                            <div style={{ display: 'grid' }}>
                              {scaledStyles.blendLayers.map((layerStyle, i) => (
                                <div key={`blend-${i}`} style={layerStyle}>
                                  {activeSubtitleEvent.details.split(/(\s+)/).map((token, k) => (
                                    <span key={k}>{token}</span>
                                  ))}
                                </div>
                              ))}
                              <div style={{ ...scaledStyles.text, gridArea: '1 / 1 / 2 / 2' }}>
                                {activeSubtitleEvent.details.split(/(\s+)/).map((token, i) => {
                                  if (/^\s+$/.test(token)) return <span key={i}>{token}</span>;
                                  const wordIdx = activeSubtitleEvent.details.split(/(\s+)/)
                                    .slice(0, i).filter(t => !/^\s+$/.test(t)).length;
                                  const kw = activeSubtitleEvent.wordEmphases?.find(k => k.wordIndex === wordIdx && k.enabled);
                                  return (
                                    <span key={i}
                                      onClick={(e) => { e.stopPropagation(); handleToggleSubtitleKeyword(wordIdx, token); }}
                                      style={{
                                        cursor: 'pointer',
                                        color: kw ? (kw.color || '#FFD700') : undefined,
                                        textDecoration: kw ? 'underline' : undefined,
                                        textDecorationColor: kw ? 'rgba(255,215,0,0.4)' : undefined,
                                        ...(!kw ? gradientFill : {}),
                                      }}
                                    >{token}</span>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Animated Title Layer Overlay */}
                      {project.titleLayer && project.titlesLayerVisible && project.currentTime >= project.titleLayer.startTime && project.currentTime <= project.titleLayer.endTime && (() => {
                        const t = project.currentTime - project.titleLayer.startTime;
                        const duration = project.titleLayer.endTime - project.titleLayer.startTime;

                        // Calculate opacity for fade in/out
                        let fadeOpacity = 1;
                        if (t < project.titleLayer.fadeInDuration) {
                          fadeOpacity = t / project.titleLayer.fadeInDuration;
                        } else if (t > duration - project.titleLayer.fadeOutDuration) {
                          fadeOpacity = (duration - t) / project.titleLayer.fadeOutDuration;
                        }

                        const titleStyle = project.titleLayer.style || project.titleStyle;
                        const computedStyles = getTitleStyles(titleStyle, fadeOpacity, sz.h / 1080);

                        // Apply transforms if keyframes exist — use pixel values for crop-region-relative positioning
                        let transform = { translateX: 0, translateY: 0, scale: 1, rotation: 0, pivotX: 50, pivotY: 50 };
                        if (project.titleLayer.keyframes && project.titleLayer.keyframes.length > 0) {
                          transform = getCombinedTransform(project.titleLayer.keyframes, t, project.currentTime);
                        }
                        const titleTransformParts: string[] = [];
                        if (transform.translateX !== 0 || transform.translateY !== 0) {
                          titleTransformParts.push(`translate(${transform.translateX * sz.w / 100}px, ${transform.translateY * sz.h / 100}px)`);
                        }
                        if (transform.scale !== 1) titleTransformParts.push(`scale(${transform.scale})`);
                        if (transform.rotation !== 0) titleTransformParts.push(`rotate(${transform.rotation}deg)`);
                        const cssTransform = titleTransformParts.length > 0 ? titleTransformParts.join(' ') : 'none';

                        // Drag handler for title movement
                        const handleTitleMouseDown = (e: React.MouseEvent) => {
                          e.stopPropagation();
                          setTitleDragState({
                            startX: e.clientX, startY: e.clientY,
                            origTx: transform.translateX, origTy: transform.translateY,
                          });
                        };

                        // Compute pivot-aware transform-origin for title
                        let titlePivotOrigin = 'center center';
                        if (project.titleLayer.pivotKeyframes && project.titleLayer.pivotKeyframes.length > 0) {
                          const titlePivot = getInterpolatedPivot(project.titleLayer.pivotKeyframes, t);
                          if (titlePivot && safeZoneRef.current && titleGizmoRef.current) {
                            const safeRect = safeZoneRef.current.getBoundingClientRect();
                            const titleRect = titleGizmoRef.current.getBoundingClientRect();
                            const pivPxX = (titlePivot.x / 100) * safeRect.width;
                            const pivPxY = (titlePivot.y / 100) * safeRect.height;
                            titlePivotOrigin = `${pivPxX - (titleRect.left - safeRect.left)}px ${pivPxY - (titleRect.top - safeRect.top)}px`;
                          }
                        }

                        const titleContainerStyle = {
                          ...computedStyles.container,
                          transform: cssTransform,
                          transformOrigin: titlePivotOrigin !== 'center center' ? titlePivotOrigin : `${transform.pivotX}% ${transform.pivotY}%`,
                          pointerEvents: 'auto' as const,
                          cursor: titleDragState ? 'grabbing' : 'grab',
                        };

                        // Use AnimatedText if the title has an animation with effects
                        const titleAnim = project.titleLayer.animation ?? project.activeTitleTemplate?.animation;
                        if (titleAnim && titleAnim.effects.length > 0) {
                          const localFrame = Math.round(t * REMOTION_FPS);
                          return (
                            <div ref={titleGizmoRef} style={titleContainerStyle} onMouseDown={handleTitleMouseDown}>
                              <div style={{ display: 'grid' }}>
                                {computedStyles.blendLayers?.map((layerStyle, i) => (
                                  <AnimatedText
                                    key={`blend-title-${i}`}
                                    text={project.titleLayer!.text}
                                    animation={titleAnim}
                                    style={layerStyle}
                                    frame={localFrame}
                                    fps={REMOTION_FPS}
                                  />
                                ))}
                                <AnimatedText
                                  text={project.titleLayer.text}
                                  animation={titleAnim}
                                  style={{ ...computedStyles.text, gridArea: '1 / 1 / 2 / 2' }}
                                  frame={localFrame}
                                  fps={REMOTION_FPS}
                                />
                              </div>
                            </div>
                          );
                        }

                        // Fallback: plain text (no animation set)
                        const titleGradientVal = (computedStyles.text as any)['--text-gradient'] as string | undefined;
                        const titleGradientFill: React.CSSProperties = titleGradientVal ? {
                          backgroundImage: titleGradientVal,
                          WebkitBackgroundClip: 'text',
                          backgroundClip: 'text',
                          WebkitTextFillColor: 'transparent',
                          color: 'transparent',
                        } as React.CSSProperties : {};
                        return (
                          <div ref={titleGizmoRef} style={titleContainerStyle} onMouseDown={handleTitleMouseDown}>
                            <div style={{ display: 'grid' }}>
                              {computedStyles.blendLayers?.map((layerStyle, i) => (
                                <div key={`blend-title-${i}`} style={layerStyle}>
                                  <span>{project.titleLayer!.text}</span>
                                </div>
                              ))}
                              <div style={{ ...computedStyles.text, gridArea: '1 / 1 / 2 / 2' }}>
                                <span style={titleGradientFill}>{project.titleLayer.text}</span>
                              </div>
                            </div>
                          </div>
                        );
                      })()}


                      {/* Graphic Layers (DSL-driven independent overlays) */}
                      {(project.graphicLayers?.length ?? 0) > 0 && project.graphicLayersVisible !== false && (
                        <GraphicLayerOverlay
                          layers={project.graphicLayers!}
                          mediaTime={project.currentTime}
                          isPlaying={project.isPlaying}
                          containerWidth={sz.w}
                          containerHeight={sz.h}
                          selectedId={selectedGraphicLayerId}
                          onSelect={handleSelectGraphicLayer}
                          onUpdateLayer={(id, patch) => setProject(p => ({
                            ...p,
                            graphicLayers: (p.graphicLayers ?? []).map(g => g.id === id ? { ...g, ...patch } : g),
                          }))}
                        />
                      )}

                      {/* Active template indicator */}
                      {project.activeSubtitleTemplate && (
                        <div style={{
                          position: 'absolute', top: 6, right: 6, zIndex: 10001,
                          background: 'rgba(79,70,229,0.85)', borderRadius: 4,
                          padding: '2px 8px', pointerEvents: 'none',
                          fontSize: 9, color: '#e5e7eb', fontWeight: 600,
                          backdropFilter: 'blur(4px)',
                        }}>
                          FX: {project.activeSubtitleTemplate.name}
                        </div>
                      )}

                      {/* Auto-pivot progress overlay */}
                      {autoPivotProgress && (
                        <div style={{
                          position: 'absolute', inset: 0, zIndex: 10002,
                          background: 'rgba(0,0,0,0.7)', display: 'flex',
                          flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                          pointerEvents: 'auto',
                        }}>
                          <div style={{ color: '#fff', fontSize: 14, marginBottom: 12 }}>
                            {autoPivotProgress.label}
                          </div>
                          <div style={{ width: 200, height: 4, background: '#333', borderRadius: 2 }}>
                            <div style={{
                              width: `${Math.round(autoPivotProgress.progress * 100)}%`,
                              height: '100%', background: '#06b6d4', borderRadius: 2,
                              transition: 'width 0.3s ease',
                            }} />
                          </div>
                        </div>
                      )}

                    </div>,

                    /* Viewport Gizmo Overlay — rendered outside safe zone so it's above all masks */
                    (() => {
                        const gizmoTarget = getGizmoTarget();
                        if (!gizmoTarget.type || activeRightTab === 'tracking' || !showGizmos) return null;

                        let gizmoTransform = { translateX: 0, translateY: 0, scale: 1, rotation: 0, pivotX: 50, pivotY: 50 };
                        let elemBounds = { width: sz.w, height: sz.h };
                        let elemCenter = { x: sz.w / 2, y: sz.h / 2 };
                        let gizmoCropDims = cropDims;
                        const measuredElementBox = (
                          element: HTMLElement | null,
                          scale = 1,
                        ): { bounds: { width: number; height: number }; center: { x: number; y: number } } | null => {
                          const safeRect = safeZoneRef.current?.getBoundingClientRect();
                          if (!safeRect || !element || safeRect.width <= 1 || safeRect.height <= 1) return null;
                          const rects: DOMRect[] = [];
                          const addRect = (rect: DOMRect | ClientRect | null) => {
                            if (!rect || rect.width <= 1 || rect.height <= 1) return;
                            if (rect.width >= safeRect.width * 0.95 && rect.height >= safeRect.height * 0.95) return;
                            if (rect.right < safeRect.left || rect.left > safeRect.right || rect.bottom < safeRect.top || rect.top > safeRect.bottom) return;
                            rects.push(rect as DOMRect);
                          };

                          addRect(element.getBoundingClientRect());
                          element.querySelectorAll<HTMLElement>('*').forEach(child => {
                            const cs = window.getComputedStyle(child);
                            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.01) return;
                            if (child instanceof HTMLIFrameElement) {
                              const iframeRect = child.getBoundingClientRect();
                              try {
                                const doc = child.contentDocument;
                                const scaleX = iframeRect.width / Math.max(1, child.clientWidth || 1920);
                                const scaleY = iframeRect.height / Math.max(1, child.clientHeight || 1080);
                                doc?.body?.querySelectorAll<HTMLElement>('*').forEach(inner => {
                                  const innerStyle = child.contentWindow?.getComputedStyle(inner);
                                  if (innerStyle?.display === 'none' || innerStyle?.visibility === 'hidden' || parseFloat(innerStyle?.opacity || '1') <= 0.01) return;
                                  const r = inner.getBoundingClientRect();
                                  if (r.width <= 1 || r.height <= 1) return;
                                  if (r.width >= child.clientWidth * 0.9 && r.height >= child.clientHeight * 0.9) return;
                                  addRect(new DOMRect(
                                    iframeRect.left + r.left * scaleX,
                                    iframeRect.top + r.top * scaleY,
                                    r.width * scaleX,
                                    r.height * scaleY,
                                  ));
                                });
                              } catch {
                                addRect(iframeRect);
                              }
                              return;
                            }
                            Array.from(child.getClientRects()).forEach(addRect);
                          });
                          if (rects.length === 0) return null;
                          const left = Math.min(...rects.map(r => r.left));
                          const top = Math.min(...rects.map(r => r.top));
                          const right = Math.max(...rects.map(r => r.right));
                          const bottom = Math.max(...rects.map(r => r.bottom));
                          const rect = { left, top, width: right - left, height: bottom - top };
                          if (rect.width <= 1 || rect.height <= 1) return null;
                          const localX = sz.w / safeRect.width;
                          const localY = sz.h / safeRect.height;
                          const invScale = 1 / Math.max(0.001, Math.abs(scale));
                          const pad = 6;
                          return {
                            bounds: {
                              width: (rect.width * localX + pad * 2) * invScale,
                              height: (rect.height * localY + pad * 2) * invScale,
                            },
                            center: {
                              x: (rect.left - safeRect.left + rect.width / 2) * localX,
                              y: (rect.top - safeRect.top + rect.height / 2) * localY,
                            },
                          };
                        };

                        if (gizmoTarget.type === 'global') {
                          // Global: show gizmo using global keyframes, sized to the active clip.
                          // Use COVER fit (matches the actual rendered video — see fitW/fitH at the
                          // segment render block) so the gizmo wraps the real clip perimeter,
                          // not just the safe-zone-inscribed contain rect.
                          const t = getInterpolatedTransform(globalKeyframes, project.currentTime);
                          gizmoTransform = { ...t, pivotX: t.pivotX ?? 50, pivotY: t.pivotY ?? 50 };
                          const topVisual = activeSegments.filter(s => s.type !== 'audio').slice(-1)[0];
                          if (topVisual) {
                            const vidEl = videoRefs.current.get(topVisual.id);
                            const vw = vidEl?.videoWidth || 1920;
                            const vh = vidEl?.videoHeight || 1080;
                            const videoAR = vw / vh;
                            const safeAR = sz.w / (sz.h || 1);
                            const fitW = videoAR >= safeAR ? sz.h * videoAR : sz.w;
                            const fitH = videoAR >= safeAR ? sz.h : sz.w / videoAR;
                            elemBounds = { width: fitW, height: fitH };
                            elemCenter = {
                              x: sz.w / 2 + t.translateX * fitW / 100,
                              y: sz.h / 2 + t.translateY * fitH / 100,
                            };
                            gizmoCropDims = { width: fitW, height: fitH };
                          }
                        } else if (gizmoTarget.type === 'clip') {
                          const targetSegment = gizmoTarget.segmentId ? project.segments.find(s => s.id === gizmoTarget.segmentId) : primarySelectedSegment;
                          if (!targetSegment) return null;
                          const clipTime = project.currentTime - targetSegment.timelineStart;
                          const t = getCombinedTransform(targetSegment.keyframes, clipTime, project.currentTime);
                          gizmoTransform = { ...t, pivotX: t.pivotX ?? 50, pivotY: t.pivotY ?? 50 };
                          const vidEl = videoRefs.current.get(targetSegment.id);
                          const vw = vidEl?.videoWidth || 1920;
                          const vh = vidEl?.videoHeight || 1080;
                          const videoAR = vw / vh;
                          const safeAR = sz.w / (sz.h || 1);
                          const fitW = videoAR >= safeAR ? sz.h * videoAR : sz.w;
                          const fitH = videoAR >= safeAR ? sz.h : sz.w / videoAR;
                          elemBounds = { width: fitW, height: fitH };
                          elemCenter = {
                            x: sz.w / 2 + t.translateX * fitW / 100,
                            y: sz.h / 2 + t.translateY * fitH / 100,
                          };
                          gizmoCropDims = { width: fitW, height: fitH };
                        } else if (gizmoTarget.type === 'title' && project.titleLayer) {
                          const t2 = project.currentTime - project.titleLayer.startTime;
                          const tTransform = project.titleLayer.keyframes?.length
                            ? getCombinedTransform(project.titleLayer.keyframes, t2, project.currentTime)
                            : { translateX: 0, translateY: 0, scale: 1, rotation: 0, pivotX: 50, pivotY: 50 };
                          gizmoTransform = { ...tTransform, pivotX: tTransform.pivotX ?? 50, pivotY: tTransform.pivotY ?? 50 };
                          elemBounds = { width: sz.w * 0.8, height: 60 };
                          elemCenter = {
                            x: sz.x + sz.w / 2 + tTransform.translateX * sz.w / 100,
                            y: sz.y + sz.h / 2 + tTransform.translateY * sz.h / 100,
                          };
                          const measured = measuredElementBox(titleGizmoRef.current, tTransform.scale);
                          if (measured) {
                            elemBounds = measured.bounds;
                            elemCenter = measured.center;
                          }
                        } else if (gizmoTarget.type === 'subtitle' && activeSubtitleEvent) {
                          const subTxG = activeSubtitleEvent.translateX || 0;
                          const subTyG = activeSubtitleEvent.translateY || 0;
                          let subInterp = { translateX: 0, translateY: 0, scale: 1, rotation: 0, pivotX: 50, pivotY: 50 };
                          if (activeSubtitleEvent.keyframes?.length) {
                            const sTime = gizmoTarget.mediaId
                              ? getSubtitleGizmoTime(gizmoTarget.mediaId, activeSubtitleEvent)
                              : 0;
                            subInterp = getInterpolatedTransform(activeSubtitleEvent.keyframes, sTime);
                          }
                          gizmoTransform = { ...subInterp, pivotX: subInterp.pivotX ?? 50, pivotY: subInterp.pivotY ?? 50 };
                          elemBounds = { width: sz.w * 0.6, height: 40 };
                          elemCenter = {
                            x: sz.x + sz.w / 2 + (subTxG + subInterp.translateX) * sz.w / 100,
                            y: sz.y + sz.h * 0.85 + (subTyG + subInterp.translateY) * sz.h / 100,
                          };
                          const measured = measuredElementBox(subtitleGizmoRef.current, subInterp.scale);
                          if (measured && measured.bounds.width < sz.w * 0.95 && measured.bounds.height < sz.h * 0.95) {
                            elemBounds = measured.bounds;
                            elemCenter = measured.center;
                          }
                        }

                        return (
                          <div key="gizmo-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 9000 }}>
                            <GizmoOverlay
                              targetType={gizmoTarget.type}
                              transform={gizmoTransform}
                              viewportSize={{ width: sz.w, height: sz.h }}
                              cropDims={gizmoCropDims}
                              elementBounds={elemBounds}
                              elementCenter={elemCenter}
                              zoom={canvasZoom * (activeRightTab === 'tracking' ? trackingZoom : 1)}
                              isPlaying={project.isPlaying}
                              onTranslate={handleGizmoTranslate}
                              onScale={handleGizmoScale}
                              onRotate={handleGizmoRotate}
                              onPivotMove={handleGizmoPivotMove}
                              onDragStart={handleGizmoDragStart}
                              onDragEnd={handleGizmoDragEnd}
                            />
                          </div>
                        );
                    })()
                  ];
                })()}

                </div>{/* end safe zone wrapper */}

                {/* Aspect ratio mask — covers full canvas with a porthole over the safe zone.
                    Darkens video that overflows the export crop region. */}
                {viewportSettings.showOverlay && viewportSettings.previewAspectRatio !== 'custom' && (() => {
                  const szLeft = (canvasDims.w - safeZone.w) / 2;
                  const szTop = (canvasDims.h - safeZone.h) / 2;
                  return (
                    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 200 }}>
                      <svg width={canvasDims.w} height={canvasDims.h} style={{ position: 'absolute', top: 0, left: 0 }}>
                        <defs>
                          <mask id="canvas-porthole-mask">
                            <rect x="0" y="0" width={canvasDims.w} height={canvasDims.h} fill="white" />
                            <rect x={szLeft} y={szTop} width={safeZone.w} height={safeZone.h} fill="black" />
                          </mask>
                        </defs>
                        <rect x="0" y="0" width={canvasDims.w} height={canvasDims.h}
                          fill={`rgba(0,0,0,${viewportSettings.overlayOpacity})`} mask="url(#canvas-porthole-mask)" />
                      </svg>
                      <div style={{
                        position: 'absolute', left: szLeft, top: szTop,
                        width: safeZone.w, height: safeZone.h,
                        border: '2px solid rgba(255,255,255,0.8)', boxSizing: 'border-box',
                        boxShadow: '0 0 0 1px rgba(0,0,0,0.5)',
                      }} />
                    </div>
                  );
                })()}

                {viewportEditableMasks.length > 0 && !maskPenActive && (() => {
                  const szLeft = (canvasDims.w - safeZone.w) / 2;
                  const szTop = (canvasDims.h - safeZone.h) / 2;
                  return (
                    <svg
                      className="absolute"
                      style={{
                        left: szLeft,
                        top: szTop,
                        width: safeZone.w,
                        height: safeZone.h,
                        zIndex: 11000,
                        overflow: 'visible',
                        pointerEvents: 'none',
                      }}
                      viewBox={`0 0 ${safeZone.w} ${safeZone.h}`}
                    >
                      {viewportEditableMasks.map(mask => {
                        const seg = project.segments.find(s => s.id === mask.segmentId);
                        const clipTime = seg ? Math.max(0, project.currentTime - seg.timelineStart) : 0;
                        const displayMask = maskValueAtTime(mask, clipTime);
                        const path = maskSvgPath(displayMask, safeZone.w, safeZone.h);
                        const isSelected = selectedMaskId === mask.id;
                        return (
                          <g key={mask.id}>
                            <path
                              d={path}
                              fill="transparent"
                              stroke="transparent"
                              strokeWidth={22}
                              pointerEvents="stroke"
                              style={{ cursor: maskInsertVertexMode ? 'copy' : 'pointer' }}
                              onMouseDown={(e) => handleMaskPathMouseDown(e, mask, displayMask)}
                            />
                            <path
                              d={path}
                              fill={isSelected ? 'rgba(34,211,238,0.14)' : 'rgba(148,163,184,0.06)'}
                              stroke={isSelected ? '#22d3ee' : '#94a3b8'}
                              strokeWidth={isSelected ? 2.5 : 1.5}
                              strokeDasharray={displayMask.feather > 0 ? `${Math.max(4, displayMask.feather / 4)} 4` : undefined}
                              pointerEvents="none"
                            />
                            {displayMask.vertices.map((v, i) => {
                              const isVertexSelected = isSelected && selectedMaskVertexIds.includes(v.id);
                              const cx = (v.x / 100) * safeZone.w;
                              const cy = (v.y / 100) * safeZone.h;
                              const showHandles = isSelected && isVertexSelected;
                              const inCx = ((v.x + (v.handleInX ?? 0)) / 100) * safeZone.w;
                              const inCy = ((v.y + (v.handleInY ?? 0)) / 100) * safeZone.h;
                              const outCx = ((v.x + (v.handleOutX ?? 0)) / 100) * safeZone.w;
                              const outCy = ((v.y + (v.handleOutY ?? 0)) / 100) * safeZone.h;
                              return (
                                <g key={v.id}>
                                  {showHandles && (
                                    <>
                                      <line x1={cx} y1={cy} x2={inCx} y2={inCy} stroke="#facc15" strokeWidth={1.5} strokeDasharray="4 3" pointerEvents="none" />
                                      <line x1={cx} y1={cy} x2={outCx} y2={outCy} stroke="#facc15" strokeWidth={1.5} strokeDasharray="4 3" pointerEvents="none" />
                                      <circle
                                        cx={inCx}
                                        cy={inCy}
                                        r={18}
                                        fill="transparent"
                                        pointerEvents="auto"
                                        style={{ cursor: 'crosshair' }}
                                        onMouseDown={(e) => handleMaskHandleMouseDown(e, mask, v, 'in', clipTime)}
                                      />
                                      <circle
                                        cx={inCx}
                                        cy={inCy}
                                        r={8}
                                        fill="#fef08a"
                                        stroke="#713f12"
                                        strokeWidth={2}
                                        pointerEvents="auto"
                                        style={{ cursor: 'crosshair' }}
                                        onMouseDown={(e) => handleMaskHandleMouseDown(e, mask, v, 'in', clipTime)}
                                      />
                                      <circle
                                        cx={outCx}
                                        cy={outCy}
                                        r={18}
                                        fill="transparent"
                                        pointerEvents="auto"
                                        style={{ cursor: 'crosshair' }}
                                        onMouseDown={(e) => handleMaskHandleMouseDown(e, mask, v, 'out', clipTime)}
                                      />
                                      <circle
                                        cx={outCx}
                                        cy={outCy}
                                        r={8}
                                        fill="#fef08a"
                                        stroke="#713f12"
                                        strokeWidth={2}
                                        pointerEvents="auto"
                                        style={{ cursor: 'crosshair' }}
                                        onMouseDown={(e) => handleMaskHandleMouseDown(e, mask, v, 'out', clipTime)}
                                      />
                                    </>
                                  )}
                                  <circle
                                    cx={cx}
                                    cy={cy}
                                    r={isVertexSelected ? 12 : isSelected ? 10 : 7}
                                    fill={isVertexSelected ? '#facc15' : isSelected ? '#22d3ee' : '#64748b'}
                                    stroke="#020617"
                                    strokeWidth={3}
                                    pointerEvents="auto"
                                    style={{ cursor: 'move' }}
                                    onMouseDown={(e) => handleMaskVertexMouseDown(e, mask, displayMask, v, clipTime)}
                                    onDoubleClick={(e) => handleMaskVertexDoubleClick(e, mask, displayMask)}
                                  />
                                  {isSelected && (
                                    <text
                                      x={cx + 9}
                                      y={cy - 9}
                                      fill={isVertexSelected ? '#fef3c7' : '#e0f2fe'}
                                      fontSize="12"
                                      fontWeight="700"
                                      pointerEvents="none"
                                    >
                                      P{i + 1}
                                    </text>
                                  )}
                                </g>
                              );
                            })}
                          </g>
                        );
                      })}
                    </svg>
                  );
                })()}
                </div>{/* end canvas div */}

                {maskPenActive && (
                  <div
                    className="absolute inset-0 z-[12000]"
                    style={{ cursor: 'crosshair', pointerEvents: 'auto' }}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleViewportMaskPoint(e);
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                  >
                    <div className="absolute left-3 top-3 rounded bg-black/70 border border-yellow-500/50 px-3 py-1.5 text-[11px] font-semibold text-yellow-200 pointer-events-none shadow-lg">
                      Pen Mask: {maskDraftPoints.length} point{maskDraftPoints.length === 1 ? '' : 's'} - click to add, click first point to close
                    </div>
                  </div>
                )}

              </div>
              </div>
            ) : (
              <div ref={viewportContainerRef} className="flex-1 relative overflow-hidden flex items-center justify-center">
                <RemotionPreview
                  width={viewportSize.width || 640}
                  height={viewportSize.height || 360}
                  durationInSeconds={contentDuration || 10}
                  compositionWidth={viewportSettings.previewAspectRatio === '9:16' ? 1080 : 1920}
                  compositionHeight={viewportSettings.previewAspectRatio === '9:16' ? 1920 : 1080}
                  videoProps={{
                    segments: project.segments,
                    events: currentTopMedia?.analysis?.events || [],
                    subtitleStyle: project.subtitleStyle,
                    titleStyle: project.titleStyle,
                    titleLayer: project.titleLayer,
                    activeSubtitleTemplate: project.activeSubtitleTemplate,
                    activeTitleTemplate: project.activeTitleTemplate,
                    activeKeywordAnimation: project.activeKeywordAnimation,
                    fps: REMOTION_FPS,
                  }}
                />
              </div>
            )}

            {/* TRANSPORT CONTROLS */}
            <div className="h-14 border-t border-[#333] bg-[#1e1e1e] flex items-center justify-between px-4 gap-4 z-[1000]">
              {/* Left: Aspect Ratio Controls + Undo/Redo */}
              <div className="flex items-center gap-2">
                {/* Undo/Redo */}
                <button
                  onClick={handleUndo}
                  disabled={undoStack.length === 0}
                  className={`px-2 py-1 text-xs rounded ${undoStack.length > 0 ? 'bg-[#333] text-gray-300 hover:text-white hover:bg-[#444]' : 'bg-[#222] text-gray-600 cursor-not-allowed'}`}
                  title="Undo (Ctrl+Z)"
                >
                  ↩️ Undo
                </button>
                <button
                  onClick={handleRedo}
                  disabled={redoStack.length === 0}
                  className={`px-2 py-1 text-xs rounded ${redoStack.length > 0 ? 'bg-[#333] text-gray-300 hover:text-white hover:bg-[#444]' : 'bg-[#222] text-gray-600 cursor-not-allowed'}`}
                  title="Redo (Ctrl+Y)"
                >
                  ↪️ Redo
                </button>
                <div className="w-px h-6 bg-[#444] mx-1"></div>
                <button
                  onClick={() => setShowGizmos(prev => !prev)}
                  className={`px-2 py-1 text-xs rounded font-medium ${showGizmos ? 'bg-blue-600/40 text-blue-300 border border-blue-500/50' : 'bg-[#333] text-gray-400 border border-[#444] hover:text-white'}`}
                  title="Toggle Transform Gizmos (move/rotate/scale handles)"
                >
                  Gizmos
                </button>
                <button
                  onClick={() => setClipTransformLocked(prev => !prev)}
                  className={`px-2 py-1 text-xs rounded font-medium ${clipTransformLocked ? 'bg-red-600/70 text-white border border-red-400/60' : 'bg-[#333] text-gray-300 border border-[#444] hover:text-white hover:bg-[#444]'}`}
                  title={clipTransformLocked ? 'Clip transform locked: viewport clip selection and dragging are disabled' : 'Lock viewport clip transform so mask edits do not select or drag the video'}
                >
                  {clipTransformLocked ? 'Clip Locked' : 'Lock Clip'}
                </button>
                <button
                  onClick={() => startMaskCurveTool(primarySelectedSegment)}
                  className={`px-2 py-1 text-xs rounded font-medium ${maskPenActive ? 'bg-yellow-600/80 text-white border border-yellow-400/60' : 'bg-[#333] text-cyan-300 border border-[#444] hover:text-white hover:bg-[#444]'}`}
                  title={primarySelectedSegment ? 'Draw a closed curve mask on the selected clip' : 'Select a clip, then draw a closed curve mask'}
                >
                  Pen Mask
                </button>
                <button
                  onClick={() => setViewportSettings(prev => ({ ...prev, showOverlay: !prev.showOverlay }))}
                  className={`px-2 py-1 text-xs rounded ${viewportSettings.showOverlay ? 'bg-blue-600 text-white' : 'bg-[#333] text-gray-400 hover:text-white'}`}
                  title="Toggle aspect ratio overlay"
                >
                  📐 {viewportSettings.previewAspectRatio}
                </button>
                <select
                  value={viewportSettings.previewAspectRatio}
                  onChange={e => setViewportSettings(prev => ({ ...prev, previewAspectRatio: e.target.value as AspectRatioPreset }))}
                  className="bg-[#333] text-xs text-gray-300 border border-[#444] rounded px-2 py-1"
                >
                  <option value="16:9">16:9 Landscape</option>
                  <option value="9:16">9:16 Portrait</option>
                  <option value="1:1">1:1 Square</option>
                  <option value="4:5">4:5 Instagram</option>
                </select>
              </div>

              {/* Center: Playback Controls */}
              <div className="flex items-center gap-4">
                {/* Previous */}
                <div className="flex items-center gap-1">
                  <button onClick={() => jumpClip('prev')} className="p-1 text-gray-400 hover:text-white"><svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" /></svg></button>
                  <button onClick={() => jumpFrame(-1)} className="p-1 text-gray-400 hover:text-white"><svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M11 16.07V7.93l-6 4.14zm5-8.14v8.14l-6-4.14z" /></svg></button>
                </div>

                {/* Play/Stop */}
                <button onClick={handlePlayPause} className="w-10 h-10 rounded-full bg-blue-600 hover:bg-blue-500 flex items-center justify-center shadow-lg transition-transform active:scale-95">
                  {project.isPlaying ?
                    <svg className="w-5 h-5 text-white" fill="currentColor" viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" /></svg> :
                    <svg className="w-5 h-5 text-white pl-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                  }
                </button>

                {/* Next */}
                <div className="flex items-center gap-1">
                  <button onClick={() => jumpFrame(1)} className="p-1 text-gray-400 hover:text-white"><svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M13 7.93v8.14l6-4.14zm-5 8.14V7.93l6 4.14z" /></svg></button>
                  <button onClick={() => jumpClip('next')} className="p-1 text-gray-400 hover:text-white"><svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" /></svg></button>
                </div>
              </div>

              {/* Right: Export, Graph Editor & Remotion Toggle */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setViewportMode(prev => prev === 'standard' ? 'remotion' : 'standard')}
                  className={`px-2 py-1 text-xs rounded ${viewportMode === 'remotion' ? 'bg-purple-600 text-white' : 'bg-[#333] text-gray-400 hover:text-white'}`}
                  title="Toggle Remotion Preview"
                >
                  Remotion
                </button>
                <button
                  onClick={() => setActiveBottomTab(prev => prev === 'graph' ? 'timeline' : 'graph')}
                  className={`px-2 py-1 text-xs rounded ${activeBottomTab === 'graph' ? 'bg-orange-600 text-white' : 'bg-[#333] text-gray-400 hover:text-white'}`}
                  title="Toggle Graph Editor"
                >
                  📈 Graph
                </button>
                <button
                  onClick={() => setShowSettings(true)}
                  className="px-2 py-1 text-xs rounded bg-[#333] text-gray-400 hover:text-white"
                  title="API Key Settings"
                >
                  ⚙️ Settings
                </button>
                <button
                  onClick={() => setShowExportModal(true)}
                  className="px-3 py-1 text-xs rounded bg-green-600 hover:bg-green-500 text-white font-medium"
                >
                  📹 Export
                </button>
              </div>
            </div>
          </div>

          {/* Right Panel Resize Handle */}
          <ResizeHandle direction="horizontal" onResize={handleRightResize} onDoubleClick={() => setRightPanelWidth(320)} />

          {/* Right Panels (Tabs) */}
          <div className="flex-shrink-0 flex flex-col bg-[#1e1e1e]" style={{ width: rightPanelWidth }}>
            <div className="flex-1 flex flex-col min-h-0">
              <div className="flex border-b border-[#333] bg-[#252525]">
                <button onClick={() => setActiveRightTab('transcript')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'transcript' ? 'bg-[#333] text-blue-400 border-b-2 border-blue-400' : 'text-gray-400'}`}>TRANSCRIPT</button>
                <button onClick={() => setActiveRightTab('templates')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'templates' ? 'bg-[#333] text-purple-400 border-b-2 border-purple-400' : 'text-gray-400'}`}>TEMPLATES</button>
                <button onClick={() => setActiveRightTab('transitions')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'transitions' ? 'bg-[#333] text-cyan-400 border-b-2 border-cyan-400' : 'text-gray-400'}`}>TRANS.</button>
                <button onClick={() => setActiveRightTab('channels')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'channels' ? 'bg-[#333] text-amber-400 border-b-2 border-amber-400' : 'text-gray-400'}`}>CH.BOX</button>
                <button onClick={() => setActiveRightTab('tracking')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'tracking' ? 'bg-[#333] text-green-400 border-b-2 border-green-400' : 'text-gray-400'}`}>TRACKING</button>
                <button onClick={() => setActiveRightTab('render')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'render' ? 'bg-[#333] text-orange-400 border-b-2 border-orange-400' : 'text-gray-400'}`}>RENDER</button>
                <button onClick={() => setActiveRightTab('audio')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'audio' ? 'bg-[#333] text-pink-400 border-b-2 border-pink-400' : 'text-gray-400'}`}>AUDIO</button>
                <button onClick={() => setActiveRightTab('publish')} className={`flex-1 py-2 text-[10px] font-bold tracking-tight ${activeRightTab === 'publish' ? 'bg-[#333] text-yellow-400 border-b-2 border-yellow-400' : 'text-gray-400'}`}>PUBLISH</button>
              </div>
              <div className="flex-1 overflow-hidden">
                {activeRightTab === 'templates' && (
                  <TemplateManager
                    currentSubtitleStyle={project.subtitleStyle}
                    activeTemplate={effectiveSubtitleTemplate}
                    dialogueText={selectedDialogueEvent?.details}
                    onApplyScoped={handleApplyTemplateScoped}
                    onApplyGraphicLayer={(dsl, name) => {
                      const manifest = dsl.manifest ?? inferHyperframeTemplateManifest(dsl, 'graphic');
                      const variables = getDefaultTemplateVariables(manifest);
                      const dslWithParams = applyTemplateVariablesToDSL(dsl, manifest, variables);
                      // Convert source video time → timeline time for the selected dialogue event
                      const start = project.currentTime;
                      const fallbackEnd = Math.min(start + 4, timelineViewDuration || start + 4);
                      let layerStart = start;
                      let layerEnd = fallbackEnd;
                      if (selectedDialogueEvent) {
                        const topSeg = activeSegments[activeSegments.length - 1];
                        if (topSeg) {
                          layerStart = topSeg.timelineStart + (selectedDialogueEvent.startTime - topSeg.startTime);
                          layerEnd = topSeg.timelineStart + (selectedDialogueEvent.endTime - topSeg.startTime);
                        }
                      }
                      const newLayer = {
                        id: `gfx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                        name,
                        startTime: layerStart,
                        endTime: layerEnd,
                        fadeInDuration: 0.15,
                        fadeOutDuration: 0.15,
                        dsl: dslWithParams,
                        manifest,
                        variables,
                        visible: true,
                      };
                      setProject(p => ({
                        ...p,
                        graphicLayers: [...(p.graphicLayers ?? []), newLayer],
                        graphicLayersVisible: true,
                      }));
                      handleSelectGraphicLayer(newLayer.id);
                    }}
                    activeKeywordAnimation={isTemplateUnlinked ? (selectedDialogueEvent?.keywordAnimation || project.activeKeywordAnimation) : project.activeKeywordAnimation}
                    onApplyToKeywords={(anim: TextAnimation) => handleUpdateKeywordAnimation({ ...anim, scope: 'word' })}
                    onClearKeywordAnimation={() => handleUpdateKeywordAnimation(null)}
                    onApply={handleUpdateSubtitleTemplate}
                    onClear={() => {
                      if (isTemplateUnlinked) {
                        if (selectedDialogue) {
                          const media = project.library.find(m => m.id === selectedDialogue.mediaId);
                          const current = media?.analysis?.events[selectedDialogue.index];
                          if (current) {
                            pushUndo({ type: 'dialogueEvent', mediaId: selectedDialogue.mediaId, index: selectedDialogue.index, event: { ...current } });
                          }
                        }
                        updateSelectedEvent(evt => {
                          const { templateOverride, ...rest } = evt;
                          return rest;
                        });
                      } else {
                        pushUndo({ type: 'subtitleTemplate', template: project.activeSubtitleTemplate });
                        setProject(p => ({ ...p, activeSubtitleTemplate: null }));
                      }
                    }}
                  />
                )}
                {activeRightTab === 'transitions' && (
                  <TransitionPanel
                    selectedSegment={primarySelectedSegment || null}
                    selectedTransition={selectedTransition}
                    segments={project.segments}
                    onApplyTransition={(segId, side, t) => handleUpdateTransition(segId, side, t)}
                    onRemoveTransition={(segId, side) => handleUpdateTransition(segId, side, undefined)}
                    onSelectTransitionEdge={(segId, side) => setSelectedTransition({ segId, side })}
                  />
                )}
                {activeRightTab === 'transcript' && (() => {
                  const selectedTranscriptSeg = selectedSegmentIds.length === 1
                    ? project.segments.find(s => s.id === selectedSegmentIds[0] && s.type !== 'audio')
                    : null;
                  const transcriptSeg = activeDialogueSeg || selectedTranscriptSeg || null;
                  const transcriptMedia = transcriptSeg
                    ? project.library.find(m => m.id === transcriptSeg.mediaId)
                    : currentTopMedia || project.library.find(m => m.id === selectedMediaId);

                  // Calculate the source time corresponding to the current timeline time for highlighting
                  let sourceTime = project.currentTime;
                  if (transcriptSeg && transcriptSeg.mediaId === transcriptMedia?.id) {
                    sourceTime = transcriptSeg.startTime + (project.currentTime - transcriptSeg.timelineStart);
                  }

                  return (
                    <TranscriptPanel
                      analysis={transcriptMedia?.analysis || null}
                      mediaId={transcriptMedia?.id}
                      currentTime={sourceTime}
                      onSeek={(t) => {
                        if (transcriptMedia) {
                          const segs = project.segments.filter(s => s.mediaId === transcriptMedia.id);
                          if (segs.length > 0) {
                            let target = segs.find(s => t >= s.startTime && t < s.endTime);
                            if (!target) {
                              target = [...segs].sort((a, b) => Math.abs(a.startTime - t) - Math.abs(b.startTime - t))[0];
                            }
                            if (target) {
                              const timelineTime = (t - target.startTime) + target.timelineStart;
                              setProject(p => ({ ...p, currentTime: Math.max(0, timelineTime) }));
                              return;
                            }
                          }
                        }
                        setProject(p => ({ ...p, currentTime: t }));
                      }}
                      onSelect={(idx) => transcriptMedia && handleDialogueSelect(transcriptMedia.id, idx)}
                      selectedIndex={selectedDialogue?.mediaId === transcriptMedia?.id ? selectedDialogue.index : null}
                      removedWords={project.removedWords}
                      onRemoveWords={(words) => handleRemoveTranscriptWords(words)}
                      onRestoreWord={handleRestoreTranscriptWord}
                      transcriptSource={transcriptMedia?.transcriptSource}
                      transcriptionJob={transcriptMedia ? transcriptionJobs.get(transcriptMedia.id) : undefined}
                      onTranscribe={transcriptMedia ? () => handleTranscribeWithAssemblyAI(transcriptMedia.id) : undefined}
                    />
                  );
                })()}
                {activeRightTab === 'tracking' && (
                  <TrackingPanel
                    selectedSegment={primarySelectedSegment}
                    trackingMode={trackingMode}
                    onSetTrackingMode={setTrackingMode}
                    selectedTrackerId={selectedTrackerId}
                    onSelectTracker={setSelectedTrackerId}
                    onUpdateTracker={handleUpdateTracker}
                    onDeleteTracker={handleDeleteTracker}
                    onStartTracking={handleStartTracking}
                    onStopTracking={handleStopTracking}
                    onApplyStabilization={handleApplyStabilization}
                    onApplyToSegment={handleApplyToSegment}
                    onApplyToTitle={handleApplyToTitle}
                    onClearTracking={handleClearTracking}
                    onClearTrackingData={handleClearTrackingData}
                    trackingProgress={trackingProgress}
                    onTrackHeadPivot={handleTrackHeadPivot}
                    pivotTrackingProgress={pivotTrackingProgress}
                    onAutoPivotToHead={handleAutoPivotToHead}
                    autoPivotProgress={autoPivotProgress}
                  />
                )}
                {activeRightTab === 'channels' && (
                  <ChannelBox
                    currentTime={(() => {
                      if (transformTarget === 'global') return project.currentTime;
                      if (transformTarget === 'sequence_color') return project.currentTime;
                      if (transformTarget === 'title_layer' && project.titleLayer) return Math.max(0, project.currentTime - project.titleLayer.startTime);
                      if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        if (evt) {
                          return getSubtitleGizmoTime(parsed!.mediaId, evt);
                        }
                      }
                      if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        if (gl) return Math.max(0, project.currentTime - gl.startTime);
                      }
                      const seg = project.segments.find(s => s.id === transformTarget);
                      if (seg) return Math.max(0, project.currentTime - seg.timelineStart);
                      return graphEditorClipTime;
                    })()}
                    keyframes={(() => {
                      if (transformTarget === 'global') return globalKeyframes;
                      if (transformTarget === 'sequence_color') return project.sequenceColorKeyframes || [];
                      if (transformTarget === 'title_layer') return project.titleLayer?.keyframes || [];
                      if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        return parsed ? media?.analysis?.events[parsed.index]?.keyframes || [] : [];
                      }
                      if (transformTarget.startsWith('graphic_')) {
                        return project.graphicLayers?.find(g => g.id === transformTarget.slice(8))?.keyframes || [];
                      }
                      return project.segments.find(s => s.id === transformTarget)?.keyframes || primarySelectedSegment?.keyframes;
                    })()}
                    targetLabel={(() => {
                      if (transformTarget === 'global') return 'Global (Root)';
                      if (transformTarget === 'sequence_color') return 'Sequence Color';
                      if (transformTarget === 'title_layer') return 'Title Layer';
                      if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        return parsed ? `Subtitle #${parsed.index + 1}` : 'Subtitle';
                      }
                      if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        return gl ? `✦ ${gl.name}` : 'Graphic';
                      }
                      const seg = project.segments.find(s => s.id === transformTarget);
                      if (seg) {
                        const media = project.library.find(m => m.id === seg.mediaId);
                        return media?.name?.slice(0, 30) || seg.id.slice(0, 8);
                      }
                      return primarySelectedSegment ? (project.library.find(m => m.id === primarySelectedSegment.mediaId)?.name?.slice(0, 30) || 'Clip') : 'No Target';
                    })()}
                    onUpdateKeyframes={(keyframes) => {
                      if (transformTarget === 'global') {
                        handleUpdateKeyframes('global', keyframes);
                      } else if (transformTarget === 'sequence_color') {
                        handleUpdateSequenceColorKeyframes(keyframes);
                      } else if (transformTarget === 'title_layer') {
                        handleUpdateTitleLayer({ keyframes });
                      } else if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        if (evt && parsed) handleUpdateDialogue(parsed.mediaId, parsed.index, { ...evt, keyframes });
                      } else if (transformTarget.startsWith('graphic_')) {
                        const glId = transformTarget.slice(8);
                        setProject(p => ({ ...p, graphicLayers: (p.graphicLayers ?? []).map(g => g.id === glId ? { ...g, keyframes } : g) }));
                      } else {
                        const segId = transformTarget !== 'global' ? transformTarget : primarySelectedSegment?.id;
                        if (segId) handleUpdateKeyframes(segId, keyframes);
                      }
                    }}
                    onSeek={(time) => {
                      if (transformTarget === 'global') {
                        setProject(p => ({ ...p, currentTime: time }));
                      } else if (transformTarget === 'sequence_color') {
                        setProject(p => ({ ...p, currentTime: time }));
                      } else if (transformTarget === 'title_layer' && project.titleLayer) {
                        setProject(p => ({ ...p, currentTime: (p.titleLayer?.startTime || 0) + time }));
                      } else if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        if (evt && parsed) {
                          const topSeg = project.segments.find(s => project.library.find(lib => lib.id === s.mediaId)?.id === parsed.mediaId);
                          if (topSeg) {
                            const sourceTime = evt.startTime + time;
                            setProject(p => ({ ...p, currentTime: topSeg.timelineStart + (sourceTime - topSeg.startTime) }));
                          }
                        }
                      } else if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        if (gl) setProject(p => ({ ...p, currentTime: gl.startTime + time }));
                      } else if (transformTarget.startsWith('mask_')) {
                        const mask = project.maskLayers?.find(m => m.id === transformTarget.slice(5));
                        const seg = mask ? project.segments.find(s => s.id === mask.segmentId) : undefined;
                        if (seg) setProject(p => ({ ...p, currentTime: seg.timelineStart + time }));
                      } else {
                        const seg = project.segments.find(s => s.id === transformTarget) || primarySelectedSegment;
                        if (seg) setProject(p => ({ ...p, currentTime: seg.timelineStart + time }));
                      }
                    }}
                  />
                )}
                {activeRightTab === 'render' && (
                  <RenderQueuePanel />
                )}
                {activeRightTab === 'audio' && (
                  <AudioMixerPanel
                    audioMixer={project.audioMixer || createDefaultAudioMixer()}
                    onUpdate={(mixer: AudioMixerState) => setProject(p => ({ ...p, audioMixer: mixer }))}
                    segments={project.segments}
                    isPlaying={project.isPlaying}
                    analyserNode={audioAnalyserNode}
                  />
                )}
                {activeRightTab === 'publish' && (
                  <div className="h-full overflow-y-auto p-3 space-y-3">
                    <PublishPanel
                      socialPackage={exportedShortPublishInfo?.socialPackage}
                      title="Publish Info"
                      shortTitle={exportedShortPublishInfo?.shortTitle}
                      keyPrefix="editor"
                      isGenerating={isRegeneratingPublishSocial}
                      emptyMessage="Export a short with a generated social package to see publish info here."
                      onRegenerate={exportedShortPublishInfo?.shortId ? async () => {
                        try {
                          setIsRegeneratingPublishSocial(true);
                          const all = await contentDB.getAllShorts();
                          const target = all.find(s => s.id === exportedShortPublishInfo.shortId);
                          if (!target) {
                            console.warn('[PUBLISH] Source short not found in DB:', exportedShortPublishInfo.shortId);
                            return;
                          }
                          const result = await generateSocialPackages([target]);
                          if (result.success && result.shorts && result.shorts[0]?.socialPackage) {
                            setExportedShortPublishInfo(info => info ? ({
                              ...info,
                              socialPackage: result.shorts![0].socialPackage,
                            }) : info);
                          } else if (result.error) {
                            console.error('[PUBLISH] Regeneration failed:', result.error);
                            alert('Failed to regenerate social package: ' + result.error);
                          }
                        } catch (e) {
                          console.error('[PUBLISH] Regeneration error:', e);
                          alert('Failed to regenerate social package: ' + (e instanceof Error ? e.message : String(e)));
                        } finally {
                          setIsRegeneratingPublishSocial(false);
                        }
                      } : undefined}
                    />
                    {exportedShortPublishInfo && (
                      <div className="bg-[#1a1a1a] border border-[#333] rounded-lg p-4">
                        <h4 className="text-sm font-bold text-gray-300 mb-1">External AI (ChatGPT / Claude)</h4>
                        <p className="text-xs text-gray-500 mb-3">
                          Copy the prompt for this clip, paste it into ChatGPT/Claude, then paste the response back here.
                        </p>
                        <div className="space-y-2">
                          <button
                            onClick={handlePublishCopySocialPrompt}
                            disabled={isPublishCopying}
                            className="w-full py-2 bg-[#222] border border-[#444] hover:bg-[#333] hover:border-purple-500 transition-colors disabled:opacity-50 rounded-lg text-sm font-medium"
                          >
                            {isPublishCopying ? 'Building prompt...' : 'Copy Social Package Prompt to Clipboard'}
                          </button>
                          <textarea
                            value={publishExternalSocialJson}
                            onChange={e => setPublishExternalSocialJson(e.target.value)}
                            placeholder="Paste the social packages JSON response here..."
                            className="w-full bg-[#0f0f0f] border border-[#444] rounded-lg px-3 py-2 text-xs font-mono text-purple-400 focus:border-purple-500 outline-none h-24 resize-none"
                          />
                          <button
                            onClick={handlePublishImportSocialJson}
                            disabled={!publishExternalSocialJson.trim()}
                            className="w-full py-2 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 rounded-lg text-sm font-bold"
                          >
                            Import Social Package
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Panel Resize Handle */}
        <ResizeHandle direction="vertical" onResize={handleBottomResize} onDoubleClick={() => setBottomPanelHeight(500)} className="z-20" />

        {/* Timeline/Graph Section */}
        <div className="flex-shrink-0 flex flex-col shadow-[0_-4px_10px_rgba(0,0,0,0.3)] z-10" style={{ height: bottomPanelHeight }}>
          {/* Tab Header */}
          <div className="h-10 bg-[#252525] border-y border-[#333] flex items-center px-4 gap-4">
            <div className="flex gap-1">
              <button
                onClick={() => setActiveBottomTab('timeline')}
                className={`px-3 py-1 text-xs font-bold rounded-t ${activeBottomTab === 'timeline' ? 'bg-[#333] text-blue-400 border-b-2 border-blue-400' : 'text-gray-400 hover:text-white'}`}
              >
                Timeline
              </button>
              <button
                onClick={() => setActiveBottomTab('graph')}
                className={`px-3 py-1 text-xs font-bold rounded-t ${activeBottomTab === 'graph' ? 'bg-[#333] text-orange-400 border-b-2 border-orange-400' : 'text-gray-400 hover:text-white'}`}
              >
                Graph Editor
              </button>
            </div>
            {activeBottomTab === 'timeline' && (
              <>
                {selectedDialogues.length >= 2 && (
                  <button onClick={handleMergeDialogues} className="px-2 py-1 text-xs font-bold bg-purple-600 text-white rounded hover:bg-purple-500">
                    Merge {selectedDialogues.length} Subtitles
                  </button>
                )}
                <div className="flex items-center gap-2 text-xs">
                  <button
                    onClick={handleCacheGraphRange}
                    disabled={previewCacheSummary.status === 'caching'}
                    className="px-2 py-1 rounded bg-[#333] text-emerald-300 hover:bg-[#3a3a3a] disabled:opacity-50"
                    title="Render a short preview cache for the current Graph Editor range."
                  >
                    Cache Range
                  </button>
                  <button
                    onClick={handleCacheAroundCuts}
                    disabled={previewCacheSummary.status === 'caching'}
                    className="px-2 py-1 rounded bg-[#333] text-green-300 hover:bg-[#3a3a3a] disabled:opacity-50"
                    title="Render small preview caches around tight video cuts."
                  >
                    Cache Cuts
                  </button>
                  <button
                    onClick={() => setPreviewAutoCache(v => !v)}
                    className={`px-2 py-1 rounded ${previewAutoCache ? 'bg-emerald-700 text-white' : 'bg-[#333] text-gray-300 hover:bg-[#3a3a3a]'}`}
                    title="Automatically render the current graph preview range after edits settle."
                  >
                    Auto {previewAutoCache ? 'On' : 'Off'}
                  </button>
                  <button
                    onClick={() => setPreviewCacheOverlay(v => !v)}
                    className={`px-2 py-1 rounded ${previewCacheOverlay ? 'bg-sky-700 text-white' : 'bg-[#333] text-gray-300 hover:bg-[#3a3a3a]'}`}
                    title="During playback, paint cached frames over the video on cached ranges (skips live decode at cuts). Visual-only."
                  >
                    Overlay {previewCacheOverlay ? 'On' : 'Off'}
                  </button>
                  <button
                    onClick={handleBufferStreamedMedia}
                    disabled={!!bufferingMedia}
                    className="px-2 py-1 rounded bg-[#333] text-sky-300 hover:bg-[#3a3a3a] disabled:opacity-50"
                    title="Download streamed (STR) clips fully into memory so seeks at cuts are instant (fixes black frames). Uses more RAM."
                  >
                    {bufferingMedia ? `Buffering ${bufferingMedia.done}/${bufferingMedia.total}…` : 'Buffer Clips'}
                  </button>
                  <button
                    onClick={() => setSmoothPlayback(v => !v)}
                    className={`px-2 py-1 rounded font-medium ${smoothPlayback ? 'bg-teal-600 text-white' : 'bg-[#333] text-teal-300 hover:bg-[#3a3a3a]'}`}
                    title="BETA single-source engine: plays a sermon's many cuts using ONE video element that only seeks at gaps — far smoother, native audio. Toggle off to use the classic engine. (Per-clip color/masks/B-roll not yet supported in beta.)"
                  >
                    Smooth {smoothPlayback ? 'On' : 'Off'}
                  </button>
                  <button
                    onClick={handleClearPreviewCache}
                    disabled={previewCacheSummary.status === 'caching'}
                    className="px-2 py-1 rounded bg-[#333] text-gray-400 hover:text-red-300 hover:bg-[#3a3a3a] disabled:opacity-50"
                    title="Clear preview cache frames."
                  >
                    Clear
                  </button>
                  <div className="w-36">
                    <div className="h-1.5 rounded bg-[#111] overflow-hidden border border-[#333]">
                      <div
                        className={`h-full ${previewCacheSummary.status === 'caching' ? 'bg-yellow-400' : previewCacheStale ? 'bg-amber-500' : previewCacheSummary.status === 'ready' ? 'bg-emerald-400' : previewCacheSummary.status === 'error' ? 'bg-red-400' : 'bg-[#444]'}`}
                        style={{ width: `${previewCacheSummary.totalFrames ? Math.min(100, (previewCacheSummary.cachedFrames / previewCacheSummary.totalFrames) * 100) : 0}%` }}
                      />
                    </div>
                    <div className={`mt-0.5 truncate text-[10px] ${previewCacheStale ? 'text-amber-400' : 'text-gray-500'}`}>
                      {previewCacheSummary.status === 'caching'
                        ? `Caching ${previewCacheSummary.cachedFrames}/${previewCacheSummary.totalFrames}`
                        : previewCacheStale
                          ? 'Cache stale — re-cache'
                          : previewCacheSummary.status === 'ready'
                            ? `Cached ${previewCacheSummary.cachedFrames} frames`
                            : previewCacheSummary.status === 'error'
                              ? previewCacheSummary.error || 'Cache error'
                              : `${cutPreviewRanges.length} cut window${cutPreviewRanges.length === 1 ? '' : 's'}`}
                    </div>
                  </div>
                </div>
                {/* AI Cost Tracker Badge */}
                <div className="relative ml-auto">
                  <button
                    onClick={() => setShowCostPanel(p => !p)}
                    className={`px-2 py-1 rounded text-xs font-mono font-bold border ${costTotal >= 2 ? 'border-red-500 text-red-400 bg-red-500/10' :
                      costTotal >= 0.50 ? 'border-yellow-500 text-yellow-400 bg-yellow-500/10' :
                        'border-green-600 text-green-400 bg-green-500/10'
                      }`}
                    title="AI cost this session (estimated)"
                  >
                    ${costTotal.toFixed(4)}
                  </button>
                  {showCostPanel && (
                    <div className="absolute bottom-full right-0 mb-1 w-80 max-h-64 overflow-y-auto bg-[#1a1a1a] border border-[#444] rounded-lg shadow-xl z-50 text-xs">
                      <div className="sticky top-0 bg-[#1a1a1a] p-2 border-b border-[#333] flex items-center justify-between">
                        <span className="font-bold text-white">AI Cost Log</span>
                        <button onClick={() => { clearSession().then(() => { setCostTotal(0); setCostLog([]); }); }} className="text-gray-400 hover:text-red-400 text-[10px]">Clear</button>
                      </div>
                      {costLog.length === 0 ? (
                        <div className="p-3 text-gray-500 text-center">No AI calls yet</div>
                      ) : (
                        <div className="divide-y divide-[#333]">
                          {[...costLog].reverse().map(e => (
                            <div key={e.id} className="px-2 py-1.5 flex items-center gap-2">
                              <div className="flex-1 min-w-0">
                                <div className="font-bold text-white truncate">{e.operation}</div>
                                <div className="text-gray-500">
                                  {e.model} &middot; {e.usageDescription || `${e.inputTokens.toLocaleString()} in / ${e.outputTokens.toLocaleString()} out`}
                                </div>
                                {e.providerDashboardUrl && (
                                  <a href={e.providerDashboardUrl} target="_blank" rel="noreferrer" className="text-[10px] text-indigo-300 hover:text-indigo-200">
                                    Balance dashboard
                                  </a>
                                )}
                              </div>
                              <div className="font-mono text-green-400 whitespace-nowrap">${e.estimatedCost.toFixed(4)}</div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="sticky bottom-0 bg-[#1a1a1a] p-2 border-t border-[#333] flex justify-between font-bold">
                        <span className="text-white">Session Total</span>
                        <span className={`font-mono ${costTotal >= 2 ? 'text-red-400' : costTotal >= 0.50 ? 'text-yellow-400' : 'text-green-400'}`}>${costTotal.toFixed(4)}</span>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
            {activeBottomTab === 'graph' && (
              <div className="text-xs text-gray-400">
                Editing:{' '}
                <span className="text-white font-medium">
                  {transformTarget === 'global'
                    ? 'Global Root'
                    : primarySelectedSegment?.description || 'Graph Target'}
                </span>
                {primarySelectedSegment && <span className="ml-4">Keyframes: {primarySelectedSegment.keyframes?.length || 0}</span>}
              </div>
            )}
          </div>

          {/* Content Area */}
          <div className="flex-1 overflow-hidden">
            {activeBottomTab === 'timeline' && (
              <div className="h-full flex flex-col min-h-0">
                <div
                  className="h-4 bg-[#161616] border-b border-[#2a2a2a] flex items-center"
                  title={previewCacheSummary.activeLabel || (previewAutoCache ? 'Auto cache armed' : 'Preview cache')}
                >
                  <div className="w-12 shrink-0 px-1 text-[9px] uppercase tracking-wide text-gray-600">Cache</div>
                  <div className="relative flex-1 h-2 rounded bg-[#0f0f0f] border border-[#333] overflow-hidden">
                    {cutPreviewRanges.map(range => {
                      const status = previewCacheRef.current.getRangeStatus(range, previewCacheSignature);
                      const left = timelineViewDuration > 0 ? (range.start / timelineViewDuration) * 100 : 0;
                      const width = timelineViewDuration > 0 ? Math.max(0.5, ((range.end - range.start) / timelineViewDuration) * 100) : 0;
                      return (
                        <button
                          key={range.id}
                          onClick={() => setProject(p => ({ ...p, currentTime: range.start }))}
                          title={`${range.label} - ${status === 'ready' ? 'cached' : status === 'partial' ? 'partly cached' : 'not cached'}`}
                          className={`absolute top-0 h-full ${status === 'ready' ? 'bg-emerald-400' : status === 'partial' || previewCacheSummary.status === 'caching' ? 'bg-yellow-400' : 'bg-[#444] hover:bg-[#666]'}`}
                          style={{ left: `${left}%`, width: `${width}%` }}
                        />
                      );
                    })}
                    {cutPreviewRanges.length === 0 && (
                      <div className="absolute inset-0 flex items-center justify-center text-[9px] text-gray-600">
                        No tight cut cache windows
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 flex items-center gap-2 px-2 text-[9px] text-gray-500">
                    <span className="flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-sm bg-emerald-400" />Cached</span>
                    <span className="flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-sm bg-yellow-400" />Caching</span>
                    {previewCacheStale && <span className="flex items-center gap-1 text-amber-400"><span className="inline-block w-2 h-2 rounded-sm bg-amber-500" />Stale</span>}
                    <span className="flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-sm bg-[#444]" />Empty</span>
                  </div>
                </div>
                <div className="flex-1 min-h-0">
                  <Timeline
                    duration={timelineViewDuration}
                    currentTime={project.currentTime}
                    segments={project.segments}
                    analyses={Object.fromEntries(project.library.map(m => [m.id, m.analysis]))}
                    rippleMode={rippleMode}
                    snappingEnabled={snappingEnabled}
                    selectedSegmentIds={selectedSegmentIds}
                    onSeek={t => setProject(p => ({ ...p, currentTime: t }))}
                    onSegmentSelect={handleSegmentSelect}
                    onSplit={handleSplit}
                    onUpdateSegments={handleUpdateSegments}
                    onDeleteSegment={id => performDelete([id], rippleMode)}
                    onToggleRipple={() => setRippleMode(!rippleMode)}
                    onToggleSnapping={() => setSnappingEnabled(!snappingEnabled)}
                    onEditTransition={handleTransitionSelect}
                    onDialogueSelect={handleDialogueSelect}
                    selectedDialogues={selectedDialogues}
                    onUpdateDialogue={handleUpdateDialogue}
                    onDeleteDialogue={handleDeleteDialogue}
                    onDialogueDragStart={(mediaId, index, originalEvent) => {
                      pushUndo({ type: 'dialogueEvent', mediaId, index, event: { ...originalEvent } });
                    }}
                    titleLayer={project.titleLayer}
                    onTitleSelect={handleTitleSelect}
                    onUpdateTitle={handleUpdateTitleLayer}
                    dialogueLayerVisible={project.dialogueLayerVisible}
                    titlesLayerVisible={project.titlesLayerVisible}
                    onToggleDialogueVisible={() => setProject(p => ({ ...p, dialogueLayerVisible: !p.dialogueLayerVisible }))}
                    onToggleTitlesVisible={() => setProject(p => ({ ...p, titlesLayerVisible: !p.titlesLayerVisible }))}
                    onInsertBlank={handleInsertBlank}
                    zoom={timelineZoom}
                    onZoomChange={safeSetTimelineZoom}
                    mediaFiles={mediaFilesMap}
                    mediaAudioInfo={mediaAudioInfoMap}
                    onUnlinkAudio={handleUnlinkAudio}
                    onRelinkAudio={handleRelinkAudio}
                    onDeleteTrack={handleDeleteTrack}
                    onSwapTracks={handleSwapTracks}
                    onSwapAudioTracks={handleSwapAudioTracks}
                    onMoveVideoTrack={handleMoveVideoTrack}
                    onMoveAudioTrack={handleMoveAudioTrack}
                    onSegmentDragStart={() => {
                      // Push a single undo snapshot when a clip drag begins.
                      // The mousemove handler updates segments many times during the drag,
                      // so we deliberately do not push undo inside handleUpdateSegments.
                      pushUndo({ type: 'segments', segments: project.segments.map(s => ({ ...s })) });
                    }}
                    selectedInsertTrack={selectedInsertTrack}
                    onSelectInsertTrack={(id) => setSelectedInsertTrack(prev => id === null ? null : (prev === id ? null : id))}
                    graphicLayers={project.graphicLayers ?? []}
                    graphicLayersVisible={project.graphicLayersVisible !== false}
                    selectedGraphicLayerId={selectedGraphicLayerId}
                    onToggleGraphicsVisible={() => setProject(p => ({ ...p, graphicLayersVisible: !(p.graphicLayersVisible !== false) }))}
                    onSelectGraphicLayer={handleSelectGraphicLayer}
                    onUpdateGraphicLayer={(id, patch) => setProject(p => ({
                      ...p,
                      graphicLayers: (p.graphicLayers ?? []).map(g => g.id === id ? { ...g, ...patch } : g),
                    }))}
                    onDeleteGraphicLayer={(id) => {
                      setProject(p => ({ ...p, graphicLayers: (p.graphicLayers ?? []).filter(g => g.id !== id) }));
                      setSelectedGraphicLayerId(null);
                    }}
                    onClearSelection={() => {
                      setSelectedSegmentIds([]);
                      setSelectedGraphicLayerId(null);
                      setSelectedMaskId(null);
                      setSelectedMaskVertexIds([]);
                      setIsTitleSelected(false);
                      setSelectedDialogues([]);
                    }}
                  />
                </div>
              </div>
            )}
            {activeBottomTab === 'graph' && (
              <div className="flex flex-col h-full">
                {/* Transform Target Selector */}
                <div className="flex items-center gap-2 px-3 py-2 bg-[#1e1e1e] border-b border-[#333]">
                  <span className="text-xs text-gray-400">Transform Target:</span>
                  <select
                    value={transformTarget}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTransformTarget(val);
                      if (val.startsWith('graphic_')) {
                        handleSelectGraphicLayer(val.slice(8));
                      } else if (val.startsWith('mask_')) {
                        const maskId = val.slice(5);
                        const mask = project.maskLayers?.find(m => m.id === maskId);
                        setSelectedMaskId(maskId);
                        setSelectedMaskVertexIds([]);
                        if (mask) setSelectedSegmentIds([mask.segmentId]);
                      } else if (val !== 'global' && val !== 'title_layer' && val !== 'sequence_color' && !val.startsWith('subtitle_')) {
                        setSelectedSegmentIds([val]);
                      }
                    }}
                    className="bg-[#333] text-xs text-gray-300 border border-[#444] rounded px-2 py-1"
                  >
                    <option value="global">🌐 Global (Root)</option>
                    <option value="sequence_color">Sequence Color</option>
                    {project.titleLayer && (
                      <option value="title_layer">Title Layer</option>
                    )}
                    {selectedDialogueEvent && selectedDialogue && (
                      <option value={`subtitle_${selectedDialogue.mediaId}_${selectedDialogue.index}`}>
                        💬 Subtitle: {selectedDialogueEvent.details.slice(0, 25)}{selectedDialogueEvent.details.length > 25 ? '…' : ''}
                      </option>
                    )}
                    {(project.graphicLayers ?? []).map(gl => (
                      <option key={gl.id} value={`graphic_${gl.id}`}>
                        ✦ {gl.name.slice(0, 25)}
                      </option>
                    ))}
                    {(project.maskLayers ?? []).map(mask => (
                      <option key={mask.id} value={`mask_${mask.id}`}>
                        Mask: {mask.name}
                      </option>
                    ))}
                    {project.segments
                      .slice()
                      .sort((a, b) => a.timelineStart - b.timelineStart)
                      .map((seg, idx) => (
                        <option key={seg.id} value={seg.id}>
                          {idx + 1} Clip: {project.library.find(m => m.id === seg.mediaId)?.name?.slice(0, 20) || seg.id.slice(0, 8)}
                        </option>
                      ))}
                  </select>
                  {transformTarget === 'global' && (
                    <span className="text-xs text-yellow-400 ml-2">⚡ Affects all clips</span>
                  )}
                  {transformTarget === 'sequence_color' && (
                    <span className="text-xs text-indigo-400 ml-2">Sequence-wide color</span>
                  )}
                  {transformTarget.startsWith('mask_') && (
                    <span className="text-xs text-cyan-400 ml-2">Spline mask channels</span>
                  )}
                  {transformTarget.startsWith('subtitle_') && (
                    <span className="text-xs text-purple-400 ml-2">💬 Subtitle transform</span>
                  )}
                  {transformTarget.startsWith('graphic_') && (
                    <span className="text-xs text-violet-400 ml-2">✦ Graphic layer</span>
                  )}
                </div>
                <div className="flex-1">
                  <GraphEditor
                    visible={true}
                    onClose={() => setActiveBottomTab('timeline')}
                    segment={transformTarget === 'global' || transformTarget === 'sequence_color' || transformTarget === 'title_layer' || transformTarget.startsWith('subtitle_') || transformTarget.startsWith('graphic_') || transformTarget.startsWith('mask_') ? null : project.segments.find(s => s.id === transformTarget) || primarySelectedSegment}
                    segmentDuration={(() => {
                      if (transformTarget === 'global') return contentDuration;
                      if (transformTarget === 'sequence_color') return contentDuration;
                      if (transformTarget === 'title_layer' && project.titleLayer) return project.titleLayer.endTime - project.titleLayer.startTime;
                      if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        if (evt) return evt.endTime - evt.startTime;
                      }
                      if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        if (gl) return gl.endTime - gl.startTime;
                      }
                      if (transformTarget.startsWith('mask_')) {
                        const mask = project.maskLayers?.find(m => m.id === transformTarget.slice(5));
                        const seg = mask ? project.segments.find(s => s.id === mask.segmentId) : undefined;
                        if (seg) return seg.endTime - seg.startTime;
                      }
                      const seg = project.segments.find(s => s.id === transformTarget);
                      if (seg) return seg.endTime - seg.startTime;
                      return graphEditorSegmentDuration;
                    })()}
                    currentTime={(() => {
                      if (transformTarget === 'global') return project.currentTime;
                      if (transformTarget === 'sequence_color') return project.currentTime;
                      if (transformTarget === 'title_layer' && project.titleLayer) return Math.max(0, project.currentTime - project.titleLayer.startTime);
                      if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        if (evt) {
                          return getSubtitleGizmoTime(parsed!.mediaId, evt);
                        }
                      }
                      if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        if (gl) return Math.max(0, project.currentTime - gl.startTime);
                      }
                      if (transformTarget.startsWith('mask_')) {
                        const mask = project.maskLayers?.find(m => m.id === transformTarget.slice(5));
                        const seg = mask ? project.segments.find(s => s.id === mask.segmentId) : undefined;
                        if (seg) return Math.max(0, project.currentTime - seg.timelineStart);
                      }
                      const seg = project.segments.find(s => s.id === transformTarget);
                      if (seg) return Math.max(0, project.currentTime - seg.timelineStart);
                      return graphEditorClipTime;
                    })()}
                    keyframes={(() => {
                      if (transformTarget === 'global') return globalKeyframes;
                      if (transformTarget === 'sequence_color') return project.sequenceColorKeyframes || [];
                      if (transformTarget === 'title_layer') return project.titleLayer?.keyframes || [];
                      if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        return parsed ? media?.analysis?.events[parsed.index]?.keyframes || [] : [];
                      }
                      if (transformTarget.startsWith('graphic_')) {
                        return project.graphicLayers?.find(g => g.id === transformTarget.slice(8))?.keyframes || [];
                      }
                      if (transformTarget.startsWith('mask_')) {
                        return project.maskLayers?.find(m => m.id === transformTarget.slice(5))?.keyframes || [];
                      }
                      return project.segments.find(s => s.id === transformTarget)?.keyframes || primarySelectedSegment?.keyframes;
                    })()}
                    targetLabel={(() => {
                      if (transformTarget === 'global') return 'Global (Root)';
                      if (transformTarget === 'sequence_color') return 'Sequence Color';
                      if (transformTarget === 'title_layer') return 'Title Layer';
                      if (transformTarget.startsWith('subtitle_')) return 'Subtitle';
                      if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        return gl ? `Graphic: ${gl.name}` : 'Graphic';
                      }
                      if (transformTarget.startsWith('mask_')) {
                        const mask = project.maskLayers?.find(m => m.id === transformTarget.slice(5));
                        return mask ? `Mask: ${mask.name}` : 'Mask';
                      }
                      const seg = project.segments.find(s => s.id === transformTarget);
                      return seg ? seg.description : 'Clip';
                    })()}
                    channels={(() => {
                      if (transformTarget === 'sequence_color') return SEQUENCE_COLOR_CHANNELS;
                      if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        const dsl = (evt?.templateOverride || project.activeSubtitleTemplate)?.hyperframes?.dsl;
                        const templateChannels = templateChannelsFromDSL(dsl);
                        return templateChannels.length ? [...BUILTIN_CHANNELS, ...templateChannels] : BUILTIN_CHANNELS;
                      }
                      if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        const templateChannels = templateChannelsFromDSL(gl?.dsl);
                        return templateChannels.length ? [...BUILTIN_CHANNELS, ...templateChannels] : BUILTIN_CHANNELS;
                      }
                      if (transformTarget.startsWith('mask_')) {
                        const mask = project.maskLayers?.find(m => m.id === transformTarget.slice(5));
                        return maskChannelsFor(mask);
                      }
                      return BUILTIN_CHANNELS;
                    })()}
                    isGlobalMode={transformTarget === 'global' || transformTarget === 'sequence_color' || transformTarget === 'title_layer' || transformTarget.startsWith('subtitle_') || transformTarget.startsWith('graphic_') || transformTarget.startsWith('mask_')}
                    onSeek={(time) => {
                      if (transformTarget === 'global') {
                        setProject(p => ({ ...p, currentTime: time }));
                      } else if (transformTarget === 'sequence_color') {
                        setProject(p => ({ ...p, currentTime: time }));
                      } else if (transformTarget === 'title_layer' && project.titleLayer) {
                        setProject(p => ({ ...p, currentTime: (p.titleLayer?.startTime || 0) + time }));
                      } else if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        if (evt && parsed) {
                          const topSeg = project.segments.find(s => project.library.find(lib => lib.id === s.mediaId)?.id === parsed.mediaId);
                          if (topSeg) {
                            const sourceTime = evt.startTime + time;
                            const timelineTime = topSeg.timelineStart + (sourceTime - topSeg.startTime);
                            setProject(p => ({ ...p, currentTime: timelineTime }));
                          }
                        }
                      } else if (transformTarget.startsWith('graphic_')) {
                        const gl = project.graphicLayers?.find(g => g.id === transformTarget.slice(8));
                        if (gl) setProject(p => ({ ...p, currentTime: gl.startTime + time }));
                      } else {
                        const seg = project.segments.find(s => s.id === transformTarget) || primarySelectedSegment;
                        if (seg) {
                          const timelineTime = seg.timelineStart + time;
                          setProject(p => ({ ...p, currentTime: timelineTime }));
                        }
                      }
                    }}
                    onUpdateKeyframes={(keyframes) => {
                      if (transformTarget === 'global') {
                        handleUpdateKeyframes('global', keyframes);
                      } else if (transformTarget === 'sequence_color') {
                        handleUpdateSequenceColorKeyframes(keyframes);
                      } else if (transformTarget === 'title_layer') {
                        handleUpdateTitleLayer({ keyframes });
                      } else if (transformTarget.startsWith('subtitle_')) {
                        const parsed = parseSubtitleTransformTarget(transformTarget);
                        const media = parsed ? project.library.find(m => m.id === parsed.mediaId) : undefined;
                        const evt = parsed ? media?.analysis?.events[parsed.index] : undefined;
                        if (evt && parsed) {
                          handleUpdateDialogue(parsed.mediaId, parsed.index, { ...evt, keyframes });
                        }
                      } else if (transformTarget.startsWith('graphic_')) {
                        const glId = transformTarget.slice(8);
                        setProject(p => ({ ...p, graphicLayers: (p.graphicLayers ?? []).map(g => g.id === glId ? { ...g, keyframes } : g) }));
                      } else if (transformTarget.startsWith('mask_')) {
                        const maskId = transformTarget.slice(5);
                        setProject(p => ({ ...p, maskLayers: (p.maskLayers ?? []).map(m => m.id === maskId ? { ...m, keyframes } : m) }));
                      } else {
                        const segId = transformTarget !== 'global' ? transformTarget : primarySelectedSegment?.id;
                        if (segId) {
                          handleUpdateKeyframes(segId, keyframes);
                        }
                      }
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Settings Modal */}
      <SettingsPanel isOpen={showSettings} onClose={() => setShowSettings(false)} />

      {/* Export Modal */}
      <ExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        onExport={handleAddToRenderQueue}
        duration={contentDuration}
      />

      {showYoutubeModal && (
        <YoutubeImportModal
          onImport={handleYoutubeImport}
          onCancel={() => setShowYoutubeModal(false)}
          status={status}
        />
      )}

      {progressiveCutReview && (() => {
        const cut = progressiveCutReview.cuts[progressiveCutReview.index];
        const approvedCount = progressiveCutReview.approvedIds.length;
        const label = 'Pause Cut Review';
        const startLabel = `${Math.floor(cut.start / 60)}:${(cut.start % 60).toFixed(2).padStart(5, '0')}`;
        const endLabel = `${Math.floor(cut.end / 60)}:${(cut.end % 60).toFixed(2).padStart(5, '0')}`;
        return (
          <div
            data-review-card
            className="fixed z-[700] w-[460px] rounded-xl border border-teal-500/40 bg-[#171717] shadow-2xl"
            style={reviewCardPos
              ? { left: reviewCardPos.x, top: reviewCardPos.y }
              : { left: '50%', bottom: 96, transform: 'translateX(-50%)' }}
          >
            <div
              onPointerDown={startReviewCardDrag}
              className="flex items-center justify-between border-b border-[#333] px-4 py-2 cursor-move select-none"
              title="Drag to move this panel"
            >
              <div>
                <div className="text-sm font-bold text-white flex items-center gap-1.5">
                  <span className="text-gray-600">⠿</span>{label}
                </div>
                <div className="text-[10px] text-gray-500">
                  Cut {progressiveCutReview.index + 1} of {progressiveCutReview.cuts.length} · {approvedCount} approved
                </div>
              </div>
              <button onClick={cancelProgressiveCutReview} className="text-gray-500 hover:text-white text-sm">Cancel</button>
            </div>
            <div className="px-4 py-3 space-y-3">
              <div className="rounded border border-[#333] bg-[#101010] px-3 py-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-gray-400 truncate">{cut.mediaName || cut.mediaId}</span>
                  <span className="font-mono text-teal-300">{(cut.end - cut.start).toFixed(2)}s</span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-gray-300">{startLabel} - {endLabel}</div>
                <div className="mt-2 h-2 rounded bg-[#2a2a2a] overflow-hidden">
                  <div className="h-full bg-teal-500" style={{ width: `${((progressiveCutReview.index + 1) / progressiveCutReview.cuts.length) * 100}%` }} />
                </div>
              </div>
              <p className="text-[10px] leading-snug text-gray-500">
                This cut is applied below and the playhead is parked just before the join — press play to hear it.
                <span className="text-teal-300"> Keep cut</span> leaves it removed; <span className="text-gray-300">Restore gap</span> puts it back. The whole review is one undo.
              </p>
              <div className="flex gap-2">
                <button onClick={() => advanceProgressiveCutReview(false)} className="flex-1 rounded bg-[#333] px-3 py-2 text-xs font-bold text-gray-200 hover:bg-[#444]">
                  Restore gap
                </button>
                <button onClick={() => advanceProgressiveCutReview(true)} className="flex-1 rounded bg-teal-700 px-3 py-2 text-xs font-bold text-white hover:bg-teal-600">
                  Keep cut
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {showFillerModal && fillerDetections.length > 0 && (
        <FillerConfirmModal
          detections={fillerDetections}
          onConfirm={handleConfirmFillerClean}
          onRedetect={handleRedetectFillers}
          onCancel={() => { setShowFillerModal(false); setFillerDetections([]); }}
          hasCachedData={project.library.some(m => (m.fillerDetections?.length ?? 0) > 0)}
        />
      )}
    </div>
  );
}

export default App;
