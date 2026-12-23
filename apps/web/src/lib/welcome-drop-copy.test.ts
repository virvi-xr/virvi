import { describe, it, expect, vi } from 'vitest'
import { SUPPORTED_LOCALES } from '@virvixr/shared'
import {
  fetchPublicWelcomeDropStatus,
  interpolateWelcomeDrop,
  resolveWelcomeDropLocale,
  WELCOME_DROP_COPY,
  type WelcomeDropPageCopy,
} from './welcome-drop-copy'
import {
  runPublicWelcomeDropPrecheck,
  WELCOME_DROP_CHECKER_COPY,
  type WelcomeDropCheckerCopy,
} from './welcome-drop-checker'

function placeholdersOf(s: string): string[] {
  return [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()
}

describe('public Welcome Drop 9-language copy and helpers', () => {
  it('provides complete, non-empty, placeholder-matched translations for all 9 supported Virvi locales', () => {
    const enKeys = Object.keys(WELCOME_DROP_COPY.en) as Array<keyof WelcomeDropPageCopy>
    expect(enKeys.length).toBeGreaterThan(30)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = WELCOME_DROP_COPY[locale]
      expect(catalog, `missing locale ${locale}`).toBeDefined()
      expect(Object.keys(catalog).sort()).toEqual([...enKeys].sort())

      for (const key of enKeys) {
        const val = catalog[key]
        expect(typeof val).toBe('string')
        expect(val.trim().length, `${locale}.${key} empty`).toBeGreaterThan(0)
        expect(placeholdersOf(val), `${locale}.${key} placeholders`).toEqual(
          placeholdersOf(WELCOME_DROP_COPY.en[key]),
        )
      }
    }
  })

  it('interpolates amount, max, and remaining values cleanly', () => {
    expect(
      interpolateWelcomeDrop(WELCOME_DROP_COPY.en.spotsLeft, { remaining: 42, max: 50 }),
    ).toBe('42 of 50 spots remaining')
    expect(
      interpolateWelcomeDrop(WELCOME_DROP_COPY.ja.title, { amount: 100 }),
    ).toContain('100 MANA')
  })

  it('resolves ?lang query params with graceful fallback', () => {
    expect(resolveWelcomeDropLocale('es', 'en')).toBe('es')
    expect(resolveWelcomeDropLocale('pt-BR', 'en')).toBe('pt-BR')
    expect(resolveWelcomeDropLocale('ja-JP', 'en')).toBe('ja')
    expect(resolveWelcomeDropLocale('invalid-xx', 'fr')).toBe('fr')
    expect(resolveWelcomeDropLocale(null, 'de')).toBe('de')
  })

  it('fetches public Welcome Drop status and returns null cleanly on errors', async () => {
    const sample = { enabled: true, amountMana: 100, maxClaims: 50, slotsRemaining: 47, paused: false }
    const okFetch = vi.fn(async () => ({ ok: true, json: async () => sample }) as Response)
    expect(await fetchPublicWelcomeDropStatus(okFetch, 'https://api.virvi.io')).toEqual(sample)
    expect(okFetch).toHaveBeenCalledWith('https://api.virvi.io/api/proof/welcome-drop/public', { cache: 'no-store' })

    const errFetch = vi.fn(async () => ({ ok: false }) as Response)
    expect(await fetchPublicWelcomeDropStatus(errFetch, 'https://api.virvi.io')).toBeNull()

    const throwFetch = vi.fn(async () => { throw new Error('offline') })
    expect(await fetchPublicWelcomeDropStatus(throwFetch, 'https://api.virvi.io')).toBeNull()
  })

  it('provides complete, placeholder-matched 9-language copy for the step-by-step eligibility checker', () => {
    const enKeys = Object.keys(WELCOME_DROP_CHECKER_COPY.en) as Array<keyof WelcomeDropCheckerCopy>
    expect(enKeys.length).toBeGreaterThan(40)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = WELCOME_DROP_CHECKER_COPY[locale]
      expect(catalog, `missing checker locale ${locale}`).toBeDefined()
      expect(Object.keys(catalog).sort()).toEqual([...enKeys].sort())

      for (const key of enKeys) {
        const val = catalog[key]
        expect(typeof val).toBe('string')
        expect(val.trim().length, `checker ${locale}.${key} empty`).toBeGreaterThan(0)
        expect(placeholdersOf(val), `checker ${locale}.${key} placeholders`).toEqual(
          placeholdersOf(WELCOME_DROP_CHECKER_COPY.en[key]),
        )
      }
    }
  })

  it('posts public precheck payloads cleanly and returns null on network errors', async () => {
    const okRes = { kind: 'domain' as const, valid: true, qualified: true, registrableDomain: 'virvi.io' }
    const okFetch = vi.fn(async () => ({ ok: true, json: async () => okRes }) as Response)
    expect(await runPublicWelcomeDropPrecheck({ kind: 'domain', value: 'virvi.io' }, okFetch, 'https://api.virvi.io')).toEqual(okRes)
    expect(okFetch).toHaveBeenCalledWith(
      'https://api.virvi.io/api/proof/welcome-drop/precheck',
      expect.objectContaining({ method: 'POST' }),
    )

    const failFetch = vi.fn(async () => ({ ok: false }) as Response)
    expect(await runPublicWelcomeDropPrecheck({ kind: 'domain', value: 'virvi.io' }, failFetch, 'https://api.virvi.io')).toBeNull()
  })
})
