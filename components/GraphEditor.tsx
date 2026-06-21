import React, { useRef, useEffect, useState, useCallback } from 'react';
import { Segment, ClipKeyframe, KeyframeConfig, ChannelDef } from '../types';
import { bezierInterp, getInterpolatedTransform } from '../utils/interpolation';
import { BUILTIN_CHANNELS, channelValue, getInterpolatedChannelValue, writeChannelValue } from '../utils/keyframeChannels';

interface GraphEditorProps {
    visible: boolean;
    onClose: () => void;
    segment: Segment | null;
    segmentDuration: number;
    currentTime: number; // Relative to clip start (or timeline time for global)
    onSeek: (clipTime: number) => void;
    onUpdateKeyframes: (keyframes: ClipKeyframe[]) => void;
    keyframes?: ClipKeyframe[]; // External keyframes (for global transform)
    isGlobalMode?: boolean; // True when editing global transform
    fps?: number;
    targetLabel?: string;
    channels?: ChannelDef[];
}

type ChannelType = string;
const BUILTIN_BY_ID = new Map(BUILTIN_CHANNELS.map(ch => [ch.id, ch]));
const fallbackChannel = (id: string): ChannelDef => BUILTIN_BY_ID.get(id) ?? {
    id,
    label: id,
    color: '#a78bfa',
    defaultValue: 0,
};

const kfVal = (kf: ClipKeyframe, ch: ChannelType): number => channelValue(kf, fallbackChannel(ch));

// ===== Ramer-Douglas-Peucker Simplification =====
function rdpSimplify(kfs: ClipKeyframe[], tolerance: number, channels: Set<ChannelType>): ClipKeyframe[] {
    if (kfs.length <= 2) return kfs;
    const start = kfs[0], end = kfs[kfs.length - 1];
    const dt = end.time - start.time;
    if (dt <= 0) return [start, end];

    let maxDist = 0, maxIdx = 0;
    for (let i = 1; i < kfs.length - 1; i++) {
        const t = (kfs[i].time - start.time) / dt;
        let err = 0;
        for (const ch of channels) {
            const interp = kfVal(start, ch) + t * (kfVal(end, ch) - kfVal(start, ch));
            err = Math.max(err, Math.abs(kfVal(kfs[i], ch) - interp));
        }
        if (err > maxDist) { maxDist = err; maxIdx = i; }
    }
    if (maxDist > tolerance) {
        const left = rdpSimplify(kfs.slice(0, maxIdx + 1), tolerance, channels);
        const right = rdpSimplify(kfs.slice(maxIdx), tolerance, channels);
        return [...left.slice(0, -1), ...right];
    }
    return [start, end];
}

// ===== Gaussian Keyframe Smoothing =====
function smoothKeyframeValues(
    keyframes: ClipKeyframe[],
    selectedTimes: Set<string>, // empty = smooth ALL keyframes
    amount: number,             // 0–100
    channels: Set<ChannelType>
): ClipKeyframe[] {
    const sorted = [...keyframes].sort((a, b) => a.time - b.time);
    const n = sorted.length;
    if (n < 3 || amount === 0) return sorted;

    // amount 0–100 → radius 1 to n/3 frames
    const maxRadius = Math.max(2, Math.floor(n / 3));
    const radius = Math.max(1, Math.round((amount / 100) * maxRadius));
    const sigma = radius / 2.0;

    return sorted.map((kf, i) => {
        const key = kf.time.toFixed(3);
        // If specific keys are targeted, skip non-selected ones
        if (selectedTimes.size > 0 && !selectedTimes.has(key)) return kf;

        const newKf = { ...kf };
        for (const ch of channels) {
            let wSum = 0, wTotal = 0;
            for (let j = Math.max(0, i - radius); j <= Math.min(n - 1, i + radius); j++) {
                const dist = Math.abs(i - j);
                const w = Math.exp(-(dist * dist) / (2 * sigma * sigma));
                wSum += kfVal(sorted[j], ch) * w;
                wTotal += w;
            }
            if (wTotal > 0) (newKf as any)[ch] = wSum / wTotal;
        }
        return newKf;
    });
}

// ===== Value Clamping (snap similar values together) =====
function clampKeyframeValues(
    originals: ClipKeyframe[],
    selectedTimes: Set<string>,
    threshold: number,
    channels: Set<ChannelType>
): ClipKeyframe[] {
    const result = originals.map(kf => ({ ...kf }));
    const selectedIndices: number[] = [];
    result.forEach((kf, i) => { if (selectedTimes.has(kf.time.toFixed(3))) selectedIndices.push(i); });
    if (selectedIndices.length <= 1 || threshold <= 0) return result;

    for (const ch of channels) {
        const indexed = selectedIndices.map(i => ({ idx: i, value: kfVal(result[i] as ClipKeyframe, ch) }));
        indexed.sort((a, b) => a.value - b.value);

        // Group with complete-linkage: compare to group min
        const groups: (typeof indexed)[] = [];
        let group = [indexed[0]];
        for (let i = 1; i < indexed.length; i++) {
            if (indexed[i].value - group[0].value <= threshold) {
                group.push(indexed[i]);
            } else {
                groups.push(group);
                group = [indexed[i]];
            }
        }
        groups.push(group);

        for (const g of groups) {
            if (g.length <= 1) continue;
            const avg = g.reduce((s, v) => s + v.value, 0) / g.length;
            for (const v of g) (result[v.idx] as any)[ch] = avg;
        }
    }
    return result;
}

interface GraphPoint {
    time: number;
    value: number;
    channel: ChannelType;
}

/**
 * Graph Editor Component
 * Canvas-based keyframe curve editor for clip animation
 */
