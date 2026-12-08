---
title: Apple Vision Pro HUD & AR Setup
description: Pair the Virvi app on Apple Vision Pro to view spatial scenes and manage presets and live streams in visionOS.
---

The **Virvi Apple Vision Pro app** renders your Virvi scenes natively in visionOS spatial space and includes an in-headset management HUD so hosts and editors can switch presets, adjust layouts, and control live streams right inside Apple Vision Pro.

## What you need

- An Apple Vision Pro running visionOS 2 or later.
- The Virvi visionOS app from [virvi.io/downloads](https://virvi.io/downloads/).
- A Virvi account with access to at least one scene.

## Pair your Apple Vision Pro

1. Open the Virvi app on Apple Vision Pro.
2. The app displays a pairing code and QR code pointing to `virvi.io/pair/headset/<code>`.
3. Scan the QR code with your iPhone or open the URL in a browser, sign in to Virvi, and approve the device.
4. Choose **Personal headset** if you want full Builder and Stream controls, or **Shared headset** for a locked-down showcase / gallery mode.

## What you can manage in-headset

- **Spatial scene playback:** live video screens (HLS live streams, playlists, and scheduled showings), images, 3D GLB models, and spatial audio stay synchronized with your Virvi dashboard over WebSocket.
- **Stream tab:** view every video screen in the active preset with its current stream label (`Main Stage (live)`, `Custom link`, or `No stream`). Tap **Choose stream** to switch to any of the scene's Virvi live streams, toggle **Go Live / Go Offline**, or change the **Off Image**. (Shared headsets cannot list private streams or switch sources.)
- **Presets & Layout:** switch active presets or inspect and reposition scene items when signed in on a personal headset with edit permissions.

## Revoking access

To disconnect an Apple Vision Pro at any time, go to **Settings → Wallets & Devices → Paired Headsets** on [virvi.io](https://virvi.io/settings?tab=wallets) and select **Revoke**. The headset's session ends immediately.
