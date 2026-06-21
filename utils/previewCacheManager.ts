import type { MediaItem, Segment } from '../types';

export type PreviewCacheReason = 'cut' | 'graph';

export interface PreviewCacheRange {
  id: string;
  label: string;
  start: number;
  end: number;
  reason: PreviewCacheReason;
}

export interface PreviewCacheSummary {
  status: 'idle' | 'caching' | 'ready' | 'cancelled' | 'error';
  cachedFrames: number;
  totalFrames: number;
  activeLabel?: string;
  error?: string;
}

interface CachedFrame {
  bitmap: ImageBitmap;
  timelineTime: number;
  segmentId: string;
  signature: string;
  width: number;
  height: number;
}

interface CacheRangesOptions {
  ranges: PreviewCacheRange[];
  segments: Segment[];
  mediaItems: MediaItem[];
  signature: string;
  fps?: number;
  maxWidth?: number;
  onProgress?: (summary: PreviewCacheSummary) => void;
}

const visualSegment = (seg: Segment) => seg.type !== 'audio' && seg.type !== 'blank';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const frameKey = (signature: string, segmentId: string, timelineTime: number, maxWidth: number) =>
  `${signature}:${segmentId}:${timelineTime.toFixed(3)}:${maxWidth}`;

const waitForVideoReady = (video: HTMLVideoElement): Promise<void> => {
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
    };
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Could not load video for preview cache.'));
    };
    video.addEventListener('loadedmetadata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
  });
};

const seekVideo = (video: HTMLVideoElement, time: number): Promise<void> => {
  if (Math.abs(video.currentTime - time) < 0.002 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', done);
      clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, 500);
    video.addEventListener('seeked', done, { once: true });
    video.currentTime = time;
  });
};

