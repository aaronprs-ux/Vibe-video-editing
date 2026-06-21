import React, { useRef, useState, useEffect, useMemo, useCallback } from 'react';
import { Segment, VideoAnalysis, Transition, TitleLayer, GraphicLayer, REMOTION_FPS } from '../types';
import { getAudioBuffer, getWaveformPeaks } from '../utils/audioAnalysis';
import { getTransitionDef, TRANSITION_CATEGORY_COLORS } from '../utils/transitionCatalog';

interface TimelineProps {
  duration: number;
  currentTime: number;
  segments: Segment[];
  analyses: Record<string, VideoAnalysis | null>;
  rippleMode: boolean;
  snappingEnabled: boolean;
  selectedSegmentIds: string[];
  titleLayer?: TitleLayer | null; // Optional title layer
  onSeek: (time: number) => void;
  onSegmentSelect: (segment: Segment, isMulti: boolean) => void;
  onSplit: (time: number) => void;
  onUpdateSegments: (segments: Segment[]) => void;
  onDeleteSegment: (id: string) => void;
  onToggleRipple: () => void;
  onToggleSnapping: () => void;
  onEditTransition: (segId: string, side: 'in' | 'out', x: number, y: number) => void;
  onDialogueSelect: (mediaId: string, eventIndex: number, isShift?: boolean) => void;
  selectedDialogues?: Array<{ mediaId: string; index: number }>;
  onUpdateDialogue?: (mediaId: string, index: number, newEvent: import('../types').AnalysisEvent) => void;
  onDeleteDialogue?: (mediaId: string, index: number) => void;
  onDialogueDragStart?: (mediaId: string, index: number, originalEvent: import('../types').AnalysisEvent) => void;
  onTitleSelect?: (title: TitleLayer) => void;
  onUpdateTitle?: (title: Partial<TitleLayer>) => void;
  onInsertBlank?: (time: number) => void;
  dialogueLayerVisible?: boolean;
  titlesLayerVisible?: boolean;
  onToggleDialogueVisible?: () => void;
  onToggleTitlesVisible?: () => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  mediaFiles?: Map<string, File>;
  // Fallback audio sources for media that has no local File blob (e.g. exported
  // shorts are stream-backed): lets the waveform decode via server extraction or URL.
  mediaAudioInfo?: Map<string, { youtubeVideoId?: string; url?: string; isImage?: boolean }>;
  onUnlinkAudio?: (segId: string) => void;
  onRelinkAudio?: (segId: string) => void;
  onDeleteTrack?: (trackId: number) => void;
  onSwapTracks?: (trackA: number, trackB: number) => void;
  onSwapAudioTracks?: (trackA: number, trackB: number) => void;
  onMoveVideoTrack?: (sourceId: number, targetId: number, position: 'above' | 'below') => void;
  onMoveAudioTrack?: (sourceId: number, targetId: number, position: 'above' | 'below') => void;
  // Fires once when a clip drag begins. Use to push an undo snapshot.
  onSegmentDragStart?: (segmentIds: string[]) => void;
  selectedInsertTrack?: number | null;
  onSelectInsertTrack?: (trackId: number | null) => void;
  // ── Graphic layers ──
  graphicLayers?: GraphicLayer[];
  graphicLayersVisible?: boolean;
  selectedGraphicLayerId?: string | null;
  onToggleGraphicsVisible?: () => void;
  onSelectGraphicLayer?: (id: string | null) => void;
  onUpdateGraphicLayer?: (id: string, patch: Partial<GraphicLayer>) => void;
  onDeleteGraphicLayer?: (id: string) => void;
  onClearSelection?: () => void;
}

const isImageMediaFile = (file?: File) => !!file && (
  file.type.startsWith('image/') ||
  /\.(jpg|jpeg|png|gif|webp|bmp|avif|heic|heif)$/i.test(file.name)
);

/** Small canvas component that renders an audio waveform for a segment.
 *  align='bottom' (default) draws a filled waveform sitting on the clip's bottom
 *  edge — reads clearly as a sound wave. align='center' draws a classic mirrored
 *  waveform about the middle. DPR-aware so it stays crisp (not a jagged line). */
const WaveformCanvas: React.FC<{
  mediaId: string;
  file?: File;
  youtubeVideoId?: string;
  url?: string;
  startTime: number;
  endTime: number;
  color?: string;
  align?: 'bottom' | 'center';
}> = React.memo(({ mediaId, file, youtubeVideoId, url, startTime, endTime, color = '#22c55e', align = 'bottom' }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // If we can't produce a real waveform (decode error, no decodable source, empty
  // audio), fall back to the zigzag placeholder rather than a blank strip.
  const [failed, setFailed] = useState(false);

  // Re-attempt when the source changes (the canvas is unmounted while `failed`).
  useEffect(() => { setFailed(false); }, [mediaId, file, youtubeVideoId, url]);

  useEffect(() => {
    if (failed) return;
    let cancelled = false;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const fail = () => { if (!cancelled) setFailed(true); };

    const draw = async () => {
      try {
        // Resolve an AudioBuffer from the best available source:
        //  • a real local File (imported media), OR
        //  • server-side ffmpeg extraction via youtubeVideoId (exported shorts are
        //    stream-backed and carry an EMPTY file, so this is the path that makes
        //    the V1/A1 clip audio show a real waveform instead of the placeholder), OR
        //  • last resort: fetch the stream URL and decode it client-side.
        let audioBuffer;
        if (file && file.size > 0) {
          audioBuffer = await getAudioBuffer(mediaId, file, youtubeVideoId);
        } else if (youtubeVideoId) {
          audioBuffer = await getAudioBuffer(mediaId, file ?? new File([], mediaId), youtubeVideoId);
        } else if (url) {
          const blob = await (await fetch(url)).blob();
          if (cancelled) return;
          audioBuffer = await getAudioBuffer(mediaId, new File([blob], mediaId, { type: blob.type || 'video/mp4' }));
        } else {
          fail();
          return;
        }
        if (cancelled) return;

        const cssW = container.clientWidth;
        const cssH = container.clientHeight;
        if (cssW === 0 || cssH === 0) return;

        // Scale the backing store by devicePixelRatio so the waveform is crisp on
        // HiDPI screens instead of a blurry/jagged line.
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.round(cssW * dpr));
        canvas.height = Math.max(1, Math.round(cssH * dpr));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // work in CSS pixels

        const buckets = Math.max(1, Math.floor(cssW));
        const peaks = getWaveformPeaks(audioBuffer, startTime, endTime, buckets);
        if (peaks.length === 0) { fail(); return; }

        ctx.clearRect(0, 0, cssW, cssH);

        // Light gain so quiet speech is still visible; clamp so loud peaks fill.
        const GAIN = 1.6;
        const amp = (p: { min: number; max: number }) =>
          Math.min(1, Math.max(Math.abs(p.min), Math.abs(p.max)) * GAIN);

        if (align === 'center') {
          const centerY = cssH / 2;
          ctx.beginPath();
          // top envelope L→R
          for (let i = 0; i < peaks.length; i++) ctx.lineTo(i, centerY - amp(peaks[i]) * centerY);
          // bottom envelope R→L (mirror)
          for (let i = peaks.length - 1; i >= 0; i--) ctx.lineTo(i, centerY + amp(peaks[i]) * centerY);
          ctx.closePath();
        } else {
          // Filled area sitting on the bottom edge, growing upward.
          const pad = 1; // keep a hair off the very bottom pixel
          ctx.beginPath();
          ctx.moveTo(0, cssH - pad);
          for (let i = 0; i < peaks.length; i++) ctx.lineTo(i, (cssH - pad) - amp(peaks[i]) * (cssH - pad));
          ctx.lineTo(peaks.length - 1, cssH - pad);
          ctx.closePath();
        }

        ctx.fillStyle = color;
        ctx.globalAlpha = 0.55;
        ctx.fill();
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
      } catch {
        // Audio decode may fail for some formats — fall back to the zigzag pattern.
        fail();
      }
    };

    draw();
    return () => { cancelled = true; };
  }, [failed, mediaId, file, youtubeVideoId, url, startTime, endTime, color, align]);

  if (failed) {
    return (
      <div className="absolute inset-0 opacity-40 bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMCAxMCIgcHJlc2VydmVBc3BlY3RSYXRpbz0ibm9uZSI+PHBhdGggZD0iTTAgNWw1LTUgNSA1di01SDB6IiBmaWxsPSIjZmZmIi8+PC9zdmc+')]" style={{ backgroundSize: '10px 100%' }} />
    );
  }

  return (
    <div ref={containerRef} className="absolute inset-0">
      <canvas ref={canvasRef} className="w-full h-full" />
    </div>
  );
});

