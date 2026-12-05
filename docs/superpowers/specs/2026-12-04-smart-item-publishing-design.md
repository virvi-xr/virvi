# Virvi smart item: parity fixes, Creator Hub catalog item, downloads page

Owner request, 2026-12-04: prepare the Creator Hub smart item for publishing. Check its parity with the main Decentraland HUD, find the best way into the Creator Hub, prepare the submission, and add a Virvi downloads page with the smart item and links to the AR apps.

## Why

Today a Creator Hub user has to open a terminal (`npm install @virvixr/dcl && npx @virvixr/dcl install`) and then hand-attach a Script component. The goal is that a Creator Hub user finds "Virvi Manager" among the items, drags it into the scene, and gets everything Virvi does. The best case is Decentraland's own catalog. Until then, the same item can be downloaded from virvi.io.

## Owner decisions (2026-12-04)

- **Aim for the official catalog.** Prepare a full asset-pack contribution to `decentraland/creator-hub` (`packages/asset-packs`). Posting it anywhere public (a pull request, an issue, or a message to the Foundation) waits for the owner's explicit yes on the exact text.
- **Fix all parity gaps** in the next `@virvixr/dcl` release (2.25.0). As always, the owner publishes it.
- **The downloads page shows the AR apps as "Coming soon" cards** with a sign-up for launch news. Real store links get added when they exist.

## What the research found (2026-12-04)

- The Creator Hub catalog is `decentraland/creator-hub` → `packages/asset-packs/packs/<pack>/assets/<item>/`. Each item has:
  - `data.json` with `id` (uuid), `name`, `category`, `tags`, `description` and `author`;
  - `composite.json`, which can carry an `asset-packs::Script` component with `{"path":"{assetPath}/X.ts", …}`;
  - `thumbnail.png`;
  - its models and scripts. A script's constructor is `(src: string, entity: Entity, ...params)`, and the params become editable fields.
- About 150 catalog items already ship scripts. Admin Tools imports a sibling file (`./AdminPanel`), so multi-file items work. Catalog scripts import only `@dcl/sdk/*`, `~system/*` and `@dcl/asset-packs`. An item can't install npm packages.
- Every one of the ~3,250 catalog items is by "Decentraland Foundation", and no outside-contributed item has been merged. Nothing documents whether an item may talk to an outside server, which is the likely review question. The package is ISC-licensed; `@virvixr/dcl` is Apache-2.0.
- Merges to `main` publish `@dcl/asset-packs` and the CDN catalog. There's no submission form.
- Fallback distribution is Creator Hub **Custom Items**: a folder the user unzips into `creator-hub/Custom Items` and refreshes. It appears in their Custom Items tab with its script.

## Part 1: `@virvixr/dcl` 2.25.0 parity fixes

Each fix comes with tests, plus a changelog entry under "unreleased".

1. **Map models:** `startVirviManager` calls `placeDeployedModels()` before connecting, like code-built scenes. Creator Hub scenes then show Virvi models on the Genesis map and in the distant view.
2. **One Virvi per scene:** a second smart item instance (or a smart item plus a code `createVirvi`) must not start a second connection or HUD. A module-level guard makes later instances reuse the first, and one console line says so.
3. **The beacon only affects its own mesh.** The item gets its own small beacon model, and `showBeacon` shows or hides that model, never the entity the script is attached to. Attaching the script to a visible model must leave that model visible.
4. **Dead actions:**
   - `toggleHud` and `triggerGiveaway` must work. Toggle shows and hides the local HUD. Trigger uses the existing giveaway/claim path, which needs scene staff, the same as the HUD button.
   - `connect`, `disconnect` and `switchPreset` must be reachable from Creator Hub, as script methods that Actions can call with `call_script_method`.
   - Anything that can't work in Creator Hub is removed rather than left dead.
5. **Server settings:**
   - `env` becomes a choice (`prod` / `staging` / `dev`). An unknown value logs a warning instead of silently becoming prod.
   - An optional `wssUrl` field allows a split WebSocket host.
   - `serverUrl` explicitly set to `https://virvi.io` behaves like blank.
