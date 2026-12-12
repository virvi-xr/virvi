import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EN_MESSAGES, loadLocaleCatalog } from '@/lib/i18n/messages'
import type { PreviewRequestInfo } from '@/lib/api'
import { PreviewApprovalBody } from './[code]/PreviewApprovalBody'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('the local preview approval page (/pair/preview/<code>)', () => {
  const client = source('./[code]/client.tsx')
  // The page and its request card
  const page = client + source('./[code]/PreviewApprovalBody.tsx')
  it('is one exported page for every code', () => {
    expect(source('./[code]/page.tsx')).toContain("return [{ code: '_' }]")
  })
  it('approves through the API and sends signed-out visitors through sign-in and back', () => {
    expect(client).toContain('api.preview.approve(')
    expect(client).toContain('preview.request(')
    expect(client).toContain('/signin?next=${encodeURIComponent(`/pair/preview/${code}`)}')
  })
  it('shows the label as plain text reported by the preview, never as HTML or a link', () => {
    expect(page).toContain('pair.preview.reportedBy')
    expect(page).not.toContain('dangerouslySetInnerHTML')
    expect(page).not.toMatch(/href=\{[^}]*label/)
  })
  it('never tells an owner they lack a role', () => {
    expect(page).not.toContain('Only the host')
    expect(EN_MESSAGES['pair.preview.noAccess']).toBe("Your account can't edit this scene.")
    expect(EN_MESSAGES['pair.preview.walletNotLinked']).toBe("This wallet isn't linked to your Virvi account yet")
  })
  it('offers a link to wallet settings and re-checks when the tab regains focus; it takes no redirect from the address', () => {
    expect(page).toContain('/settings?tab=wallets')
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

  describe('the request card', () => {
    const info = (over: Partial<PreviewRequestInfo> = {}): PreviewRequestInfo => ({
      scene: { id: 's1', name: 'Heliovora' }, label: 'heliovora-host', wallet: '0x00000000000000000000000000000000000000a1',
      canApprove: true, reason: null, hours: 24, ...over,
    })
    const render = (props: Partial<Parameters<typeof PreviewApprovalBody>[0]> = {}) =>
      renderToStaticMarkup(createElement(PreviewApprovalBody, { info: info(), busy: false, approveError: null, onAllow: () => {}, onCancel: () => {}, ...props }))

    it('shows the scene, label, wallet and the Allow button', () => {
      const html = render()
      expect(html).toContain('Heliovora')
      expect(html).toContain('heliovora-host')
      expect(html).toContain('>Allow<')
    })

    it('a failed approve shows its error above the buttons and keeps Allow, so the person can retry', () => {
      const html = render({ approveError: EN_MESSAGES['pair.preview.failed'] })
      expect(html).toContain(EN_MESSAGES['pair.preview.failed'])
      expect(html).toContain('>Allow<')
      expect(html.indexOf(EN_MESSAGES['pair.preview.failed'])).toBeLessThan(html.indexOf('>Allow<'))
      expect(html).toContain('role="alert"')
    })

    it('an account that cannot edit the scene: no scene name (the server sends none), the plain explanation, no Allow', () => {
      const html = render({ info: info({ scene: { id: 's1', name: null }, canApprove: false, reason: 'no_access' }) })
      expect(html).toContain("Your account can&#x27;t edit this scene.")
      expect(html).not.toContain('Heliovora')
      expect(html).not.toContain(`>${EN_MESSAGES['pair.preview.sceneLabel']}<`)
      expect(html).not.toContain('>Allow<')
    })
  })

  it('replaces the card only for a gone request (404); other approve errors go above the buttons', () => {
    expect(client).toMatch(/err\?\.status === 404\)\s*setError\(t\('pair\.preview\.notFound'\)\)/)
    expect(client).toContain("setApproveError(t('pair.preview.failed'))")
  })
})
