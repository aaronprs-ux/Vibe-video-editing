import type {
  GraphicNode,
  HyperframeCurveChannel,
  HyperframeTemplateManifest,
  HyperframesDSL,
  HyperframesVariable,
} from '../types';

type TemplateKind = HyperframeTemplateManifest['kind'];

const CHANNEL_COLORS = [
  '#ff4444', '#44ff44', '#3b82f6', '#f97316', '#fbbf24',
  '#06b6d4', '#8b5cf6', '#ec4899', '#14b8a6', '#f43f5e',
];

interface ParamSpec {
  path: string;
  label: string;
  group: NonNullable<HyperframesVariable['group']>;
  type: HyperframesVariable['type'];
  defaultValue: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  animatable?: boolean;
}

export function inferHyperframeTemplateManifest(
  dsl: HyperframesDSL,
  kind: TemplateKind = dsl.graphics?.length ? 'graphic' : 'caption',
): HyperframeTemplateManifest {
  const params: HyperframesVariable[] = [];
  const channels: HyperframeCurveChannel[] = [];

  const addParam = (spec: ParamSpec) => {
    const name = pathToParamName(spec.path);
    if (params.some(p => p.name === name)) return;
    const channelColor = spec.animatable && spec.type === 'number'
      ? CHANNEL_COLORS[channels.length % CHANNEL_COLORS.length]
      : undefined;

    params.push({
      name,
      type: spec.type,
      group: spec.group,
      label: spec.label,
      defaultValue: spec.defaultValue,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      path: spec.path,
      animatable: !!spec.animatable,
      unit: spec.unit,
      channelColor,
    });

    if (spec.animatable && spec.type === 'number') {
      channels.push({
        id: name,
        label: spec.label,
        path: spec.path,
        defaultValue: Number(spec.defaultValue),
        min: spec.min,
        max: spec.max,
        step: spec.step,
        unit: spec.unit,
        color: channelColor,
      });
    }
  };

  addIfNumber(dsl.layout?.bottom, { path: 'layout.bottom', label: 'Baseline', group: 'Layout', min: 0, max: 1080, step: 1, unit: 'px', animatable: true }, addParam);
  addIfNumber(dsl.layout?.maxWidth, { path: 'layout.maxWidth', label: 'Max Width', group: 'Layout', min: 100, max: 1920, step: 1, unit: 'px', animatable: true }, addParam);
  addIfNumber(dsl.layout?.lineHeight, { path: 'layout.lineHeight', label: 'Line Height', group: 'Layout', min: 0.8, max: 3, step: 0.01, animatable: true }, addParam);

  addIfNumber(dsl.style?.fontSize, { path: 'style.fontSize', label: 'Font Size', group: 'Text', min: 10, max: 400, step: 1, unit: 'px', animatable: true }, addParam);
  addIfString(dsl.style?.color, { path: 'style.color', label: 'Text Color', group: 'Text', type: 'color', animatable: false }, addParam);
  addIfNumber(dsl.style?.letterSpacing, { path: 'style.letterSpacing', label: 'Letter Spacing', group: 'Text', min: -10, max: 50, step: 0.1, unit: 'px', animatable: true }, addParam);

  addIfNumber(dsl.duration, { path: 'duration', label: 'Unit Duration', group: 'Animation', min: 0.05, max: 10, step: 0.01, unit: 's', animatable: false }, addParam);
  addIfNumber(dsl.stagger, { path: 'stagger', label: 'Stagger', group: 'Animation', min: 0, max: 2, step: 0.01, unit: 's', animatable: false }, addParam);

  dsl.tracks?.forEach((track, index) => {
    const labelPrefix = `Track ${index + 1} ${track.prop}`;
    addIfNumber(track.from, { path: `tracks.${index}.from`, label: `${labelPrefix} From`, group: 'Motion', min: -1000, max: 1000, step: 0.1, animatable: true }, addParam);
    addIfNumber(track.to, { path: `tracks.${index}.to`, label: `${labelPrefix} To`, group: 'Motion', min: -1000, max: 1000, step: 0.1, animatable: true }, addParam);
    addIfNumber(track.amplitude, { path: `tracks.${index}.amplitude`, label: `${labelPrefix} Amplitude`, group: 'Motion', min: -1000, max: 1000, step: 0.1, animatable: true }, addParam);
    addIfNumber(track.period, { path: `tracks.${index}.period`, label: `${labelPrefix} Period`, group: 'Motion', min: 0.05, max: 60, step: 0.01, unit: 's', animatable: true }, addParam);
  });

  dsl.graphics?.forEach((node, index) => addGraphicNodeParams(node, index, addParam));

  return {
    id: `manifest_${slugify(dsl.name || kind)}_${kind}`,
    name: dsl.name || (kind === 'graphic' ? 'Graphic Template' : 'Caption Template'),
    kind,
    version: 1,
    params,
    graphChannels: channels,
  };
}