const Timeline: React.FC<TimelineProps> = ({
  duration,
  currentTime,
  segments,
  analyses,
  rippleMode,
  snappingEnabled,
  selectedSegmentIds,
  titleLayer,
  onSeek,
  onSegmentSelect,
  onSplit,
  onUpdateSegments,
  onDeleteSegment,
  onToggleRipple,
  onToggleSnapping,
  onEditTransition,
  onDialogueSelect,
  selectedDialogues,
  onUpdateDialogue,
  onDeleteDialogue,
  onDialogueDragStart,
  onTitleSelect,
  onUpdateTitle,
  onInsertBlank,
  zoom,
  onZoomChange,
  mediaFiles,
  mediaAudioInfo,
  onUnlinkAudio,
  onRelinkAudio,
  onDeleteTrack,
  onSwapTracks,
  onSwapAudioTracks,
  onMoveVideoTrack,
  onMoveAudioTrack,
  onSegmentDragStart,
  selectedInsertTrack,
  onSelectInsertTrack,
  dialogueLayerVisible = true,
  titlesLayerVisible = true,
  onToggleDialogueVisible,
  onToggleTitlesVisible,
  graphicLayers = [],
  graphicLayersVisible = true,
  selectedGraphicLayerId,
  onToggleGraphicsVisible,
  onSelectGraphicLayer,
  onUpdateGraphicLayer,
  onDeleteGraphicLayer,
  onClearSelection,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0); // Track scroll for virtualization

  // Resolve all audio sources for a media id (local file + server/URL fallbacks)
  // and whether any waveform-able source exists (so we show a waveform vs. the
  // "no audio file" placeholder pattern). Stream-backed exported shorts have an
  // empty file but a youtubeVideoId/url, which previously fell through to the
  // placeholder — hence the jagged sawtooth instead of a real wave.
  const audioSourceFor = useCallback((mediaId: string) => {
    const file = mediaFiles?.get(mediaId);
    const info = mediaAudioInfo?.get(mediaId);
    if (info?.isImage) return { file: undefined, youtubeVideoId: undefined, url: undefined, hasAudio: false };
    const hasAudio = (!!file && file.size > 0) || !!info?.youtubeVideoId || !!info?.url;
    return { file, youtubeVideoId: info?.youtubeVideoId, url: info?.url, hasAudio };
  }, [mediaFiles, mediaAudioInfo]);

  // Classify how a clip's media is held so the user can see, per clip, whether it
  // is a fully-buffered local file (instant seeks) or a server stream (frames may
  // not be ready at a cut → black frame). Drives the small badge on each clip.
  const mediaSourceKind = useCallback((mediaId: string): { label: string; cls: string; title: string } | null => {
    const file = mediaFiles?.get(mediaId);
    const info = mediaAudioInfo?.get(mediaId);
    const url = info?.url || '';
    if (info?.isImage) return { label: 'IMG', cls: 'bg-purple-500/80', title: 'Still image (held in memory)' };
    if ((file && file.size > 0) || url.startsWith('blob:')) {
      return { label: 'DL', cls: 'bg-emerald-500/80', title: 'Downloaded — full file buffered in the editor (instant seeks at cuts)' };
    }
    if (url.startsWith('/api/local-video') || url.startsWith('/api/')) {
      return { label: 'STR', cls: 'bg-sky-500/80', title: 'Streamed from server cache — frames may need buffering at a cut (can cause a black frame)' };
    }
    if (url.startsWith('http')) return { label: 'NET', cls: 'bg-amber-500/80', title: 'Remote network stream' };
    return null;
  }, [mediaFiles, mediaAudioInfo]);

  // Zoom sensitivity state (max zoom level)
  const [zoomSensitivity, setZoomSensitivity] = useState(500);
  const prevZoomRef = useRef(zoom);

  // Audio context menu state
  const [audioContextMenu, setAudioContextMenu] = useState<{ x: number; y: number; segId: string } | null>(null);

  // Track context menu + drag-to-reorder state
  const [trackContextMenu, setTrackContextMenu] = useState<{ x: number; y: number; trackId: number } | null>(null);
  const [trackDragState, setTrackDragState] = useState<{ sourceTrackId: number; sourceCategory: 'video' | 'audio'; initialY: number } | null>(null);
  const [trackDropTarget, setTrackDropTarget] = useState<{ trackId: number; category: 'video' | 'audio'; position?: 'above' | 'below' } | null>(null);
  // Lets the user drag a video track into the audio section (or vice versa).
  // Persisted across reloads so the chosen visual order sticks.
  const [audioSectionFirst, setAudioSectionFirst] = useState<boolean>(() => {
    try { return localStorage.getItem('vibecut-audio-section-first') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('vibecut-audio-section-first', audioSectionFirst ? '1' : '0'); } catch {}
  }, [audioSectionFirst]);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState<number | null>(null);
  const segmentHasAudioLane = useCallback((seg: Segment) => {
    if (seg.type === 'audio') return true;
    if (seg.type === 'blank' || seg.audioLinked === false) return false;
    return !isImageMediaFile(mediaFiles?.get(seg.mediaId));
  }, [mediaFiles]);

  const [isSeeking, setIsSeeking] = useState(false);
  const [dragState, setDragState] = useState<{
    id: string;
    type: 'move' | 'leftTrim' | 'rightTrim';
    initialX: number;
    initialTimelineStart: number;
    initialStartTime: number;
    initialEndTime: number;
    initialTrack: number;
    snapPoints: number[];
    initialDuration: number;
    // Snapshot of every selected segment's position at drag start.
    // We compute new positions from THESE every mousemove, not from the
    // already-updated `segments` array, to avoid compounding offsets.
    initialPositions?: Map<string, { timelineStart: number; track: number }>;
  } | null>(null);

  const [dialogueDragState, setDialogueDragState] = useState<{
    mediaId: string;
    index: number;
    originalEvent: import('../types').AnalysisEvent;
    type: 'move' | 'leftTrim' | 'rightTrim';
    initialX: number;
    initialStartTime: number;
    initialEndTime: number;
    initialDuration: number;
  } | null>(null);

  const [titleDragState, setTitleDragState] = useState<{
    type: 'move' | 'leftTrim' | 'rightTrim';
    initialX: number;
    initialStartTime: number;
    initialEndTime: number;
    initialDuration: number;
  } | null>(null);

  const hasDraggedRef = useRef(false);

  // Refs that mirror props/state accessed inside the global mouse handler.
  // Using refs means the handler never needs to be re-registered when these change,
  // which was causing dropped events (and hence non-1:1 drag) on every drag frame.
  const dragStateRef = useRef(dragState);
  const dialogueDragStateRef = useRef(dialogueDragState);
  const titleDragStateRef = useRef(titleDragState);
  const trackDragStateRef = useRef(trackDragState);
  const trackDropTargetRef = useRef(trackDropTarget);
  const durationRef = useRef(duration);
  const segmentsRef = useRef(segments);
  const snappingEnabledRef = useRef(snappingEnabled);
  const selectedSegmentIdsRef = useRef(selectedSegmentIds);
  const isSeekingRef = useRef(isSeeking);
  const onUpdateDialogueRef = useRef(onUpdateDialogue);
  const onUpdateTitleRef = useRef(onUpdateTitle);
  const onSegmentSelectRef = useRef(onSegmentSelect);
  const onSwapTracksRef = useRef(onSwapTracks);
  const onSwapAudioTracksRef = useRef(onSwapAudioTracks);
  const onMoveVideoTrackRef = useRef(onMoveVideoTrack);
  const onMoveAudioTrackRef = useRef(onMoveAudioTrack);
  const onSegmentDragStartRef = useRef(onSegmentDragStart);
  const titleLayerRef = useRef(titleLayer);
  const onSeekRef = useRef(onSeek);
  const onUpdateSegmentsRef = useRef(onUpdateSegments);
  const audioOnlyTrackIdsRef = useRef<number[]>([]);

  // Keep refs in sync with latest values every render
  dragStateRef.current = dragState;
  dialogueDragStateRef.current = dialogueDragState;
  titleDragStateRef.current = titleDragState;
  trackDragStateRef.current = trackDragState;
  trackDropTargetRef.current = trackDropTarget;
  durationRef.current = duration;
  segmentsRef.current = segments;
  snappingEnabledRef.current = snappingEnabled;
  selectedSegmentIdsRef.current = selectedSegmentIds;
  isSeekingRef.current = isSeeking;
  onUpdateDialogueRef.current = onUpdateDialogue;
  onUpdateTitleRef.current = onUpdateTitle;
  onSegmentSelectRef.current = onSegmentSelect;
  onSwapTracksRef.current = onSwapTracks;
  onSwapAudioTracksRef.current = onSwapAudioTracks;
  onMoveVideoTrackRef.current = onMoveVideoTrack;
  onMoveAudioTrackRef.current = onMoveAudioTrack;
  onSegmentDragStartRef.current = onSegmentDragStart;
  titleLayerRef.current = titleLayer;
  onSeekRef.current = onSeek;
  onUpdateSegmentsRef.current = onUpdateSegments;

  // Optimize virtualization by tracking scroll
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(1000);


  // Delete/Backspace keyboard handling is managed globally in App.tsx via the hotkeys system,
  // which properly guards against text input focus. No duplicate listener needed here.


  // Handle Zoom Anchoring (Zoom to Playhead)
  useEffect(() => {
    if (Math.abs(zoom - prevZoomRef.current) > 0.001) {
      if (scrollContainerRef.current && duration > 0) {
        // Center the playhead in the viewport on EVERY zoom change so the scrubber
        // stays put whether zooming in OR out.
        //
        // The previous approach preserved the playhead's current pixel offset
        // (scrollLeft += (t/d)·Δwidth). That held the playhead in place while
        // zooming in, but when zooming out the content shrinks and scrollLeft gets
        // clamped to [0, contentWidth − viewport]; near the low end there is no
        // scroll room left, so the playhead drifted. Centering is symmetric: it
        // resolves to the same target regardless of zoom direction (clamped only at
        // the extreme where the whole timeline already fits on screen).
        const containerWidth = scrollContainerRef.current.clientWidth; // Viewport width
        const newW = zoom * containerWidth;                            // New content width

        // When zoomed in far enough that a single frame spans a clear span of
        // pixels, we're effectively editing frame-by-frame — snap the centered
        // playhead onto the nearest exact frame so it lands on a frame boundary
        // rather than an arbitrary sub-frame time. We center on the SNAPPED time
        // so the scrubber sits dead-centre on that frame.
        const frameWidthPx = duration > 0 ? (1 / REMOTION_FPS) / duration * newW : 0;
        const atFrameLevel = frameWidthPx >= 6; // ~6px/frame ⇒ frame-by-frame zoom
        let anchorTime = currentTime;
        if (atFrameLevel) {
          anchorTime = Math.round(currentTime * REMOTION_FPS) / REMOTION_FPS;
        }

        const playheadX = (anchorTime / duration) * newW;            // Playhead pixel in new content
        const maxScroll = Math.max(0, newW - containerWidth);
        const target = Math.max(0, Math.min(maxScroll, playheadX - containerWidth / 2));
        scrollContainerRef.current.scrollLeft = target;

        prevZoomRef.current = zoom;
        // Commit the frame-snapped playhead time (guarded so we only seek when it
        // actually moved — avoids redundant state updates / render churn).
        if (atFrameLevel && Math.abs(anchorTime - currentTime) > 1e-6) {
          onSeekRef.current(anchorTime);
        }
        return;
      }
      prevZoomRef.current = zoom;
    }
  }, [zoom, currentTime, duration]);

  const maxTrack = useMemo(() => Math.max(0, ...segments.map(s => s.track || 0)), [segments]);
  const tracks = useMemo(() => Array.from({ length: maxTrack + 1 }, (_, i) => i), [maxTrack]);

  // Split tracks into video tracks (have video/blank content or are track 0) and audio-only tracks
  const { videoTrackIds, audioOnlyTrackIds } = useMemo(() => {
    const videoIds: number[] = [];
    const audioIds: number[] = [];
    for (const trackId of tracks) {
      const hasVideo = segments.some(s => (s.track || 0) === trackId && s.type !== 'audio');
      if (hasVideo || trackId === 0) {
        videoIds.push(trackId);
      } else {
        const hasAudio = segments.some(s => (s.track || 0) === trackId && s.type === 'audio');
        if (hasAudio) audioIds.push(trackId);
        // else: empty non-zero track, skip entirely
      }
    }
    return { videoTrackIds: videoIds, audioOnlyTrackIds: audioIds };
  }, [tracks, segments]);
  audioOnlyTrackIdsRef.current = audioOnlyTrackIds;
  const draggedSegment = dragState ? segments.find(s => s.id === dragState.id) : null;
  const visibleAudioOnlyTrackIds = useMemo(() => {
    if (draggedSegment?.type !== 'audio') return audioOnlyTrackIds;
    const spareTrack = maxTrack + 1;
    return audioOnlyTrackIds.includes(spareTrack) ? audioOnlyTrackIds : [...audioOnlyTrackIds, spareTrack];
  }, [audioOnlyTrackIds, draggedSegment?.type, maxTrack]);

  const calculateTime = (e: MouseEvent | React.MouseEvent) => {
    if (!containerRef.current || duration === 0) return 0;
    const rect = containerRef.current.getBoundingClientRect();
    const SIDEBAR_WIDTH = 48;
    const trackWidth = rect.width - SIDEBAR_WIDTH; // px of the scaled timeline content
    const x = e.clientX - rect.left - SIDEBAR_WIDTH;
    const percentage = Math.max(0, Math.min(1, x / trackWidth));
    const time = percentage * duration;
    // At frame-by-frame zoom (a frame spans a clear pixel span) snap scrub/click
    // seeks to the nearest exact frame so the playhead always lands on a real
    // frame boundary. Below that zoom, seeking stays smooth/continuous.
    const pxPerFrame = (1 / REMOTION_FPS) / duration * trackWidth;
    if (pxPerFrame >= 6) {
      return Math.max(0, Math.min(duration, Math.round(time * REMOTION_FPS) / REMOTION_FPS));
    }
    return time;
  };

  const handleContainerMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setIsSeeking(true);
    onSeek(calculateTime(e));
    // Click reached the container background (all clips/layers stopPropagation) — deselect everything
    onClearSelection?.();
  };

  const startDrag = (e: React.MouseEvent, seg: Segment, type: 'move' | 'leftTrim' | 'rightTrim') => {
    e.stopPropagation();
    e.preventDefault();
    hasDraggedRef.current = false;

    const isMulti = e.ctrlKey || e.metaKey || e.shiftKey;
    if (!isMulti && selectedSegmentIds.includes(seg.id) && selectedSegmentIds.length > 1) {
      // if clicking an already-selected item as part of a group, do not immediately clear selection, wait to see if it's a drag
    } else {
      onSegmentSelect(seg, isMulti);
    }

    // Calculate Snap Points
    const snapPoints = [0, currentTime];
    segments.forEach(s => {
      if (s.id !== seg.id) {
        snapPoints.push(s.timelineStart);
        snapPoints.push(s.timelineStart + (s.endTime - s.startTime));
      }
    });

    // Snapshot initial positions of all segments that will move with this drag.
    // For a multi-select group drag, this is every selected segment; otherwise just the one.
    const idsBeingDragged = (selectedSegmentIds.includes(seg.id) && selectedSegmentIds.length > 1)
      ? selectedSegmentIds
      : [seg.id];
    const initialPositions = new Map<string, { timelineStart: number; track: number }>();
    for (const sId of idsBeingDragged) {
      const s = segments.find(x => x.id === sId);
      if (s) initialPositions.set(s.id, { timelineStart: s.timelineStart, track: s.track || 0 });
    }

    // Fire onSegmentDragStart so the parent can push an undo snapshot.
    if (type === 'move' || type === 'leftTrim' || type === 'rightTrim') {
      onSegmentDragStartRef.current?.(idsBeingDragged);
    }

    setDragState({
      id: seg.id,
      type,
      initialX: e.clientX,
        initialTimelineStart: seg.timelineStart,
        initialStartTime: seg.startTime,
        initialEndTime: seg.endTime,
        initialTrack: seg.track || 0,
        snapPoints,
        initialDuration: duration,
        initialPositions,
    });
  };

  const startDialogueDrag = (e: React.MouseEvent, evt: any, type: 'move' | 'leftTrim' | 'rightTrim') => {
    e.stopPropagation();
    e.preventDefault();
    onDialogueSelect(evt.mediaId, evt.originalIndex, e.shiftKey);

    // Push undo entry before drag begins
    onDialogueDragStart?.(evt.mediaId, evt.originalIndex, {
      startTime: evt.startTime, endTime: evt.endTime,
      type: evt.type, label: evt.label, details: evt.details,
      styleOverride: evt.styleOverride, templateOverride: evt.templateOverride,
      translateX: evt.translateX, translateY: evt.translateY,
    });

    setDialogueDragState({
      mediaId: evt.mediaId,
      index: evt.originalIndex,
      originalEvent: {
        startTime: evt.startTime,
        endTime: evt.endTime,
        type: evt.type,
        label: evt.label,
        details: evt.details,
        styleOverride: evt.styleOverride
      },
      type,
      initialX: e.clientX,
      initialStartTime: evt.startTime,
      initialEndTime: evt.endTime,
      initialDuration: duration
    });
  };

  const startTitleDrag = (e: React.MouseEvent, type: 'move' | 'leftTrim' | 'rightTrim') => {
    e.stopPropagation();
    e.preventDefault();
    if (onTitleSelect && titleLayer) onTitleSelect(titleLayer);
    if (!titleLayer) return;

    setTitleDragState({
      type,
      initialX: e.clientX,
      initialStartTime: titleLayer.startTime,
      initialEndTime: titleLayer.endTime,
      initialDuration: duration
    });
  };

  useEffect(() => {
    const handleGlobalMouseMove = (e: MouseEvent) => {
      // Read all mutable values from refs so this handler never needs re-registration
      const isSeeking = isSeekingRef.current;
      const dragState = dragStateRef.current;
      const dialogueDragState = dialogueDragStateRef.current;
      const titleDragState = titleDragStateRef.current;
      const trackDragState = trackDragStateRef.current;
      const duration = durationRef.current;
      const segments = segmentsRef.current;
      const snappingEnabled = snappingEnabledRef.current;
      const selectedSegmentIds = selectedSegmentIdsRef.current;
      const titleLayer = titleLayerRef.current;

      if (isSeeking) {
        if (!containerRef.current || duration === 0) { onSeekRef.current(0); return; }
        const rect = containerRef.current.getBoundingClientRect();
        const SIDEBAR_WIDTH = 48;
        const x = e.clientX - rect.left - SIDEBAR_WIDTH;
        const percentage = Math.max(0, Math.min(1, x / (rect.width - SIDEBAR_WIDTH)));
        onSeekRef.current(percentage * duration);
        return;
      }

      // Track drag-to-reorder: detect hovered track + above/below position (same category only)
      if (trackDragState) {
        document.body.style.cursor = 'grabbing';
        const trackGroups = containerRef.current?.querySelectorAll('[data-track-id][data-track-category]');
        if (trackGroups) {
          let hoveredTrack: number | null = null;
          let hoveredCategory: 'video' | 'audio' | null = null;
          let hoveredPosition: 'above' | 'below' = 'below';
          trackGroups.forEach((el) => {
            const rect = el.getBoundingClientRect();
            if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
              hoveredTrack = parseInt(el.getAttribute('data-track-id') || '0', 10);
              hoveredCategory = el.getAttribute('data-track-category') === 'audio' ? 'audio' : 'video';
              hoveredPosition = (e.clientY - rect.top) < (rect.height / 2) ? 'above' : 'below';
            }
          });
          // Allow cross-category drops: if the user hovers a different-category track,
          // we still set the drop target. On mouseup, a cross-category drop flips the
          // section order so the dragged track lands where the cursor was.
          const isSameSourceTrack = hoveredTrack === trackDragState.sourceTrackId && hoveredCategory === trackDragState.sourceCategory;
          if (hoveredTrack !== null && !isSameSourceTrack) {
            setTrackDropTarget({ trackId: hoveredTrack, category: hoveredCategory!, position: hoveredPosition });
          } else {
            setTrackDropTarget(null);
          }
        }
        return;
      }

      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const deltaX = e.clientX - ((dragState?.initialX || dialogueDragState?.initialX || titleDragState?.initialX) ?? 0);
      const SIDEBAR_WIDTH = 48;
      // Use the duration captured at drag-start to keep the coordinate system stable
      // even if timelineViewDuration changes mid-drag (e.g. when extending past the end).
      const stableDuration = dragState?.initialDuration
        ?? dialogueDragState?.initialDuration
        ?? titleDragState?.initialDuration
        ?? duration;
      const deltaTime = (deltaX / (rect.width - SIDEBAR_WIDTH)) * stableDuration;

      if (Math.abs(deltaX) > 2) {
        hasDraggedRef.current = true;
      }

      if (titleDragState && titleLayer && onUpdateTitleRef.current) {
        let newStart = titleDragState.initialStartTime;
        let newEnd = titleDragState.initialEndTime;

        if (titleDragState.type === 'move') {
          if (titleDragState.initialStartTime + deltaTime < 0) {
            const dt = -titleDragState.initialStartTime;
            newStart += dt;
            newEnd += dt;
          } else {
            newStart += deltaTime;
            newEnd += deltaTime;
          }
        } else if (titleDragState.type === 'leftTrim') {
          newStart += deltaTime;
          newStart = Math.max(0, newStart);
          newStart = Math.min(newStart, newEnd - 0.1);
        } else if (titleDragState.type === 'rightTrim') {
          newEnd += deltaTime;
          newEnd = Math.max(newStart + 0.1, newEnd);
        }

        onUpdateTitleRef.current({ startTime: newStart, endTime: newEnd });
        return;
      }

      if (dialogueDragState && onUpdateDialogueRef.current) {
        let newStart = dialogueDragState.initialStartTime;
        let newEnd = dialogueDragState.initialEndTime;

        if (dialogueDragState.type === 'move') {
          // Clamp to 0
          if (dialogueDragState.initialStartTime + deltaTime < 0) {
            const dt = -dialogueDragState.initialStartTime;
            newStart += dt;
            newEnd += dt;
          } else {
            newStart += deltaTime;
            newEnd += deltaTime;
          }
        } else if (dialogueDragState.type === 'leftTrim') {
          newStart += deltaTime;
          newStart = Math.max(0, newStart);
          // Prevent crossing
          newStart = Math.min(newStart, newEnd - 0.1);
        } else if (dialogueDragState.type === 'rightTrim') {
          newEnd += deltaTime;
          // Prevent crossing
          newEnd = Math.max(newEnd, newStart + 0.1);
        }

        // Apply Update
        onUpdateDialogueRef.current(dialogueDragState.mediaId, dialogueDragState.index, {
          ...dialogueDragState.originalEvent,
          startTime: newStart,
          endTime: newEnd
        });
        return;
      }

      if (dragState) {
        const seg = segments.find(s => s.id === dragState.id);
        if (!seg) return;

        if (dragState.type === 'move') {
          let newStart = Math.max(0, dragState.initialTimelineStart + deltaTime);
          let targetTrack = dragState.initialTrack;
          const trackGroups = containerRef.current?.querySelectorAll('[data-track-id][data-track-category]');
          if (trackGroups) {
            trackGroups.forEach((el) => {
              const trackRect = el.getBoundingClientRect();
              if (e.clientY < trackRect.top || e.clientY > trackRect.bottom) return;
              const category = el.getAttribute('data-track-category');
              const hoveredTrack = parseInt(el.getAttribute('data-track-id') || String(dragState.initialTrack), 10);
              const segmentCategory = seg.type === 'audio' ? 'audio' : 'video';
              if (category === segmentCategory && Number.isFinite(hoveredTrack)) {
                targetTrack = hoveredTrack;
              }
            });
          }
          setTrackDropTarget(targetTrack !== dragState.initialTrack
            ? { trackId: targetTrack, category: seg.type === 'audio' ? 'audio' : 'video' }
            : null);

          if (snappingEnabled) {
            const SNAP_THRESHOLD = 0.2; // seconds
            let closestSnap = newStart;
            let minDist = Infinity;

            // 1. Magnetic Snapping
            for (const point of dragState.snapPoints) {
              const dist = Math.abs(newStart - point);
              if (dist < SNAP_THRESHOLD && dist < minDist) {
                minDist = dist;
                closestSnap = point;
              }
            }
            const currentDuration = seg.endTime - seg.startTime;
            const currentEnd = newStart + currentDuration;
            for (const point of dragState.snapPoints) {
              const dist = Math.abs(currentEnd - point);
              if (dist < SNAP_THRESHOLD && dist < minDist) {
                minDist = dist;
                closestSnap = point - currentDuration;
              }
            }
            if (minDist < SNAP_THRESHOLD) newStart = closestSnap;
          }

          // Calculate offset to apply to *all* selected segments
          const offset = newStart - dragState.initialTimelineStart;

          // If the dragged segment is selected, move everything selected by the same offset.
          // Otherwise, just move the dragged segment.
          if (selectedSegmentIds.includes(seg.id) && selectedSegmentIds.length > 1) {
            const initialPositions = dragState.initialPositions;
            const updatedSegments: Segment[] = [];
            let canMove = true;

            // First check if any segment would be pushed before 0 — use INITIAL positions
            for (const sId of selectedSegmentIds) {
              const initial = initialPositions?.get(sId);
              if (initial && initial.timelineStart + offset < 0) {
                canMove = false;
                break;
              }
            }

            if (canMove) {
              for (const sId of selectedSegmentIds) {
                const s = segments.find(x => x.id === sId);
                const initial = initialPositions?.get(sId);
                if (s && initial) {
                  const canMoveTrackWithDrag = (seg.type === 'audio') === (s.type === 'audio');
                  const trackDelta = targetTrack - dragState.initialTrack;
                  updatedSegments.push({
                    ...s,
                    timelineStart: initial.timelineStart + offset,
                    track: canMoveTrackWithDrag ? Math.max(0, initial.track + trackDelta) : s.track,
                  });
                }
              }
              onUpdateSegmentsRef.current(updatedSegments);
            }
          } else {
            onUpdateSegmentsRef.current([{ ...seg, timelineStart: Math.max(0, newStart), track: targetTrack }]);
          }

        } else if (dragState.type === 'leftTrim') {
          const maxShift = dragState.initialEndTime - dragState.initialStartTime - 0.5;
          const requestedShift = Math.max(-dragState.initialStartTime, Math.min(maxShift, deltaTime));
          onUpdateSegmentsRef.current([{
            ...seg,
            startTime: dragState.initialStartTime + requestedShift,
            timelineStart: dragState.initialTimelineStart + requestedShift
          }]);
        } else if (dragState.type === 'rightTrim') {
          const requestedShift = Math.max(-(dragState.initialEndTime - dragState.initialStartTime - 0.5), deltaTime);
          onUpdateSegmentsRef.current([{ ...seg, endTime: dragState.initialEndTime + requestedShift }]);
        }
      }
    };

    const handleGlobalMouseUp = (e: MouseEvent) => {
      const dragState = dragStateRef.current;
      const trackDragState = trackDragStateRef.current;
      const trackDropTarget = trackDropTargetRef.current;
      const selectedSegmentIds = selectedSegmentIdsRef.current;
      const segments = segmentsRef.current;

      // Track drag-to-reorder: complete insert (above/below) — falls back to swap if handler missing
      if (trackDragState) {
        if (trackDropTarget !== null) {
          const pos = trackDropTarget.position ?? 'below';
          const sameCategory = trackDropTarget.category === trackDragState.sourceCategory;
          if (sameCategory && trackDropTarget.trackId !== trackDragState.sourceTrackId) {
            if (trackDragState.sourceCategory === 'audio') {
              if (onMoveAudioTrackRef.current) {
                onMoveAudioTrackRef.current(trackDragState.sourceTrackId, trackDropTarget.trackId, pos);
              } else {
                onSwapAudioTracksRef.current?.(trackDragState.sourceTrackId, trackDropTarget.trackId);
              }
            } else {
              if (onMoveVideoTrackRef.current) {
                onMoveVideoTrackRef.current(trackDragState.sourceTrackId, trackDropTarget.trackId, pos);
              } else {
                onSwapTracksRef.current?.(trackDragState.sourceTrackId, trackDropTarget.trackId);
              }
            }
          } else if (!sameCategory) {
            // Cross-category drop: flip section order so the dragged track lands in the
            // section the user dropped onto. (Video-into-audio area or vice versa.)
            // The categories themselves don't change — only the rendered section order.
            if (trackDragState.sourceCategory === 'video' && trackDropTarget.category === 'audio') {
              setAudioSectionFirst(true);
            } else if (trackDragState.sourceCategory === 'audio' && trackDropTarget.category === 'video') {
              setAudioSectionFirst(false);
            }
          }
        }
        setTrackDragState(null);
        setTrackDropTarget(null);
        document.body.style.cursor = '';
        return;
      }

      if (dragState && !hasDraggedRef.current) {
        const isMulti = e.shiftKey || e.ctrlKey || e.metaKey;
        if (!isMulti && selectedSegmentIds.includes(dragState.id) && selectedSegmentIds.length > 1) {
          const seg = segments.find(s => s.id === dragState.id);
          if (seg) onSegmentSelectRef.current(seg, false);
        }
      }
      setIsSeeking(false);
      setDragState(null);
      setDialogueDragState(null);
      setTitleDragState(null);
      setTrackDropTarget(null);
    };

    window.addEventListener('mousemove', handleGlobalMouseMove);
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleGlobalMouseMove);
      window.removeEventListener('mouseup', handleGlobalMouseUp);
    };
  }, []); // Stable listener — reads all mutable values from refs

  const layoutSegments = useMemo(() => {
    return segments.map((seg) => {
      const len = seg.endTime - seg.startTime;
      return {
        ...seg,
        track: seg.track || 0,
        leftPercent: (seg.timelineStart / (duration || 1)) * 100,
        widthPercent: (len / (duration || 1)) * 100,
        timelineEnd: seg.timelineStart + len
      };
    });
  }, [segments, duration]);

  // Calculate Overlaps for rendering & handle suppression
  const { overlapZones, hiddenHandles } = useMemo(() => {
    const zones: {
      track: number;
      left: number;
      width: number;
      hasTransition: boolean;
      leftSegId: string;
      transition?: Transition;
    }[] = [];
    const hidden = new Set<string>();

    tracks.forEach(trackId => {
      // Only look at non-audio segments for overlap/transition zones.
      // Audio segments (type === 'audio') sit on the same track as their parent
      // video segment after unlinking, and must not be paired with it —
      // that would create a full-clip stripe overlay on the video track.
      const trackSegs = layoutSegments.filter(s => s.track === trackId && s.type !== 'audio');
      trackSegs.sort((a, b) => a.timelineStart - b.timelineStart);

      for (let i = 0; i < trackSegs.length; i++) {
        for (let j = i + 1; j < trackSegs.length; j++) {
          const s1 = trackSegs[i];
          const s2 = trackSegs[j];

          const start = Math.max(s1.timelineStart, s2.timelineStart);
          const end = Math.min(s1.timelineEnd, s2.timelineEnd);

          // Require a real (≥ half-frame) overlap. Clips that merely butt up after a
          // razor cut can leave a sub-nanosecond sliver from floating-point round-trip
          // through source time; without this threshold that sliver renders as a
          // phantom crossfade/overlap stripe at every cut.
          const MIN_OVERLAP = 1 / (REMOTION_FPS * 2);
          if (end - start > MIN_OVERLAP) {
            const transition = s1.transitionOut;
            zones.push({
              track: trackId,
              left: (start / (duration || 1)) * 100,
              width: ((end - start) / (duration || 1)) * 100,
              hasTransition: !!transition,
              transition,
              leftSegId: s1.id
            });

            hidden.add(`${s1.id}-out`);
            hidden.add(`${s2.id}-in`);
          }
        }
      }
    });
    return { overlapZones: zones, hiddenHandles: hidden };
  }, [layoutSegments, tracks, duration]);

  // Compute Dialog Events with View Culling
  // Since we now have granular subtitles, we may have 1000s of small divs. 
  // We only want to render those visible on screen.
  // Compute Dialog Events with View Culling
  // Since we now have granular subtitles, we may have 1000s of small divs. 
  // We only want to render those visible on screen.
  // Optimize virtualization by tracking scroll
  // (Variables declared at top of component)

  const handleScroll = () => {
    if (scrollContainerRef.current) {
      setScrollLeft(scrollContainerRef.current.scrollLeft);
      setViewportWidth(scrollContainerRef.current.clientWidth);
    }
  };

  useEffect(() => {
    // Initial size
    if (scrollContainerRef.current) {
      setViewportWidth(scrollContainerRef.current.clientWidth);
    }
    window.addEventListener('resize', handleScroll);
    return () => window.removeEventListener('resize', handleScroll);
  }, []);

  // Compute Dialog Events with View Culling
  // Since we now have granular subtitles, we may have 1000s of small divs. 
  // We only want to render those visible on screen.
  const visibleDialogEvents = useMemo(() => {
    if (!duration) return [];

    // Calculate visible time range
    // Total Width = clientWidth (if zoom=1) * zoom
    // BUT we are using percentages for left/width.
    // We need to know which percentages are visible.

    // totalWidthPixels = viewportWidth // actually visual width of container?
    // No. The content width is zoom * 100%.
    // If zoom is 1, content is 100%. Scroll 0. 
    // If zoom is 10, content is 1000%. Scroll can be large.

    // Real Pixel Width of Content:
    // It is effectively `viewportWidth` if we consider 100% width = viewport.
    // BUT we style it `width: ${zoom * 100}%`.
    // So `pixelsPerSecond` is hard to know exactly without resize observer.

    // Easier: Work with Percentages.
    // Visible % Start = (scrollLeft / scrollWidth) * 100
    // Visible % End = ((scrollLeft + viewportWidth) / scrollWidth) * 100

    // Wait, scrollWidth is approximately `viewportWidth * zoom`.
    // So `visiblePercentStart = (scrollLeft / (viewportWidth * zoom)) * 100`? No.
    // `visiblePercentStart = (scrollLeft / scrollContainerRef.current.scrollWidth) * 100`.

    // Let's use Time.
    // visibleStart = (scrollLeft / scrollWidth) * duration 
    // visibleEnd = ((scrollLeft + viewportWidth) / scrollWidth) * duration

    let startCull = 0;
    let endCull = duration;

    if (scrollContainerRef.current) {
      const sw = scrollContainerRef.current.scrollWidth;
      const sl = scrollLeft; // from state
      const vw = viewportWidth;

      startCull = (sl / sw) * duration;
      endCull = ((sl + vw) / sw) * duration;

      // Add buffer
      startCull = Math.max(0, startCull - 5);
      endCull = Math.min(duration, endCull + 5);
    }

    const events: any[] = [];
    let totalRendered = 0;
    const MAX_VIEWPORT_RENDERED = 2000; // Only render this many *within the view*

    layoutSegments.forEach(seg => {
      // Audio-only segments share mediaId with their video counterpart — skip them
      // here to avoid duplicating dialogue events at the same timeline position.
      if (seg.type === 'audio') return;
      const analysis = analyses[seg.mediaId];
      if (!analysis) return;

      // Quick seg check - use TIMELINE positions, not source video times
      const segTimelineEnd = seg.timelineStart + (seg.endTime - seg.startTime);
      if (segTimelineEnd < startCull || seg.timelineStart > endCull) return;

      for (let i = 0; i < analysis.events.length; i++) {
        const evt = analysis.events[i];
        if (evt.type === 'dialogue') {
          // Check overlap with Segment (standard logic)
          const overlapStart = Math.max(evt.startTime, seg.startTime);
          const overlapEnd = Math.min(evt.endTime, seg.endTime);

          if (overlapStart < overlapEnd) {
            // Calculate the TIMELINE position for viewport culling
            const seqStart = seg.timelineStart + (overlapStart - seg.startTime);
            const seqLen = overlapEnd - overlapStart;
            const seqEnd = seqStart + seqLen;

            // NOW check viewport using timeline positions
            if (seqEnd < startCull || seqStart > endCull) continue;

            const widthPercent = (seqLen / (duration || 1)) * 100;

            if (totalRendered > MAX_VIEWPORT_RENDERED) break;

            events.push({
              ...evt,
              mediaId: seg.mediaId,
              originalIndex: i,
              leftPercent: (seqStart / (duration || 1)) * 100,
              widthPercent
            });
            totalRendered++;
          }
        }
      }
    });

    return events;
  }, [analyses, layoutSegments, duration, scrollLeft, viewportWidth, zoom]);

  // Helper to generate gradients for clips based on transition category
  const getSegmentGradient = (t: Transition, isStart: boolean) => {
    const def = getTransitionDef(t.type);
    const color = def ? TRANSITION_CATEGORY_COLORS[def.category] + '99' : 'rgba(0,0,0,0.5)';
    return isStart
      ? `linear-gradient(90deg, ${color}, transparent)`
      : `linear-gradient(90deg, transparent, ${color})`;
  };

  return (
    <div className="w-full h-full bg-[#151515] flex flex-col select-none border-t border-[#333]">
      {/* HEADER: Tools & Zoom - Fixed at Top */}
      <div className="h-10 bg-[#202020] border-b border-[#333] flex items-center justify-between px-4 gap-4 z-[999] shrink-0">
        <div className="flex items-center gap-4">
          <div className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">TIMELINE CONTROLS</div>
          <div className="h-4 w-px bg-[#333]"></div>
          <label className="flex items-center gap-2 cursor-pointer group hover:opacity-80 transition-opacity">
            <div className={`w-3 h-3 border rounded-sm flex items-center justify-center ${rippleMode ? 'bg-blue-600 border-blue-600' : 'border-gray-500'}`}>
              {rippleMode && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="4" d="M5 13l4 4L19 7" /></svg>}
            </div>
            <span className={`text-[10px] font-medium ${rippleMode ? 'text-blue-400' : 'text-gray-400'}`}>Ripple</span>
            <input type="checkbox" className="hidden" checked={rippleMode} onChange={onToggleRipple} />
          </label>
          <label className="flex items-center gap-2 cursor-pointer group hover:opacity-80 transition-opacity">
            <div className={`w-3 h-3 border rounded-sm flex items-center justify-center ${snappingEnabled ? 'bg-green-600 border-green-600' : 'border-gray-500'}`}>
              {snappingEnabled && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="4" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>}
            </div>
            <span className={`text-[10px] font-medium ${snappingEnabled ? 'text-green-400' : 'text-gray-400'}`}>Snap</span>
            <input type="checkbox" className="hidden" checked={snappingEnabled} onChange={onToggleSnapping} />
          </label>
        </div>

        <div className="flex items-center gap-4">
          {/* Zoom Control */}
          <div className="flex items-center gap-2 bg-[#1a1a1a] px-2 py-1 rounded border border-[#333]">
            <span className="text-[9px] text-gray-500 font-mono uppercase">Zoom</span>
            {/* Logarithmic zoom ramp: the slider position is normalized 0..1 and maps
                to zoom = maxZoom^t. Equal slider travel = equal PROPORTIONAL zoom
                change, so it feels just as controllable zoomed out as zoomed in
                (a linear slider over-reacts near the low end where width doubles). */}
            <input
              type="range"
              min={0}
              max={1}
              step={0.001}
              value={(() => {
                const base = Math.max(2, zoomSensitivity);
                return Math.min(1, Math.max(0, Math.log(Math.max(1, zoom)) / Math.log(base)));
              })()}
              onChange={(e) => {
                const t = parseFloat(e.target.value);
                const base = Math.max(2, zoomSensitivity);
                const z = Math.pow(base, t); // base^0 = 1 (min) … base^1 = base (max)
                onZoomChange(Math.min(zoomSensitivity, Math.max(1, z)));
              }}
              className="w-80 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-blue-500"
              title={`Zoom Level (${zoom.toFixed(1)}×) — logarithmic`}
            />

            {/* Sensitivity / Max Zoom Control */}
            <div className="flex items-center border-l border-[#333] pl-2 gap-1" title="Zoom Sensitivity Factor">
              <span className="text-[8px] text-gray-500">MAX:</span>
              <input
                type="number"
                min="10"
                max="5000"
                value={zoomSensitivity}
                onChange={(e) => setZoomSensitivity(Number(e.target.value))}
                className="w-10 bg-transparent text-[9px] text-blue-400 font-mono focus:outline-none text-right"
              />
            </div>

          </div>
        </div>
      </div>

      {/* SCROLLABLE TRACK AREA */}
      <div
        className="flex-1 relative bg-[#151515] overflow-auto min-w-0 custom-scrollbar"
        ref={scrollContainerRef}
        onScroll={handleScroll}
      >
        <div
          ref={containerRef}
          className="relative min-w-full min-h-full"
          style={{ width: `${Math.max(100, zoom * 100)}%` }}
          onMouseDown={handleContainerMouseDown}
        >
          {/* TIME RULER (Sticky Top) */}
          <div className="h-8 w-full border-b border-[#333] sticky top-0 bg-[#151515]/95 backdrop-blur-sm z-[60] flex shadow-sm">
            {/* Corner spacer for sticky sidebar labels */}
            <div className="sticky left-0 w-12 min-w-[3rem] h-full bg-[#202020] border-r border-[#333] z-[70]"></div>

            <div className="relative flex-1 h-full overflow-hidden">
              {Array.from({ length: Math.ceil(40 * zoom) }).map((_, i) => (
                <div key={i} className={`absolute h-full border-l ${i % 5 === 0 ? 'border-gray-500 h-full top-0' : 'border-[#222] h-2 bottom-0'} `} style={{ left: `${(i * 2.5) / zoom}%` }}>
                  {i % 5 === 0 && <span className="text-[8px] text-gray-400 pl-1 absolute top-0">{(duration * i / (40 * zoom)).toFixed(1)}s</span>}
                </div>
              ))}
            </div>
          </div>

          {/* GRAPHIC LAYERS TRACK (GFX) */}
          <div className="h-8 relative w-full border-b border-[#333] bg-[#1a1a1a] flex">
            <div className="sticky left-0 w-12 min-w-[3rem] h-full bg-[#202020] border-r border-[#333] flex items-center justify-between px-1 z-50 shadow-[2px_0_5px_rgba(0,0,0,0.2)]">
              <span className="text-[9px] font-bold text-violet-400">GFX</span>
              {onToggleGraphicsVisible && (
                <button
                  onClick={onToggleGraphicsVisible}
                  title={graphicLayersVisible ? 'Hide graphics' : 'Show graphics'}
                  className="opacity-60 hover:opacity-100 transition-opacity"
                >
                  {graphicLayersVisible
                    ? <svg className="w-3 h-3 text-violet-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                    : <svg className="w-3 h-3 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"/></svg>
                  }
                </button>
              )}
            </div>
            <div className={`relative flex-1 h-full ${graphicLayersVisible ? '' : 'opacity-30'}`}>
              {graphicLayers.map(g => {
                const isSelected = g.id === selectedGraphicLayerId;
                const left = (g.startTime / (duration || 1)) * 100;
                const width = ((g.endTime - g.startTime) / (duration || 1)) * 100;
                return (
                  <div
                    key={g.id}
                    className={`absolute top-1 bottom-1 rounded-sm cursor-pointer flex items-center px-2 overflow-hidden transition-colors ${isSelected
                      ? 'bg-violet-500 border-2 border-yellow-400 z-30'
                      : 'bg-violet-700/60 border border-violet-400/50 hover:bg-violet-600/80'
                    }`}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onSelectGraphicLayer?.(g.id);
                    }}
                    title={g.name + (g.dsl.graphics ? ` — ${g.dsl.graphics.length} nodes` : '')}
                  >
                    <span className="text-[9px] text-white font-bold truncate select-none pointer-events-none">
                      ✦ {g.name}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* TITLE TRACK (TTL) */}
          <div className="h-8 relative w-full border-b border-[#333] bg-[#1a1a1a] flex">
            <div className="sticky left-0 w-12 min-w-[3rem] h-full bg-[#202020] border-r border-[#333] flex items-center justify-between px-1 z-50 shadow-[2px_0_5px_rgba(0,0,0,0.2)]">
              <span className="text-[9px] font-bold text-indigo-400">TTL</span>
              <button
                onClick={onToggleTitlesVisible}
                title={titlesLayerVisible ? 'Hide titles' : 'Show titles'}
                className="opacity-60 hover:opacity-100 transition-opacity"
              >
                {titlesLayerVisible
                  ? <svg className="w-3 h-3 text-indigo-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                  : <svg className="w-3 h-3 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"/></svg>
                }
              </button>
            </div>
            <div className={`relative flex-1 h-full ${titlesLayerVisible ? '' : 'opacity-30'}`}>
              {titleLayer && (
                <div
                  className="absolute top-1 bottom-1 bg-indigo-600/60 border border-indigo-400/50 rounded-sm cursor-pointer hover:bg-indigo-500/80 transition-colors flex items-center justify-center px-2 overflow-hidden"
                  style={{
                    left: `${(titleLayer.startTime / (duration || 1)) * 100}%`,
                    width: `${((titleLayer.endTime - titleLayer.startTime) / (duration || 1)) * 100}%`
                  }}
                  onMouseDown={(e) => startTitleDrag(e, 'move')}
                  title={titleLayer.text}
                >
                  <div
                    className="absolute top-0 bottom-0 left-0 w-2 cursor-w-resize hover:bg-white/20"
                    onMouseDown={(e) => startTitleDrag(e, 'leftTrim')}
                  />
                  <div
                    className="absolute top-0 bottom-0 right-0 w-2 cursor-e-resize hover:bg-white/20"
                    onMouseDown={(e) => startTitleDrag(e, 'rightTrim')}
                  />
                  <span className="text-[9px] text-white font-bold truncate">{titleLayer.text}</span>
                </div>
              )}
            </div>
          </div>

          {/* DIALOGUE ROW */}
          <div className="h-10 relative w-full border-b border-[#333] bg-[#1a1a1a] flex">
            <div className="sticky left-0 w-12 min-w-[3rem] h-full bg-[#202020] border-r border-[#333] flex items-center justify-between px-1 z-50 shadow-[2px_0_5px_rgba(0,0,0,0.2)]">
              <span className="text-[9px] font-bold text-purple-400">DLG</span>
              <button
                onClick={onToggleDialogueVisible}
                title={dialogueLayerVisible ? 'Hide dialogue' : 'Show dialogue'}
                className="opacity-60 hover:opacity-100 transition-opacity"
              >
                {dialogueLayerVisible
                  ? <svg className="w-3 h-3 text-purple-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                  : <svg className="w-3 h-3 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"/></svg>
                }
              </button>
            </div>
            <div className={`relative flex-1 h-full ${dialogueLayerVisible ? '' : 'opacity-30'}`}>
              {visibleDialogEvents.map((evt, idx) => {
                const isSelected = selectedDialogues?.some(d => d.mediaId === evt.mediaId && d.index === evt.originalIndex) ?? false;
                const hasKeywords = evt.wordEmphases?.some((k: any) => k.enabled);

                return (
                  <div
                    key={`${evt.mediaId}-${idx}`}
                    className={`absolute top-1 bottom-1 rounded-sm cursor-pointer flex items-center px-1 overflow-hidden group transition-colors ${isSelected
                      ? 'bg-purple-600 border-2 border-yellow-400 z-50'
                      : hasKeywords
                        ? 'bg-amber-800/50 border border-amber-500/50 hover:bg-amber-700/60'
                        : 'bg-purple-900/40 border border-purple-500/30 hover:bg-purple-700/60'
                      }`}
                    style={{ left: `${evt.leftPercent}%`, width: `max(${evt.widthPercent}%, 2px)` }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      startDialogueDrag(e, evt, 'move');
                    }}
                    title={evt.details}
                  >
                    <span className="text-[9px] text-purple-100/90 truncate font-sans w-full block select-none pointer-events-none">{evt.details}</span>

                    {isSelected && (
                      <>
                        {/* Left Handle */}
                        <div
                          className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-yellow-400/50 hover:bg-yellow-400 z-50"
                          onMouseDown={(e) => startDialogueDrag(e, evt, 'leftTrim')}
                        />
                        {/* Right Handle */}
                        <div
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-yellow-400/50 hover:bg-yellow-400 z-50"
                          onMouseDown={(e) => startDialogueDrag(e, evt, 'rightTrim')}
                        />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* AUDIO-ONLY TRACKS — rendered above video when audioSectionFirst is true */}
          {audioSectionFirst && visibleAudioOnlyTrackIds.map((trackId, idx) => (
            <div key={`audio-track-group-top-${trackId}`} data-track-id={trackId} data-track-category="audio" className={`relative flex flex-col w-full border-b transition-colors ${trackDropTarget?.trackId === trackId && trackDropTarget.category === 'audio' ? 'bg-green-500/15 border-[#333]' : 'border-[#333]'}`}>
              {trackDropTarget?.trackId === trackId && trackDropTarget.category === 'audio' && (
                <div className={`pointer-events-none absolute left-0 right-0 h-[3px] bg-green-400 z-30 ${trackDropTarget.position === 'above' ? 'top-0' : 'bottom-0'}`} />
              )}
              <div className="h-16 relative w-full flex bg-[#111111]">
                <div
                  className={`sticky left-0 w-12 min-w-[3rem] h-full border-r flex flex-col items-center justify-center gap-0.5 z-50 shadow-[2px_0_5px_rgba(0,0,0,0.2)] select-none transition-colors ${
                    selectedAudioTrack === trackId
                      ? 'bg-green-600/25 border-green-400 ring-1 ring-inset ring-green-400 text-green-200'
                      : 'bg-[#181818] border-[#333] text-green-500'
                  } ${trackDragState ? 'cursor-grabbing' : 'cursor-grab'}`}
                  onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setTrackContextMenu({ x: e.clientX, y: e.clientY, trackId }); }}
                  onMouseDown={(e) => { if (e.button !== 0) return; e.stopPropagation(); setTrackDragState({ sourceTrackId: trackId, sourceCategory: 'audio', initialY: e.clientY }); }}
                  onClick={(e) => { e.stopPropagation(); onSelectInsertTrack?.(null); setSelectedAudioTrack(prev => prev === trackId ? null : trackId); }}
                >
                  <span>A{idx + 1 + videoTrackIds.length}</span>
                  {selectedAudioTrack === trackId && (
                    <span className="text-[7px] text-green-300 leading-none">SELECTED</span>
                  )}
                </div>
                <div className="relative flex-1 h-full">
                  <div className="absolute inset-x-0 top-1/2 h-[1px] bg-white/5" />
                  {overlapZones.filter(z => z.track === trackId).map((zone, i) => {
                    const leftSeg = segments.find(s => s.id === zone.leftSegId);
                    if (!leftSeg || leftSeg.type !== 'audio') return null;
                    const curve = leftSeg.transitionOut?.audioCurve || 'linear';
                    return (
                      <div
                        key={`audio-overlap-top-${i}`}
                        className="absolute top-1 bottom-1 z-20 flex items-center justify-center cursor-pointer group/azone transition-all duration-200"
                        onClick={(e) => { e.stopPropagation(); onEditTransition(zone.leftSegId, 'out', e.clientX, e.clientY); }}
                        style={{
                          left: `${zone.left}%`, width: `${zone.width}%`,
                          background: 'linear-gradient(90deg, rgba(34,197,94,0.08), rgba(34,197,94,0.25), rgba(34,197,94,0.08))',
                          borderTop: '2px solid rgba(34,197,94,0.5)', borderBottom: '2px solid rgba(34,197,94,0.5)', borderRadius: 4
                        }}
                        title={`Audio crossfade (${curve})`}
                      >
                        <div className="bg-black/80 rounded-full px-1.5 py-0.5 border border-green-500/40 shadow-lg transform transition-transform group-hover/azone:scale-110 flex items-center gap-1">
                          <span className="text-[9px] text-green-300">{curve === 'equalPower' ? '⚡' : '〰'}</span>
                          <span className="text-[8px] text-green-300/60">xfade</span>
                        </div>
                      </div>
                    );
                  })}
                  {layoutSegments.filter(s => s.track === trackId && s.type === 'audio').map((seg) => {
                    const isSelected = selectedSegmentIds.includes(seg.id);
                    return (
                      <div
                        key={`ao-top-${seg.id}`}
                        className={`absolute top-1 bottom-1 group/audio ${
                          isSelected
                            ? 'bg-green-800/50 border-green-400/60 cursor-move'
                            : 'bg-green-900/40 border-green-400/40 border-dashed cursor-move'
                        } border rounded overflow-hidden flex items-center justify-center transition-colors`}
                        style={{ left: `${seg.leftPercent}%`, width: `${seg.widthPercent}%` }}
                        onMouseDown={(e) => startDrag(e, seg, 'move')}
                        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setAudioContextMenu({ x: e.clientX, y: e.clientY, segId: seg.id }); }}
                      >
                        <div className="absolute left-0 top-0 bottom-0 w-3 cursor-col-resize z-30 hover:bg-green-400/20" onMouseDown={(e) => startDrag(e, seg, 'leftTrim')} />
                        <div className="absolute right-0 top-0 bottom-0 w-3 cursor-col-resize z-30 hover:bg-green-400/20" onMouseDown={(e) => startDrag(e, seg, 'rightTrim')} />
                        {(() => { const src = audioSourceFor(seg.mediaId); return src.hasAudio ? (
                          <WaveformCanvas mediaId={seg.mediaId} file={src.file} youtubeVideoId={src.youtubeVideoId} url={src.url} startTime={seg.startTime} endTime={seg.endTime} />
                        ) : (
                          <div className="absolute inset-0 opacity-40 bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMCAxMCIgcHJlc2VydmVBc3BlY3RSYXRpbz0ibm9uZSI+PHBhdGggZD0iTTAgNWw1LTUgNSA1di01SDB6IiBmaWxsPSIjZmZmIi8+PC9zdmc+')] " style={{ backgroundSize: '10px 100%' }} />
                        ); })()}
                        <span className="text-[10px] text-white/50 relative z-10 pointer-events-none">{seg.description}</span>
                      </div>
                    );
                  })}
                  {!layoutSegments.some(s => s.track === trackId && s.type === 'audio') && draggedSegment?.type === 'audio' && (
                    <div className="absolute inset-1 rounded border border-dashed border-green-500/25 bg-green-500/5 flex items-center justify-center pointer-events-none">
                      <span className="text-[10px] text-green-300/45 font-semibold">Drop audio here</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}

          {/* TRACKS — Video tracks (with paired audio lanes) */}
          {videoTrackIds.slice().reverse().map(trackId => {
            const hasVideoOnTrack = layoutSegments.some(s => s.track === trackId && s.type !== 'audio');
            const hasAudioOnTrack = layoutSegments.some(s => s.track === trackId && segmentHasAudioLane(s));
            const trackHasOnlyImagesOrEmpty = !hasAudioOnTrack;
            const showVideoTrack = hasVideoOnTrack || trackId === 0;
            const showAudioTrack = hasAudioOnTrack || (trackId === 0 && !trackHasOnlyImagesOrEmpty);
            return (
            <div key={`track-group-${trackId}`} data-track-id={trackId} data-track-category="video" className={`relative flex flex-col w-full border-b transition-colors ${trackDropTarget?.trackId === trackId && trackDropTarget.category === 'video' ? 'bg-blue-500/15 border-[#333]' : 'border-[#333]'}`}>
              {trackDropTarget?.trackId === trackId && trackDropTarget.category === 'video' && (
                <div className={`pointer-events-none absolute left-0 right-0 h-[3px] bg-blue-400 z-30 ${trackDropTarget.position === 'above' ? 'top-0' : 'bottom-0'}`} />
              )}

              {/* VIDEO TRACK — only render if track has video segments (or is track 0) */}
              {showVideoTrack && (
              <div className="h-32 relative w-full flex bg-[#151515] border-b border-[#222]">
                {/* Sidebar Label (Sticky Left) — click to select as insert target */}
                <div
                  className={`sticky left-0 w-12 min-w-[3rem] h-full border-r flex flex-col items-center justify-center gap-0.5 z-50 shadow-[2px_0_5px_rgba(0,0,0,0.2)] select-none transition-colors
                    ${selectedInsertTrack === trackId
                      ? 'bg-blue-600/30 border-blue-400 ring-1 ring-inset ring-blue-400'
                      : 'bg-[#202020] border-[#333]'}
                    ${trackDragState ? 'cursor-grabbing' : 'cursor-pointer'}`}
                  title={selectedInsertTrack === trackId ? `Click to deselect V${trackId + 1} — clips will auto-place` : `Click to insert clips into V${trackId + 1} at cursor`}
                  onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setTrackContextMenu({ x: e.clientX, y: e.clientY, trackId }); }}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    // Short press = select track; longer drag = reorder
                    setTrackDragState({ sourceTrackId: trackId, sourceCategory: 'video', initialY: e.clientY });
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedAudioTrack(null);
                    onSelectInsertTrack?.(trackId);
                  }}
                >
                  <span className={`text-[9px] font-bold ${selectedInsertTrack === trackId ? 'text-blue-300' : 'text-blue-400'}`}>
                    V{trackId + 1}
                  </span>
                  {selectedInsertTrack === trackId && (
                    <span className="text-[7px] text-blue-300 leading-none">TARGET</span>
                  )}
                </div>

                {/* Track Content */}
                <div className="relative flex-1 h-full">
                  {/* Grid Lines */}
                  <div className="absolute inset-0 pointer-events-none opacity-5" style={{ backgroundImage: 'linear-gradient(to right, #ffffff 1px, transparent 1px)', backgroundSize: '10% 100%' }}></div>

                  {/* LAYER 1: BASE SEGMENTS */}
                  {layoutSegments.filter(s => s.track === trackId && s.type !== 'audio').map((seg) => {
                    const isSelected = selectedSegmentIds.includes(seg.id);
                    const duration = seg.endTime - seg.startTime;
                    // Disable transition-all during drag so left/width track the mouse 1:1
                    // (transition-all animates the `left` CSS property, causing visible lag)
                    const isBeingDragged = dragState !== null && (
                      dragState.id === seg.id || selectedSegmentIds.includes(seg.id)
                    );

                    return (
                      <div
                        key={seg.id}
                        onMouseDown={(e) => startDrag(e, seg, 'move')}
                        className={`absolute top-2 bottom-2 rounded-md border overflow-hidden shadow-sm cursor-move hover:brightness-110 ${isBeingDragged ? '' : 'transition-all'} ${isSelected ? 'border-white ring-1 ring-white z-20' : 'border-black/20 z-10'}`}
                        style={{
                          left: `${seg.leftPercent}%`,
                          width: `${seg.widthPercent}%`,
                          backgroundColor: seg.color
                        }}
                      >
                        {/* Audio Waveform Shim or Blank Card pattern */}
                        {seg.type === 'blank' ? (
                          <div className="absolute inset-0 pointer-events-none opacity-10 bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCI+CjxwYXRoIGQ9Ik0wIDIwTDIwIDBaIiBzdHJva2U9IiNmZmYiIHN0cm9rZS13aWR0aD0iMSIvPgo8L3N2Zz4=')] bg-repeat" />
                        ) : (
                          <div className="absolute bottom-0 left-0 right-0 h-full opacity-[0.03] bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMCAxMCIgcHJlc2VydmVBc3BlY3RSYXRpbz0ibm9uZSI+PHBhdGggZD0iTTAgNWw1LTUgNSA1di01SDB6IiBmaWxsPSIjZmZmIi8+PC9zdmc+')]" />
                        )}

                        {/* Transition Overlays */}
                        {seg.transitionIn && (
                          <div
                            className="absolute top-0 bottom-0 left-0 z-10 pointer-events-none"
                            style={{
                              width: `${Math.min(100, (seg.transitionIn.duration / duration) * 100)}%`,
                              background: getSegmentGradient(seg.transitionIn, true)
                            }}
                          />
                        )}

                        {seg.transitionOut && (
                          <div
                            className="absolute top-0 bottom-0 right-0 z-10 pointer-events-none"
                            style={{
                              width: `${Math.min(100, (seg.transitionOut.duration / duration) * 100)}%`,
                              background: getSegmentGradient(seg.transitionOut, false)
                            }}
                          />
                        )}

                        {/* Tracking data indicator bar */}
                        {seg.trackingData && seg.trackingData.length > 0 && (() => {
                          const segDuration = seg.endTime - seg.startTime;
                          if (segDuration <= 0) return null;
                          const firstT = seg.trackingData![0].time - seg.startTime;
                          const lastT = seg.trackingData![seg.trackingData!.length - 1].time - seg.startTime;
                          const leftPct = Math.max(0, (firstT / segDuration) * 100);
                          const widthPct = Math.min(100 - leftPct, ((lastT - firstT) / segDuration) * 100);
                          return (
                            <div
                              className="absolute top-0 h-[3px] bg-blue-400 rounded-b z-20 pointer-events-none"
                              style={{ left: `${leftPct}%`, width: `${Math.max(2, widthPct)}%` }}
                              title={`Tracking data: ${seg.trackingData!.length} frames`}
                            />
                          );
                        })()}

                        <div className="w-full h-full flex items-center px-2 pointer-events-none relative z-20 flex-col justify-center items-start">
                          {seg.type === 'blank' ? (
                            <>
                              <span className="text-[10px] font-bold text-white/50 truncate drop-shadow-md w-full">[ BLANK ]</span>
                              {seg.customText && (
                                <span className="text-[12px] font-bold text-white truncate drop-shadow-md w-full italic mt-1">{seg.customText}</span>
                              )}
                            </>
                          ) : (
                            <span className="text-[10px] font-bold text-white truncate drop-shadow-md w-full">{seg.description}</span>
                          )}
                          <div className="w-full flex items-center justify-between gap-1 mt-auto pb-1">
                            <span className="text-[8px] text-white/60 truncate font-mono">{(seg.endTime - seg.startTime).toFixed(1)}s</span>
                            {seg.type !== 'blank' && (() => {
                              const k = mediaSourceKind(seg.mediaId);
                              return k ? (
                                <span className={`shrink-0 px-1 rounded text-[7px] font-bold text-white leading-tight ${k.cls}`} title={k.title}>{k.label}</span>
                              ) : null;
                            })()}
                          </div>
                        </div>

                        {/* Drag Triggers */}
                        <div className="absolute inset-y-0 left-0 w-4 cursor-col-resize z-30 hover:bg-white/10" onMouseDown={(e) => startDrag(e, seg, 'leftTrim')} />
                        <div className="absolute inset-y-0 right-0 w-4 cursor-col-resize z-30 hover:bg-white/10" onMouseDown={(e) => startDrag(e, seg, 'rightTrim')} />
                      </div>
                    );
                  })}

                  {/* LAYER 2: OVERLAP ZONES */}
                  {overlapZones.filter(z => z.track === trackId).map((zone, i) => {
                    const def = zone.transition ? getTransitionDef(zone.transition.type) : null;
                    const catColor = def ? TRANSITION_CATEGORY_COLORS[def.category] : '#3b82f6';
                    let bgStyle = 'repeating-linear-gradient(45deg, #00000088, #00000088 10px, #ffffff22 10px, #ffffff22 20px)';
                    let borderStyle = '2px solid rgba(255,255,255,0.3)';
                    let label = '';
                    if (zone.transition) {
                      label = `${zone.transition.duration.toFixed(1)}s`;
                      bgStyle = `linear-gradient(90deg, ${catColor}15, ${catColor}50, ${catColor}15)`;
                      borderStyle = `2px solid ${catColor}`;
                    }

                    return (
                      <div
                        key={`overlap-${i}`}
                        className="absolute top-2 bottom-2 z-20 flex items-center justify-center cursor-pointer group/zone transition-all duration-200"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditTransition(zone.leftSegId, 'out', e.clientX, e.clientY);
                        }}
                        style={{
                          left: `${zone.left}%`,
                          width: `${zone.width}%`,
                          background: bgStyle,
                          borderTop: borderStyle,
                          borderBottom: borderStyle,
                          borderRadius: 4
                        }}
                        title={zone.transition ? `${def?.name || zone.transition.type} (${label})` : "Edit Transition"}
                      >
                        <div className="bg-black/80 rounded-full px-1.5 py-0.5 border border-white/30 shadow-lg transform transition-transform group-hover/zone:scale-110 flex items-center gap-1">
                          <span className="text-[9px] text-white">{def?.icon || '⇄'}</span>
                          {zone.transition && <span className="text-[8px] text-white/60">{label}</span>}
                        </div>
                      </div>
                    );
                  })}

                  {/* LAYER 3: HANDLES */}
                  {layoutSegments.filter(s => s.track === trackId && s.type !== 'audio').map((seg) => {
                    const segData = segments.find(s => s.id === seg.id);
                    const hasTransIn = !!segData?.transitionIn;
                    const hasTransOut = !!segData?.transitionOut;
                    const isBeingDragged = dragState !== null && (
                      dragState.id === seg.id || selectedSegmentIds.includes(seg.id)
                    );
                    return (
                    <React.Fragment key={`handles-${seg.id}`}>
                      {!hiddenHandles.has(`${seg.id}-in`) && (
                        <button
                          className={`absolute top-1 w-3.5 h-3.5 border shadow-md z-30 transform -translate-x-1/2 rotate-45 flex items-center justify-center cursor-pointer ${isBeingDragged ? '' : 'transition-all'} ${
                            hasTransIn
                              ? 'bg-cyan-400 border-cyan-600 opacity-90 hover:opacity-100 hover:scale-125'
                              : 'bg-white/70 border-gray-500 opacity-40 hover:opacity-100 hover:bg-blue-400 hover:border-blue-600 hover:scale-125'
                          }`}
                          style={{ left: `${seg.leftPercent}%` }}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => { e.stopPropagation(); onEditTransition(seg.id, 'in', e.clientX, e.clientY); }}
                          title={hasTransIn ? `Intro: ${segData?.transitionIn?.type}` : 'Add intro transition'}
                        >
                          <div className={`w-1 h-1 rounded-full ${hasTransIn ? 'bg-white' : 'bg-black/50'}`} />
                        </button>
                      )}
                      {!hiddenHandles.has(`${seg.id}-out`) && (
                        <button
                          className={`absolute top-1 w-3.5 h-3.5 border shadow-md z-30 transform -translate-x-1/2 rotate-45 flex items-center justify-center cursor-pointer ${isBeingDragged ? '' : 'transition-all'} ${
                            hasTransOut
                              ? 'bg-cyan-400 border-cyan-600 opacity-90 hover:opacity-100 hover:scale-125'
                              : 'bg-white/70 border-gray-500 opacity-40 hover:opacity-100 hover:bg-blue-400 hover:border-blue-600 hover:scale-125'
                          }`}
                          style={{ left: `${seg.leftPercent + seg.widthPercent}%` }}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => { e.stopPropagation(); onEditTransition(seg.id, 'out', e.clientX, e.clientY); }}
                          title={hasTransOut ? `Outro: ${segData?.transitionOut?.type}` : 'Add outro transition'}
                        >
                          <div className={`w-1 h-1 rounded-full ${hasTransOut ? 'bg-white' : 'bg-black/50'}`} />
                        </button>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); onDeleteSegment(seg.id); }}
                        className="absolute top-2 w-4 h-4 bg-red-600/80 hover:bg-red-600 rounded flex items-center justify-center z-30 text-white shadow-sm opacity-0 hover:opacity-100 transition-opacity"
                        style={{ left: `calc(${seg.leftPercent + seg.widthPercent}% - 18px)` }}
                      >
                        <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6M6 6l12 12" /></svg>
                      </button>
                    </React.Fragment>
                  );
                  })}
                </div>
              </div>
              )}

              {/* AUDIO TRACK — only render if track has audio segments (or is track 0) */}
              {showAudioTrack && (
              <div className="h-16 relative w-full flex bg-[#111111]">
                <div
                  className={`sticky left-0 w-12 min-w-[3rem] h-full border-r flex flex-col items-center justify-center gap-0.5 z-50 shadow-[2px_0_5px_rgba(0,0,0,0.2)] select-none transition-colors ${
                    selectedAudioTrack === trackId
                      ? 'bg-green-600/25 border-green-400 ring-1 ring-inset ring-green-400 text-green-200'
                      : 'bg-[#181818] border-[#333] text-green-500'
                  } ${trackDragState ? 'cursor-grabbing' : 'cursor-grab'}`}
                  onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setTrackContextMenu({ x: e.clientX, y: e.clientY, trackId }); }}
                  onMouseDown={(e) => { if (e.button !== 0) return; e.stopPropagation(); setTrackDragState({ sourceTrackId: trackId, sourceCategory: 'audio', initialY: e.clientY }); }}
                  onClick={(e) => { e.stopPropagation(); onSelectInsertTrack?.(null); setSelectedAudioTrack(prev => prev === trackId ? null : trackId); }}
                >
                  <span>A{trackId + 1}</span>
                  {selectedAudioTrack === trackId && (
                    <span className="text-[7px] text-green-300 leading-none">SELECTED</span>
                  )}
                </div>
                <div className="relative flex-1 h-full">
                  {/* Base Track Layout lines */}
                  <div className="absolute inset-x-0 top-1/2 h-[1px] bg-white/5" />

                  {/* AUDIO OVERLAP ZONES */}
                  {overlapZones.filter(z => z.track === trackId).map((zone, i) => {
                    // Only show for audio segment overlaps
                    const leftSeg = segments.find(s => s.id === zone.leftSegId);
                    if (!leftSeg || leftSeg.type !== 'audio') return null;
                    const curve = leftSeg.transitionOut?.audioCurve || 'linear';
                    return (
                      <div
                        key={`audio-overlap-${i}`}
                        className="absolute top-1 bottom-1 z-20 flex items-center justify-center cursor-pointer group/azone transition-all duration-200"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditTransition(zone.leftSegId, 'out', e.clientX, e.clientY);
                        }}
                        style={{
                          left: `${zone.left}%`,
                          width: `${zone.width}%`,
                          background: 'linear-gradient(90deg, rgba(34,197,94,0.08), rgba(34,197,94,0.25), rgba(34,197,94,0.08))',
                          borderTop: '2px solid rgba(34,197,94,0.5)',
                          borderBottom: '2px solid rgba(34,197,94,0.5)',
                          borderRadius: 4
                        }}
                        title={`Audio crossfade (${curve})`}
                      >
                        <div className="bg-black/80 rounded-full px-1.5 py-0.5 border border-green-500/40 shadow-lg transform transition-transform group-hover/azone:scale-110 flex items-center gap-1">
                          <span className="text-[9px] text-green-300">{curve === 'equalPower' ? '⚡' : '〰'}</span>
                          <span className="text-[8px] text-green-300/60">xfade</span>
                        </div>
                      </div>
                    );
                  })}

                  {layoutSegments.filter(s => {
                    if (s.track !== trackId) return false;
                    // Unlinked video segments (audioLinked:false) belong in V1, not A1.
                    // Only the separated audio-only segment (type:'audio') should appear in A1.
                    // This also handles the "deleted audio" case: video stays muted but A1 is empty.
                    return segmentHasAudioLane(s);
                  }).map((seg) => {
                    const isSelected = selectedSegmentIds.includes(seg.id);
                    const isUnlinked = seg.audioLinked === false || seg.type === 'audio';
                    const isAudioOnly = seg.type === 'audio';

                    // Find matching audio segment if this video segment has been unlinked
                    const audioSeg = isAudioOnly ? seg : (isUnlinked
                      ? segments.find(s => s.id === seg.linkedSegmentId && s.type === 'audio')
                      : null);
                    // For audio-only segments, check if the linked video segment is selected
                    const linkedVideoSelected = isAudioOnly && seg.linkedSegmentId
                      ? selectedSegmentIds.includes(seg.linkedSegmentId)
                      : false;

                    // Determine the actual segment to use for drag operations
                    // Only audio-only segments are independently draggable/trimmable
                    // Unlinked video segments in the A track just show as muted reference
                    const canDragAudio = isAudioOnly;
                    const dragTargetSeg = seg; // audio-only segments are already the right target

                    return (
                      <div
                        key={`a1-${seg.id}`}
                        className={`absolute top-1 bottom-1 group/audio ${
                          seg.type === 'blank'
                            ? 'bg-[#222222] border-[#333] cursor-pointer'
                            : canDragAudio
                              ? isSelected || linkedVideoSelected
                                ? 'bg-green-800/50 border-green-400/60 cursor-move'
                                : 'bg-green-900/40 border-green-400/40 border-dashed cursor-move'
                              : isSelected || linkedVideoSelected
                                ? 'bg-green-800/50 border-green-400/60 cursor-pointer'
                                : 'bg-green-900/30 border-green-500/30 cursor-pointer'
                        } border rounded overflow-hidden flex items-center justify-center transition-colors`}
                        style={{ left: `${seg.leftPercent}%`, width: `${seg.widthPercent}%` }}
                        onMouseDown={(e) => {
                          if (canDragAudio && seg.type !== 'blank') {
                            // Unlinked audio: use startDrag for move (enables drag & drop repositioning)
                            startDrag(e, dragTargetSeg, 'move');
                          } else {
                            e.stopPropagation();
                            const isMulti = e.ctrlKey || e.metaKey || e.shiftKey;
                            // Linked: select the parent video segment
                            onSegmentSelect(seg, isMulti);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (seg.type !== 'blank') {
                            setAudioContextMenu({ x: e.clientX, y: e.clientY, segId: seg.id });
                          }
                        }}
                      >
                        {/* Link/Unlink indicator */}
                        {seg.type !== 'blank' && (
                          <div className={`absolute top-0.5 left-1 z-20 text-[8px] ${isUnlinked ? 'text-yellow-400' : 'text-green-500/40'} opacity-0 group-hover/audio:opacity-100 transition-opacity`}>
                            {isUnlinked ? '⛓️‍💥' : '🔗'}
                          </div>
                        )}
                        {/* Trim handles + fade handles for unlinked/audio-only segments */}
                        {canDragAudio && seg.type !== 'blank' && (
                          <>
                            {/* Left trim handle */}
                            <div
                              className="absolute left-0 top-0 bottom-0 w-3 cursor-col-resize z-30 hover:bg-green-400/20 group/fadein"
                              title={seg.transitionIn ? `Fade In: ${seg.transitionIn.duration.toFixed(1)}s` : 'Drag to trim'}
                              onMouseDown={(e) => startDrag(e, dragTargetSeg, 'leftTrim')}
                            >
                              <div className={`absolute left-0 top-0 bottom-0 w-0.5 ${seg.transitionIn ? 'bg-green-400' : 'bg-green-400/0 group-hover/fadein:bg-green-400/60'}`} />
                            </div>
                            {/* Right trim handle */}
                            <div
                              className="absolute right-0 top-0 bottom-0 w-3 cursor-col-resize z-30 hover:bg-green-400/20 group/fadeout"
                              title={seg.transitionOut ? `Fade Out: ${seg.transitionOut.duration.toFixed(1)}s` : 'Drag to trim'}
                              onMouseDown={(e) => startDrag(e, dragTargetSeg, 'rightTrim')}
                            >
                              <div className={`absolute right-0 top-0 bottom-0 w-0.5 ${seg.transitionOut ? 'bg-green-400' : 'bg-green-400/0 group-hover/fadeout:bg-green-400/60'}`} />
                            </div>
                          </>
                        )}
                        {/* Audio Waveform */}
                        {seg.type !== 'blank' && (() => { const src = audioSourceFor(seg.mediaId); return src.hasAudio ? (
                          <WaveformCanvas
                            mediaId={seg.mediaId}
                            file={src.file}
                            youtubeVideoId={src.youtubeVideoId}
                            url={src.url}
                            startTime={seg.startTime}
                            endTime={seg.endTime}
                          />
                        ) : (
                          <div className="absolute inset-0 opacity-40 bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMCAxMCIgcHJlc2VydmVBc3BlY3RSYXRpbz0ibm9uZSI+PHBhdGggZD0iTTAgNWw1LTUgNSA1di01SDB6IiBmaWxsPSIjZmZmIi8+PC9zdmc+')]" style={{ backgroundSize: '10px 100%' }} />
                        ); })()}
                        {/* Hide the clip name on LINKED audio — it duplicates the
                            video clip's own name. Keep it for blank and for
                            unlinked/standalone audio so those stay identifiable. */}
                        {(seg.type === 'blank' || isUnlinked) && (
                          <span className="text-[10px] text-white/50 relative z-10 pointer-events-none">{seg.type === 'blank' ? 'No Audio' : seg.description}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              )}

            </div>
          );
          })}

          {/* AUDIO-ONLY TRACKS — rendered below all video tracks (or above, if audioSectionFirst) */}
          {!audioSectionFirst && visibleAudioOnlyTrackIds.map((trackId, idx) => (
            <div key={`audio-track-group-${trackId}`} data-track-id={trackId} data-track-category="audio" className={`relative flex flex-col w-full border-b transition-colors ${trackDropTarget?.trackId === trackId && trackDropTarget.category === 'audio' ? 'bg-green-500/15 border-[#333]' : 'border-[#333]'}`}>
              {trackDropTarget?.trackId === trackId && trackDropTarget.category === 'audio' && (
                <div className={`pointer-events-none absolute left-0 right-0 h-[3px] bg-green-400 z-30 ${trackDropTarget.position === 'above' ? 'top-0' : 'bottom-0'}`} />
              )}
              <div className="h-16 relative w-full flex bg-[#111111]">
                <div
                  className={`sticky left-0 w-12 min-w-[3rem] h-full border-r flex flex-col items-center justify-center gap-0.5 z-50 shadow-[2px_0_5px_rgba(0,0,0,0.2)] select-none transition-colors ${
                    selectedAudioTrack === trackId
                      ? 'bg-green-600/25 border-green-400 ring-1 ring-inset ring-green-400 text-green-200'
                      : 'bg-[#181818] border-[#333] text-green-500'
                  } ${trackDragState ? 'cursor-grabbing' : 'cursor-grab'}`}
                  onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setTrackContextMenu({ x: e.clientX, y: e.clientY, trackId }); }}
                  onMouseDown={(e) => { if (e.button !== 0) return; e.stopPropagation(); setTrackDragState({ sourceTrackId: trackId, sourceCategory: 'audio', initialY: e.clientY }); }}
                  onClick={(e) => { e.stopPropagation(); onSelectInsertTrack?.(null); setSelectedAudioTrack(prev => prev === trackId ? null : trackId); }}
                >
                  <span>A{idx + 1 + videoTrackIds.length}</span>
                  {selectedAudioTrack === trackId && (
                    <span className="text-[7px] text-green-300 leading-none">SELECTED</span>
                  )}
                </div>
                <div className="relative flex-1 h-full">
                  <div className="absolute inset-x-0 top-1/2 h-[1px] bg-white/5" />

                  {/* AUDIO OVERLAP ZONES */}
                  {overlapZones.filter(z => z.track === trackId).map((zone, i) => {
                    const leftSeg = segments.find(s => s.id === zone.leftSegId);
                    if (!leftSeg || leftSeg.type !== 'audio') return null;
                    const curve = leftSeg.transitionOut?.audioCurve || 'linear';
                    return (
                      <div
                        key={`audio-overlap-${i}`}
                        className="absolute top-1 bottom-1 z-20 flex items-center justify-center cursor-pointer group/azone transition-all duration-200"
                        onClick={(e) => { e.stopPropagation(); onEditTransition(zone.leftSegId, 'out', e.clientX, e.clientY); }}
                        style={{
                          left: `${zone.left}%`, width: `${zone.width}%`,
                          background: 'linear-gradient(90deg, rgba(34,197,94,0.08), rgba(34,197,94,0.25), rgba(34,197,94,0.08))',
                          borderTop: '2px solid rgba(34,197,94,0.5)', borderBottom: '2px solid rgba(34,197,94,0.5)', borderRadius: 4
                        }}
                        title={`Audio crossfade (${curve})`}
                      >
                        <div className="bg-black/80 rounded-full px-1.5 py-0.5 border border-green-500/40 shadow-lg transform transition-transform group-hover/azone:scale-110 flex items-center gap-1">
                          <span className="text-[9px] text-green-300">{curve === 'equalPower' ? '⚡' : '〰'}</span>
                          <span className="text-[8px] text-green-300/60">xfade</span>
                        </div>
                      </div>
                    );
                  })}

                  {layoutSegments.filter(s => s.track === trackId && s.type === 'audio').map((seg) => {
                    const isSelected = selectedSegmentIds.includes(seg.id);
                    return (
                      <div
                        key={`ao-${seg.id}`}
                        className={`absolute top-1 bottom-1 group/audio ${
                          isSelected
                            ? 'bg-green-800/50 border-green-400/60 cursor-move'
                            : 'bg-green-900/40 border-green-400/40 border-dashed cursor-move'
                        } border rounded overflow-hidden flex items-center justify-center transition-colors`}
                        style={{ left: `${seg.leftPercent}%`, width: `${seg.widthPercent}%` }}
                        onMouseDown={(e) => startDrag(e, seg, 'move')}
                        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setAudioContextMenu({ x: e.clientX, y: e.clientY, segId: seg.id }); }}
                      >
                        <div className="absolute left-0 top-0 bottom-0 w-3 cursor-col-resize z-30 hover:bg-green-400/20" onMouseDown={(e) => startDrag(e, seg, 'leftTrim')} />
                        <div className="absolute right-0 top-0 bottom-0 w-3 cursor-col-resize z-30 hover:bg-green-400/20" onMouseDown={(e) => startDrag(e, seg, 'rightTrim')} />
                        {(() => { const src = audioSourceFor(seg.mediaId); return src.hasAudio ? (
                          <WaveformCanvas mediaId={seg.mediaId} file={src.file} youtubeVideoId={src.youtubeVideoId} url={src.url} startTime={seg.startTime} endTime={seg.endTime} />
                        ) : (
                          <div className="absolute inset-0 opacity-40 bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMCAxMCIgcHJlc2VydmVBc3BlY3RSYXRpbz0ibm9uZSI+PHBhdGggZD0iTTAgNWw1LTUgNSA1di01SDB6IiBmaWxsPSIjZmZmIi8+PC9zdmc+')] " style={{ backgroundSize: '10px 100%' }} />
                        ); })()}
                        <span className="text-[10px] text-white/50 relative z-10 pointer-events-none">{seg.description}</span>
                      </div>
                    );
                  })}
                  {!layoutSegments.some(s => s.track === trackId && s.type === 'audio') && draggedSegment?.type === 'audio' && (
                    <div className="absolute inset-1 rounded border border-dashed border-green-500/25 bg-green-500/5 flex items-center justify-center pointer-events-none">
                      <span className="text-[10px] text-green-300/45 font-semibold">Drop audio here</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}

          {/* PLAYHEAD */}
          <div className="absolute top-0 bottom-0 w-[2px] bg-red-500 z-[80] pointer-events-none shadow-[0_0_10px_rgba(239,68,68,0.8)]" style={{ left: `calc(3rem + (100% - 3rem) * ${(currentTime / (duration || 1))})` }}>
            <div className="w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[8px] border-t-red-500 absolute -top-0 left-1/2 transform -translate-x-1/2" />
            <div className="absolute top-2 left-2 text-[10px] bg-red-500 text-white px-1 rounded font-mono font-bold opacity-0 group-hover:opacity-100 transition-opacity">{currentTime.toFixed(2)}s</div>
          </div>
        </div>
      </div>

      {/* Audio Context Menu */}
      {audioContextMenu && (
        <>
          <div className="fixed inset-0 z-[200]" onClick={() => setAudioContextMenu(null)} onContextMenu={(e) => { e.preventDefault(); setAudioContextMenu(null); }} />
          <div
            className="fixed z-[201] bg-[#1e1e1e] border border-[#444] rounded-lg shadow-xl py-1 min-w-[160px]"
            style={{ left: audioContextMenu.x, top: audioContextMenu.y }}
          >
            {(() => {
              const seg = segments.find(s => s.id === audioContextMenu.segId);
              if (!seg) return null;
              const isUnlinked = seg.audioLinked === false || seg.type === 'audio';
              return (
                <>
                  {!isUnlinked && onUnlinkAudio && (
                    <button
                      className="w-full px-3 py-1.5 text-left text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      onClick={() => { onUnlinkAudio(audioContextMenu.segId); setAudioContextMenu(null); }}
                    >
                      <span>⛓️‍💥</span> Unlink Audio
                    </button>
                  )}
                  {isUnlinked && onRelinkAudio && (
                    <button
                      className="w-full px-3 py-1.5 text-left text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      onClick={() => { onRelinkAudio(audioContextMenu.segId); setAudioContextMenu(null); }}
                    >
                      <span>🔗</span> Link Audio
                    </button>
                  )}
                  <div className="border-t border-[#333] my-1" />
                  <button
                    className="w-full px-3 py-1.5 text-left text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                    onClick={() => {
                      if (seg) onSegmentSelect(seg, false);
                      setAudioContextMenu(null);
                    }}
                  >
                    <span>🔊</span> Select Audio
                  </button>
                </>
              );
            })()}
          </div>
        </>
      )}

      {/* Track Context Menu */}
      {trackContextMenu && (
        <>
          <div className="fixed inset-0 z-[200]" onClick={() => setTrackContextMenu(null)} onContextMenu={(e) => { e.preventDefault(); setTrackContextMenu(null); }} />
          <div
            className="fixed z-[201] bg-[#1e1e1e] border border-[#444] rounded-lg shadow-xl py-1 min-w-[160px]"
            style={{ left: trackContextMenu.x, top: trackContextMenu.y }}
          >
            {trackContextMenu.trackId !== 0 ? (
              <button
                className="w-full px-3 py-1.5 text-left text-xs text-red-400 hover:bg-white/10 flex items-center gap-2"
                onClick={() => { onDeleteTrack?.(trackContextMenu.trackId); setTrackContextMenu(null); }}
              >
                <span>🗑️</span> Delete Track {trackContextMenu.trackId + 1}
              </button>
            ) : (
              <div className="px-3 py-1.5 text-xs text-gray-500 italic">Cannot delete primary track</div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default Timeline;
