import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { EN_MESSAGES, loadLocaleCatalog } from '@/lib/i18n/messages'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('the local preview approval page (/pair/preview/<code>)', () => {
  const client = source('./[code]/client.tsx')
  it('is one exported page for every code', () => {
    expect(source('./[code]/page.tsx')).toContain("return [{ code: '_' }]")
  })
  it('approves through the API and sends signed-out visitors through sign-in and back', () => {
    expect(client).toContain('api.preview.approve(')
    expect(client).toContain('preview.request(')
    expect(client).toContain('/signin?next=${encodeURIComponent(`/pair/preview/${code}`)}')
  })
  it('shows the label as plain text reported by the preview, never as HTML or a link', () => {
    expect(client).toContain('pair.preview.reportedBy')
    expect(client).not.toContain('dangerouslySetInnerHTML')
    expect(client).not.toMatch(/href=\{[^}]*label/)
  })
  it('never tells an owner they lack a role', () => {
    expect(client).not.toContain('Only the host')
    expect(EN_MESSAGES['pair.preview.noAccess']).toBe("Your account can't edit this scene.")
    expect(EN_MESSAGES['pair.preview.walletNotLinked']).toBe("This wallet isn't linked to your Virvi account yet")
  })
  it('offers a link to wallet settings and re-checks when the tab regains focus; it takes no redirect from the address', () => {
    expect(client).toContain('/settings?tab=wallets')
    expect(client).toContain("'focus'")
    expect(client).not.toContain('searchParams')
  })
  it('has every new string in Spanish too, with the same placeholders', async () => {
    const es = await loadLocaleCatalog('es')
    const keys = Object.keys(EN_MESSAGES).filter((k) => /^(pair\.preview\.|sceneEd\.(preview|finish)\.|sceneEd\.via\.preview|sceneEd\.activity\.preview)/.test(k))
    expect(keys.length).toBeGreaterThan(20)
    for (const k of keys) {
      const en = (EN_MESSAGES as Record<string, string>)[k]
      const v = (es as Record<string, string>)[k]
      expect(v?.trim().length, k).toBeGreaterThan(0)
      expect([...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), k).toEqual([...en.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort())
    }
  })
})
