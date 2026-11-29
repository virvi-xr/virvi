---
title: Community Streams
description: Share your stream for other venues to show when their screen is off air, and see what Virvi's review means.
---

Some creators stream often and are happy for other venues to show their streams. **Community streams** is the list of those streams. Virvi reviews each one before any venue can pick it.

## Sharing your stream

1. On the **Streaming** page, under **Community streams**, choose **Share a stream**.
2. Choose **One of my Virvi streams**, or **An outside link (HLS, .m3u8)**.
   - A Virvi stream shows as live the moment you go live, and stops when you stop.
   - An outside link must be an HLS playlist that starts with `https://` and ends in `.m3u8`. Virvi tries it once when you send it, and refuses one that doesn't load: "Virvi couldn't load that link as a stream." A Twitch, YouTube, Kick, Facebook or TikTok page link can't be played in Decentraland, so it's refused with a suggestion to restream to Virvi from the Streaming page and share that stream instead.
3. Give it a **Name venues see**, a **Content rating** (**Everyone**, **Teen (13+)** or **Mature (18+)**), **When you usually stream**, an optional **Thumbnail link** and a **Short description**.
4. Agree to the text: "I run this stream or have the right to share it, and I agree that Virvi venues may show it on their screens while it is live. I can withdraw it at any time."
5. Choose **Send for review**.

## Review

Your stream shows under **Your shared streams**, with where it stands:

- **Waiting for Virvi to review it.**
- **Approved: venues can show it.**
- **Virvi asked for changes**, with Virvi's note. **Edit** it to send it back.
- **Not approved**, with Virvi's note.
- **Suspended by Virvi**, with Virvi's note. A suspended stream can't be edited.

You hear the result in the notification bell, and by email if your email is confirmed.

**Editing an approved stream** sends the edit for review. Venues keep seeing the approved version until the edit is approved. If it's turned down, the approved version stays.

**Withdraw** takes your stream off the list straight away.

**Where it's shown:** once approved, your stream's card says which venues list it on their screens: "Listed by screens in Moonlight Club and The Docks." or "No venue lists it yet."

While it's playing somewhere, it also says roughly how many people are watching: "About 12 people watching now, in 2 venues." That's the visitors seen in the last minute in each venue whose screen is playing your stream right now. Visitors who turned analytics off aren't counted, and you only ever see a number, never who.

**Outside links:** Virvi checks an approved outside link every minute. It counts as live while the playlist answers, isn't marked as ended, and keeps getting new segments; a playlist that stops moving counts as off. If it doesn't answer for 30 days, Virvi support is told so they can look at it.

## Browsing

**Browse** lists the approved streams, live ones first, with the creator's display name, rating, usual schedule and description. Venues never see a stream key, or an outside stream's link.

## Showing community streams on your screens

Give a video screen a list of community streams to show while its own stream is off.

1. In the scene editor, open the video screen. Under **When my stream is off**, choose **Add a community stream…** and pick one. Add as many as you like.
2. Put them in order with the arrows. **Remove** takes one off.
   - **Highest rating this scene shows** applies to every screen in the scene: **Everyone** (the default), **Teen (13+)** or **Mature (18+)**. The list only offers streams up to it, and screens skip any listed stream rated above it.
3. Tick **Show live streams on this screen** (or **Turn live on** in the in-world HUD): the list only plays while it's on.

The screen then plays:

1. **Its own stream**, while that's live.
2. Otherwise **the first stream in the list that's live**.
3. Otherwise **its off-air content**, as set under **Off Type** (an image, the playlist or scheduled showings).

It switches on its own as streams start and stop, in Decentraland, Hyperfy and the Virvi apps, with no reload. So that a stream that keeps dropping doesn't make the screen flicker:

- a community stream has to be live for about 30 seconds before the screen switches up to it;
- when the stream that's playing drops, the screen waits about 15 seconds for it to come back before moving down the list.

A stream that's withdrawn, suspended or rated above the scene's limit shows in the list as "Not shown here" and is skipped. In Decentraland the HUD's **Stream** panel has a **Fallbacks** button on each screen to add, reorder and remove them in-world (`@virvixr/dcl` 2.24.0 or later, not yet released). In Hyperfy the HUD's **Streams** panel has the same **Fallbacks** button (Virvi app 1.8.0 or later).
