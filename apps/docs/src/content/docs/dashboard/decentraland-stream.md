---
title: Decentraland Streams
description: Play Decentraland's own low-latency live stream on a Virvi screen, streamed with the key from Decentraland's admin tools.
---

Decentraland gives every scene its own live stream. You stream to it from OBS (or any streaming app) with an address and key from Decentraland's admin tools, and it reaches visitors a couple of seconds behind, instead of the 10 to 30 seconds of a normal stream. Decentraland runs it and pays for it.

A Virvi screen can play it.

## Setting it up

1. **Get the key.** In Decentraland's admin tools (in Creator Hub, or in-world as the scene's owner or one of its admins), open the streaming settings and copy the RTMP address and stream key into OBS.
2. **Choose it on a screen.** On the screen's settings in the dashboard, pick **Decentraland stream (low latency)** under **Live Stream**. In-world, the HUD's Stream panel offers it first under **Choose stream**.
3. **Turn live on** for the screen (**Show live streams on this screen**, or **Turn live on** in the HUD), and start streaming.

## What to know

- **Decentraland only.** On Hyperfy, a screen set to it shows its off content or its [fallback list](/docs/dashboard/community-streams/) instead.
- **4 hours per broadcast.** Decentraland stops a broadcast after 4 hours. Start streaming again in OBS to carry on.
- **Keys expire after 4 days.** Get a new key from the admin tools and put it into OBS again.

## What Virvi sees, and the warnings

Virvi learns about the stream from the scene itself, in Decentraland:

- **Whether it's on:** every visitor's scene checks every 20 seconds whether the stream is in the scene, and tells Virvi when that changes. When it's off, the screen shows its off content or its fallback list, and switches back when you start again. With nobody in the scene, Virvi keeps what it last heard.
- **The key's expiry:** Decentraland only tells the scene's owner and admins. When you're in the scene as its host, a co-host or an editor, and you're also one of its Decentraland admins, your scene reads the key's expiry time from Decentraland every half hour and passes on that time. The key itself never leaves Decentraland.

The screen's settings in the dashboard show what Virvi knows: "Live for 2 h 10 min. Decentraland stops it at 23:40.", and when the key expires.

You get a notice in the bell:

- half an hour before Decentraland's 4-hour limit stops the stream;
- when it has stopped at the limit;
- a day before the key expires, and when it has expired.

Turn these off under **Decentraland streams** in Settings → Notifications.
