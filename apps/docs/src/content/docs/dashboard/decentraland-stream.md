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

## Multi-Scene Worlds

A single Virvi scene can manage several SDK projects inside one Decentraland World. Use this if a festival stage, lobby and outdoor area share a show. Presets and bookings belong to the Virvi scene. Becoming a bookable venue is optional.

1. Connect each project to the same Virvi scene with the Decentraland SDK. Each project needs its own set of parcels and a unique base. Configure the shared video for native Decentraland playback. If the projects overlap in a visitor's view, let the project containing the avatar's feet play audio and mute the others.
2. In **Sync & Worlds**, open the self-deployed SDK World link and expand **Multi-Scene Worlds**. Owners and admins can import a layout or enter 2–16 project names and base parcels. Choose one Cast source and save. Your linked World stays self-deployed. Remove the layout before switching to single-project publishing.
3. Select **Check deployments**. Once every base matches, the Virvi scene owner can choose **Enable server relay**. This requires the World owner’s verified wallet on that account and Virvi’s hosted relay service.
4. Open the World in the Decentraland desktop app using that wallet. Each loaded scene checks for permission about once per minute and pairs automatically. If a scene still says **Needs pairing**, travel there to load it. Leave OBS and the browser broadcast off until you see **Waiting for Cast**.
5. Broadcast once from the source. Look for **Live** next to each destination. A busy destination keeps its own show. Virvi checks again between shows. Rehearse crossings before an event because the rooms buffer separately.

The server runs the relay even after you leave the World. Decentraland issues [temporary Cast access](https://docs.decentraland.org/apis/apis/comms-gatekeeper/cast-2.0) for up to four days. While the owner's scene is loaded, pairing resumes automatically after expiry. If it expired while you were away, load that part again. A newly published scene must pair with its new deployment. You may also need a fresh source link in your browser or a new source key in OBS.

**Stop and clear access** stops the relay and deletes its saved grants. It does not end your source broadcast. If you want to revoke access at Decentraland too, turn the relay off first, then revoke the keys. Saving a changed layout clears the pairing. Reconnect open clients after changing the layout. The optional manual relay file is for running a separate local relay with hosted mode off.

During a booking, a shared screen must be included in the rental and the host must have screen access. When that booking ends, Virvi waits for a continuing broadcast to stop before accepting a new one. End the original Cast when you finish.

## What to know

- **Decentraland only.** On Hyperfy, a screen set to it shows its off content or its [fallback list](/docs/dashboard/community-streams/) instead.
- **4 hours per broadcast.** Decentraland stops a broadcast after 4 hours. Start streaming again in OBS to carry on.
- **Keys expire after 4 days.** Open **Virvi HUD → Stream → Decentraland Stream Key & Cast** to generate a new key for OBS.
- **Private keys.** Standard HUD streaming keeps the key on your device. With the optional server relay enabled, the scene sends Virvi the temporary Cast access it needs for that room. Virvi stores those credentials encrypted and does not expose them in dashboard responses, shared presets or exported layouts.

## What Virvi sees, and the warnings

Virvi learns about the stream from the scene itself, in Decentraland:

- **Whether it's on:** every visitor's scene checks every 20 seconds whether the stream is in the scene, and tells Virvi when that changes. When it's off, the screen shows its off content or its fallback list, and switches back when you start again. With nobody in the scene, Virvi keeps what it last heard unless the hosted relay is reporting directly.
- **Key expiry.** The standard HUD reports key times for expiry reminders. The hosted relay also reports the expiration of each scene’s saved grant.

The screen's settings in the dashboard show what Virvi knows: "Live for 2 h 10 min. Decentraland stops it at 23:40.", and when the key expires.

You get a notice in the bell (and in-world):

- half an hour before Decentraland's 4-hour limit stops the stream;
- when it has stopped at the limit;
- a day before the key expires, and when it has expired.

Turn these off under **Decentraland streams** in Settings → Notifications.
