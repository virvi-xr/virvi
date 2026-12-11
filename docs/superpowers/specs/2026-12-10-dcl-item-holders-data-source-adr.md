# ADR: Decentraland Item Holders & Buyers Lookup — Data Sources, Reconciliation & Limits (LIV-325)

- **Date:** 2026-12-10
- **Status:** Accepted (Spike Complete — Unblocks `LIV-326`, `LIV-327`, `LIV-328`)
- **Epic:** `LIV-324` (*Decentraland Item Holders & Buyers Lookup for Creators*)

---

## 1. Executive Decision

1. **Polygon v2 only for v1 (Go / No-Go):** Launch v1 targeting **Polygon (`MATIC`) `ERC721CollectionV2` wearables and emotes**, which account for virtually all active Decentraland creator collections. **Defer legacy Ethereum v1 (2020–2021) wearables** — live probes against `https://subgraph.decentraland.org/collections-ethereum-mainnet` returned `{"error":"All providers failed to fetch"}` on entity queries even when `_meta` responded.
2. **No paid archive RPC or third-party indexer needed for v1:** Joining three free, public Decentraland endpoints — all already referenced in Virvi's server — gives us authoritative current holders, complete mint & marketplace purchase history, and Decentraland profile names:
   - **Polygon Collections Subgraph:** `https://subgraph.decentraland.org/collections-matic-mainnet`
   - **Decentraland Marketplace API:** `https://marketplace-api.decentraland.org`
   - **Catalyst Lambdas Profiles API:** `https://peer.decentraland.org/lambdas/profiles`
3. **Existing codebase note (`apps/server/src/collection/collection.ts`):** During this spike we discovered that `collection.ts` queried `NFT.transferredFrom`, which does not exist on `collections-matic-mainnet` and caused gift attribution to fail in production. That bug was fixed and shipped in commit `2115f9bd` (removing `transferredFrom`, filtering Polygon `MarketplaceV5` `0xe38ef22abe871513555cba89adfe45ab4f548ada`, and cross-checking `/v1/sales`).

---

## 2. Live Empirical Findings & Benchmarks (Tested 2026-12-10)

### 2.1 Polygon Collections Subgraph (`https://subgraph.decentraland.org/collections-matic-mainnet`)

**Verified capabilities:**
- `collections(where: { creator })` exposes `id` (contract address), `name`, `creator`, `managers`, `minters`, `itemsCount`, `isApproved`, `isCompleted`, `urn`.
- `nfts(first: 1000, where: { contractAddress, itemBlockchainId, issuedId_gt }, orderBy: issuedId, orderDirection: asc)` returns authoritative per-token current ownership (`tokenId`, `issuedId`, `owner { address }`, `createdAt`, `soldAt`, `transferredAt`).
- `mints(first: 1000, where: { searchContractAddress, searchItemId, searchIssuedId_gt }, orderBy: searchIssuedId, orderDirection: asc)` returns **all** mints (free creator self-mints, third-party giveaways/airdrops, legacy store purchases, and modern MarketplaceV5 purchases).

**Large-supply cursor benchmark** (live Common wearable, `totalSupply: 5007`):
| Page | Filter (`issuedId_gt`) | Rows | Payload | Latency | `issuedId` range |
| :--- | :--- | ---: | ---: | ---: | :--- |
| 1 | `"0"` | 1,000 | 167.9 KB | 4,184 ms | `1..1000` |
| 2 | `"1000"` | 1,000 | 170.1 KB | 3,879 ms | `1001..2000` |
| 3 | `"2000"` | 1,000 | 170.1 KB | 3,776 ms | `2001..3000` |

- **3,000 / 3,000 unique tokens** across 3 pages (zero drops, zero duplicates, O(1) ~3.9 s/page).
- A 5,000-mint item takes ~20 s across 5 pages; a 50,000-mint Common item takes ~3 minutes. **Design implication:** items with `totalSupply <= 1,000` can sync inline on first view (~4 s); items with `totalSupply > 1,000` MUST sync asynchronously (`status: "syncing"`) with single-flight locking so HTTP requests never time out.

**Critical verified gaps:**
1. **Subgraph `sales` misses modern primary & secondary MarketplaceV5 trades:**
   - On a live Dec 2026 emote (`0x0b9833...`, item `0`), tokens `#2–#6` were purchased via Decentraland's Polygon **MarketplaceV5** (`0xe38ef22abe871513555cba89adfe45ab4f548ada`). On `collections-matic-mainnet`, `sales` returned `[]`, `searchPrimarySalePrice` was `null`, and `searchIsStoreMinter` was `false`.
   - On a live secondary-resold token (`0x34aa5e...`, item `0`, token `#92`), `nfts.soldAt` remained pinned to the old primary sale timestamp while `transferredAt` advanced — only Marketplace API `/v1/sales` captured the newer `type: "order"` secondary sale.
