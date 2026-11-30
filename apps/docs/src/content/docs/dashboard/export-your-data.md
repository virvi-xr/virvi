---
title: Export Your Data
description: Download everything your Virvi account owns as JSON and CSV, check the copy, and what happens to your data and Virvi's permissions when you leave.
---

You can download everything your account owns at any time, without asking anyone. Go to **Settings**, find **Export your data**, and choose **Download**. You get a zip of plain JSON and CSV files that any program can read.

You can export 5 times an hour.

## What's in the zip

| File | What it holds |
|---|---|
| `account.json` | Your account and the ways you sign in (wallets, email). Never a password. |
| `scenes/<scene id>/scene.json` | One file per scene you own: its presets, items and their copies in the scene, rules, preset schedules, where it deploys in Decentraland and Hyperfy, and the source files of each scene code version. |
| `scenes/<scene id>/elements.csv` | The scene's items as a table, one row each. |
| `events.json`, `events.csv` | Your events, with the scenes each one uses. |
| `beats.json` | The BEATs you issued. |
| `beats/<beat id>/attendance.csv` | Each BEAT's claimants, as the BEAT's page shows them: wallet, name, status and mint transaction. Anyone who asked to delete their data is left out. |
| `my-beats.csv` | The BEATs you claimed, with the wallet and mint transaction of each. |
| `giveaways.json` | Your giveaways and their items. |
| `media.json`, `assets.csv` | Every file you uploaded to the Media Library, with its public address, type and size. |
| `manifest.json` | Every other file in the zip with its size and SHA-256 checksum. |
| `README.md` | A short guide to the files. |

Times are in UTC, written as ISO 8601 (`2026-11-30T18:00:00.000Z`). In the CSV files, a cell starting with `=`, `+`, `-` or `@` gets a `'` in front, so a spreadsheet shows it as text instead of running it as a formula.

### What isn't in it

- **Scenes and events you were invited to.** Their owners export them.
- **Secrets.** API keys, Hyperfy world keys, giveaway wallet keys and password hashes never leave Virvi. You make new ones wherever you move to.
- **The uploaded files themselves.** `assets.csv` lists their addresses. Download the ones you want from those addresses before you delete your account.
- **Analytics.** Download those as CSV from the **Analytics** page.

## Check your copy

`manifest.json` lists the SHA-256 of every file. To check one, run this in a terminal (macOS or Linux) and compare the result with the manifest:

```sh
shasum -a 256 events.csv
```

The manifest's `format` is `virvi-account-export` and its `version` is `1`. A later version may add files, but it won't change what these ones mean.

## Before you delete your account

Deleting your account is in **Settings**, under **Delete account**. It can't be undone, so export first. Then do these, in this order:

1. **Take back Virvi's Decentraland permissions.** Deleting your account doesn't change anything on Decentraland's side. On each World where Virvi deploys for you, choose **Switch to signing each deploy** or **Remove Virvi's permission** on its card. For Genesis City parcels, remove Virvi as an operator on the parcel's grant card. Each takes one signature from your wallet.
2. **Delete your giveaways** in **Drops**, sending back the POL left in each giveaway's wallet there. Virvi won't delete your account while you still have one.
3. **End your hosted Hyperfy worlds.** Virvi won't delete your account while one is running.

When you delete your account:

- Your scenes, events, uploads, API keys, webhooks and sign-in methods are deleted, and your API keys and connected AI agents stop working at once.
- Your BEAT claims that haven't been minted are deleted. Minted ones keep only the wallet, which is public on the blockchain anyway, and lose your name and the link to your account.
- BEATs you issued stay on the blockchain, as every token does. Their claimants keep them.

See the [Privacy Policy](/privacy/) for what Virvi keeps and why.

## Scene backups

To run a scene without Virvi, download it as a ready-to-deploy Decentraland project instead: choose **Download backup (no Virvi)** on the scene's Decentraland deploy card or the Import page. That project keeps working in Decentraland even if Virvi doesn't.
