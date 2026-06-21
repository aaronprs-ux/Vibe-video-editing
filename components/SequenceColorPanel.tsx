import React, { useEffect, useMemo, useState } from 'react';
import type { ClipKeyframe, ColorCorrection } from '../types';
import { DEFAULT_COLOR_CORRECTION, isDefaultCC } from '../utils/colorCorrection';

interface Props {
  colorCorrection?: ColorCorrection;
  keyframes?: ClipKeyframe[];
  keyframeCount?: number;
  currentTime?: number;
  histogram?: SequenceHistogramData | null;
  onChange: (field: keyof ColorCorrection, value: number) => void;
  onAddKey: () => void;
  onOpenGraph: () => void;
  onReset: () => void;
}

export type SequenceHistogramData = {
  luma: number[];
  red: number[];
  green: number[];
  blue: number[];
  pixelCount: number;
  sourceLabel?: string;
};

type ColorPreset = {
  id: string;
  name: string;
  values: ColorCorrection;
  builtIn?: boolean;
};

const STORAGE_KEY = 'vibecut-sequence-color-presets';
const COLOR_FIELDS: Array<keyof ColorCorrection> = [
  'exposure',
  'brightness',
  'contrast',
  'highlights',
  'shadows',
  'saturation',
  'temperature',
  'tint',
  'hueRotate',
  'gamma',
];

const BUILT_IN_PRESETS: ColorPreset[] = [
  {
    id: 'builtin-clean-sermon',
    name: 'Clean Sermon',
    builtIn: true,
    values: { ...DEFAULT_COLOR_CORRECTION, exposure: 6, contrast: 108, highlights: -10, shadows: 8, saturation: 104, temperature: 4 },
  },
  {
    id: 'builtin-warm-testimony',
    name: 'Warm Testimony',
    builtIn: true,
    values: { ...DEFAULT_COLOR_CORRECTION, exposure: 4, brightness: 104, contrast: 106, shadows: 12, saturation: 110, temperature: 16, tint: 3 },
  },
  {
    id: 'builtin-cinematic-depth',
    name: 'Cinematic Depth',
    builtIn: true,
    values: { ...DEFAULT_COLOR_CORRECTION, exposure: -4, contrast: 118, highlights: -18, shadows: -10, saturation: 96, temperature: -5, gamma: 0.94 },
  },
];

function loadUserPresets(): ColorPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && p.values)
      .map(p => ({ id: p.id, name: p.name, values: { ...DEFAULT_COLOR_CORRECTION, ...p.values } }));
  } catch {
    return [];
  }
}

function saveUserPresets(presets: ColorPreset[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets.map(p => ({
      id: p.id,
      name: p.name,
      values: p.values,
    }))));
  } catch {
    // Presets are convenience-only; storage failures should not block editing.
  }
}

function histogramPath(values: number[], max: number, width = 240, height = 92): string {
  if (!values.length || max <= 0) return '';
  const step = width / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => {
    const x = i * step;
    const y = height - Math.min(1, v / max) * height;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  return `M 0,${height} L ${pts.join(' L ')} L ${width},${height} Z`;
}

function HistogramScope({ histogram }: { histogram?: SequenceHistogramData | null }) {
  const max = useMemo(() => {
    if (!histogram) return 0;
    return Math.max(
      1,
      ...histogram.luma,
      ...histogram.red,
      ...histogram.green,
      ...histogram.blue
    );
  }, [histogram]);

  if (!histogram || histogram.pixelCount <= 0) {
    return (
      <div className="h-28 rounded border border-[#333] bg-[#101010] p-3 flex items-center justify-center text-center text-[10px] leading-snug text-gray-500">
        No active video frame available for scopes.
      </div>
    );
  }

  return (
    <div className="rounded border border-[#333] bg-[#101010] p-2">
      <svg viewBox="0 0 240 110" className="w-full h-28" preserveAspectRatio="none">
        {[0, 1, 2, 3, 4].map(i => (
          <line key={`v-${i}`} x1={i * 60} y1="0" x2={i * 60} y2="92" stroke="#242424" strokeWidth="1" />
        ))}
        {[0, 1, 2, 3].map(i => (
          <line key={`h-${i}`} x1="0" y1={i * 23} x2="240" y2={i * 23} stroke="#242424" strokeWidth="1" />
        ))}
        <path d={histogramPath(histogram.red, max)} fill="rgba(239,68,68,0.28)" stroke="rgba(248,113,113,0.85)" strokeWidth="1" />
        <path d={histogramPath(histogram.green, max)} fill="rgba(34,197,94,0.24)" stroke="rgba(74,222,128,0.8)" strokeWidth="1" />
        <path d={histogramPath(histogram.blue, max)} fill="rgba(59,130,246,0.24)" stroke="rgba(96,165,250,0.8)" strokeWidth="1" />
        <path d={histogramPath(histogram.luma, max)} fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.9)" strokeWidth="1.5" />
        <text x="0" y="106" fill="#6b7280" fontSize="8">0</text>
        <text x="112" y="106" fill="#6b7280" fontSize="8">128</text>
        <text x="224" y="106" fill="#6b7280" fontSize="8">255</text>
      </svg>
      <div className="mt-1 flex items-center justify-between text-[9px] text-gray-500">
        <span>{histogram.sourceLabel || 'Current frame'}</span>
        <span>{histogram.pixelCount.toLocaleString()} sampled px</span>
      </div>
    </div>
  );
}

