# Handover - VibeCut

Last updated by Claude on 2026-06-03 (v1.0.24).
**Read the "⭐ ACTIVE WORK — Single-Source Playback Engine (BETA)" section below first —
that is the live, in-progress task to keep iterating on across handoffs.**

Repo/worktrees:
- Main local repo: `C:\Users\Nathan\Documents\code\Vibe-video-editing-`
- Codex worktree previously used: `C:\Users\Nathan\.codex\worktrees\ab54\Vibe-video-editing-`
- Claude branch target: `claude/distracted-banach-7d5459`

## Current Pushed State

Latest pushed: **`v1.0.24` / commit `ada19bb`** on both `main` and
`claude/distracted-banach-7d5459`. `npm run build` passes.

The visible version stamp is baked when Vite starts — restart servers after pulling
or it shows a stale stamp. Expected stamp: `v1.0.24 - ada19bb - main` (or later).

### ⚠️ VERSION BUMP CONVENTION (do not forget)
Every code change BUMPS `package.json` "version" (frontend + `/api/version` both read
it). This lets the user — and a colleague in Germany — confirm at a glance which build
is running. We went 1.0.0 → 1.0.24 over this session. Keep incrementing the patch
number on each shipped change.

### Per-change ship loop used this session
1. Edit → `npm run build` (must pass).
2. Bump `package.json` version.
3. Commit, push to BOTH `main` and `claude/distracted-banach-7d5459`.
4. Fast-forward the MAIN repo (`C:\Users\Nathan\Documents\code\Vibe-video-editing-`)
   to origin/main, kill ports 3000/3001, restart both servers — because the dev
   servers run from the MAIN repo, NOT the worktree. (If you skip this the user sees
   a stale stamp and "nothing changed".)

---

## ⭐ ACTIVE WORK — Single-Source Playback Engine (BETA). KEEP ITERATING.

This is the current focus. **Do not lose this roadmap.** The user explicitly asked
that it survive every handoff (including to Codex).

### The problem (root cause)
The classic viewport renders **one `<video>` element per timeline clip**. When a
sermon is cut into many same-source clips (short → silence/breath cuts), you get 8+
video elements all decoding the same source. Browsers allow ~4 simultaneous video
decoders, so beyond that: black frames at cuts, stutter, audio drops, "no sound at
the end". Every per-symptom patch (bridge canvas, warm-decode, hold windows, dense
audio scheduler) just traded one problem for another. The user (correctly) said stop
bolting and rebuild the engine.

### The chosen architecture (user approved)
**Single-source engine:** ONE `<video>` per *source media*, owned by whichever clip
is active. It plays continuously and only **seeks at the gaps** between same-source
clips (contiguous cuts = no seek at all). Native element audio = synced + full
quality. This collapses N decoders → 1 for the dominant sermon-cutting workflow.

### What's implemented (v1.0.24, behind a toggle)
- **Toggle:** `Smooth On/Off` button in the timeline controls (default OFF).
  State: `smoothPlayback` / `smoothPlaybackRef` in App.tsx.
- `renderedMedia` memo (App.tsx, near `renderedSegments`): groups rendered visual
  clips by `mediaId`; picks the active clip to drive each source element.
