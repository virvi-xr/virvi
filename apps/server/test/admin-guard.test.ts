import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { events, moderationActions, users } from '../src/db/schema.js'
import { config } from '../src/config.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, tokenFor, type TestUser } from './helpers/factories.js'
import { createDesign } from './helpers/studio.js'

// Counts the role reads `authenticate` makes (the guard's own reads go through the real function inside the module)
const roleReads = vi.hoisted(() => ({ n: 0 }))
vi.mock('../src/auth/admin.js', async (original) => {
  const real = await original<typeof import('../src/auth/admin.js')>()
  return { ...real, sessionRole: async (...args: Parameters<typeof real.sessionRole>) => { roleReads.n++; return real.sessionRole(...args) } }
})

/**
 * Admin power is the database's role, read on every request: a token minted before a demotion opens no admin route
 * (the role route included), no admin override, and no other person's design; one minted before a promotion works.
 */
describe('the admin role comes from the database', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let admin: TestUser
  let other: TestUser
  const prev = config.studioEnabled
  beforeAll(() => { (config as any).studioEnabled = true })
  afterAll(() => { (config as any).studioEnabled = prev })
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    admin = await createUser({ role: 'admin' })
    other = await createUser()
  })
  const call = (method: string, url: string, token: string, payload?: unknown) =>
    app.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}` }, payload: payload as any })

  const ADMIN_ROUTES = (f: { other: TestUser; admin: TestUser }): [string, string, unknown?][] => [
    ['GET', '/api/admin/stats'],
    ['GET', `/api/admin/users/${f.other.id}`],
    ['PUT', `/api/admin/users/${f.admin.id}/role`, { role: 'admin' }],
    ['GET', '/api/admin/ads'],
    ['GET', '/api/admin/advertiser-leads'],
    ['GET', '/api/admin/summit/signups'],
    ['PUT', '/api/admin/summit/signups/00000000-0000-4000-8000-000000000000/in-person', { status: 'confirmed' }],
    ['GET', '/api/admin/studio/flags'],
    ['GET', '/api/admin/studio/designs'],
    ['GET', '/api/admin/errors'],
    ['GET', '/api/admin/error-settings'],
    ['GET', '/api/admin/errors/reports/00000000-0000-4000-8000-000000000000/screenshot'],
  ]

  it('an admin’s token works on every admin route while they are one', async () => {
    const token = tokenFor(admin)
    for (const [m, url, body] of ADMIN_ROUTES({ other, admin })) {
      expect((await call(m, url, token, body)).statusCode, `${m} ${url}`).not.toBe(403)
    }
  })

  it('a demoted admin’s still-valid token gets 403 on every admin route, and can’t make itself admin again', async () => {
    const token = tokenFor(admin) // minted while admin
    await db.update(users).set({ role: 'creator' }).where(eq(users.id, admin.id))
    for (const [m, url, body] of ADMIN_ROUTES({ other, admin })) {
      expect((await call(m, url, token, body)).statusCode, `${m} ${url}`).toBe(403)
    }
    const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, admin.id))
    expect(row.role).toBe('creator')
  })

  it('a demoted admin’s token loses admin overrides elsewhere and Virvi support on designs', async () => {
    const token = tokenFor(admin)
    const [event] = await db.insert(events).values({ ownerId: other.id, name: 'Not yours' }).returning()
    const design = await createDesign(other)
    expect((await call('GET', `/api/events/${event.id}`, token)).statusCode).toBe(200)
    expect((await call('GET', `/api/studio/designs/${design.id}`, token)).statusCode).toBe(200)
    await db.update(users).set({ role: 'creator' }).where(eq(users.id, admin.id))
    expect((await call('GET', `/api/events/${event.id}`, token)).statusCode).toBe(403)
    expect((await call('GET', `/api/studio/designs/${design.id}`, token)).statusCode).toBe(404)
    expect((await call('POST', `/api/studio/designs/${design.id}/prompts`, token, { text: 'help' })).statusCode).toBe(404)
  })

  it('a token minted before a promotion is an admin’s at once, on the admin list and on designs alike', async () => {
    const token = tokenFor(other) // minted as a creator
    const design = await createDesign(admin)
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, other.id))
    expect((await call('GET', '/api/admin/studio/designs', token)).statusCode).toBe(200)
    expect((await call('GET', `/api/studio/designs/${design.id}`, token)).statusCode).toBe(200)
  })

  it('authenticate reads the role only for a token that claims admin', async () => {
    roleReads.n = 0
    expect((await call('GET', '/api/studio/designs', tokenFor(other))).statusCode).toBe(200)
    expect((await call('GET', '/api/scenes', tokenFor(other))).statusCode).toBe(200)
    expect(roleReads.n).toBe(0)
    expect((await call('GET', '/api/studio/designs', tokenFor(admin))).statusCode).toBe(200)
    expect(roleReads.n).toBe(1)
  })

  it('a token claiming admin for a user who is gone keeps no admin power', async () => {
    const token = tokenFor(admin)
    await db.delete(users).where(eq(users.id, admin.id))
    expect((await call('GET', `/api/events/${(await db.insert(events).values({ ownerId: other.id, name: 'x' }).returning())[0].id}`, token)).statusCode).toBe(403)
  })

  it('admin user/org endpoints reject malformed UUIDs, clamp negative pagination, and strip trial hashes', async () => {
    const token = tokenFor(admin)
    expect((await call('GET', '/api/admin/users/not-a-uuid', token)).statusCode).toBe(404)
    expect((await call('PUT', '/api/admin/users/not-a-uuid/role', token, { role: 'viewer' })).statusCode).toBe(404)
    expect((await call('DELETE', '/api/admin/users/not-a-uuid', token)).statusCode).toBe(404)
    expect((await call('GET', '/api/admin/users?limit=-5&offset=-1', token)).statusCode).toBe(200)
    expect((await call('GET', '/api/admin/orgs?limit=-5&offset=-1', token)).statusCode).toBe(200)

    const detail = await call('GET', `/api/admin/users/${other.id}`, token)
    expect(detail.statusCode).toBe(200)
    expect(detail.headers['cache-control']).toBe('private, no-store')
    expect(detail.json().user).not.toHaveProperty('trialIpHash')
    expect(detail.json().user).not.toHaveProperty('trialDeviceHash')

    // All admin list/stats endpoints set private, no-store; search escapes LIKE wildcards
    const stats = await call('GET', '/api/admin/stats', token)
    expect(stats.statusCode).toBe(200)
    expect(stats.headers['cache-control']).toBe('private, no-store')

    const wildcardSearch = await call('GET', '/api/admin/users?search=%25', token)
    expect(wildcardSearch.statusCode).toBe(200)
    expect(wildcardSearch.headers['cache-control']).toBe('private, no-store')
    expect(wildcardSearch.json().users).toEqual([])

    // Admin cannot demote themselves; role changes on others are recorded in moderation log
    const selfDemote = await call('PUT', `/api/admin/users/${admin.id}/role`, token, { role: 'creator' })
    expect(selfDemote.statusCode).toBe(400)
    expect(selfDemote.json().error).toBe('not_yourself')

    const roleChange = await call('PUT', `/api/admin/users/${other.id}/role`, token, { role: 'viewer' })
    expect(roleChange.statusCode).toBe(200)
    const modRows = await db.select().from(moderationActions).where(eq(moderationActions.targetId, other.id))
    expect(modRows.some((r) => r.action === 'role:creator->viewer')).toBe(true)

    // Control characters in moderation reasons are rejected
    expect((await call('POST', `/api/admin/users/${other.id}/warn`, token, { reason: 'bad\u0000reason' })).statusCode).toBe(400)
  })
})

