---
title: Smart Contracts & Sponsorships
description: Deploy Splits, Waterfalls, Creator Vaults, and Sponsorship agreements on Polygon and Base without writing Solidity or managing gas.
---

Virvi's **Contracts** page (`/contracts`) lets creators, venues, and teams set up on-chain revenue sharing, automated payouts, and funded escrows on **Polygon** and **Base**—without writing Solidity or managing deployment gas.

## What you can deploy

Click **+ New Contract** on `/contracts` to choose between three categories:

### 1. Splits & Waterfalls

- **Split:** Divide incoming token or native-currency revenue across two or more recipients by percentage (up to two decimal places).
  - **Immutable Split:** Percentages are locked permanently on-chain when deployed.
  - **Mutable Split:** A designated controller wallet can update recipient shares later without changing the contract address.
  - **Auto-Distribute:** Optionally let Virvi trigger distributions automatically when funds arrive, or distribute manually from the contract's detail view.
- **Waterfall:** Pay priority recoupment tranches in order (for example, production costs or Decentraland collection fees) until each tranche reaches its target amount, then send all remaining revenue to a residual Split.

### 2. Creator Vaults (`/contracts?tab=vaults`)

- **Vesting & Streaming Retainer:** Stream a linear monthly retainer to a scene maintainer, resident DJ, or collaborator (cancelable anytime), or lock an immutable team vesting schedule with an optional cliff. 0% fee.
- **Auto-Swap Receiver (USDC):** An immutable receiver address you can place in front of any wallet or Virvi Split to swap incoming MANA, POL, or WETH straight into USDC via Uniswap V3 with slippage protection.
- **Pre-Funded Event Prize Pool:** Lock tournament or contest prizes on-chain before your event so attendees can verify the prize pool is funded, then pay all winners in a single transaction (with a funder refund lock).
- **Milestone Escrow / Commission:** Lock funds upfront for 3D builds, wearables, or event production and release milestone-by-milestone, with optional neutral arbiter dispute protection.

### 3. Project Sponsorships (`/contracts?tab=sponsorships`)

Creators can apply for **Project Sponsorships** for wearables, emotes, or scenes (on Decentraland and other supported platforms):

1. Submit an application with your concept, optional Studio design link, payout wallet, and whether you need Studio prompt/finalization support or collection submission fee coverage.
2. Optionally toggle **Public Pitch** to share the pitch with potential sponsors.
3. Track status through the pipeline: **Submitted → Approved → Ready to Publish → Published**.
4. Approved sponsorships define clear terms (grant or recoupment waterfall/split) and link directly to the published collection and Split/Waterfall contract.

## Step-by-step setup (Splits & Waterfalls)

1. Open **Contracts** (`/contracts`) and click **+ New Contract**.
2. Choose **Split** (immutable or mutable) or **Waterfall**, and pick your network (**Polygon** or **Base**).
3. Name the contract and add recipients:
   - Enter a `0x…` Ethereum address, a Decentraland name, or an ENS name—Virvi resolves names to wallet addresses before you save.
   - For a **Split**, set percentages that total 100%.
   - For a **Waterfall**, add ordered recoupment tranches with target amounts and a residual Split for everything above the cap.
4. Save as a **Draft** to review addresses and shares with your collaborators (you can share read access from the contract page).
5. **Deploy:** Review all addresses carefully—immutable contracts cannot be edited once on-chain. Deploy directly through Virvi without managing gas.
6. Copy the deployed contract address and paste it as the beneficiary/payout address in Decentraland Builder, Marketplace collections, or any compatible storefront.

## Managing your contracts

- **Unified list & role filters:** Every Split, Waterfall, and Creator Vault you created, receive from, or have been shared on appears once in a single list with role badges (**Creator**, **Your Share: X%**, **Shared**) and filter chips (**All**, **Created by You**, **Recipient**, **Shared With You**).
- **Automatic recipient matching:** Contracts where you are a beneficiary are matched automatically against your linked Virvi wallets and verified **Virvi Proof** Ethereum bindings.
- **Sharing with collaborators:** Open any contract you own and use **Share** to give teammates view access without exposing your account.

## Safety & boundaries

- Double-check every recipient wallet address before deploying—on-chain contracts and immutable splits cannot be undone once deployed.
- The **Virvi Assistant** can explain contract options, help you choose between a Split, Waterfall, Vault, or Sponsorship, and link you to `/contracts`, but it **never** deploys contracts, edits on-chain shares, or distributes funds on your behalf.
