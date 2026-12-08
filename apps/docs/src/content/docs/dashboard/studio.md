---
title: Design Studio
description: Create AI wearables, emotes, buildings and decor, collaborate with your team, and redeem gift codes.
---

**Design Studio** in the dashboard's sidebar lets you design Decentraland wearables, emotes, buildings, and decor with Virvi's AI design agents, iterate on 3D previews in your browser, and export finished assets directly to your library or Decentraland.

## Asset types & tabs

- **Wearables:** avatar wearables (hats, helmets, masks, hair, upper/lower body, footwear, accessories, and full skins) rigged and weight-painted for Decentraland's male and female avatars.
- **Emotes:** looped or one-shot avatar animations (with optional props, sound, and particle effects) exported as Decentraland-ready GLBs.
- **Buildings:** multi-piece architectural structures sized for Decentraland parcels and Hyperfy worlds.
- **Decor:** standalone furniture, props, lighting, and stage pieces to place in a scene.
- **All designs:** every design across all categories.

The Design Studio tabs appear where Design Studio is enabled and during a free guest trial. On a self-hosted install without a Design Studio worker, Studio shows your scenes only (see [Self-Hosting: Design Studio](/docs/self-hosting/design-studio/)).

**New design** starts a design in the active category; you can switch between Wearable, Emote, Building, or Decor before creating it. A building or decor design is classified automatically once its first 3D pieces are generated: designs with a building appear under **Buildings**, while prop-only designs appear under **Decor**.

## Iterating & finalizing

1. Describe what you want in plain language (and optionally attach reference images).
2. Review the generated 3D preview right in the browser, inspect triangle counts and platform budgets, and ask for revisions in follow-up prompts.
3. Finalize the design to unlock the full-resolution GLB download, thumbnail, and direct export to **3D Models** (so you can place buildings and decor straight into your scenes).

## Collaborating on a design

Design owners can invite teammates by email address or Decentraland wallet from the design's **People** drawer. Designs shared with you appear under **Shared with me**.

- **Shared Prompt Pool:** collaborators share the design's prompt allowance. Any collaborator with permission can contribute additional prompts to the design's pool so a team can keep iterating without blocking on one person's account.
- **Team Chat:** discuss direction, review renders, and coordinate revisions in a real-time team chat alongside the design. Recent team chat context is shared with the design agent so agreed changes are picked up on the next prompt.

## Gift codes

Virvi supports Design Studio **gift codes** for promos, events, and partner grants:

- Enter a gift code on the **Design Studio Checkout** page (`/studio/checkout`) or when prompted before starting a paid generation or finalize step.
- Valid codes apply their discount or credit immediately to your account or design before any card is charged.
- Each code shows its remaining uses and expiration rules; expired or already-redeemed codes are rejected with a clear message before checkout proceeds.

## Direct links

`/scenes` opens your **Spaces**, `/studio` opens **All designs**, `/studio?kind=wearable`, `emote`, `building`, or `decor` opens that category directly, and `/studio/creator` opens **Studio Creator**.

## Studio Creator

The **Creator** tab (`/studio/creator`) generates event flyers, Decentraland event posters, What's on share cards, scene thumbnails, BEAT artwork, stream slates, and billboards from presets that automatically pull details from your Virvi events and scenes:

- **Auto-filled details:** Pick any Virvi event or scene to populate the title, timezone-formatted date/time, location, and host without retyping.
- **Typeset & editable copy:** Virvi typesets all headlines, dates, and credits cleanly on top of your chosen style (`Neon club`, `Gallery`, `Festival`, `Minimal`, `Pixel`, or `Match my scene`) or optional Media Library background artwork so typography, colors, and wording stay editable.
- **Right size, right place:** Save all 3 flyer sizes (Square 1080×1080, Portrait 1080×1350, Story 1080×1920), export Decentraland event posters automatically compressed under 500 KB, apply a 16:9 thumbnail to your scene in one click, or assign a "Starting soon" slate directly as a video screen's off-image.
- **Provenance & accessibility:** Every saved asset lands in your Media Library tagged with AI/Studio Creator provenance metadata, prompt details, dimensions, and accessible alt text carrying the event details.
