import { describe, expect, it } from 'vitest'
import {
  codeFromSearch,
  formatDurationLabel,
  normalizeCodeInput,
  parseBulkWelcomeBackInput,
  WELCOME_BACK_DETAILS,
  welcomeBackCsv,
  welcomeBackErrorMessage,
  type AdminWelcomeBackInvite,
} from './welcome-back'
import { cardDimensions } from './welcome-back-card'

describe('welcome-back helpers', () => {
  it('normalizes invite codes and reads ?code= from search params', () => {
    expect(normalizeCodeInput(' wb-alex-7k9p ')).toBe('WB-ALEX-7K9P')
    expect(normalizeCodeInput('wb_alex!!-123')).toBe('WBALEX-123')
    expect(codeFromSearch('?code=wb-alex-7k9p')).toBe('WB-ALEX-7K9P')
    expect(codeFromSearch('')).toBe('')
  })

  it('formats durations cleanly in years or months', () => {
    expect(formatDurationLabel(24)).toBe('2 Years')
    expect(formatDurationLabel(12)).toBe('1 Year')
    expect(formatDurationLabel(6)).toBe('6 Months')
  })

  it('parses single-column lists, CSV rows with quotes, and skips header rows', () => {
    const parsed = parseBulkWelcomeBackInput([
      'Name, Org, Personal Note, Email, Code',
      'Alex Rivera, Neon Studios, "Thank you, Alex — see you in Melbourne!", alex@neon.io, wb-alex-2027',
      'Jordan Lee, Orbit XR',
      'Sam Carter',
    ].join('\n'))

    expect(parsed).toEqual([
      {
        recipientName: 'Alex Rivera',
        recipientOrg: 'Neon Studios',
        personalNote: 'Thank you, Alex — see you in Melbourne!',
        recipientEmail: 'alex@neon.io',
        code: 'WB-ALEX-2027',
      },
      { recipientName: 'Jordan Lee', recipientOrg: 'Orbit XR' },
      { recipientName: 'Sam Carter' },
    ])
  })

  it('exports safe CSV escaping leading formula characters', () => {
    const sample: AdminWelcomeBackInvite = {
      id: '1',
      code: 'WB-ALEX-7K9P',
      redeemUrl: 'https://virvi.io/welcome-back?code=WB-ALEX-7K9P',
      recipientName: '=EvilName',
      recipientOrg: 'Neon, Inc.',
      recipientEmail: 'alex@neon.io',
      personalNote: 'See you there',
      tier: 'studio',
      tierLabel: 'Scale',
      durationMonths: 24,
      summitVip: true,
      travelReimbursementUsd: 500,
      cardStyle: 'vip_pass',
      status: 'redeemed',
      redeemedByUserId: 'u1',
      redeemedByEmail: 'alex@neon.io',
      redeemedByName: 'Alex',
      redeemedAt: '2026-12-02T00:00:00.000Z',
      summitRsvpStatus: 'in_person',
      summitPartySize: 2,
      summitRsvpAt: '2026-12-02T01:00:00.000Z',
      travelReimbursementRequested: true,
      rsvpContactEmail: 'alex@neon.io',
      expiresAt: null,
      revokedAt: null,
      createdAt: '2026-12-02T00:00:00.000Z',
    }
    const csv = welcomeBackCsv([sample])
    expect(csv).toContain("'=EvilName")
    expect(csv).toContain('"Neon, Inc."')
    expect(csv).toContain('Yes,500')
  })

  it('returns clear founder & Summit metadata and card dimensions', () => {
    expect(WELCOME_BACK_DETAILS.founderName).toBe('Steven Williams')
    expect(WELCOME_BACK_DETAILS.founderAlias).toBe('Also Known As Unknower')
    expect(WELCOME_BACK_DETAILS.contactEmail).toBe('steven@livication.com')
    expect(WELCOME_BACK_DETAILS.summitLocation).toContain('Melbourne, FL')
    expect(cardDimensions('landscape')).toEqual({ width: 1600, height: 900 })
    expect(cardDimensions('square')).toEqual({ width: 1200, height: 1200 })
    expect(welcomeBackErrorMessage('not_found', 404)).toContain('steven@livication.com')
  })
})
