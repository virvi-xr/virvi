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
- **Virvi can't see the stream yet.** A screen set to it counts as live while live is turned on, so its fallback list doesn't take over when you stop streaming. Warnings before the 4-hour cut-off and key expiry are coming.
