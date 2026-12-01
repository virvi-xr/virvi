---
title: Discover Events
description: See what's on in other metaverse worlds, from Decentraland's and Second Life's events calendars and any public calendar you add.
---

**Discover**, on the **Events** page, lists upcoming events in other worlds, so you can see what's on around your own.

## Where the events come from

- **Decentraland's events calendar**, always on: every approved event, with its next time for a repeating one.
- **Second Life's events calendar**, always on: the next three days of Second Life's public events list (times are Second Life time, US Pacific, shown in yours). The list doesn't give lengths, so each event counts as an hour. **Go there** opens the region in the Second Life viewer.
- **Calendars you add:** any public iCal (`.ics`) link, such as a VRChat group's calendar or a community calendar. VRChat has no public calendar of its own, so its events come only from group calendars added here. A calendar you add shows only for you. Virvi can share one with everyone.

Virvi checks them every 15 minutes and lists the next 30 days. An event taken down at its source drops off the list. A calendar Virvi can't read keeps its last events and shows "Last sync failed" with the reason.

## Browsing

- **Search** finds events by name or organiser. **Platform** narrows it to one platform (only platforms with something coming up are offered), and **Live now** to what's on right now.
- Each event shows its platform, when it is in your time zone, its organiser, place and how many are going (where the platform says), and the calendar it came from.
- **Go there** opens it: the Decentraland parcel or world, or the event's own link.

## Adding a calendar

1. Under **Calendars**, choose **Add a calendar**.
2. Give it a **Name**, paste the **Calendar link** (one starting with `https://` or `webcal://`), and pick its **Platform**.
3. Choose **Add calendar**. Virvi reads it straight away; if it can't, it says why ("Virvi couldn't read that calendar (HTTP 404)") and nothing is added.

You can add up to 20. **Remove** takes one off. For a repeating event in a calendar, Discover shows its first time.

## What's on: the public board

[virvi.io/whats-on](https://virvi.io/whats-on/) is Discover for everyone, with no account needed. It shows what's on now (most people going first) and the next two weeks, day by day, in the visitor's time zone, with a search and a filter by world.

- **Sources:** only public ones: Decentraland's and Second Life's calendars, and calendars a Virvi admin has shared with everyone. A calendar you add for yourself never shows there.
- **Each event has its own page** (`virvi.io/whats-on/<id>`) with **Go there**, **Add to calendar** (an `.ics` file) and **Share**. Shared links show the event's name, time and poster in chat apps and social posts.
- **Your Virvi events** show there when you turn on **List on What's on** on the event's page. It's off until you do. The board shows the event's name, description, times, where it is and your display name, and appears within a minute.
  - **Where it is and Go there** come from the event's linked scenes: a scene deployed to Decentraland (its parcel or World), or a Hyperfy world Virvi hosts (its address).
  - **A Hyperfy world you run yourself**, or anywhere else: add the address under **Where people go**. Virvi doesn't know a self-run world's address. The address you add also replaces Go there for the other kinds.
  - The page says what's stopping it from showing: no start time, nowhere to go, or the event is over.
  - An event you've also [published to Decentraland](#publishing-your-event-to-decentraland) shows once, as Decentraland's listing, after Decentraland approves it.
- **Reporting a listing:** anyone can choose **Report this listing** on an event's page and pick a reason, with no account needed. Virvi's team reviews each report. A listing that breaks the rules is taken off What's on. If it's one of your own events, your notifications say why; the event itself stays yours and still runs. Contact support if you think it was a mistake.

## Linking your events

- **Create Virvi event from this**, on a Discover event, makes a Virvi event with its name, description and times, already linked to it, and opens it so you can connect scenes, giveaways, presets and showings.
- On any of your events, **Listings elsewhere** shows the listings it's linked to. **Link to an event elsewhere** searches Discover; **Unlink** takes one off.

If a linked listing moves, the event page says so: "It moved on Decentraland: now Sun, Dec 6, 20:00 (was Sat, Dec 5, 20:00). Your event hasn't changed." **Update to match** moves your event (and the presets and showings that follow it) to the new times; **Keep mine** leaves it as it is. A cancelled listing says so too. Virvi never changes your event by itself. You also get a notice in the bell, once per change, unless you turn off **Events elsewhere** in Settings → Notifications.

## Publishing your event to Decentraland

An event can go on Decentraland's own events calendar, under **Publish to Decentraland** on its page.

- **What's listed:** the event's name, description and times, at its scene in Decentraland: the first linked scene's latest deployment, a parcel or a World. The page shows it first, for example "Sat, Dec 5, 20:00 for 2 h, at 52,-20".
- **What stops it:** no linked scene deployed to Decentraland, no start time, an event that has ended, or one longer than 24 hours (Decentraland's limit). The page says which.
- **Sign and publish** asks your wallet to sign. The wallet needs a Decentraland profile (one that has been in Decentraland at least once); if it hasn't, Decentraland refuses and the page says so.
- **Approval:** Decentraland's moderators approve new events. Until they do, the page says "Sent to Decentraland: waiting for its moderators to approve it". Once it's on the calendar, it says "Listed on Decentraland's events calendar." with a link. A rejected event stays waiting here; check your events on Decentraland.

Virvi never holds your wallet's key. Decentraland only takes calls from its own pages, so your browser signs the request and Virvi passes that one request on, with the details from your event. The signature can't be used for anything else.
