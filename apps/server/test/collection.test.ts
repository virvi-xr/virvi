import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  classifyGift,
  DCL_COLLECTIONS_SUBGRAPH,
  DCL_PROFILES_API,
  itemFromMarketplace,
  MAX_PER_WALLET,
  setCollectionFetchForTests,
} from '../src/collection/collection.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, tokenFor, randomWallet } from './helpers/factories.js'

/** The Collection page (LIV-160): what an account's own wallets hold on Decentraland, and who gifted what. */

const CONTRACT = '0xf6d8e606c862143556b342149a7fe0558c220375'

const nft = (owner: string, over: Record<string, unknown> = {}) => ({
  nft: {
    category: 'wearable', contractAddress: CONTRACT, tokenId: String(Math.floor(Math.random() * 1e12)),
    name: 'Polygon Thunder Earrings', image: 'https://peer.decentraland.org/x/thumbnail', network: 'MATIC', owner,
    data: { wearable: { category: 'earring', rarity: 'common' } }, ...over,
  },
})

describe('classifyGift (LIV-160)', () => {
  const me1 = '0x' + '1'.repeat(40)
  const me2 = '0x' + '2'.repeat(40)
  const friend = '0x' + 'a'.repeat(40)
  const own = new Set([me1, me2])

  it('recognizes a plain transfer from another wallet as a gift', () => {
    const res = classifyGift({
      ownWallets: own,
      transfer: { transferredFrom: friend, transferredAt: '1700000000', soldAt: null },
    })
    expect(res).toEqual({ from: friend, at: '2023-11-14T22:13:20.000Z', via: 'transfer' })
  })

  it('recognizes a transfer after an older sale as a gift, but excludes marketplace sales', () => {
    // Bought long ago (1600000000), later gifted via plain transfer (1700000000) -> gift
    expect(classifyGift({
      ownWallets: own,
      transfer: { transferredFrom: friend, transferredAt: '1700000000', soldAt: '1600000000' },
    })).toMatchObject({ from: friend, via: 'transfer' })

    // Latest transfer happened at the sale timestamp -> marketplace purchase, not a gift
    expect(classifyGift({
      ownWallets: own,
      transfer: { transferredFrom: friend, transferredAt: '1700000000', soldAt: '1700000000' },
    })).toBeNull()
  })

  it('excludes transfers between the account’s own linked wallets', () => {
    expect(classifyGift({
      ownWallets: own,
      transfer: { transferredFrom: me2, transferredAt: '1700000000', soldAt: null },
    })).toBeNull()
  })

  it('recognizes a free direct mint by someone else as a gift, but excludes self-mints and store purchases', () => {
    expect(classifyGift({
      ownWallets: own,
      mint: { minter: friend, timestamp: '1700000000', searchPrimarySalePrice: '0', searchIsStoreMinter: false },
    })).toEqual({ from: friend, at: '2023-11-14T22:13:20.000Z', via: 'mint' })

    // Self-mint
    expect(classifyGift({
      ownWallets: own,
      mint: { minter: me1, timestamp: '1700000000', searchPrimarySalePrice: '0', searchIsStoreMinter: false },
    })).toBeNull()

    // Store mint / paid primary sale / MarketplaceV5 / boughtInSale
    expect(classifyGift({
      ownWallets: own,
      mint: { minter: friend, timestamp: '1700000000', searchPrimarySalePrice: '1000000000000000000', searchIsStoreMinter: false },
    })).toBeNull()
    expect(classifyGift({
      ownWallets: own,
      mint: { minter: friend, timestamp: '1700000000', searchPrimarySalePrice: '0', searchIsStoreMinter: true },
    })).toBeNull()
    expect(classifyGift({
      ownWallets: own,
      mint: { minter: '0xe38ef22abe871513555cba89adfe45ab4f548ada', timestamp: '1700000000', searchPrimarySalePrice: null, searchIsStoreMinter: false },
    })).toBeNull()
    expect(classifyGift({
      ownWallets: own,
      mint: { minter: friend, timestamp: '1700000000', searchPrimarySalePrice: null, searchIsStoreMinter: false },
      boughtInSale: true,
    })).toBeNull()
  })
})

