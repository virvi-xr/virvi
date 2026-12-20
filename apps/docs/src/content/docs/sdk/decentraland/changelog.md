---
title: Decentraland SDK Changelog
description: What changed in each release of @virvixr/dcl, the Virvi SDK for Decentraland scenes, newest first.
sidebar:
  order: 50
---

This page lists what changed in each release of `@virvixr/dcl`, from 2.5.0 on. Scenes built by the Virvi dashboard get these updates when you redeploy them from the dashboard. Scenes you build yourself update when you raise `@virvixr/dcl` in `package.json` and redeploy. See [Decentraland Setup](/docs/sdk/decentraland/install/) for installing and upgrading.

When a scene is behind, its page in the dashboard says which version it runs, lists what's new since then and links here.

No release so far has needed changes to scene code, so none is marked as breaking.

## 2.31.0 — 2026-12-20

- **Analytics in large Worlds:** Worlds with more than 400 parcels can now submit privacy choices, report visits after consent and complete setup. The SDK still checks the full parcel map when a visitor moves through the World.
- **Library and Layout controls:** browse the library by page and select a copy from Layout to edit it in the scene.

## 2.30.0 — 2026-12-16

- **Automatic playback for embedded GLB animations:** models with embedded animations now attach Decentraland's `Animator` component automatically (playing and looping every clip on placed and live-spawned copies), paired with automatic Decentraland compatibility sanitization for multi-target `CUBICSPLINE` morph animations on deploy.

## 2.29.0 — 2026-12-16

- **Vertical height bounds for city zones:** hosts and co-hosts can now view and adjust floor and ceiling height (`Y-` / `Y+`) on Virvi City building volumes right in the in-world **Zones** overlay, with live 3D ceiling rendering and server-enforced vertical tenant boundaries.

## 2.28.0 — 2026-12-16

- **In-world city zones overlay and reconfiguration:** hosts and co-hosts in Virvi City scenes get an opt-in **Zones** toggle inside Scene Layout (zero extra UI for visitors or non-city scenes) that renders local-only 3D building perimeter frames and lets admins walk corners (**Min here** / **Max here**), nudge bounds, and update zone rules live.

## 2.27.0 — 2026-12-16

- **Duplicate models and images in-world:** duplicate any placed 3D model or image directly from the HUD's Edit bar or Layout panel, placing the new copy right in front of you.
- **In-world sound placement:** place uploaded audio files (`.mp3`, `.ogg`, `.wav`, `.m4a`, `.aac`) directly from the HUD, alongside improved audio playback support.

## 2.26.2 — 2026-12-13

- **Fix (in-world editing with `sceneId`):** rebuilt `@virvixr/adapter-dcl` into `@virvixr/dcl` so scenes that pass `sceneId` to `createVirvi` receive the 2.26.0 editing role, preview approval, and "Editing is off" panel instead of staying in viewer-only mode. The bundle script now always rebuilds all workspace packages first.

## 2.26.1 — 2026-12-13

- **Fix (`ServerError: XMLHttpRequest is not defined`):** Decentraland's browser WebWorker scene sandbox blocks or shadows `XMLHttpRequest`, causing the HUD to fail during Colyseus matchmaking. Virvi now bypasses `httpie`/`XMLHttpRequest` completely and routes Colyseus HTTP requests directly through native `fetch`, leaving zero `XMLHttpRequest` calls in the `@virvixr/dcl` and Creator Hub bundles.

## 2.26.0 — 2026-12-12

- **The HUD says why editing is off:** in a scene that passes `sceneId` to `createVirvi`, when you can't edit at that place the HUD shows one panel that says why and what to do next: link the place on the Sync & Worlds page of your dashboard, publish again or redeploy, try again while Decentraland isn't answering, or restore a deleted scene. Stats and Alerts stay. Before, Layout sat on "Loading…" and the other tabs said only hosts, co-hosts and editors could use them. The console line names the fix for developers: once the place is linked, call `createVirvi()` without `sceneId`.
- **Editing from a local preview:** the HUD in a local preview offers **Allow editing**. It opens a page on your dashboard; approve there and the HUD picks it up by itself, for 24 hours. You can turn it off from your dashboard. A preview can't manage roles, raffles, presets or upload links; do those on the dashboard. While a preview is approved, raffle entry is unavailable and BEAT and giveaway cards do not appear.
- **Visitors no longer see the HUD in scenes that pass `sceneId`:** a wallet with no role on the scene, at a deployed place, now gets no HUD, as in scenes that call `createVirvi()` without `sceneId`. Its content, raffles, BEAT and giveaway cards carry on as before. If your scene relied on visitors seeing the HUD there, note the change.

