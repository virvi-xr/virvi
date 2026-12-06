# Branded & Custom Attendance Token Contracts — Threat Model & Security Review (`LIV-247`)

## 1. Security Goals & Customer Independence Invariants

Virvi supports two customer-controlled attendance token modes alongside Virvi's shared `VirviBeat` contract:

1. **Customer-Owned Branded Contracts (`VirviBrandedBeat.sol`)** — deployed directly from the organizer's own browser wallet (EOA or Safe) with custom collection `name`, `symbol`, `admin`, `minter`, and `baseURI`.
2. **Imported External Contracts (ERC-1155 / ERC-721)** — pre-existing third-party collections (e.g. festival badges, event passes) connected via revocable **Delegated Minting (`MINTER_ROLE`)** or **Pre-Minted Vault Inventory (`setApprovalForAll` + `safeTransferFrom`)**.

### Core Invariants
- **Virvi never holds owner/admin keys:** `VirviBrandedBeat` grants `DEFAULT_ADMIN_ROLE` and `REISSUER_ROLE` exclusively to the organizer-supplied `admin` address (enforcing `admin != minter` and `admin != address(0)`). The deployer transaction sender receives **zero** roles. Admin transfer is protected by OpenZeppelin `AccessControlDefaultAdminRules` with a mandatory `ADMIN_DELAY = 1 day` two-step handover.
- **Delegated permissions are strictly revocable:** Virvi's relayer wallet only ever receives `MINTER_ROLE` (or operator approval in vault mode). The organizer can revoke Virvi's access in one on-chain transaction (`revokeRole(MINTER_ROLE, virviMinter)` or `setApprovalForAll(virviMinter, false)`) directly from **Rewards → BEATs → Custom Contracts** or any block explorer.
- **No custody or clawback of minted tokens:** Neither `admin`, `REISSUER_ROLE`, nor `MINTER_ROLE` can burn, freeze, or transfer tokens out of an attendee's wallet (`burn`/`burnBatch` enforce `account == _msgSender()`).
- **Independent metadata continuity:** `VirviBrandedBeat` supports `setBaseURI(string)` by `DEFAULT_ADMIN_ROLE` only. Organizers can download their complete JSON metadata bundle (`GET /api/beats/contracts/:id/metadata-export` — `contract.json` + `{id}.json`), pin it to IPFS/Arweave or self-host it, and repoint `baseURI` at any time without Virvi's involvement.

---

## 2. Threat Model & Mitigations

| Threat / Attack Vector | Affected Mode | Mitigation Implemented |
|---|---|---|
| **Compromised Virvi hot minter key** | Branded & Imported | Hot key holds `MINTER_ROLE` (or vault operator approval) only — never `DEFAULT_ADMIN_ROLE` or `REISSUER_ROLE`. Cannot change `baseURI`, transfer ownership, reissue tokens, or drain unrelated assets. Organizer revokes access in 1 tx (`Revoke Virvi Access`). |
| **Organizer deploys with Virvi as admin** | Branded | Constructor reverts with `SameAdminAndMinter()` if `admin == minter`, and backend `prepareBrandedBeatDeploy` refuses matching addresses before encoding bytecode. |
| **Malicious smart-wallet receiver DoS (`onERC1155Received` / `onERC721Received` revert or gas griefing)** | Branded & Imported | `VirviBrandedBeat` isolates every contract recipient via a `RECEIVER_GAS = 120_000` self-call (`mintOneGuarded`) emitting `MintSkipped` instead of reverting the batch. Imported external contracts lacking `MintSkipped` are compensated by Virvi via single-recipient pre-flight `estimateGas` before broadcasting; reverting receivers are marked `receiver_rejected` without blocking other attendees. |
| **Duplicate minting on retries** | Branded & Imported | `VirviBrandedBeat` enforces permanent `minted[id][account]` on-chain. Imported external contracts lacking an on-chain minted guard are compensated via atomic DB lock (`claimed → minting`) plus live pre-flight `balanceOf` check (`already_held` skips re-sending). |
| **Missing on-chain supply cap / claim window on external contracts** | Imported | Virvi enforces `supplyCap`, `startsAt`/`endsAt` + claim grace, and per-network rate limits off-chain before claims enter the dispensing queue. |
| **Cross-tenant contract hijacking** | Branded & Imported | All `beat_contracts` CRUD, verification, export, and BEAT attachment queries scope strictly to `owner_user_id = caller.userId` (except explicit Virvi admin overrides). Deleting a contract attached to a `paid`/`live` BEAT is rejected (`409 contract_in_use`). |
| **ERC-20 Transfer log spoofing in holdings indexer** | Imported ERC-721 | `rpcLogReader` requires `log.topics.length === 4` for `Transfer(address,address,uint256)` so 3-topic ERC-20 `Transfer` logs are strictly ignored. |
| **Vault operator over-exposure** | Imported Vault | Documentation and UI recommend using a dedicated vault wallet holding only the event's pre-minted attendance inventory (never a primary treasury wallet), and revoking `setApprovalForAll(virviMinter, false)` once the event closes. |
| **Unverified delegation paid checkout** | Branded & Imported | `createBeatCheckout` verifies `beat_contracts.delegation_verified === true` before accepting payment so hosts never pay for an unauthorized contract. |

