---
title: Hyperfy App Changelog
description: What changed in each release of the Virvi app for Hyperfy (virvi.hyp), newest first.
sidebar:
  order: 50
---

This page lists what changed in each release of the Virvi app for Hyperfy, the `virvi.hyp` file that shows a Virvi scene in a Hyperfy world. Worlds Virvi hosts get each release when Virvi updates them. In a world you run yourself, download the app again from **Sync** and drag it into the world in place of the old one; the world key stays the same. See [Keeping the app up to date](/docs/sdk/hyperfy/install/#keeping-the-app-up-to-date).

When a world is behind, its card on the **Sync** page says which release it runs and what's new since then.

No release so far has needed changes to a world's other apps, so none is marked as breaking.

## 1.10.0 — 2026-12-09

- **Hidden model colliders:** Decentraland-style `_collider` parts on 3D models are stripped before display instead of rendering as visible grey blocks, matching AR spaces and web previews.

## 1.9.0 — 2026-11-30

- **Rules just for the person who clicks:** a click rule set to change things only for the visitor who clicked shows, hides or toggles items for that visitor alone; everyone else keeps seeing the scene as it is. The next change to that item from Virvi puts it back to what everyone sees. See [Click rules](/docs/custom-features/widgets/#click-rules).

## 1.8.0 — 2026-11-29

- **Fallback streams in the HUD:** the Streams panel's **Fallbacks** button, on each screen, lists the community streams it shows while its own stream is off: add them, move them up and down, or remove them. A screen playing a community stream says which. See [Community Streams](/docs/dashboard/community-streams/).

## 1.7.0 — 2026-11-29

- **Captions on scheduled showings:** a screen playing scheduled showings shows its films' captions, kept to the show's clock, and not over an ad or the countdown and "Now showing" sign. See [Captions](/docs/dashboard/media-library/#captions).

## 1.6.0 — 2026-11-29

- **Readable alerts:** the HUD's messages, such as "Saved" and errors, sit on a dark backing instead of straight over the world.

## 1.5.0 — 2026-11-29

- **Captions:** a screen playing videos with captions gets a **CC** button under its bottom-right corner, to turn captions on in each language; the line shows along the screen's bottom edge. See [Captions](/docs/dashboard/media-library/#captions).

## 1.4.0 — 2026-11-29

- **BEATs:** while a BEAT for the scene is running, visitors get a card to earn it, then a code to claim it on virvi.io. See [BEATs: In Hyperfy](/docs/dashboard/beats/#in-hyperfy).

## 1.3.0 — 2026-11-28

- **Widgets for your apps:** the scene's widgets reach the world's other apps as world events. See [Widgets](/docs/custom-features/widgets/#in-a-hyperfy-world).

## 1.2.0 — 2026-11-28

- **Click rules:** items a scene rule starts from are clickable in the world, and each click runs the rule.

## 1.1.0 — 2026-11-27

- **Click actions in the HUD:** set what clicking an object does (open a link, play a sound, move the visitor) from the HUD's Scene layout panel.

## 1.0.0 — 2026-11-27

- **Release reporting:** the app reports its release to Virvi, so the Sync page can say when a world should download it again.
