# Smart Item Publishing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the smart item's parity gaps in `@virvixr/dcl` 2.25.0, ship a self-contained "Virvi Manager" Creator Hub item that's ready for the catalog and downloadable as a Custom Item, and add virvi.io/downloads with AR "Coming soon" cards and a launch-news sign-up.

**Architecture:**
- The item folder `packages/dcl/creator-hub-item/virvi_manager/` mirrors an asset-packs item.
- Its script imports a checked-in, generated single-file bundle of `@virvixr/dcl`, with `@dcl/sdk/*` and `~system/*` left external.
- The server zips that folder on request for downloads.
- The web app gets a static `/downloads` page. The server gets an `app_launch_signups` table, a public POST and an admin list.

**Tech Stack:**
- TypeScript, Decentraland SDK7 (`@dcl/sdk` 7.30.1, React-ECS), esbuild
- Fastify, Drizzle, Postgres, fflate
- Next.js static export, Tailwind
- vitest on the server and web, `node --test` in packages/dcl

**Spec:** `docs/superpowers/specs/2026-12-04-smart-item-publishing-design.md`

## Global Constraints

- **Versions:** the package version is `2.25.0`. `DCL_HUD_VERSION` moves to `'2.25.0'` with it. `DCL_HUD_LATEST` and `VIRVI_DCL_RANGE` do **not** move: they move only after the owner publishes npm.
- **Changelog:** a `## 2.25.0 — unreleased` section in `apps/docs/src/content/docs/sdk/decentraland/changelog.md`.
- **Nothing is posted to Decentraland** (no pull request, issue or message). The submission package is files in the repo.
- **Item identity:**
  - `data.json` `name` is `"Virvi Manager"`, `category` is `"utils"`, `author` is `"Virvi"`, and `id` is a fixed uuid generated once.
  - The files carry the Apache-2.0 notice.
- **Self-contained item:** it imports only `@dcl/sdk/*`, `~system/*` and files inside its own folder.
- **Script constructor:** `(src, entity, sceneId, env, serverUrl, wssUrl, enableHud, enableAnalytics, showBeacon, debug)`.
- **The item's update notice** says: `Download the newest Virvi Manager from virvi.io/downloads and replace it in the scene.`
- **Launch-news consent text:** `Email me once when this app launches. You can ask us to delete this at any time.`
- **Launch-news retention:** delete 90 days after the last chosen app launches, or on request by email to support.
- **Download URLs:**
  - `/api/downloads/virvi-manager.zip` (latest)
  - `/api/downloads/virvi-manager-<version>.zip` (only the current version; any other version is a 404)
