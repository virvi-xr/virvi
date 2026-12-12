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

Once created, return to the **Venue** tab anytime to edit settings, toggle listing on Virvi City, open or copy the venue's booking link, or review upcoming bookings. **Cancel booking** on an upcoming booking ends it: the renter and their crew lose access at once, and the venue goes back to its default preset.

### Safety checks while bookings exist

- The venue's **default preset cannot be deleted** while it backs a venue.
- **Renter-changeable items cannot be unchecked or deleted** while an active or upcoming booking depends on them. You can still add new items at any time.

## The booking page

Every listed venue has its own public page at `virvi.io/venues/<link name>`, using the **Link name** you set. This is the link to share with organizers. On the Venue tab, **Booking link** opens it and **Copy booking link** copies it.

Anyone can open the page, signed in or not. It shows:

- the venue's name, description and picture, and whether it is in use right now;
- every place it is live, with visit links;
- the booking rules;
- the times that are already reserved, in the venue's time zone. Reserved times never show who booked them or the booking's title.

To book, a visitor signs in with a Virvi account (a trial can't book) and fills in a title, a start and an end. The form takes times in the visitor's own time zone and shows the same times at the venue. A booking is confirmed at once.

A venue that isn't listed has no page: its link says the venue isn't open for booking. The venue cards on `/cities` link to these pages.

## Bookings

Once a venue is listed on Virvi City, anyone with a Virvi account can reserve a free time from the venue's booking page or from `/virvi-cities`, or admins can create bookings via `POST /api/venues/:venueId/bookings`.

Each booking gets its own copy of the default preset. Bookings whose live windows would overlap are rejected: each booking reserves its setup lead before the start, its grace period after the end, and the venue's buffer on both sides, so back-to-back bookings need `setupLeadMinutes + graceMinutes + 2 × bufferMinutes` between one's end and the next one's start.

- **Setup window** — from booking until `setupLeadMinutes` before start: renters and crew edit the booking's copy; the live venue is untouched.
- **Live window** — from `setupLeadMinutes` before start until `graceMinutes` after the end: the booking's copy is the live scene across every place the venue runs.
- At the end, the venue switches back to its default preset and booking access ends automatically.

## Crew

The renter (the booking's host) can bring crew. On **Cities** in the dashboard, under **Your Upcoming Bookings**, choose **Crew** on the booking:

1. Enter the crew member's wallet address and pick a role: **Co-host**, **Sound**, **VJ**, **Lighting**, **Performer** or **Door**. Choose **Add to crew**.
2. Each role starts with its usual permissions. Tick or untick a permission to change what that person can do.
3. Change someone's role, or **Remove** them, at any time. Removing ends their access at once. A removed person can be added again.

Crew don't need a Virvi account. Access starts when they sign in with that wallet, and lasts as long as the booking.

A co-host can manage crew too, within limits: they can only give permissions they hold, can't give **Manage crew**, and can't change the host or themselves.

Three permissions do nothing yet and are marked "not used yet": **Light cues**, **Light faders** and **Schedule**. Crew also don't yet get controls in the in-world HUD: what a permission allows is enforced by Virvi, but the Decentraland HUD doesn't show booking crew its tools.

## API summary

Dashboard-session endpoints (owners and admins only for venue management):

- `GET /api/scenes/:sceneId/venue` — load the scene's venue, every live place, default preset, renter-changeable candidates, and upcoming bookings
- `POST /api/venues` — turn a scene into a venue (`sceneId`, `name`, `slug`, `description`, `timezone`, `rules`, `rentableElementIds`, `isListed`)
- `PATCH /api/venues/:venueId` — update venue settings, renter-changeable items, or listing state (`isListed: true` requires at least one live place)
- `GET /api/public/venues` — public list of listed Virvi City venues with their live places, visit links, and anonymized upcoming slots
- `GET /api/public/venues/by-slug/:slug` — one listed venue by its link name, as the booking page loads it

Booking crew (the host, or crew with the Manage crew permission):

- `GET /api/venues/bookings/:bookingId/grants` — the booking's crew
- `POST /api/venues/bookings/:bookingId/grants` — add crew (`walletAddress`, `role`, optional `scopes`)
- `PATCH /api/venues/grants/:grantId` — change a crew member's `role` or `scopes`
- `DELETE /api/venues/grants/:grantId` — remove a crew member
