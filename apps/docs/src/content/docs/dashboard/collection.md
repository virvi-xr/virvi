---
title: Collection
description: See the Decentraland wearables, emotes, names and land your linked wallets hold, and who gifted you what.
---

**Collection** (under Tools) lists what your linked wallets hold in Decentraland:

- **Wearables:** with their slot and rarity.
- **Emotes.**
- **Names:** your `.dcl.eth` names.
- **Land:** parcels and estates.

It covers items on both Ethereum and Polygon. Each one links to its page on the Decentraland Marketplace.

## Gifts and who sent them

For Polygon wearables and emotes, Virvi checks Decentraland's transfer and mint history to tell **gifts** apart from:

- items you minted yourself;
- marketplace purchases (primary or secondary sales); and
- items moved between your own linked wallets.

Each gifted item shows **who sent it** and **when**:

- their Decentraland profile name (claimed NAME or display name);
- their Virvi display name too, if the sender also has a Virvi account; or
- their shortened wallet address when they have no profile name.

## Using it

- **Filter by kind:** Everything, Wearables, Emotes, Names or Land. Each filter shows how many you have.
- **Gifts only:** narrow the list to items someone else gave you.
- **Group by sender:** view all gifts grouped by who sent them ("From Sam · 3 gifts"), most gifts first.
- **Search** by item name or sender name.
- **Pick one wallet** when more than one is linked.
- **Order:** the rarest items come first.

Only wallets you've linked and confirmed in **Settings** count. The page shows your own wallets only, and nobody else can see it.

## Where the data comes from

Virvi reads the Decentraland Marketplace API for each linked wallet, the Decentraland Polygon collections subgraph for gift transfer/mint history, and Decentraland Catalyst profiles for sender names. Results are cached for 5 minutes (15 minutes for sender profiles), so something you just received may take a few minutes to show. If the Marketplace doesn't answer for a wallet, or if transfer history is temporarily slow or down, the page tells you plainly and still shows the rest. It lists up to 2,000 items per wallet, newest first, and says so when a wallet holds more.
