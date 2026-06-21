# Paid Desktop Rollout Plan

## Goal

Turn VibeCut from a local developer-run tool into a paid product that multiple users can install, log into, and use without cloud media storage.

The product direction is:

- Desktop-first app.
- Login required for paid features.
- Media stays local by default.
- Project files stay local by default.
- Cloud is used only for accounts, subscriptions, license checks, AI usage tracking, template updates, and optional small metadata sync.
- No cloud storage for imported YouTube videos, source media, B-roll, or exports in the first paid release.

## Why This Direction

The app currently encourages users to import and process large video files. Cloud storage would create cost, privacy, and reliability problems before the core editor is polished enough to justify them.

Keeping media local gives us:

- Lower operating costs.
- Less storage liability.
- Fewer upload/download delays.
- Better compatibility with YouTube import workflows that work more reliably from a user machine than from a cloud server.
- A more natural upgrade path from the current Electron/local-server architecture.

The paid part should control access to the software and cloud services, not own every media file.

## Product Model

### User Experience

1. User downloads VibeCut.
2. User installs it like a normal desktop app.
3. App opens to a login screen.
4. User signs in.
5. App checks subscription/license status.
6. User imports local files or YouTube content locally.
7. User edits and exports locally.
8. AI features call our backend using the signed-in account.
9. Usage limits are enforced by account plan.

### What Is Local

- Source videos.
- Downloaded YouTube files.
- B-roll downloads.
- Exported MP4s.
- Full project media.
- Local project cache.
- Local render pipeline.
- Local tracking/temp files.

### What Is Cloud

- User account.
- Subscription status.
- License/session state.
- AI usage records.
- App version/update metadata.
- Template marketplace/library metadata.
- Optional project metadata backup later, without media.

## Recommended Stack

### Auth

Use Supabase Auth or Clerk.

Current recommendation: **Supabase Auth**.

Reason:

- Auth is good enough.
- Database is included.
- Row Level Security is useful for user-owned records.
- It keeps account, subscription, usage, and template metadata in one place.

Clerk is still a good alternative if we want a more polished auth UI faster, but then we still need a database elsewhere.

### Billing

Use Stripe Billing.

Stripe should handle:

- Checkout.
- Subscription plans.
- Trial periods.
- Cancellations.
- Card updates.
- Invoices.
- Customer portal.

Do not build billing logic manually beyond storing Stripe customer/subscription IDs and plan status.

### Backend

Keep a hosted Node/Express backend.

The current `server/server.cjs` can evolve into this, but we should eventually split it into smaller route modules.

Backend responsibilities:

- Verify user auth tokens.
- Read subscription status.
- Proxy AI calls.
- Track usage.
- Store encrypted service keys where needed.
- Serve template metadata.
- Return app update/version information.
- Refuse paid features when account is inactive or over quota.

### Desktop App

Continue with Electron for now because the repo already has:

- `electron/main.ts`
- `electron-builder.yml`
- `electron:build`
- `electron:pack`

Later, we can consider Tauri if installer size/performance becomes important. That is not needed for the first paid release.

## Accounts And Plans

Start simple.

### Free Trial

Purpose: let people test the workflow.

Possible limits:

- Watermarked exports.
- 720p max export.
- Limited AI requests.
- Limited transcription minutes.
- No template marketplace downloads beyond starter pack.

### Creator Plan

Purpose: main paid plan.

Possible limits:

- No watermark.
- 1080p exports.
- Monthly AI/transcription allowance.
- Template updates.
- Local export only.

### Pro Plan Later

Only add when needed.

Possible extras:

- Higher monthly AI usage.
- Faster transcription.
- Batch workflows.
- Brand kits.
- Team/shared template packs.
- Priority support.

## Important Product Decisions

### No Cloud Media Storage

For the first paid version:

- Do not upload source video files.
- Do not sync downloaded YouTube files.
- Do not store exports.
- Do not store B-roll media.

