import type { VirviLocale } from '@virvixr/shared'
import { CORE_EN_MESSAGES, CORE_MESSAGES, type CoreMessageCatalog, type CoreMessageKey } from './core'
import { EXTENDED_EN_MESSAGES, type ExtendedMessageKey } from './catalogs/en'

export { CORE_EN_MESSAGES, CORE_MESSAGES, type CoreMessageCatalog, type CoreMessageKey } from './core'
export { EXTENDED_EN_MESSAGES, type ExtendedMessageKey } from './catalogs/en'

/** Complete English catalog (core 9-language shell + extended feature namespaces). */
export const EN_MESSAGES = {
  ...CORE_EN_MESSAGES,
  ...EXTENDED_EN_MESSAGES,
} as const

export type MessageKey = keyof typeof EN_MESSAGES
export type MessageCatalog = Record<MessageKey, string>
export type PartialMessageCatalog = Partial<Record<MessageKey, string>>

/**
 * Synchronous core 9-language shell catalogs (always available without network fetch).
 * Extended catalogs for non-English locales load lazily via `loadLocaleCatalog(locale)`
 * so English visitors never download other languages' extended bundles.
 */
export const MESSAGES: Record<VirviLocale, PartialMessageCatalog> = {
  ...CORE_MESSAGES,
  en: EN_MESSAGES,
}

type ExtendedLoader = () => Promise<PartialMessageCatalog>

/** Lazy loaders for locales that ship extended full-site catalogs beyond the 9-language core shell. */
const EXTENDED_LOADERS: Partial<Record<VirviLocale, ExtendedLoader>> = {
  es: () => import('./catalogs/es').then((m) => m.EXTENDED_ES_MESSAGES),
}

/** Locales guaranteed to have 100% full-site parity with EN_MESSAGES (enforced in i18n.test.ts). */
export const FULL_PARITY_LOCALES: readonly VirviLocale[] = ['en', 'es']

const loadedExtended: Partial<Record<VirviLocale, PartialMessageCatalog>> = {}
const pendingLoads: Partial<Record<VirviLocale, Promise<PartialMessageCatalog>>> = {}

/** Returns true if a locale needs no further async catalog fetch (either already loaded or has no extended bundle). */
export function isLocaleCatalogLoaded(locale: VirviLocale): boolean {
  if (locale === 'en') return true
  if (!EXTENDED_LOADERS[locale]) return true
  return !!loadedExtended[locale]
}

/**
 * Lazily loads and caches the extended catalog for `locale` (if one exists).
 * Concurrent calls for the same locale share one in-flight promise.
 */
export function loadLocaleCatalog(locale: VirviLocale): Promise<PartialMessageCatalog> {
  if (locale === 'en') return Promise.resolve(EN_MESSAGES)
  if (loadedExtended[locale]) return Promise.resolve(loadedExtended[locale]!)
  const loader = EXTENDED_LOADERS[locale]
  if (!loader) return Promise.resolve(CORE_MESSAGES[locale] ?? {})
  if (!pendingLoads[locale]) {
    pendingLoads[locale] = loader()
      .then((catalog) => {
        loadedExtended[locale] = catalog
        delete pendingLoads[locale]
        return catalog
      })
      .catch((err) => {
        delete pendingLoads[locale]
        throw err
      })
  }
  return pendingLoads[locale]!
}

/** Synchronously register an extended catalog (useful for tests or preloaded bundles). */
export function registerLocaleCatalog(locale: VirviLocale, catalog: PartialMessageCatalog): void {
  loadedExtended[locale] = { ...(loadedExtended[locale] ?? {}), ...catalog }
}

/**
 * Look up a localized string with `{var}` interpolation and graceful English fallback:
 * 1. Loaded extended catalog for `locale`
 * 2. Core 9-language shell catalog for `locale`
 * 3. Canonical English fallback (`EN_MESSAGES`)
 */
export function translate(
  locale: VirviLocale,
  key: MessageKey,
  vars?: Record<string, string | number>,
): string {
  const extended = locale === 'en' ? undefined : loadedExtended[locale]
  const core = CORE_MESSAGES[locale] as PartialMessageCatalog | undefined
  const template = extended?.[key] ?? core?.[key] ?? EN_MESSAGES[key]
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`))
}
