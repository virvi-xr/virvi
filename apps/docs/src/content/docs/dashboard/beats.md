---
title: BEATs
description: Give the people at your event a free token that shows they were there.
---

A **BEAT** is a free token that shows a visitor was at your event. Visitors who stay in your scene long enough, and who choose to claim one, get it in their wallet. They never sign or pay anything. You pay a small fee per event.

**Words used here:**
- **Wallet:** a visitor's account on the blockchain, with an address starting `0x`. Visitors sign in to Decentraland with one.
- **Polygon:** the blockchain BEATs live on. A record of every BEAT sent is kept there in public, for good.
- **Send (mint):** create a BEAT and put it in a visitor's wallet. The page calls a BEAT that has arrived **Delivered**.

BEATs are being tested on Polygon Amoy, Polygon's practice network, and only Virvi admins can create them for now. Test BEATs are free, and show the badge **Test BEAT (practice network)**. A host who can't create BEATs yet sees "Only Virvi can create BEATs for now. Contact us to try one:" with our support address.

## What a BEAT proves

A BEAT shows that **a wallet that signed in from the scene and stayed connected for the minimum time** claimed it. It doesn't prove that a real, single person was there: someone can make many wallets, and Decentraland can't tell Virvi for certain where an avatar really is.

To make faking it harder, Virvi:
- counts time only while the visitor's scene is connected to Virvi's live room for that scene, not just while their wallet checks in;
- needs the wallet to have a Decentraland profile (an avatar);
- allows only a few claims per network (currently 3) for each BEAT (a network is one internet address, or one block of addresses for IPv6);
- allows at most 10 new wallets (ones Virvi first saw in the last day) per network per hour to track or claim BEATs;
- lets you check claims before they are sent, and remove any you don't recognise (see [Checking claims before they are sent](#checking-claims-before-they-are-sent)).

If your BEAT gives people something valuable (a whitelist place, a prize), check the claims before you send them.

## Creating a BEAT

