import { describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from '@virvixr/shared'
import {
  COOKIE_BANNER_COPY,
  COOKIE_CONSENT_VERSION,
  LEGAL_SUMMARY_COPY,
  parseCookieConsent,
} from './cookie-consent'

describe('LIV-36: Cookie consent banner & 9-language legal summaries', () => {
  it('provides complete localized cookie banner and legal summary copy for all 9 supported languages', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const banner = COOKIE_BANNER_COPY[locale]
      expect(banner.title.length).toBeGreaterThan(3)
      expect(banner.body.length).toBeGreaterThan(20)
      expect(banner.essentialOnly.length).toBeGreaterThan(1)
      expect(banner.acceptAll.length).toBeGreaterThan(1)

      const legal = LEGAL_SUMMARY_COPY[locale]
      expect(legal.privacyTitle.length).toBeGreaterThan(3)
      expect(legal.termsTitle.length).toBeGreaterThan(3)
      expect(legal.agePoint.length).toBeGreaterThan(10)
      expect(legal.cookiesPoint.length).toBeGreaterThan(10)
      expect(legal.rightsPoint.length).toBeGreaterThan(10)
      expect(legal.subprocessorsPoint.length).toBeGreaterThan(10)
      if (locale !== 'en') {
        expect(legal.englishControllingNote.length).toBeGreaterThan(5)
      }
    }
  })

  it('parses valid consent records and rejects outdated or malformed values', () => {
    const ok = parseCookieConsent(
      JSON.stringify({ version: COOKIE_CONSENT_VERSION, choice: 'essential', updatedAt: '2026-12-08T00:00:00Z' }),
    )
    expect(ok).toEqual({ version: COOKIE_CONSENT_VERSION, choice: 'essential', updatedAt: '2026-12-08T00:00:00Z' })

    expect(parseCookieConsent(JSON.stringify({ version: 999, choice: 'all', updatedAt: '2026-12-08T00:00:00Z' }))).toBeNull()
    expect(parseCookieConsent(JSON.stringify({ version: COOKIE_CONSENT_VERSION, choice: 'invalid', updatedAt: '2026-12-08T00:00:00Z' }))).toBeNull()
    expect(parseCookieConsent('not-json')).toBeNull()
    expect(parseCookieConsent(null)).toBeNull()
  })
})