- `mediaVideoRefs` (Map<mediaId, HTMLVideoElement>): the per-source element pool.
- **New sync `useLayoutEffect`** ("Single-source playback engine (beta)"): for each
  source, continuous play, seek only when `|el.currentTime - sourceTime| > 0.34s`,
  crossfade via opacity, native audio (`el.volume`/`el.muted` directly — NOT routed
  through the Web Audio chain, so master-gain effects don't apply in beta).
  It also aliases `videoRefs.set(activeSeg.id, el)` so the rAF playback clock (which
  slaves to `videoRefs.get(activeSeg.id)`) and histogram/tracker lookups still work.
- **Beta render branch** in the viewport JSX: `smoothPlayback ? <per-media pool +
  blank cards + hidden audio-only elements> : <classic per-segment map>`.
- The **classic sync effect** is gated: in beta it still runs but only drives
  `type === 'audio'` segments (music) + blank cards; the bridge canvas is disabled
  in beta (`!betaMode`).

### Day-one beta scope (what works vs not)
- ✅ Works: smooth same-source playback, scrubbing, native synced audio, music track
  (A2), subtitles/titles (separate DOM layer), cross-source crossfades.
- ⚠️ NOT ported yet (use Smooth OFF if needed): **per-clip color grading/correction,
  spline masks, B-roll on V2, transforms/keyframed pan-zoom**. In beta the picture is
  raw cover-fit (object-contain) with no per-clip styling.

### Roadmap — iterate in this order
1. **Validate** Smooth On on real sermon shorts: smooth across many cuts? audio to
   the end? scrubbing updates? (awaiting user feedback at time of writing.)
2. **Port transforms** (keyframed translate/scale/rotate/pivot) to the per-source
   element — apply the active clip's `getCombinedTransform` to the element style.
3. **Port per-clip color** (colorCorrection CSS filter + colorGrading WebGL
   `ColorGradingCanvas`) onto the active source element.
4. **Port spline masks** (clip-path / SVG mask via `utils/maskRender.ts`).
5. **Port B-roll on V2** — a 2nd pooled element per track (group key = mediaId+track).
6. **Cross-source crossfades polish** + same-source hard-cut correctness.
7. When parity reached: make Smooth the DEFAULT, then delete the classic per-segment
   render + sync + bridge/warm-decode/hold/dense-scheduler dead code.

### Files
- Everything is in `App.tsx` (state, `renderedMedia`, both sync effects, the render
  branch, the toggle). Audio decode helpers in `utils/audioAnalysis.ts`
  (`getPreviewAudioBuffer` added; dense scheduler now disabled via
  `USE_DENSE_AUDIO_SCHEDULER = false`).

### Recent playback fixes already landed (classic engine; keep)
- Logarithmic timeline zoom; zoom centers playhead; frame-snap on zoom + scrub.
- Razor: frame-exact cut, parks playhead on cut, keeps original element id on the
  active (right) half (no re-buffer), no phantom overlap transition.
- Waveform: bottom-anchored DPR-crisp render; falls back to zigzag on decode fail;
  server-extracted audio now cached in `audioBufferCache` (was re-extracting every
  split). Per-clip source badge (DL/STR/IMG/NET). "Buffer Clips" button (STR→DL).
- Vite `server.watch.ignored` for downloads/exports/saves (Germany EBUSY crash).
- Branding tab + sidebar Settings/Restart in Content Library.

---

## Run / Verify

- Frontend dev: `npm run dev` (`http://localhost:3000` by START scripts, sometimes `http://127.0.0.1:3010` in Codex testing)
- Backend: `npm run server` (`http://localhost:3001`)
- Backend version endpoint: `http://localhost:3001/api/version`
- Always run `npm run build` before committing code.
- `.env.local` is present locally and gitignored. Do not commit it.

## Commit / Push Convention

Push finished work to BOTH:
- `main`
- `claude/distracted-banach-7d5459`

Commit trailer:

`Co-Authored-By: GPT-5 <noreply@anthropic.com>`

Consumer Macs/PCs pull `main` via `START.sh` / `START.bat`.
Git may print stale worktree cleanup warnings like permission denied deleting
`.git/worktrees/...`; these have been non-blocking.

## Most Recent Codex Work

### App Restart Control - `f170e9f`

Added a Settings button called **Restart VibeCut**.

Files:
- `components/SettingsPanel.tsx`
- `server/server.cjs`
- `RESTART.bat`
- `RESTART.sh`
- `START.sh`

Behavior:
- Button calls `POST /api/app/restart`.
- Backend launches `RESTART.bat` on Windows or `RESTART.sh` on Mac/Linux.
- Restart script starts the existing `START` flow, which kills stale ports,
  pulls latest GitHub `main`, installs dependencies if needed, starts backend
  and frontend, and opens the browser.
- This exists because users kept seeing stale version stamps from old Vite/server
  processes even after the repo had pulled the latest commit.

Do not press the restart button during automated verification unless you are
prepared for the current dev server to be killed and relaunched.

### Clean Pauses Workflow - `8def2c6`, `1dc6c26`, `d035ecb`, `3e2d23d`

Merged the old **Remove Silences** and **Remove Breaths** toolbar controls into
one user-facing **Clean Pauses** tool.

Current user-facing behavior:
- One toolbar button: `Clean Pauses`.
- Popup modes: `Smart`, `Word Gaps`, `Audio`.
- `Smart` uses word timings when available; otherwise falls back to audio silence.
- Shared controls: review one-by-one, min spacing between cuts, word gap settings,
  audio silence settings.
- Progressive review card now says `Pause Cut Review`.
- Popup opens higher, has a visible `Drag` handle, is draggable, scrolls internally,
  and was raised above the playback controls with `z-[1200]`.

Implementation note:
- Internally, the old `breath` and `silence` engines still exist and are reused.
- Old unreachable `showBreathPanel` / `showSilencePanel` JSX still exists below
  the new panel in `App.tsx`. It is not reachable from the toolbar. This was left
  in place to avoid a risky deep cleanup near the end of the session.

Known follow-up:
- If the popup still behaves oddly on a machine that is definitely running
  `3e2d23d` or later, render the Clean Pauses panel through `createPortal(...,
  document.body)` like the Save/Load menus. Current z-index fix may be enough
  once the server is truly restarted.

### Context-Aware Filler Cleanup - `1cd2f48`

The user briefly asked to remove the filler button, then clarified they wanted it
improved, not removed.

Current state:
- `Clean Fillers` button is restored.
- Detection prompt now asks for only safely removable fillers.
- It explicitly performs a context test: sentence must remain grammatical,
  natural, and meaning-preserving after removal.
- Ambiguous words like `so`, `well`, `right`, `and`, `but`, `like` are protected
  unless clearly disposable hesitation.
- Re-analyze pass is no longer framed as "more aggressive".
- Old cached filler detections are bypassed so the safer prompt is used.
- Existing confirmation modal already leaves ambiguous items unchecked by default
  and labels them `review`.

Likely next refinement:
- Show more context around each filler candidate in the modal, e.g. previous and
  next few words/sentence, so users can approve with confidence.

### Local Video Import / Germany Upload Fix - `cabb1e7`

A tester in Germany imported a 540MB local video. Backend log showed:

`[LocalStore] Saved video ... (540.9MB)`

but the UI said `Failed to fetch`. Diagnosis: the server saved the file, but the
browser lost the upload response through the Vite dev proxy on `localhost:3000`.

Fix:
- Added `utils/api.ts`.
- Added `utils/localVideoImport.ts`.
- Local video upload now bypasses the dev proxy and calls backend `3001` directly
  on local dev hosts.
- If the response is lost after saving, frontend checks `/api/local-cache` and
  recovers the import instead of showing failure.
- Applied in both Content Library import and editor/manual import paths.

### Version Stamp System - `a118432`

Added visible app versioning so screenshots tell us what testers are running.

Files:
- `vite.config.ts`
- `utils/version.ts`
- `pages/ContentLibraryPage.tsx`
- `App.tsx`
- `server/server.cjs`

Behavior:
- Editor header and Content Library sidebar show `v1.0.0 - <commit> - main`.
- Backend exposes `/api/version`.
- Content Library warns if frontend/backend commits mismatch.
- Version is baked into frontend when Vite starts, so stale servers show stale
  stamps until restarted.

### Dense Cut Preview Audio - `6a2f339`

Added a preview-only audio scheduler for dense same-source cuts so timeline
playback after pause/breath/silence cleanup is less likely to drop words due to
rapid video element seeking.

Important:
- Preview-only. Export behavior is untouched.
- Uses decoded audio buffer scheduling when there are many tight same-source cuts.
- Video element audio is muted only after replacement scheduling succeeds for the
  relevant media.

## Earlier Important Work Still Live

- Preview/export parity for per-clip color grading, legacy correction, sequence
  color, and spline masks in Render Queue export.
- `utils/maskRender.ts` is shared by export; App.tsx still has duplicate viewport
  mask helpers.
- Spline mask tooling: pen tool, vertex insert/remove, larger vertices, bezier
  tangent handles, feather up to 300.
- AI music generation (Lyria) + durable Music Library.
- Sequence color correction panel applies to video only, not subtitles/titles.
- Color presets and advanced color controls exist.
- AssemblyAI translate checked by default; AssemblyAI cost reporting added to AI Cost.
- Local video import exists; local videos rely on AssemblyAI for transcript and
  word timings.
- YouTube transcript/download fallback: yt-dlp `--js-runtimes node`,
  uploaded cookie files, JSON/text cookie normalization, and browser cookie
  fallback (Firefox-first).
- Improved yt-dlp/user error classification exists in `server/ytDlpErrors.cjs`.
- START.bat / START.sh auto-update from `origin/main`.
- Shorts generation through shared `callModel()` across Cloud API, Local Codex,
  and copy-paste.
- YouTube auto-upload via `/api/youtube/*`.

## Do Not Break

- Three shorts-generation paths and shared `callModel()`.
- Karaoke derivation and transcript import.
- Local video import and AssemblyAI transcription/export path.
- YouTube upload, transcript fallback, cookie workflow, and Germany yt-dlp fixes.
- Music Library and Lyria generation.
- Sequence color, color presets, and color/export parity.
- Spline masks and mask/export parity.
- Clean Pauses progressive review flow.
- Preview cache overlay/staleness/strip.
- START.bat / START.sh auto-update and new restart workflow.
- `.env.local` must remain uncommitted.

## Good Next Tasks

**PRIMARY: keep iterating the Single-Source Playback Engine (see ⭐ ACTIVE WORK above).**
The items below are secondary/older and lower priority.

1. **Confirm Clean Pauses UX on the user's current machine**
   - First make sure version stamp is current.
   - If popup still appears behind controls or drag feels unreliable, portal the
     Clean Pauses panel to `document.body` and keep `z-index` very high.
   - Consider removing old unreachable Breath/Silence panel JSX after confirming
     the new panel covers all needed settings.

2. **Improve filler review modal**
   - Add sentence/word context around each filler candidate.
   - Possibly show "before -> after" text preview.
   - Keep ambiguous words unchecked by default.

3. **Consolidate mask helpers**
   - Move more App.tsx duplicate viewport mask helpers into `utils/maskRender.ts`.
   - Do carefully: preview/export parity is currently working.

4. **Full manual export test**
   - Test a local video short with transcript, sequence color, per-clip color,
     spline mask feather, tracking, sound, and render queue export.

5. **Optional: stronger restart UX**
   - Add visible "Restarting..." overlay after pressing Restart VibeCut.
   - Poll `/api/version` until the expected commit appears.

## Continuation Prompt (works for Claude OR Codex)

```text
You are continuing VibeCut, an AI video editor for sermon shorts.

Worktree (main repo, where the dev servers run):
C:\Users\Nathan\Documents\code\Vibe-video-editing-

First steps:
1. Read HANDOVER.md FULLY, especially the "⭐ ACTIVE WORK — Single-Source Playback
   Engine (BETA)" section. That is the current focus; keep iterating on it.
2. git fetch origin; confirm latest:
   git status --short --branch && git rev-parse --short HEAD
   git ls-remote origin main claude/distracted-banach-7d5459
   (Latest is v1.0.24 / ada19bb or later.)
3. npm run build before any commit.
4. BUMP package.json "version" on every change (we're at 1.0.24).
5. Push finished work to BOTH main and claude/distracted-banach-7d5459.
6. To let the user test: fast-forward the MAIN repo to origin/main, kill ports
   3000/3001, restart `npm run server` + `npm run dev`, confirm the stamp updates.
7. Commit trailer: Co-Authored-By: <your model> <noreply@anthropic.com>
   (Codex uses GPT-5; Claude uses its own.)

THE CURRENT TASK: iterate the single-source playback engine (Smooth On/Off toggle).
It's implemented behind a toggle (default OFF). Next steps, in order, are in the
"Roadmap" subsection of the ACTIVE WORK section: validate with the user, then port
transforms → per-clip color → masks → B-roll onto the per-source element, then make
Smooth the default and delete the classic per-segment engine. Use Smooth OFF as the
working fallback while porting.

Be careful:
- Do not commit .env.local.
- Do not break the classic engine (Smooth OFF) — it's the user's working fallback
  until the beta reaches parity.
- Do not break: shorts generation, YouTube/cookie/yt-dlp, local import, Music
  Library/Lyria, color/mask EXPORT parity (export uses services/offlineRenderer.ts,
  separate from preview), Clean Pauses review, START.bat/START.sh auto-update.
```