export const makePreviewCacheSignature = (
  segments: Segment[],
  globalKeyframes: unknown,
  sequenceColorKeyframes: unknown,
  maskLayers: unknown,
) => {
  const payload = JSON.stringify({
    segments: segments.map(seg => ({
      id: seg.id,
      mediaId: seg.mediaId,
      type: seg.type,
      track: seg.track,
      timelineStart: Number(seg.timelineStart.toFixed(3)),
      startTime: Number(seg.startTime.toFixed(3)),
      endTime: Number(seg.endTime.toFixed(3)),
      keyframes: seg.keyframes,
      colorCorrection: seg.colorCorrection,
      colorGrading: seg.colorGrading,
      transitionIn: seg.transitionIn,
      transitionOut: seg.transitionOut,
    })),
    globalKeyframes,
    sequenceColorKeyframes,
    maskLayers,
  });

  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

export const buildCutPreviewRanges = (
  segments: Segment[],
  beforeSec = 0.5,
  afterSec = 1,
): PreviewCacheRange[] => {
  const ranges: PreviewCacheRange[] = [];
  const byTrack = new Map<number, Segment[]>();
  segments.filter(visualSegment).forEach(seg => {
    const track = seg.track || 0;
    byTrack.set(track, [...(byTrack.get(track) || []), seg]);
  });

  byTrack.forEach((trackSegments, track) => {
    const sorted = [...trackSegments].sort((a, b) => a.timelineStart - b.timelineStart);
    for (let i = 0; i < sorted.length - 1; i++) {
      const left = sorted[i];
      const right = sorted[i + 1];
      const leftEnd = left.timelineStart + (left.endTime - left.startTime);
      const gap = right.timelineStart - leftEnd;
      if (Math.abs(gap) > 0.2) continue;

      const cutTime = Math.max(leftEnd, right.timelineStart);
      const rangeStart = Math.max(0, cutTime - beforeSec);
      const rangeEnd = cutTime + afterSec;
      ranges.push({
        id: `cut-${track}-${left.id}-${right.id}-${cutTime.toFixed(3)}`,
        label: `Track ${track + 1} cut @ ${cutTime.toFixed(2)}s`,
        start: rangeStart,
        end: rangeEnd,
        reason: 'cut',
      });
    }
  });

  return ranges.sort((a, b) => a.start - b.start);
};

export class PreviewCacheManager {
  private frames = new Map<string, CachedFrame>();
  private videos = new Map<string, HTMLVideoElement>();
  private generation = 0;
  private summary: PreviewCacheSummary = { status: 'idle', cachedFrames: 0, totalFrames: 0 };

  getSummary() {
    return this.summary;
  }

  clear() {
    this.generation++;
    this.frames.forEach(frame => frame.bitmap.close());
    this.frames.clear();
    this.summary = { status: 'idle', cachedFrames: 0, totalFrames: 0 };
  }

  cancel() {
    this.generation++;
    this.summary = { ...this.summary, status: 'cancelled' };
  }

  // Look up the closest cached frame for a timeline time. Used by the playback
  // overlay so playback can paint a cached frame instead of decoding live video.
  // Visual-only: returns the raw (untransformed) frame bitmap + dimensions.
  getFrameAt(
    timelineTime: number,
    signature: string,
    segmentId?: string,
    toleranceSec = 0.05,
  ): CachedFrame | null {
    let best: CachedFrame | null = null;
    let bestDelta = toleranceSec;
    for (const frame of this.frames.values()) {
      if (frame.signature !== signature) continue;
      if (segmentId && frame.segmentId !== segmentId) continue;
      const delta = Math.abs(frame.timelineTime - timelineTime);
      if (delta <= bestDelta) {
        bestDelta = delta;
        best = frame;
      }
    }
    return best;
  }

  getRangeStatus(range: PreviewCacheRange, signature: string, fps = 12, maxWidth = 640) {
    const expected = Math.max(1, Math.ceil((range.end - range.start) * fps));
    let cached = 0;
    for (let i = 0; i < expected; i++) {
      const t = range.start + i / fps;
      for (const frame of this.frames.values()) {
        if (frame.signature === signature && frame.width <= maxWidth && Math.abs(frame.timelineTime - t) < 0.045) {
          cached++;
          break;
        }
      }
    }
    if (cached >= expected * 0.75) return 'ready';
    if (cached > 0) return 'partial';
    return 'empty';
  }

  async cacheRanges(options: CacheRangesOptions): Promise<PreviewCacheSummary> {
    const generation = ++this.generation;
    const fps = options.fps ?? 12;
    const maxWidth = options.maxWidth ?? 640;
    const mediaById = new Map(options.mediaItems.map(item => [item.id, item]));
    const visualSegments = options.segments.filter(visualSegment);
    const jobs: Array<{ range: PreviewCacheRange; segment: Segment; timelineTime: number; sourceTime: number }> = [];

    for (const range of options.ranges) {
      const frames = Math.max(1, Math.ceil((range.end - range.start) * fps));
      for (let i = 0; i < frames; i++) {
        const timelineTime = range.start + i / fps;
        const segment = visualSegments.find(seg => {
          const end = seg.timelineStart + (seg.endTime - seg.startTime);
          return timelineTime >= seg.timelineStart && timelineTime < end;
        });
        if (!segment) continue;
        const sourceTime = segment.startTime + (timelineTime - segment.timelineStart);
        jobs.push({ range, segment, timelineTime, sourceTime });
      }
    }

    this.summary = {
      status: jobs.length ? 'caching' : 'ready',
      cachedFrames: 0,
      totalFrames: jobs.length,
      activeLabel: options.ranges[0]?.label,
    };
    options.onProgress?.(this.summary);

    const scratch = document.createElement('canvas');
    const ctx = scratch.getContext('2d');
    if (!ctx) {
      this.summary = { status: 'error', cachedFrames: 0, totalFrames: jobs.length, error: 'Canvas unavailable.' };
      options.onProgress?.(this.summary);
      return this.summary;
    }

    try {
      for (const job of jobs) {
        if (generation !== this.generation) {
          this.summary = { ...this.summary, status: 'cancelled' };
          options.onProgress?.(this.summary);
          return this.summary;
        }

        const key = frameKey(options.signature, job.segment.id, job.timelineTime, maxWidth);
        if (this.frames.has(key)) {
          this.summary = { ...this.summary, cachedFrames: this.summary.cachedFrames + 1, activeLabel: job.range.label };
          options.onProgress?.(this.summary);
          continue;
        }

        const media = mediaById.get(job.segment.mediaId);
        if (!media?.url || media.isImage) continue;

        let video = this.videos.get(media.id);
        if (!video) {
          video = document.createElement('video');
          video.crossOrigin = 'anonymous';
          video.muted = true;
          video.playsInline = true;
          video.preload = 'auto';
          video.src = media.url;
          this.videos.set(media.id, video);
        }

        await waitForVideoReady(video);
        await seekVideo(video, clamp(job.sourceTime, 0, Math.max(0, video.duration || job.sourceTime)));
        if (!video.videoWidth || !video.videoHeight) continue;

        const scale = Math.min(1, maxWidth / video.videoWidth);
        scratch.width = Math.max(1, Math.round(video.videoWidth * scale));
        scratch.height = Math.max(1, Math.round(video.videoHeight * scale));
        ctx.drawImage(video, 0, 0, scratch.width, scratch.height);

        const bitmap = await createImageBitmap(scratch);
        this.frames.set(key, {
          bitmap,
          timelineTime: job.timelineTime,
          segmentId: job.segment.id,
          signature: options.signature,
          width: scratch.width,
          height: scratch.height,
        });

        this.summary = { ...this.summary, cachedFrames: this.summary.cachedFrames + 1, activeLabel: job.range.label };
        options.onProgress?.(this.summary);
      }

      this.summary = { ...this.summary, status: 'ready', activeLabel: undefined };
      options.onProgress?.(this.summary);
      return this.summary;
    } catch (error) {
      this.summary = {
        status: 'error',
        cachedFrames: this.summary.cachedFrames,
        totalFrames: jobs.length,
        error: error instanceof Error ? error.message : String(error),
      };
      options.onProgress?.(this.summary);
      return this.summary;
    }
  }
}
