# Virvi Manager: Decentraland catalog submission (draft)

> **Draft — not posted. Needs the owner's OK on the exact text.** Nothing here has been sent to Decentraland. Before
> posting, the owner confirms the author line (`"Virvi"` in `data.json`) and the licence (Apache-2.0 today; the
> catalog package is ISC).

## What we'd add

The folder `virvi_manager/` (next to this file), copied byte for byte to
`packages/asset-packs/packs/smart_items/assets/virvi_manager/` in `decentraland/creator-hub`:

| File | What it is |
|---|---|
| `data.json` | Catalog entry: "Virvi Manager", category `utils` |
| `composite.json` | The item's entity: the beacon model and an `asset-packs::Script` with eight settings and seven actions |
| `VirviManager.ts` | The script (`constructor(src, entity, …settings)`, `start()`, and the action methods) |
| `virvi.bundle.js`, `virvi.bundle.d.ts` | `@virvixr/dcl` 2.25.0 (the open-source Virvi SDK) as one file, with `@dcl/sdk`, `@dcl/ecs` and `~system/*` left as imports, so it uses the scene's own SDK |
| `beacon.glb` | 56 KB marker with the Virvi symbol, about 1k triangles. It shows in the editor and is hidden in the scene unless `showBeacon` is on; it has no collider |
| `hud-v.png` | The in-world HUD's launcher icon |
| `thumbnail.png` | 300×300, transparent, like the other catalog thumbnails |
| `LICENSE` | Apache-2.0 |

Regenerate the bundle with `pnpm --filter @virvixr/dcl run item`. A test fails if the bundle's version differs from the
package's.

## Draft pull request

**Title:** Add Virvi Manager smart item (scene management, media, events and analytics via Virvi)

**Body:**

> This adds **Virvi Manager** to the Smart Items pack. Virvi (https://virvi.io) is an open-source service that runs a
> scene's videos, live streams, events, giveaways, attendance tokens and visitor analytics, managed from a web
> dashboard or from an in-world HUD. Drag the item in and the scene's owner sets it up from the HUD. Nothing needs
> installing, and no code is needed.
>
> **What it does in a scene**
> - Shows the content the scene's team sets up in Virvi (screens, images, models, sounds), live as they change it.
> - Gives the scene's team (land owners, operators, and the people they invite) a HUD to edit in-world. Visitors don't
>   see it.
> - Asks each visitor before any analytics run. The notice links to Virvi's privacy policy, a small Privacy entry
>   reopens it, and declining stops analytics and ad views.
> - One per scene: a second Virvi Manager reuses the first.
>
> **Network**
> - It talks only to Virvi's API over HTTPS and WebSocket: `api.virvi.io`, or a self-hosted Virvi server whose
>   address the creator enters.
> - Sign-ins use Decentraland's signed fetch.
> - It loads no remote code: everything it runs is in this folder.
>
> **Settings:** `sceneId`, `env`, `serverUrl`, `wssUrl`, `enableHud`, `enableAnalytics`, `showBeacon`, `debug`. All are
> optional; the defaults are right for most scenes.
>
> **Actions** (callable from other items): `connect`, `disconnect`, `toggleHud`, `switchPreset`, `claimGiveaway`,
> `sendMessage`, `recordAction`.
>
> **Code and licence:** the bundle is built from `@virvixr/dcl` (https://www.npmjs.com/package/@virvixr/dcl, source at
> https://github.com/virvi-xr/virvi/tree/main/packages/dcl), Apache-2.0. We're happy to adjust the licence or the
> author line to match the catalog.
>
> **Tested**
> - A Creator Hub-style scene with only `@dcl/sdk` 7.35.2 and `@dcl/asset-packs` 2.32.0 builds with this folder at
>   `assets/asset-packs/virvi_manager`, and its type check passes.
> - The built scene runs in a sandbox modelled on abgen's scene runner: the script starts and Virvi connects.
> - The production `bin/index.js` is 0.98 MB.
> - Also checked by hand in the Creator Hub app and the desktop explorer (owner to fill in before posting).
>
> **Size:** about 1.1 MB for the folder, mostly the 0.95 MB bundle.

## Draft note to the Decentraland Foundation

> Hi — we're Virvi (virvi.io), an open-source scene-management service for Decentraland. We'd like to contribute
> a "Virvi Manager" smart item to the Creator Hub catalog: drag it in and a scene gets live-managed media, events,
> giveaways and consent-first analytics, with no code. It's self-contained, talks only to our API, and uses
> Decentraland's signed fetch. Is the catalog open to third-party items like this, and is there anything you'd need
> from us (licence, review, a contact)? The pull request is ready whenever it's welcome.

## Before posting (owner)

1. Add the item to a scene in the Creator Hub app (as a Custom Item from virvi.io/downloads), preview it, and deploy
   it to a test World. Note the result in the PR body's "Tested" section.
2. Confirm the author line and the licence.
3. Decide whether to send the note first or open the PR directly.
