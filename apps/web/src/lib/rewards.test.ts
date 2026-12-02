import { describe, expect, it } from 'vitest'
import {
  REWARD_TYPES,
  legacyBeatsRedirect,
  legacyDropsRedirect,
  parseRewardTab,
  rewardsHref,
} from './rewards'

describe('Rewards Hub routing & creation picker (IA-5 / LIV-264)', () => {
  it('exposes the three sub-branded reward types', () => {
    expect(REWARD_TYPES.map((r) => r.kind)).toEqual(['beat', 'drop', 'raffle'])
    expect(REWARD_TYPES.map((r) => r.brand)).toEqual(['BEAT', 'Drop', 'Raffle'])
  })

  it('parses valid tabs and falls back to all', () => {
    expect(parseRewardTab('drops')).toBe('drops')
    expect(parseRewardTab('beats')).toBe('beats')
    expect(parseRewardTab('raffles')).toBe('raffles')
    expect(parseRewardTab('all')).toBe('all')
    expect(parseRewardTab('unknown')).toBe('all')
    expect(parseRewardTab(null)).toBe('all')
  })

  it('builds clean canonical /rewards URLs', () => {
    expect(rewardsHref()).toBe('/rewards')
    expect(rewardsHref({ tab: 'all' })).toBe('/rewards')
    expect(rewardsHref({ tab: 'drops' })).toBe('/rewards?tab=drops')
    expect(rewardsHref({ tab: 'drops', id: 'g1' })).toBe('/rewards?tab=drops&id=g1')
    expect(rewardsHref({ tab: 'beats', sub: 'hosting' })).toBe('/rewards?tab=beats&sub=hosting')
    expect(rewardsHref({ tab: 'raffles', scene: 's1' })).toBe('/rewards?tab=raffles&scene=s1')
    expect(rewardsHref({ create: true })).toBe('/rewards?create=1')
  })

  it('preserves query params and hashes on /drops and /giveaways redirects', () => {
    expect(legacyDropsRedirect('')).toBe('/rewards?tab=drops')
    expect(legacyDropsRedirect('?id=g1&view=claims', '#top')).toBe('/rewards?tab=drops&id=g1&view=claims#top')
    expect(legacyDropsRedirect('?tab=other&id=g2')).toBe('/rewards?tab=drops&id=g2')
  })

  it('preserves detail id, Stripe payment params, and hosting/collected sub-tab on /beats redirects', () => {
    expect(legacyBeatsRedirect('')).toBe('/rewards?tab=beats')
    expect(legacyBeatsRedirect('?tab=hosting')).toBe('/rewards?tab=beats&sub=hosting')
    expect(legacyBeatsRedirect('?tab=collected')).toBe('/rewards?tab=beats&sub=collected')
    expect(legacyBeatsRedirect('?id=b1&payment=sess_123')).toBe('/rewards?tab=beats&id=b1&payment=sess_123')
  })
})