If we ever add cloud backup, it must be opt-in and quota-limited.

### Local Project Files Remain First Class

The app should save projects locally in a durable format.

We should eventually move from mostly IndexedDB to a clearer desktop project structure:

```text
VibeCut Projects/
  My Project/
    project.vibecut.json
    media/
    exports/
    cache/
```

This is easier for users to understand and easier to back up manually.

IndexedDB can remain for browser/dev mode, but a paid desktop app should not rely only on browser storage for valuable user work.

### Server-Side API Keys

Paid users should not need to bring their own Gemini, AssemblyAI, or Pexels API keys for normal use.

The backend should own paid service keys and track usage per user.

There may still be an advanced "use my own key" mode later, but it should not be the main paid experience.

Decision:

- VibeCut owns the provider accounts.
- Provider keys live only on the hosted backend.
- Desktop app never ships Gemini, OpenAI, AssemblyAI, Pexels, or other paid provider secrets.
- Users log into VibeCut, not into each individual API provider.
- Backend checks subscription and usage before making provider calls.
- Backend records usage per user.

Main product flow:

```text
Desktop app
  user requests AI/transcription/template generation
        |
        v
Hosted backend
  verifies auth token
  checks subscription status
  checks usage limits
  calls provider API with VibeCut-owned key
  records usage
        |
        v
Desktop app receives result
```

What not to do:

- Do not generate and hand out provider keys to each user.
- Do not store provider keys in the desktop app for normal users.
- Do not rely on users having Gemini/AssemblyAI/Pexels accounts before they can use the app.

Optional later:

- Add "bring your own key" as an advanced setting for power users or internal testing.
- BYOK should bypass VibeCut provider costs but still require a valid VibeCut license if the product is paid.
- BYOK should be hidden from normal onboarding.

### YouTube Import

YouTube import should remain local-first.

The desktop app can call the local backend process to download/import. We should avoid centralizing YouTube downloading on our hosted server because it is more fragile and more likely to be blocked.

## Architecture

```text
Desktop App
  React UI
  Electron shell
  Local Express helper
  Local files/cache/exports
        |
        | Auth token + API requests
        v
Hosted Backend
  Auth verification
  Subscription checks
  AI/transcription proxy
  Usage metering
  Template/version metadata
        |
        v
Supabase + Stripe + AI Providers
```

## Data Model

### Cloud Tables

Initial tables:

```text
profiles
  id
  email
  display_name
  created_at

subscriptions
  user_id
  stripe_customer_id
  stripe_subscription_id
  status
  plan
  current_period_end
  updated_at

usage_events
  id
  user_id
  event_type
  units
  metadata_json
  created_at

monthly_usage
  user_id
  period
  ai_requests
  transcription_seconds
  exports
  updated_at

app_releases
  id
  version
  platform
  download_url
  min_supported_version
  notes
  created_at

template_packs
  id
  name
  version
  required_plan
  metadata_json
  created_at
```

### Local Data

Keep locally:

```text
auth_session.json
settings.json
project files
media files
download cache
exports
logs
```

Do not store raw cloud service API keys in local files for normal users.

## Implementation Phases

## Current Development Mode

Decision as of 2026-05-18:

- Pause installer/executable work for now.
- Continue day-to-day product development using the current local development workflow.
- Keep the packaging configuration and successful Windows build notes as a proven path, but do not spend more time on Windows/Mac release artifacts until the editor is closer to the standard we want.
- Revisit executable/installers when the core editing experience, save/load, export, templates, captions, and paid-product shape feel stable enough for testers.

Working mode for now:

```text
npm run server
npm run dev
open http://127.0.0.1:5173/
```

Packaging mode later:

```text
npm run electron:pack
npm run electron:build
GitHub Actions macOS build
```

The packaging scripts should remain in the repo, but they are not the active development path.

### Switch To Release Packaging When

Do not resume installer/Mac packaging work until most of these are true:

