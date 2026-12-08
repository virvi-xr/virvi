---
title: Resonite Setup (BEATs & Live Media)
description: Connect a Resonite world to Virvi using pure ProtoFlux — no mods required — for rotating BEAT attendance claims and live scene media.
---

Virvi's Resonite connector works with pure in-world **ProtoFlux** HTTP calls (`GET String`) and `StaticTexture2D` — no community mods or external bridges required.

## 1. Connect your Resonite world in Virvi

1. Open your Virvi dashboard and go to **Sync**, then choose your scene.
2. Scroll to **Resonite Worlds**, enter a name for your world (e.g. `Friday VR Club`), and click **Connect Resonite world**.
3. Copy the one-time world key (`virvi_res_...`).

## 2. Poll your scene & active BEAT from ProtoFlux

Use a ProtoFlux **GET String** node every 15–20 seconds (or on your BEAT kiosk's `refreshInMs` timer):

- **URL:** `https://virvi.io/api/resonite/world/state`
- **Headers:**
  - `Authorization: Bearer <your virvi_res_... key>` (or `X-Virvi-World-Key: <your virvi_res_... key>`)
  - `X-Virvi-App-Version: 1.0.0`

The server records your world's `lastSeenAt` heartbeat and connector version on the **Sync** page and returns compact JSON:

```json
{
  "connectorVersion": "1.0.0",
  "world": { "id": "...", "name": "Friday VR Club" },
  "scene": { "id": "...", "name": "Main Stage", "activePresetId": "..." },
  "beat": {
    "id": "...",
    "name": "Friday Live BEAT",
    "imageUrl": "https://...",
    "minPresentSeconds": 300,
    "endsAt": "2026-12-09T04:00:00.000Z",
    "code": "<beatId>.<slot>.<sig>.r",
    "claimUrl": "https://virvi.io/claim/?c=...",
    "qrUrl": "https://virvi.io/api/resonite/beat-qr.png?c=...",
    "refreshInMs": 22400
  },
  "videos": [{ "id": "...", "name": "Main Screen", "enabled": true, "isLive": true, "src": "https://..." }],
  "images": [{ "id": "...", "name": "Poster", "enabled": true, "src": "https://..." }],
  "models": [{ "id": "...", "name": "Stage Prop", "enabled": true, "src": "https://..." }]
}
```

## 3. Wire a BEAT Attendance Kiosk in Resonite

Because Resonite sessions are user-hosted, Virvi uses the same trust-minimized rotating claim code flow as Hyperfy:

1. Create a BEAT in Virvi linked to your scene and ensure **In Resonite worlds showing its scenes** is checked under **Where can people claim it?**.
2. In your Resonite world, show the BEAT's `name` and `imageUrl` on a kiosk panel with an **Opt in to track attendance** button.
3. Track the local user's elapsed time in ProtoFlux until it reaches `beat.minPresentSeconds`.
4. Once eligible, reveal a quad driven by a `StaticTexture2D` whose `URL` is set to `beat.qrUrl` (refreshed every `refreshInMs` ms) alongside a **Hyperlink** component pointing to `beat.claimUrl`.
5. Visitors scan the QR code or click the link to claim on `virvi.io/claim`. Visitors without a crypto wallet can sign in with a Virvi account and hold a **waiting claim** until they link a wallet later.

## 4. Drive Video Screens & Images from Virvi

Bind your Resonite `VideoTextureProvider.URL` to `videos[0].src` and `StaticTexture2D.URL` to `images[0].src` whenever `enabled` is `true` so dashboard edits propagate automatically to your Resonite world.
