import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { dclItemEvents, dclItemHolderSyncs, dclItemTokens, dclProfileCache } from '../src/db/schema.js'
import { formatWeiMana } from '../src/dcl-holders/reconcile.js'
import {
  DCL_HOLDERS_PROFILES_URL,
  DCL_HOLDERS_SUBGRAPH_URL,
  DclHoldersError,
  getCachedItemSnapshot,
  setDclHoldersFetchForTests,
  syncDclItem,
} from '../src/dcl-holders/sync.js'
import { resetDb } from './helpers/db.js'

const FIXTURE_DIR = resolve(import.meta.dirname, 'fixtures/dcl-holders')
const loadFixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURE_DIR, name), 'utf8'))

function createMockFetch(opts: {
  fixture: any
  salesDown?: boolean
  profilesDown?: boolean
  delayMs?: number
  onCall?: (kind: 'meta' | 'nfts' | 'mints' | 'items' | 'sales' | 'profiles', vars?: any) => void
}): typeof fetch {
  const { fixture, salesDown = false, profilesDown = false, delayMs = 0, onCall } = opts
  const allNfts: any[] = fixture.subgraphPages
    ? fixture.subgraphPages.flatMap((p: any) => p.nfts)
    : (fixture.subgraphNfts ?? [])
  const allMints: any[] = fixture.subgraphMints ?? []
  const allSales: any[] = fixture.marketplaceSales ?? []
  const allProfiles: any[] = fixture.catalystProfiles ?? []

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
    const urlStr = String(input)

    if (urlStr === DCL_HOLDERS_SUBGRAPH_URL) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      const q = String(body.query ?? '')
      const vars = body.variables ?? {}
      if (q.includes('ItemMeta')) {
        onCall?.('meta', vars)
        return new Response(
          JSON.stringify({
            data: {
              collection: {
                id: fixture.item.contractAddress,
                name: `${fixture.item.name} Collection`,
                creator: fixture.item.creator,
                managers: fixture.item.managers ?? [],
              },
              items: [
                {
                  id: `${fixture.item.contractAddress}-${fixture.item.itemId}`,
                  blockchainId: fixture.item.itemId,
                  rarity: fixture.item.rarity,
                  totalSupply: String(fixture.item.totalSupply ?? allNfts.length),
                  maxSupply: String(fixture.item.maxSupply ?? 100),
                  available: String(fixture.item.available ?? 0),
                  itemType: fixture.item.category === 'emote' ? 'emote_v1' : 'wearable_v2',
                  metadata:
                    fixture.item.category === 'emote'
                      ? { emote: { name: fixture.item.name } }
                      : { wearable: { name: fixture.item.name } },
                },
              ],
            },
          }),
        )
      }
      if (q.includes('ItemTokensPage')) {
        onCall?.('nfts', vars)
        const gt = Number(vars.issuedIdGt ?? 0)
        if (fixture.subgraphPages) {
          const matched = fixture.subgraphPages.find((p: any) => Number(p.issuedIdGt) === gt)
          return new Response(JSON.stringify({ data: { nfts: matched ? matched.nfts : [] } }))
        }
        const rows = allNfts.filter((n) => Number(n.issuedId) > gt).slice(0, Number(vars.first ?? 1000))
        return new Response(JSON.stringify({ data: { nfts: rows } }))
      }
      if (q.includes('ItemMintsPage')) {
        onCall?.('mints', vars)
        const gt = Number(vars.issuedIdGt ?? 0)
        const rows = allMints.filter((m) => Number(m.searchIssuedId) > gt).slice(0, Number(vars.first ?? 1000))
        return new Response(JSON.stringify({ data: { mints: rows } }))
      }
      return new Response(JSON.stringify({ data: {} }))
    }

    if (urlStr === DCL_HOLDERS_PROFILES_URL) {
      onCall?.('profiles')
      if (profilesDown) return new Response('down', { status: 503 })
      const body = JSON.parse(String(init?.body ?? '{}'))
      const want = new Set((body.ids ?? []).map((w: string) => w.toLowerCase()))
      const matched = allProfiles.filter((p) => want.has(String(p.avatars?.[0]?.ethAddress ?? '').toLowerCase()))
      return new Response(JSON.stringify(matched))
    }

    const url = new URL(urlStr)
    if (url.pathname.endsWith('/v1/items')) {
      onCall?.('items')
      return new Response(
        JSON.stringify({
          data: [
            {
              name: fixture.item.name,
              category: fixture.item.category,
              rarity: fixture.item.rarity,
              thumbnail: fixture.item.thumbnail,
              creator: fixture.item.creator,
              available: fixture.item.available,
            },
          ],
        }),
      )
    }

    if (url.pathname.endsWith('/v1/sales')) {
      onCall?.('sales')
      if (salesDown) return new Response('down', { status: 503 })
      const skip = Number(url.searchParams.get('skip') ?? 0)
      const first = Number(url.searchParams.get('first') ?? 1000)
      return new Response(JSON.stringify({ data: allSales.slice(skip, skip + first), total: allSales.length }))
    }

    return new Response('not found', { status: 404 })
  }) as typeof fetch
}