- Import flow is reliable.
- Captions/transcript timing is reliable.
- Hyperframes/templates are usable enough for real projects.
- Viewport gizmos/keyframes behave predictably.
- Save/load is reliable across app restarts.
- Export is reliable for common short-form jobs.
- Local media/project file strategy is clear.
- Basic onboarding flow is clear.
- We have a short tester checklist.
- We are ready to send builds to non-developer testers.

When those are true, resume at Phase 1 and run the packaging smoke tests again.

## Phase 0: Stabilize Current Local App

Purpose: avoid selling something that breaks immediately.

Tasks:

- Make startup predictable.
- Make the packaged app open without manual terminal commands.
- Fix the current editor blockers.
- Keep save/load reliable.
- Keep export reliable.
- Create a simple smoke test checklist.

Definition of done:

- A non-developer can open the app and edit/export one short without touching a terminal.

Likely files:

- `electron/main.ts`
- `electron-builder.yml`
- `package.json`
- `START.bat`
- `server/server.cjs`
- `services/contentDatabase.ts`
- `App.tsx`

## Phase 1: Packaging And Installer

Purpose: make installation feel normal.

Status: paused until the editor is closer to tester-ready. We have already proven that the Windows installer can be generated, so the next packaging work should be smoke testing and release polish, not core development.

Tasks:

- Build Windows installer with Electron Builder.
- Build macOS test artifacts through GitHub Actions on a macOS runner.
- Confirm local server starts automatically inside Electron.
- Confirm app closes local server cleanly.
- Choose app data directory for local projects/cache.
- Add first-run setup screen.
- Add "Open Logs" / "Report Issue" helper.
- Keep development possible from Windows while using CI for macOS packaging.

Definition of done:

- User installs app, launches from Start Menu, imports a file, exports a clip.
- Trusted Mac tester can download an unsigned CI artifact, open it with expected Gatekeeper friction, and complete an import/edit/export smoke test.

Likely files:

- `electron/main.ts`
- `electron/preload.js` if present or needed
- `electron-builder.yml`
- `package.json`
- `server/server.cjs`

### Windows Developer, Mac Test Builds

We can develop primarily on Windows and still produce Mac builds for testers.

Development flow:

1. Develop and test locally on Windows.
2. Push code to GitHub.
3. GitHub Actions runs a macOS runner.
4. The macOS runner builds the `.dmg`/`.zip` artifact.
5. Trusted Mac testers download the artifact and give feedback.

Important limits:

- A proper public Mac release still needs Apple code signing and notarization.
- Before signing/notarization, testers may see Gatekeeper warnings.
- Testers may need to right-click > Open, or in stubborn cases remove quarantine.
- This is acceptable for a private beta, not for a polished paid launch.

Later release flow:

1. Get Apple Developer account.
2. Add signing certificate.
3. Add notarization credentials to GitHub secrets.
4. Update CI to sign and notarize Mac builds.
5. Ship signed/notarized Mac installer to normal users.

Current repo note:

- `.github/workflows/build.yml` already has Windows and macOS build jobs.
- The first packaging task is to make sure those jobs produce usable artifacts and the Electron app starts the local backend correctly on both platforms.

Current packaging status:

- `npm run electron:compile` passes on Windows.
- `npm run electron:pack` produces `release/win-unpacked`.
- `npm run electron:build` produces `release/VibeCut AI Setup 1.0.0.exe`.
- Current Windows installer is unsigned, so Windows may show trust warnings.
- Current installer size is roughly 238 MB; unpacked app is roughly 623 MB.
- `electron-builder.yml` excludes local media/cache/log/env/dev artifacts from packaged output.

Known packaging follow-ups:

- Smoke test the installer on a clean Windows machine or VM.
- Confirm packaged app starts its own local backend when no dev backend is already running.
- Confirm first-run setup no longer needs normal-user API keys once server-side keys are implemented.
- Confirm binaries in `resources/bin` work in packaged app: `yt-dlp`, `ffmpeg`, `ffprobe`, `vibecut-tracker`.
- Run the GitHub Actions macOS artifact build and collect tester feedback.

