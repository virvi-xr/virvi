/**
 * Multi-language support for the 9 most-used metaverse languages (LIV-28).
 * Shared between web dashboard, server (emails/notifications), and in-world HUDs.
 */

export const SUPPORTED_LOCALES = [
  'en',
  'ja',
  'es',
  'pt-BR',
  'ko',
  'zh-CN',
  'ru',
  'fr',
  'de',
] as const

export type VirviLocale = (typeof SUPPORTED_LOCALES)[number]
export type TextDirection = 'ltr' | 'rtl'

export interface LocaleInfo {
  code: VirviLocale
  nativeName: string
  englishName: string
  dir: TextDirection
}

export const LOCALE_INFO: Record<VirviLocale, LocaleInfo> = {
  en: { code: 'en', nativeName: 'English', englishName: 'English', dir: 'ltr' },
  ja: { code: 'ja', nativeName: '日本語', englishName: 'Japanese', dir: 'ltr' },
  es: { code: 'es', nativeName: 'Español', englishName: 'Spanish', dir: 'ltr' },
  'pt-BR': { code: 'pt-BR', nativeName: 'Português (Brasil)', englishName: 'Portuguese (Brazil)', dir: 'ltr' },
  ko: { code: 'ko', nativeName: '한국어', englishName: 'Korean', dir: 'ltr' },
  'zh-CN': { code: 'zh-CN', nativeName: '简体中文', englishName: 'Chinese (Simplified)', dir: 'ltr' },
  ru: { code: 'ru', nativeName: 'Русский', englishName: 'Russian', dir: 'ltr' },
  fr: { code: 'fr', nativeName: 'Français', englishName: 'French', dir: 'ltr' },
  de: { code: 'de', nativeName: 'Deutsch', englishName: 'German', dir: 'ltr' },
}

export const LOCALE_LIST: readonly LocaleInfo[] = SUPPORTED_LOCALES.map((code) => LOCALE_INFO[code])

/** Maps an arbitrary BCP-47 tag (e.g. "pt", "pt-br", "zh-Hans", "ja-JP") to a supported VirviLocale or null. */
export function normalizeLocale(raw: unknown): VirviLocale | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/_/g, '-').toLowerCase()
  if (!cleaned) return null
  if (cleaned === 'en' || cleaned.startsWith('en-')) return 'en'
  if (cleaned === 'ja' || cleaned.startsWith('ja-')) return 'ja'
  if (cleaned === 'es' || cleaned.startsWith('es-')) return 'es'
  if (cleaned === 'pt' || cleaned.startsWith('pt-')) return 'pt-BR'
  if (cleaned === 'ko' || cleaned.startsWith('ko-')) return 'ko'
  if (cleaned === 'zh' || cleaned.startsWith('zh-cn') || cleaned.startsWith('zh-hans') || cleaned.startsWith('zh-sg')) return 'zh-CN'
  if (cleaned === 'ru' || cleaned.startsWith('ru-')) return 'ru'
  if (cleaned === 'fr' || cleaned.startsWith('fr-')) return 'fr'
  if (cleaned === 'de' || cleaned.startsWith('de-')) return 'de'
  return null
}

/** Resolves the first supported locale from an ordered list of candidates (user preference, browser languages, etc.). */
export function resolveLocale(candidates: readonly (string | null | undefined)[]): VirviLocale {
  for (const c of candidates) {
    const match = normalizeLocale(c)
    if (match) return match
  }
  return 'en'
}

export function localeDir(locale: VirviLocale): TextDirection {
  return LOCALE_INFO[locale]?.dir ?? 'ltr'
}

/** Formats a calendar date in the given Virvi locale. */
export function formatLocaleDate(
  input: Date | string | number,
  locale: VirviLocale,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' },
): string {
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat(locale, options).format(d)
}

/** Formats a date and time in the given Virvi locale. */
export function formatLocaleDateTime(
  input: Date | string | number,
  locale: VirviLocale,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
): string {
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat(locale, options).format(d)
}

/** Formats a number using the given Virvi locale's grouping & decimal separators. */
export function formatLocaleNumber(
  value: number,
  locale: VirviLocale,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, options).format(value)
}

/** Formats an amount in minor currency units (e.g. USD cents) for the given Virvi locale. */
export function formatLocaleCurrencyCents(
  cents: number,
  locale: VirviLocale,
  currency = 'USD',
): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100)
}