2. **No `transfers` entity and no `NFT.transferredFrom` field:** Schema introspection confirmed intermediate P2P transfer hops (Wallet A → Wallet B → Wallet C off-marketplace) are not stored in the subgraph.
3. **256-bit `tokenId` strings:** On `ERC721CollectionV2`, `tokenId = (itemId << 216) | issuedId`. For `itemId >= 1`, `tokenId` is a **66-digit decimal string** (e.g. `526561458342785933489590138418352161594475477002745556271554887757`), exceeding both JS `Number.MAX_SAFE_INTEGER` and Postgres `BIGINT`. **`token_id` MUST always be stored as `TEXT` (decimal string)**; `issued_id` is a safe integer (`1..100,000`).
4. **Burned tokens remain in `nfts`:** Tokens sent to `0x000000000000000000000000000000000000dead` (or `0x000...0000`) appear as regular `nfts` rows owned by the burn address. We must identify and exclude burn addresses from active unique holder counts (and surface `burnedCount` separately).

---

### 2.2 Decentraland Marketplace API (`https://marketplace-api.decentraland.org`)

**Verified capabilities:**
- `GET /v1/collections?creator=<wallet>&first=100&skip=...` — lists creator collections (`contractAddress`, `name`, `urn`, `size`, `isOnSale`).
- `GET /v1/items?contractAddress=<contract>&itemId=<id>` (or `?creator=<wallet>`) — authoritative item metadata (`name`, `thumbnail`, `category: "wearable" | "emote"`, `rarity`, `available`, `price`, `creator`, `beneficiary`).
- `GET /v1/sales?contractAddress=<contract>&itemId=<itemId>&first=1000&skip=...` — returns both primary (`type: "mint"`) and secondary (`type: "order"` / `"bid"`) Marketplace sales with `buyer`, `seller`, `price` (wei MANA settled on-chain), `timestamp` (Unix ms), `tokenId`, `txHash`, and `total`.
  - Live test confirmed `first=1000` returns 1,000 rows in a single call.
  - Captured all 5 paid primary sales on the Dec 2026 emote where subgraph `sales` returned `[]`, while cleanly omitting token `#1` (creator self-mint).
  - Note on prices: USD-pegged / credit-card / cross-chain primary checkouts settle in wei MANA at checkout time (`price` varies slightly per tx), so `/v1/sales.price` is the authoritative historical price paid.

**Critical verified gaps:**
- `GET /v1/nfts?contractAddress=<contract>&itemId=0` returned `{"data":[],"total":0}` even when tokens existed — **do NOT use `/v1/nfts` for item-level holder lookups**; use subgraph `nfts(where: { contractAddress, itemBlockchainId })`.
- `/v1/mints` does not exist (`404 Not found`).
- Off-marketplace trades (OpenSea/Blur/Seaport) and direct P2P `Transfer`s are not in `/v1/sales`, though current ownership IS reflected in subgraph `nfts.owner`.

---

### 2.3 Catalyst Lambdas Profiles (`POST https://peer.decentraland.org/lambdas/profiles`)

**Live batch benchmark:**
| Batch Size | Returned Profiles | Claimed NAMEs | Payload | Latency |
| ---: | ---: | ---: | ---: | ---: |
| 50 wallets | 34 | 23 | 241.1 KB | 2,455 ms |
| 100 wallets | 45 | 28 | 270.9 KB | 888 ms |
| Mixed (`0x0`, `0xdead`, valid) | 1 | 1 | <10 KB | ~300 ms |

- Wallets without a deployed Decentraland profile (cold wallets, bots, burn addresses, escrow contracts) are silently omitted without errors.
- Response fields to store: `avatars[0].ethAddress` (lowercased), `avatars[0].name`, `avatars[0].hasClaimedName` (`boolean`), and `avatars[0].unclaimedName` (fallback when `name` is empty).
- **Recommended batch size:** **50 wallets per POST** (matches existing `collection.ts`, keeps responses ~250 KB, well under the 4 MB response cap).

---

## 3. Exact Verified Queries

### 3.1 Subgraph — Current Holders (`nfts`, cursor-paginated)
```graphql
query ItemTokensPage($contract: String!, $itemId: BigInt!, $issuedIdGt: BigInt!, $first: Int!) {
  nfts(
    first: $first
    where: { contractAddress: $contract, itemBlockchainId: $itemId, issuedId_gt: $issuedIdGt }
    orderBy: issuedId
    orderDirection: asc
  ) {
    tokenId
    issuedId
    owner { address }
    createdAt
    soldAt
    transferredAt
  }
}
```

### 3.2 Subgraph — Chronological Mints (`mints`, cursor-paginated)
```graphql
query ItemMintsPage($contract: String!, $itemId: BigInt!, $issuedIdGt: BigInt!, $first: Int!) {
  mints(
    first: $first
    where: { searchContractAddress: $contract, searchItemId: $itemId, searchIssuedId_gt: $issuedIdGt }
    orderBy: searchIssuedId
    orderDirection: asc
  ) {
    beneficiary
    minter
    timestamp
    searchPrimarySalePrice
    searchIssuedId
    searchTokenId
    searchIsStoreMinter
  }
}
```