export function getDefaultTemplateVariables(manifest: HyperframeTemplateManifest): Record<string, string | number | boolean> {
  return Object.fromEntries(manifest.params.map(param => [param.name, param.defaultValue ?? '']));
}

export function applyTemplateVariablesToDSL(
  dsl: HyperframesDSL,
  manifest: HyperframeTemplateManifest | undefined,
  variables: Record<string, string | number | boolean>,
): HyperframesDSL {
  if (!manifest) return dsl;
  let next: any = clonePlain(dsl);
  for (const param of manifest.params) {
    if (!param.path || !(param.name in variables)) continue;
    next = setByPath(next, param.path, coerceParamValue(param, variables[param.name]));
  }
  next.manifest = manifest;
  return next;
}

export function coerceParamValue(param: HyperframesVariable, value: string | number | boolean): string | number | boolean {
  if (param.type === 'number') {
    const raw = typeof value === 'number' ? value : parseFloat(String(value));
    const n = Number.isFinite(raw) ? raw : Number(param.defaultValue ?? 0);
    const min = param.min ?? -Infinity;
    const max = param.max ?? Infinity;
    return Math.max(min, Math.min(max, n));
  }
  if (param.type === 'boolean') return Boolean(value);
  return value;
}

function addGraphicNodeParams(node: GraphicNode, index: number, addParam: (spec: ParamSpec) => void): void {
  const base = `graphics.${index}`;
  const name = node.id ? `${node.kind} ${node.id}` : `${node.kind} ${index + 1}`;
  addIfNumber(node.x, { path: `${base}.x`, label: `${name} X`, group: 'Graphics', min: -1920, max: 3840, step: 1, unit: 'px', animatable: true }, addParam);
  addIfNumber(node.y, { path: `${base}.y`, label: `${name} Y`, group: 'Graphics', min: -1080, max: 2160, step: 1, unit: 'px', animatable: true }, addParam);
  addIfNumber(node.opacity, { path: `${base}.opacity`, label: `${name} Opacity`, group: 'Graphics', min: 0, max: 1, step: 0.01, animatable: true }, addParam);

  if ('fill' in node && typeof node.fill === 'string') {
    addParam({ path: `${base}.fill`, label: `${name} Fill`, group: 'Graphics', type: 'color', defaultValue: node.fill, animatable: false });
  }
  if ('color' in node && typeof node.color === 'string') {
    addParam({ path: `${base}.color`, label: `${name} Color`, group: 'Graphics', type: 'color', defaultValue: node.color, animatable: false });
  }
  if ('width' in node) addIfNumber(node.width, { path: `${base}.width`, label: `${name} Width`, group: 'Graphics', min: 1, max: 3840, step: 1, unit: 'px', animatable: true }, addParam);
  if ('height' in node) addIfNumber(node.height, { path: `${base}.height`, label: `${name} Height`, group: 'Graphics', min: 1, max: 2160, step: 1, unit: 'px', animatable: true }, addParam);
  if ('radius' in node) addIfNumber(node.radius, { path: `${base}.radius`, label: `${name} Radius`, group: 'Graphics', min: 0, max: 1920, step: 1, unit: 'px', animatable: true }, addParam);
  if ('fontSize' in node) addIfNumber(node.fontSize, { path: `${base}.fontSize`, label: `${name} Font Size`, group: 'Graphics', min: 8, max: 400, step: 1, unit: 'px', animatable: true }, addParam);
}

function addIfNumber(value: unknown, spec: Omit<ParamSpec, 'type' | 'defaultValue'>, addParam: (spec: ParamSpec) => void) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    addParam({ ...spec, type: 'number', defaultValue: value });
  }
}

function addIfString(value: unknown, spec: Omit<ParamSpec, 'defaultValue'>, addParam: (spec: ParamSpec) => void) {
  if (typeof value === 'string') addParam({ ...spec, defaultValue: value });
}

function setByPath(obj: any, path: string, value: unknown): any {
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

function pathToParamName(path: string): string {
  return path.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'template';
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
