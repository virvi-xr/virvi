import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { db } from '../src/db/connection.js'
import { apiKeys, identities, identityBindings, userAuthMethods } from '../src/db/schema.js'
import {
  DCL_HOLDERS_MARKETPLACE_URL,
  DCL_HOLDERS_PROFILES_URL,
  DCL_HOLDERS_SUBGRAPH_URL,
  setDclHoldersFetchForTests,
} from '../src/dcl-holders/sync.js'
import { encodeCsvCell, buildExportFilename } from '../src/dcl-holders/csv.js'
import { resetDb } from './helpers/db.js'
import { createUser, randomWallet, testApp, tokenFor } from './helpers/factories.js'

const CONTRACT = '0x0b9833b12fc4344e760121e40274d25805c6eefa'
const ITEM_ID = '0'
const STORE_MINTER = '0xe38ef22abe871513555cba89adfe45ab4f548ada'
const BURN_DEAD = '0x000000000000000000000000000000000000dead'

const CREATOR = '0x1111111111111111111111111111111111111111'
const MANAGER = '0x2222222222222222222222222222222222222222'
const BUYER_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BUYER_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const BUYER_C = '0xcccccccccccccccccccccccccccccccccccccccc'
const BUYER_D = '0xdddddddddddddddddddddddddddddddddddddddd'
const NEW_OWNER_E = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

interface MockState {
  profilesFail: boolean
  salesFail: boolean
  profiles: Record<string, { name: string; hasClaimedName: boolean; unclaimedName?: string }>
  nfts: Array<Record<string, unknown>>
  mints: Array<Record<string, unknown>>
  sales: Array<Record<string, unknown>>
}

