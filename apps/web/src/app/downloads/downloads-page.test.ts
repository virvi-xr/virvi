import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { APP_LAUNCH_APPS, APP_LAUNCH_CONSENT_TEXT } from '@virvixr/shared'
import { AR_APPS, appLaunchErrorMessage, submitAppLaunchSignup } from '@/lib/downloads'
import { DownloadsSections } from './DownloadsSections'
import { LaunchSignupForm } from './LaunchSignupForm'

describe('the downloads page', () => {
  const html = renderToStaticMarkup(createElement(DownloadsSections, { info: { virviManager: { version: '2.25.0', url: '/api/downloads/virvi-manager.zip' }, hyperfyApp: { version: '1.9.0', url: '/api/hyperfy/app.hyp' } } }))

  it('has the Creator Hub, Hyperfy and AR sections', () => {
    for (const h of ['Decentraland Creator Hub', 'Hyperfy', 'Virvi AR']) expect(html).toContain(`>${h}</h2>`)
  })

  it('offers the Virvi Manager zip with Custom Items steps and the npm route', () => {
    expect(html).toMatch(/href="[^"]*\/api\/downloads\/virvi-manager\.zip"/)
    expect(html).toContain('Custom Items')
    expect(html).toContain('Version 2.25.0')
    expect(html).toContain('npm install @virvixr/dcl')
    expect(html).toContain('href="/docs/sdk/decentraland/install/"')
  })

  it('offers the Hyperfy app', () => {
    expect(html).toMatch(/href="[^"]*\/api\/hyperfy\/app\.hyp"/)
    expect(html).toContain('Version 1.9.0')
  })

  it('shows each AR app as coming soon, with no store link yet', () => {
    expect(AR_APPS.map((a) => a.id)).toEqual([...APP_LAUNCH_APPS])
    for (const a of AR_APPS) {
      expect(a.storeUrl).toBeNull()
      expect(html).toContain(a.name)
    }
    expect(html.match(/Coming soon/g)).toHaveLength(3)
    expect(html).not.toMatch(/apps\.apple\.com|meta\.com\/experiences/)
  })

  it('never says vlm', () => {
    expect(html).not.toMatch(/vlm/i)
  })
})

describe('the launch-news form', () => {
  it('has the exact consent text and a choice per app', () => {
    const html = renderToStaticMarkup(createElement(LaunchSignupForm))
    expect(html).toContain(APP_LAUNCH_CONSENT_TEXT)
    for (const a of AR_APPS) expect(html).toContain(`value="${a.id}"`)
  })

  it('posts to the sign-up endpoint and explains refusals', async () => {
    const calls: Array<[string, RequestInit]> = []
    const ok = (async (url: string, init: RequestInit) => { calls.push([url, init]); return new Response('{"ok":true}', { status: 201 }) }) as unknown as typeof fetch
    await submitAppLaunchSignup({ email: 'a@x.com', apps: ['quest'], consent: true }, ok)
    expect(calls[0][0]).toMatch(/\/api\/app-launch-signups$/)
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ email: 'a@x.com', apps: ['quest'], consent: true })
    const bad = (async () => new Response('{"error":"invalid_email"}', { status: 400 })) as unknown as typeof fetch
    await expect(submitAppLaunchSignup({ email: 'x', apps: ['quest'], consent: true }, bad)).rejects.toThrow(appLaunchErrorMessage(400, 'invalid_email'))
    expect(appLaunchErrorMessage(429)).toMatch(/too many/i)
  })
})