const GraphEditor: React.FC<GraphEditorProps> = ({
    visible,
    onClose,
    segment,
    segmentDuration,
    currentTime,
    onSeek,
    onUpdateKeyframes,
    keyframes: externalKeyframes,
    isGlobalMode = false,
    fps = 30,
    targetLabel,
    channels
}) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const [offset, setOffset] = useState({ x: 60, y: 20 });
    const [scale, setScale] = useState({ x: 100, y: 2 }); // Pixels per second, pixels per unit
    const [isDragging, setIsDragging] = useState(false);
    const [dragMode, setDragMode] = useState<'pan' | 'edit' | 'marquee' | 'scrub' | 'handle' | null>(null);
    const [lastMousePos, setLastMousePos] = useState({ x: 0, y: 0 });
    const [marqueeStart, setMarqueeStart] = useState<{ x: number; y: number } | null>(null);
    const [marqueeEnd, setMarqueeEnd] = useState<{ x: number; y: number } | null>(null);
    const [hoveredKey, setHoveredKey] = useState<GraphPoint | null>(null);
    const [hoveredHandle, setHoveredHandle] = useState<{ time: number; channel: ChannelType; type: 'in' | 'out' } | null>(null);
    const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
    const selectedKeysRef = useRef<Set<string>>(new Set());
    const channelDefs: ChannelDef[] = channels && channels.length > 0 ? channels : BUILTIN_CHANNELS;
    const channelMap: Map<string, ChannelDef> = new Map(channelDefs.map(ch => [ch.id, ch] as [string, ChannelDef]));
    const allChannels = channelDefs.map(ch => ch.id);
    const getChannel = (id: string) => channelMap.get(id) ?? fallbackChannel(id);
    const channelDefault = (id: string) => getChannel(id).defaultValue;
    const channelColor = (id: string) => getChannel(id).color;
    const channelLabel = (id: string) => getChannel(id).label;
    const [activeChannels, setActiveChannels] = useState<Set<ChannelType>>(
        new Set(allChannels)
    );
    const [openChannelMenu, setOpenChannelMenu] = useState<'transform' | 'color' | 'mask' | null>(null);
    const dragAccumulator = useRef(0);

    useEffect(() => {
        setActiveChannels(prev => {
            const valid = new Set(allChannels);
            const kept = [...prev].filter(ch => valid.has(ch));
            return new Set(kept.length ? kept : allChannels);
        });
    }, [channels]);

    // Simplify mode state
    const [simplifyActive, setSimplifyActive] = useState(false);
    const [simplifyAmount, setSimplifyAmount] = useState(30);
    const preSimplifyRef = useRef<ClipKeyframe[] | null>(null);
    const simplifySelectedRef = useRef<Set<string>>(new Set());

    // Clamp mode state
    const [clampActive, setClampActive] = useState(false);
    const [clampAmount, setClampAmount] = useState(0);
    const preClampRef = useRef<ClipKeyframe[] | null>(null);
    const clampSelectedRef = useRef<Set<string>>(new Set());

    // Smooth mode state
    const [smoothActive, setSmoothActive] = useState(false);
    const [smoothAmount, setSmoothAmount] = useState(50);
    const preSmoothRef = useRef<ClipKeyframe[] | null>(null);
    const smoothSelectedRef = useRef<Set<string>>(new Set());

    // Use external keyframes if provided, otherwise fall back to segment keyframes
    const keyframes = externalKeyframes ?? segment?.keyframes ?? [];
    const transformIds = new Set(['translateX', 'translateY', 'scale', 'rotation', 'pivotX', 'pivotY', 'volume']);
    const colorIds = new Set(['exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'saturation', 'temperature', 'tint', 'hueRotate', 'gamma']);
    const channelGroups = {
        transform: allChannels.filter(ch => transformIds.has(ch)),
        color: allChannels.filter(ch => colorIds.has(ch)),
        mask: allChannels.filter(ch => ch.startsWith('mask_') || ch.startsWith('vertex_')),
    };
    const isChannelKeyed = (channel: string) => keyframes.some(kf =>
        kf.keyframeConfig?.[channel] || Object.prototype.hasOwnProperty.call(kf.values ?? {}, channel)
    );
    const isChannelKeyedAtPlayhead = (channel: string) => keyframes.some(kf =>
        Math.abs(kf.time - currentTime) < 0.01 &&
        (kf.keyframeConfig?.[channel] || Object.prototype.hasOwnProperty.call(kf.values ?? {}, channel))
    );
    const hasColorKeys = channelGroups.color.some(isChannelKeyed);
    const hasMaskChannels = channelGroups.mask.length > 0;
    const menuButtonStyle = (active: boolean, tint: string): React.CSSProperties => ({
        padding: '4px 8px',
        borderRadius: 4,
        border: `1px solid ${active ? tint : '#444'}`,
        backgroundColor: active ? `${tint}22` : '#333',
        color: active ? tint : '#bbb',
        fontSize: 11,
        fontWeight: 700,
        cursor: 'pointer',
    });

    // Keep selectedKeysRef in sync so useCallback closures always see the latest selection
    useEffect(() => {
        selectedKeysRef.current = selectedKeys;
    }, [selectedKeys]);

    // Convert world coordinates to screen
    const worldToScreen = (time: number, value: number): { x: number; y: number } => {
        const canvas = canvasRef.current;
        if (!canvas) return { x: 0, y: 0 };
        const centerY = canvas.height / 2;
        return {
            x: time * scale.x + offset.x,
            y: centerY - value * scale.y + offset.y
        };
    };

    // Convert screen coordinates to world
    const screenToWorld = (sx: number, sy: number): { time: number; value: number } => {
        const canvas = canvasRef.current;
        if (!canvas) return { time: 0, value: 0 };
        const centerY = canvas.height / 2;
        return {
            time: (sx - offset.x) / scale.x,
            value: (centerY + offset.y - sy) / scale.y
        };
    };

    const getSelectionKey = (time: number, channel: ChannelType) => `${time.toFixed(3)}:${channel}`;
    const hasOwn = (obj: Record<string, unknown> | undefined, key: string) =>
        !!obj && Object.prototype.hasOwnProperty.call(obj, key);

    const stripChannelFromKeyframe = (kf: ClipKeyframe, channel: ChannelType): ClipKeyframe => {
        const def = getChannel(channel);
        let next = writeChannelValue(kf, def, def.defaultValue);

        if (next.keyframeConfig?.[channel]) {
            const { [channel]: _removed, ...remainingConfig } = next.keyframeConfig;
            next = {
                ...next,
                keyframeConfig: Object.keys(remainingConfig).length > 0 ? remainingConfig : undefined,
            };
        }

        if (!def.namedField && hasOwn(next.values, channel)) {
            const { [channel]: _removed, ...remainingValues } = next.values ?? {};
            next = {
                ...next,
                values: Object.keys(remainingValues).length > 0 ? remainingValues : undefined,
            };
        }

        return next;
    };

    const keyframeHasEditableData = (kf: ClipKeyframe): boolean => {
        const ids = new Set<string>([
            ...allChannels,
            ...Object.keys(kf.keyframeConfig ?? {}),
            ...Object.keys(kf.values ?? {}),
        ]);

        return [...ids].some(ch => {
            if (kf.keyframeConfig?.[ch]) return true;
            if (hasOwn(kf.values, ch)) return kfVal(kf, ch) !== channelDefault(ch);
            const def = getChannel(ch);
            return !!def.namedField && kfVal(kf, ch) !== def.defaultValue;
        });
    };

    // Render the graph
    const render = useCallback(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;

        const width = canvas.width;
        const height = canvas.height;
        const centerY = height / 2;

        // Clear with darker background
        ctx.fillStyle = '#111';
        ctx.fillRect(0, 0, width, height);

        // Draw editable time range (lighter area)
        const rangeStartX = worldToScreen(0, 0).x;
        const rangeEndX = worldToScreen(segmentDuration, 0).x;
        ctx.fillStyle = '#1a1a1a';
        ctx.fillRect(Math.max(0, rangeStartX), 0, Math.min(width, rangeEndX) - Math.max(0, rangeStartX), height);

        // Draw range boundaries
        ctx.strokeStyle = '#444';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        if (rangeStartX >= 0 && rangeStartX <= width) {
            ctx.beginPath();
            ctx.moveTo(rangeStartX, 0);
            ctx.lineTo(rangeStartX, height);
            ctx.stroke();
        }
        if (rangeEndX >= 0 && rangeEndX <= width) {
            ctx.beginPath();
            ctx.moveTo(rangeEndX, 0);
            ctx.lineTo(rangeEndX, height);
            ctx.stroke();
        }
        ctx.setLineDash([]);

        // Draw grid
        ctx.strokeStyle = '#333';
        ctx.lineWidth = 1;

        // Vertical grid (time) - extend beyond duration for panning
        const visibleStartTime = -offset.x / scale.x;
        const visibleEndTime = (width - offset.x) / scale.x;
        const timeStep = Math.pow(10, Math.floor(Math.log10(100 / scale.x)));
        const gridStartTime = Math.floor(visibleStartTime / timeStep) * timeStep;
        const gridEndTime = Math.ceil(visibleEndTime / timeStep) * timeStep;

        for (let t = gridStartTime; t <= gridEndTime; t += timeStep) {
            const x = worldToScreen(t, 0).x;
            if (x >= 0 && x <= width) {
                // Lighter grid inside range, darker outside
                ctx.strokeStyle = (t >= 0 && t <= segmentDuration) ? '#333' : '#222';
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, height);
                ctx.stroke();

                // Time label
                ctx.fillStyle = (t >= 0 && t <= segmentDuration) ? '#666' : '#444';
                ctx.font = '10px sans-serif';
                ctx.fillText(`${t.toFixed(1)}s`, x + 2, height - 4);
            }
        }

        // Horizontal grid (value)
        const valueStep = Math.pow(10, Math.floor(Math.log10(50 / scale.y)));
        const startValue = Math.floor((-centerY - offset.y) / scale.y / valueStep) * valueStep;
        const endValue = Math.ceil((centerY - offset.y) / scale.y / valueStep) * valueStep;
        for (let v = startValue; v <= endValue; v += valueStep) {
            const y = worldToScreen(0, v).y;
            if (y >= 0 && y <= height) {
                ctx.strokeStyle = '#333';
                ctx.beginPath();
                ctx.moveTo(0, y);
                ctx.lineTo(width, y);
                ctx.stroke();

                // Value label
                ctx.fillStyle = '#666';
                ctx.font = '10px sans-serif';
                ctx.fillText(`${v}`, 4, y - 2);
            }
        }

        // Draw zero line
        const zeroY = worldToScreen(0, 0).y;
        ctx.strokeStyle = '#555';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, zeroY);
        ctx.lineTo(width, zeroY);
        ctx.stroke();

        // Draw curves for each channel
        const channels: ChannelType[] = allChannels;

        channels.forEach(channel => {
            if (!activeChannels.has(channel)) return;

            const color = channelColor(channel);
            const defaultVal = channelDefault(channel);
            const points = keyframes
                .filter(kf => kfVal(kf, channel) !== defaultVal || kf.keyframeConfig?.[channel]) // Show if non-default OR explicitly keyed
                .map(kf => ({ time: kf.time, value: kfVal(kf, channel) }))
                .sort((a, b) => a.time - b.time);

            if (points.length === 0) return;

            // Draw curve
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.beginPath();

            // Sample the curve (high resolution)
            const samples = width; // One sample per pixel
            for (let i = 0; i <= samples; i++) {
                const t = (i / samples) * segmentDuration;
                let value = defaultVal;

                // Find surrounding keyframes
                const prev = [...points].reverse().find(p => p.time <= t);
                const next = points.find(p => p.time > t);

                if (prev && next) {
                    // Interpolate
                    const kfPrev = keyframes.find(kf => kf.time === prev.time);
                    const kfNext = keyframes.find(kf => kf.time === next.time);
                    const cfg0 = kfPrev?.keyframeConfig?.[channel];
                    const cfg1 = kfNext?.keyframeConfig?.[channel];
                    value = bezierInterp(prev.value, next.value, prev.time, next.time, t, cfg0, cfg1);
                } else if (prev) {
                    value = prev.value;
                } else if (next) {
                    value = next.value;
                }

                const screen = worldToScreen(t, value);
                if (i === 0) {
                    ctx.moveTo(screen.x, screen.y);
                } else {
                    ctx.lineTo(screen.x, screen.y);
                }
            }
            ctx.stroke();

            // Draw keyframe dots and handles
            points.forEach(pt => {
                const screen = worldToScreen(pt.time, pt.value);
                const selKey = getSelectionKey(pt.time, channel);
                const isSelected = selectedKeys.has(selKey);
                const isHovered = hoveredKey?.time === pt.time && hoveredKey?.channel === channel;

                // Draw Bezier handles for selected keyframes
                if (isSelected) {
                    const kf = keyframes.find(k => Math.abs(k.time - pt.time) < 0.001);
                    const config = kf?.keyframeConfig?.[channel];

                    // Default tangent values if not set
                    const inTangent = config?.inTangent || { x: -0.3, y: 0 };
                    const outTangent = config?.outTangent || { x: 0.3, y: 0 };

                    // Convert tangent to screen coordinates
                    const inHandleScreen = worldToScreen(pt.time + inTangent.x, pt.value + inTangent.y);
                    const outHandleScreen = worldToScreen(pt.time + outTangent.x, pt.value + outTangent.y);

                    // Draw tangent lines
                    ctx.strokeStyle = '#888';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(inHandleScreen.x, inHandleScreen.y);
                    ctx.lineTo(screen.x, screen.y);
                    ctx.lineTo(outHandleScreen.x, outHandleScreen.y);
                    ctx.stroke();

                    // Draw in handle (circle)
                    const inHandleHovered = hoveredHandle?.time === pt.time && hoveredHandle?.channel === channel && hoveredHandle?.type === 'in';
                    ctx.fillStyle = inHandleHovered ? '#fff' : '#f97316';
                    ctx.beginPath();
                    ctx.arc(inHandleScreen.x, inHandleScreen.y, inHandleHovered ? 6 : 4, 0, Math.PI * 2);
                    ctx.fill();

                    // Draw out handle (circle)
                    const outHandleHovered = hoveredHandle?.time === pt.time && hoveredHandle?.channel === channel && hoveredHandle?.type === 'out';
                    ctx.fillStyle = outHandleHovered ? '#fff' : '#3b82f6';
                    ctx.beginPath();
                    ctx.arc(outHandleScreen.x, outHandleScreen.y, outHandleHovered ? 6 : 4, 0, Math.PI * 2);
                    ctx.fill();
                }

                // Draw keyframe diamond
                ctx.fillStyle = isSelected ? '#fff' : color;
                ctx.strokeStyle = isHovered ? '#fff' : '#000';
                ctx.lineWidth = isHovered ? 2 : 1;

                ctx.beginPath();
                // Diamond shape
                const size = isHovered || isSelected ? 8 : 6;
                ctx.moveTo(screen.x, screen.y - size);
                ctx.lineTo(screen.x + size, screen.y);
                ctx.lineTo(screen.x, screen.y + size);
                ctx.lineTo(screen.x - size, screen.y);
                ctx.closePath();
                ctx.fill();
                ctx.stroke();
            });
        });

        // Draw playhead
        const playheadX = worldToScreen(currentTime, 0).x;
        ctx.strokeStyle = '#f00';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(playheadX, 0);
        ctx.lineTo(playheadX, height);
        ctx.stroke();

    }, [keyframes, offset, scale, segmentDuration, currentTime, activeChannels, selectedKeys, hoveredKey, hoveredHandle]);

    useEffect(() => {
        if (visible) render();
    }, [visible, render]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const container = containerRef.current;
        if (!canvas || !container) return;

        const resizeObserver = new ResizeObserver(() => {
            canvas.width = container.clientWidth;
            canvas.height = container.clientHeight;
            render();
        });

        resizeObserver.observe(container);
        return () => resizeObserver.disconnect();
    }, [render]);

    const handleWheel = (e: React.WheelEvent) => {
        e.preventDefault();
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;

        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const world = screenToWorld(mouseX, mouseY);

        const zoomIntensity = 0.1;
        const delta = -Math.sign(e.deltaY);
        const factor = Math.pow(1 + zoomIntensity, delta);

        let newScaleX = scale.x;
        let newScaleY = scale.y;

        if (e.ctrlKey) {
            newScaleY *= factor;
        } else if (e.shiftKey) {
            newScaleX *= factor;
        } else {
            newScaleX *= factor;
            newScaleY *= factor;
        }

        newScaleX = Math.max(10, Math.min(newScaleX, 1000));
        newScaleY = Math.max(0.1, Math.min(newScaleY, 100));

        // Adjust offset to zoom towards mouse
        const newOffsetX = mouseX - world.time * newScaleX;
        const canvas = canvasRef.current;
        const centerY = canvas ? canvas.height / 2 : 0;
        const newOffsetY = centerY - mouseY - world.value * newScaleY + centerY;

        setScale({ x: newScaleX, y: newScaleY });
        setOffset({ x: newOffsetX, y: offset.y }); // Keep Y offset stable
    };

    const handlePointerDown = (e: React.PointerEvent) => {
        // Ensure the graph editor container has focus for keyboard events (Delete, Escape, etc.)
        wrapperRef.current?.focus();

        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;

        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        setIsDragging(true);
        setLastMousePos({ x, y });
        dragAccumulator.current = 0;

        if (e.button === 2 || e.altKey) {
            // Right click or Alt+click = pan
            setDragMode('pan');
        } else if (e.button === 1) {
            // Middle mouse button = marquee selection
            setDragMode('marquee');
            setMarqueeStart({ x, y });
            setMarqueeEnd({ x, y });
        } else if (hoveredHandle) {
            // Start dragging a Bezier handle
            setDragMode('handle');
        } else if (hoveredKey) {
            setDragMode('edit');
            const selKey = getSelectionKey(hoveredKey.time, hoveredKey.channel);
            if (e.metaKey || e.ctrlKey) {
                // Cmd/Ctrl+click = toggle this keyframe in/out of selection
                // (Mac standard multi-select; Ctrl on Mac avoids triggering context menu)
                const newSet = new Set(selectedKeys);
                if (newSet.has(selKey)) newSet.delete(selKey);
                else newSet.add(selKey);
                setSelectedKeys(newSet);
            } else if (e.shiftKey) {
                // Shift+click = add to selection
                const newSet = new Set(selectedKeys);
                newSet.add(selKey);
                setSelectedKeys(newSet);
            } else if (!selectedKeys.has(selKey)) {
                // Click unselected key = select only this one
                setSelectedKeys(new Set([selKey]));
            }
            // Click already-selected key without modifier = keep selection so multi-key drag works
        } else if (e.shiftKey) {
            // Shift+drag on empty space = marquee selection (Mac trackpad alternative to middle-click)
            setDragMode('marquee');
            setMarqueeStart({ x, y });
            setMarqueeEnd({ x, y });
        } else {
            // Click on empty space - start scrubbing
            setDragMode('scrub');
            const world = screenToWorld(x, y);
            if (world.time >= 0 && world.time <= segmentDuration) {
                onSeek(Math.max(0, Math.min(segmentDuration, world.time)));
            }
            setSelectedKeys(new Set());
        }

        canvasRef.current?.setPointerCapture(e.pointerId);
    };

    const handlePointerMove = (e: React.PointerEvent) => {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;

        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        if (isDragging) {
            const dx = x - lastMousePos.x;
            const dy = y - lastMousePos.y;

            if (dragMode === 'pan') {
                setOffset(prev => ({ x: prev.x + dx, y: prev.y + dy }));
            } else if (dragMode === 'scrub') {
                // Continuous scrubbing - update time as we drag
                const world = screenToWorld(x, y);
                const clampedTime = Math.max(0, Math.min(segmentDuration, world.time));
                onSeek(clampedTime);
            } else if (dragMode === 'marquee') {
                // Update marquee selection rectangle
                setMarqueeEnd({ x, y });
            } else if (dragMode === 'handle' && hoveredHandle) {
                // Move Bezier handle
                const timeDelta = dx / scale.x;
                const valueDelta = -dy / scale.y;

                const newKeyframes = keyframes.map(kf => {
                    if (Math.abs(kf.time - hoveredHandle.time) < 0.001) {
                        const config = kf.keyframeConfig || {};
                        const channelConfig = config[hoveredHandle.channel] || { inTangent: { x: -0.3, y: 0 }, outTangent: { x: 0.3, y: 0 } };

                        if (hoveredHandle.type === 'in') {
                            return {
                                ...kf,
                                keyframeConfig: {
                                    ...config,
                                    [hoveredHandle.channel]: {
                                        ...channelConfig,
                                        inTangent: {
                                            x: (channelConfig.inTangent?.x || -0.3) + timeDelta,
                                            y: (channelConfig.inTangent?.y || 0) + valueDelta
                                        }
                                    }
                                }
                            };
                        } else {
                            return {
                                ...kf,
                                keyframeConfig: {
                                    ...config,
                                    [hoveredHandle.channel]: {
                                        ...channelConfig,
                                        outTangent: {
                                            x: (channelConfig.outTangent?.x || 0.3) + timeDelta,
                                            y: (channelConfig.outTangent?.y || 0) + valueDelta
                                        }
                                    }
                                }
                            };
                        }
                    }
                    return kf;
                });

                onUpdateKeyframes(newKeyframes);
            } else if (dragMode === 'edit' && hoveredKey && (segment || isGlobalMode)) {
                // Move selected keyframes (both time and value)
                const timeDelta = dx / scale.x;
                const valueDelta = -dy / scale.y;

                const keysToMove: string[] = selectedKeys.size > 0
                    ? Array.from(selectedKeys)
                    : [getSelectionKey(hoveredKey.time, hoveredKey.channel)];

                // Group keys by time to move entire keyframes together
                const timesToMove = new Set<number>();
                keysToMove.forEach((key: string) => {
                    const [timeStr] = key.split(':');
                    timesToMove.add(parseFloat(timeStr));
                });

                // Prevent collisions: clamp timeDelta so moved keyframes don't land on stationary ones
                const minGap = 1 / fps; // one frame
                const movingTimes = Array.from(timesToMove);
                const stationaryTimes = keyframes
                    .filter(kf => !movingTimes.some(t => Math.abs(kf.time - t) < 0.001))
                    .map(kf => kf.time);

                let clampedTimeDelta = timeDelta;
                for (const mt of movingTimes) {
                    const proposed = mt + clampedTimeDelta;
                    for (const st of stationaryTimes) {
                        if (Math.abs(proposed - st) < minGap) {
                            // Snap to minGap away from the stationary keyframe
                            if (clampedTimeDelta > 0) {
                                clampedTimeDelta = Math.min(clampedTimeDelta, (st - minGap) - mt);
                            } else {
                                clampedTimeDelta = Math.max(clampedTimeDelta, (st + minGap) - mt);
                            }
                        }
                    }
                }

                const newKeyframes = keyframes.map(kf => {
                    if (Array.from(timesToMove).some(t => Math.abs(kf.time - t) < 0.001)) {
                        const newTime = Math.max(0, Math.min(segmentDuration, kf.time + clampedTimeDelta));
                        let updatedKf = { ...kf, time: newTime };

                        // Update values for selected channels
                        keysToMove.forEach((key: string) => {
                            const parts = key.split(':');
                            const keyTime = parseFloat(parts[0]);
                            const channel = parts[1];
                            if (Math.abs(kf.time - keyTime) < 0.001) {
                                updatedKf = writeChannelValue(updatedKf, getChannel(channel), kfVal(updatedKf, channel as ChannelType) + valueDelta);
                            }
                        });

                        return updatedKf;
                    }
                    return kf;
                });

                // Update selection keys with new times
                const newSelection = new Set<string>();
                keysToMove.forEach((key: string) => {
                    const parts = key.split(':');
                    const oldTime = parseFloat(parts[0]);
                    const channel = parts[1];
                    const newTime = Math.max(0, Math.min(segmentDuration, oldTime + clampedTimeDelta));
                    newSelection.add(getSelectionKey(newTime, channel as ChannelType));
                });
                setSelectedKeys(newSelection);

                // Update hovered key with new time
                if (hoveredKey) {
                    setHoveredKey({
                        ...hoveredKey,
                        time: Math.max(0, Math.min(segmentDuration, hoveredKey.time + clampedTimeDelta)),
                        value: hoveredKey.value + valueDelta
                    });
                }

                onUpdateKeyframes(newKeyframes.sort((a, b) => a.time - b.time));
            }

            setLastMousePos({ x, y });
        } else {
            // Hover detection
            const threshold = 10;
            let foundHandle: { time: number; channel: ChannelType; type: 'in' | 'out' } | null = null;
            let foundKey: GraphPoint | null = null;

            // First check for handle hover (only on selected keyframes, skip default values)
            for (const channel of activeChannels) {
                const chDefault = channelDefault(channel);
                for (const [selKey] of selectedKeys) {
                    const kf = keyframes.find(k => {
                        const key = getSelectionKey(k.time, channel);
                        return selectedKeys.has(key);
                    });

                    if (kf) {
                        const value = kfVal(kf, channel);
                        if (value === chDefault && !kf.keyframeConfig?.[channel]) continue; // Skip handles for default-value channels unless explicitly keyed
                        const config = kf.keyframeConfig?.[channel];
                        const inTangent = config?.inTangent || { x: -0.3, y: 0 };
                        const outTangent = config?.outTangent || { x: 0.3, y: 0 };

                        const inHandleScreen = worldToScreen(kf.time + inTangent.x, value + inTangent.y);
                        const outHandleScreen = worldToScreen(kf.time + outTangent.x, value + outTangent.y);

                        if (Math.abs(x - inHandleScreen.x) < threshold && Math.abs(y - inHandleScreen.y) < threshold) {
                            foundHandle = { time: kf.time, channel: channel as ChannelType, type: 'in' };
                            break;
                        }
                        if (Math.abs(x - outHandleScreen.x) < threshold && Math.abs(y - outHandleScreen.y) < threshold) {
                            foundHandle = { time: kf.time, channel: channel as ChannelType, type: 'out' };
                            break;
                        }
                    }
                }
                if (foundHandle) break;
            }

            // Then check for keyframe hover — pick the CLOSEST point within threshold
            if (!foundHandle) {
                let bestDist = Infinity;
                for (const channel of activeChannels) {
                    const chDefault = channelDefault(channel);
                    for (const kf of keyframes) {
                        const val = kfVal(kf, channel as ChannelType);
                        if (val === chDefault && !kf.keyframeConfig?.[channel as ChannelType]) continue; // Skip default-value dots unless explicitly keyed
                        const screen = worldToScreen(kf.time, val);
                        const dist = Math.hypot(x - screen.x, y - screen.y);
                        if (dist < threshold && dist < bestDist) {
                            bestDist = dist;
                            foundKey = { time: kf.time, value: val, channel: channel as ChannelType };
                        }
                    }
                }
            }

            setHoveredHandle(foundHandle);
            setHoveredKey(foundHandle ? null : foundKey);
        }
    };

    const handlePointerUp = (e: React.PointerEvent) => {
        // Handle marquee selection completion
        if (dragMode === 'marquee' && marqueeStart && marqueeEnd) {
            const minX = Math.min(marqueeStart.x, marqueeEnd.x);
            const maxX = Math.max(marqueeStart.x, marqueeEnd.x);
            const minY = Math.min(marqueeStart.y, marqueeEnd.y);
            const maxY = Math.max(marqueeStart.y, marqueeEnd.y);

            const newSelection = new Set<string>();

            // Find all keyframes within the marquee (skip channels at default value)
            for (const channel of activeChannels) {
                const chDefault = channelDefault(channel);
                for (const kf of keyframes) {
                    const marqVal = kfVal(kf, channel as ChannelType);
                    if (marqVal === chDefault && !kf.keyframeConfig?.[channel as ChannelType]) continue;
                    const screen = worldToScreen(kf.time, marqVal);
                    if (screen.x >= minX && screen.x <= maxX && screen.y >= minY && screen.y <= maxY) {
                        newSelection.add(getSelectionKey(kf.time, channel as ChannelType));
                    }
                }
            }

            setSelectedKeys(newSelection);
            setMarqueeStart(null);
            setMarqueeEnd(null);
        }

        setIsDragging(false);
        setDragMode(null);
        canvasRef.current?.releasePointerCapture(e.pointerId);
    };

    const handleFlatTangents = () => {
        if (!selectedKeys.size && !segment && !isGlobalMode) return;

        let newKeyframes = [...keyframes].sort((a, b) => a.time - b.time);
        const channels: ChannelType[] = Array.from(activeChannels);

        const timesToUpdate = new Set<string>();
        selectedKeys.forEach(key => {
            const [timeStr] = key.split(':');
            timesToUpdate.add(timeStr);
        });

        if (timesToUpdate.size === 0) return;

        channels.forEach(channel => {
            for (let i = 0; i < newKeyframes.length; i++) {
                const kf = newKeyframes[i];
                if (!timesToUpdate.has(kf.time.toFixed(3))) continue;

                // Find neighbors to determine appropriate handle length
                const prev = i > 0 ? newKeyframes[i - 1] : null;
                const next = i < newKeyframes.length - 1 ? newKeyframes[i + 1] : null;

                const dtPrev = prev ? kf.time - prev.time : 1.0;
                const dtNext = next ? next.time - kf.time : 1.0;

                // Set flat tangents (y = 0), with handle length relative to neighbors (0.33 of distance)
                const inTangent = { x: -Math.min(0.3, dtPrev * 0.33), y: 0 };
                const outTangent = { x: Math.min(0.3, dtNext * 0.33), y: 0 };

                const config = kf.keyframeConfig || {};
                const channelConfig = config[channel] || {};

                newKeyframes[i] = {
                    ...kf,
                    keyframeConfig: {
                        ...config,
                        [channel]: {
                            ...channelConfig,
                            inTangent,
                            outTangent
                        }
                    }
                };
            }
        });

        onUpdateKeyframes(newKeyframes);
    };

    const handleAutoTangents = () => {
        if (!selectedKeys.size && !segment && !isGlobalMode) return;

        // If no keys selected, maybe select all? For now, only act on selection to be safe
        // Or actually, if we want to "fix" the curve, we might want to fix specific parts.

        let newKeyframes = [...keyframes].sort((a, b) => a.time - b.time);
        const channels: ChannelType[] = Array.from(activeChannels);

        // Group selected keys by time to update them
        const timesToUpdate = new Set<string>();
        selectedKeys.forEach(key => {
            const [timeStr] = key.split(':');
            timesToUpdate.add(timeStr);
        });

        // If nothing selected, maybe apply to all keys in visible range?
        // Let's stick to selected keys for precise control.
        if (timesToUpdate.size === 0) return;

        channels.forEach(channel => {
            // We need to look at all keyframes for context
            for (let i = 0; i < newKeyframes.length; i++) {
                const kf = newKeyframes[i];
                if (!timesToUpdate.has(kf.time.toFixed(3))) continue;

                // Find neighbors
                const prev = i > 0 ? newKeyframes[i - 1] : null;
                const next = i < newKeyframes.length - 1 ? newKeyframes[i + 1] : null;

                const currentVal = kfVal(kf, channel);
                let inTangent = { x: -0.3, y: 0 };
                let outTangent = { x: 0.3, y: 0 };

                if (prev && next) {
                    // Calculate slopes
                    const prevVal = kfVal(prev, channel);
                    const nextVal = kfVal(next, channel);

                    const dtPrev = kf.time - prev.time;
                    const dtNext = next.time - kf.time;

                    // Simple slope
                    const slopePrev = (currentVal - prevVal) / dtPrev;
                    const slopeNext = (nextVal - currentVal) / dtNext;

                    // Monotonic-ish handling: if slope changes sign, flatten tangents
                    if (slopePrev * slopeNext < 0) {
                        // Local maxima/minima - flat tangents
                        inTangent = { x: -dtPrev * 0.33, y: 0 };
                        outTangent = { x: dtNext * 0.33, y: 0 };
                    } else {
                        // Average slope or weighted slope?
                        // Standard Catmull-Rom like approach: slope based on neighbors
                        const totalDt = next.time - prev.time;
                        const totalDv = nextVal - prevVal;
                        const avgSlope = totalDv / totalDt;

                        inTangent = { x: -dtPrev * 0.33, y: -dtPrev * 0.33 * avgSlope };
                        outTangent = { x: dtNext * 0.33, y: dtNext * 0.33 * avgSlope };
                    }
                } else if (prev) {
                    // End of curve
                    const prevVal = kfVal(prev, channel);
                    const dt = kf.time - prev.time;
                    const slope = (currentVal - prevVal) / dt;
                    inTangent = { x: -dt * 0.33, y: -dt * 0.33 * slope };
                    outTangent = { x: 0.33, y: 0 };
                } else if (next) {
                    // Start of curve
                    const nextVal = kfVal(next, channel);
                    const dt = next.time - kf.time;
                    const slope = (nextVal - currentVal) / dt;
                    inTangent = { x: -0.33, y: 0 };
                    outTangent = { x: dt * 0.33, y: dt * 0.33 * slope };
                }

                // Apply to config
                const config = kf.keyframeConfig || {};
                const channelConfig = config[channel] || {};

                newKeyframes[i] = {
                    ...kf,
                    keyframeConfig: {
                        ...config,
                        [channel]: {
                            ...channelConfig,
                            inTangent,
                            outTangent
                        }
                    }
                };
            }
        });

        onUpdateKeyframes(newKeyframes);
    };

    const handleAddKeyframe = () => {
        // Allow adding keyframes in global mode or when a segment is selected
        if (!segment && !isGlobalMode) return;

        const currentVals = getInterpolatedTransform(keyframes, currentTime);

        const dt = 0.05; // look ahead/behind

        let newKeyframe: ClipKeyframe = {
            time: currentTime,
            translateX: currentVals.translateX,
            translateY: currentVals.translateY,
            scale: currentVals.scale,
            rotation: currentVals.rotation,
            volume: currentVals.volume,
            pivotX: currentVals.pivotX ?? 50,
            pivotY: currentVals.pivotY ?? 50,
            keyframeConfig: {}
        };

        // Calculate tangents for all active (visible) channels
        const channels: ChannelType[] = Array.from(activeChannels);
        channels.forEach(channel => {
            const def = getChannel(channel);
            const currentValue = getInterpolatedChannelValue(keyframes, currentTime, def);
            newKeyframe = writeChannelValue(newKeyframe, def, currentValue);
            const vPrev = getInterpolatedChannelValue(keyframes, currentTime - dt, def);
            const vNext = getInterpolatedChannelValue(keyframes, currentTime + dt, def);
            const slope = (vNext - vPrev) / (2 * dt); // Central difference

            // Set tangents based on this slope
            // Standard handle length is rough check, let's use 0.3s or smaller if close to neighbors
            // We'll fix length later or let user adjust, but initial slope is key.
            const handleLen = 0.3;

            // Check neighbors to clamp handle length? 
            // We don't have inserted it yet, so finding neighbors is tricky without sorting.
            // Let's just use reasonable default length 

            newKeyframe.keyframeConfig = {
                ...newKeyframe.keyframeConfig,
                [channel]: {
                    inTangent: { x: -handleLen, y: -handleLen * slope },
                    outTangent: { x: handleLen, y: handleLen * slope }
                }
            };
        });

        // Check if keyframe already exists at this time
        const exists = keyframes.some(kf => Math.abs(kf.time - currentTime) < 0.01);

        let updatedKeyframes;
        if (exists) {
            // Update existing keyframe values
            updatedKeyframes = keyframes.map(kf => {
                if (Math.abs(kf.time - currentTime) < 0.01) {
                    return { ...newKeyframe, time: kf.time }; // Preserve exact time match
                }
                return kf;
            });
        } else {
            updatedKeyframes = [...keyframes, newKeyframe].sort((a, b) => a.time - b.time);
        }

        onUpdateKeyframes(updatedKeyframes);
    };

    // ===== SIMPLIFY =====
    const applySimplify = useCallback((amount: number, source: ClipKeyframe[], selectedTimes: Set<string>) => {
        if (source.length <= 2) return;

        const sorted = [...source].sort((a, b) => a.time - b.time);

        // If we have a selection, only simplify those keyframes and keep the rest
        if (selectedTimes.size > 0) {
            const selectedKfs = sorted.filter(kf => selectedTimes.has(kf.time.toFixed(3)));
            const unselectedKfs = sorted.filter(kf => !selectedTimes.has(kf.time.toFixed(3)));

            if (selectedKfs.length <= 2) {
                // Not enough selected keyframes to simplify, return source unchanged
                onUpdateKeyframes(sorted);
                return;
            }

            let valueRange = 0;
            for (const ch of activeChannels) {
                const vals = selectedKfs.map(kf => kfVal(kf, ch));
                const range = Math.max(...vals) - Math.min(...vals);
                if (range > valueRange) valueRange = range;
            }
            if (valueRange === 0) valueRange = 1;
            const tolerance = (amount / 100) * valueRange * 0.5;
            const simplifiedSelected = rdpSimplify(selectedKfs, tolerance, activeChannels);

            // Merge unselected + simplified, re-sort by time
            const merged = [...unselectedKfs, ...simplifiedSelected].sort((a, b) => a.time - b.time);
            onUpdateKeyframes(merged);
        } else {
            // No selection — simplify ALL keyframes
            let valueRange = 0;
            for (const ch of activeChannels) {
                const vals = sorted.map(kf => kfVal(kf, ch));
                const range = Math.max(...vals) - Math.min(...vals);
                if (range > valueRange) valueRange = range;
            }
            if (valueRange === 0) valueRange = 1;
            const tolerance = (amount / 100) * valueRange * 0.5;
            const simplified = rdpSimplify(sorted, tolerance, activeChannels);
            onUpdateKeyframes(simplified);
        }
    }, [activeChannels, onUpdateKeyframes]);

    const handleSimplifyToggle = useCallback(() => {
        if (simplifyActive) {
            setSimplifyActive(false);
            preSimplifyRef.current = null;
            simplifySelectedRef.current = new Set();
        } else {
            preSimplifyRef.current = [...keyframes];
            // Read from ref to avoid stale closure
            const currentSelection = selectedKeysRef.current;
            simplifySelectedRef.current = currentSelection.size > 0
                ? new Set([...currentSelection].map(k => k.split(':')[0]))
                : new Set<string>();
            console.log(`[GraphEditor] Simplify toggled ON — selection: ${currentSelection.size} keys → ${simplifySelectedRef.current.size} unique times`);
            setSimplifyActive(true);
            setClampActive(false);
            preClampRef.current = null;
            setSmoothActive(false);
            preSmoothRef.current = null;
            setSimplifyAmount(30);
            applySimplify(30, keyframes, simplifySelectedRef.current);
        }
    }, [simplifyActive, keyframes, applySimplify]);

    const handleSimplifySlider = useCallback((val: number) => {
        setSimplifyAmount(val);
        if (preSimplifyRef.current) applySimplify(val, preSimplifyRef.current, simplifySelectedRef.current);
    }, [applySimplify]);

    // ===== CLAMP =====
    const applyClamp = useCallback((amount: number, source: ClipKeyframe[], selected: Set<string>) => {
        if (source.length === 0 || selected.size === 0) return;
        let valueRange = 0;
        for (const ch of activeChannels) {
            const vals = source.filter(kf => selected.has(kf.time.toFixed(3))).map(kf => kfVal(kf, ch));
            if (vals.length === 0) continue;
            const range = Math.max(...vals) - Math.min(...vals);
            if (range > valueRange) valueRange = range;
        }
        if (valueRange === 0) valueRange = 1;
        // Full range at 100% — guarantees all selected values merge into one group
        const threshold = (amount / 100) * valueRange;
        const clamped = clampKeyframeValues(source, selected, threshold, activeChannels);
        onUpdateKeyframes(clamped);
    }, [activeChannels, onUpdateKeyframes]);

    const handleClampToggle = useCallback(() => {
        if (clampActive) {
            // Exiting clamp mode — auto-refresh tangents for affected keys
            setClampActive(false);
            preClampRef.current = null;
            // Trigger auto tangents on the clamped keys
            if (selectedKeys.size > 0) {
                // Use the existing auto tangent logic inline
                let newKfs = [...keyframes].sort((a, b) => a.time - b.time);
                const times = new Set<string>();
                clampSelectedRef.current.forEach(key => { times.add(key.split(':')[0]); });
                for (const channel of activeChannels) {
                    for (let i = 0; i < newKfs.length; i++) {
                        if (!times.has(newKfs[i].time.toFixed(3))) continue;
                        const prev = i > 0 ? newKfs[i - 1] : null;
                        const next = i < newKfs.length - 1 ? newKfs[i + 1] : null;
                        const val = kfVal(newKfs[i], channel);
                        let inT = { x: -0.3, y: 0 }, outT = { x: 0.3, y: 0 };
                        if (prev && next) {
                            const pv = kfVal(prev, channel), nv = kfVal(next, channel);
                            const dtP = newKfs[i].time - prev.time, dtN = next.time - newKfs[i].time;
                            if ((val - pv) * (nv - val) < 0) {
                                inT = { x: -dtP * 0.33, y: 0 };
                                outT = { x: dtN * 0.33, y: 0 };
                            } else {
                                const slope = (nv - pv) / (next.time - prev.time);
                                inT = { x: -dtP * 0.33, y: -dtP * 0.33 * slope };
                                outT = { x: dtN * 0.33, y: dtN * 0.33 * slope };
                            }
                        }
                        const cfg = newKfs[i].keyframeConfig || {};
                        newKfs[i] = { ...newKfs[i], keyframeConfig: { ...cfg, [channel]: { ...(cfg[channel] || {}), inTangent: inT, outTangent: outT } } };
                    }
                }
                onUpdateKeyframes(newKfs);
            }
            clampSelectedRef.current = new Set();
        } else {
            if (selectedKeys.size === 0) return;
            preClampRef.current = [...keyframes];
            clampSelectedRef.current = new Set<string>();
            selectedKeys.forEach(key => { clampSelectedRef.current.add(key.split(':')[0]); });
            setClampActive(true);
            setSimplifyActive(false);
            preSimplifyRef.current = null;
            setClampAmount(0);
        }
    }, [clampActive, selectedKeys, keyframes, activeChannels, onUpdateKeyframes]);

    const handleClampSlider = useCallback((val: number) => {
        setClampAmount(val);
        if (preClampRef.current) applyClamp(val, preClampRef.current, clampSelectedRef.current);
    }, [applyClamp]);

    // ===== SMOOTH =====
    const applySmooth = useCallback((amount: number, source: ClipKeyframe[], selected: Set<string>) => {
        if (source.length < 3) return;
        const smoothed = smoothKeyframeValues(source, selected, amount, activeChannels);
        onUpdateKeyframes(smoothed);
    }, [activeChannels, onUpdateKeyframes]);

    const handleSmoothToggle = useCallback(() => {
        if (smoothActive) {
            setSmoothActive(false);
            preSmoothRef.current = null;
            smoothSelectedRef.current = new Set();
        } else {
            preSmoothRef.current = [...keyframes];
            // Read from ref to avoid stale closure
            const currentSelection = selectedKeysRef.current;
            smoothSelectedRef.current = currentSelection.size > 0
                ? new Set([...currentSelection].map(k => k.split(':')[0]))
                : new Set<string>(); // empty = smooth all in smoothKeyframeValues
            console.log(`[GraphEditor] Smooth toggled ON — selection: ${currentSelection.size} keys → ${smoothSelectedRef.current.size} unique times, total kfs: ${keyframes.length}`);
            setSmoothActive(true);
            setSimplifyActive(false);
            preSimplifyRef.current = null;
            setClampActive(false);
            preClampRef.current = null;
            setSmoothAmount(50);
            applySmooth(50, keyframes, smoothSelectedRef.current);
        }
    }, [smoothActive, keyframes, applySmooth]);

    const handleSmoothSlider = useCallback((val: number) => {
        setSmoothAmount(val);
        if (preSmoothRef.current) applySmooth(val, preSmoothRef.current, smoothSelectedRef.current);
    }, [applySmooth]);

    const handleDeleteSelected = useCallback(() => {
        if (selectedKeys.size === 0) return;

        // Parse selected keys into time → set of channels
        const channelsByTime = new Map<string, Set<string>>();
        selectedKeys.forEach(key => {
            const [timeStr, channel] = key.split(':');
            if (!channelsByTime.has(timeStr)) channelsByTime.set(timeStr, new Set());
            channelsByTime.get(timeStr)!.add(channel);
        });

        // Per-channel independent delete: only reset the SELECTED channels to defaults.
        // Never remove the entire keyframe just because some channels were deleted.
        // Only remove if ALL 4 channels end up at their default values.
        const newKeyframes = keyframes.map(kf => {
            const timeStr = kf.time.toFixed(3);
            const channels = channelsByTime.get(timeStr);
            if (!channels) return kf;

            // Reset only the selected channels to their defaults — other channels are untouched
            let modified = { ...kf };
            channels.forEach(ch => {
                modified = stripChannelFromKeyframe(modified, ch);
            });
            return modified;
        }).filter(keyframeHasEditableData);

        onUpdateKeyframes(newKeyframes);
        setSelectedKeys(new Set());
    }, [selectedKeys, keyframes, onUpdateKeyframes, stripChannelFromKeyframe, keyframeHasEditableData]);

    const toggleChannel = (channel: ChannelType) => {
        const newSet = new Set(activeChannels);
        if (newSet.has(channel)) {
            newSet.delete(channel);
        } else {
            newSet.add(channel);
        }
        setActiveChannels(newSet);
    };

    const setChannelGroup = (group: string[], enabled: boolean) => {
        setActiveChannels(prev => {
            const next = new Set(prev);
            group.forEach(ch => enabled ? next.add(ch) : next.delete(ch));
            return next;
        });
    };

    const renderChannelMenu = (group: 'transform' | 'color' | 'mask') => {
        const groupChannels = channelGroups[group];
        if (groupChannels.length === 0) return null;
        return (
            <div style={{
                width: 220,
                flexShrink: 0,
                padding: 8,
                borderRight: '1px solid #333',
                backgroundColor: '#181818',
                overflowY: 'auto',
            }}>
                <div style={{
                    color: group === 'transform' ? '#60a5fa' : group === 'color' ? '#a78bfa' : '#34d399',
                    fontSize: 11,
                    fontWeight: 800,
                    textTransform: 'uppercase',
                    marginBottom: 8,
                    letterSpacing: 0.4,
                }}>
                    {group} Channels
                </div>
                <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                    <button onClick={() => setChannelGroup(groupChannels, true)} style={{ flex: 1, padding: '3px 6px', borderRadius: 4, border: '1px solid #444', background: '#252525', color: '#ddd', fontSize: 10 }}>All</button>
                    <button onClick={() => setChannelGroup(groupChannels, false)} style={{ flex: 1, padding: '3px 6px', borderRadius: 4, border: '1px solid #444', background: '#252525', color: '#ddd', fontSize: 10 }}>None</button>
                </div>
                {groupChannels.map(channel => {
                    const keyedHere = isChannelKeyedAtPlayhead(channel);
                    const keyedSomewhere = isChannelKeyed(channel);
                    return (
                    <button
                        key={channel}
                        onClick={() => toggleChannel(channel)}
                        style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '5px 6px',
                            borderRadius: 4,
                            border: 'none',
                            backgroundColor: activeChannels.has(channel) ? channelColor(channel) + '26' : 'transparent',
                            color: activeChannels.has(channel) ? channelColor(channel) : '#888',
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textAlign: 'left',
                        }}
                    >
                        <span>{channelLabel(channel)}</span>
                        <span
                            title={keyedHere ? 'Key on this channel at the playhead' : keyedSomewhere ? 'This channel has keys elsewhere' : 'No keys on this channel'}
                            style={{
                                width: 16,
                                textAlign: 'center',
                                color: keyedHere ? '#facc15' : keyedSomewhere ? '#777' : '#3a3a3a',
                                filter: keyedHere ? 'drop-shadow(0 0 4px #facc15)' : undefined,
                            }}
                        >
                            ◆
                        </span>
                    </button>
                    );
                })}
            </div>
        );
    };

    const fitToView = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;

        const paddingH = 50;
        const paddingV = 30;
        const width = canvas.width;
        const height = canvas.height;
        const centerY = height / 2;

        // Horizontal: fit segment duration
        const newScaleX = (width - paddingH * 2) / (segmentDuration || 1);

        // Vertical: find min/max values across all active channels
        let minVal = Infinity, maxVal = -Infinity;
        for (const ch of activeChannels) {
            for (const kf of keyframes) {
                const v = kfVal(kf, ch);
                if (v < minVal) minVal = v;
                if (v > maxVal) maxVal = v;
            }
            // Also include the default so the zero-line is visible
            const def = channelDefault(ch);
            if (def < minVal) minVal = def;
            if (def > maxVal) maxVal = def;
        }

        if (!isFinite(minVal) || !isFinite(maxVal)) {
            // No keyframes — just fit horizontally with sensible vertical defaults
            setScale({ x: newScaleX, y: 80 });
            setOffset({ x: paddingH, y: 0 });
            return;
        }

        const valueRange = maxVal - minVal;
        const usableHeight = height - paddingV * 2;

        let newScaleY: number;
        let newOffsetY: number;

        if (valueRange < 0.001) {
            // All values are the same — use a sensible default scale and center on that value
            newScaleY = 80;
            newOffsetY = -(centerY - paddingV - minVal * newScaleY - centerY);
        } else {
            newScaleY = usableHeight / valueRange;
            // Center the value range: midpoint of values should map to screen center
            const midVal = (minVal + maxVal) / 2;
            // worldToScreen y = centerY - value * scaleY + offsetY
            // We want midVal to map to screen centerY: centerY = centerY - midVal * scaleY + offsetY
            // So offsetY = midVal * scaleY
            newOffsetY = midVal * newScaleY;
        }

        setScale({ x: newScaleX, y: newScaleY });
        setOffset({ x: paddingH, y: newOffsetY });
    };

    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        // Escape: cancel active mode first; if none, deselect all
        if (e.key === 'Escape') {
            if (simplifyActive) { setSimplifyActive(false); preSimplifyRef.current = null; return; }
            if (clampActive) { handleClampToggle(); return; }
            if (smoothActive) { handleSmoothToggle(); return; }
            setSelectedKeys(new Set());
            return;
        }

        // Delete / Backspace handling for when the wrapper itself has focus.
        // (Note: a global capture-phase listener below also handles this case so
        // it works even after the user has clicked elsewhere in the app.)
        if (e.key === 'Delete' || e.key === 'Backspace') {
            if (selectedKeys.size > 0) {
                e.preventDefault();
                e.stopPropagation();
                handleDeleteSelected();
            }
            return;
        }

        const isMod = e.metaKey || e.ctrlKey;

        // Cmd/Ctrl+A = Select All keyframes on active channels
        if (isMod && e.key === 'a') {
            e.preventDefault();
            e.stopPropagation();
            const all = new Set<string>();
            keyframes.forEach(kf => {
                activeChannels.forEach(ch => all.add(getSelectionKey(kf.time, ch)));
            });
            setSelectedKeys(all);
            return;
        }

        // Cmd/Ctrl+D = Deselect All
        if (isMod && e.key === 'd') {
            e.preventDefault();
            e.stopPropagation();
            setSelectedKeys(new Set());
            return;
        }

        // Cmd/Ctrl+I = Invert Selection
        if (isMod && e.key === 'i') {
            e.preventDefault();
            e.stopPropagation();
            const inverted = new Set<string>();
            keyframes.forEach(kf => {
                activeChannels.forEach(ch => {
                    const k = getSelectionKey(kf.time, ch);
                    if (!selectedKeys.has(k)) inverted.add(k);
                });
            });
            setSelectedKeys(inverted);
            return;
        }
    }, [selectedKeys, handleDeleteSelected, simplifyActive, clampActive, handleClampToggle, smoothActive, handleSmoothToggle, keyframes, activeChannels]);

    // Global capture-phase Delete/Backspace handler.
    // Fires BEFORE App.tsx's window listener (which would otherwise delete the
    // selected clip). Active whenever the graph editor is visible AND has selected keys —
    // so it works even after the user has clicked another panel.
    // Skipped when focus is in a text input/textarea/contenteditable so typing isn't broken.
    useEffect(() => {
        if (!visible || selectedKeys.size === 0) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Delete' && e.key !== 'Backspace') return;
            const ae = document.activeElement as HTMLElement | null;
            const tag = ae?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || ae?.isContentEditable) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            handleDeleteSelected();
        };
        window.addEventListener('keydown', onKey, true); // capture phase
        return () => window.removeEventListener('keydown', onKey, true);
    }, [visible, selectedKeys, handleDeleteSelected]);

    if (!visible) return null;

    return (
        <div
            ref={wrapperRef}
            tabIndex={0}
            data-graph-editor
            onKeyDown={handleKeyDown}
            style={{
                height: 250,
                backgroundColor: '#1a1a1a',
                borderTop: '1px solid #333',
                display: 'flex',
                flexDirection: 'column',
                outline: 'none',
            }}>
            {/* Toolbar */}
            <div style={{
                height: 40,
                padding: '0 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                borderBottom: '1px solid #333',
                backgroundColor: '#222'
            }}>
                <span style={{ fontWeight: 600, color: '#fff', fontSize: 13 }}>
                    Graph Editor
                </span>

                {segment && (
                    <span style={{ color: '#888', fontSize: 12 }}>
                        — {segment.description}
                    </span>
                )}

                {!segment && targetLabel && (
                    <span style={{ color: '#888', fontSize: 12 }}>
                        - {targetLabel}
                    </span>
                )}

                {/* Channel groups */}
                <div style={{ position: 'relative', display: 'flex', gap: 6 }}>
                    {channelGroups.transform.length > 0 && (
                        <button onClick={() => setOpenChannelMenu(openChannelMenu === 'transform' ? null : 'transform')} style={menuButtonStyle(openChannelMenu === 'transform', '#60a5fa')}>
                            Transform ▾
                        </button>
                    )}
                    {hasColorKeys && channelGroups.color.length > 0 && (
                        <button onClick={() => setOpenChannelMenu(openChannelMenu === 'color' ? null : 'color')} style={menuButtonStyle(openChannelMenu === 'color', '#a78bfa')}>
                            Color ▾
                        </button>
                    )}
                    {hasMaskChannels && (
                        <button onClick={() => setOpenChannelMenu(openChannelMenu === 'mask' ? null : 'mask')} style={menuButtonStyle(openChannelMenu === 'mask', '#34d399')}>
                            Mask ▾
                        </button>
                    )}
                </div>

                <div style={{ flex: 1 }} />

                <div style={{ width: 1, height: 20, backgroundColor: '#444' }} />

                <button
                    onClick={handleAddKeyframe}
                    disabled={!segment && !isGlobalMode}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: '#fff',
                        fontSize: 12,
                        cursor: (segment || isGlobalMode) ? 'pointer' : 'not-allowed',
                        opacity: (segment || isGlobalMode) ? 1 : 0.5
                    }}
                >
                    + Key
                </button>

                <button
                    onClick={handleFlatTangents}
                    disabled={selectedKeys.size === 0}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: selectedKeys.size > 0 ? '#3b82f6' : '#666',
                        fontSize: 12,
                        cursor: selectedKeys.size > 0 ? 'pointer' : 'not-allowed'
                    }}
                    title="Flatten Tangents (zero slope)"
                >
                    Flat
                </button>

                <button
                    onClick={handleAutoTangents}
                    disabled={selectedKeys.size === 0}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: selectedKeys.size > 0 ? '#3b82f6' : '#666',
                        fontSize: 12,
                        cursor: selectedKeys.size > 0 ? 'pointer' : 'not-allowed'
                    }}
                    title="Auto Tangents (smooth)"
                >
                    Auto
                </button>

                <button
                    onClick={handleDeleteSelected}
                    disabled={selectedKeys.size === 0}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: selectedKeys.size > 0 ? '#ff4444' : '#666',
                        fontSize: 12,
                        cursor: selectedKeys.size > 0 ? 'pointer' : 'not-allowed'
                    }}
                >
                    Delete
                </button>

                <div style={{ width: 1, height: 20, backgroundColor: '#444' }} />

                <button
                    onClick={handleSimplifyToggle}
                    disabled={keyframes.length <= 2}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: simplifyActive ? '1px solid #22d3ee' : '1px solid #444',
                        backgroundColor: simplifyActive ? '#22d3ee20' : '#333',
                        color: simplifyActive ? '#22d3ee' : keyframes.length > 2 ? '#22d3ee' : '#666',
                        fontSize: 12,
                        cursor: keyframes.length > 2 ? 'pointer' : 'not-allowed'
                    }}
                    title={simplifyActive
                        ? 'Turn off Simplify'
                        : selectedKeys.size > 0
                            ? 'Simplify selected keyframes (RDP)'
                            : 'Simplify all keyframes (RDP) — select keys to limit scope'}
                >
                    Simplify
                </button>

                <button
                    onClick={handleClampToggle}
                    disabled={!clampActive && selectedKeys.size === 0}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: clampActive ? '1px solid #a78bfa' : '1px solid #444',
                        backgroundColor: clampActive ? '#a78bfa20' : '#333',
                        color: clampActive ? '#a78bfa' : selectedKeys.size > 0 ? '#a78bfa' : '#666',
                        fontSize: 12,
                        cursor: (!clampActive && selectedKeys.size === 0) ? 'not-allowed' : 'pointer'
                    }}
                    title={clampActive ? "Turn off Clamp" : selectedKeys.size > 0 ? "Clamp selected values" : "Clamp (Select keys first)"}
                >
                    Clamp
                </button>

                <button
                    onClick={handleSmoothToggle}
                    disabled={keyframes.length < 3}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: smoothActive ? '1px solid #34d399' : '1px solid #444',
                        backgroundColor: smoothActive ? '#34d39920' : '#333',
                        color: smoothActive ? '#34d399' : keyframes.length >= 3 ? '#34d399' : '#666',
                        fontSize: 12,
                        cursor: keyframes.length < 3 ? 'not-allowed' : 'pointer'
                    }}
                    title={smoothActive
                        ? 'Turn off Smooth'
                        : selectedKeys.size > 0
                            ? 'Smooth selected keyframes (Gaussian)'
                            : 'Smooth all keyframes (Gaussian) — select keys to limit scope'}
                >
                    Smooth
                </button>

                <div style={{ width: 1, height: 20, backgroundColor: '#444' }} />

                <button
                    onClick={() => {
                        // Clear Y: Reset translateY to 0 on ALL keyframes, unconditionally
                        const newKeyframes = keyframes.map(kf => ({
                            ...kf,
                            translateY: 0,
                        })).filter(kf => {
                            // Remove keyframes that are now all-default
                            return kf.translateX !== 0 || kf.translateY !== 0 || kf.scale !== 1 || kf.rotation !== 0 || (kf.pivotX != null && kf.pivotX !== 50) || (kf.pivotY != null && kf.pivotY !== 50);
                        });
                        onUpdateKeyframes(newKeyframes);
                        setSelectedKeys(new Set());
                    }}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: '#ff4444',
                        fontSize: 12,
                        cursor: 'pointer'
                    }}
                    title="Clear all keyframes for active channels"
                >
                    Clear Y
                </button>

                <button
                    onClick={() => {
                        // Match Previous (<)
                        if (selectedKeys.size === 0) return;

                        // Sort keyframes by time
                        const sorted = [...keyframes].sort((a, b) => a.time - b.time);
                        const newKfs = [...keyframes];

                        selectedKeys.forEach(key => {
                            const [timeStr, ch] = key.split(':');
                            const time = parseFloat(timeStr);
                            const kfIndex = newKfs.findIndex(k => Math.abs(k.time - time) < 0.001);
                            if (kfIndex <= 0) return; // No previous

                            // Find previous keyframe index
                            // Since we allow multiselect, we should look at original sorted list
                            // But we act on newKfs. 
                            // Simplest: Find index in sorted, take value from sorted[index-1]
                            const sortedIdx = sorted.findIndex(k => Math.abs(k.time - time) < 0.001);
                            if (sortedIdx > 0) {
                                const prevVal = kfVal(sorted[sortedIdx - 1], ch as ChannelType);
                                if (kfIndex !== -1) (newKfs[kfIndex] as any)[ch] = prevVal;
                            }
                        });
                        onUpdateKeyframes(newKfs);
                    }}
                    disabled={selectedKeys.size === 0}
                    style={{
                        padding: '4px 8px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: selectedKeys.size > 0 ? '#fff' : '#666',
                        fontSize: 12,
                        cursor: selectedKeys.size > 0 ? 'pointer' : 'not-allowed'
                    }}
                    title="Match value of previous keyframe"
                >
                    &lt; Match
                </button>

                <button
                    onClick={() => {
                        // Match Next (>)
                        if (selectedKeys.size === 0) return;

                        const sorted = [...keyframes].sort((a, b) => a.time - b.time);
                        const newKfs = [...keyframes];

                        selectedKeys.forEach(key => {
                            const [timeStr, ch] = key.split(':');
                            const time = parseFloat(timeStr);
                            const kfIndex = newKfs.findIndex(k => Math.abs(k.time - time) < 0.001);
                            if (kfIndex === -1) return;

                            const sortedIdx = sorted.findIndex(k => Math.abs(k.time - time) < 0.001);
                            if (sortedIdx !== -1 && sortedIdx < sorted.length - 1) {
                                const nextVal = kfVal(sorted[sortedIdx + 1], ch as ChannelType);
                                (newKfs[kfIndex] as any)[ch] = nextVal;
                            }
                        });
                        onUpdateKeyframes(newKfs);
                    }}
                    disabled={selectedKeys.size === 0}
                    style={{
                        padding: '4px 8px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: selectedKeys.size > 0 ? '#fff' : '#666',
                        fontSize: 12,
                        cursor: selectedKeys.size > 0 ? 'pointer' : 'not-allowed'
                    }}
                    title="Match value of next keyframe"
                >
                    Match &gt;
                </button>

                <div style={{ width: 1, height: 20, backgroundColor: '#444' }} />

                <button
                    onClick={fitToView}
                    style={{
                        padding: '4px 12px',
                        borderRadius: 4,
                        border: '1px solid #444',
                        backgroundColor: '#333',
                        color: '#fff',
                        fontSize: 12,
                        cursor: 'pointer'
                    }}
                >
                    Fit
                </button>

                <button
                    onClick={onClose}
                    style={{
                        padding: '4px 8px',
                        borderRadius: 4,
                        border: 'none',
                        backgroundColor: 'transparent',
                        color: '#888',
                        fontSize: 16,
                        cursor: 'pointer'
                    }}
                >
                    ✕
                </button>
            </div>

            {/* Simplify / Clamp / Smooth slider bar */}
            {(simplifyActive || clampActive || smoothActive) && (
                <div style={{
                    height: 32, padding: '0 12px', display: 'flex', alignItems: 'center', gap: 10,
                    borderBottom: '1px solid #333', backgroundColor: '#1e1e1e', fontSize: 11
                }}>
                    <span style={{
                        color: simplifyActive ? '#22d3ee' : clampActive ? '#a78bfa' : '#34d399',
                        fontWeight: 600, minWidth: 60
                    }}>
                        {simplifyActive ? 'Tolerance' : clampActive ? 'Threshold' : 'Strength'}
                    </span>
                    <input
                        type="range" min={0} max={100} step={1}
                        value={simplifyActive ? simplifyAmount : clampActive ? clampAmount : smoothAmount}
                        onChange={e => {
                            const v = Number(e.target.value);
                            if (simplifyActive) handleSimplifySlider(v);
                            else if (clampActive) handleClampSlider(v);
                            else handleSmoothSlider(v);
                        }}
                        style={{
                            flex: 1,
                            accentColor: simplifyActive ? '#22d3ee' : clampActive ? '#a78bfa' : '#34d399',
                            height: 4
                        }}
                    />
                    <span style={{ color: '#888', fontFamily: 'monospace', minWidth: 30, textAlign: 'right' }}>
                        {simplifyActive ? simplifyAmount : clampActive ? clampAmount : smoothAmount}%
                    </span>
                    <span style={{ color: '#666', fontSize: 10 }}>
                        {simplifyActive
                            ? simplifySelectedRef.current.size > 0
                                ? `${keyframes.length} of ${preSimplifyRef.current?.length ?? '?'} keys (${simplifySelectedRef.current.size} selected)`
                                : `${keyframes.length} of ${preSimplifyRef.current?.length ?? '?'} keys (all)`
                            : clampActive
                                ? `${clampSelectedRef.current.size} keys`
                                : smoothSelectedRef.current.size > 0
                                    ? `${smoothSelectedRef.current.size} keys`
                                    : `${keyframes.length} keys (all)`
                        }
                    </span>
                </div>
            )}

            {/* Canvas */}
            <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
                {openChannelMenu && renderChannelMenu(openChannelMenu)}
                <div ref={containerRef} style={{ flex: 1, position: 'relative', minWidth: 0 }}>
                    <canvas
                        ref={canvasRef}
                        style={{
                            display: 'block',
                            touchAction: 'none', // Required for Mac trackpad pointer events to fire correctly
                            cursor: isDragging
                                ? (dragMode === 'marquee' ? 'crosshair' : dragMode === 'edit' || dragMode === 'handle' ? 'move' : 'grabbing')
                                : (hoveredHandle ? 'grab' : hoveredKey ? 'move' : 'crosshair')
                        }}
                        onWheel={handleWheel}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onContextMenu={e => e.preventDefault()}
                    />

                    {/* Marquee selection rectangle */}
                    {dragMode === 'marquee' && marqueeStart && marqueeEnd && (
                        <div style={{
                            position: 'absolute',
                            left: Math.min(marqueeStart.x, marqueeEnd.x),
                            top: Math.min(marqueeStart.y, marqueeEnd.y),
                            width: Math.abs(marqueeEnd.x - marqueeStart.x),
                            height: Math.abs(marqueeEnd.y - marqueeStart.y),
                            border: '1px dashed #3b82f6',
                            backgroundColor: 'rgba(59, 130, 246, 0.15)',
                            pointerEvents: 'none'
                        }} />
                    )}

                    {/* No segment message - only show when not in global mode */}
                    {!segment && !isGlobalMode && (
                        <div style={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#666',
                            fontSize: 14
                        }}>
                            Select a clip to edit keyframes
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default GraphEditor;
