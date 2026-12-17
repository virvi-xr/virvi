'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  formatLocaleCurrencyCents,
  formatLocaleDate,
  formatLocaleDateTime,
  formatLocaleNumber,
  localeDir,
  normalizeLocale,
  resolveLocale,
  type TextDirection,
  type VirviLocale,
} from '@virvixr/shared'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { isLocaleCatalogLoaded, loadLocaleCatalog, translate, type MessageKey } from './messages'

export const LOCALE_STORAGE_KEY = 'virvi.locale'

export interface I18nContextValue {
  /** Active resolved locale (always one of the 9 supported Virvi locales). */
  locale: VirviLocale
  /** Explicit user override (`null` means automatic browser-language detection). */
  preference: VirviLocale | null
  /** Active text direction (`ltr` today, ready for future `rtl` languages). */
  dir: TextDirection
  /** Resolved browser default locale (used to label the "Automatic" option). */
  browserLocale: VirviLocale
  /** Whether any extended lazy catalog for the active locale has finished loading. */
  catalogReady: boolean
  /** Persist a locale override (`null` returns to automatic browser detection). */
  setLocale: (next: VirviLocale | null) => Promise<void>
  /** Translate a message key with optional `{placeholder}` interpolation. */
  t: (key: MessageKey, vars?: Record<string, string | number>) => string
  formatDate: (input: Date | string | number, options?: Intl.DateTimeFormatOptions) => string
  formatDateTime: (input: Date | string | number, options?: Intl.DateTimeFormatOptions) => string
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string
  formatCurrencyCents: (cents: number, currency?: string) => string
}

const DEFAULT_VALUE: I18nContextValue = {
  locale: 'en',
  preference: null,
  dir: 'ltr',
  browserLocale: 'en',
  catalogReady: true,
  setLocale: async () => {},
  t: (key, vars) => translate('en', key, vars),
  formatDate: (input, options) => formatLocaleDate(input, 'en', options),
  formatDateTime: (input, options) => formatLocaleDateTime(input, 'en', options),
  formatNumber: (value, options) => formatLocaleNumber(value, 'en', options),
  formatCurrencyCents: (cents, currency) => formatLocaleCurrencyCents(cents, 'en', currency),
}

const I18nContext = createContext<I18nContextValue>(DEFAULT_VALUE)

function detectBrowserLocale(): VirviLocale {
  if (typeof navigator === 'undefined') return 'en'
  const candidates = Array.isArray(navigator.languages) && navigator.languages.length > 0
    ? navigator.languages
    : [navigator.language]
  return resolveLocale(candidates)
}

function readStoredPreference(): VirviLocale | null {
  try {
    return normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY))
  } catch {
    return null
  }
}

function writeStoredPreference(next: VirviLocale | null): void {
  try {
    if (next) localStorage.setItem(LOCALE_STORAGE_KEY, next)
    else localStorage.removeItem(LOCALE_STORAGE_KEY)
  } catch {}
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const { user, scenePass } = useAuth()
  const api = useApi()
  const apiRef = useRef(api)
  apiRef.current = api

  // Start at 'en' during SSR/initial hydration to guarantee zero hydration mismatch on static export.
  const [preference, setPreference] = useState<VirviLocale | null>(null)
  const [browserLocale, setBrowserLocale] = useState<VirviLocale>('en')
  const [catalogVersion, setCatalogVersion] = useState(0)

  useEffect(() => {
    setBrowserLocale(detectBrowserLocale())
    setPreference(readStoredPreference())
  }, [])

  // Sync account preference when signed into a full (non-trial, non-scenePass) account
  const canPersistAccount = !!user && !user.trial && !scenePass
  const accountId = canPersistAccount ? user.id : null
  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    api.getLocale()
      .then((res) => {
        if (cancelled) return
        const serverPref = normalizeLocale(res.locale)
        if (serverPref) {
          setPreference(serverPref)
          writeStoredPreference(serverPref)
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId])

  const locale: VirviLocale = preference ?? browserLocale
  const dir: TextDirection = localeDir(locale)

  // Lazily load extended catalogs (e.g. full Spanish catalog) on demand without inflating the default English bundle.
  useEffect(() => {
    if (isLocaleCatalogLoaded(locale)) return
    let cancelled = false
    loadLocaleCatalog(locale)
      .then(() => {
        if (!cancelled) setCatalogVersion((v) => v + 1)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [locale])

  useEffect(() => {
    if (typeof document === 'undefined') return
    document.documentElement.lang = locale
    document.documentElement.dir = dir
  }, [locale, dir])

  const setLocale = useCallback(async (next: VirviLocale | null) => {
    const normalized = next ? normalizeLocale(next) : null
    setPreference(normalized)
    writeStoredPreference(normalized)
    if (canPersistAccount) {
      await apiRef.current.updateLocale(normalized)
    }
  }, [canPersistAccount])

  const catalogReady = isLocaleCatalogLoaded(locale)

  const value = useMemo<I18nContextValue>(() => ({
    locale,
    preference,
    dir,
    browserLocale,
    catalogReady,
    setLocale,
    t: (key, vars) => translate(locale, key, vars),
    formatDate: (input, options) => formatLocaleDate(input, locale, options),
    formatDateTime: (input, options) => formatLocaleDateTime(input, locale, options),
    formatNumber: (v, options) => formatLocaleNumber(v, locale, options),
    formatCurrencyCents: (cents, currency) => formatLocaleCurrencyCents(cents, locale, currency),
    // catalogVersion ensures consumers re-render once a lazy locale catalog resolves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [locale, preference, dir, browserLocale, catalogReady, setLocale, catalogVersion])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
