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

### Without Virvi

`virvi-recover` checks and reads an export with nothing from Virvi: no account, no sign-in, no internet. It's one open-source file that needs [Node.js](https://nodejs.org) 18 or later. Download it from the [GitHub releases](https://github.com/virvi-xr/virvi/releases) (look for `virvi-recover-v…`, with its SHA-256 beside it) or from [the source](https://github.com/virvi-xr/virvi/tree/main/tools/virvi-recover).

```sh
node virvi-recover.mjs verify virvi-export.zip       # every file against its SHA-256
node virvi-recover.mjs summary virvi-export.zip      # the account, scenes, events and BEATs
node virvi-recover.mjs events virvi-export.zip       # each event with its times
node virvi-recover.mjs attendance virvi-export.zip   # each BEAT's claimants and mint transactions
node virvi-recover.mjs extract virvi-export.zip my-export
```

It only reads: it never changes the export or sends it anywhere. It can't read ZIP64 or password-protected zips.

## Automatic backups

Virvi can put a fresh export in storage you own every day, so you have a recent copy even if Virvi is unavailable. Go to **Settings**, find **Automatic backups**, and choose **Set up backups**.

You need an S3-compatible bucket: Amazon S3, Cloudflare R2, Backblaze B2, or any other S3-compatible storage. Virvi only ever puts files in it. It never reads, lists or deletes anything there, so give it a key that can do no more than that:

- **Cloudflare R2:** create a bucket, then under **Manage API tokens**, create a token with **Object Read & Write** limited to that bucket. R2 has no narrower choice. The storage address is `https://<account ID>.r2.cloudflarestorage.com`; leave the region empty.
- **Amazon S3:** create a bucket and an IAM user whose only policy allows `s3:PutObject` on `arn:aws:s3:::<bucket>/*`. The storage address is `https://s3.<region>.amazonaws.com`, with that region.
- **Backblaze B2:** create an application key for that bucket only, with write access. The storage address is shown on the bucket's page (`https://s3.<region>.backblazeb2.com`).

When you save, Virvi checks it can write there by leaving a small `virvi-backup-check.txt` in the folder. It only saves the settings once that works.

- **What it saves:** the same export as **Export your data**, as `virvi-export-<date and time>.zip`, a new file every day. Older ones stay until you remove them. To keep only recent ones, add a rule in your storage that deletes files after, say, 30 days.
- **How much you could lose:** at most a day's changes, since backups run every 24 hours. Choose **Back up now** before a big event or a big change.
- **If it fails:** Settings shows the error, and your notifications tell you the first time. Virvi tries again every 3 hours until it works.
- **Keeping it private:** files travel over https only. Virvi stores your secret key encrypted and never shows it again; leave it empty when you change other settings to keep it. Amazon S3 and Cloudflare R2 encrypt everything they store; on Backblaze B2, turn on default encryption for the bucket.
- **Stopping:** choose **Stop**. Virvi forgets the key. The backups already in your bucket are yours and stay.

To restore from a backup, download the newest zip from your bucket, check it with [`virvi-recover`](#without-virvi) (`node virvi-recover.mjs verify <file>`), then import it into a self-hosted server as described below.

## Move to a self-hosted server

A [self-hosted Virvi server](/docs/self-hosting/overview/) can import an export. Sign in to it, go to **Settings**, find **Import a Virvi export**, and choose the zip. Only self-hosted servers have this card.

- **What comes in:** scenes (presets, items and their copies, rules, preset schedules, and each scene code version's source files) and events, with the scenes each event uses. They become the signed-in account's own.
- **New ids:** every scene, item and event gets a new id, and rules and schedules are updated to point at them. The original on the other server stays as it is. Importing the same file twice makes two copies.
- **Checked first:** each file must match its checksum in `manifest.json`. If any file was changed or damaged, or any part can't be imported, nothing is imported.
- **Code versions** come in as source files. They need building again on the new server before they can deploy.
- **Uploaded files** stay where they are: items keep pointing at their old addresses. To move them too, download them from `assets.csv` while your old account is open, upload them to the new server's Media Library, and update the items.

What doesn't come in, and what to do instead:

- **Where scenes deploy.** Connect each scene to its Decentraland World or parcels, or its Hyperfy world, again from the new server.
- **BEATs and giveaways.** BEATs live on the blockchain and their pages stay with the server that issued them. Giveaways keep their wallets on the server that made them.
- **Analytics, API keys, webhooks and Hyperfy world keys.** Make new ones on the new server.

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