## Phase 2: Auth Shell

Purpose: users can log in, and the app can identify them.

Tasks:

- Add Supabase project.
- Add auth client in app.
- Create login screen.
- Store session locally.
- Add logout.
- Add "offline grace" behavior.
- Add backend auth verification middleware.

Important behavior:

- App should allow a short offline grace period for paid users, e.g. 3-7 days.
- New users or expired users should need an online check.

Definition of done:

- App opens to login when signed out.
- Signed-in user reaches editor.
- Backend knows which user made each AI request.

Likely new files:

- `services/authClient.ts`
- `components/AuthGate.tsx`
- `server/authMiddleware.cjs`

Likely touched files:

- `App.tsx`
- `server/server.cjs`
- `package.json`

## Phase 3: Stripe Billing

Purpose: subscriptions control access.

Tasks:

- Create Stripe products and prices.
- Add checkout endpoint.
- Add customer portal endpoint.
- Add Stripe webhook endpoint.
- Store subscription state.
- Add account/billing UI in Settings.
- Add plan gate in app.

Definition of done:

- Test user can subscribe in Stripe test mode.
- App unlocks paid features after webhook updates account.
- Cancelled subscription eventually locks paid features.

Likely new files:

- `server/billingRoutes.cjs`
- `server/stripeWebhook.cjs`
- `components/AccountPanel.tsx`

Likely touched files:

- `server/server.cjs`
- `components/SettingsPanel.tsx`
- `App.tsx`

## Phase 4: Usage Metering

Purpose: protect cost-heavy AI/transcription features.

Tasks:

- Define billable usage events.
- Track AI requests.
- Track transcription seconds.
- Track export count if needed.
- Add monthly limits per plan.
- Show usage in Account panel.
- Refuse over-limit requests with clear UI messages.

Usage event examples:

```text
ai.generate_short
ai.generate_social_package
ai.hyperframes_template
transcription.assemblyai_seconds
stock.pexels_search
export.local_video
```

Definition of done:

- Every paid backend feature records usage.
- User can see current period usage.
- Backend blocks over-limit usage.

Likely files:

- `server/server.cjs`
- `services/contentAIService.ts`
- `components/SettingsPanel.tsx`
- `components/hyperframes/HyperframesAIGenerator.tsx`

## Phase 5: Move Paid API Keys Server-Side

Purpose: users stop needing `.env.local` or local API key setup.

Tasks:

- Move Gemini requests behind authenticated backend routes.
- Move AssemblyAI requests behind backend routes.
- Keep Pexels behind backend routes.
- Remove normal-user API key setup from onboarding.
- Keep dev/admin key setup only for local development.
- Add per-user usage checks before each paid provider call.
- Return clear over-limit errors to the desktop app.

Definition of done:

- A fresh paid user can use AI features without adding API keys.
- Backend usage is tied to their account.
- No production provider key is bundled into Electron.

Likely files:

- `server/server.cjs`
- `services/geminiService.ts`
- `services/contentAIService.ts`
- `server/assemblyai.cjs`
- `components/SettingsPanel.tsx`

## Phase 6: Local Project File Format

Purpose: reduce reliance on IndexedDB for valuable paid-user work.

Tasks:

- Define `.vibecut` project file format.
- Add Save Project As folder/file.
- Add Open Project.
- Store media file references relative to project folder where possible.
- Add missing media relink UI.
- Keep IndexedDB quick-save for current workflow during transition.

Definition of done:

- User can save a project, quit app, reopen app, and load project without IndexedDB being the only source.

Likely files:

- `services/contentDatabase.ts`
- `services/saveApi.ts`
- `server/saveStore.cjs`
- `App.tsx`

## Phase 7: Template And Version Updates

