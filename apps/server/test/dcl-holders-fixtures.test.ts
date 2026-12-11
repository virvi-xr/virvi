import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FIXTURE_DIR = resolve(import.meta.dirname, 'fixtures/dcl-holders')
const ADDR_RE = /^0x[0-9a-f]{40}$/
const DECIMAL_UINT_RE = /^\d{1,78}$/

function load(name: string) {
  return JSON.parse(readFileSync(resolve(FIXTURE_DIR, name), 'utf8'))
}

describe('LIV-325: Decentraland Item Holders spike fixtures', () => {
  it('Profile A covers creator self-mint + modern MarketplaceV5/Credits primary sales joined via tokenId', () => {
    const f = load('a-modern-credits-emote.json')
    expect(f.item.network).toBe('MATIC')
    expect(f.item.category).toBe('emote')
    expect(f.subgraphNfts).toHaveLength(6)
    expect(f.subgraphMints).toHaveLength(6)
    expect(f.marketplaceSales).toHaveLength(5)
    // Token #1 is creator self-mint (excluded from /v1/sales), tokens #2..#6 are MarketplaceV5 paid primary sales
    const saleTokens = new Set(f.marketplaceSales.map((s: any) => s.tokenId))
    expect(saleTokens.has('1')).toBe(false)
    for (const id of ['2', '3', '4', '5', '6']) expect(saleTokens.has(id)).toBe(true)
    for (const n of f.subgraphNfts) {
      expect(ADDR_RE.test(n.owner.address)).toBe(true)
      expect(DECIMAL_UINT_RE.test(n.tokenId)).toBe(true)
    }
  })

  it('Profile B covers legacy CollectionStore sales, multi-copy buyer, secondary order, post-sale P2P transfer, and burned token', () => {
    const f = load('b-secondary-and-resold.json')
    expect(f.item.category).toBe('wearable')
    expect(f.item.managers).toHaveLength(1)
    const token1Nft = f.subgraphNfts.find((n: any) => n.tokenId === '1')
    const token1Primary = f.marketplaceSales.find((s: any) => s.tokenId === '1' && s.type === 'mint')
    const token1Secondary = f.marketplaceSales.find((s: any) => s.tokenId === '1' && s.type === 'order')
    expect(token1Primary).toBeTruthy()
    expect(token1Secondary).toBeTruthy()
    // Token #1 was bought primary, sold secondary, then transferred P2P so neither buyer currently holds it
    expect(token1Nft.owner.address).not.toBe(token1Primary.buyer)
    expect(token1Nft.owner.address).not.toBe(token1Secondary.buyer)
    // Token #4 is held by the 0x...dead burn address
    const burned = f.subgraphNfts.find((n: any) => n.tokenId === '4')
    expect(burned.owner.address).toBe('0x000000000000000000000000000000000000dead')
  })

  it('Profile C covers free giveaway/airdrop mints with zero /v1/sales and CSV formula-injection profile name', () => {
    const f = load('c-free-giveaway-airdrop.json')
    expect(f.marketplaceSales).toEqual([])
    expect(f.subgraphMints).toHaveLength(4)
    const names = f.catalystProfiles.map((p: any) => p.avatars[0].name)
    expect(names.some((n: string) => n.startsWith('='))).toBe(true)
  })

  it('Profile D covers >2,000-mint cursor pagination and 66-digit 256-bit ERC721CollectionV2 tokenIds (itemId >= 1)', () => {
    const f = load('d-large-supply-paginated.json')
    expect(f.item.totalSupply).toBeGreaterThan(2000)
    expect(f.subgraphPages).toHaveLength(3)
    const allNfts = f.subgraphPages.flatMap((p: any) => p.nfts)
    for (const n of allNfts) {
      expect(DECIMAL_UINT_RE.test(n.tokenId)).toBe(true)
      expect(n.tokenId.length).toBeGreaterThan(60)
      // Verify tokenId exceeds Number.MAX_SAFE_INTEGER (must be stored as TEXT, never JS number)
      expect(BigInt(n.tokenId)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER))
    }
    // Cursors strictly increase across pages
    expect(Number(f.subgraphPages[0].issuedIdGt)).toBeLessThan(Number(f.subgraphPages[1].issuedIdGt))
    expect(Number(f.subgraphPages[1].issuedIdGt)).toBeLessThan(Number(f.subgraphPages[2].issuedIdGt))
  })
})
