# Codex Playback Branch Post-Mortem

Date: 2026-05-07
Workspace observed: `C:\Users\Nathan\Documents\code\Vibe-video-editing-`
Observed git branch: `main`

## Executive Summary

This work attempted to integrate Hyperframes-style template manifests and fix a broken export/import/playback path for generated shorts in Vibe Video Editor. The Hyperframes template planning work was relatively contained, but the playback fixes became unstable because they tried to patch symptoms inside an already complex preview engine.

The main failure was continuing to layer fixes onto a multi-video-element playback model without first simplifying the architecture. Imported shorts made of several cuts from the same long source video were represented as multiple timeline segments, each with its own `<video>` element pointing at the same cached source. Playback across cuts then depended on every element being preloaded, seeked, visible, unpaused, routed through audio, and synced at exactly the right moment. That proved brittle.

For the next attempt, do not continue incrementally from these playback changes. Start from a clean branch and design the preview engine around one authoritative timeline clock and either one shared media element per source media item or a small controlled media pool. Treat segment cuts as source-time windows, not independent video players.

## User-Visible Failure Pattern

- Importing/exporting a generated short to the main timeline could succeed.
- Scrubbing sometimes showed the correct frame for later cuts.
- Pressing play often made the viewport go black when the playhead entered the next cut.
- The playhead and video were sometimes out of sync.
- Stop/pause sometimes stopped the playhead but not the media element, or vice versa.
- Transcript/dialogue overlays were not consistently imported or played in sync.
- Earlier JSON import failures happened because LLM output declared a 30s/60s short while the selected source ranges added up to much longer edits.

## Important Context

Generated shorts use source-video timestamps. For example, a short may contain:

```json
[
  { "startTime": 1234.96, "endTime": 1242.96 },
  { "startTime": 1274.96, "endTime": 1282.96 }
]
```

Those are not timeline times. They are source ranges in the original long video. When exported/imported to the editor, they should become sequential timeline segments:

- Timeline segment 1: timeline `0-8`, source `1234.96-1242.96`
- Timeline segment 2: timeline `8-16`, source `1274.96-1282.96`

The preview must render source frame:

```ts
sourceTime = segment.startTime + (timelineTime - segment.timelineStart)
```

That mapping is correct. The bug was not simply "wrong math"; it was also media readiness, playback ownership, and multiple media elements fighting each other.

## What Was Changed

This is a high-level map of the dirty changes that matter to the next engineer/LLM.

### Hyperframes Template Work

Files involved:

- `docs/hyperframes-integration-plan.md`
- `types.ts`
- `utils/hyperframesTemplateManifest.ts`
- `utils/hyperframesDSL.ts`
- `components/remotion/TemplateManager.tsx`
- `components/GraphicLayerPanel.tsx`
- `components/GraphEditor.tsx`
- `components/hyperframes/HyperframesVariableForm.tsx`
- `components/hyperframes/HyperframesAIGenerator.tsx`

Intent:

- Add a template manifest layer for Hyperframes-like graphics/dialogue templates.
- Allow variables/defaults to be inferred from DSL.
- Connect template variables to graph-editor-addressable channels.

This work is conceptually useful but should be reviewed independently of playback fixes.

### LLM Prompt And JSON Import Work

Files involved:

- `server/server.cjs`
- `services/contentAIService.ts`

Intent:

- Make generated-short prompts stricter.
- Tell the LLM that clip ranges are real source ranges, not compressed durations.
- Validate that `totalDuration` matches the sum of clip durations.
- Reject or filter generated shorts with invalid timings.
- Avoid unsafe phrase matching that can expand a short from 30s to hours because a repeated phrase matched the wrong transcript location.

This direction was good. Keep the idea, but test it independently.

### Video Cache/Import Work

Files involved:

- `server/server.cjs`
- `App.tsx`

Intent:

- Avoid fetching a whole 276MB video blob into the browser during "export short to timeline".
- Add an `/api/ensure-video-cache` backend endpoint that makes sure the YouTube/source video is downloaded to local disk.
- Use `/api/local-video?videoId=...` as a stream URL in the editor.

This likely fixed the "Failed to fetch" issue, but it changed the frontend media item from a real browser `File`/blob URL to a stream-backed URL with an empty placeholder `File`. That exposed assumptions elsewhere in the app, such as waveform/audio-buffer code expecting a real file.

## What Went Wrong

### 1. Too Many Symptom Fixes In `App.tsx`

Playback logic was patched in place:

- add preload lookahead
- prevent repeated `videoEl.src` reloads
- pause stale refs
- sync `currentTime` on load events
- add ready-state checks
- add bigger green debug text
- add playback generation guards
- manually pause all video elements

Each individual patch was plausible, but together they made `App.tsx` more complicated without creating a single source of truth for playback.

The next attempt should resist patching more cases into the current effect. Extract a small playback controller with a clear contract instead.

### 2. Multiple `<video>` Elements For One Source Is The Core Risk

For a generated short with 4 cuts from the same source video, the editor rendered up to 4 separate `<video>` elements, all with the same source URL but different desired source times.

At a cut:

- old segment element must pause/hide
- new segment element must be mounted or already mounted
- new element must have metadata
- new element must be seekable to a far source timestamp
- new element must decode a frame
- new element must call `play()` inside a valid user-gesture chain or be allowed by browser policy
- audio routing must not leave it muted
- React re-render must not replace the ref at the wrong time