1. In the dashboard, go to **BEATs** and choose **New BEAT**, or open a scene and choose **New BEAT** there.
2. Fill in:
   - **Name** (up to 60 characters) and **Description** (up to 500 characters). The description is public once the BEAT starts and stays with the token, so don't put anyone's personal details in it.
   - **Artwork:** "Square, at least 512 × 512". Choose **Pick image** to pick one from your media library.
   - **Starts** and **Ends:** the event's time. It must start in the future and can run for up to 31 days.
   - **Minimum minutes present:** how long a visitor must be in the scene to claim. The default is 5 minutes; the most is 120. "0 means anyone who agrees can claim once it starts."
   - **Scenes:** where the event happens. You need to be able to run events in each one. A scene can have one BEAT at a time.
   - **Where is it?:** **In my Virvi scenes** (the default: the token names your scene, with its World name or coordinates), **Online, on another platform** (a **Platform name** and an **Event link**), or **In person** (a **Venue name**, **City or region**, **Country**, and optionally a **Street address** and a **Map link**). Links must start with `https://` or `http://`. For an in-person event you also set a venue pin (see [In person, with the Virvi app](#in-person-with-the-virvi-app)). For an online event the form says: "People claim this BEAT in your Virvi scene, or in an AR space with the Virvi app."
   - **Supply cap:** from 1 to 5,000, 100 by default. "The most BEATs that can be claimed. You pay for this many up front. You can raise it later, never lower it."
   - **Tradeable:** "Holders can send it to other wallets. You can't change this once the BEAT starts."
   - **Wallet required to claim:** visitors need a wallet to claim. Without it, someone using the Virvi app with only a Virvi account can claim, and the BEAT waits until they link a wallet ("Waiting for a wallet"); it then goes to the first wallet they link. It's on by default for a tradeable BEAT, so throwaway accounts can't collect ones with resale value, and you can change it until the event starts.
   - **Where can people claim it?** In its Decentraland scenes, in Hyperfy worlds showing its scenes, in Resonite worlds showing its scenes, in the Virvi app (AR spaces and a printed ARC), scanned at the door, or with a code shown at the door. All are ticked to start with; untick the ways you don't want, keeping at least one. A claim any other way is refused ("This BEAT can't be claimed here"), and the BEAT doesn't appear in places it can't be claimed. You can't change this once the BEAT starts.
   - **Check claims before they are sent:** "Claims wait for you to press Send on this page, so you can remove any you don't recognise first. If you don't, they're sent anyway 24 hours after the end."
   - **Claim automatically:** on by default. "Visitors who agree to tracking get the BEAT sent once they've been here long enough. Turn off to make them press Claim." You can change it until the BEAT starts.
3. Choose **Review**. The review step sums up what is fixed once the BEAT starts (for example "Supply cap 500 · Tradeable: No · 3 scenes · Starts …"), then shows the price. Pay with **Pay with card**, or **Use credit** if your Virvi credit covers it. When it doesn't, the page says how much credit you have. A test BEAT has **Create test BEAT** instead.

A BEAT you haven't paid for shows as **Draft**, with a **Pay** button.

## The price

The price covers your supply cap, and you see it before you pay. It's $5.00 for "Up to 100 BEATs", plus $0.02 for each one over 100 (for example "400 more BEATs"). A cap of 500 costs $13.00. Raising the cap shows as "Raise from 100 to 200 BEATs".

Card payments start at $0.50, so a small raise by card is refused with how many more BEATs to add; Virvi credit pays any amount.

**Unclaimed BEATs aren't refunded.** You pay for the cap up front, whether or not everyone claims.

### Back from Stripe

- "Payment received. Confirming it…" while Stripe tells Virvi, then "Payment received."
- "Payment cancelled. You haven't been charged. Choose Pay to try again."
- After 5 minutes without a confirmation: "Stripe hasn't confirmed your payment yet. This can take a few minutes. If it is still waiting after 10 minutes, contact support@virvi.io and quote this BEAT's name. Don't pay again."

## Statuses

- **Draft:** "Created, not paid for yet. Choose Pay when you're ready."
- **Paid:** "Paid, waiting for its start."
- **Live:** "Running now."
- **Ended:** "Over. Visitors who stayed long enough can still claim for 24 hours."
- **Cancelled:** "Cancelled and refunded."

## After paying

- **Edit:** before the event starts you can change the name, description, artwork, times, scenes, place, minimum time, Tradeable, **Wallet required to claim**, **Where can people claim it?** and **Check claims before they are sent**. The supply can't be changed after paying: "To allow more BEATs, use Raise cap."
- **Raise cap:** at any time before the event ends. You pay the difference. The cap can't be lowered.
- **Cancel:** before the event starts. You get a full refund, and the page says "Cancelled. Your refund is on its way: to your card (it can take a few days), or straight back to your Virvi credit if you paid with credit." Cancelling deletes what visitors' tracking stored. A draft can be deleted (**Cancel**, "Delete this draft?") at any time.
- **End early:** once the event has started it can't be cancelled, but you can end it now. Claims already made are still sent. The token keeps the time you scheduled as its end and adds the time it really ended.
- **Send claimed BEATs** and **Remove:** see [Checking claims before they are sent](#checking-claims-before-they-are-sent).
- **Change image:** if Virvi can't use your image for the token, the page says "We couldn't use this BEAT's image for the token: it may have been deleted, or it can't be read. Pick another image with Change image. Nothing is sent until it works." This is the only change allowed after the start.

## Locked once it starts

When the event starts, the BEAT goes on Polygon and "its name, description, Tradeable setting, location and times are locked: they're part of the token now." Neither you nor Virvi's dashboard can change them after that. (They're served by Virvi, not stored on the blockchain; see [The BEAT contract](#the-beat-contract).)

Your artwork is copied when you pay, and again if you change it, as a WebP image of at most 1024 × 1024. Deleting the original from your media library doesn't affect it, and while a BEAT is paid for or running its artwork can't be deleted from the library: "This image is the artwork of a BEAT that is paid for or running, so it can't be deleted until that BEAT has ended."


Visitors signed in to virvi.io with the same account also get a notice in the dashboard's bell when their BEAT arrives, with a link to their wallet's page. They can turn these off in **Settings → Notifications**, and **Delete my data** removes them.

## What the token shows

Wallets and marketplaces show each BEAT's name, artwork and description, and these details:
- **Starts** and **Ends** (and **Ended early** when you ended it early);
- **Tradeable** (Yes or No) and **Transfers** ("Transferable", or "Non-transferable (soulbound)");
- **Location type** ("Virtual" for scene and online events, "In person") and **Location** (the place's short label);
- **Supply**, **Minimum minutes** and **Network**.

The description gets a "Where:" line with the place, and a BEAT that isn't tradeable ends with "This BEAT can't be sold or transferred. It stays in the wallet it was sent to." Marketplaces may still show a Sell button for it; selling or sending it fails.

## What visitors see and agree to

Visitors in your scene see your BEAT on a card from 30 minutes before it starts. The card says "Stay for 5 minutes to earn the BEAT." (or "Be there to earn the BEAT." for 0 minutes), and before the start "It starts at 6:00 PM UTC, and your time counts once it starts." Times on the card are in UTC. A test BEAT adds "This is a practice BEAT."

Only visitors signed in with a verified wallet can take part. A visitor without one is told once: "Sign in to Decentraland with a wallet to earn this BEAT. Guests can't."

When a visitor presses **Track my attendance**, before anything is stored, they see this and choose **I agree** or **Cancel**:

> To track your attendance for the {name} BEAT, Virvi stores your wallet address, your display name and how long you're here. The scene checks in every 30 seconds while you're in it. The hosts of this event will see your name, wallet and time. If you claim, your wallet, this BEAT and the time it was sent are recorded on Polygon, a public blockchain: anyone can see that record, and nobody can delete it. You can stop tracking at any time before you claim, which deletes what was stored.

`{name}` is your BEAT's name. Nothing is stored for visitors who don't agree. With **Claim automatically** on, the text also says "Agreeing also claims this BEAT to your wallet once you've been here long enough." after the sentence about hosts.

**Your scene needs `@virvixr/dcl` 2.17.0 or later** to track BEATs, because it shows the text above. In a scene built with an older version, every **Track my attendance** is refused: visitors see "This BEAT's terms have changed. Reload the scene and try again." (newer scenes say "This scene needs an update before you can claim. Ask the host to update it."). Reloading doesn't help. Update the package and redeploy the scene before your BEAT's card appears. Scenes Virvi deploys for you get the new version when they're redeployed.

Time only counts while the event runs ("Time counts while the event is running."), and time in all of the BEAT's scenes adds up. With **Claim automatically** on, the card adds "It's claimed for you once you've been here long enough.", and the claim happens on its own as soon as the visitor reaches the minimum (while the supply lasts); the card then says "Your BEAT is on its way." before what follows a claim below. Visitors in scenes built with `@virvixr/dcl` older than 2.21.0 agreed to the text without that sentence, so they still press Claim. Otherwise, once a visitor reaches the minimum, the card says "You've been here long enough. Claim your BEAT before {date and time}." and offers **Claim your BEAT** until 24 hours after the event ends. **Stop tracking** stays on the card until they claim, including when the BEAT is sold out or over; then the card also says "Your wallet and name are still saved for this BEAT. Stop tracking to delete them."

After a claim the card says one of:
- "Sending your BEAT. This usually takes a few minutes, and you can leave the scene."
- When you check claims first: "The host checks claims before they're sent. Your BEAT is sent once they do, by {date and time} at the latest. You can leave the scene."
- "Your {name} BEAT is in your wallet", with **See it on Polygonscan**.
- "We couldn't send your BEAT yet. We'll keep trying, so check back later."
- When it will never work (for example a wallet that can't accept BEATs): "We couldn't send this BEAT to your wallet, and we've stopped trying. Please ask the event host for help."
- When you removed the claim: "The event host removed your claim, so this BEAT won't be sent to you. Ask the host if you think this is a mistake."

## What you see

Open the BEAT in the dashboard to see **When**, **Claiming** ("Visitors can claim until …"), **Minimum time in scene**, **Where**, **Scenes**, **Tradeable**, **Check claims first** and **Claim automatically**, and the counts: **Claimed (waiting to send)**, **Waiting for a wallet**, **Sending**, **Delivered**, **Failed** and **Cap**, with "N of M used" (claims waiting for a wallet count as used). "Failed claims are retried automatically. A wallet that can't accept BEATs stays failed."

The list is headed "Attendees (N): X claimed, Y still attending", with "Y waiting for a wallet" added when claims are waiting. It shows each visitor's display name, wallet and status (**Attending**, **Claimed**, **Waiting for your Send**, **Waiting for a wallet**, **Sending**, **Delivered**, **Failed** or **Removed by you**), with a **View** link to the record on Polygonscan, Polygon's public explorer, once it's delivered. A BEAT that Virvi sent again to a visitor's new wallet, because their old one was lost or stolen, is marked **Reissued**, with a **Reissue** link. **Copy wallets that claimed** copies the wallet of everyone who claimed, one per line; visitors still attending aren't included.

You and anyone who can run events in one of the BEAT's scenes can see this. Visitors' wallets show here even when the scene's wallet visibility (for analytics) is off, because they agreed to it for the BEAT.

## In person, with the Virvi app

Visitors can also earn a BEAT with the **Virvi app** on an iPhone. They sign in with their Virvi account (the website's sign-in, which includes Sign in with Apple) and earn it in one of two ways:
- **In an AR space:** by time present while the space is shown.
- **In person:** by scanning your event's printed ARC (Augmented Reality Code) near the venue.

Each visitor gets one claim per BEAT. If they have several wallets, they choose one for each BEAT. Minutes from Decentraland and from AR spaces add up toward the same claim.

**Setting up an in-person BEAT:**
- **Venue pin:** the point visitors must be near. Choose **Suggest from address** to place it from your street address ("Suggested from the address. Drag it to the entrance if it's off."), or drop it yourself ("Couldn't find that address on the map. Drop the pin yourself."). The **radius** is how close visitors must be: from 50 to 1000 metres, 150 by default. The pin is optional: with no pin, anyone who has the ARC can check in from anywhere, so add one if the BEAT is only for people at the venue.
- **Event ARC:** download it black on white or white on black. The page says: "Print this ARC and put it up at {venue}. Visitors scan it with the Virvi app to earn this BEAT."
- **Waiting for a wallet:** the BEAT's page shows how many claims are waiting for a wallet (see below).

**Location.** The app reads a visitor's location only twice: when they check in to an in-person BEAT and when they claim it. It is compared with your venue pin and is not stored. A visitor outside the pin sees "You need to be at {venue} to check in." or "Come back to {venue} to claim this BEAT."; if the phone can't find its position well enough they're asked to step outside or near a window and try again.

**No wallet yet.** A visitor with no wallet can still claim. Their BEAT is saved, holds one of your limited copies, and is sent when they link a wallet (and sent again if the first try failed, when they link it again or open their collection). A saved BEAT stays until it's sent, you remove it, or the visitor deletes their data or their account, and the clean-up of data from visitors who never claimed doesn't touch it. You can remove a waiting claim with **Remove** at any time, whether or not you check claims first; its copy goes back into the supply.

**One claim per install.** The app proves it is the genuine Virvi app with Apple's App Attest, which stores a key made for that install (not an Apple ID or a device identifier). Each install can claim a BEAT once, and a BEAT already sent keeps that key's id next to its public wallet so the same install can't claim it again.

**Quest headsets.** A visitor signs a headset in by entering its code at virvi.io/pair or in the Virvi app on their phone. On a Quest they can earn BEATs in AR spaces. In-person BEATs are phone-only.

## Checking claims before they are sent

With **Check claims before they are sent** on, claims wait for you. Once the BEAT has started the page says how many are "waiting for your Send". Remove any you don't recognise with **Remove** (that wallet can't claim this BEAT again, and the BEAT goes back into the supply), then press **Send claimed BEATs**. A Send covers the claims made so far; later claims wait for another Send. Claims you don't send go out anyway 24 hours after the end.

## The BEAT contract

Every BEAT is made by one public Virvi contract on Polygon: a program on the blockchain that anyone can read. Its address is on the [Transparency page](/transparency/).

**What it does:**
- It sends each BEAT to a wallet **only once, ever**. Sending the same list again is safe: Virvi never sends anyone a second one. (If your BEAT is tradeable, a holder can still pass theirs to a wallet that already has one.)
- A BEAT that isn't tradeable can't be moved to another wallet by anyone.
- Only the holder can burn (destroy) their own BEAT.
- A BEAT can be closed by Virvi, after which no more of it can be minted. BEATs already in wallets stay where they are.

**What Virvi's admin can do:** on Polygon the admin is a Safe multisig: two of its three signers must approve every change.
- Change the web address where every BEAT's name and image are looked up, including BEATs already given out. Names and images aren't stored on the blockchain, so how a BEAT looks can change. Who owns it can't.
- Add or remove the wallets that can create and send BEATs.
- Send a BEAT again to a new wallet when a visitor's old one was lost or stolen (a reissue). The old copy stays in the old wallet but can never move again.
- Hand the admin role to another wallet. This takes two steps, with a wait (one day now) between them.

**What nobody can do:**
- Nobody but the holder, not Virvi and not you, can move, burn or take back a BEAT that's in someone's wallet.
- The contract can't be paused, upgraded or deleted, and it can't be paid or pay anyone out: sending POL to it fails.

The contract has been checked with an automatic tool, but no independent auditor has reviewed it.

## A lost or stolen wallet

A visitor whose wallet was lost or stolen can ask Virvi to move their BEATs to a new wallet, in **Settings**, under **Move my BEATs to a new wallet**. They must sign in with their new wallet or their email (not the old wallet), the new wallet must already be linked to their account, and a BEAT can only be moved after its event has ended. A person at Virvi checks every request. Approving blocks the old wallet from Virvi and removes the account's API keys and paired devices. The move is recorded on Polygon in public. While a request is open, deleting their data or their account is refused from a session signed in with the old wallet, or from an API key: "You can't do this while signed in this way. Sign in another way, with your new wallet or your email, and try again."

## Deleting data

A visitor who deletes their Virvi data, or their account, loses everything stored for BEATs they haven't been sent yet. A BEAT that has already been sent stays in their wallet: the blockchain is public and can't be changed, so the token and its wallet stay visible to anyone. Virvi removes the link to their Virvi account, their display name and how long they were there. Their wallet address stays in your list and on Polygon, because it's on the public blockchain.

Data of visitors who tracked but never claimed is deleted 30 days after the BEAT ends. See [Privacy](/docs/privacy/).

## If Virvi goes down during your event

Virvi counts a visitor's time only while its own servers can see their scene connected. That's what stops bots from claiming BEATs by sending fake check-ins, and it means nothing can be counted while Virvi is down. Decentraland scenes also have nowhere to keep a tally that survives the scene reloading, so the scene can't save its own count and send it later. Even if it could, Virvi would have to take the scene's word for it, which is exactly what it refuses to do.

What Virvi does instead:

- **It records every interruption.** Virvi's servers watch each BEAT that's on every 30 seconds. Any stretch of more than 2 minutes when none was watching is recorded, and the BEAT's page shows a notice with each one: when it started and ended, and how long it lasted. Nothing is hidden: if there's no notice, attendance was tracked the whole time.
- **It carries the time across for people who stayed.** A visitor who checked in within 2 minutes of an interruption starting, and whose scene reconnected within 2 minutes of it ending, gets the whole stretch counted. The attendee list shows how much, under their name ("10 min carried across a Virvi outage").
- **Everyone else gets what was seen.** A visitor who left, or reconnected later, gets only the time Virvi saw. If the minimum time matters, check the list against the interruptions.
- **It's in your export.** [Export your data](/docs/dashboard/export-your-data/) includes each BEAT's interruptions (`tracking-gaps.csv`) and each attendee's carried time (`secondsBridged` in `attendance.csv`).

For an in-person event, [scanning at the door](#scanning-attendees-at-the-door) or [showing a claim code](#showing-a-claim-code-at-the-door) doesn't depend on time in a scene: once Virvi is back, anyone you couldn't count can still claim that way while the claim window is open.

### Minting independently from your own contract

If your BEAT uses your own smart contract (a Virvi-branded BEAT contract or an imported ERC-1155 / ERC-721 contract), you don't need Virvi online to send tokens to eligible attendees:

1. **Keep a verified export.** Download `virvi-export.zip` from **Settings → Export your data**. It includes `beat-contracts.json`, `beats.json`, and each BEAT's `attendance.csv`, all protected by a SHA-256 `manifest.json`.
2. **Preview transactions and fees offline.** Run `tools/virvi-mint/virvi-mint.mjs preview <export.zip> "<beat>" --rpc <your-rpc> --from <your-wallet>` against any independent Polygon, Base, or Polygon Amoy RPC. It verifies the export checksums, checks on-chain state to skip anyone already minted, and prints the exact transaction plan and worst-case gas fees (with optional `--out-plan` for Safe multisig execution).
3. **Mint with your organizer wallet.** Run `mint ... --execute` with `VIRVI_MINT_KEY` or a `chmod 600` `--key-file` (passing `--auto-grant-minter` if your admin wallet needs `MINTER_ROLE` on your branded contract first). Every confirmed transaction is written atomically to a local receipt JSON so re-running never double-mints.
4. **Reconcile when Virvi recovers.** Open the BEAT's page in the dashboard, choose **Reconcile mints**, and upload the receipt JSON (or paste the transaction hashes, or scan the contract state directly). Virvi verifies every transaction on-chain before marking those claims **Delivered**.

## Scanning attendees at the door

For an in-person event, your team can hand out the BEAT at the door by scanning each attendee's wallet.

1. On the BEAT's page (once it's paid), choose **Scan attendees at the door**. It works best on a phone.
2. Choose **Start the camera** and allow the camera.
3. Ask each attendee to show their wallet's QR code (most wallet apps show it under **Receive**), or, if they have no wallet, their **BEAT pass**: on virvi.io, **BEATs → Show my BEAT pass**. Hold it in front of the camera. A pass claims for their Virvi account: the BEAT goes to their first linked wallet, or waits until they link one (unless the BEAT requires a wallet). A pass changes every minute, so an old screenshot shows **Pass expired**.
4. The page shows **Claimed** in green, or why not: **Already claimed**, **Sold out**, **Not open yet** or **Claims are closed**. With no camera, type the address or their .eth name in the box below it: Virvi looks the name up and the result shows the name and its wallet.

- **In the Virvi iPhone app:** BEATs you can scan for show under **Hosting** on the BEATs tab, from a day before they start. Open one and choose **Scan attendees**. A scanned code claims at once, as on the website; a typed address or .eth name shows the wallet first, and claims when you tap **Claim**.
- **Who can scan:** you, and anyone who can run events in the BEAT's scenes (a co-host or an editor), so several people can scan at once. Each claim records who scanned it, and the attendee list shows "Scanned at the door by …".
- **The rules:** the scan is the proof that someone was there, so there's no minimum time and no Decentraland profile check. The claim window, the supply and one BEAT per wallet still apply, and claims you've chosen to check before sending wait for you as usual.
- **Weak signal:** if a scan can't reach Virvi, the page says **No connection** and keeps the code: choose **Retry** when you have signal. Nothing is claimed until it shows **Claimed**.
- **Privacy:** see [BEATs scanned at the door](/docs/privacy/#beats-scanned-at-the-door).

## Showing a claim code at the door

The other way round: attendees scan a code you show, on a phone or a screen at the door.

1. On the BEAT's page, choose **show a claim code**. Leave it open on a screen people can reach.
2. Each attendee points their phone's camera at it. It opens virvi.io/claim, where they sign in with a wallet or a Virvi account, agree, and choose **Claim**.

- **The code changes every 30 seconds**, and an old one stops working about a minute later, so a photo shared online is no use. Someone who scanned in time gets 15 minutes to sign in and claim.
- **No wallet?** An attendee with a Virvi account (a confirmed email, or Google or Discord) can still claim. Their BEAT waits for the first wallet they link, unless you turned on **Wallet required to claim**.
- **The rules:** as for scanning: no minimum time or profile check, while the claim window, the supply and one BEAT per person and per wallet apply.

## In Hyperfy

A Hyperfy world that shows one of the BEAT's scenes with the Virvi app (1.4.0 or later) hands out the BEAT too, while the event runs and **In Hyperfy worlds showing its scenes** is ticked. Nothing to set up: Virvi-hosted worlds get the new app when you redeploy them, and for your own world, download the app again from **Connect your own Hyperfy world**.

1. Each visitor sees a card at the bottom left: "Earn the {name} BEAT", and "Stay about N more minutes to earn it." for your **Minimum minutes present**.
2. Once they've been in the world that long, the card shows a code that changes every 30 seconds: "Scan the code with your phone, or claim it on virvi.io." **Claim on virvi.io** opens the claim page in a new tab.
3. They sign in with a wallet or a Virvi account, agree, and choose **Claim**, as with a code at the door.

- **Why a code:** a Hyperfy world runs on its owner's server, so Virvi can't check who was in it. The world's app counts each visitor's time and shows them the code; the visitor proves who they are by signing in on virvi.io. As with a door code, an old code stops working about a minute after it changes. Time in a Hyperfy world doesn't add to time in Decentraland.
- **Hide** puts the card away until another BEAT comes.
- **No wallet?** As for a code at the door: it waits for the first wallet they link, unless you turned on **Wallet required to claim**.

