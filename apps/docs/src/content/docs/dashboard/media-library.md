---
title: Images & Video and 3D Models
description: Where your images, video and 3D models live, and who can see what you upload.
---

The dashboard has two libraries. They stay separate.

| | **Images & Video** | **3D Models** |
|---|---|---|
| For | Images and video for your scenes | 3D models, your own and shared ones |
| Holds | PNG, JPG, WebP, GIF (up to 10 MB) and MP4/WebM video (up to 70 MB). No 3D models. | GLB models (up to 50 MB) only |
| New uploads | Listed for you only | Private: listed for you only, under **My Models**, until you share them |

## Images & Video

Upload images and video on the **Images & Video** page, or from a scene's image, video and ad fields. Only you see your files in the list. Once you place a file in a scene, the scene's visitors see it there.

Images & Video doesn't take 3D models: a GLB or glTF file is refused with a pointer to 3D Models. GLBs uploaded here before the two libraries split have moved to your 3D Models, private to you. Their files and links didn't change, so every scene that uses them keeps working.

### Captions

Give a video captions or subtitles, in as many languages as you like, and visitors can turn them on wherever it plays.

1. On the **Images & Video** page, choose **Captions** under the video (in the list view, it's in the row's menu).
2. Pick the **Language**, or **Another language…** and type its code (like `it` or `zh-Hant`). **Name visitors see** fills in with the language's own name; change it if you like, for example "English (SDH)".
3. Choose a WebVTT (`.vtt`) or SubRip (`.srt`) file, up to 1 MB, and choose **Add captions**.

Each language has one file: adding another file in the same language replaces it (the button says **Replace … captions**). **Remove** takes a language off. Virvi stores the file as WebVTT, without styling or positions. Hyperfy screens playing the video get the change straight away.

Captions follow the video, not the screen: every screen that plays it, in its playlist or in a [scheduled showing](/docs/dashboard/scheduled-showings/), offers them. On a scheduled screen they keep to the show's clock, and they wait while the countdown or "Now showing" sign is up and while an ad plays. They don't show while a screen plays a live stream.

- **In Hyperfy** (Virvi app 1.5.0 or later; 1.7.0 for scheduled showings): a **CC** button sits under the screen's bottom-right corner. Each press goes from **CC off** to each language, then back to off, for every screen in the world. The line shows along the screen's bottom edge.
- **In Decentraland** (`@virvixr/dcl` 2.24.0 or later): the same **CC** button under the screen and the line along its bottom edge.

### Video playlists

Any video screen in a scene can play a **playlist** of uploaded MP4/WebM files from **Images & Video** (or direct HTTPS video URLs):

1. Open a scene, select a **Video Screen**, and open its **Playlist** list.
2. Choose **Add from Images & Video** to pick uploaded videos by name, or paste an external video URL.
3. Reorder or remove entries at any time; changes reach live scenes in Decentraland, Hyperfy, Quest, and Vision Pro without redeploying.

How playlists interact with live streams and schedules:

- **Live stream priority:** when **Live Stream** is turned on for a screen, the live HLS stream takes over. Turning the live stream off returns the screen to its playlist (or its **Off Image** if the playlist is empty).
- **Looping:** screens in standard playlist mode cycle continuously through the playlist in order.
- **Scheduled showings:** if you want videos to start at exact showtimes with countdowns and synchronized playback for every visitor, switch the screen to **Schedule** mode — see [Scheduled Showings](/docs/dashboard/scheduled-showings/).
- **Captions:** subtitles uploaded to a video in **Images & Video** appear automatically whenever that video plays in a playlist.

## 3D Models

The **3D Models** page has three views:

- **All Models:** shared models everyone can use, including Virvi's free [catalog packs](/docs/dashboard/catalog-packs/).
- **Community:** models other Virvi users shared, credited to them.
- **My Models:** your own models, public and private: your uploads, models uploaded from in-world, models made from a room scan, and pieces you finalize in the Design Studio.

New uploads are private: only you see them in the library, and you can place them in your own scenes. On a scene's model element, **Upload GLB** adds the model to your 3D Models the same way, and **Choose from 3D Models** picks one of yours.

### Sharing a model

Open one of your models and press **Share with the community**. Pick a license, say how you'd like to be credited (your name if you leave it empty), and confirm that you made the model or have the right to share it. It then shows in **Community** and in All Models, and anyone can add it to their scenes.

| License | What other people may do with it |
|---|---|
| CC0 (public domain) | Use, change and sell it, for anything, without crediting you |
| CC BY 4.0 | Use, change and sell it, as long as they credit you |
| CC BY-SA 4.0 | As CC BY, and anything made from it is shared under the same license |
| CC BY-ND 4.0 | Use it as it is, commercially too, with credit; no sharing changed versions |
| CC BY-NC 4.0 | Use and change it with credit, but not to make money: no ticketed or sponsored events, sales or ads |
| CC BY-NC-SA 4.0 | As CC BY-NC, and anything made from it is shared under the same license |
| CC BY-NC-ND 4.0 | Use it as it is, with credit, not to make money, no changed versions |
| Virvi users only | Place it in Virvi scenes, events included, with credit; not to be taken elsewhere or resold |

**Make private** stops new people adding it. Scenes that already have it keep it, and Creative Commons licenses can't be taken back from people who already have a copy. Deleting a model that someone else's scene uses works the same way: it leaves your library and stays, private, for those scenes. Models made from a room scan can't be shared: they show the layout of a home.

Anyone signed in can **Report** a model someone shared (a copyright claim, something offensive, private information, a broken file or spam). Virvi support reviews reports and can take a model down: it stops being shared, and its owner can't share it again.

If Virvi takes down your model, you get an email and a notice in the dashboard's bell saying why, and the model's page shows the reason. It stays in your library and in scenes that already use it. If you think it's a mistake, choose **Appeal** on the model and tell us why. We email you the outcome. If we restore it, you can share it again. If we turn the appeal down, we say why, and you can appeal again with more information. Every moderation decision is logged.

## Who can open a file

Files in both libraries are stored at long, unguessable links. "Private" and "listed for you only" mean the file isn't listed for anyone else in these libraries. But **anyone with the link can open it**, a scene's editors see the files added to that scene, and its visitors see what's placed in it. Don't upload anything that must stay secret.

## A scene's library

Each scene also has its own library: the models and images added to that scene, ready to place. The in-world HUD shows it as the **3D Models** panel. It lists what's been added to that scene: images placed from Images & Video, models added from 3D Models with **Add to scene**, and files uploaded from in-world. Models uploaded from in-world go in the scene owner's 3D Models, private (a renter's go in their own); images go in Images & Video. See [In-world HUD](/docs/dashboard/in-world-hud/#uploading-from-in-world).
