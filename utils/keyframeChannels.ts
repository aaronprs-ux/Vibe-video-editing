import type { ChannelDef, ClipKeyframe, HyperframesDSL } from '../types';
import { bezierInterp, getInterpolatedTransform } from './interpolation';

export const BUILTIN_CHANNELS: ChannelDef[] = [
  { id: 'translateX', label: 'X Position', color: '#ff4444', defaultValue: 0, unit: '%', step: 0.1, namedField: 'translateX' },
  { id: 'translateY', label: 'Y Position', color: '#44ff44', defaultValue: 0, unit: '%', step: 0.1, namedField: 'translateY' },
  { id: 'scale', label: 'Scale', color: '#3b82f6', defaultValue: 1, unit: 'x', step: 0.01, namedField: 'scale' },
  { id: 'rotation', label: 'Rotation', color: '#f97316', defaultValue: 0, unit: 'deg', step: 0.1, namedField: 'rotation' },
  { id: 'volume', label: 'Volume', color: '#fbbf24', defaultValue: 1, step: 0.01, namedField: 'volume' },
  { id: 'pivotX', label: 'Pivot X', color: '#06b6d4', defaultValue: 50, unit: '%', step: 0.5, namedField: 'pivotX' },
  { id: 'pivotY', label: 'Pivot Y', color: '#8b5cf6', defaultValue: 50, unit: '%', step: 0.5, namedField: 'pivotY' },
];

export function templateChannelsFromDSL(dsl?: HyperframesDSL): ChannelDef[] {
  const channels = dsl?.manifest?.graphChannels ?? [];
  return channels.map(ch => ({
    id: ch.id,
    label: ch.label,
    color: ch.color ?? '#a78bfa',
    defaultValue: ch.defaultValue,
    min: ch.min,
    max: ch.max,
    step: ch.step,
    unit: ch.unit,
    path: ch.path,
  }));
}

export function channelValue(kf: ClipKeyframe, channel: ChannelDef): number {
  if (channel.namedField) {
    const transform = getInterpolatedTransform([kf], kf.time) as any;
    return transform[channel.namedField] ?? channel.defaultValue;
  }
  return kf.values?.[channel.id] ?? channel.defaultValue;
}

export function writeChannelValue(kf: ClipKeyframe, channel: ChannelDef, value: number): ClipKeyframe {
  if (channel.namedField) {
    return { ...kf, [channel.namedField]: value };
  }
  return { ...kf, values: { ...(kf.values ?? {}), [channel.id]: value } };
}

export function getInterpolatedChannelValue(
  keyframes: ClipKeyframe[] | undefined,
  clipTime: number,
  channel: ChannelDef,
): number {
  if (channel.namedField) {
    return (getInterpolatedTransform(keyframes, clipTime) as any)[channel.namedField] ?? channel.defaultValue;
  }
  if (!keyframes?.length) return channel.defaultValue;
  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  const read = (kf: ClipKeyframe) => kf.values?.[channel.id] ?? channel.defaultValue;

  if (clipTime <= sorted[0].time) return read(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (clipTime >= last.time) return read(last);

  let prev = sorted[0];
  let next = sorted[1];
  for (let i = 0; i < sorted.length - 1; i++) {
    if (clipTime >= sorted[i].time && clipTime < sorted[i + 1].time) {
      prev = sorted[i];
      next = sorted[i + 1];
      break;
    }
  }

  return bezierInterp(
    read(prev),
    read(next),
    prev.time,
    next.time,
    clipTime,
    prev.keyframeConfig?.[channel.id],
    next.keyframeConfig?.[channel.id],
  );
}

export function resolveHyperframesDSLChannels(
  dsl: HyperframesDSL,
  keyframes: ClipKeyframe[] | undefined,
  clipTime: number,
): HyperframesDSL {
  const channels = templateChannelsFromDSL(dsl).filter(ch => ch.path);
  if (!channels.length || !keyframes?.length) return dsl;
  let next: any = JSON.parse(JSON.stringify(dsl));
  for (const channel of channels) {
    next = setByPath(next, channel.path!, getInterpolatedChannelValue(keyframes, clipTime, channel));
  }
  return next;
}

function setByPath(obj: any, path: string, value: number): any {
  const parts = path.split('.');
  const root = Array.isArray(obj) ? [...obj] : { ...obj };
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parseKey(parts[i]);
    const nextKey = parseKey(parts[i + 1]);
    const prev = cur[key];
    cur[key] = Array.isArray(prev) ? [...prev] : prev && typeof prev === 'object' ? { ...prev } : typeof nextKey === 'number' ? [] : {};
    cur = cur[key];
  }
  cur[parseKey(parts[parts.length - 1])] = value;
  return root;
}

function parseKey(key: string): string | number {
  return /^\d+$/.test(key) ? Number(key) : key;
}
