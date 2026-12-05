import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { appLaunchSignups } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, tokenFor } from './helpers/factories.js'

describe('AR app launch sign-ups', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })
  afterEach(async () => { await app.close() })

  const submit = (payload: unknown, remoteAddress = '203.0.113.20') =>
    app.inject({ method: 'POST', url: '/api/app-launch-signups', payload: payload as any, remoteAddress })
  const rows = () => db.select().from(appLaunchSignups)

  it('stores a signup with its apps and consent time', async () => {
    const res = await submit({ email: ' Ana@Example.COM ', apps: ['quest', 'vision_pro', 'quest'], consent: true })
    expect(res.statusCode).toBe(201)
    expect(res.json()).toEqual({ ok: true })
    const [row] = await rows()
    expect(row).toMatchObject({ email: 'ana@example.com', apps: ['quest', 'vision_pro'] })
    expect(Math.abs(row.consentAt.getTime() - Date.now())).toBeLessThan(5000)
  })

  it('resubmit updates: one row per email, apps replaced', async () => {
    await submit({ email: 'A@x.com', apps: ['quest'], consent: true })
    await submit({ email: 'a@x.com', apps: ['iphone'], consent: true })
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0].apps).toEqual(['iphone'])
  })

  it('refuses a bad email, no apps, an unknown app or no consent', async () => {
    const err = async (p: unknown) => { const r = await submit(p); return [r.statusCode, r.json().error] }
    expect(await err({ email: 'nope', apps: ['quest'], consent: true })).toEqual([400, 'invalid_email'])
    expect(await err({ email: 'a@x.com', apps: [], consent: true })).toEqual([400, 'apps_required'])
    expect(await err({ email: 'a@x.com', consent: true })).toEqual([400, 'apps_required'])
    expect(await err({ email: 'a@x.com', apps: ['quest', 'pc'], consent: true })).toEqual([400, 'invalid_app'])
    expect(await err({ email: 'a@x.com', apps: ['quest'] })).toEqual([400, 'consent_required'])
    expect(await rows()).toHaveLength(0)
  })

  it('a filled honeypot looks like success and stores nothing', async () => {
    const res = await submit({ email: 'bot@x.com', apps: ['quest'], consent: true, nickname: 'x' })
    expect(res.statusCode).toBe(201)
    expect(await rows()).toHaveLength(0)
  })

  it('admin only, with totals per app', async () => {
    await submit({ email: 'a@x.com', apps: ['quest', 'iphone'], consent: true })
    await submit({ email: 'b@x.com', apps: ['quest'], consent: true })
    const user = await createUser()
    const denied = await app.inject({ method: 'GET', url: '/api/admin/app-launch-signups', headers: { authorization: `Bearer ${tokenFor(user)}` } })
    expect(denied.statusCode).toBe(403)
    const admin = await createUser({ role: 'admin' })
    const res = await app.inject({ method: 'GET', url: '/api/admin/app-launch-signups', headers: { authorization: `Bearer ${tokenFor(admin)}` } })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.signups.map((s: { email: string }) => s.email)).toEqual(['b@x.com', 'a@x.com'])
    expect(body.totals).toEqual({ quest: 2, iphone: 1, vision_pro: 0 })
  })
})

describe('deleting an AR launch sign-up on request', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })
  afterEach(async () => { await app.close() })

  it('an admin deletes one sign-up; anyone else is refused', async () => {
    await app.inject({ method: 'POST', url: '/api/app-launch-signups', payload: { email: 'a@x.com', apps: ['quest'], consent: true }, remoteAddress: '203.0.113.30' })
    const [row] = await db.select().from(appLaunchSignups)
    const user = await createUser()
    const denied = await app.inject({ method: 'DELETE', url: `/api/admin/app-launch-signups/${row.id}`, headers: { authorization: `Bearer ${tokenFor(user)}` } })
    expect(denied.statusCode).toBe(403)
    const admin = `Bearer ${tokenFor(await createUser({ role: 'admin' }))}`
    const res = await app.inject({ method: 'DELETE', url: `/api/admin/app-launch-signups/${row.id}`, headers: { authorization: admin } })
    expect(res.statusCode).toBe(204)
    expect(await db.select().from(appLaunchSignups)).toHaveLength(0)
    const again = await app.inject({ method: 'DELETE', url: `/api/admin/app-launch-signups/${row.id}`, headers: { authorization: admin } })
    expect(again.statusCode).toBe(404)
    const bad = await app.inject({ method: 'DELETE', url: '/api/admin/app-launch-signups/not-a-uuid', headers: { authorization: admin } })
    expect(bad.statusCode).toBe(404)
  })
})
