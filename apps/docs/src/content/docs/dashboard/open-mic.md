---
title: Open Mic Nights
description: Run recurring or one-off Open Mic nights with self-service performer sign-ups, multi-key private soundchecks, sound/lighting crew comms, and a live countdown timer.
---

**Open Mic** lets any Virvi scene or venue run live open-mic nights without anyone manually swapping RTMP stream keys mid-show. Performers sign themselves up, test audio and video privately on their own dedicated stream key while waiting in the greenroom, talk with stage/sound/lighting crew, and perform against a server-synced countdown timer.

## Schedule an Open Mic

Open your scene in the dashboard, go to **Interactive → Open Mic**, and click **+ Schedule Open Mic**:

- **Recurrence** — run a one-off show or a recurring series (`weekly`, `biweekly`, or `monthly`, automatically generating upcoming occurrences and linked Events).
- **Advance sign-up window** — choose how far ahead sign-ups open (always open, 1 hour, 6 hours, 24 hours, 3 days, or 7 days before start) and whether walk-up sign-ups stay open once the show starts.
- **Set length limits** — set minimum and maximum set lengths (3–60 minutes) and max performer slots. Performers pick their own requested duration up to your max.
- **Stage video screen** — optionally choose a video screen in your scene so cutting a performer live automatically switches the stage screen to their stream.

Copy the shareable **sign-up & backstage link** (`/open-mic/<sessionId>`) from any session card and share it with performers.

## Performer Sign-Up & Private Soundcheck

On `/open-mic/<sessionId>`:

1. Signed-in performers enter their stage name, optional set title, and preferred set length (within your configured min–max range). If the lineup is full, they join the **waitlist** and are automatically promoted if an earlier performer drops their slot.
2. Once the pre-show soundcheck window opens (up to 60 minutes before start, or when crew moves the performer **On Deck**), each performer receives their own dedicated, short-lived **RTMP stream key** and **private soundcheck HLS URL** on their Backstage Pass.
3. Up to 4 simultaneous ingests run per session (1 live on stage + up to 3 soundchecking performers), keeping stream server CPU bounded even for large lineups. Stream keys are never shown on public lineup pages and are revoked automatically when a performer's set finishes.

## Stage Crew Roles, Backstage Comms & Countdown

Venue crew with the **`sound`**, **`vj`**, **`lighting`**, **`cohost`**, or **`host`** role (as well as scene owners and editors) can run the show from the **Stage & Crew Console**:

- **Soundcheck & On-Deck** — monitor live ingest status (`offline`, `testing`, `live`), mark performers **Soundcheck Passed ✓**, reorder the lineup, or skip no-shows.
- **1-Click Stage Cues & Backstage Chat** — send quick visual cues (*Audio looks good*, *Mic is hot / turn down*, *Audio is quiet / turn up*, *You're up next*, *2 minutes left*, *Wrap up*) or direct messages to individual performers or the entire greenroom. Direct messages stay private between crew and that performer.
- **Cut to Stage & Live Countdown** — clicking **Cut to Stage** starts a server-clock-aligned countdown timer visible in both the Crew Console and the performer's Backstage confidence monitor (turning amber at 2:00 remaining and red at 0:30). Crew can extend (`+2m` / `+5m`), pause/resume for technical hiccups, or end the set cleanly.

## Running Open Mic from the In-World HUDs

You can run the entire Open Mic workflow without leaving your virtual world:

- **Decentraland HUD (`Mic` tab & Visitor/Performer Card):**
  - Hosts, co-hosts, and editors get a **Mic** tab in the Virvi HUD to quick-start a 2-hour Open Mic session on the spot, switch session phases (**Soundcheck**, **Go Live**, **End Show**), monitor the live countdown with `+2m`/`+5m`/`Pause`/`Resume`/`End Set`, mark performers **SC OK**, **Cut Live**, reorder or skip lineup slots, and send 1-click crew cues or backstage chat.
  - Visitors and performers in the scene automatically see the collapsible **Open Mic** card on the right side of the screen whenever a session is in soundcheck or live: showing who is on stage with a live countdown, who is up next, an inline **Sign up to perform** form, and a **Backstage & Cues** view to read crew cues, reply to crew, open their private OBS stream key link, or drop their slot.
- **Hyperfy HUD (`Open Mic` panel):**
  - Admins and builders linked to Virvi get an **Open Mic** panel in the top bar with quick-start, session phase controls, live countdown & timer actions, lineup approval/soundcheck/cut-live/reorder/skip controls, 1-click crew cues, and backstage chat via `/virvi <message>` in Hyperfy chat while the Open Mic panel is open.