## 2.25.1 — 2026-12-07

- **Fix:** in some Decentraland clients the HUD could stop with "Something went wrong: console.warn is not a function", for example on entering a scene that isn't set up for Virvi at that location, or when a signed request fell back to a plain one. Virvi now logs those notes with `console.log`, which every Decentraland client has.

## 2.25.0 — 2026-12-04

- **Virvi Manager for Creator Hub:** a drag-in item you can download from [virvi.io/downloads](https://virvi.io/downloads/). It carries its own copy of Virvi, so no terminal is needed. When a newer one is out, the HUD tells your team to download it again.
- **One Virvi per scene:** a second Virvi Manager, or one in a scene whose code calls `createVirvi`, uses the existing connection instead of starting a second HUD.
- **Map models from Creator Hub:** the Virvi Manager places your Virvi models before it connects, so they show on the Genesis City map and in the distant view.
- **Beacon:** `showBeacon` shows or hides the Virvi Manager's own marker. It no longer hides the entity the script is attached to.
- **Creator Hub actions:** `connect`, `disconnect`, `toggleHud`, `switchPreset`, `claimGiveaway`, `sendMessage` and `recordAction` can be called from Creator Hub actions. `toggleHud` now shows and hides the HUD. The smart item loader's `triggerGiveaway` action, which did nothing, is replaced by `claimGiveaway`.
- **Privacy button:** the in-scene Privacy button can be hidden or moved: in Virvi's card column (the default), a corner, or the top or bottom centre, with an offset in pixels or percent. Set an account-wide default in Settings and override it per scene.
- **Settings:** new `wssUrl` and `debug` fields. An unknown `env` runs against prod and logs a warning instead of switching silently. `npx @virvixr/dcl install` updates a Virvi Manager script an older release installed, if you haven't edited it.

## 2.24.0 — 2026-12-01

- **Editing in an area:** an editor whose role is limited to an area of the scene (a tenant) can edit from the HUD. They can place, move and remove items inside their area, and the Layout panel says where it is. An edit outside the area is refused with a message naming the area. Presets, streams and raffles stay with the host, co-hosts and full editors.
- **Widgets for scene code:** `onWidgetChange`, `onWidgetClick`, `getWidgetValue` and `listWidgets`, `virvi.storage.widgets`, and the `widgets` option's handlers and defaults now work. Scene code hears a widget the moment it changes on the dashboard. See [Widgets](/docs/custom-features/widgets/).
- **Widgets in the HUD:** hosts, co-hosts and editors get a Widgets tab in scenes with widgets, to flip toggles, press triggers, move sliders, pick a Selector's option and set text and dates in-world. See [In-World HUD](/docs/dashboard/in-world-hud/#widgets).
- **Scene state:** `virvi.state` (`get`, `all`, `set`, `delete`, `on`) is a small shared key-value store per scene, saved by Virvi. Every visitor sees the same values, and late joiners get them on arrival. Editors write by default; a scene setting lets every visitor's scene code write too. See [Scene State](/docs/custom-features/scene-state/).
- **Who sent a message:** `onMessage` callbacks get a second argument, `from`, stamped by the server: the sender's `sessionId`, `userId`, `wallet`, and whether they're a `guest` or `staff`. `onMessage` now returns a remover, and `offMessage(id)` is new. See [Multiplayer Events](/docs/custom-features/multiplayer-events/#who-sent-it).
- **Custom rendering:** your scene's code can draw an image, video screen, model or sound itself. Set `customRendering` on an element or one placed copy, or pass `createVirvi({ customRendering: true })` for everything. Virvi then calls `onElementCreate`, `onElementUpdate` and `onElementDelete` instead of drawing it. `onStorageChange` reports every change to the scene's elements, and `attachEntity` lets hosts select and move your own copies with the HUD. See [Custom Rendering](/docs/custom-features/custom-rendering/).
- **Click rules:** items that a scene rule starts from are clickable in-world, and each click runs the rule for everyone (show or hide items, switch the preset), or, for a rule marked for the person who clicks, shows or hides items for them alone. See [Rules](/docs/custom-features/widgets/#click-rules).
- **Captions:** a screen playing videos that have captions in the media library gets a **CC** button under its bottom-right corner. Each press goes from **CC off** to each language and back, for every screen in the scene, and the line shows along the screen's bottom edge, kept to the video's time (on a scheduled screen, to the show's clock, and not over ads or the sign). See [Captions](/docs/dashboard/media-library/#captions).
- **Fallback streams in the HUD:** the Stream panel's **Fallbacks** button, on each screen, lists the community streams it shows while its own stream is off: add them, move them up and down, or remove them. See [Community Streams](/docs/dashboard/community-streams/).
- **Notices in-world:** a signed-in visitor's own notices show as a card in the scene: Decentraland stream warnings, their BEAT reaching their wallet, a giveaway item sent. Each shows for 12 seconds or until they close it. See [In-World HUD](/docs/dashboard/in-world-hud/#your-notices-in-world).
- **Easier to read:** the HUD's grey and red text, its indigo links and the white text on red buttons now meet WCAG AA contrast (4.5:1), and nothing in the HUD or the BEAT, giveaway, raffle and consent cards is smaller than size 10.
- **Decentraland streams:** the Stream panel's **Choose stream** list starts with **Decentraland stream (low latency)**. A screen set to it plays what the scene's owner or an admin streams with the key from Decentraland's admin tools, a couple of seconds behind. The scene tells Virvi when the stream starts and stops, so the screen falls back while it's off. For a host who is also one of the scene's Decentraland admins, it also passes on when the stream key expires, but never the key. See [Decentraland Streams](/docs/dashboard/decentraland-stream/).
- **Analytics setting fixed:** setting `enableAnalytics` to off on the Creator Hub Virvi Manager script now turns off visitor analytics for the scene. Before, it only stopped one connection event, and visitor analytics still ran.
- **Hiding fixed for other visitors:** an item hidden or shown in-world, or by scene code, now disappears or reappears for everyone in the scene. Before, other visitors kept seeing a hidden item until they rejoined.
- **Volume fixed:** sounds and video screens play at the volume set on the dashboard. Before, Decentraland read the dashboard's 0 to 1 volume as a percentage, so they played at about 1%.

## 2.23.0 — 2026-11-27

- **Sound plays:** the scene records when a sound starts playing, by the sound's name, for the scene's analytics. The Analytics page lists each sound's plays under Screens and sounds. Visitors who decline analytics aren't recorded, as before.

## 2.22.0 — 2026-11-25

- **Update notice:** when a newer release is out, hosts, co-hosts and editors see a line under the HUD's tabs saying so, with how to update. Visitors and viewers don't see it.

## 2.21.1 — 2026-11-25

- **Version reporting:** the scene reports its own version to Virvi. 2.20.0 and 2.21.0 reported the release before theirs, so the dashboard could show them one version behind.

## 2.21.0 — 2026-11-25

- **BEAT auto-claim:** when a BEAT has auto-claim on, a visitor who agrees to attendance tracking gets the BEAT claimed for them once they have been there long enough. The card says "Your BEAT is on its way."
- **New consent text:** the BEAT card shows an updated agreement that mentions auto-claim. Visitors in scenes on older versions still agree to the old text and press Claim themselves.

## 2.20.0 — 2026-11-24

- **Visitor privacy notice:** every Virvi scene with analytics shows a notice with Accept and Decline and a link to the privacy page. It never blocks movement.
- **Privacy entry:** once a visitor has decided, a small Privacy entry stays at the foot of the card column so they can change their mind.
- **Nothing is sent before a decision:** analytics wait for the visitor's choice. If they decline, nothing more is recorded and ad views are no longer counted. Ads still show.

## 2.19.0 — 2026-11-24

- **Giveaway kiosks:** a scene with kiosks shows the giveaway card when a visitor clicks a kiosk, with a Close button. It says "Not open right now" if that kiosk's giveaway isn't the open one.
- **Kiosk look:** a kiosk can draw a booth around the item, or show the item alone, such as an image, a model or a mannequin.
- **Mannequins:** a mannequin can show a base male or female body, or dress like the visitor, in the giveaway's wearables.
- Scenes with no clickable kiosk keep the card that shows by itself.

## 2.18.0 — 2026-11-23

- **Giveaway card:** scenes running Virvi show the scene's open giveaway. Visitors agree, see the time left, then press Claim. The card then says "On its way" and later "Sent" with a View link.
- **Stop tracking:** the card offers it while a claim is in progress.
- **Guests:** visitors without a wallet see a short "Connect a wallet" notice.

## 2.17.0 — 2026-11-16

This is the BEAT card as it ships for mainnet.

- **Clearer consent:** the agreement now names the 30-second check-ins and the permanent public record on Polygon. It has an I agree button and larger text that shows in full.
- **Stop tracking:** it stays on the card until a claim, including when the BEAT is sold out or over.
- **Better status text:** the card says when a BEAT starts and that time counts from then. It tells a final failure from a retry, and explains claims the host is checking or removed.
- **Blocked wallets:** the HUD tells a visitor whose wallet is blocked that they can no longer use Virvi.
- Scenes on older versions can't take a visitor's BEAT agreement. They show "this scene needs an update" until you redeploy.

## 2.16.0 — 2026-11-14

- **BEAT card:** visitors get an in-world card to agree to attendance tracking, see their progress and claim their BEAT.
- **Guests:** visitors without a wallet see a one-time "Connect a wallet" notice.
- **Test BEATs:** BEATs on the test network show a Test label.

## 2.15.0 — 2026-11-13

- **Raffle card:** visitors can enter a raffle, withdraw, read the rules and see a drum-style wheel when the draw happens, then the full list of winners.
- **Raffle tab:** hosts, co-hosts and editors get a Raffle tab in the HUD with Open, Snapshot, Spin and Close.
- **Missed draws:** a winner who dropped out during the draw sees "You won!" when they come back.

## 2.14.0 — 2026-11-13

- **HUD version tracking:** the HUD now reports which release it runs. The scene page in the dashboard says when a scene is behind and asks you to redeploy.
- **Scene Library:** the in-world panel is called Scene Library, since it holds both models and images.
- **License:** the package is now under Apache-2.0.

## 2.13.0 — 2026-11-08

- **3D Models panel:** the HUD's library panel for models is renamed from Media Library to 3D Models. Models uploaded in-world land there.
- Includes the frames from 2.12.0.

## 2.12.0 — 2026-11-07

2.12.0 was never published to npm. Its changes arrived in 2.13.0.

- **Frames:** images and video screens can have a frame: Thin, Classic or Gallery, with a colour and a thickness. Frames are off by default.
- **Frame button:** the HUD's Layout panel has a Frame button to set them.
- **Entity limit:** frames never push a scene over Decentraland's entity limit. If one would, it is left off and the picture stays.

## 2.11.0 — 2026-11-07

- **Models on the map:** Virvi-built scenes now carry a snapshot of their placed models. Models show on the Decentraland map and in the distant view, instead of blank parcels.
- **No visible change in the live scene:** the live scene takes over the snapshot's models when it connects.
- **For scene builders:** the package exports `placeDeployedModels()` to place that snapshot.

## 2.10.1 — 2026-11-05

- **Type fix:** the package now ships self-contained type files. Versions 2.4.0 to 2.10.0 failed a scene's type check with a missing-module error. Use 2.10.1 or newer.

## 2.10.0 — 2026-11-05

- **Click actions:** items you place can run an action when a visitor clicks them. The action can open a link (Decentraland asks first), play a sound, move the visitor, or teleport them to a parcel.
- **Hover text:** each action can have its own hover text.
- **Per copy:** a copy of an item can have its own action, or use the item's.

## 2.9.0 — 2026-11-05

- **Showings list:** screens in Schedule mode get a Showings list in the Stream panel, with End now, Play now and Delay 5 min.
- **Refusals:** if a control is refused, the HUD shows the server's reason.

## 2.8.0 — 2026-11-05

- **Stream panel:** pick each video screen's live stream, and turn it on or off.
- **Off image:** choose a screen's off image from the scene library.
- **Clear:** remove every copy of an element from the Layout panel. The element itself stays.
- **Next switch:** the Presets section shows the next scheduled preset switch, with Skip and Undo.

## 2.7.0 — 2026-11-04

- **Scheduled showings:** video screens can play scheduled showings. Visitors see the same second of the same video, even if they arrive mid-film. A countdown and a "Now showing" sign appear on the screen.
- **Drift correction:** a player that falls behind the shared clock is pulled back.
- **Presets:** hosts, co-hosts and editors can see, create, rename and switch presets in the Events panel. The old Switch Preset button, which didn't work, is gone.
- **Model colliders:** models with collisions now use their own shape instead of a flat plane.

## 2.6.0 — 2026-11-03

- **Missing icon:** if the scene was deployed without the HUD launcher icon, the launcher shows a plain V instead of a white square. It logs how to fix it.
- **Edit errors:** the HUD says why it can't edit: signed out, disconnected, no permission, or "This scene needs a redeploy to edit".
- **Reconnect:** the HUD rejoins a dropped room on its own.

## 2.5.0 — 2026-11-01

- **Named items:** Virvi's items are named after their elements. Other clicked objects are named by their own name, their parent or their model file. Analytics Interactions no longer show entity numbers.
