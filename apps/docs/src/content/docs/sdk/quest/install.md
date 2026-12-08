---
title: Meta Quest HUD & AR Setup
description: Pair the Virvi app on Meta Quest to preview scenes in AR/VR, scan rooms, and manage live streams and layout in-headset.
---

The **Virvi Quest app** brings your Virvi scenes into Meta Quest in mixed reality (passthrough AR) or VR, with an in-headset **Builder HUD** for placing objects, switching presets, and controlling live streams without taking off your headset.

## What you need

- A Meta Quest headset (Quest 2, Quest 3, Quest 3S, or Quest Pro).
- The Virvi Quest app from [virvi.io/downloads](https://virvi.io/downloads/).
- A Virvi account (or a free guest trial to test pairing and previewing).

## Pair your Quest with Virvi

1. Launch the Virvi app on your Quest headset.
2. The headset displays a short pairing code and QR link (`virvi.io/pair/headset/<code>`).
3. On your phone or computer, open that link, sign in to Virvi, and choose **Approve headset**.
4. Pick whether this is a **Personal headset** (full access to your scenes, Builder HUD, and stream controls) or a **Shared / Kiosk headset** (read-only visitor preview mode).

Pairing is tied to a revocable headset token — your Virvi password never enters the headset.

## Personal vs. shared headsets

| Capability | Personal headset | Shared headset |
|---|:---:|:---:|
| View scenes, video screens, images, 3D models, and audio | ✓ | ✓ |
| Place, move, rotate, and resize scene items (Builder HUD) | ✓ | |
| Switch live presets | ✓ | |
| **Stream** tab: pick a scene stream, Go Live / Go Offline, change Off Image | ✓ | |
| Upload room scans to your Virvi library | ✓ | |

## Using the Builder HUD

While viewing a scene you have edit access to on a **Personal headset**, open the **Builder HUD**:

- **Layout:** select placed items, move/rotate/scale them in 3D space, toggle visibility, and switch active presets.
- **Models & Media:** browse items from your scene library and place new copies directly in the room.
- **Stream:** each video screen shows its current source (for example, `Main Stage (live)`, `Custom link`, or `No stream`). Choose **Choose stream** to pick from the scene owner's Virvi live streams without typing URLs, toggle **Turn live on / off**, or swap the screen's **Off Image**.

## Room scans

You can scan a physical room on Quest and send the scan to Virvi. In the dashboard, open **Spaces → AR / Room Scans** to style the walls, floor, ceiling, and furniture and turn the scan into a reusable GLB scene base. Room scans remain private to your account and cannot be shared to the public Community library.

## Unpairing a headset

Open **Settings → Wallets & Devices → Paired Headsets** in the Virvi dashboard and choose **Revoke** next to the headset. Its access stops immediately.