This is too fragile.

Recommended replacement:

- Use one preview media element per active source media item, not per cut.
- On each timeline tick, find the active segment and seek the shared element to the mapped source time if needed.
- For upcoming cuts from the same source, do not create another video element. Just keep the same element and jump source time at the cut.
- For cuts between different source media, use a two-element pool: current and next.

### 3. The Clock Ownership Was Unclear

The system alternated between:

- wall-clock `requestAnimationFrame`
- `project.currentTime`
- `videoEl.currentTime`
- React state updates
- media events like `loadeddata`, `canplay`, `seeked`

This created inverted play/pause symptoms and playhead drift.

Recommended rule:

- `project.currentTime` should be the preview timeline clock.
- In normal preview, advance it from `requestAnimationFrame` while playing.
- Media elements are slaves. They seek/play/pause to match the timeline; they should not become the master clock.
- During export/offline render, use a separate deterministic render clock.

### 4. Streaming Cached Files Exposed File Assumptions

Using `/api/local-video` as a stream URL is probably the right direction for large files, but other parts of the app expected `media.file` to be a real `File`:

- waveform rendering
- audio buffer extraction
- snap-to-silence
- possibly subtitle/dialogue extraction paths

The quick workaround created `new File([], "title.mp4")`, then skipped audio-buffer work when `file.size === 0`. That is not a robust media model.

Recommended replacement:

```ts
type MediaSource =
  | { kind: "blob"; file: File; objectUrl: string }
  | { kind: "local-cache"; videoId: string; streamUrl: string; localPath?: string }
  | { kind: "remote"; url: string };
```

Then every subsystem must explicitly handle source kind.

### 5. Debugging Was Limited

The browser automation tool could not be used because the Node runtime available to the `node_repl` browser skill was too old:

```text
found v22.15.1, requires >= v22.22.0
```

That meant console logs and browser state could not be inspected directly through the in-app browser automation. The green on-screen debug readout helped but was a poor substitute.

Before continuing, fix browser automation or add an in-app playback diagnostics panel that logs:

- active segment id
- timeline time
- mapped source time
- video `currentTime`
- `readyState`
- `networkState`
- `paused`
- `seeking`
- media URL/source kind
- whether the element is mounted and visible

## What Should Be Preserved

The following ideas are worth carrying forward, but not necessarily the exact code:

- Validate LLM JSON before import.
- Require `totalDuration` to equal the sum of clip ranges.
- Treat LLM times as source times.
- Use a backend cache endpoint instead of streaming huge downloads through the browser during import.
- Avoid repeated `videoEl.src = media.url; videoEl.load()` on every timeline tick.
- Keep a debug overlay or diagnostics panel while rebuilding playback.

## What Should Be Reverted Or Avoided

Avoid carrying forward the patched playback engine as-is:

- playback generation guards
- global `document.querySelectorAll('video').pause()`
- many per-element media event retries
- large preload windows as the main strategy
- empty placeholder `File` as the long-term representation for cached media
- per-cut `<video>` element ownership for generated shorts from the same source

Those were attempts to stabilize the current architecture, not a clean solution.

## Recommended Fresh Plan

1. Start from a clean branch.

   The current workspace was observed on `main` with many dirty files. Do not assume it is a safe branch state.

2. Add a media-source abstraction.

   Make blob, local-cache, and remote media explicit. Do not pretend a cached stream is an empty `File`.

3. Rebuild preview playback around a `PreviewPlaybackController`.

   Responsibilities:

   - own play/pause state
   - own RAF loop
   - own active segment lookup
   - map timeline time to source time
   - command media elements
   - expose diagnostics

4. Use one video element per source media, or a two-element pool.

   For generated shorts, most cuts come from one long source. A single source media element should jump between source ranges. Separate timeline segments should not imply separate video players.

5. Keep transcript/dialogue as timeline data derived from source-time windows.

   For each source transcript segment, include it in a timeline cut if it overlaps the source range, then convert it into timeline time:

   ```ts
   timelineStart = cut.timelineStart + (transcript.start - cut.sourceStart)
   timelineEnd = cut.timelineStart + (transcript.end - cut.sourceStart)
   ```

6. Add deterministic tests before UI polish.

   Minimal tests:

   - two cuts from same source play across boundary
   - play from middle of second cut
   - scrub into second cut while paused
   - pause during second cut stops media and playhead
   - transcript event appears at expected timeline time
   - cached stream source does not call file-only audio-buffer code

## Suggested Acceptance Criteria

- Import a generated short with at least 3 non-contiguous cuts from the same long video.
- Press play from timeline start: video remains visible through all cut boundaries.
- Press play from the middle of cut 2: correct frame appears and plays immediately.
- Scrub while paused: viewport updates to the correct frame and does not start playback.
- Press pause: playhead and video stop together within one frame.
- Transcript/dialogue visible on the same words as the source time currently being previewed.
- No large video blob is loaded into browser memory during import.

## Final Recommendation

The problem should be treated as a playback architecture issue, not a small bug. The next LLM should not keep stacking readiness checks onto the existing per-segment video rendering. Build a smaller, explicit playback controller and make cached media a first-class source type.