describe('collection', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const marketplaceCalls: string[] = []
  let subgraphCalls = 0
  let lastSubgraphQuery = ''
  let profileCalls = 0
  let pages: Record<string, unknown[]> = {}
  let salesByBuyer: Record<string, unknown[]> = {}
  let failing = new Set<string>()
  let subgraphByOwner: Record<string, { nfts?: unknown[]; mints?: unknown[] }> = {}
  let subgraphDown = false
  let profilesByWallet: Record<string, { name?: string; unclaimedName?: string }> = {}
  let profilesDown = false

  beforeEach(async () => {
    await resetDb()
    marketplaceCalls.length = 0
    subgraphCalls = 0
    lastSubgraphQuery = ''
    profileCalls = 0
    pages = {}
    salesByBuyer = {}
    failing = new Set()
    subgraphByOwner = {}
    subgraphDown = false
    profilesByWallet = {}
    profilesDown = false

    setCollectionFetchForTests(async (input, init) => {
      const urlStr = String(input)
      if (urlStr === DCL_COLLECTIONS_SUBGRAPH) {
        subgraphCalls++
        if (subgraphDown) return new Response('down', { status: 503 })
        const body = JSON.parse(String(init?.body ?? '{}'))
        lastSubgraphQuery = String(body.query ?? '')
        const owner = String(body.variables?.owner ?? '').toLowerCase()
        const data = subgraphByOwner[owner] ?? { nfts: [], mints: [] }
        return new Response(JSON.stringify({ data: { nfts: data.nfts ?? [], mints: data.mints ?? [] } }))
      }
      if (urlStr === DCL_PROFILES_API) {
        profileCalls++
        if (profilesDown) return new Response('down', { status: 503 })
        const body = JSON.parse(String(init?.body ?? '{}'))
        const ids: string[] = Array.isArray(body.ids) ? body.ids : []
        const out = ids
          .filter((id) => profilesByWallet[id.toLowerCase()])
          .map((id) => ({
            avatars: [{ ethAddress: id.toLowerCase(), ...profilesByWallet[id.toLowerCase()] }],
          }))
        return new Response(JSON.stringify(out))
      }
      const url = new URL(urlStr)
      if (url.pathname.endsWith('/v1/sales')) {
        const buyer = (url.searchParams.get('buyer') ?? '').toLowerCase()
        return new Response(JSON.stringify({ data: salesByBuyer[buyer] ?? [], total: (salesByBuyer[buyer] ?? []).length }))
      }
      marketplaceCalls.push(url.search)
      const owner = url.searchParams.get('owner')!
      if (failing.has(owner)) return new Response('busy', { status: 503 })
      const skip = Number(url.searchParams.get('skip'))
      const first = Number(url.searchParams.get('first'))
      return new Response(JSON.stringify({ data: (pages[owner] ?? []).slice(skip, skip + first), total: (pages[owner] ?? []).length }))
    })
    app = await testApp()
  })
  afterEach(async () => { setCollectionFetchForTests(null); await app.close() })
  const get = (u: Parameters<typeof tokenFor>[0], query = '') =>
    app.inject({ method: 'GET', url: `/api/collection${query}`, headers: { authorization: `Bearer ${tokenFor(u)}` } })

  it('reads a Marketplace row into an item, and drops what the page does not show', () => {
    const w = '0x' + 'a'.repeat(40)
    expect(itemFromMarketplace(nft(w, { tokenId: '42' }), w)).toEqual({
      id: `${CONTRACT}-42`, kind: 'wearable', name: 'Polygon Thunder Earrings', image: 'https://peer.decentraland.org/x/thumbnail',
      rarity: 'common', slot: 'earring', network: 'MATIC', contractAddress: CONTRACT, tokenId: '42', wallet: w,
      url: `https://decentraland.org/marketplace/contracts/${CONTRACT}/tokens/42`,
    })
    expect(itemFromMarketplace(nft(w, { category: 'ens', name: 'Sam', network: 'ETHEREUM', data: { ens: { subdomain: 'Sam' } } }), w)).toMatchObject({ kind: 'ens', name: 'Sam.dcl.eth', rarity: null, slot: null })
    expect(itemFromMarketplace(nft(w, { image: 'javascript:alert(1)' }), w)!.image).toBeNull()
    expect(itemFromMarketplace(nft(w, { category: 'something' }), w)).toBeNull()
    expect(itemFromMarketplace(nft(w, { contractAddress: 'nope' }), w)).toBeNull()
    expect(itemFromMarketplace({ nope: 1 }, w)).toBeNull()
  })

  it("lists every verified wallet's items, pages through the Marketplace, and caches", async () => {
    const [w1, w2] = [randomWallet(), randomWallet()]
    const user = await createUser({ wallet: w1 })
    // a second verified wallet on the same account
    const { db } = await import('../src/db/connection.js')
    const { userAuthMethods } = await import('../src/db/schema.js')
    await db.insert(userAuthMethods).values({ userId: user.id, type: 'wallet', identifier: w2.toLowerCase(), metadata: { verified: true } })
    pages[w1.toLowerCase()] = Array.from({ length: 150 }, () => nft(w1.toLowerCase()))
    pages[w2.toLowerCase()] = [nft(w2.toLowerCase(), { category: 'emote', name: 'Wave', data: { emote: { category: 'dance', rarity: 'rare' } } })]
    const body = (await get(user)).json()
    expect(body.wallets.sort()).toEqual([w1.toLowerCase(), w2.toLowerCase()].sort())
    expect(body.items).toHaveLength(151)
    expect(body.items.find((i: any) => i.kind === 'emote')).toMatchObject({ name: 'Wave', wallet: w2.toLowerCase(), rarity: 'rare', slot: 'dance' })
    expect(body.unavailable).toEqual([])
    expect(marketplaceCalls.length).toBe(3) // 2 pages for the first wallet, 1 for the second
    expect(subgraphCalls).toBe(2)
    await get(user)
    expect(marketplaceCalls.length).toBe(3) // cached
    expect(subgraphCalls).toBe(2) // cached
  })

  it('attributes gifts from transfers and free direct mints, resolves Decentraland and Virvi sender names, and excludes sales and own-wallet moves', async () => {
    const [w1, w2] = [randomWallet().toLowerCase(), randomWallet().toLowerCase()]
    const senderA = randomWallet().toLowerCase()
    const senderB = randomWallet().toLowerCase()
    const user = await createUser({ wallet: w1, name: 'Receiver' })
    await createUser({ wallet: senderA, name: 'Sam Virvi' })
    const { db } = await import('../src/db/connection.js')
    const { userAuthMethods } = await import('../src/db/schema.js')
    await db.insert(userAuthMethods).values({ userId: user.id, type: 'wallet', identifier: w2, metadata: { verified: true } })

    pages[w1] = [
      nft(w1, { tokenId: '1', name: 'Gifted Jacket' }),
      nft(w1, { tokenId: '2', name: 'Creator Gift Hat' }),
      nft(w1, { tokenId: '3', name: 'Bought Boots' }),
      nft(w1, { tokenId: '4', name: 'Moved From Own Wallet' }),
    ]
    subgraphByOwner[w1] = {
      nfts: [
        { contractAddress: CONTRACT, tokenId: '1', transferredFrom: senderA, transferredAt: '1700000000', soldAt: null },
        { contractAddress: CONTRACT, tokenId: '3', transferredFrom: senderB, transferredAt: '1700000000', soldAt: '1700000000' },
        { contractAddress: CONTRACT, tokenId: '4', transferredFrom: w2, transferredAt: '1700000000', soldAt: null },
      ],
      mints: [
        { minter: senderB, timestamp: '1700000500', searchPrimarySalePrice: '0', searchIsStoreMinter: false, nft: { contractAddress: CONTRACT, tokenId: '2' } },
      ],
    }
    profilesByWallet[senderA] = { name: 'SamDCL' }
    profilesByWallet[senderB] = { unclaimedName: 'CreatorB' }

    const body = (await get(user)).json()
    const byName = Object.fromEntries(body.items.map((i: any) => [i.name, i]))

    expect(byName['Gifted Jacket'].gift).toEqual({
      from: senderA,
      dclName: 'SamDCL',
      virviName: 'Sam Virvi',
      at: '2023-11-14T22:13:20.000Z',
      via: 'transfer',
    })
    expect(byName['Creator Gift Hat'].gift).toEqual({
      from: senderB,
      dclName: 'CreatorB',
      virviName: null,
      at: '2023-11-14T22:21:40.000Z',
      via: 'mint',
    })
    expect(byName['Bought Boots'].gift).toBeUndefined()
    expect(byName['Moved From Own Wallet'].gift).toBeUndefined()
    expect(body.giftsUnavailable).toBeUndefined()
    expect(lastSubgraphQuery).not.toContain('transferredFrom')
    expect(profileCalls).toBe(1)

    // Repeat call uses profile + gift cache
    await get(user)
    expect(profileCalls).toBe(1)
  })

  it('excludes MarketplaceV5 / /v1/sales paid primary purchases from gift attribution', async () => {
    const w = randomWallet().toLowerCase()
    const customMinter = randomWallet().toLowerCase()
    const user = await createUser({ wallet: w })
    pages[w] = [
      nft(w, { tokenId: '20', name: 'MarketplaceV5 Emote' }),
      nft(w, { tokenId: '21', name: 'Sales API Emote' }),
    ]
    subgraphByOwner[w] = {
      mints: [
        { minter: '0xe38ef22abe871513555cba89adfe45ab4f548ada', timestamp: '1796921585', searchPrimarySalePrice: null, searchIsStoreMinter: false, nft: { contractAddress: CONTRACT, tokenId: '20', soldAt: null } },
        { minter: customMinter, timestamp: '1796921590', searchPrimarySalePrice: null, searchIsStoreMinter: false, nft: { contractAddress: CONTRACT, tokenId: '21', soldAt: null } },
      ],
    }
    salesByBuyer[w] = [{ contractAddress: CONTRACT, tokenId: '21', buyer: w, type: 'mint', price: '39000000000000000000' }]

    const body = (await get(user)).json()
    expect(body.items.every((i: any) => i.gift === undefined)).toBe(true)
    expect(body.giftsUnavailable).toBeUndefined()
  })

  it('degrades gracefully when subgraph or profiles API fails without breaking the page', async () => {
    const w = randomWallet().toLowerCase()
    const user = await createUser({ wallet: w })
    pages[w] = [nft(w, { tokenId: '10', name: 'Safe Item' })]
    subgraphDown = true

    const body = (await get(user)).json()
    expect(body.items).toHaveLength(1)
    expect(body.items[0].name).toBe('Safe Item')
    expect(body.giftsUnavailable).toBe(true)

    // Profiles failure still keeps gift attribution with dclName: null
    setCollectionFetchForTests(async (input, init) => {
      const urlStr = String(input)
      if (urlStr === DCL_COLLECTIONS_SUBGRAPH) {
        return new Response(JSON.stringify({
          data: {
            nfts: [{ contractAddress: CONTRACT, tokenId: '10', transferredFrom: '0x' + '9'.repeat(40), transferredAt: '1700000000', soldAt: null }],
            mints: [],
          },
        }))
      }
      if (urlStr === DCL_PROFILES_API) return new Response('down', { status: 503 })
      const url = new URL(urlStr)
      if (url.pathname.endsWith('/v1/sales')) return new Response(JSON.stringify({ data: [], total: 0 }))
      const owner = url.searchParams.get('owner')!
      return new Response(JSON.stringify({ data: pages[owner] ?? [] }))
    })
    const body2 = (await get(user)).json()
    expect(body2.items[0].gift).toEqual({
      from: '0x' + '9'.repeat(40),
      dclName: null,
      virviName: null,
      at: '2023-11-14T22:13:20.000Z',
      via: 'transfer',
    })
  })

  it("never shows another account's wallets or items even if query params try to override", async () => {
    const [wA, wB] = [randomWallet().toLowerCase(), randomWallet().toLowerCase()]
    const userA = await createUser({ wallet: wA })
    await createUser({ wallet: wB })
    pages[wA] = [nft(wA, { tokenId: '1', name: 'A Item' })]
    pages[wB] = [nft(wB, { tokenId: '2', name: 'B Secret Item' })]

    const body = (await get(userA, `?owner=${wB}&wallet=${wB}`)).json()
    expect(body.wallets).toEqual([wA])
    expect(body.items.map((i: any) => i.name)).toEqual(['A Item'])
  })

  it("never shows another owner's item, and a wallet the Marketplace can't answer for is listed as unavailable", async () => {
    const [w1, w2] = [randomWallet(), randomWallet()]
    const user = await createUser({ wallet: w1 })
    const { db } = await import('../src/db/connection.js')
    const { userAuthMethods } = await import('../src/db/schema.js')
    await db.insert(userAuthMethods).values({ userId: user.id, type: 'wallet', identifier: w2.toLowerCase(), metadata: { verified: true } })
    pages[w1.toLowerCase()] = [nft(w1.toLowerCase()), nft('0x' + 'b'.repeat(40))]
    failing.add(w2.toLowerCase())
    const body = (await get(user)).json()
    expect(body.items).toHaveLength(1)
    expect(body.unavailable).toEqual([w2.toLowerCase()])
  })

  it('stops at the per-wallet cap and says so', async () => {
    const w = randomWallet().toLowerCase()
    const user = await createUser({ wallet: w })
    pages[w] = Array.from({ length: MAX_PER_WALLET + 50 }, () => nft(w))
    const body = (await get(user)).json()
    expect(body.items).toHaveLength(MAX_PER_WALLET)
    expect(body.truncated).toEqual([w])
  })

  it('an account with no wallet has an empty collection; signed out is refused', async () => {
    const user = await createUser()
    expect((await get(user)).json()).toEqual({ wallets: [], items: [], unavailable: [], truncated: [] })
    expect((await app.inject({ method: 'GET', url: '/api/collection' })).statusCode).toBe(401)
    expect(marketplaceCalls).toEqual([])
  })
})