function defaultMockState(): MockState {
  return {
    profilesFail: false,
    salesFail: false,
    profiles: {
      [CREATOR]: { name: 'CreatorQueen', hasClaimedName: true },
      [BUYER_A]: { name: '=CMD("calc")', hasClaimedName: false }, // malicious DCL profile name for CSV injection test
      [BUYER_B]: { name: 'Bob#1234', hasClaimedName: false },
      [BUYER_C]: { name: '+SUM(A1:A2)', hasClaimedName: true },
      [BUYER_D]: { name: '@ALERT(1)', hasClaimedName: false },
      [NEW_OWNER_E]: { name: 'Eve', hasClaimedName: true },
    },
    nfts: [
      // #1 creator self-mint (still held by creator)
      { tokenId: '1', issuedId: '1', owner: { address: CREATOR }, createdAt: '1764547200', soldAt: null, transferredAt: '1764547200' },
      // #2 bought by BUYER_A (still held by BUYER_A)
      { tokenId: '2', issuedId: '2', owner: { address: BUYER_A }, createdAt: '1764633600', soldAt: '1764633600', transferredAt: '1764633600' },
      // #3 second copy bought by BUYER_A (still held by BUYER_A)
      { tokenId: '3', issuedId: '3', owner: { address: BUYER_A }, createdAt: '1764720000', soldAt: '1764720000', transferredAt: '1764720000' },
      // #4 bought by BUYER_B then sold on secondary to NEW_OWNER_E
      { tokenId: '4', issuedId: '4', owner: { address: NEW_OWNER_E }, createdAt: '1764806400', soldAt: '1764979200', transferredAt: '1764979200' },
      // #5 bought by BUYER_C (still held by BUYER_C)
      { tokenId: '5', issuedId: '5', owner: { address: BUYER_C }, createdAt: '1764892800', soldAt: '1764892800', transferredAt: '1764892800' },
      // #6 bought by BUYER_D then burned
      { tokenId: '6', issuedId: '6', owner: { address: BURN_DEAD }, createdAt: '1764979200', soldAt: '1764979200', transferredAt: '1765065600' },
    ],
    mints: [
      { searchTokenId: '1', searchIssuedId: '1', beneficiary: CREATOR, minter: CREATOR, timestamp: '1764547200', searchPrimarySalePrice: null, searchIsStoreMinter: false },
      { searchTokenId: '2', searchIssuedId: '2', beneficiary: BUYER_A, minter: STORE_MINTER, timestamp: '1764633600', searchPrimarySalePrice: null, searchIsStoreMinter: false },
      { searchTokenId: '3', searchIssuedId: '3', beneficiary: BUYER_A, minter: STORE_MINTER, timestamp: '1764720000', searchPrimarySalePrice: null, searchIsStoreMinter: false },
      { searchTokenId: '4', searchIssuedId: '4', beneficiary: BUYER_B, minter: STORE_MINTER, timestamp: '1764806400', searchPrimarySalePrice: null, searchIsStoreMinter: false },
      { searchTokenId: '5', searchIssuedId: '5', beneficiary: BUYER_C, minter: STORE_MINTER, timestamp: '1764892800', searchPrimarySalePrice: null, searchIsStoreMinter: false },
      { searchTokenId: '6', searchIssuedId: '6', beneficiary: BUYER_D, minter: STORE_MINTER, timestamp: '1764979200', searchPrimarySalePrice: null, searchIsStoreMinter: false },
    ],
    sales: [
      { id: 'sale-2', buyer: BUYER_A, seller: CREATOR, price: '5000000000000000000', timestamp: 1764633600000, tokenId: '2', txHash: '0xtx2', type: 'mint' },
      { id: 'sale-3', buyer: BUYER_A, seller: CREATOR, price: '5000000000000000000', timestamp: 1764720000000, tokenId: '3', txHash: '0xtx3', type: 'mint' },
      { id: 'sale-4', buyer: BUYER_B, seller: CREATOR, price: '5500000000000000000', timestamp: 1764806400000, tokenId: '4', txHash: '0xtx4', type: 'mint' },
      { id: 'sale-5', buyer: BUYER_C, seller: CREATOR, price: '6000000000000000000', timestamp: 1764892800000, tokenId: '5', txHash: '0xtx5', type: 'mint' },
      { id: 'sale-6', buyer: BUYER_D, seller: CREATOR, price: '6000000000000000000', timestamp: 1764979200000, tokenId: '6', txHash: '0xtx6', type: 'mint' },
      // Secondary resale of #4 from BUYER_B -> NEW_OWNER_E
      { id: 'sale-sec-4', buyer: NEW_OWNER_E, seller: BUYER_B, price: '9250000000000000000', timestamp: 1764979200000, tokenId: '4', txHash: '0xtxsec4', type: 'order' },
    ],
  }
}

