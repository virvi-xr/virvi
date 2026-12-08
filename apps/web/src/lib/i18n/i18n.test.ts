import { describe, expect, it } from 'vitest'
import {
  LOCALE_INFO,
  LOCALE_LIST,
  SUPPORTED_LOCALES,
  formatLocaleCurrencyCents,
  formatLocaleDate,
  formatLocaleDateTime,
  formatLocaleNumber,
  localeDir,
  normalizeLocale,
  resolveLocale,
} from '@virvixr/shared'
import { EN_MESSAGES, MESSAGES, translate, type MessageKey } from './messages'

describe('LIV-28: Multi-language support (9 metaverse languages)', () => {
  it('supports all 9 required metaverse languages with native names and direction metadata', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'ja', 'es', 'pt-BR', 'ko', 'zh-CN', 'ru', 'fr', 'de'])
    expect(LOCALE_LIST).toHaveLength(9)
    for (const code of SUPPORTED_LOCALES) {
      expect(LOCALE_INFO[code].nativeName.length).toBeGreaterThan(0)
      expect(LOCALE_INFO[code].englishName.length).toBeGreaterThan(0)
      expect(localeDir(code)).toBe('ltr')
    }
  })

  it('has 100% non-empty translation key parity across all 9 language catalogs', () => {
    const enKeys = Object.keys(EN_MESSAGES) as MessageKey[]
    expect(enKeys.length).toBeGreaterThan(40)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = MESSAGES[locale]
      expect(catalog).toBeDefined()
      expect(Object.keys(catalog).sort()).toEqual([...enKeys].sort())
      for (const key of enKeys) {
        expect(typeof catalog[key]).toBe('string')
        expect(catalog[key].trim().length).toBeGreaterThan(0)
      }
    }
  })

  it('normalizes and resolves BCP-47 tags accurately with English fallback', () => {
    expect(normalizeLocale('en-US')).toBe('en')
    expect(normalizeLocale('ja-JP')).toBe('ja')
    expect(normalizeLocale('es-MX')).toBe('es')
    expect(normalizeLocale('pt')).toBe('pt-BR')
    expect(normalizeLocale('pt_br')).toBe('pt-BR')
    expect(normalizeLocale('ko-KR')).toBe('ko')
    expect(normalizeLocale('zh')).toBe('zh-CN')
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN')
    expect(normalizeLocale('zh-SG')).toBe('zh-CN')
    expect(normalizeLocale('ru-RU')).toBe('ru')
    expect(normalizeLocale('fr-CA')).toBe('fr')
    expect(normalizeLocale('de-AT')).toBe('de')
    expect(normalizeLocale('tlh-Klingon')).toBeNull()
    expect(normalizeLocale('')).toBeNull()
    expect(normalizeLocale(null)).toBeNull()

    expect(resolveLocale(['sv-SE', 'ja-JP', 'en-US'])).toBe('ja')
    expect(resolveLocale(['it-IT', 'nl-NL'])).toBe('en')
    expect(resolveLocale([])).toBe('en')
  })

  it('interpolates message variables cleanly across locales', () => {
    expect(translate('en', 'trial.keptUntil', { date: 'Aug 15, 2026' })).toBe('Your trial is kept until Aug 15, 2026')
    expect(translate('ja', 'trial.keptUntil', { date: '2026/08/15' })).toBe('トライアルデータは 2026/08/15 まで保持されます')
    expect(translate('de', 'scenePass.banner', { scene: 'Genesis Plaza' })).toBe('Angemeldet über Genesis Plaza —')
  })

  it('formats dates, numbers, and currency amounts according to locale conventions', () => {
    const d = new Date('2026-08-15T18:30:00Z')
    expect(formatLocaleDate(d, 'ja')).toContain('2026')
    expect(formatLocaleDateTime(d, 'de')).toContain('2026')
    expect(formatLocaleDate('not-a-date', 'en')).toBe('')

    // Grouping & decimal differences across locales
    expect(formatLocaleNumber(1234.5, 'en')).toBe('1,234.5')
    expect(formatLocaleNumber(1234.5, 'de')).toBe('1.234,5')
    expect(formatLocaleNumber(1234.5, 'pt-BR')).toBe('1.234,5')

    const usdEn = formatLocaleCurrencyCents(4999, 'en', 'USD')
    const usdDe = formatLocaleCurrencyCents(4999, 'de', 'USD')
    expect(usdEn).toContain('49.99')
    expect(usdDe).toContain('49,99')
  })
})
