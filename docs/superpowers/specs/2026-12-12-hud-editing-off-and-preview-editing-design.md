# Editing is off here: clear guidance, and editing from local preview

Date: 12 December 2026. Status: approved 12 December; built on `feat/hud-editing-off`.

Corrections made while building: the dashboard has no "Publish tab" (locations are linked on Sync & Worlds, and the text below now says so); the client exposes the status as `editingStatus`; a guest at a deployed place also gets no HUD.

## Why

A scene owner opened the Virvi HUD in their own Decentraland scene (Heliovora, in local preview) and could not
edit. The Layout tab sat on "Loading…" for ever, and the other tabs said "Only the host, co-hosts and editors
can…", which reads as "you have no role" to someone who owns the scene. Finding the real cause took reading
production logs.

The cause was ordinary: the scene passed its `sceneId` to `createVirvi`, and the place it was running in had no
Virvi setup, so the server gave the session a visitor pass. In local preview there is no way to get anything
else today.

Two things are wrong:

1. Nothing tells the person what state they are in or what to do about it.
2. Owners cannot edit while building in local preview, which is when they most want to.

## Goals

- In any session where the HUD shows but editing is off, the HUD says so, says why, and gives the next step.
  No tab ever sits on "Loading…".
- An owner can allow editing from their local preview with one approval in the dashboard, limited to one scene
  and one day, and can take it back.
- The dashboard, the MCP server and the docs give the same instructions, so a person or an agent setting Virvi
  up is steered away from this state in the first place.

## Not goals

- Changing who may edit a deployed scene, or how a location is set up.
- Editing in preview without an approval.
- A HUD for visitors: wallets with no role get no Virvi UI, on either path (see "Who sees the HUD").
- Fixing Heliovora or The Silt themselves. Those are separate scene changes.

## What would make this a failure

- Any path where code running in a local preview gets edit rights over a scene without a person having pressed
  Approve in the dashboard for that scene.
- Wording that still makes an owner think they lack a role.
- An approval that outlives its day, or survives the person losing edit access to the scene.

## How it works today

- `packages/adapter-dcl/src/index.ts`, the `if (config?.sceneId)` branch (about line 240): connects, shows the
  HUD with every tab, wires only the Stats action, logs "not set up at this location, so it shows content
  only", and files one warning in Alerts. `layout_refresh` has no handler here, so Layout never leaves
  "Loading…" (`DclHUDRenderer.tsx`, `SceneLayoutPanel`).
- `apps/server/src/routes/auth.ts`, `POST /api/auth/platform`: verifies Decentraland's signed fetch, then
  `bindSceneRequest` (`apps/server/src/auth/scene-binding.ts`) decides the binding. Only official realms bind.
  `localPreview` is true only outside cloud mode, so production always answers a localhost realm with a
  visitor pass (`sceneId: null`).
- A per-wallet preview location (`preview:<wallet>:<place>`) exists for self-hosted installs. It stays as it
  is and stays off in cloud mode: its key is the wallet and the parcel only, so any scene run locally at that
  parcel would inherit the rights.
- Pairing with a dashboard approval already exists for Second Life (`routes/second-life.ts`,
  `/pair/sl/<code>`), Hyperfy and headsets. The new flow copies its shape.

## Approaches considered

1. **Approve the preview from the dashboard (chosen).** The HUD in preview offers "Allow editing"; the
   dashboard asks the signed-in owner to approve this preview for this scene for 24 hours. Explicit, narrow,
   revocable. Costs a click a day and a package release.
2. **Turn on the existing per-wallet preview setup in production.** Least work, but the weak key above makes
   it unsafe without a redesign.
3. **Preview stays read-only and the HUD says so.** Safest and cheapest, but owners keep losing the
   edit-while-building loop.

The owner picked 1. Approach 3's wording is still needed, as the state before approval.

## Design

### 1. The HUD says when editing is off (package `@virvixr/dcl`)

