---
title: Venues & Bookings
description: Turn a Virvi scene into a bookable venue from the dashboard, show every place it's live, and rent time-boxed control to organizers and their crew.
---

A **venue** is a Virvi scene whose owner lets others control selected screens, posters, and sounds for a booked time slot. One venue covers **every place that scene is live** — Decentraland Worlds, Genesis City parcels, Hyperfy worlds, and published AR spaces — and a booking takes over all of them together because they share the scene's presets.

## Make a scene a venue

Open your scene in the dashboard, select the **Access & Settings** section, and open the **Venue** tab (visible to scene owners and admins only):

1. **Check where the scene is live.** The top of the Venue tab lists every active Decentraland World, Genesis City parcel, running Hyperfy world, and published AR space linked to this scene, with visit links where available. If the scene isn't live anywhere yet, follow the **Open Sync & Worlds** link to deploy it — you can still create the venue first, but it can't be listed on Virvi City until it has at least one live place.
2. **Fill in the venue details** in **Make this a venue**:
   - **Venue name** and **Link name** (URL slug, auto-filled from the name)
   - **Description** and **Timezone**
   - **Booking rules** — minimum and maximum hours, setup lead time, grace period after a booking ends, and buffer between bookings
   - **Screens, posters & sounds renters may change** — check the items from the live preset that renters and their crew are allowed to swap during a booking
   - **List on Virvi City** — off by default; turn it on once the scene is live in at least one place so organizers can find and book it on `/cities`
3. **Default preset.** The scene's current live preset becomes the venue's **default preset**. Every booking starts from a fresh copy of that preset, and the venue returns to the default preset automatically when a booking ends or is canceled.

Once created, return to the **Venue** tab anytime to edit settings, toggle listing on Virvi City, copy the public booking link, or review upcoming bookings.

### Safety checks while bookings exist

- The venue's **default preset cannot be deleted** while it backs a venue.
- **Renter-changeable items cannot be unchecked or deleted** while an active or upcoming booking depends on them. You can still add new items at any time.

## Bookings

Once a venue is listed on Virvi City (`/cities` and `/virvi-cities`), verified organizers can reserve open slots directly, or admins can create bookings via `POST /api/venues/:venueId/bookings`.

Each booking gets its own copy of the default preset. Bookings whose live windows would overlap are rejected: each booking reserves its setup lead before the start, its grace period after the end, and the venue's buffer on both sides, so back-to-back bookings need `setupLeadMinutes + graceMinutes + 2 × bufferMinutes` between one's end and the next one's start.

- **Setup window** — from booking until `setupLeadMinutes` before start: renters and crew edit the booking's copy; the live venue is untouched.
- **Live window** — from `setupLeadMinutes` before start until `graceMinutes` after the end: the booking's copy is the live scene across every place the venue runs.
- At the end, the venue switches back to its default preset and booking access ends automatically.

## Crew

The renter (host) adds crew by wallet with a role — `cohost`, `sound`, `vj`, `lighting`, `performer`, `door` — and can toggle individual scopes. Crew don't need a Virvi account; access attaches when their wallet signs in from Decentraland. Revoked crew can be added again; their old grant is restored with the new role and scopes.

## API summary

Dashboard-session endpoints (owners and admins only for venue management):

- `GET /api/scenes/:sceneId/venue` — load the scene's venue, every live place, default preset, renter-changeable candidates, and upcoming bookings
- `POST /api/venues` — turn a scene into a venue (`sceneId`, `name`, `slug`, `description`, `timezone`, `rules`, `rentableElementIds`, `isListed`)
- `PATCH /api/venues/:venueId` — update venue settings, renter-changeable items, or listing state (`isListed: true` requires at least one live place)
- `GET /api/public/venues` — public list of listed Virvi City venues with their live places, visit links, and anonymized upcoming slots
