import { describe, it, expect } from 'vitest'
import {
  filterCollection, formatGiftDate, giftCount, groupByGiftSender, itemSubtitle, kindCounts, senderLabel,
  type CollectionItem,
} from './collection'

const item = (over: Partial<CollectionItem>): CollectionItem => ({
  id: Math.random().toString(), kind: 'wearable', name: 'Hat', image: null, rarity: 'common', slot: 'hat', network: 'MATIC',
  contractAddress: '0x1', tokenId: '1', wallet: '0xa', url: 'https://decentraland.org/marketplace/x', ...over,
})

describe('collection page (LIV-160)', () => {
  const senderSam = '0x1111111111111111111111111111111111111111'
  const senderAnon = '0x2222222222222222222222222222222222222222'
  const items = [
    item({ name: 'Cap', rarity: 'common', gift: { from: senderSam, dclName: 'SamDCL', virviName: 'Sam', at: '2026-12-05T18:00:00Z', via: 'transfer' } }),
    item({ name: 'Crown', rarity: 'legendary', wallet: '0xb', gift: { from: senderSam, dclName: 'SamDCL', virviName: 'Sam', at: '2026-12-04T18:00:00Z', via: 'mint' } }),
    item({ name: 'Wave', kind: 'emote', slot: 'dance', rarity: 'rare', gift: { from: senderAnon, dclName: null, virviName: null, at: null, via: 'transfer' } }),
    item({ name: 'sam.dcl.eth', kind: 'ens', slot: null, rarity: null }),
    item({ name: 'Golden State', kind: 'estate', slot: null, rarity: null }),
  ]

  it('filters by kind, wallet, name/sender and giftsOnly, rarest first', () => {
    expect(filterCollection(items, { kind: 'wearable', wallet: 'all', query: '' }).map((i) => i.name)).toEqual(['Crown', 'Cap'])
    expect(filterCollection(items, { kind: 'land', wallet: 'all', query: '' }).map((i) => i.name)).toEqual(['Golden State'])
    expect(filterCollection(items, { kind: 'all', wallet: '0xb', query: '' }).map((i) => i.name)).toEqual(['Crown'])
    expect(filterCollection(items, { kind: 'all', wallet: 'all', query: 'SAM' }).map((i) => i.name)).toEqual(['Crown', 'Cap', 'sam.dcl.eth'])
    expect(filterCollection(items, { kind: 'all', wallet: 'all', query: '', giftsOnly: true }).map((i) => i.name)).toEqual(['Crown', 'Wave', 'Cap'])
  })

  it('counts each kind and gifts for the filter labels', () => {
    expect(kindCounts(items)).toEqual({ all: 5, wearable: 2, emote: 1, ens: 1, land: 1 })
    expect(giftCount(items)).toBe(3)
  })

  it('groups gifts by sender, most gifts first, and formats sender labels and dates', () => {
    const groups = groupByGiftSender(filterCollection(items, { kind: 'all', wallet: 'all', query: '', giftsOnly: true }))
    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({ sender: senderSam, label: 'SamDCL (Sam on Virvi)' })
    expect(groups[0].items.map((i) => i.name)).toEqual(['Crown', 'Cap'])
    expect(groups[1]).toMatchObject({ sender: senderAnon, label: '0x2222…2222' })
    expect(senderLabel({ from: senderSam, dclName: 'Sam', virviName: 'sam', at: null, via: 'transfer' })).toBe('Sam')
    expect(formatGiftDate('2026-12-05T18:00:00Z')).toBe('Dec 5, 2026')
    expect(formatGiftDate(null)).toBeNull()
  })

  it('describes an item in plain words', () => {
    expect(itemSubtitle(item({ slot: 'upper_body', rarity: 'epic' }))).toBe('Upper body, Epic')
    expect(itemSubtitle(item({ kind: 'ens', slot: null, rarity: null }))).toBe('Name')
  })
})