6. **`debug`** is exposed as an item field.
7. **Docs** (`sdk/decentraland/install.md`) are corrected to match the code:
   - In-world editing with a `sceneId` (either make the sceneId path support edit mode, or say that it doesn't). **Builder's call:** whichever is smaller and correct. Lean towards the docs if edit mode needs location setup.
   - The scene.json `sceneId` default.
   - Multiple instances, beacon behaviour, map models.
   - The new fields.

## Part 2: The catalog item

A folder in the repo that is byte-for-byte what we'd add to `creator-hub/packages/asset-packs/packs/smart_items/assets/virvi_manager/`:

- `data.json`: a fixed uuid, name "Virvi Manager", category `utils` (like Admin Tools), tags, a one-sentence description and an author. The author line is the owner's call at submission time: "Virvi" by default.
- `composite.json`: the root entity with Transform, GltfContainer (the beacon, invisible in the deployed scene unless `showBeacon`), and `asset-packs::Script` pointing at `{assetPath}/VirviManager.ts` with the item's fields.
- `VirviManager.ts`: the catalog-shaped script, with constructor `(src, entity, sceneId, env, serverUrl, wssUrl, enableHud, enableAnalytics, showBeacon, debug)` and public methods for the actions in Part 1 §4.
- **Self-contained:** the script must work in a scene that never ran `npm install @virvixr/dcl`.
  - Virvi is bundled into a sibling file the script imports relatively. It's built from `packages/dcl` with `@dcl/sdk/*` and `~system/*` left external, so it uses the scene's own SDK.
  - The bundle is generated by a build script and checked in the item folder. A test fails if it's stale against the package version.
  - **Builder's call:** the bundle's exact file name and format (.ts vs .js), as long as Creator Hub's scene build accepts it. The spike below decides.
  - The HUD icon goes in the item folder, and the bundle loads it from `{src}` instead of `images/virvi/hud-v.png`.
- `thumbnail.png` and the beacon `.glb` use Virvi's logo (rendered from the vector logo). The thumbnail size matches existing catalog thumbnails (measure one).
- **Spike first, before Parts 2 and 3 depend on it:**
  - Copy the item into a Creator Hub-style test scene (`test-scenes/`), build it with the scene's own `@dcl/sdk` build, and run it in a local preview: the HUD appears and it connects to staging.
  - If a relative bundle can't work, stop and report back. Don't ship a terminal-required item as "drag in".
- **UI renderer conflict:** Decentraland allows one React-ECS UI renderer per scene, and Admin Tools also sets one. Check what happens when a scene has both. If they clash, document it on the item and in the docs. Don't try to fix Admin Tools.
- **Licence:** the item folder carries Apache-2.0 notices like the package. Whether to relicense the contributed files to match the catalog is the owner's call at submission.
- **Submission package:** a markdown file next to the item containing:
  - the draft pull request title and body for `decentraland/creator-hub`, explaining what the item does, which servers it contacts (virvi.io API and WebSocket), privacy and consent, the licence, and how it was tested;
  - a short draft of a Foundation-facing note.
  - Nothing is posted.
- **Custom Item zip:** the same folder zipped as a Custom Item. It's built by a script and served from virvi.io as a stable URL (`/downloads/virvi-manager-<version>.zip` plus a `latest` alias).

## Part 3: `/downloads` page on virvi.io

- A public page in the site's existing look (the What's on and Summit pages are the reference). It's a new route, so it doesn't fight Neon's UI consolidation: it reuses existing components and adds no new design system.
- **Sections:**
  - **Decentraland Creator Hub:** download the Virvi Manager zip, with three-step install instructions (unzip into Custom Items, refresh, drag in), the version, and a link to docs. Scene developers using code get the npm instructions.
  - **Hyperfy:** download `virvi.hyp` from the existing public `/api/hyperfy/app.hyp`, with the version from `HYPERFY_APP_VERSION`.
  - **Virvi AR:** "Coming soon" cards for Quest, iPhone and Vision Pro, with one sentence on what each does. Store links get added later by editing one data file.
- **Launch-news sign-up:** email plus which apps the person wants to hear about.
  - New table `app_launch_signups`: one row per lowercased email, with the apps list and timestamps. Resubmitting updates the row.
  - Include the `entrypoint.sh` fallback and its test.
  - Rate-limited the same way as the Summit sign-up. Turnstile if the Summit form uses it.
  - Admins see and export the list on a small admin page, following the Summit admin page pattern.
  - The privacy policy (docs `privacy.md` and the web privacy page) gains a paragraph on what's stored and when it's deleted: 90 days after the last of the chosen apps launches, or when the person asks.
- Linked from the site footer and from the Decentraland and Hyperfy setup docs.

## Calls made while writing this up (Claude's, for the owner to check)

1. **If the spike fails,** Parts 1 and 3 still ship. The downloads page's Creator Hub section then offers the npm route (the two commands plus the Script step) instead of a zip, and the catalog submission package isn't prepared. We report back before choosing any other route.
2. **Bundle versions and updates:**
   - The bundled item reports its package version, the same version check the HUD already does, and also that it's the Creator Hub item.
   - Its in-world "update available" notice says to download the newest Virvi Manager from virvi.io/downloads (or, once it's in the catalog, to re-add it from the catalog) instead of pointing at npm.
   - The server never stops supporting an old bundle without a release note saying so.
3. **Zip timing:**
   - The zip is built from the same commit in the release image, never checked in.
   - The bundle inside the item folder is checked in, because the catalog pull request needs the files. A test fails when it's stale against `packages/dcl`.
   - The zip carries the package version from `packages/dcl/package.json` and can go live before the owner publishes npm, because it doesn't depend on npm. `DCL_HUD_LATEST` and `VIRVI_DCL_RANGE` still move only after the npm publish.
4. **Launch-news emails:**
   - The form has the Summit form's consent checkbox, worded "Email me once when this app launches. You can ask us to delete this at any time."
   - Nothing sends mail automatically. The owner exports the list from admin when an app launches.
   - Deletion on request is by email to support, as the privacy text says. No unsubscribe-link plumbing.
5. **Item author and licence:** `data.json` says "Virvi" and the files are Apache-2.0. The owner confirms or changes both before any submission.

## Out of scope

- Posting the pull request, issue or any message to Decentraland (it waits for the owner).
- Publishing npm (the owner does it).
- Store submissions for the AR apps.
- Fixing Admin Tools.
- The in-world logo change discussed and cancelled earlier.

## Done means

- 2.25.0 is changed, tested and documented, ready for the owner to publish.
- The item folder builds and runs from a clean, no-npm scene in local preview. That's verified, not assumed.
- The zip is downloadable from virvi.io/downloads, the page is live, and the sign-up stores rows and shows them in admin.
- The submission package is ready for the owner to read.
