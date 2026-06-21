# Hyperframes Integration Plan

## Direction

Vibe stays the main editor and timeline source of truth. Hyperframes becomes a template, preview, and rendering layer for reusable caption and graphic overlays.

This is safer than replacing Vibe with Hyperframes Studio because the two apps organize editing differently:

- Vibe edits project state, clips, dialogue events, graphic layers, tracking, and export together.
- Hyperframes Studio edits HTML/source-timed compositions and attributes.

The shared ground is not the app shell. It is the template runtime: structured effects, params, timelines, and renderable compositions.

## Build Phases

### Phase 1: Template Manifests

Status: started.

Each Hyperframe-style template gets a manifest:

- `params`: editable values such as font size, baseline, node width, colors, track amplitude, and animation duration.
- `graphChannels`: numeric params that can later be edited as curves.
- `path`: a dot path into the DSL, such as `style.fontSize`, `layout.bottom`, or `graphics.0.width`.

This makes JSON DSL templates much more useful because the app can understand what is editable instead of treating the JSON as an opaque blob.

### Phase 2: Param Editing

Status: started.

AI-generated caption DSLs and graphic DSLs now infer manifests automatically. Their params appear in the existing Hyperframes variable UI, and changing a param writes back into the DSL that preview/export already use.

This keeps the current WYSIWYG export guarantee: JSON DSL remains the safest route because preview and canvas export share the same interpreter.

### Phase 3: Dynamic Graph Channels

Status: next.

The graph editor already edits clip-level transforms. The next step is to let it receive dynamic channels from a template manifest.

Examples:

- `style.fontSize`
- `layout.bottom`
- `tracks.0.to`
- `graphics.0.x`
- `graphics.0.width`
- `graphics.2.opacity`

Those channels should become curves with keyframes, tangents, smoothing, simplify, and clamp, using the same interaction model as existing transform curves.

### Phase 4: Template Clips

Status: planned.

Dialogue templates and graphic templates should become first-class timeline items:

- Dialogue templates attach to dialogue events.
- Graphic templates live on the GFX track.
- Both share the same manifest/param/curve model.

### Phase 5: Official Hyperframes Runtime

Status: planned.

Use `@hyperframes/player` to clean up iframe playback for official HTML Hyperframes compositions.

Later, evaluate Hyperframes Producer/CLI for rendering raw HTML/GSAP templates into export-safe overlays. This should come after the JSON path is solid because raw HTML gives more visual freedom but less direct edit/control unless wrapped in a manifest.

