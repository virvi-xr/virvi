import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { GIVEAWAY_CONSENT_VERSION } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { giveawayItems, giveaways, giveawayScenes, identities, identityBindings } from '../src/db/schema.js'
import {
  DCL_HOLDERS_MARKETPLACE_URL,
  DCL_HOLDERS_PROFILES_URL,
  DCL_HOLDERS_SUBGRAPH_URL,
  setDclHoldersFetchForTests,
} from '../src/dcl-holders/sync.js'
import { trackGiveaway } from '../src/giveaways/visitor.js'
import { setBeatPlatformCheckForTests } from '../src/beats/platform-checks.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, randomWallet, testApp, tokenFor } from './helpers/factories.js'

const CONTRACT = '0x0b9833b12fc4344e760121e40274d25805c6eefa'
const ITEM_ID = '0'
const STORE_MINTER = '0xe38ef22abe871513555cba89adfe45ab4f548ada'
const CREATOR = '0x1111111111111111111111111111111111111111'
const BUYER_1 = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BUYER_2 = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const BUYER_3 = '0xcccccccccccccccccccccccccccccccccccccccc'
const OUTSIDER = '0x9999999999999999999999999999999999999999'

function installMockFetch() {
  const nfts = [
    { tokenId: '1', issuedId: '1', owner: { address: BUYER_1 }, createdAt: '1764547200', soldAt: '1764547200', transferredAt: '1764547200' },
    { tokenId: '2', issuedId: '2', owner: { address: BUYER_2 }, createdAt: '1764633600', soldAt: '1764633600', transferredAt: '1764633600' },
    { tokenId: '3', issuedId: '3', owner: { address: BUYER_3 }, createdAt: '1764720000', soldAt: '1764720000', transferredAt: '1764720000' },
  ]
  const mints = [
    { searchTokenId: '1', searchIssuedId: '1', beneficiary: BUYER_1, minter: STORE_MINTER, timestamp: '1764547200', searchPrimarySalePrice: null, searchIsStoreMinter: false },
    { searchTokenId: '2', searchIssuedId: '2', beneficiary: BUYER_2, minter: STORE_MINTER, timestamp: '1764633600', searchPrimarySalePrice: null, searchIsStoreMinter: false },
    { searchTokenId: '3', searchIssuedId: '3', beneficiary: BUYER_3, minter: STORE_MINTER, timestamp: '1764720000', searchPrimarySalePrice: null, searchIsStoreMinter: false },
  ]
  const sales = [
    { id: 's1', buyer: BUYER_1, seller: CREATOR, price: '5000000000000000000', timestamp: 1764547200000, tokenId: '1', txHash: '0xtx1', type: 'mint' },
    { id: 's2', buyer: BUYER_2, seller: CREATOR, price: '7500000000000000000', timestamp: 1764633600000, tokenId: '2', txHash: '0xtx2', type: 'mint' },
    { id: 's3', buyer: BUYER_3, seller: CREATOR, price: '9000000000000000000', timestamp: 1764720000000, tokenId: '3', txHash: '0xtx3', type: 'mint' },
  ]
  const profiles: Record<string, { name: string; hasClaimedName: boolean }> = {
    [BUYER_1]: { name: 'Alice', hasClaimedName: true },
    [BUYER_2]: { name: 'Bob#2222', hasClaimedName: false },
    [BUYER_3]: { name: 'Carol', hasClaimedName: true },
  }

  setDclHoldersFetchForTests(async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (urlStr === DCL_HOLDERS_SUBGRAPH_URL) {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string; variables?: Record<string, unknown> }
      if (payload.query.includes('ItemMeta')) {
        return new Response(JSON.stringify({
          data: {
            collection: { id: CONTRACT, name: 'Candy Collection', creator: CREATOR, managers: [] },
            items: [{
              id: `${CONTRACT}-${ITEM_ID}`,
              blockchainId: ITEM_ID,
              rarity: 'legendary',
              totalSupply: '3',
              maxSupply: '100',
              available: '97',
              itemType: 'wearable_v2',
              metadata: { wearable: { name: 'Candy Glasses' }, emote: null },
            }],
          },
        }))
      }
      if (payload.query.includes('ItemTokensPage')) {
        const cursor = Number(payload.variables?.issuedIdGt ?? 0)
        return new Response(JSON.stringify({ data: { nfts: nfts.filter((n) => Number(n.issuedId) > cursor) } }))
      }
      if (payload.query.includes('ItemMintsPage')) {
        const cursor = Number(payload.variables?.issuedIdGt ?? 0)
        return new Response(JSON.stringify({ data: { mints: mints.filter((m) => Number(m.searchIssuedId) > cursor) } }))
      }
      return new Response(JSON.stringify({ data: {} }))
    }
    if (urlStr === DCL_HOLDERS_PROFILES_URL) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { ids?: string[] }
      const out = (body.ids ?? [])
        .map((id) => (profiles[id.toLowerCase()] ? { avatars: [{ ethAddress: id.toLowerCase(), ...profiles[id.toLowerCase()] }] } : null))
        .filter(Boolean)
      return new Response(JSON.stringify(out))
    }
    if (urlStr.startsWith(`${DCL_HOLDERS_MARKETPLACE_URL}/v1/items`)) {
      return new Response(JSON.stringify({
        data: [{ itemId: ITEM_ID, name: 'Candy Glasses', category: 'wearable', rarity: 'legendary', thumbnail: 'https://peer.decentraland.org/candy.png', creator: CREATOR, available: 97 }],
        total: 1,
      }))
    }
    if (urlStr.startsWith(`${DCL_HOLDERS_MARKETPLACE_URL}/v1/sales`)) {
      return new Response(JSON.stringify({ data: sales, total: sales.length }))
    }
    return new Response('not found', { status: 404 })
  }, { pageDelayMs: 0 })
}