function ToneCurveControl({ cc, onChange }: { cc: ColorCorrection; onChange: (field: keyof ColorCorrection, value: number) => void }) {
  const curveValueAt = (x: number, correction = cc) => {
    const lift = correction.shadows / 100;
    const gamma = Math.max(0.1, correction.gamma || 1);
    const high = correction.highlights / 100;
    let y = Math.pow(x, 1 / gamma);
    y += lift * (1 - x) * 0.22;
    y += high * x * 0.22;
    return Math.max(0, Math.min(1, y));
  };

  const curvePath = useMemo(() => {
    const points = Array.from({ length: 24 }, (_, i) => {
      const x = i / 23;
      const y = curveValueAt(x);
      return `${10 + x * 180},${110 - y * 90}`;
    });
    return `M ${points.join(' L ')}`;
  }, [cc]);

  const anchorForField = (field: 'shadows' | 'gamma' | 'highlights') => {
    if (field === 'shadows') return 0.25;
    if (field === 'highlights') return 0.75;
    return 0.5;
  };

  const pointFromField = (field: 'shadows' | 'gamma' | 'highlights') => {
    const xNorm = anchorForField(field);
    return { x: 10 + xNorm * 180, y: 110 - curveValueAt(xNorm) * 90 };
  };

  const handlePointer = (field: 'shadows' | 'gamma' | 'highlights', e: React.PointerEvent<SVGCircleElement>) => {
    const svg = e.currentTarget.ownerSVGElement;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const viewY = ((e.clientY - rect.top) / rect.height) * 120;
    const targetValue = Math.max(0, Math.min(1, (110 - viewY) / 90));
    const x = anchorForField(field);
    const lift = cc.shadows / 100;
    const high = cc.highlights / 100;

    if (field === 'shadows') {
      const base = Math.pow(x, 1 / Math.max(0.1, cc.gamma || 1)) + high * x * 0.22;
      const next = ((targetValue - base) / ((1 - x) * 0.22)) * 100;
      onChange('shadows', Math.round(Math.max(-100, Math.min(100, next))));
      return;
    }

    if (field === 'highlights') {
      const base = Math.pow(x, 1 / Math.max(0.1, cc.gamma || 1)) + lift * (1 - x) * 0.22;
      const next = ((targetValue - base) / (x * 0.22)) * 100;
      onChange('highlights', Math.round(Math.max(-100, Math.min(100, next))));
      return;
    }

    const adjusted = targetValue - lift * (1 - x) * 0.22 - high * x * 0.22;
    const safeAdjusted = Math.max(0.001, Math.min(0.999, adjusted));
    const nextGamma = Math.log(x) / Math.log(safeAdjusted);
    onChange('gamma', parseFloat(Math.max(0.1, Math.min(3, nextGamma)).toFixed(2)));
  };

  return (
    <div className="rounded border border-[#333] bg-[#101010] p-2 space-y-2">
      <svg viewBox="0 0 200 120" className="w-full h-32 touch-none">
        {[0, 1, 2, 3].map(i => (
          <line key={`v-${i}`} x1={10 + i * 60} y1="10" x2={10 + i * 60} y2="110" stroke="#2a2a2a" strokeWidth="1" />
        ))}
        {[0, 1, 2].map(i => (
          <line key={`h-${i}`} x1="10" y1={20 + i * 40} x2="190" y2={20 + i * 40} stroke="#2a2a2a" strokeWidth="1" />
        ))}
        <line x1="10" y1="110" x2="190" y2="20" stroke="#444" strokeWidth="1" strokeDasharray="4 4" />
        <path d={curvePath} fill="none" stroke="#a5b4fc" strokeWidth="3" strokeLinecap="round" />
        <circle cx="10" cy="110" r="3" fill="#6366f1" />
        <circle cx="190" cy="20" r="3" fill="#6366f1" />
        {(['shadows', 'gamma', 'highlights'] as const).map(field => {
          const pt = pointFromField(field);
          return (
            <circle
              key={field}
              cx={pt.x}
              cy={pt.y}
              r="6"
              fill="#111827"
              stroke="#c4b5fd"
              strokeWidth="2"
              style={{ cursor: 'ns-resize' }}
              onPointerDown={e => {
                e.currentTarget.setPointerCapture(e.pointerId);
                handlePointer(field, e);
              }}
              onPointerMove={e => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) handlePointer(field, e);
              }}
            />
          );
        })}
      </svg>
      <div className="grid grid-cols-3 gap-2">
        <button onClick={() => onChange('shadows', 0)} className="rounded bg-[#181818] px-2 py-1 text-[9px] text-gray-400 hover:text-white">Shadows {cc.shadows}</button>
        <button onClick={() => onChange('gamma', 1)} className="rounded bg-[#181818] px-2 py-1 text-[9px] text-gray-400 hover:text-white">Gamma {cc.gamma}</button>
        <button onClick={() => onChange('highlights', 0)} className="rounded bg-[#181818] px-2 py-1 text-[9px] text-gray-400 hover:text-white">Highlights {cc.highlights}</button>
      </div>
    </div>
  );
}