function installMockFetch(state: MockState) {
  setDclHoldersFetchForTests(async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

    if (urlStr === DCL_HOLDERS_SUBGRAPH_URL) {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string; variables?: Record<string, unknown> }
      const q = payload.query
      if (q.includes('CreatorCollections')) {
        const w = String(payload.variables?.w ?? '').toLowerCase()
        const col = { id: CONTRACT, name: 'Candy Collection', creator: CREATOR, managers: [MANAGER] }
        return new Response(JSON.stringify({
          data: {
            created: w === CREATOR ? [col] : [],
            managed: w === MANAGER ? [col] : [],
          },
        }))
      }
      if (q.includes('ItemMeta')) {
        const c = String(payload.variables?.contract ?? '').toLowerCase()
        const id = String(payload.variables?.itemId ?? '')
        if (c !== CONTRACT || id !== ITEM_ID) {
          return new Response(JSON.stringify({ data: { collection: null, items: [] } }))
        }
        return new Response(JSON.stringify({
          data: {
            collection: { id: CONTRACT, name: 'Candy Collection', creator: CREATOR, managers: [MANAGER] },
            items: [{
              id: `${CONTRACT}-${ITEM_ID}`,
              blockchainId: ITEM_ID,
              rarity: 'legendary',
              totalSupply: String(state.nfts.length),
              maxSupply: '100',
              available: '94',
              itemType: 'wearable_v2',
              metadata: { wearable: { name: 'Candy Glasses' }, emote: null },
            }],
          },
        }))
      }
      if (q.includes('ItemTokensPage')) {
        const cursor = Number(payload.variables?.issuedIdGt ?? 0)
        const first = Number(payload.variables?.first ?? 1000)
        const rows = state.nfts.filter((n) => Number(n.issuedId) > cursor).slice(0, first)
        return new Response(JSON.stringify({ data: { nfts: rows } }))
      }
      if (q.includes('ItemMintsPage')) {
        const cursor = Number(payload.variables?.issuedIdGt ?? 0)
        const first = Number(payload.variables?.first ?? 1000)
        const rows = state.mints.filter((m) => Number(m.searchIssuedId) > cursor).slice(0, first)
        return new Response(JSON.stringify({ data: { mints: rows } }))
      }
      return new Response(JSON.stringify({ data: {} }))
    }

    if (urlStr === DCL_HOLDERS_PROFILES_URL) {
      if (state.profilesFail) return new Response('unavailable', { status: 503 })
      const body = JSON.parse(String(init?.body ?? '{}')) as { ids?: string[] }
      const out = (body.ids ?? [])
        .map((id) => {
          const p = state.profiles[id.toLowerCase()]
          if (!p) return null
          return { avatars: [{ ethAddress: id.toLowerCase(), ...p }] }
        })
        .filter(Boolean)
      return new Response(JSON.stringify(out))
    }

    if (urlStr.startsWith(`${DCL_HOLDERS_MARKETPLACE_URL}/v1/items`)) {
      const u = new URL(urlStr)
      const c = (u.searchParams.get('contractAddress') ?? '').toLowerCase()
      const itemId = u.searchParams.get('itemId')
      if (c !== CONTRACT || (itemId !== null && itemId !== ITEM_ID)) {
        return new Response(JSON.stringify({ data: [], total: 0 }))
      }
      return new Response(JSON.stringify({
        data: [{
          itemId: ITEM_ID,
          name: 'Candy Glasses',
          category: 'wearable',
          rarity: 'legendary',
          thumbnail: 'https://peer.decentraland.org/content/candy-glasses.png',
          creator: CREATOR,
          available: 94,
          price: '5000000000000000000',
          isOnSale: true,
        }],
        total: 1,
      }))
    }

    if (urlStr.startsWith(`${DCL_HOLDERS_MARKETPLACE_URL}/v1/sales`)) {
      if (state.salesFail) return new Response('upstream error', { status: 503 })
      const u = new URL(urlStr)
      const skip = Number(u.searchParams.get('skip') ?? 0)
      const first = Number(u.searchParams.get('first') ?? 1000)
      return new Response(JSON.stringify({
        data: state.sales.slice(skip, skip + first),
        total: state.sales.length,
      }))
    }

    return new Response('not found', { status: 404 })
  }, { pageDelayMs: 0 })
}