Purpose: provide ongoing paid value without cloud media storage.

Tasks:

- Add template pack manifest endpoint.
- Add app update check endpoint.
- Add template download/install flow.
- Gate premium template packs by plan.
- Cache templates locally.

Definition of done:

- Paid users receive new template packs without reinstalling manually.

Likely files:

- `components/remotion/TemplateManager.tsx`
- `components/hyperframes/HyperframesAIGenerator.tsx`
- `server/server.cjs`
- local template storage service

## Phase 8: Beta Release

Purpose: get real users using it safely.

Tasks:

- Create private beta build.
- Add crash/log collection flow that asks user before sending logs.
- Add feedback button.
- Write installation guide.
- Write known limitations.
- Recruit 5-10 testers.
- Track onboarding failures.

Definition of done:

- 5 testers install without developer help.
- At least 3 complete a full import/edit/export workflow.

## Feature Gates

Free/trial users can:

- Open app.
- Import local files.
- Try limited edit/export.
- Use starter templates.

Paid users can:

- Export without watermark.
- Use AI generation.
- Use transcription allowance.
- Use premium template packs.
- Use commercial-friendly workflow.

Feature flags to add:

```text
canExportWithoutWatermark
canUseAI
canUseAssemblyAI
canUsePremiumTemplates
monthlyAIRequestLimit
monthlyTranscriptionSecondsLimit
maxExportResolution
offlineGraceDays
```

## API Cost Control

Every paid provider call should have:

- Auth check.
- Subscription check.
- Usage limit check.
- Provider call.
- Usage event write.
- Friendly error if blocked.

Initial limits should be conservative until real usage is measured.

Example first-pass plan allowances:

```text
Trial
  AI generations: 20 total
  transcription: 20 minutes total
  export: watermark enabled

Creator
  AI generations: 300/month
  transcription: 120 minutes/month
  stock searches: 300/month

Pro later
  AI generations: 1500/month
  transcription: 600 minutes/month
  stock searches: 1500/month
```

These numbers are placeholders. Before launch, price them against actual provider costs and expected user behavior.

## Security Notes

- Never trust the desktop app alone for paid feature access.
- Backend must verify auth tokens.
- Backend must check subscription/usage before costly AI calls.
- Desktop feature gates improve UX, but backend gates protect costs.
- Do not ship provider API keys in Electron code.
- Assume local files can be modified by users.

## What We Are Explicitly Not Building Yet

- Cloud media storage.
- Browser-only SaaS editor.
- Cloud rendering.
- Team collaboration.
- Real-time project sync.
- Web-based YouTube downloading.
- Multi-seat organization billing.

These can come later if the product proves demand.

## First Implementation Sprint

Recommended first sprint:

1. Confirm Electron packaged build works.
2. Make local server lifecycle reliable in Electron.
3. Add `AuthGate` placeholder with fake local auth state.
4. Add account/status panel UI placeholder.
5. Add plan/feature-gate types.
6. Add backend middleware shape for future auth.
7. Document env vars needed for Supabase/Stripe.

Why start with placeholders:

- It lets us wire the app structure before committing to every provider detail.
- It reduces the chance of auth/billing work colliding with editor bugs.
- It gives us visible progress quickly.

## Open Questions

- Should the first paid build support Windows only, or Windows and Mac?
- Should login be mandatory for all app use, or only for AI/export?
- Should users get a limited offline grace period?
- Should we keep "bring your own API key" as an advanced option?
- What export limits should the free trial have?
- What is the first target customer: sermon creators, churches, social media editors, or general creators?

## Current Recommendation

Start with:

- Windows desktop beta.
- Mandatory login after first launch.
- Local media only.
- Stripe subscription.
- Supabase Auth/database.
- Server-side AI keys.
- Local project files.
- No cloud video storage.

This gives us the cleanest path to paid usage while avoiding the expensive and fragile parts of cloud video storage.
