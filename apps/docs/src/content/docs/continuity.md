---
title: Service Continuity, Discontinuation & Migration Policy
description: Notice targets, export and self-hosting migration procedures, retention and deletion rules, and independent offline recovery links for Virvi.
---

Last updated: 2 December 2026

Hosted platforms fail, change direction, or shut down. This policy states what you can expect from **virvi.io** (operated by Livication LLC) for planned changes, outages, or discontinuation — and the concrete, independently hosted tools you can use to leave or recover without asking us.

## 1. Planned shutdown vs. sudden failure

A planned wind-down and an unexpected failure are different situations. We plan for both and avoid unsupported uptime or permanence guarantees.

### Planned service discontinuation

- **Notice target:** at least **90 days** advance notice before shutting down hosted `virvi.io`, emailed to registered account holders and posted at [virvi.io/status](/status/) and in the [Virvi XR Discord](https://discord.gg/cMAK5YCtSk).
- **Subscriptions:** automatic renewals stop on the notice date. Existing active subscriptions keep access through the wind-down window with no new recurring charges.
- **Export & migration window:** self-service exports, automatic backups, standalone Decentraland scene downloads, and permission revocation remain operational throughout the notice period.

### Pricing or plan changes

- **Notice target:** at least **30 days** advance notice by email before any price increase or reduction in included limits applies to existing paid subscribers.

### Sudden outage or unplanned failure

Hardware fails, cloud providers go down, and unforeseen events can interrupt a hosted service without notice. Hosted `virvi.io` does not offer a financial SLA or promise zero downtime. Instead, Virvi is built so you can recover independently if hosted `virvi.io` is unreachable:

- **Customer-owned daily backups:** connect your own Amazon S3, Cloudflare R2, or Backblaze B2 bucket in **Settings → Automatic backups**. Virvi writes a new dated zip every 24 hours (RPO ≤ 24 hours, or zero when you click **Back up now** before an event). Virvi only writes to your bucket; existing backups stay yours even if Virvi goes offline.
- **Offline verification & inspection:** download the standalone, open-source `virvi-recover` CLI from [GitHub Releases](https://github.com/virvi-xr/virvi/releases) (hosted outside Virvi infrastructure) to verify SHA-256 checksums and inspect events, scenes, and BEAT attendance offline.
- **Self-hosted recovery:** run Virvi yourself from [github.com/virvi-xr/virvi](https://github.com/virvi-xr/virvi) (GPL-3.0) with Docker Compose and import your backup zip via **Settings → Import a Virvi export**.
- **No-Virvi Decentraland scene backups:** download any scene as a standalone Decentraland project (**Download backup (no Virvi)**) so it keeps running in Decentraland without Virvi.

## 2. Export & migration procedures

Leaving Virvi requires no support ticket or manual intervention:

1. **Full account export:** in **Settings → Export your data**, download a zip containing documented JSON/CSV files (scenes, presets, items, rules, scene code sources, events, BEATs, consented attendance, giveaways, and `assets.csv`) with a SHA-256 `manifest.json`. See [Export Your Data](/docs/dashboard/export-your-data/).
2. **Import into self-hosted Virvi:** upload the zip on any self-hosted Virvi server (`VIRVI_MODE=single` or `scalable`). Every checksum in `manifest.json` is verified before anything is imported.
3. **Practice recovery beforehand:** follow the reproducible [Disaster Recovery Drill runbook](/docs/self-hosting/disaster-recovery-drill/) to verify an offline restore before a critical event.

### Honest limitations

- **Uploaded media files:** `assets.csv` lists file URLs and metadata rather than embedding media binaries. Keep copies of critical event media or download them from `assets.csv` before closing your account.
- **Secrets & platform links:** API keys, Hyperfy world keys, Drop/Giveaway wallets, and Decentraland deploy connections never leave Virvi for security reasons; recreate them on your new host.
- **On-chain BEATs:** minted BEATs persist permanently on Polygon (contracts verified via [/transparency](/transparency/)). Unminted claims require an active minter.

## 3. Retention, deletion & revoking permissions

- **Self-service deletion:** delete your account anytime under **Settings → Delete account** (irreversible — export first).
- **Immediate revocation:** deleting your account deletes your scenes, events, uploads, API keys, webhooks, and sign-in methods, and stops API keys and connected AI agents immediately.
- **Delegated Decentraland permissions:** deleting your Virvi account does not modify Decentraland World or parcel permissions. Remove Virvi's deploy permission on each World or Genesis City parcel grant (one wallet signature each), drain and delete active Drops wallets, and stop hosted Hyperfy worlds first.
- **What remains:** minted BEAT claims retain only the public blockchain wallet and mint transaction (names and account links are stripped). See the [Privacy Policy](/privacy/) for full retention details.

## 4. Status communications & independent links

- **Live status & incidents:** [virvi.io/status](/status/)
- **Verifiable production builds & contracts:** [virvi.io/transparency](/transparency/)
- **Off-platform updates:** [Virvi XR Discord](https://discord.gg/cMAK5YCtSk)
- **Off-platform source code (GPL-3.0):** [github.com/virvi-xr/virvi](https://github.com/virvi-xr/virvi)
- **Off-platform `virvi-recover` releases:** [GitHub Releases](https://github.com/virvi-xr/virvi/releases)
- **Direct support:** [support@virvi.io](mailto:support@virvi.io)
