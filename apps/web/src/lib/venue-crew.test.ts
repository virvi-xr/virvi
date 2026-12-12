import { describe, expect, it } from 'vitest'
import { VENUE_ROLE_SCOPES } from '@virvixr/shared'
import {
  CREW_ROLES,
  canEditGrant,
  canGrantRole,
  canGrantScope,
  canManageCrew,
  isWalletAddress,
  shortWallet,
  sortedCrew,
  toggledScopes,
  type CrewCaller,
} from './venue-crew'

const host: CrewCaller = { grantId: 'g-host', role: 'host', scopes: VENUE_ROLE_SCOPES.host }
const cohost: CrewCaller = { grantId: 'g-co', role: 'cohost', scopes: VENUE_ROLE_SCOPES.cohost }
const vj: CrewCaller = { grantId: 'g-vj', role: 'vj', scopes: VENUE_ROLE_SCOPES.vj }

describe('booking crew rules (LIV-341)', () => {
  it('lets the host and a co-host manage crew, and nobody else', () => {
    expect(canManageCrew(host)).toBe(true)
    expect(canManageCrew(cohost)).toBe(true)
    expect(canManageCrew(vj)).toBe(false)
  })

  it('never offers the host role, and offers the host every other role', () => {
    expect(CREW_ROLES).not.toContain('host')
    for (const role of CREW_ROLES) expect(canGrantRole(host, role), role).toBe(true)
    expect(canGrantRole(host, 'host')).toBe(false)
  })

  it("stops a co-host handing out crew management, so they can't add another co-host", () => {
    expect(canGrantScope(cohost, 'screens')).toBe(true)
    expect(canGrantScope(cohost, 'crew')).toBe(false)
    expect(canGrantRole(cohost, 'cohost')).toBe(false)
    expect(canGrantRole(cohost, 'vj')).toBe(true)
    expect(canGrantRole(cohost, 'door')).toBe(true)
  })

  it('only lets someone hand out a permission they hold', () => {
    const limited: CrewCaller = { grantId: 'g', role: 'cohost', scopes: ['crew', 'screens'] }
    expect(canGrantScope(limited, 'screens')).toBe(true)
    expect(canGrantScope(limited, 'audio')).toBe(false)
    expect(canGrantRole(limited, 'sound')).toBe(false)
  })

  it('protects the host and your own access from being changed', () => {
    expect(canEditGrant(cohost, { id: 'g-host', role: 'host' })).toBe(false)
    expect(canEditGrant(cohost, { id: 'g-co', role: 'cohost' })).toBe(false)
    expect(canEditGrant(cohost, { id: 'g-vj', role: 'vj' })).toBe(true)
    expect(canEditGrant(host, { id: 'g-co', role: 'cohost' })).toBe(true)
    expect(canEditGrant(vj, { id: 'g-other', role: 'door' })).toBe(false)
  })

  it('switches one permission and keeps the list in screen order', () => {
    expect(toggledScopes(['playlist', 'screens'], 'audio')).toEqual(['screens', 'playlist', 'audio'])
    expect(toggledScopes(['screens', 'playlist'], 'screens')).toEqual(['playlist'])
  })

  it('checks and shortens wallet addresses', () => {
    const wallet = '0x00000000000000000000000000000000000000B7'
    expect(isWalletAddress(wallet)).toBe(true)
    expect(isWalletAddress(` ${wallet} `)).toBe(true)
    expect(isWalletAddress('0x1234')).toBe(false)
    expect(isWalletAddress('vitalik.eth')).toBe(false)
    expect(shortWallet(wallet)).toBe('0x0000…00B7')
    expect(shortWallet(null)).toBe('')
  })

  it('lists the host first, then crew in the order they were added', () => {
    const crew = sortedCrew([
      { role: 'door' as const, validFrom: '2026-12-02T00:00:00Z' },
      { role: 'vj' as const, validFrom: '2026-12-01T00:00:00Z' },
      { role: 'host' as const, validFrom: '2026-12-03T00:00:00Z' },
    ])
    expect(crew.map((g) => g.role)).toEqual(['host', 'vj', 'door'])
  })
})
