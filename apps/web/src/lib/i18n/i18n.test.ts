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
import {
  CORE_EN_MESSAGES,
  CORE_MESSAGES,
  EN_MESSAGES,
  EXTENDED_EN_MESSAGES,
  FULL_PARITY_LOCALES,
  isLocaleCatalogLoaded,
  loadLocaleCatalog,
  translate,
  type CoreMessageKey,
  type ExtendedMessageKey,
  type MessageKey,
} from './messages'

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()
}

describe('LIV-28 & LIV-296: Multi-language support and modular Spanish catalog', () => {
  it('supports all 9 required metaverse languages with native names and direction metadata', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'ja', 'es', 'pt-BR', 'ko', 'zh-CN', 'ru', 'fr', 'de'])
    expect(LOCALE_LIST).toHaveLength(9)
    for (const code of SUPPORTED_LOCALES) {
      expect(LOCALE_INFO[code].nativeName.length).toBeGreaterThan(0)
      expect(LOCALE_INFO[code].englishName.length).toBeGreaterThan(0)
      expect(localeDir(code)).toBe('ltr')
    }
  })

  it('has 100% non-empty core shell parity and placeholder parity across all 9 locales', () => {
    const coreKeys = Object.keys(CORE_EN_MESSAGES) as CoreMessageKey[]
    expect(coreKeys.length).toBeGreaterThan(40)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = CORE_MESSAGES[locale]
      expect(catalog).toBeDefined()
      expect(Object.keys(catalog).sort()).toEqual([...coreKeys].sort())
      for (const key of coreKeys) {
        expect(typeof catalog[key]).toBe('string')
        expect(catalog[key].trim().length).toBeGreaterThan(0)
        expect(extractPlaceholders(catalog[key])).toEqual(extractPlaceholders(CORE_EN_MESSAGES[key]))
      }
    }
  })

  it('has zero key collisions between core and extended catalogs', () => {
    const coreSet = new Set(Object.keys(CORE_EN_MESSAGES))
    for (const key of Object.keys(EXTENDED_EN_MESSAGES)) {
      expect(coreSet.has(key)).toBe(false)
    }
  })

  it('lazily loads extended catalogs and enforces 100% key and placeholder parity for full-parity locales (es)', async () => {
    const extendedKeys = Object.keys(EXTENDED_EN_MESSAGES) as ExtendedMessageKey[]
    expect(extendedKeys.length).toBeGreaterThan(50)

    for (const locale of FULL_PARITY_LOCALES) {
      if (locale === 'en') continue
      const catalog = await loadLocaleCatalog(locale)
      expect(isLocaleCatalogLoaded(locale)).toBe(true)
      expect(Object.keys(catalog).sort()).toEqual([...extendedKeys].sort())

      for (const key of extendedKeys) {
        const value = catalog[key]
        expect(typeof value).toBe('string')
        expect(value!.trim().length).toBeGreaterThan(0)
        expect(extractPlaceholders(value!)).toEqual(extractPlaceholders(EXTENDED_EN_MESSAGES[key]))
      }
    }

    // Verify translate() serves Spanish extended strings once loaded
    expect(translate('es', 'landing.closing.title')).toBe('¿Listo para construir?')
    expect(translate('es', 'landing.measure.levelLabel', { n: 2 })).toBe('Nivel 2')
    expect(translate('es', 'auth.verify.okBody', { email: 'ada@virvi.io' })).toBe(
      'ada@virvi.io quedó confirmado para tu cuenta de Virvi.',
    )
  }, 15_000)

  it('gracefully falls back to English for partial locales on extended keys', () => {
    const key: MessageKey = 'landing.closing.title'
    expect(translate('ja', key)).toBe(EN_MESSAGES[key])
    expect(translate('fr', 'landing.measure.levelLabel', { n: 3 })).toBe('Level 3')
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