describe('LIV-326: Decentraland Item Holders backend sync, reconciliation & caching', () => {
  beforeEach(async () => {
    await resetDb()
  })

  afterEach(() => {
    setDclHoldersFetchForTests(null)
  })

  it('formats 18-decimal wei MANA strings cleanly without precision loss', () => {
    expect(formatWeiMana('20000000000000000000')).toBe('20')
    expect(formatWeiMana('39735630900492841030')).toBe('39.7356')
    expect(formatWeiMana('1500000000000000000')).toBe('1.5')
    expect(formatWeiMana('0')).toBe('0')
    expect(formatWeiMana(null)).toBeNull()
  })

  it('reconciles Profile A (creator self-mint + MarketplaceV5 primary sales) and caches profiles in Postgres', async () => {
    const fixture = loadFixture('a-modern-credits-emote.json')
    const calls: string[] = []
    setDclHoldersFetchForTests(createMockFetch({ fixture, onCall: (k) => calls.push(k) }))

    const res = await syncDclItem(fixture.item.contractAddress, fixture.item.itemId)
    expect(res.syncStatus).toBe('ready')
    expect(res.stale).toBe(false)
    expect(res.summary.itemName).toBe('Storybook Reading')
    expect(res.summary.totalMinted).toBe(6)
    expect(res.summary.burnedCount).toBe(0)
    expect(res.holders).toHaveLength(6)
    expect(res.events).toHaveLength(6)

    // #1 is creator_mint (free), #2..#6 are MarketplaceV5 primary_sale with exact MANA prices
    expect(res.events[0]).toMatchObject({
      issuedId: 1,
      eventType: 'creator_mint',
      dclName: 'CreatorAlice',
      hasClaimedName: true,
      priceMana: null,
      stillHoldingToken: true,
      stillHoldingAny: true,
    })
    expect(res.events[1]).toMatchObject({
      issuedId: 2,
      eventType: 'primary_sale',
      dclName: 'BuyerOne',
      hasClaimedName: true,
      priceMana: '39.2772',
      source: 'marketplace_api',
      stillHoldingToken: true,
    })
    expect(res.events[2]).toMatchObject({
      issuedId: 3,
      eventType: 'primary_sale',
      dclName: 'GuestTwo#4a12',
      hasClaimedName: false,
      priceMana: '38.7386',
    })
    // Buyer #4 has no Catalyst profile -> stored as null in dcl_profile_cache
    expect(res.events[3].dclName).toBeNull()

    const cachedProfiles = await db.select().from(dclProfileCache)
    expect(cachedProfiles).toHaveLength(6)

    // Second call within TTL uses Postgres snapshot with zero upstream calls
    const beforeCount = calls.length
    const cached = await syncDclItem(fixture.item.contractAddress, fixture.item.itemId)
    expect(calls.length).toBe(beforeCount)
    expect(cached.events).toHaveLength(6)
  })

  it('reconciles Profile B (secondary sales, P2P resale, multi-copy holder, and burned token exclusion)', async () => {
    const fixture = loadFixture('b-secondary-and-resold.json')
    setDclHoldersFetchForTests(createMockFetch({ fixture }))

    const res = await syncDclItem(fixture.item.contractAddress, fixture.item.itemId)
    expect(res.syncStatus).toBe('ready')
    expect(res.summary.totalMinted).toBe(5)
    expect(res.summary.burnedCount).toBe(1)
    expect(res.totalActiveTokens).toBe(4)

    // Burn address must NOT appear in active holders
    expect(res.holders.some((h) => h.wallet.endsWith('dead'))).toBe(false)
    // Multi-copy holder holds tokens #2 and #3
    const multi = res.holders.find((h) => h.dclName === 'DoubleCollector')
    expect(multi).toMatchObject({ quantity: 2, issuedIds: [2, 3], hasClaimedName: true })

    // 5 primary mints + 1 secondary order = 6 chronological events
    expect(res.events).toHaveLength(6)
    const token1Primary = res.events.find((e) => e.tokenId === '1' && e.eventType === 'primary_sale')!
    const token1Secondary = res.events.find((e) => e.tokenId === '1' && e.eventType === 'secondary_sale')!
    expect(token1Primary.stillHoldingToken).toBe(false)
    expect(token1Primary.stillHoldingAny).toBe(false)
    expect(token1Secondary.priceMana).toBe('30')
    expect(token1Secondary.stillHoldingToken).toBe(false)
    expect(token1Secondary.currentOwner).toBe('0xc000000000000000000000000000000000000099')

    // Token #4 buyer burned it -> stillHoldingToken: false
    const token4Primary = res.events.find((e) => e.tokenId === '4')!
    expect(token4Primary.stillHoldingToken).toBe(false)
    expect(token4Primary.stillHoldingAny).toBe(false)
  })

  it('reconciles Profile C (free creator & airdrop mints with zero /v1/sales)', async () => {
    const fixture = loadFixture('c-free-giveaway-airdrop.json')
    setDclHoldersFetchForTests(createMockFetch({ fixture }))

    const res = await syncDclItem(fixture.item.contractAddress, fixture.item.itemId)
    expect(res.syncStatus).toBe('ready')
    expect(res.events.map((e) => e.eventType)).toEqual(['creator_mint', 'airdrop_mint', 'airdrop_mint', 'creator_mint'])
    expect(res.events.every((e) => e.priceMana === null)).toBe(true)
    expect(res.events[1].dclName).toBe('UnclaimedFan')
    expect(res.events[1].hasClaimedName).toBe(false)
  })

  it('deduplicates concurrent syncs via single-flight lock, enforces refresh cooldown, and uses incremental mint cursor', async () => {
    const fixture = loadFixture('a-modern-credits-emote.json')
    let nftCalls = 0
    const mintCursors: number[] = []
    setDclHoldersFetchForTests(
      createMockFetch({
        fixture,
        delayMs: 25,
        onCall: (k, vars) => {
          if (k === 'nfts') nftCalls++
          if (k === 'mints') mintCursors.push(Number(vars?.issuedIdGt ?? 0))
        },
      }),
    )

    const t0 = new Date('2026-12-10T20:00:00Z')
    const [a, b] = await Promise.all([
      syncDclItem(fixture.item.contractAddress, fixture.item.itemId, { now: t0 }),
      syncDclItem(fixture.item.contractAddress, fixture.item.itemId, { now: t0 }),
    ])
    expect(nftCalls).toBe(1)
    expect(a.summary.syncId).toBe(b.summary.syncId)
    expect(mintCursors).toEqual([0])

    // Forced refresh 1 minute later hits 429 refresh_cooldown
    const t1 = new Date(t0.getTime() + 60_000)
    await expect(
      syncDclItem(fixture.item.contractAddress, fixture.item.itemId, { force: true, now: t1 }),
    ).rejects.toMatchObject({ status: 429, code: 'refresh_cooldown' })

    // Forced refresh 6 minutes later succeeds and uses incremental mint cursor (issuedIdGt = 6)
    const t2 = new Date(t0.getTime() + 6 * 60_000)
    const refreshed = await syncDclItem(fixture.item.contractAddress, fixture.item.itemId, { force: true, now: t2 })
    expect(refreshed.syncStatus).toBe('ready')
    expect(mintCursors).toEqual([0, 6])
    expect(refreshed.events).toHaveLength(6)
  })

  it('handles Profile D (>2,000-mint async sync) and persists 66-digit 256-bit tokenIds cleanly', async () => {
    const fixture = loadFixture('d-large-supply-paginated.json')
    const pageCursors: number[] = []
    setDclHoldersFetchForTests(
      createMockFetch({
        fixture,
        delayMs: 15,
        onCall: (k, vars) => {
          if (k === 'nfts') pageCursors.push(Number(vars?.issuedIdGt ?? 0))
        },
      }),
    )

    const first = await syncDclItem(fixture.item.contractAddress, fixture.item.itemId, {
      allowAsync: true,
      inlineThreshold: 1000,
      subgraphPageSize: 2,
    })
    expect(first.syncStatus).toBe('syncing')
    expect(first.retryAfterSeconds).toBe(5)

    // Wait for background sync to finish cleanly
    let snap = await getCachedItemSnapshot(fixture.item.contractAddress, fixture.item.itemId)
    for (let i = 0; i < 40 && snap?.syncStatus === 'syncing'; i++) {
      await new Promise((r) => setTimeout(r, 25))
      snap = await getCachedItemSnapshot(fixture.item.contractAddress, fixture.item.itemId)
    }

    expect(snap?.syncStatus).toBe('ready')
    expect(snap?.summary.totalMinted).toBe(6)
    const dbTokens = await db
      .select()
      .from(dclItemTokens)
      .where(eq(dclItemTokens.syncId, snap!.summary.syncId))
    expect(dbTokens).toHaveLength(6)
    expect(dbTokens.every((t) => t.tokenId.length > 60)).toBe(true)
    expect(pageCursors).toEqual([0, 1000, 2000, 2510])
  })

  it('degrades gracefully when Catalyst or Marketplace /v1/sales is down without misclassifying MarketplaceV5 purchases', async () => {
    const fixture = loadFixture('a-modern-credits-emote.json')
    setDclHoldersFetchForTests(createMockFetch({ fixture, profilesDown: true, salesDown: true }))

    const res = await syncDclItem(fixture.item.contractAddress, fixture.item.itemId)
    expect(res.syncStatus).toBe('partial')
    expect(res.summary.profilesUnavailable).toBe(true)
    expect(res.summary.salesUnavailable).toBe(true)
    // Token #1 is creator_mint, while #2..#6 (MarketplaceV5 minter) are STILL classified as primary_sale, never airdrop_mint!
    expect(res.events[0].eventType).toBe('creator_mint')
    expect(res.events.slice(1).every((e) => e.eventType === 'primary_sale')).toBe(true)
    expect(res.holders.every((h) => h.dclName === null)).toBe(true)

    // Check DB row status persisted as partial
    const [row] = await db.select().from(dclItemHolderSyncs).where(eq(dclItemHolderSyncs.id, res.summary.syncId))
    expect(row.status).toBe('partial')
    expect(row.profilesUnavailable).toBe(true)
    expect(row.salesUnavailable).toBe(true)

    const dbEvents = await db.select().from(dclItemEvents).where(eq(dclItemEvents.syncId, res.summary.syncId))
    expect(dbEvents).toHaveLength(6)
  })

  it('rejects invalid contract addresses and item IDs with 400 invalid_item_id', async () => {
    await expect(syncDclItem('not-an-address', '0')).rejects.toBeInstanceOf(DclHoldersError)
    await expect(syncDclItem('0x1111111111111111111111111111111111111111', '-1')).rejects.toMatchObject({
      status: 400,
      code: 'invalid_item_id',
    })
  })
})