function Slider({ label, value, defaultValue, min, max, step, onChange, unit, gradient, keyStatus }: {
  label: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  unit?: string;
  gradient?: string;
  keyStatus?: 'none' | 'elsewhere' | 'current';
}) {
  const modified = Math.abs(value - defaultValue) > 0.001;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px]">
        <span className={`flex items-center gap-1.5 ${modified ? 'text-indigo-300' : 'text-gray-400'}`}>
          <span
            className={
              keyStatus === 'current'
                ? 'text-yellow-300 drop-shadow-[0_0_4px_rgba(250,204,21,0.9)]'
                : keyStatus === 'elsewhere'
                  ? 'text-gray-500'
                  : 'text-[#3a3a3a]'
            }
            title={
              keyStatus === 'current'
                ? `${label} has a key at the playhead`
                : keyStatus === 'elsewhere'
                  ? `${label} has keys elsewhere`
                  : `${label} is not keyed`
            }
          >
            ◆
          </span>
          {label}
        </span>
        <span className="text-gray-500">{value}{unit || ''}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={e => onChange(parseFloat(e.target.value))}
        onDoubleClick={() => onChange(defaultValue)}
        className="w-full h-1 accent-indigo-400"
        style={gradient ? { background: gradient } : undefined}
      />
    </div>
  );
}

