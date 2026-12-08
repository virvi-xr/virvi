---
title: Decentraland Streams
description: Play Decentraland's own low-latency live stream on a Virvi screen, and generate or copy your RTMP stream key and Cast links right inside the Virvi HUD.
---

Decentraland gives every scene its own low-latency live stream. You stream to it from OBS (or any RTMP encoder) — or straight from your browser with Decentraland Cast — and it reaches visitors a couple of seconds behind instead of the 10 to 30 seconds of standard HLS. Decentraland runs it and pays for it.

A Virvi screen can play it, and the **Virvi in-world HUD** generates and copies your RTMP server URL, stream key, and browser Cast links directly — **you do not need Decentraland's separate Admin Tools installed**.

## Setting it up

1. **Choose it on a screen.** On the screen's settings in the dashboard, pick **Decentraland stream (low latency)** under **Live Stream** (or pick it first under **Choose stream** in the Virvi HUD's **Stream** tab).
2. **Turn live on** for the screen (**Show live streams on this screen**, or **Turn live on** in the HUD).
3. **Get your stream link & key in Virvi.** Stand in your Decentraland scene as the Decentraland scene owner or admin, open the **Virvi HUD → Stream** tab, and tap **Manage** on **Decentraland Stream Key & Cast**:
   - Tap **Generate Stream Key** to fetch your active key or mint a fresh 4-day RTMP key directly from Decentraland.
   - Use **Copy RTMP URL** and **Copy Stream Key** to paste straight into OBS (the stream key stays masked by default and auto-hides after 60 seconds if revealed).
   - Use **Reset Key** or **Revoke** anytime without leaving Virvi.
   - Prefer streaming from your browser without OBS? Tap **Get Cast Links** and copy the **Speaker Link** (to share camera/screen) or **Viewer Link**.
4. **Start streaming** in OBS or your browser Cast link.

## What to know

- **Decentraland only.** On Hyperfy, a screen set to it shows its off content or its [fallback list](/docs/dashboard/community-streams/) instead.
- **4 hours per broadcast.** Decentraland stops a broadcast after 4 hours. Start streaming again in OBS to carry on.
- **Keys expire after 4 days.** Open **Virvi HUD → Stream → Decentraland Stream Key & Cast** to generate a new key for OBS.
- **Keys never touch Virvi's servers.** The Virvi HUD talks directly to Decentraland's `comms-gatekeeper` with your wallet signature and keeps the stream key strictly in memory in your client.

## What Virvi sees, and the warnings

Virvi learns about the stream from the scene itself, in Decentraland:

- **Whether it's on:** every visitor's scene checks every 20 seconds whether the stream is in the scene, and tells Virvi when that changes. When it's off, the screen shows its off content or its fallback list, and switches back when you start again. With nobody in the scene, Virvi keeps what it last heard.
- **The key's expiry:** when you generate/reset a key in the Virvi HUD (or while a Decentraland admin is in the scene), only the non-secret expiry time is passed to Virvi so it can warn you ahead of time. The key itself never leaves Decentraland.

The screen's settings in the dashboard show what Virvi knows: "Live for 2 h 10 min. Decentraland stops it at 23:40.", and when the key expires.

You get a notice in the bell (and in-world):

- half an hour before Decentraland's 4-hour limit stops the stream;
- when it has stopped at the limit;
- a day before the key expires, and when it has expired.

Turn these off under **Decentraland streams** in Settings → Notifications.