### 3.3 Subgraph — Collection Ownership & Managers
```graphql
query CollectionAuth($contract: ID!) {
  collection(id: $contract) {
    id
    name
    creator
    managers
    minters
    itemsCount
  }
}
```

### 3.4 Marketplace API — Paid Primary & Secondary Sales
```text
GET https://marketplace-api.decentraland.org/v1/sales?contractAddress=<contract>&itemId=<itemId>&first=1000&skip=<skip>
```

---

## 4. `tokenId` Reconciliation Truth Table (`LIV-326`)

Join key: lowercased `(contractAddress, tokenId)` (exact decimal string). Known Decentraland Polygon store/marketplace minters:
- `0xe38ef22abe871513555cba89adfe45ab4f548ada` — Polygon `MarketplaceV5` / Off-Chain Marketplace
- `0x214ffc0f0103735728dc66b61a22e4f163e275ae` — Polygon legacy `CollectionStore`

| Subgraph `mint` row | Marketplace `/v1/sales` row (`tokenId`) | Reconciled `event_type` | `buyer_or_recipient` | `price_wei_mana` | `tx_hash` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Present | `type: "mint"` present | `primary_sale` | `sale.buyer` (matches `mint.beneficiary`) | `sale.price` | `sale.txHash` |
| Present (`searchIsStoreMinter: true` or `searchPrimarySalePrice > 0`) | Absent (e.g. `/v1/sales` down or older legacy lag) | `primary_sale` | `mint.beneficiary` | `mint.searchPrimarySalePrice` | `null` |
| Present (`minter === creator`, no price) | Absent | `creator_mint` | `mint.beneficiary` | `null` (`0`) | `null` |
| Present (`minter !== creator`, not known store minter, no price) | Absent | `airdrop_mint` | `mint.beneficiary` | `null` (`0`) | `null` |
| *(Any prior mint)* | `type: "order"` or `type: "bid"` present | `secondary_sale` *(additional row)* | `sale.buyer` | `sale.price` | `sale.txHash` |

**`stillHolding` calculation (computed against `dcl_item_tokens`):**
- `stillHoldingToken`: `token.currentOwner === event.buyerOrRecipient` (and not a burn address).
- `stillHoldingAny`: `buyerOrRecipient` holds `>= 1` non-burned token of `(contractAddress, itemId)`.
- Burn addresses excluded from active holder counts:
  - `0x0000000000000000000000000000000000000000`
  - `0x000000000000000000000000000000000000dead`

**Chronological ordering & tie-breaking:**
- Order by `occurred_at ASC`, then `issued_id ASC`, then `event_type` (`primary_sale`/`creator_mint`/`airdrop_mint` before `secondary_sale`).

---

## 5. Caching, Concurrency & Rate-Limit Budget

| Resource | Strategy | TTL / Cooldown | Bounds |
| :--- | :--- | :--- | :--- |
| Item snapshot (`nfts` + `mints` + `/v1/sales`) | Postgres-backed (`dcl_item_holder_syncs`), single-flight lock per `(contract, itemId)` | 10 min cache TTL; 5 min manual refresh cooldown (`429 refresh_cooldown`) | Max 1,000 rows/page, 20 s timeout/page, 4 MB response cap, sequential polite pacing (100 ms gap after page 2) |
| Sync execution mode | Inline for `totalSupply <= 1,000`; background async job for `totalSupply > 1,000` | Pollable `syncStatus: "syncing"` (`Retry-After: 5`) | Hard safety ceiling of 100,000 tokens (DCL Common max supply) |
| Catalyst profiles (`dcl_profile_cache`) | Batched POST of 50 wallets | 24 h TTL for claimed NAMEs, 6 h TTL for unclaimed/missing | 15 s timeout, 4 MB response cap; degrades cleanly (`profilesUnavailable: true`) |
| Upstream failure handling | Partial-status flags, never silent data corruption | Short retry backoff (1 retry on 5xx) | If `/v1/sales` fails, mark `salesUnavailable: true` and do **not** misclassify MarketplaceV5 mints as free gifts |

---

## 6. Captured Anonymized Test Fixtures

Stored under `apps/server/test/fixtures/dcl-holders/` and validated by `apps/server/test/dcl-holders-fixtures.test.ts`:
1. `a-modern-credits-emote.json` — Small emote with creator self-mint (`#1`) + modern MarketplaceV5/Credits primary sales (`#2–#6`) where subgraph `sales` is empty and `/v1/sales` carries exact MANA checkout prices.
2. `b-secondary-and-resold.json` — Wearable with legacy `CollectionStore` primary sales, multi-copy buyer, secondary `order` sale, post-sale P2P transfer (`stillHoldingToken: false`), and a burned token (`0x000...dead`).
3. `c-free-giveaway-airdrop.json` — Free creator/third-party giveaway item with zero `/v1/sales` rows and mixed claimed NAME, unclaimed profile, and unprofiled cold wallets.
4. `d-large-supply-paginated.json` — Multi-page (>2,000 minted) Common wearable cursor-pagination fixture (`issuedId_gt` across 3 pages) including a 66-digit `itemId = 5` `tokenId` and batched Catalyst profiles.