describe('LIV-332: Item Holders Allowlist Snapshots & Shareable Eligibility Page', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await resetDb()
    installMockFetch()
    setBeatPlatformCheckForTests('decentraland', async () => true)
    app = await testApp()
  })

  afterEach(async () => {
    setDclHoldersFetchForTests(null)
    setBeatPlatformCheckForTests('decentraland', undefined)
    await app.close()
  })

  it('freezes first-N snapshot for creator only, defaults shareable page OFF, supports checker vs list mode without prices, and revokes cleanly', async () => {
    const creator = await createUser({ wallet: CREATOR })
    const viewer = await createUser({ wallet: randomWallet() })

    // Bind public Virvi Proof handle to BUYER_1
    const [proofId] = await db
      .insert(identities)
      .values({ urn: 'urn:virvi:identity:00000000-0000-0000-0000-000000000101', ownerUserId: viewer.id, handle: 'alice-ok', displayName: 'Alice', genesisFingerprint: 'fp101', status: 'active' })
      .returning()
    await db.insert(identityBindings).values({
      identityId: proofId.id,
      kind: 'ethereum',
      externalId: BUYER_1,
      displayLabel: BUYER_1,
      status: 'active',
      verificationMethod: 'siwe_eip4361',
      archivedAt: null,
    })

    // Non-creator viewer cannot freeze a snapshot
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/snapshots`,
      headers: { authorization: `Bearer ${tokenFor(viewer)}` },
      payload: { view: 'history', firstN: 2 },
    })
    expect(forbidden.statusCode).toBe(403)
    expect(forbidden.json().error).toBe('creator_wallet_required')

    // Creator freezes First 2 buyers (private by default)
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/snapshots`,
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: { view: 'history', firstN: 2, title: 'Candy Glasses — First 2 Buyers' },
    })
    expect(createRes.statusCode).toBe(201)
    const snap = createRes.json().snapshot
    expect(snap).toMatchObject({
      title: 'Candy Glasses — First 2 Buyers',
      walletCount: 2,
      isPublic: false,
      publicMode: 'checker',
    })

    // While isPublic=false, public page & checker return 404
    expect((await app.inject({ method: 'GET', url: `/api/public/dcl-holders/${snap.slug}` })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/public/dcl-holders/${snap.slug}/check?wallet=${BUYER_1}` })).statusCode).toBe(404)

    // Creator turns public link ON (default privacy-preserving checker mode)
    const enableRes = await app.inject({
      method: 'PATCH',
      url: `/api/dcl/snapshots/${snap.id}`,
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: { isPublic: true },
    })
    expect(enableRes.statusCode).toBe(200)
    expect(enableRes.json().snapshot.isPublic).toBe(true)

    // Public metadata returns NO entries in checker mode (privacy-preserving!)
    const pubChecker = await app.inject({ method: 'GET', url: `/api/public/dcl-holders/${snap.slug}` })
    expect(pubChecker.statusCode).toBe(200)
    expect(pubChecker.json().snapshot.entries).toBeUndefined()
    expect(JSON.stringify(pubChecker.json())).not.toContain(BUYER_1)
    expect(JSON.stringify(pubChecker.json())).not.toContain('5000000000000000000')

    // Single-wallet eligibility check: BUYER_1 -> eligible #1; BUYER_3 -> not eligible
    const check1 = await app.inject({ method: 'GET', url: `/api/public/dcl-holders/${snap.slug}/check?wallet=${BUYER_1}` })
    expect(check1.statusCode).toBe(200)
    expect(check1.json()).toMatchObject({
      eligible: true,
      rank: 1,
      dclName: 'Alice',
      proofHandle: 'alice-ok',
      stillHolding: true,
      walletCount: 2,
    })

    const check3 = await app.inject({ method: 'GET', url: `/api/public/dcl-holders/${snap.slug}/check?wallet=${BUYER_3}` })
    expect(check3.statusCode).toBe(200)
    expect(check3.json()).toMatchObject({ eligible: false, rank: null })

    // Creator switches to opt-in public list mode -> shortened wallets + names only, NEVER full raw wallets or prices
    await app.inject({
      method: 'PATCH',
      url: `/api/dcl/snapshots/${snap.id}`,
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: { publicMode: 'list' },
    })
    const pubList = await app.inject({ method: 'GET', url: `/api/public/dcl-holders/${snap.slug}` })
    expect(pubList.statusCode).toBe(200)
    const entries = pubList.json().snapshot.entries
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ rank: 1, dclName: 'Alice', proofHandle: 'alice-ok', walletShort: '0xaaaa…aaaa' })
    expect(JSON.stringify(entries)).not.toContain(BUYER_1)
    expect(JSON.stringify(entries)).not.toContain('price')

    // Creator revokes snapshot -> public page shuts down immediately (404)
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/dcl/snapshots/${snap.id}`,
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
    })
    expect(revokeRes.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: `/api/public/dcl-holders/${snap.slug}` })).statusCode).toBe(404)
  })

  it('enforces an attached Item Holders snapshot allowlist on a Virvi Giveaway (allows eligible buyer, blocks outsider)', async () => {
    const creator = await createUser({ wallet: CREATOR })
    const eligibleVisitor = await createUser({ wallet: BUYER_1 })
    const outsiderVisitor = await createUser({ wallet: OUTSIDER })
    const { scene } = await createScene(creator)

    // Freeze First 2 buyers snapshot
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/snapshots`,
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: { view: 'history', firstN: 2, title: 'First 2 Buyers Allowlist' },
    })
    expect(createRes.statusCode).toBe(201)
    const snapId: string = createRes.json().snapshot.id

    // Create an enabled giveaway attached to the snapshot allowlist + linked to the scene
    const [gw] = await db
      .insert(giveaways)
      .values({
        ownerId: creator.id,
        name: 'Candy Glasses Bonus Reward',
        chain: 'polygon',
        enabled: true,
        walletAddress: randomWallet(),
        minPresentSeconds: 0,
        allowlistSnapshotId: snapId,
      })
      .returning()

    await db.insert(giveawayScenes).values({ giveawayId: gw.id, sceneId: scene.id })
    await db.insert(giveawayItems).values({
      giveawayId: gw.id,
      contractAddress: CONTRACT,
      itemId: ITEM_ID,
      name: 'Candy Glasses',
      mintState: 'ready',
      remaining: 50,
    })

    // Non-allowlisted wallet is refused with 403 not_on_allowlist
    await expect(
      trackGiveaway(
        scene.id,
        gw.id,
        { userId: outsiderVisitor.id, wallet: OUTSIDER, signInName: 'Outsider', platform: 'decentraland', ip: '1.2.3.4' },
        GIVEAWAY_CONSENT_VERSION,
      ),
    ).rejects.toMatchObject({ status: 403, code: 'not_on_allowlist' })

    // Allowlisted wallet (#1 buyer) succeeds cleanly!
    const tracked = await trackGiveaway(
      scene.id,
      gw.id,
      { userId: eligibleVisitor.id, wallet: BUYER_1, signInName: 'Alice', platform: 'decentraland', ip: '1.2.3.5' },
      GIVEAWAY_CONSENT_VERSION,
    )
    expect(tracked.giveaway.claim?.status).toBe('present')

    // Clearing allowlistSnapshotId opens the giveaway back up
    await db.update(giveaways).set({ allowlistSnapshotId: null }).where(eq(giveaways.id, gw.id))
    const outsiderAfterClear = await trackGiveaway(
      scene.id,
      gw.id,
      { userId: outsiderVisitor.id, wallet: OUTSIDER, signInName: 'Outsider', platform: 'decentraland', ip: '1.2.3.6' },
      GIVEAWAY_CONSENT_VERSION,
    )
    expect(outsiderAfterClear.giveaway.claim?.status).toBe('present')
  })
})
