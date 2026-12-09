import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { apiKeys, eventSceneLinks, events, moderationActions, notifications, passwordResetTokens, sceneDeployments, users } from '../src/db/schema.js'
import { verifySessionToken } from '../src/auth/tokens.js'
import { freshSuspensions, resetSuspensions } from '../src/auth/suspensions.js'
import { clearPublicEventsCache } from '../src/routes/public-events.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const H = 3_600_000

/** LIV-34: a site admin warns, suspends or lifts the suspension of an account. */
describe('account suspension', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); resetSuspensions(); clearPublicEventsCache(); app = await testApp() })
  afterEach(async () => { resetSuspensions(); await app.close() })
  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const post = (admin: TestUser, url: string, payload: Record<string, unknown> = {}) => app.inject({ method: 'POST', url, headers: as(admin), payload })
  const me = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/scenes', headers })
  const board = async () => { clearPublicEventsCache(); return ((await app.inject({ method: 'GET', url: '/api/public/events' })).json().events as Array<{ title: string }>).map((e) => e.title) }

  it('a suspended account loses every way in: sessions, API keys, refresh and rooms; lifting it brings them back', async () => {
    const admin = await createUser({ role: 'admin' })
    const u = await createUser()
    const raw = 'virvi_' + 'k'.repeat(40)
    await db.insert(apiKeys).values({ userId: u.id, name: 'k', keyHash: createHash('sha256').update(raw).digest('hex'), keyPrefix: raw.slice(0, 8) })
    const refresh = tokenFor(u, { refresh: true })
    expect((await me(as(u))).statusCode).toBe(200)
    expect((await me({ authorization: `Bearer ${raw}` })).statusCode).toBe(200)

    expect((await post(admin, `/api/admin/users/${u.id}/suspend`)).json().error).toBe('reason_required')
    expect((await post(admin, `/api/admin/users/${u.id}/suspend`, { reason: 'Spam listings' })).json()).toMatchObject({ suspended: true })
    const no = await me(as(u))
    expect([no.statusCode, no.json().error]).toEqual([403, 'account_suspended'])
    expect((await me({ authorization: `Bearer ${raw}` })).json().error).toBe('account_suspended')
    expect((await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { authorization: `Bearer ${refresh}` } })).json().error).toBe('account_suspended')
    expect(verifySessionToken(tokenFor(u))).toBeNull() // a room treats them as any visitor

    expect((await post(admin, `/api/admin/users/${u.id}/unsuspend`)).json()).toEqual({ suspended: false })
    expect((await me(as(u))).statusCode).toBe(200)
    expect(verifySessionToken(tokenFor(u))).not.toBeNull()
    expect((await post(admin, `/api/admin/users/${u.id}/unsuspend`)).statusCode).toBe(409)
    const log = await db.select().from(moderationActions).where(eq(moderationActions.targetId, u.id))
    expect(log.map((l) => l.action).sort()).toEqual(['restored', 'suspended'])
  })

  it('another server learns of a suspension within its refresh', async () => {
    const u = await createUser()
    await db.update(users).set({ suspendedAt: new Date(), suspendedReason: 'x' }).where(eq(users.id, u.id))
    // This server last read the list before it: a forced read (as the refresh does) picks it up
    await freshSuspensions(true)
    expect((await me(as(u))).json().error).toBe('account_suspended')
  })

  it("a suspended account's events leave What's on", async () => {
    const admin = await createUser({ role: 'admin' })
    const u = await createUser({ name: 'Host' })
    const { scene } = await createScene(u)
    const [ev] = await db.insert(events).values({ ownerId: u.id, name: 'Their night', startTime: new Date(Date.now() + 2 * H), endTime: new Date(Date.now() + 4 * H), listedPublic: true }).returning()
    await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })
    await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', status: 'deployed', deploymentType: 'parcel', target: { parcels: ['52,-20'] } })
    expect(await board()).toEqual(['Their night'])
    await post(admin, `/api/admin/users/${u.id}/suspend`, { reason: 'Scams' })
    expect(await board()).toEqual([])
    await post(admin, `/api/admin/users/${u.id}/unsuspend`)
    expect(await board()).toEqual(['Their night'])
  })

  it('a warning reaches their bell and the log; admins and yourself are off limits', async () => {
    const admin = await createUser({ role: 'admin' })
    const other = await createUser({ role: 'admin' })
    const u = await createUser()
    expect((await post(admin, `/api/admin/users/${u.id}/warn`, { reason: 'Please stop posting spam' })).json()).toEqual({ warned: true })
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, u.id))
    expect(n).toMatchObject({ kind: 'account_warning', data: { reason: 'Please stop posting spam' } })
    expect((await post(admin, `/api/admin/users/${other.id}/suspend`, { reason: 'x' })).json().error).toBe('is_admin')
    expect((await post(admin, `/api/admin/users/${admin.id}/suspend`, { reason: 'x' })).json().error).toBe('not_yourself')
    expect((await post(u, `/api/admin/users/${admin.id}/warn`, { reason: 'x' })).statusCode).toBe(403)
  })

  it('blocks suspended users from password login/reset, blocks API keys from credential mutations, and validates auth inputs', async () => {
    const admin = await createUser({ role: 'admin' })
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'alice@example.com', password: 'Password123!', displayName: 'Alice' },
    })
    expect(reg.statusCode).toBe(201)
    const { user: registered, accessToken } = reg.json()

    // Non-string & control-char inputs cleanly return 400 (never 500)
    expect((await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 123, password: 'Password123!', displayName: 'A' } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: { bad: 1 }, password: 'Password123!' } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'PUT', url: '/api/auth/profile', headers: { authorization: `Bearer ${accessToken}` }, payload: { displayName: 'Bad\nName' } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token: { bad: 1 }, newPassword: 'Password123!' } })).statusCode).toBe(400)

    // API keys cannot change password or mutate Discord links
    const keyRes = await app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { name: 'bot' },
    })
    expect(keyRes.statusCode).toBe(201)
    const apiHeaders = { authorization: `Bearer ${keyRes.json().key}` }
    expect((await app.inject({ method: 'PUT', url: '/api/auth/profile', headers: apiHeaders, payload: { displayName: 'Hijacked' } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'PUT', url: '/api/auth/password', headers: apiHeaders, payload: { currentPassword: 'Password123!', newPassword: 'NewPassword123!' } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: '/api/auth/discord/link/start', headers: apiHeaders, payload: {} })).statusCode).toBe(403)
    expect((await app.inject({ method: 'DELETE', url: '/api/auth/discord/link', headers: apiHeaders })).statusCode).toBe(403)

    // Seed a password reset token before suspension
    const rawReset = 'r'.repeat(64)
    await db.insert(passwordResetTokens).values({
      userId: registered.id,
      token: createHash('sha256').update(rawReset).digest('hex'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    })

    // Suspend the account: login and reset-password are refused with 403, and forgot-password creates no new token
    expect((await post(admin, `/api/admin/users/${registered.id}/suspend`, { reason: 'Abuse' })).statusCode).toBe(200)

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'Password123!' },
    })
    expect([loginRes.statusCode, loginRes.json().error]).toEqual([403, 'account_suspended'])

    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: rawReset, newPassword: 'NewPassword123!' },
    })
    expect([resetRes.statusCode, resetRes.json().error]).toEqual([403, 'account_suspended'])

    const forgotRes = await app.inject({
      method: 'POST',
      url: '/api/auth/forgot-password',
      payload: { email: 'alice@example.com' },
    })
    expect(forgotRes.statusCode).toBe(200)
    expect(await db.select().from(passwordResetTokens)).toHaveLength(1)
  })
})