export default function SequenceColorPanel({
  colorCorrection,
  keyframes = [],
  keyframeCount = 0,
  currentTime = 0,
  histogram = null,
  onChange,
  onAddKey,
  onOpenGraph,
  onReset,
}: Props) {
  const cc = colorCorrection ?? DEFAULT_COLOR_CORRECTION;
  const isDefault = isDefaultCC(cc);
  const [userPresets, setUserPresets] = useState<ColorPreset[]>(() => loadUserPresets());
  const allPresets = useMemo(() => [...BUILT_IN_PRESETS, ...userPresets], [userPresets]);

  useEffect(() => {
    saveUserPresets(userPresets);
  }, [userPresets]);

  const getKeyStatus = (field: keyof ColorCorrection): 'none' | 'elsewhere' | 'current' => {
    const hasCurrent = keyframes.some(kf =>
      Math.abs(kf.time - currentTime) < 0.01 &&
      (kf.keyframeConfig?.[field] || Object.prototype.hasOwnProperty.call(kf.values ?? {}, field))
    );
    if (hasCurrent) return 'current';
    const hasElsewhere = keyframes.some(kf =>
      kf.keyframeConfig?.[field] || Object.prototype.hasOwnProperty.call(kf.values ?? {}, field)
    );
    return hasElsewhere ? 'elsewhere' : 'none';
  };

  const applyPreset = (presetId: string) => {
    const preset = allPresets.find(p => p.id === presetId);
    if (!preset) return;
    COLOR_FIELDS.forEach(field => onChange(field, preset.values[field]));
  };

  const handleSavePreset = () => {
    const defaultName = isDefault ? 'Neutral Sequence' : 'Sequence Look';
    const name = window.prompt('Name this sequence color preset', defaultName)?.trim();
    if (!name) return;
    setUserPresets(prev => [
      ...prev,
      {
        id: `preset_${Date.now()}`,
        name,
        values: { ...DEFAULT_COLOR_CORRECTION, ...cc },
      },
    ]);
  };

  const deletePreset = (presetId: string) => {
    setUserPresets(prev => prev.filter(p => p.id !== presetId));
  };

  return (
    <div className="h-full flex flex-col bg-[#1e1e1e]">
      <div className="p-3 border-b border-[#333] bg-[#252525]">
        <h2 className="font-bold text-gray-200 text-sm">Sequence Color</h2>
        <p className="mt-1 text-[10px] leading-snug text-gray-500">
          Applies one overall correction across the whole edit after per-clip color.
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {!isDefault && (
          <button
            onClick={onReset}
            className="w-full py-1.5 rounded text-[11px] font-bold bg-red-600/20 text-red-300 border border-red-600/40 hover:bg-red-600/30"
          >
            Reset Sequence Color
          </button>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={onAddKey}
            className="py-1.5 rounded text-[11px] font-bold bg-green-600/20 text-green-300 border border-green-600/40 hover:bg-green-600/30"
            title="Create a sequence color keyframe at the current timeline time"
          >
            + Color Key
          </button>
          <button
            onClick={onOpenGraph}
            className="py-1.5 rounded text-[11px] font-bold bg-indigo-600/20 text-indigo-300 border border-indigo-600/40 hover:bg-indigo-600/30"
            title="Open sequence color in the graph editor"
          >
            Graph
          </button>
        </div>

        <div className="rounded border border-[#333] bg-[#181818] p-2 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wide text-gray-400">Looks</span>
            <button
              onClick={handleSavePreset}
              className="px-2 py-1 rounded text-[10px] font-bold bg-sky-600/20 text-sky-200 border border-sky-500/40 hover:bg-sky-600/30"
              title="Save the current sequence color values as a reusable preset"
            >
              Save Preset
            </button>
          </div>
          <select
            value=""
            onChange={e => applyPreset(e.target.value)}
            className="w-full bg-[#101010] border border-[#333] rounded px-2 py-1.5 text-xs text-gray-200"
            title="Apply a built-in or saved sequence color preset"
          >
            <option value="" disabled>Apply preset...</option>
            {allPresets.map(p => (
              <option key={p.id} value={p.id}>{p.name}{p.builtIn ? ' (built-in)' : ''}</option>
            ))}
          </select>
          {userPresets.length > 0 && (
            <div className="space-y-1">
              {userPresets.map(p => (
                <div key={p.id} className="flex items-center gap-2 rounded bg-[#101010] px-2 py-1">
                  <button onClick={() => applyPreset(p.id)} className="flex-1 truncate text-left text-[10px] text-gray-300 hover:text-white">
                    {p.name}
                  </button>
                  <button onClick={() => deletePreset(p.id)} className="text-[10px] text-gray-500 hover:text-red-300" title="Delete preset">
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="text-[9px] text-gray-500">
          t={currentTime.toFixed(2)}s · {keyframeCount} color key{keyframeCount === 1 ? '' : 's'}
        </div>

        <Slider label="Exposure" value={cc.exposure} defaultValue={0} min={-100} max={100} step={1} keyStatus={getKeyStatus('exposure')} onChange={v => onChange('exposure', v)} />
        <Slider label="Brightness" value={cc.brightness} defaultValue={100} min={0} max={200} step={1} unit="%" keyStatus={getKeyStatus('brightness')} onChange={v => onChange('brightness', v)} />
        <Slider label="Contrast" value={cc.contrast} defaultValue={100} min={0} max={200} step={1} unit="%" keyStatus={getKeyStatus('contrast')} onChange={v => onChange('contrast', v)} />
        <Slider label="Highlights" value={cc.highlights} defaultValue={0} min={-100} max={100} step={1} keyStatus={getKeyStatus('highlights')} onChange={v => onChange('highlights', v)} />
        <Slider label="Shadows" value={cc.shadows} defaultValue={0} min={-100} max={100} step={1} keyStatus={getKeyStatus('shadows')} onChange={v => onChange('shadows', v)} />
        <Slider label="Saturation" value={cc.saturation} defaultValue={100} min={0} max={200} step={1} unit="%" keyStatus={getKeyStatus('saturation')} onChange={v => onChange('saturation', v)} />
        <Slider
          label="Temperature"
          value={cc.temperature}
          defaultValue={0}
          min={-100}
          max={100}
          step={1}
          keyStatus={getKeyStatus('temperature')}
          onChange={v => onChange('temperature', v)}
          gradient="linear-gradient(to right, #4488ff, #888, #ff8844)"
        />
        <Slider
          label="Tint"
          value={cc.tint}
          defaultValue={0}
          min={-100}
          max={100}
          step={1}
          keyStatus={getKeyStatus('tint')}
          onChange={v => onChange('tint', v)}
          gradient="linear-gradient(to right, #44ff88, #888, #ff44ff)"
        />
        <Slider label="Hue Rotate" value={cc.hueRotate} defaultValue={0} min={-180} max={180} step={1} unit="deg" keyStatus={getKeyStatus('hueRotate')} onChange={v => onChange('hueRotate', v)} />
        <Slider label="Gamma" value={cc.gamma} defaultValue={1} min={0.1} max={3} step={0.01} keyStatus={getKeyStatus('gamma')} onChange={v => onChange('gamma', v)} />

        <div className="pt-3 border-t border-[#333] space-y-3">
          <div>
            <h3 className="text-xs font-bold text-gray-200">Advanced Color</h3>
            <p className="mt-1 text-[10px] leading-snug text-gray-500">
              Scopes and grading controls for the full sequence. The histogram samples the current video frame.
            </p>
          </div>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wide text-gray-400">Histogram</span>
              <span className="text-[9px] text-gray-600">RGB + luma</span>
            </div>
            <HistogramScope histogram={histogram} />
          </section>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wide text-gray-400">Tone Curve</span>
              <span className="text-[9px] text-gray-600">drag points or use sliders</span>
            </div>
            <ToneCurveControl cc={cc} onChange={onChange} />
          </section>

          <section className="space-y-2">
            <span className="text-[10px] font-bold uppercase tracking-wide text-gray-400">Color Balance</span>
            <div className="rounded border border-[#333] bg-[#101010] p-2 space-y-3">
              <Slider
                label="Temp"
                value={cc.temperature}
                defaultValue={0}
                min={-100}
                max={100}
                step={1}
                gradient="linear-gradient(to right, #2563eb, #737373, #f97316)"
                onChange={v => onChange('temperature', v)}
              />
              <Slider
                label="Tint"
                value={cc.tint}
                defaultValue={0}
                min={-100}
                max={100}
                step={1}
                gradient="linear-gradient(to right, #22c55e, #737373, #d946ef)"
                onChange={v => onChange('tint', v)}
              />
              <Slider
                label="Hue"
                value={cc.hueRotate}
                defaultValue={0}
                min={-180}
                max={180}
                step={1}
                unit="deg"
                gradient="linear-gradient(to right, #ef4444, #eab308, #22c55e, #06b6d4, #3b82f6, #a855f7, #ef4444)"
                onChange={v => onChange('hueRotate', v)}
              />
              <Slider
                label="Sat"
                value={cc.saturation}
                defaultValue={100}
                min={0}
                max={200}
                step={1}
                unit="%"
                gradient="linear-gradient(to right, #737373, #818cf8)"
                onChange={v => onChange('saturation', v)}
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
