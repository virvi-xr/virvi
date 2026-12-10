# Virvi Smart Wearable (`apps/virvi-wearable`)

Control your Virvi scenes from anywhere in Decentraland with the same Virvi HUD (`LIV-192`).

## How It Works

- **My Scenes panel (top-left):** Polls `GET https://api.virvi.io/api/remote/overview` every 10 seconds and shows live visitors, today's unique visitors and peak, stream status (`LIVE`), active preset, **Open**, and **Go** (teleport to Genesis City parcel or jump to a Decentraland World).
- **Zero-gap hand-off:** When you stand inside one of your Virvi scenes whose in-scene HUD (`@virvixr/dcl`) is active, the wearable hides its management HUD and shows only **My Scenes**. Step outside (or into an older scene with no active HUD), and the wearable opens the remote HUD on your last open panel (`PUT /api/remote/last-panel`).
- **Remote numeric editing:** Move, rotate, and scale placed scene items from afar using numeric Position (m), Rotation (°), and Scale fields with nudge buttons.
- **Privacy & visitor accuracy:** Wearable sessions connect with `source: "wearable"` and `renderContent: false`, so they never inflate your scene's visitor count and never render remote scene geometry.

## Build, Pack & Test on Sepolia

1. Build workspace packages from the repo root:
   ```bash
   pnpm --filter @virvixr/shared build
   pnpm --filter @virvixr/client build
   pnpm --filter @virvixr/core build
   pnpm --filter @virvixr/adapter-dcl build
   ```
2. Add your wearable 3D model at `apps/virvi-wearable/models/virvi-controller.glb` (under ~500 KB so the packed wearable stays well below Decentraland's 3 MB limit).
3. Install, build, and pack the smart wearable:
   ```bash
   cd apps/virvi-wearable
   npm install
   npm run build
   npm run pack
   ```
   `scripts/check-size.mjs` automatically fails the build if total uncompressed contents exceed **3.00 MB**.
4. Test locally in preview:
   ```bash
   npm start
   ```
5. Test on Sepolia ("See in world"):
   - Open the Decentraland Builder → **Collections** → create a collection → upload `smart-wearable.zip` (configure both `BaseMale` and `BaseFemale` representations, `hides`, and `replaces`).
   - Click **See in world** on Sepolia, wear the controller, verify live visitor counts, step outside your scene to confirm hand-off, nudge a placed object by numbers, and test **Go** teleportation.
6. Publish via the Decentraland Curation Committee once Sepolia testing passes.
