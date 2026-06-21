// Shared spline-mask geometry + canvas application, used by BOTH the editor
// preview (App.tsx) and the export renderer (services/offlineRenderer.ts) so the
// two can't diverge. Mask vertices are in percent (0-100) of the output frame.

import type { SplineMaskLayer, ChannelDef } from '../types';
import { getInterpolatedChannelValue } from './keyframeChannels';

export const maskChannelsFor = (mask?: SplineMaskLayer | null): ChannelDef[] => {
  if (!mask) return [];
  const vertexChannels = mask.vertices.flatMap((vertex, index) => ([
    { id: `vertex_${vertex.id}_x`, label: `P${index + 1} X`, color: '#38bdf8', defaultValue: vertex.x, unit: '%', step: 0.5 },
    { id: `vertex_${vertex.id}_y`, label: `P${index + 1} Y`, color: '#f472b6', defaultValue: vertex.y, unit: '%', step: 0.5 },
    { id: `vertex_${vertex.id}_handle_in_x`, label: `P${index + 1} In X`, color: '#fde68a', defaultValue: vertex.handleInX ?? 0, unit: '%', step: 0.5 },
    { id: `vertex_${vertex.id}_handle_in_y`, label: `P${index + 1} In Y`, color: '#fbbf24', defaultValue: vertex.handleInY ?? 0, unit: '%', step: 0.5 },
    { id: `vertex_${vertex.id}_handle_out_x`, label: `P${index + 1} Out X`, color: '#bef264', defaultValue: vertex.handleOutX ?? 0, unit: '%', step: 0.5 },
    { id: `vertex_${vertex.id}_handle_out_y`, label: `P${index + 1} Out Y`, color: '#84cc16', defaultValue: vertex.handleOutY ?? 0, unit: '%', step: 0.5 },
  ] as ChannelDef[]));
  return [
    ...vertexChannels,
    { id: 'mask_feather', label: 'Feather', color: '#facc15', defaultValue: mask.feather, unit: 'px', step: 1 },
    { id: 'mask_opacity', label: 'Opacity', color: '#34d399', defaultValue: mask.opacity, unit: '%', step: 1 },
  ];
};

// Resolve a mask's animated values at a given clip time (vertices, feather, opacity).
export const maskValueAtTime = (mask: SplineMaskLayer, clipTime: number): SplineMaskLayer => {
  if (!mask.keyframes?.length) return mask;
  const channels = maskChannelsFor(mask);
  const channelMap = new Map(channels.map(ch => [ch.id, ch]));
  return {
    ...mask,
    feather: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get('mask_feather')!),
    opacity: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get('mask_opacity')!),
    vertices: mask.vertices.map(vertex => ({
      ...vertex,
      x: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get(`vertex_${vertex.id}_x`)!),
      y: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get(`vertex_${vertex.id}_y`)!),
      handleInX: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get(`vertex_${vertex.id}_handle_in_x`)!),
      handleInY: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get(`vertex_${vertex.id}_handle_in_y`)!),
      handleOutX: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get(`vertex_${vertex.id}_handle_out_x`)!),
      handleOutY: getInterpolatedChannelValue(mask.keyframes, clipTime, channelMap.get(`vertex_${vertex.id}_handle_out_y`)!),
    })),
  };
};

const traceMaskPath = (
  ctx: CanvasRenderingContext2D,
  mask: SplineMaskLayer,
  width: number,
  height: number,
): void => {
  const [first, ...rest] = mask.vertices;
  ctx.beginPath();
  ctx.moveTo((first.x / 100) * width, (first.y / 100) * height);
  let prev = first;
  for (const vertex of rest) {
    ctx.bezierCurveTo(
      ((prev.x + (prev.handleOutX ?? 0)) / 100) * width,
      ((prev.y + (prev.handleOutY ?? 0)) / 100) * height,
      ((vertex.x + (vertex.handleInX ?? 0)) / 100) * width,
      ((vertex.y + (vertex.handleInY ?? 0)) / 100) * height,
      (vertex.x / 100) * width,
      (vertex.y / 100) * height,
    );
    prev = vertex;
  }
  ctx.bezierCurveTo(
    ((prev.x + (prev.handleOutX ?? 0)) / 100) * width,
    ((prev.y + (prev.handleOutY ?? 0)) / 100) * height,
    ((first.x + (first.handleInX ?? 0)) / 100) * width,
    ((first.y + (first.handleInY ?? 0)) / 100) * height,
    (first.x / 100) * width,
    (first.y / 100) * height,
  );
  ctx.closePath();
};

// Set the current path to the mask's closed bezier shape and clip to it.
export const applyMaskClipToCanvas = (
  ctx: CanvasRenderingContext2D,
  mask: SplineMaskLayer | null | undefined,
  width: number,
  height: number,
): void => {
  if (!mask || mask.vertices.length < 3) return;
  traceMaskPath(ctx, mask, width, height);
  ctx.clip();
};

export const compositeCanvasWithMask = (
  destCtx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  mask: SplineMaskLayer | null | undefined,
  width: number,
  height: number,
): void => {
  if (!mask || mask.vertices.length < 3) {
    destCtx.drawImage(sourceCanvas, 0, 0);
    return;
  }

  const opacity = Math.max(0, Math.min(1, mask.opacity / 100));
  if ((mask.feather || 0) <= 0) {
    destCtx.save();
    applyMaskClipToCanvas(destCtx, mask, width, height);
    destCtx.globalAlpha = opacity;
    destCtx.drawImage(sourceCanvas, 0, 0);
    destCtx.restore();
    return;
  }

  const contentCanvas = document.createElement('canvas');
  contentCanvas.width = width;
  contentCanvas.height = height;
  const contentCtx = contentCanvas.getContext('2d')!;
  contentCtx.drawImage(sourceCanvas, 0, 0);

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = width;
  maskCanvas.height = height;
  const maskCtx = maskCanvas.getContext('2d')!;
  maskCtx.save();
  maskCtx.filter = `blur(${Math.max(0.1, mask.feather / 2)}px)`;
  maskCtx.fillStyle = `rgba(255,255,255,${opacity})`;
  traceMaskPath(maskCtx, mask, width, height);
  maskCtx.fill();
  maskCtx.restore();

  contentCtx.globalCompositeOperation = 'destination-in';
  contentCtx.drawImage(maskCanvas, 0, 0);
  contentCtx.globalCompositeOperation = 'source-over';
  destCtx.drawImage(contentCanvas, 0, 0);
};

// Find the active, drawable mask for a segment at a given clip time.
export const activeMaskForSegmentAtTime = (
  maskLayers: SplineMaskLayer[] | undefined,
  segmentId: string,
  clipTime: number,
): SplineMaskLayer | null => {
  const mask = (maskLayers || []).find(
    m => m.segmentId === segmentId && m.enabled !== false && m.vertices.length >= 3,
  );
  if (!mask) return null;
  return maskValueAtTime(mask, Math.max(0, clipTime));
};
