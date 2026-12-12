---
title: The HUD opens but I can't edit
description: Why the Virvi HUD in a Decentraland scene shows "Editing is off", what each message needs from you, and how to allow editing from a local preview.
---

If you open the Virvi HUD in your own scene and can't edit, the HUD now says so, says why and gives the next step. This page explains each case.

The usual cause is a scene whose code passes a hard-coded `sceneId` to `createVirvi`. That shows the Virvi scene's content anywhere, but Virvi can only let you edit when it knows which scene belongs to the place you are standing in. Where it doesn't, you get a panel instead of the edit tabs. Stats and Alerts stay.

## What you see, and what it needs

| Heading in the HUD | What it means | What it needs |
|---|---|---|
| **Editing is off in this preview**, with **Allow editing** | You are signed in with your wallet in a local preview (`npm start` or Creator Hub's Preview). Virvi can't tell it's your scene. | Press **Allow editing** and approve the preview on your dashboard. See [Editing from a local preview](#editing-from-a-local-preview). |
| **Editing is off in this preview**, with no button | You are in a local preview as a guest, not signed in to Decentraland with a wallet. | Sign in to Decentraland with your wallet, then open the preview again. The panel says: "Sign in to Decentraland with your wallet to edit here." |
| **Waiting for your approval** | You pressed **Allow editing** and a page opened on your dashboard. | Approve it there. The HUD picks the approval up by itself. If you closed the page, press **Open the page again**. |
| **Editing is off here** | The scene is deployed and you are its host, co-host or editor, but the place you are in isn't linked to it in Virvi. The panel gives the reason: the place isn't linked, it's linked to a different Virvi scene, this isn't the version Virvi last saw published there, the scene was deleted, or Decentraland's servers aren't answering. | Open the **Sync & Worlds** page of your dashboard, link the World or parcels to this scene, and come back. For "this isn't the version Virvi last saw", publish again from Virvi or redeploy. For "Decentraland's servers aren't answering", press **Check again**. For a deleted scene, restore it from your dashboard. |

A scene that isn't linked to a place at all also shows a **Finish setup** card on its page in the dashboard, with the two steps and a snippet to copy.

## The fix that lasts: link the place and leave out `sceneId`

For a deployed scene, the way to edit in-world is:

1. Link the scene to its World or parcels on the **Sync & Worlds** page of your dashboard.
2. In the scene's code, call `createVirvi()` with no `sceneId`.

```typescript
import { createVirvi } from '@virvixr/dcl'

export async function main() {
  await createVirvi()
}
```

An agent or the MCP server can set a scene up, but it can't link the place: that is done on the Sync & Worlds page. If an agent wrote a `sceneId` into your scene code, remove it once the place is linked. See [Configuration](/docs/sdk/decentraland/install/#configuration).

## Editing from a local preview

In a local preview there is no deployed place to link, so Virvi asks you to approve the preview instead.

1. In the HUD, press **Allow editing**. A page opens on your dashboard at `virvi.io/pair/preview/<code>`.
2. Sign in if you aren't already. The page shows the scene, the wallet and the project folder name your preview reports (shown as "reported by your preview": Virvi doesn't trust it). Press **Allow**.
3. Go back to Decentraland. The HUD signs in again by itself and editing is on.

Turn an approval off at any time on the **Sync & Worlds** page, under **Preview editing**.

### Limits of an approved preview

- **It lasts 24 hours,** or until you turn it off. Then the HUD goes back to **Editing is off in this preview**.
- **It ends if the account that approved it loses edit access to the scene.**
- **It is tied to one project folder on one computer and one wallet.** If you move or rename the folder, or preview from another computer or wallet, approve again.
- **The wallet must be linked to your Virvi account.** If it isn't, the approval page says so and offers to link it in Settings. Nothing is linked from a click alone: the wallet signs.
- **Your account must be able to edit the scene** (host, co-host or editor). The approval page tells you if it can't.
- **It opens editing the scene only:** layout, library, streams, showings and Open Mic. It can't manage roles, transfer the host, change presets or upload files. Do those on the dashboard.
- **Raffles and cards:** you can't enter raffles while it is on, and BEAT and giveaway cards don't appear. Test those in a deployed scene.

### A known limit

In a local preview, your project's own tooling is the realm. A project that fakes another project's folder identity could reuse an approval you gave to the real one on the same wallet, for the rest of its 24 hours. Running a hostile project's tooling already gives it far more than that, so this is accepted. Only approve previews of projects you trust, and turn an approval off when you're done.

## Visitors no longer see the HUD (package 2.26.0)

Since `@virvixr/dcl` 2.26.0, a visitor with no role on the scene no longer sees the Virvi HUD in scenes that pass `sceneId`. They see the content, raffles, BEAT and giveaway cards as before, and no HUD, which is how scenes that call `createVirvi()` without `sceneId` already behave. Older versions of the package keep their old behaviour until you update and redeploy. See the [changelog](/docs/sdk/decentraland/changelog/).