---

## 3. Disaster Recovery & Exit Runbook (Zero Virvi Dependency)

If Virvi were ever unavailable or an organizer wishes to self-manage their collection:

1. **Revoke Virvi's Minter / Operator Role:**
   - Branded contract: call `revokeRole(0x9f2df0fed2c77648de5860a4cc508cd0818c85b8b8a1ab4ceeef8d981c8956a6, <virviMinter>)` from the organizer's `DEFAULT_ADMIN_ROLE` wallet.
   - Imported vault contract: call `setApprovalForAll(<virviMinter>, false)` from the vault wallet.
2. **Export & Migrate Metadata:**
   - Download `contract.json` and `{id}.json` via **Export Metadata** (`GET /api/beats/contracts/:id/metadata-export`), upload the folder to IPFS / Arweave / HTTPS, and call `setBaseURI("ipfs://<CID>/")` from the organizer's admin wallet.
3. **Continue Minting or Closing Independently:**
   - Grant `MINTER_ROLE` to a new organizer-controlled relayer or call `closeBeat(id)` directly from `DEFAULT_ADMIN_ROLE`.

---

## 4. Independent Security Review Checklist (Pre-Production Gate)

- [x] `VirviBrandedBeat.sol` shares exact mint/reissue/soulbound/receiver-isolation bytecode logic with audited `VirviBeat.sol` (Solc `0.8.28`, OpenZeppelin v5 `ERC1155`, `AccessControlDefaultAdminRules`).
- [x] Foundry unit tests verify customer-only ownership, zero deployer roles, revocable minter role, metadata length bounds, and independent `setBaseURI` (`contracts/test/VirviBrandedBeat.t.sol` — 4/4 passing).
- [x] Server integration tests verify bytecode preparation, on-chain registration, cross-user isolation, ERC-721 4-topic vs ERC-20 3-topic log filtering, and non-retirement of custom BEATs (`apps/server/test/beat-custom-contracts.test.ts`).
- [x] Startup migration fallback matches Drizzle schema column-for-column and index-for-index (`apps/server/test/entrypoint-fallback-contracts.test.ts`).
- [ ] External smart-contract auditor sign-off on `VirviBrandedBeat.sol` constructor diff vs `VirviBeat.sol` prior to promoting high-value branded collections.
- [ ] Verify contract source on Polygonscan & BaseScan (`forge verify-contract`) for canonical bytecode match so customer-deployed instances auto-verify via Sourcify / Etherscan similar-match.