**Who sees the HUD** (owner's decision). On the `sceneId` path:

- A wallet with a role on the scene, at a location linked to it: the full working HUD, through the same
  connected handler the location-lookup path uses, with the role and edit areas the server gives.
- A wallet with no role, or a guest, at a deployed location: no HUD at all, as on the lookup path. Content,
  raffles, BEAT and giveaway cards and analytics carry on as now. This changes what visitors see in existing
  scenes that pass `sceneId`, once they take the new package; it goes in the changelog.
- Local preview: the HUD always shows for a signed-in wallet, so the owner can ask for approval.
- A wallet with a role, where editing is still off: the panel below.

When editing is off, the HUD shows one panel in place of the edit tabs. Stats and Alerts stay. The server
names the case at sign-in (below), so the HUD does not guess:

| Case | Heading | Body | Button |
|---|---|---|---|
| Local preview, approval possible | Editing is off in this preview | This is a local preview, so Virvi can't tell it's your scene. Allow it from your dashboard to edit here for 24 hours. | Allow editing |
| Local preview, waiting | Waiting for your approval | Approve this preview in the page that just opened. | Open the page again |
| Deployed, location not linked | Editing is off here | This place isn't linked to the scene in Virvi yet. Link it on the dashboard's Sync & Worlds page, then come back. | Open Sync & Worlds |

The deployed case has a line per reason the server can give, each with its own advice: not linked; linked to
a different scene; this deployment isn't the one Virvi recorded (redeploy from Virvi, or publish again);
scene deleted; Decentraland not answering (try again). A guest in preview sees "Sign in to Decentraland with
your wallet to edit here", with no button.

"Allow editing" is offered to every signed-in wallet in preview, not only wallets Virvi already knows can
edit: an owner who signed up by email and never linked the wallet must not hit a dead end. The approval page
deals with a wallet that is not on the account (below).

The one-off Alerts warning and the console line stay, reworded to match. The console line also names the fix
for developers: call `createVirvi()` without `sceneId` once the location is linked.

Once a preview is approved the HUD works as it does for a member, less what a preview pass may not do
(below): no Roles tab and no host transfer.

### 2. Approving a preview (server and dashboard)

New table `preview_approvals`: id, scene id, user id, wallet, preview key, label, role, code hash, code expiry,
approved at, expires at, revoked at, last seen at, created at.

- **Preview key:** a hash of the wallet and the scene entity id Decentraland signed (in preview that is
  derived from the project folder). It ties an approval to one project on one wallet.
- **Label:** the folder name the preview reports, shown as "reported by your preview", never trusted.

Routes (names are the builder's to settle):

- **Start** (signed fetch, localhost realm only): body carries the scene id. Creates a pending row with a
  short code, 10 minute life. Answers the approval URL. Refused for guests. Rate limited.
- **Approval page info** and **Approve** (dashboard session): `virvi.io/pair/preview/<code>`. Shows the scene
  name, the label, the wallet and "24 hours". Approve is allowed only when the signed-in account has edit
  access to the scene (host, co-host or editor) **and** the requesting wallet is one of that account's verified
  wallets. When the wallet is not on the account, the page says so and offers the existing link-a-wallet flow
  (the wallet signs; nothing is linked on a click alone), then returns to the approval. Records the role.
- **Sign-in:** `POST /api/auth/platform` on a localhost realm in cloud mode looks for a live approval matching
  the wallet, the preview key and the scene id in the body. If there is one, and the account still has edit
  access, it answers a scene pass bound to that scene, marked as a preview pass and tied to the approval id.
  Otherwise a visitor pass, as now, plus a small `editing` field saying which of the cases above applies, so
  the HUD does not guess.
- **Every request with a preview pass** checks the approval is still live (not revoked, not expired), the way
  a Hyperfy pass checks its pairing.
- **List and revoke** (dashboard session): the dashboard's Sync & Worlds page shows "Preview editing" with each live
  approval (label, wallet, expires) and Revoke.

**What a preview pass opens** (owner's decision: narrow). Exactly the routes a Hyperfy HUD pass opens today
(the routes with `hyperfy: true`: the scene, layout edits, library, streams, showings, Open Mic) and nothing
else. No role changes, no host transfer, no upload tokens, no hand-off to the dashboard. Every other route
refuses it, by default, as it refuses a Hyperfy pass. The HUD hides what would be refused. The "needs a
redeploy to edit" check does not apply to it.

After approving, the HUD picks the change up by signing in again: on a "Check again" press and on a slow poll
while the waiting panel is open.

### 3. Dashboard: finish setup

A scene with no linked location shows a "Finish setup" card on its page: link a World or parcels on the
Sync & Worlds page, then use `createVirvi()` with no scene id. Copyable snippet. It goes away once a location is
linked. English and Spanish.

### 4. MCP and assistant tools

`create_scene` and `get_scene` add a short `nextSteps` note while the scene has no linked location: link the
location in the dashboard (the tools cannot), and call `createVirvi()` without `sceneId`; passing it shows
content only. `get_scene_publishing` says the same when `destinations` is empty.

### 5. Docs

One troubleshooting entry, "The HUD opens but I can't edit", in English and Spanish, linked from the
Decentraland install page: the three cases, what each needs, and how preview approval works and ends.

## Constraints

- English and Spanish for every dashboard string; the catalogs must stay in parity.
- The in-world HUD has no Spanish catalog for this panel today; English only there unless one exists.
- Every new route goes in the guard lists (`test/helpers/public-routes.ts`, the Hyperfy, AR and trial walks,
  `cross-account-walk.test.ts`) with its reason.
- Activity log: approving, revoking and edits made through a preview pass are recorded with `via` set to
  preview.
- The package change needs an npm release and a changelog entry; older packages keep working and simply keep
  today's behaviour.

## Left to the builder

- Route and column names, the code format (reuse the pairing code helpers), poll interval.
- Whether the preview pass is its own `via` value or a flag on the claims, as long as `authenticate` refuses it
  everywhere a Decentraland HUD pass is refused and checks the approval on every request.
- Panel layout inside the HUD's existing components.

## Preview identity (checked 12 December)

In preview, `@dcl/sdk-commands` makes the scene entity id as `b64-` plus base64 of the project's absolute path,
a hyphen, and the machine's hostname (`logic/project-files.js`, `b64HashingFunction`). So it is the same across
restarts and rebuilds for a project that stays in its folder on one machine, and moving or renaming the folder
needs a new approval. It is also guessable by anyone who knows the path and hostname, which is the known limit
below.

## Known limit

In local preview the project's own tooling is the realm. A project that fakes another project's folder id
could reuse an approval given to the real one on the same wallet, for the rest of its day. Running a hostile
project's tooling already gives it far more than that, so this is accepted, and stated in the docs.