- **New tables** get the `entrypoint.sh` fallback plus a fallback test (repo rule).
- **apps/web:** add only the new route plus one footer link. Restyle nothing (Neon's UI consolidation is in progress).
- **Shared build:** delete `tsconfig.tsbuildinfo` in packages/shared before building, and don't use `URL` in shared.

## Review Focus

1. **A scene with two Virvi Managers, or a manager plus a code `createVirvi`.** One connection and one HUD. Pinned in Task 2 (`second start reuses the first`).
2. **Script attached to a visible model with `showBeacon` off.** The model stays visible and only the beacon child hides. Pinned in Task 2 (`beacon hides only its own child`).
3. **Unknown `env` text ("Prod", "production").** Becomes prod with one warning, never a silent switch to dev. Pinned in Task 2 (`env normalisation`).
4. **Download of an old version number, or of a path with `..`.** 404, never a file outside the folder. Pinned in Task 4 (`only current version`, `no traversal`).
5. **Launch sign-up resubmitted with different apps, or with mixed-case email.** One row, apps replaced, email lowercased. Pinned in Task 4 (`resubmit updates`).

---

### Task 1: Spike — a self-contained item builds and runs in a no-npm scene (gate)

**Files:**
- Create: `test-scenes/creator-hub-item/` (a Creator Hub-style SDK7 scene whose only dependency is `@dcl/sdk`)
- Create: `scratchpad` notes only. Nothing else is committed except the test scene and a `SPIKE.md` result.

- [ ] **Step 1:** Read how Creator Hub turns an `asset-packs::Script` component into code at build time. Look at the `@dcl/asset-packs` runtime in the published npm package (`dist/` script loader) and `@dcl/sdk-commands`. Write down where the scripts are imported from and how relative imports inside an item folder resolve.
- [ ] **Step 2:** Build a throwaway bundle of `packages/dcl/src/index.ts` with esbuild (format esm, platform browser, externals `@dcl/sdk`, `@dcl/sdk/*`, `@dcl/ecs`, `@dcl/ecs/*`, `~system/*`). Put it next to a minimal `VirviManager.ts` inside the test scene's item folder, wired through a composite `asset-packs::Script` exactly as a catalog item would be.
- [ ] **Step 3:** In the test scene, `npm install` with only `@dcl/sdk@7.30.1` and `@dcl/asset-packs` (whatever a fresh Creator Hub scene has), then run `npx sdk-commands build`. Expected: the build succeeds and the bundle's code is in `bin/index.js`.
- [ ] **Step 4:** Run `npx sdk-commands start --no-browser` (or the scene's preview) with `env=staging`, and check the console for `[Virvi Smart Item] Connected` or the setup HUD path.
- [ ] **Step 5:** Record the result in `test-scenes/creator-hub-item/SPIKE.md`:
  - works or doesn't;
  - the bundle format and file name chosen (`virvi.bundle.js` or `.ts`);
  - bundle size;
  - what happens with Admin Tools in the same scene (UI renderer).
  - **If it fails, stop the item tasks (3, and the Creator Hub zip in 4 and 5).** Per the spec, the downloads page shows the npm route instead.
- [ ] **Step 6:** Commit `test-scenes/creator-hub-item` (without node_modules) and `SPIKE.md`.

### Task 2: `@virvixr/dcl` 2.25.0 parity fixes

**Files:**
- Modify:
  - `packages/dcl/src/connect-config.ts`, `packages/dcl/src/index.ts`, `packages/dcl/creator-hub/VirviManager.ts`
  - `packages/adapter-dcl/src/index.ts`, `packages/adapter-dcl/src/DclHUDRenderer.tsx`, `packages/adapter-dcl/src/hud/icon.ts`, `packages/adapter-dcl/src/hud/update-notice.ts`
  - `packages/shared/src/hud-protocol.ts` (`DCL_HUD_VERSION = '2.25.0'`), `packages/dcl/package.json` (version)
- Test: `packages/dcl/test/connect-config.test.mjs`, `packages/dcl/test/smart-item.test.mjs` (new), `packages/adapter-dcl/test/update-notice.test.ts` (extend or create)

**Interfaces (produced, used by Task 3):**
- `smartItemConfig(o: { sceneId: string; serverUrl: string; wssUrl?: string; env: string; enableHud: boolean; enableAnalytics: boolean; debug?: boolean }): Partial<VirviInitConfig> & { enableHud?: boolean; hudIconSrc?: string; distribution?: 'npm' | 'item' }`
- `normaliseEnv(v: string): { env: 'dev' | 'staging' | 'prod'; warning: string | null }`
  - `'staging'`/`'dev'`/`'prod'` match case-insensitively; `'production'` becomes prod with no warning; anything else becomes prod with the warning ``[Virvi] Unknown env "<v>", using prod.``
- `startVirviManager(entity: Entity, options?: VirviManagerOptions & { wssUrl?: string; debug?: boolean; hudIconSrc?: string; distribution?: 'npm' | 'item' }): VirviSmartItem`
- `VirviSmartItem` public methods:
  - `connect(): Promise<void>`, `disconnect(): Promise<void>`
  - `toggleHud(visible?: boolean): void`
  - `switchPreset(presetId: string): Promise<void>`
  - `claimGiveaway(giveawayId: string): Promise<void>`
  - `sendMessage(id: string, data?: unknown): void`, `recordAction(name: string): void`
  - `getVirvi()`, `isConnected()`
- From adapter-dcl:
  - `setHudVisible(visible: boolean): void` and `isHudVisible(): boolean`;
  - `createVirvi` accepts `hudIconSrc?: string` (default `HUD_ICON_SRC`) and `distribution?: 'npm' | 'item'`, which only change the icon path and the update-notice wording.
- `hudUpdateNotice(status, current?, distribution?: 'npm' | 'item')`. With `'item'`, the second sentence is exactly `Download the newest Virvi Manager from virvi.io/downloads and replace it in the scene.`

- [ ] **Step 1: Write failing tests.**
  - `connect-config.test.mjs`:
    - `env normalisation`:
      - `normaliseEnv('Staging')` is `{env:'staging',warning:null}`
      - `normaliseEnv('production')` is `{env:'prod',warning:null}`
      - `normaliseEnv('prd')` is `{env:'prod', warning:'[Virvi] Unknown env "prd", using prod.'}`
    - `split websocket host`: `smartItemConfig({...base, serverUrl:'https://a.example', wssUrl:'wss://b.example', enableAnalytics:true}).wssUrl === 'wss://b.example'`
    - `virvi.io is blank`: with `serverUrl:'https://virvi.io/'`, there's no `apiUrl` key
    - `debug passes through`: `debug:true` gives `.debug === true`
  - `smart-item.test.mjs`, with an injected fake `createVirvi`. Add a test seam: `__setCreateVirviForTests(fn)` exported from `src/index.ts`, guarded to non-production use and documented as test-only.
    - `second start reuses the first`: two `startVirviManager` calls call the fake createVirvi once, and both items report `isConnected()`.
    - `beacon hides only its own child`: after `startVirviManager(host,{showBeacon:false})`, `VisibilityComponent` is not set on `host`, and the beacon child entity (parent `host`) is invisible.
    - `map models placed before connect`: the call order is `placeDeployedModels` then `createVirvi`.
    - `claimGiveaway calls the visitor claim`: `claimGiveaway('g1')` calls the fake virvi's `claimGiveaway('g1')`.
  - `update-notice` test: `hudUpdateNotice({role:'owner',hudLatest:'2.26.0',virviDeploys:false}, '2.25.0', 'item')` ends with the exact item sentence.
- [ ] **Step 2:** Run `cd packages/dcl && node --test test/*.test.mjs` and the adapter test with vitest. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Module-level single-instance guard in `packages/dcl/src/index.ts`. A code `createVirvi` already running is detected through an adapter-level flag set in `createVirvi`.
  - The beacon is a child entity with its own `GltfContainer` when an item provides `beaconSrc`, or `MeshRenderer` box fallback. Its visibility follows `showBeacon`; the host is never touched.
  - Call `placeDeployedModels()` before `createVirvi`. Catch failures and log; never block connecting.
  - Replace dead channel actions with the public methods. `noopChannel` stays for `startVirviManager`.
  - `toggleHud` uses `setHudVisible`. Remove the `virvi:hud:toggle` and `virvi:giveaway:trigger` message sends.
  - `hudIconSrc` threads through to `DclHUDRenderer`, so the `HUD_ICON_SRC` constant becomes the default. `hudIconInScene` checks the configured path.
  - Update `creator-hub/VirviManager.ts` to the new constructor (Global Constraints) and public methods that forward to the item.
  - Bump both versions to `2.25.0`.
- [ ] **Step 3b: Fix the docs** in `apps/docs/src/content/docs/sdk/decentraland/install.md` to match the code:
  - the sceneId editing contradiction: say that a `sceneId` gives content and Stats but not in-world editing, unless you check the code and find it's small to add;
  - the scene.json default;
  - one Virvi per scene;
  - beacon behaviour, map models;
  - the new `wssUrl` and `debug` fields and the Creator Hub methods table.
  - Add `## 2.25.0 — unreleased` to the changelog with player/creator-facing bullets.
- [ ] **Step 4:** Run the dcl tests, `pnpm --filter @virvixr/adapter-dcl test`, `pnpm --filter @virvixr/dcl typecheck`, and the web `hud-version` test (it checks changelog/version agreement). Expected: PASS.
- [ ] **Step 5:** Commit `feat(dcl): 2.25.0 smart item parity fixes`.

### Task 3: The catalog item folder, bundle, art and submission package

**Files:**
- Create: `packages/dcl/creator-hub-item/virvi_manager/`, containing:
  - `data.json`, `composite.json`, `VirviManager.ts`
  - `<bundle file from Task 1>`, `hud-v.png`, `beacon.glb`, `thumbnail.png`
  - `LICENSE`
- Create: `packages/dcl/creator-hub-item/build-item.mjs` (regenerates the bundle and copies `hud-v.png`) and `packages/dcl/creator-hub-item/SUBMISSION.md`
- Modify: `packages/dcl/package.json`: script `"item": "node creator-hub-item/build-item.mjs"`
- Test: `packages/dcl/test/item.test.mjs`

**Interfaces:**
- Consumes: Task 2's `startVirviManager` options (`hudIconSrc: \`${src}/hud-v.png\``, `distribution: 'item'`, `beaconSrc: \`${src}/beacon.glb\``).
- Produces: the folder at `packages/dcl/creator-hub-item/virvi_manager/`, which Task 4 zips. The bundle carries a header comment `// @virvixr/dcl <version> — generated by build-item.mjs, do not edit`.

- [ ] **Step 1: Write failing tests** in `item.test.mjs`:
  - `bundle is current`: the bundle header version equals `packages/dcl/package.json` version.
  - `self-contained`: every import specifier in `VirviManager.ts` and the bundle matches `^(@dcl/sdk|@dcl/ecs|~system/|\./)`.
  - `data.json shape`: keys `id` (uuid), `name` === `'Virvi Manager'`, `category` === `'utils'`, `tags` (non-empty array), `description` (one sentence), `author` === `'Virvi'`.
  - `composite wires the script`: `composite.json` has an `asset-packs::Script` whose `path` is `{assetPath}/VirviManager.ts`, plus a `core::GltfContainer` with `src` `{assetPath}/beacon.glb`.
  - `constructor order`: the `VirviManager.ts` constructor parameter names equal the Global Constraints list.
- [ ] **Step 2:** Run `node --test test/item.test.mjs`. Expected: FAIL (no folder).
- [ ] **Step 3: Implement the folder and `build-item.mjs`.**
  - Copy the composite structure from a real catalog item (`clap_meter`). The Script component's layout lists the item's fields with defaults: `env` `"prod"`, `enableHud` true, `enableAnalytics` true, `showBeacon` false, `debug` false, and blank strings otherwise.
- [ ] **Step 4: Make the art** (Blender MCP or a script):
  - `beacon.glb`: a small plaque with the Virvi symbol, under 50 KB, with a collider.
  - `thumbnail.png`: the same size and format as `clap_meter/thumbnail.png` (measure it), Virvi symbol on a transparent background.
  - Render both from `apps/docs/src/assets/virvi-logo-dark.svg`'s symbol.
- [ ] **Step 5: Write `SUBMISSION.md`:**
  - the draft PR title and body for `decentraland/creator-hub`, adding `packages/asset-packs/packs/smart_items/assets/virvi_manager/`;
  - what the item does, and that it contacts `api.virvi.io` (HTTPS and WebSocket);
  - consent and privacy (the consent overlay, the privacy link);
  - licence (Apache-2.0, open to the catalog's terms: the owner decides);
  - how it was tested (Task 1 spike plus Task 6 check);
  - a 5-line draft note to the Foundation;
  - a heading that says "Draft — not posted. Needs the owner's OK on the exact text."
- [ ] **Step 6:** Run `pnpm --filter @virvixr/dcl run item`, then `node --test test/*.test.mjs`. Expected: PASS.
- [ ] **Step 7:** Copy the item folder into `test-scenes/creator-hub-item` (replacing the spike's) and rebuild that scene (`npx sdk-commands build`). Expected: the build succeeds.
- [ ] **Step 8:** Commit `feat(dcl): Virvi Manager Creator Hub item (catalog-ready) + submission draft`.

### Task 4: Server — item download and launch-news sign-ups

**Files:**
- Create: `apps/server/src/routes/downloads.ts`, `apps/server/src/routes/app-launch-signups.ts`
- Modify: `apps/server/src/app.ts` (register both), `apps/server/src/db/schema.ts` (`appLaunchSignups`), `apps/server/entrypoint.sh` (fallback `CREATE TABLE IF NOT EXISTS app_launch_signups …`)
- Modify: `packages/shared/src/` new `app-launch.ts`:
  - `APP_LAUNCH_APPS = ['quest', 'iphone', 'vision_pro'] as const`
  - `type AppLaunchApp`, `AppLaunchSignupInput { email: string; apps: AppLaunchApp[]; consent: boolean }`
  - `AdminAppLaunchSignup`
  - Export it from the shared index.
- Test: `apps/server/test/downloads.test.ts`, `apps/server/test/app-launch-signups.test.ts`, `apps/server/test/entrypoint-fallback-app-launch.test.ts` (copy the summit fallback test's pattern)

**Interfaces:**
- `GET /api/downloads/virvi-manager.zip` and `GET /api/downloads/virvi-manager-:version.zip`:
  - `application/zip` with `Content-Disposition: attachment; filename="virvi-manager-<version>.zip"`;
  - the zip contains the folder `virvi_manager/` with every file in the item folder;
  - built once per process with fflate `zipSync` and cached;
  - the version comes from `packages/dcl/package.json`.
- `GET /api/downloads/info`: `{ virviManager: { version, url }, hyperfyApp: { version: HYPERFY_APP_VERSION, url: '/api/hyperfy/app.hyp' } }`. Public, with cache-control of 5 minutes.
- `POST /api/app-launch-signups`:
  - body `AppLaunchSignupInput`;
  - rate limit `{ max: 5, timeWindow: '1 hour' }`;
  - errors `invalid_email`, `apps_required`, `invalid_app`, `consent_required`, each 400 with `{ error }`;
  - 200 `{ ok: true }`;
  - upsert on lowercased email, replacing `apps`.
- `GET /api/admin/app-launch-signups`: `[authenticate, requireAdmin]`, newest first, `{ signups: AdminAppLaunchSignup[], totals: Record<AppLaunchApp, number> }`.
- Table `app_launch_signups`:
  - `id uuid pk default gen_random_uuid()`, `email text not null unique`, `apps text[] not null`
  - `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`

- [ ] **Step 1: Write failing tests:**
  - `downloads.test.ts`:
    - `latest zip`: 200, zip, and unzipped entries include `virvi_manager/data.json` and `virvi_manager/VirviManager.ts`.
    - `only current version`: `/api/downloads/virvi-manager-0.0.1.zip` is 404.
    - `no traversal`: `/api/downloads/virvi-manager-..%2F..%2Fetc.zip` is 404.
    - `info`: versions match `packages/dcl/package.json` and `HYPERFY_APP_VERSION`.
  - `app-launch-signups.test.ts`:
    - `stores a signup`;
    - `resubmit updates` (`A@x.com` with `['quest']`, then `a@x.com` with `['iphone']` gives one row, apps `['iphone']`);
    - each error code;
    - `admin only`: non-admin is 403;
    - `totals count per app`.
  - fallback test: the fallback SQL creates the table exactly as schema.ts does and runs twice harmlessly.
- [ ] **Step 2:** Make a test DB per the repo pattern (docker `vlm-dev-postgres-1`, `drizzle-kit push --force`), then run the three files. Expected: FAIL.
- [ ] **Step 3:** Implement the routes, table, fallback and shared types. The zip's source folder is resolved relative to the server file the way `hyperfy-worlds.ts` resolves `APP_HYP`.
- [ ] **Step 4:** Run the three files plus `test/docs-site.test.ts`. Expected: PASS. Run the server `tsc --noEmit`. Expected: clean.
- [ ] **Step 5:** Commit `feat(server): Virvi Manager download + app launch sign-ups`.

### Task 5: Web — `/downloads`, admin list, footer link, privacy text

**Files:**
- Create:
  - `apps/web/src/app/downloads/page.tsx` (metadata title `Downloads`, description)
  - `apps/web/src/app/downloads/DownloadsSections.tsx`, `apps/web/src/app/downloads/LaunchSignupForm.tsx`
  - `apps/web/src/lib/downloads.ts`: the cards' data, with `AR_APPS: Array<{ id: AppLaunchApp; name: string; line: string; storeUrl: string | null }>` where `storeUrl` is null for all three now
- Create: `apps/web/src/app/(dashboard)/admin/app-launch/page.tsx` (follow `admin/summit/page.tsx`: table plus CSV export)
- Modify: the site footer component (one link, "Downloads"), `apps/web/src/app/privacy/page.tsx`, `apps/docs/src/content/docs/privacy.md` (one paragraph each, same text)
- Modify: `apps/docs/src/content/docs/sdk/decentraland/install.md` (Creator Hub section: "Download Virvi Manager" as the first option) and `apps/docs/src/content/docs/sdk/hyperfy/install.md` (link to /downloads)
- Test: `apps/web/src/app/downloads/downloads-page.test.ts` (follow `summit-page.test.ts`'s render approach)

**Interfaces:** consumes Task 4's `/api/downloads/info`, `POST /api/app-launch-signups` and `GET /api/admin/app-launch-signups`.

- [ ] **Step 1: Write failing tests** in `downloads-page.test.ts`:
  - the page renders the headings `Decentraland Creator Hub`, `Hyperfy` and `Virvi AR`;
  - three AR cards each say `Coming soon` and none has a store link;
  - the Creator Hub section's link points to `/api/downloads/virvi-manager.zip`;
  - the install steps mention `Custom Items`;
  - the form contains the exact consent text from Global Constraints;
  - no `vlm` anywhere in the HTML.
- [ ] **Step 2:** Run `cd apps/web && npx vitest run src/app/downloads`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Copy Summit/What's on markup patterns and components. No new colours or fonts.
  - The section copy:
    - **Creator Hub:** three steps:
      1. Download and unzip into Creator Hub's Custom Items folder. Give the macOS and Windows paths from the research: `~/Library/Application Support/creator-hub/Custom Items` and `%APPDATA%\creator-hub\Custom Items`.
      2. Click Refresh in the Custom Items tab.
      3. Drag Virvi Manager into the scene.
      - Then a "Scene developer?" line with the npm command and a link to Decentraland Setup.
    - **Hyperfy:** download `virvi.hyp` and drag it into your world, with a link to Hyperfy Setup.
    - **AR:**
      - Quest: "Build and edit your Virvi scenes in your room, in mixed reality."
      - iPhone: "See Virvi AR spaces and earn BEATs at events."
      - Vision Pro: "Build Virvi scenes in your space with your hands."
      - Plus the launch-news form.
  - Admin page under the existing admin nav.
- [ ] **Step 4:** Run the downloads test, `src/app/summit`, `src/lib/a11y.test.ts` (role/roving guard), and `npx next build` (static export). Expected: PASS, and `out/downloads/index.html` exists.
- [ ] **Step 5:** Commit `feat(web): virvi.io/downloads with Virvi Manager, Hyperfy app and AR launch sign-up`.

### Task 6: Verify end to end, ship

- [ ] **Step 1:** Run the full dcl, adapter-dcl and web lib suites, and the server files touched in Tasks 2 to 5. Expected: PASS.
- [ ] **Step 2:** Local stack check: start the server against the test DB and fetch `/api/downloads/virvi-manager.zip`. Unzip it into a scratch copy of `test-scenes/creator-hub-item/assets/custom/` and build that scene. Expected: the build succeeds.
- [ ] **Step 3:** Final whole-branch review (one fresh reviewer, most capable model) against the spec. Fix findings.
- [ ] **Step 4:** Merge to main locally, push `HEAD:main`, wait for `release.yml`, then `railway redeploy -s virvi-server --from-source -y`. Check health uptime is under 200 and schema is ok (includes `app_launch_signups`). Check that virvi.io/downloads, the zip URL and `/api/downloads/info` are live.
- [ ] **Step 5:** Tell the owner:
  - the one-line npm publish command for 2.25.0 (Node 22 PATH, `.worktrees/dcl-release`);
  - that `SUBMISSION.md` is ready to read and nothing has been posted;
  - the post-publish follow-up (runtime v24, `DCL_HUD_LATEST`/`VIRVI_DCL_RANGE` to 2.25.0).
