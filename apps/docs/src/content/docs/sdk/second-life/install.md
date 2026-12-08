---
title: Second Life HUD & Display Scripts
description: Connect Second Life prims to Virvi v2 and manage your scene in-world with the Virvi Second Life HUD.
---

Virvi supports Second Life through two parts included in `packages/second-life/`:

1. **Display scripts** (`Virvi_VideoScreen.lsl`, `Virvi_ImageDisplay.lsl`, `Virvi_SceneController.lsl`) that register LSL HTTP callbacks with `/hook/register` and show live video streams, off-air images, and scene images on prim media faces.
2. **The Second Life Virvi HUD** (`Virvi_HUD.lsl`), which pairs with your Virvi account using a short code (no crypto wallet required) so hosts, co-hosts, and editors can switch presets, toggle video streams live/off, and toggle images directly inside Second Life.

## 1. Display scripts (prim setup)

1. Open your scene in the Virvi dashboard and copy its **Scene ID** (UUID) and the element's **ID** or **Custom ID**.
2. Drop `Virvi_VideoScreen.lsl` (for video screens) or `Virvi_ImageDisplay.lsl` (for image panels) into the prim.
3. Set `SCENE_ID`, `ELEMENT_ID`, and `MEDIA_FACE` at the top of the script and save.
4. For multi-prim builds, drop `Virvi_SceneController.lsl` into the root prim to register one scene-wide callback and broadcast element updates to child prims via `llMessageLinked`.

The scripts automatically re-register every 4 minutes and on sim restarts (`CHANGED_REGION_START`) so callback URLs stay fresh.

## 2. Wear and pair the Second Life Virvi HUD

1. Create a small HUD prim, drop `packages/second-life/Virvi_HUD.lsl` into it, set `SCENE_ID`, and attach it to any HUD point (for example **Top Right**).
2. Touch the HUD. It calls `POST /api/sl/pair` and prints a short pairing code and link (`https://virvi.io/pair/sl/<CODE>`) in local chat.
3. Open the link while signed into your Virvi account (with host, co-host, or editor access to the scene) and click **Approve Second Life HUD**.
4. Within seconds, your HUD claims a short-lived scene pass (`POST /api/sl/pair/:code/claim`), renews it automatically every hour, and opens the menu to switch **Presets**, toggle **Video Screens**, and toggle **Images**.

## LSL limits & security

- All HUD responses (`/api/sl/hud/state`) are compact JSON well under Second Life's 16 KB HTTP body limit, and edit payloads fit within LSL's 2 KB request cap.
- Each HUD pairing generates a per-HUD secret stored only as a SHA-256 hash on the server. You can revoke any paired Second Life HUD at any time via `DELETE /api/sl/pairings/:id`.
