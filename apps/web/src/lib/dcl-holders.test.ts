import { describe, expect, it } from 'vitest'
import {
  buildExportCsvPath,
  buildHistoryQueryString,
  buildHoldersQueryString,
  DEFAULT_HISTORY_FILTERS,
  DEFAULT_HOLDERS_FILTERS,
  explorerAddressUrl,
  explorerTokenUrl,
  explorerTxUrl,
  extractUniqueWalletsFromHistory,
  extractUniqueWalletsFromHolders,
  groupCreatorItemsByCollection,
  itemHoldersErrorKey,
  parseDclItemInput,
  parseNftLookupInput,
} from './dcl-holders'

const CONTRACT = '0x0b9833b12fc4344e760121e40274d25805c6eefa'

describe('dcl-holders UI helpers & URL parser (LIV-329, LIV-330, LIV-331)', () => {
  it('parses Decentraland Marketplace URLs, Polygon v2 URNs, and contract:itemId shorthands', () => {
    expect(parseDclItemInput(`https://decentraland.org/marketplace/contracts/${CONTRACT}/items/0`)).toEqual({
      network: 'MATIC',
      contractAddress: CONTRACT,
      itemId: '0',
    })
    expect(parseDclItemInput(`https://market.decentraland.org/contracts/${CONTRACT.toUpperCase()}/items/42?foo=bar`)).toEqual({
      network: 'MATIC',
      contractAddress: CONTRACT,
      itemId: '42',
    })
    expect(parseDclItemInput(`urn:decentraland:matic:collections-v2:${CONTRACT}:7`)).toEqual({
      network: 'MATIC',
      contractAddress: CONTRACT,
      itemId: '7',
    })
    expect(parseDclItemInput(`${CONTRACT}:12`)).toEqual({
      network: 'MATIC',
      contractAddress: CONTRACT,
      itemId: '12',
    })
  })

  it('rejects non-DCL hosts, non-HTTPS URLs, credentials, and malformed inputs', () => {
    expect(parseDclItemInput(`http://decentraland.org/marketplace/contracts/${CONTRACT}/items/0`)).toBeNull()
    expect(parseDclItemInput(`https://decentraland.org.evil.com/marketplace/contracts/${CONTRACT}/items/0`)).toBeNull()
    expect(parseDclItemInput(`https://user:pass@decentraland.org/marketplace/contracts/${CONTRACT}/items/0`)).toBeNull()
    expect(parseDclItemInput('https://127.0.0.1/marketplace/contracts/0x1/items/0')).toBeNull()
    expect(parseDclItemInput('javascript:alert(1)')).toBeNull()
    expect(parseDclItemInput('')).toBeNull()
  })

  it('builds consistent query strings and export paths matching active filters', () => {
    expect(buildHoldersQueryString(DEFAULT_HOLDERS_FILTERS)).toBe('')
    expect(
      buildHoldersQueryString({ search: 'alice', minQuantity: 2, sort: 'earliest_asc', page: 2 }),
    ).toBe('?search=alice&minQuantity=2&sort=earliest_asc&page=2')

    const histQs = buildHistoryQueryString({
      ...DEFAULT_HISTORY_FILTERS,
      firstN: '8',
      holding: 'holding',
      from: '2026-12-01',
      to: '2026-12-10',
    })
    expect(histQs).toContain('firstN=8')
    expect(histQs).toContain('holding=holding')
    expect(histQs).toContain('includeFreeMints=true')
    expect(histQs).toContain('dedupeBuyers=true')
    expect(histQs).toContain('includeSecondary=false')

    const csvPath = buildExportCsvPath(
      CONTRACT,
      '0',
      'history',
      DEFAULT_HOLDERS_FILTERS,
      { ...DEFAULT_HISTORY_FILTERS, firstN: '8', holding: 'holding' },
    )
    expect(csvPath).toContain(`/api/dcl/items/${CONTRACT}/0/export.csv?`)
    expect(csvPath).toContain('view=history')
    expect(csvPath).toContain('firstN=8')
    expect(csvPath).toContain('holding=holding')
  })

  it('deduplicates wallets for Copy Wallets and groups creator items by collection', () => {
    expect(
      extractUniqueWalletsFromHolders([
        { wallet: '0xAAA', dclName: null, hasClaimedName: false, proofHandle: null, proofDisplayName: null, quantity: 2, issuedIds: [1, 2], firstAcquiredAt: null, latestAcquiredAt: null },
        { wallet: '0xaaa', dclName: null, hasClaimedName: false, proofHandle: null, proofDisplayName: null, quantity: 1, issuedIds: [3], firstAcquiredAt: null, latestAcquiredAt: null },
        { wallet: '0xBBB', dclName: null, hasClaimedName: false, proofHandle: null, proofDisplayName: null, quantity: 1, issuedIds: [4], firstAcquiredAt: null, latestAcquiredAt: null },
      ]),
    ).toEqual(['0xaaa', '0xbbb'])

    expect(
      extractUniqueWalletsFromHistory([
        { rank: 1, eventKey: '1', tokenId: '1', issuedId: 1, eventType: 'primary_sale', buyer: '0xAAA', dclName: null, hasClaimedName: false, proofHandle: null, proofDisplayName: null, sellerOrMinter: null, priceWeiMana: null, priceMana: null, txHash: null, occurredAt: '2026-12-01T00:00:00Z', source: 'subgraph', stillHoldingToken: true, stillHoldingAny: true, currentOwner: '0xaaa' },
        { rank: 2, eventKey: '2', tokenId: '2', issuedId: 2, eventType: 'primary_sale', buyer: '0xaaa', dclName: null, hasClaimedName: false, proofHandle: null, proofDisplayName: null, sellerOrMinter: null, priceWeiMana: null, priceMana: null, txHash: null, occurredAt: '2026-12-02T00:00:00Z', source: 'subgraph', stillHoldingToken: true, stillHoldingAny: true, currentOwner: '0xaaa' },
      ]),
    ).toEqual(['0xaaa'])

    const grouped = groupCreatorItemsByCollection([
      { network: 'MATIC', contractAddress: CONTRACT, collectionName: 'Candy', itemId: '0', name: 'Glasses', category: 'wearable', rarity: 'rare', thumbnail: null, available: 5, maxSupply: 10, totalMinted: 5, priceWeiMana: null, creator: '0x1', managers: [], isOnSale: true },
      { network: 'MATIC', contractAddress: CONTRACT, collectionName: 'Candy', itemId: '1', name: 'Hat', category: 'wearable', rarity: 'epic', thumbnail: null, available: 2, maxSupply: 10, totalMinted: 8, priceWeiMana: null, creator: '0x1', managers: [], isOnSale: true },
    ])
    expect(grouped).toHaveLength(1)
    expect(grouped[0].items).toHaveLength(2)

    expect(itemHoldersErrorKey('creator_wallet_required')).toBe('itemHolders.errCreatorWalletRequired')
    expect(itemHoldersErrorKey('not_an_nft_contract')).toBe('itemHolders.errNotNftContract')
    expect(itemHoldersErrorKey('refresh_cooldown')).toBe('itemHolders.errRefreshCooldown')
    expect(itemHoldersErrorKey('unknown_code')).toBe('itemHolders.errGeneric')
  })

  it('parses generic EVM NFT collection URLs, OpenSea links, explorer links, and bare contracts', () => {
    // OpenSea links
    expect(parseNftLookupInput(`https://opensea.io/assets/ethereum/${CONTRACT}`)).toEqual({
      network: 'ETHEREUM',
      contractAddress: CONTRACT,
      itemId: 'all',
    })
    expect(parseNftLookupInput(`https://opensea.io/assets/matic/${CONTRACT}/42`)).toEqual({
      network: 'POLYGON',
      contractAddress: CONTRACT,
      itemId: '42',
    })
    expect(parseNftLookupInput(`https://opensea.io/item/base/${CONTRACT}/7`)).toEqual({
      network: 'BASE',
      contractAddress: CONTRACT,
      itemId: '7',
    })

    // Explorer links
    expect(parseNftLookupInput(`https://etherscan.io/token/${CONTRACT}`)).toEqual({
      network: 'ETHEREUM',
      contractAddress: CONTRACT,
      itemId: 'all',
    })
    expect(parseNftLookupInput(`https://polygonscan.com/nft/${CONTRACT}/99`)).toEqual({
      network: 'POLYGON',
      contractAddress: CONTRACT,
      itemId: '99',
    })
    expect(parseNftLookupInput(`https://basescan.org/address/${CONTRACT}`)).toEqual({
      network: 'BASE',
      contractAddress: CONTRACT,
      itemId: 'all',
    })
    expect(parseNftLookupInput(`https://arbitrum.blockscout.com/token/${CONTRACT}/instance/5`)).toEqual({
      network: 'ARBITRUM',
      contractAddress: CONTRACT,
      itemId: '5',
    })
    expect(parseNftLookupInput(`https://optimistic.etherscan.io/token/${CONTRACT}?a=12`)).toEqual({
      network: 'OPTIMISM',
      contractAddress: CONTRACT,
      itemId: '12',
    })

    // Chain-prefixed and bare contract addresses
    expect(parseNftLookupInput(`base:${CONTRACT}`)).toEqual({
      network: 'BASE',
      contractAddress: CONTRACT,
      itemId: 'all',
    })
    expect(parseNftLookupInput(`eth:${CONTRACT}:3`)).toEqual({
      network: 'ETHEREUM',
      contractAddress: CONTRACT,
      itemId: '3',
    })
    expect(parseNftLookupInput(CONTRACT, { preferredNetwork: 'ETHEREUM', tokenIdOverride: '1' })).toEqual({
      network: 'ETHEREUM',
      contractAddress: CONTRACT,
      itemId: '1',
    })
    expect(parseNftLookupInput(CONTRACT)).toEqual({
      network: 'POLYGON',
      contractAddress: CONTRACT,
      itemId: 'all',
    })

    // Security rejections
    expect(parseNftLookupInput(`http://etherscan.io/token/${CONTRACT}`)).toBeNull()
    expect(parseNftLookupInput(`https://evil.com/token/${CONTRACT}`)).toBeNull()
    expect(parseNftLookupInput(`https://user:pass@etherscan.io/token/${CONTRACT}`)).toBeNull()
    expect(parseNftLookupInput(CONTRACT, { tokenIdOverride: 'not-a-number' })).toBeNull()

    // Multi-chain explorer helpers & query strings
    expect(explorerTokenUrl('ETHEREUM', CONTRACT, 'all')).toBe(`https://etherscan.io/token/${CONTRACT}`)
    expect(explorerTokenUrl('BASE', CONTRACT, '42')).toBe(`https://basescan.org/nft/${CONTRACT}/42`)
    expect(explorerAddressUrl('ARBITRUM', CONTRACT)).toBe(`https://arbiscan.io/address/${CONTRACT}`)
    expect(explorerTxUrl('OPTIMISM', '0xabc')).toBe('https://optimistic.etherscan.io/tx/0xabc')
    expect(buildHoldersQueryString(DEFAULT_HOLDERS_FILTERS, 'BASE')).toBe('?network=BASE')
    expect(
      buildExportCsvPath(CONTRACT, 'all', 'holders', DEFAULT_HOLDERS_FILTERS, DEFAULT_HISTORY_FILTERS, 'ETHEREUM'),
    ).toContain('network=ETHEREUM')
  })
})
