import { describe, it, expect, vi } from 'vitest'
import {
  fetchPublicContinuityStatus,
  formatCheckInMethod,
  shouldShowContinuityWarning,
  type PublicContinuityStatus,
} from './continuity'

function sampleStatus(overrides: Partial<PublicContinuityStatus> = {}): PublicContinuityStatus {
  return {
    enabled: true,
    state: 'ok',
    warningActive: false,
    lastCheckInAt: '2026-12-19T00:00:00.000Z',
    daysSinceCheckIn: 2,
    warningAfterDays: 30,
    warningTriggeredAt: null,
    links: {
      continuity: 'https://virvi.io/continuity/',
      exportSettings: 'https://virvi.io/settings/',
      exportGuide: 'https://virvi.io/docs/dashboard/export-your-data/',
      selfHostGuide: 'https://virvi.io/docs/self-hosting/overview/',
      recoveryDrill: 'https://virvi.io/docs/self-hosting/disaster-recovery-drill/',
      statusPage: 'https://virvi.io/status/',
      adminPage: 'https://virvi.io/admin/',
      repository: 'https://github.com/virvi-xr/virvi',
      recoverReleases: 'https://github.com/virvi-xr/virvi/releases',
    },
    checkedAt: '2026-12-19T00:00:00.000Z',
    ...overrides,
  }
}

describe('web continuity helpers', () => {
  it('shows the warning banner only when enabled and warningActive is true', () => {
    expect(shouldShowContinuityWarning(null)).toBe(false)
    expect(shouldShowContinuityWarning(sampleStatus())).toBe(false)
    expect(shouldShowContinuityWarning(sampleStatus({ enabled: false, warningActive: true, state: 'disabled' }))).toBe(false)
    expect(shouldShowContinuityWarning(sampleStatus({ enabled: true, warningActive: true, state: 'warning' }))).toBe(true)
  })

  it('formats admin check-in methods clearly', () => {
    expect(formatCheckInMethod('login_email')).toBe('Fresh email sign-in')
    expect(formatCheckInMethod('login_passkey')).toBe('Fresh passkey sign-in')
    expect(formatCheckInMethod('login_wallet')).toBe('Fresh wallet sign-in')
    expect(formatCheckInMethod('manual')).toBe('Manual admin check-in')
  })

  it('fetches public continuity status and fails silently on network or HTTP errors', async () => {
    const expected = sampleStatus({ warningActive: true, state: 'warning', daysSinceCheckIn: 31 })
    const okFetch = vi.fn(async () => ({ ok: true, json: async () => expected }) as Response)
    expect(await fetchPublicContinuityStatus(okFetch, 'https://api.virvi.io')).toEqual(expected)
    expect(okFetch).toHaveBeenCalledWith('https://api.virvi.io/api/continuity/status', { cache: 'no-store' })

    const errFetch = vi.fn(async () => ({ ok: false }) as Response)
    expect(await fetchPublicContinuityStatus(errFetch, 'https://api.virvi.io')).toBeNull()

    const throwFetch = vi.fn(async () => { throw new Error('offline') })
    expect(await fetchPublicContinuityStatus(throwFetch, 'https://api.virvi.io')).toBeNull()
  })
})
