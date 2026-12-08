# virvi-mint

Issue BEAT attendance tokens directly from your own smart contract during a Virvi outage — using your own wallet and any independent EVM RPC endpoint, with zero Virvi infrastructure required.

You need [Node.js](https://nodejs.org) 18 or later and `ethers` v6 (`npm install ethers` when running standalone, or run directly from a Virvi repo checkout).

## How it works

1. **Export your verified attendance records** from **Settings → Export your data** on virvi.io (or your self-hosted Virvi server). `virvi-mint` verifies every file in `virvi-export.zip` against its SHA-256 `manifest.json` using `virvi-recover` before reading any eligibility records. Tampered or corrupted exports are refused.
2. **Preview transactions and fees** against your own independent RPC (Polygon, Polygon Amoy, Base, or a local node):

```sh
node tools/virvi-mint/virvi-mint.mjs preview virvi-export.zip "Opening night" \
  --rpc https://polygon-rpc.com \
  --from 0xYourOrganizerWallet \
  --auto-grant-minter \
  --out-plan mint-plan.json
```

`preview` checks:
- chain ID and contract bytecode on-chain;
- whether your wallet holds `MINTER_ROLE` (or `DEFAULT_ADMIN_ROLE` on a `VirviBrandedBeat` contract, where `--auto-grant-minter` includes a `grantRole(MINTER_ROLE, <you>)` step first);
- whether the BEAT token ID exists on-chain (planning `createBeat` first if needed) and is not closed;
- **3-layer duplicate prevention**: skips anyone already `minted` in the export, already confirmed in your local `--receipt` journal, or already holding/minted the token on-chain;
- live gas estimates, EIP-1559 fees, fee cap (`--max-fee-gwei`), and wallet balance sufficiency.

3. **Mint independently with Virvi offline:**

Pass your organizer private key via `VIRVI_MINT_KEY` or a `chmod 600` `--key-file` (never as a CLI flag):

```sh
VIRVI_MINT_KEY=0x... node tools/virvi-mint/virvi-mint.mjs mint virvi-export.zip "Opening night" \
  --rpc https://polygon-rpc.com \
  --receipt virvi-mint-receipt.json \
  --auto-grant-minter \
  --execute
```

After every confirmed transaction, `virvi-mint` atomically updates `virvi-mint-receipt.json`. If the process is interrupted mid-run, re-running skips every already-confirmed recipient.

4. **Reconcile when Virvi recovers:**

Once Virvi is back online, open the BEAT's page in the dashboard, click **Reconcile mints**, and upload `virvi-mint-receipt.json` (or paste transaction hashes, or call `POST /api/beats/:beatId/reconcile-independent`). Virvi verifies every transaction receipt and ownership record directly on-chain before marking those claims **Delivered**, ensuring Virvi never mints duplicates.

## Supported contracts

- Customer-owned `VirviBrandedBeat` contracts (`mintTo(uint256,address[])`, batched up to 200 recipients per tx; default 50)
- Imported ERC-1155 contracts (`mint(address,uint256,uint256,bytes)`, `mint(address,uint256,uint256)`, or `vault_transfer` via `safeTransferFrom`)
- Imported ERC-721 contracts (`safeMint(address)`, `mint(address)`, or `vault_transfer` via `safeTransferFrom`)

GPL-3.0. Copyright Livication LLC.
