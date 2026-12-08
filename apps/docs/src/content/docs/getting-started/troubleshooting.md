---
title: Troubleshooting & FAQ
description: Solutions for common permission, deployment, streaming, HUD, and pairing issues across Virvi.
---

## "You don't have permission to edit this scene"

This error appears when the signed-in account (or in-world wallet) doesn't currently hold an edit role on the scene. Check these causes in order:

1. **Wrong wallet linked or active:** In Decentraland, the in-world HUD authenticates with the Ethereum wallet you are currently logged in with. Open **Settings → Wallets & Devices** in the Virvi dashboard and confirm that exact wallet address is linked to your Virvi account.
2. **Wallet role vs. collaborator role:** A host can grant access either by **wallet address** (Roles tab) or by **verified email** (Collaborators). If you were invited by email, verify your email address in **Settings → Account & Security** first so the invite attaches to your account.
3. **Viewer-only or area-limited role:** **Viewers** can see analytics but cannot edit items, presets, or streams. **Tenants** (area-limited editors) can only edit items placed inside their assigned `x`/`z` floor rectangle — edits outside that box are refused with the area coordinates.
4. **Decentraland Land Operator vs. Owner (including Aetheria deeds):** Having Decentraland parcel operator rights lets you deploy to parcels, but Virvi scene editing is controlled by the scene's Virvi **Host**, **Co-host**, and **Editor** roles. Ask the scene host to add your wallet under **Roles**. For Aetheria district deeds, where deed holders are operators rather than land owners, choose self-signed / operator deployment rather than Virvi-managed land delegation.
5. **Expired venue booking:** If you are a guest organizer on a booked venue, edit permissions automatically end when your booking window closes (and venue renters cannot edit the host's base layout).

See [Roles & Permissions](/docs/dashboard/roles-and-permissions/) for the full permission matrix.

---

## Decentraland deploy says "nothing to deploy" or changes don't appear

- **"These parcels already have everything in this scene, so there was nothing to deploy":** Decentraland's Catalyst / Worlds server skips uploading when the compiled `scene.json` and file hashes match what is already live. Note that live video sources, playlists, images, widget values, and layout moves sync over Virvi's real-time WebSocket immediately — you only need to redeploy to Decentraland when adding **new 3D GLB models**, changing scene parcels/spawn points, or upgrading `@virvixr/dcl`.
- **Newly placed 3D model shows `⟳ Needs sync`:** GLB models must be bundled into the Decentraland scene package before Decentraland will render them. Click **Deploy** from the scene's **Publish** tab (for Virvi-managed Worlds/parcels) or run `npx @virvixr/dcl sync` and redeploy from your project folder.
- **HUD shows an outdated version warning:** Update your scene's runtime from the dashboard's **Publish** tab, or run `npm install @virvixr/dcl@latest` in your local Decentraland project and redeploy.

---

## Video screen is black, silent, or not playing my stream

1. **Check Live mode vs. Playlist mode:** If **Live Stream** is enabled on the screen, it will try to play the configured HLS URL rather than the playlist. Confirm your encoder (OBS / RTMP) is actively pushing to the stream, or turn **Live Stream** off to fall back to your playlist or Off Image.
2. **Use "Choose stream":** Instead of pasting HLS URLs manually, click **Choose stream** in the dashboard or in-world HUD to select a Virvi live stream by name. Never paste an RTMP ingest URL or stream key into the playback field.
3. **Check format compatibility:** Use standard H.264 MP4 videos for broad compatibility across Decentraland, Hyperfy, Quest, and Vision Pro. Hyperfy skips GIF and WebM media while rendering the rest of the scene.
4. **Decentraland 4-hour live stream limit:** Native Decentraland Worlds streams automatically pause at 4 hours; watch for the 30-minute warning card in-world or in your dashboard bell.

---

## Hyperfy world isn't updating or HUD won't open

- **Verify the World Key & Feed URL:** In your Hyperfy world, open the `virvi.hyp` app settings and confirm **Virvi world key** matches the key generated on the **Sync** page and **Virvi feed URL** points to `https://api.virvi.io` (or your self-hosted `PUBLIC_URL`).
- **Update `virvi.hyp`:** If the **Sync** page warns that your world is running an older Virvi app release, download the latest `virvi.hyp` from `/downloads/` and replace the app in Hyperfy. Your existing world key keeps working.
- **HUD missing:** Only Hyperfy builders/admins see the top Virvi bar. Press **Link to Virvi** and approve the pairing code on `virvi.io/pair/<code>` using a Virvi account with edit access to that scene.

---

## Meta Quest or Apple Vision Pro pairing issues

- **Pairing code expired:** Headset pairing codes expire quickly for security. Refresh the code on the headset and approve it on `virvi.io/pair/headset/<code>`.
- **Can't see the Stream or Builder tabs:** Make sure the headset was approved as a **Personal headset**, not a **Shared headset**. You can revoke and re-pair the headset in **Settings → Wallets & Devices → Paired Headsets**.

---

## Language & region preferences

Virvi supports 9 metaverse languages (English, 日本語, Español, Português (Brasil), 한국어, 简体中文, Русский, Français, and Deutsch). Change your language anytime from the switcher in the sidebar, landing footer, sign-in page, or **Settings → Account & Security → Language & Region**. Signed-in accounts save their choice across devices and receive transactional emails in that language.