describe('Decentraland Item Holders API, Permissions, Privacy & CSV Export (LIV-327–LIV-331)', () => {
  let app: FastifyInstance
  let mock: MockState

  beforeEach(async () => {
    await resetDb()
    mock = defaultMockState()
    installMockFetch(mock)
    app = await testApp()
  })

  afterEach(async () => {
    setDclHoldersFetchForTests(null)
    await app.close()
  })

  it('resolves valid Marketplace URLs, Polygon URNs, and shorthands while rejecting invalid or SSRF inputs', async () => {
    const user = await createUser()
    const headers = { authorization: `Bearer ${tokenFor(user)}` }

    const okInputs = [
      `https://decentraland.org/marketplace/contracts/${CONTRACT}/items/0`,
      `https://market.decentraland.org/contracts/${CONTRACT.toUpperCase()}/items/0?section=wearables`,
      `urn:decentraland:matic:collections-v2:${CONTRACT}:0`,
      `${CONTRACT}:0`,
    ]
    for (const input of okInputs) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/dcl/items/resolve?input=${encodeURIComponent(input)}`,
        headers,
      })
      expect(res.statusCode).toBe(200)
      expect(res.headers['cache-control']).toBe('private, no-store')
      expect(res.json()).toEqual({ network: 'MATIC', contractAddress: CONTRACT, itemId: '0' })
    }

    const badInputs = [
      'http://decentraland.org/marketplace/contracts/0x0b9833b12fc4344e760121e40274d25805c6eefa/items/0',
      'https://evil.example/marketplace/contracts/0x0b9833b12fc4344e760121e40274d25805c6eefa/items/0',
      'https://169.254.169.254/latest/meta-data',
      'urn:decentraland:ethereum:collections-v1:0x0b9833b12fc4344e760121e40274d25805c6eefa:0',
      'not-a-valid-item',
    ]
    for (const input of badInputs) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/dcl/items/resolve?input=${encodeURIComponent(input)}`,
        headers,
      })
      expect(res.statusCode).toBe(400)
      expect(res.json().error).toBe('invalid_item_url')
    }
  })

  it('rejects unauthenticated, guest/trial, scene-pass, and API-key callers (LIV-327)', async () => {
    const user = await createUser({ wallet: CREATOR })

    // Unauthenticated
    const unauth = await app.inject({ method: 'GET', url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/holders` })
    expect(unauth.statusCode).toBe(401)

    // Guest JWT rejected with 401 by auth middleware
    const guestToken = tokenFor(user, { guest: true })
    const guestRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/holders`,
      headers: { authorization: `Bearer ${guestToken}` },
    })
    expect(guestRes.statusCode).toBe(401)

    // Trial and scene-pass JWTs rejected (401/403)
    for (const extra of [
      { kind: 'trial', trial: true },
      { kind: 'scene', sceneId: '00000000-0000-0000-0000-000000000001' },
    ]) {
      const token = tokenFor(user, extra)
      const res = await app.inject({
        method: 'GET',
        url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/holders`,
        headers: { authorization: `Bearer ${token}` },
      })
      expect([401, 403]).toContain(res.statusCode)
    }

    // API key rejected
    const rawKey = 'virvi_test_dcl_holders_key_000000000001'
    const keyHash = createHash('sha256').update(rawKey).digest('hex')
    await db.insert(apiKeys).values({
      userId: user.id,
      name: 'Test Key',
      keyPrefix: 'virvi_test',
      keyHash,
      scopes: ['full'],
    })
    const apiKeyRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/holders`,
      headers: { authorization: `Bearer ${rawKey}` },
    })
    expect(apiKeyRes.statusCode).toBe(403)
    expect(apiKeyRes.json().error).toBe('account_required')
  })

  it('lists creator and manager Polygon collections while excluding unverified wallets', async () => {
    const creatorUser = await createUser({ wallet: CREATOR })
    const managerUser = await createUser({ wallet: MANAGER })
    const unverifiedUser = await createUser()
    await db.insert(userAuthMethods).values({
      userId: unverifiedUser.id,
      type: 'wallet',
      identifier: CREATOR,
      metadata: { verified: false },
    })

    const creatorRes = await app.inject({
      method: 'GET',
      url: '/api/dcl/creator/collections',
      headers: { authorization: `Bearer ${tokenFor(creatorUser)}` },
    })
    expect(creatorRes.statusCode).toBe(200)
    expect(creatorRes.json().hasVerifiedWallet).toBe(true)
    expect(creatorRes.json().items).toHaveLength(1)
    expect(creatorRes.json().items[0]).toMatchObject({
      contractAddress: CONTRACT,
      itemId: ITEM_ID,
      name: 'Candy Glasses',
      category: 'wearable',
      rarity: 'legendary',
    })

    const managerRes = await app.inject({
      method: 'GET',
      url: '/api/dcl/creator/collections',
      headers: { authorization: `Bearer ${tokenFor(managerUser)}` },
    })
    expect(managerRes.statusCode).toBe(200)
    expect(managerRes.json().items).toHaveLength(1)

    const unverifiedRes = await app.inject({
      method: 'GET',
      url: '/api/dcl/creator/collections',
      headers: { authorization: `Bearer ${tokenFor(unverifiedUser)}` },
    })
    expect(unverifiedRes.statusCode).toBe(200)
    expect(unverifiedRes.json().hasVerifiedWallet).toBe(false)
    expect(unverifiedRes.json().items).toEqual([])
  })

  it('allows any signed-in user to inspect holders & history, gates CSV export to verified creator/manager, and attaches ONLY active public Virvi Proof handles without leaking PII', async () => {
    const viewer = await createUser({ email: 'viewer-secret@example.com', wallet: randomWallet() })
    const creator = await createUser({ email: 'creator-secret@example.com', wallet: CREATOR })
    const manager = await createUser({ email: 'manager-secret@example.com', wallet: MANAGER })

    // Create 3 Virvi Proof identities + bindings for BUYER_A (active public), BUYER_B (archived/hidden), BUYER_C (revoked), NEW_OWNER_E (retired identity)
    const [idActive, idArchived, idRevoked, idRetired] = await db
      .insert(identities)
      .values([
        { urn: 'urn:virvi:identity:00000000-0000-0000-0000-0000000000a1', ownerUserId: viewer.id, handle: 'alice-proof', displayName: 'Alice Public', genesisFingerprint: 'fp1', status: 'active' },
        { urn: 'urn:virvi:identity:00000000-0000-0000-0000-0000000000b2', ownerUserId: viewer.id, handle: 'bob-hidden', displayName: 'Bob Hidden', genesisFingerprint: 'fp2', status: 'active' },
        { urn: 'urn:virvi:identity:00000000-0000-0000-0000-0000000000c3', ownerUserId: viewer.id, handle: 'carol-revoked', displayName: 'Carol Revoked', genesisFingerprint: 'fp3', status: 'active' },
        { urn: 'urn:virvi:identity:00000000-0000-0000-0000-0000000000e5', ownerUserId: viewer.id, handle: 'eve-retired', displayName: 'Eve Retired', genesisFingerprint: 'fp4', status: 'retired' },
      ])
      .returning()

    await db.insert(identityBindings).values([
      { identityId: idActive.id, kind: 'ethereum', externalId: BUYER_A, displayLabel: BUYER_A, status: 'active', verificationMethod: 'siwe_eip4361', archivedAt: null },
      { identityId: idArchived.id, kind: 'ethereum', externalId: BUYER_B, displayLabel: BUYER_B, status: 'active', verificationMethod: 'siwe_eip4361', archivedAt: new Date() },
      { identityId: idRevoked.id, kind: 'ethereum', externalId: BUYER_C, displayLabel: BUYER_C, status: 'revoked', verificationMethod: 'siwe_eip4361', archivedAt: null },
      { identityId: idRetired.id, kind: 'ethereum', externalId: NEW_OWNER_E, displayLabel: NEW_OWNER_E, status: 'active', verificationMethod: 'siwe_eip4361', archivedAt: null },
    ])

    // 1. Viewer CAN inspect holders (canExport: false)
    const holdersRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/holders`,
      headers: { authorization: `Bearer ${tokenFor(viewer)}` },
    })
    expect(holdersRes.statusCode).toBe(200)
    expect(holdersRes.headers['cache-control']).toBe('private, no-store')
    const holdersBody = holdersRes.json()
    expect(holdersBody.summary.canExport).toBe(false)
    expect(holdersBody.summary.accessRole).toBe('viewer')
    expect(holdersBody.summary.burnedCount).toBe(1) // #6 burned excluded from active holders
    expect(holdersBody.holders.map((h: any) => h.wallet)).not.toContain(BURN_DEAD)
    expect(holdersBody.holders[0]).toMatchObject({
      wallet: BUYER_A,
      quantity: 2,
      issuedIds: [2, 3],
      proofHandle: 'alice-proof',
      proofDisplayName: 'Alice Public',
    })
    // Archived, revoked, and retired Proof bindings must NOT leak
    const holderC = holdersBody.holders.find((h: any) => h.wallet === BUYER_C)
    const holderE = holdersBody.holders.find((h: any) => h.wallet === NEW_OWNER_E)
    expect(holderC.proofHandle).toBeNull()
    expect(holderE.proofHandle).toBeNull()

    // Zero private Virvi user fields anywhere in payload
    const serialized = JSON.stringify(holdersBody)
    expect(serialized).not.toContain('viewer-secret@example.com')
    expect(serialized).not.toContain('creator-secret@example.com')
    expect(serialized).not.toContain('ownerUserId')
    expect(serialized).not.toContain('bob-hidden')
    expect(serialized).not.toContain('carol-revoked')
    expect(serialized).not.toContain('eve-retired')

    // 2. Viewer is REFUSED CSV export (403 creator_wallet_required)
    const viewerExport = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/export.csv?view=holders`,
      headers: { authorization: `Bearer ${tokenFor(viewer)}` },
    })
    expect(viewerExport.statusCode).toBe(403)
    expect(viewerExport.json().error).toBe('creator_wallet_required')

    // 3. Creator AND Manager CAN export CSVs with formula-injection neutralization
    for (const actor of [creator, manager]) {
      const exp = await app.inject({
        method: 'GET',
        url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/export.csv?view=holders`,
        headers: { authorization: `Bearer ${tokenFor(actor)}` },
      })
      expect(exp.statusCode).toBe(200)
      expect(exp.headers['cache-control']).toBe('private, no-store')
      expect(exp.headers['x-content-type-options']).toBe('nosniff')
      expect(exp.headers['content-type']).toContain('text/csv')
      expect(exp.headers['content-disposition']).toMatch(/^attachment; filename="candy-glasses-holders-\d{4}-\d{2}-\d{2}\.csv"$/)
      const text = exp.body
      expect(text.startsWith('\uFEFFwallet,dcl_name,has_claimed_name,virvi_proof_handle,quantity,issued_ids,first_acquired_utc')).toBe(true)
      // Formula-injection payloads from DCL names must be single-quote escaped
      expect(text).toContain(`"'=CMD(""calc"")",false,alice-proof,2,2;3`)
      expect(text).toContain(`'+SUM(A1:A2),true,,1,5`)
      expect(text).not.toContain('creator-secret@example.com')
    }
  })

  it('ranks chronological buyers deterministically under defaults, First N, search, holding vs sold, multi-copy, and secondary toggles with exact CSV parity', async () => {
    const creator = await createUser({ wallet: CREATOR })
    const headers = { authorization: `Bearer ${tokenFor(creator)}` }

    // 1. Default history query: includeFreeMints=true, dedupeBuyers=true, includeSecondary=false
    // Order: #1 CREATOR (creator_mint), #2 BUYER_A (deduped from #2 & #3), #3 BUYER_B (sold), #4 BUYER_C (holding), #5 BUYER_D (burned/sold)
    const defRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/history`,
      headers,
    })
    expect(defRes.statusCode).toBe(200)
    const defBody = defRes.json()
    expect(defBody.summary.canExport).toBe(true)
    expect(defBody.summary.accessRole).toBe('creator')
    expect(defBody.events.map((e: any) => [e.rank, e.buyer, e.eventType, e.stillHoldingAny])).toEqual([
      [1, CREATOR, 'creator_mint', true],
      [2, BUYER_A, 'primary_sale', true],
      [3, BUYER_B, 'primary_sale', false],
      [4, BUYER_C, 'primary_sale', true],
      [5, BUYER_D, 'primary_sale', false],
    ])

    // 2. Paid primary sales only, unique buyers, still holding, first 2 -> BUYER_A (#1) and BUYER_C (#2)
    const queryStr = 'includeFreeMints=false&dedupeBuyers=true&holding=holding&firstN=2'
    const first2Res = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/history?${queryStr}`,
      headers,
    })
    expect(first2Res.statusCode).toBe(200)
    const first2 = first2Res.json()
    expect(first2.totalBeforeFirstN).toBe(2)
    expect(first2.events.map((e: any) => [e.rank, e.buyer, e.priceMana])).toEqual([
      [1, BUYER_A, '5'],
      [2, BUYER_C, '6'],
    ])

    // 3. Exact row-for-row parity between JSON history and CSV export
    const csvRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/export.csv?view=history&${queryStr}`,
      headers,
    })
    expect(csvRes.statusCode).toBe(200)
    expect(csvRes.headers['content-disposition']).toMatch(/candy-glasses-first-2-buyers-\d{4}-\d{2}-\d{2}\.csv"/)
    const csvLines = csvRes.body.replace(/^\uFEFF/, '').trim().split('\r\n')
    expect(csvLines).toHaveLength(3) // header + 2 rows
    expect(csvLines[1]).toContain(`1,${BUYER_A},`)
    expect(csvLines[2]).toContain(`2,${BUYER_C},`)

    // 4. Searching for BUYER_C inside full history preserves their TRUE chronological rank (#4), not #1!
    const searchRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/history?search=${BUYER_C.slice(0, 10)}`,
      headers,
    })
    expect(searchRes.statusCode).toBe(200)
    expect(searchRes.json().events).toHaveLength(1)
    expect(searchRes.json().events[0]).toMatchObject({ rank: 4, buyer: BUYER_C })

    // 5. Per-token view (dedupeBuyers=false) + includeSecondary=true includes BUYER_A's second copy AND NEW_OWNER_E's resale
    const allRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/history?dedupeBuyers=false&includeSecondary=true`,
      headers,
    })
    expect(allRes.statusCode).toBe(200)
    const allEvents = allRes.json().events
    expect(allEvents.filter((e: any) => e.buyer === BUYER_A)).toHaveLength(2)
    expect(allEvents.some((e: any) => e.buyer === NEW_OWNER_E && e.eventType === 'secondary_sale' && e.priceMana === '9.25')).toBe(true)

    // 6. Holding=sold filters to buyers who no longer hold (BUYER_B and BUYER_D)
    const soldRes = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/history?holding=sold`,
      headers,
    })
    expect(soldRes.statusCode).toBe(200)
    expect(soldRes.json().events.map((e: any) => e.buyer)).toEqual([BUYER_B, BUYER_D])

    // 7. Invalid date range rejected with 400
    const badRange = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/history?from=2026-12-10&to=2026-12-01`,
      headers,
    })
    expect(badRange.statusCode).toBe(400)
    expect(badRange.json().error).toBe('invalid_date_range')
  })

  it('enforces refresh cooldown (429 with Retry-After) and surfaces partial upstream outages cleanly', async () => {
    const user = await createUser({ wallet: CREATOR })
    const headers = { authorization: `Bearer ${tokenFor(user)}` }

    mock.profilesFail = true
    mock.salesFail = true

    const res = await app.inject({
      method: 'GET',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/holders`,
      headers,
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.syncStatus).toBe('partial')
    expect(body.summary.profilesUnavailable).toBe(true)
    expect(body.summary.salesUnavailable).toBe(true)
    expect(body.holders.length).toBeGreaterThan(0)

    // Immediate manual refresh hits cooldown
    const refreshRes = await app.inject({
      method: 'POST',
      url: `/api/dcl/items/${CONTRACT}/${ITEM_ID}/refresh`,
      headers,
    })
    expect(refreshRes.statusCode).toBe(429)
    expect(refreshRes.json().error).toBe('refresh_cooldown')
    expect(Number(refreshRes.headers['retry-after'])).toBeGreaterThan(0)
  })

  it('unit-tests CSV cell formula defense and filename sanitization', () => {
    expect(encodeCsvCell('=1+1')).toBe("'=1+1")
    expect(encodeCsvCell('+CMD()')).toBe("'+CMD()")
    expect(encodeCsvCell('-2+3')).toBe("'-2+3")
    expect(encodeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(encodeCsvCell('  =evil')).toBe("'  =evil")
    expect(encodeCsvCell('Hello, "World"')).toBe('"Hello, ""World"""')
    expect(encodeCsvCell('plain')).toBe('plain')

    const fn = buildExportFilename({
      itemName: 'Candy Glasses ✨ / Promo!',
      contractAddress: CONTRACT,
      itemId: '0',
      view: 'history',
      firstN: 8,
      now: new Date('2026-12-12T12:00:00Z'),
    })
    expect(fn).toBe('candy-glasses-promo-first-8-buyers-2026-12-12.csv')
  })
})
