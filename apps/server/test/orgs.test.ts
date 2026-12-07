import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { organizations, orgMembers, orgInvites, users } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, tokenFor } from './helpers/factories.js'

const as = (u: any) => ({ authorization: `Bearer ${tokenFor(u)}` })

describe('org roles', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(async () => { await app.close() })

  async function setup() {
    const owner = await createUser()
    const admin = await createUser()
    const admin2 = await createUser()
    const member = await createUser()
    const [org] = await db.insert(organizations).values({ name: 'Org', slug: 'org', billingOwnerId: owner.id }).returning()
    await db.insert(orgMembers).values([
      { orgId: org.id, userId: owner.id, role: 'owner' },
      { orgId: org.id, userId: admin.id, role: 'admin' },
      { orgId: org.id, userId: admin2.id, role: 'admin' },
      { orgId: org.id, userId: member.id, role: 'member' },
    ])
    return { owner, admin, admin2, member, org }
  }
  const invite = (app: any, orgId: string, user: any, role?: string) =>
    app.inject({ method: 'POST', url: `/api/orgs/${orgId}/invites`, headers: as(user), payload: { email: 'new@x.io', role } })

  // LIV-258: an invite is accepted only by the account it was sent to, and only once
  it('only the invited email accepts an invite, once', async () => {
    const { owner, org } = await setup()
    const sent = (await invite(app, org.id, owner, 'admin')).json().invite
    const accept = (u: any) => app.inject({ method: 'POST', url: '/api/orgs/accept-invite', headers: as(u), payload: { token: sent.token } })
    const stranger = await createUser({ email: 'someone@else.io' })
    const refused = await accept(stranger)
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error).toMatch(/another email address/)
    const walletOnly = await createUser({ email: null })
    expect((await accept(walletOnly)).statusCode).toBe(403)
    expect(await db.select().from(orgMembers).where(eq(orgMembers.userId, stranger.id))).toHaveLength(0)

    const invited = await createUser({ email: 'New@X.io' })
    const [a, b] = await Promise.all([accept(invited), accept(invited)])
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 400])
    const rows = await db.select().from(orgMembers).where(eq(orgMembers.userId, invited.id))
    expect(rows).toHaveLength(1)
    expect(rows[0].role).toBe('admin')
    const [row] = await db.select().from(orgInvites).where(eq(orgInvites.id, sent.id))
    expect(row.status).toBe('accepted')
  })

  it('invites: only member/admin roles, only the owner invites admins', async () => {
    const s = await setup()
    const owner = await invite(app, s.org.id, s.admin, 'owner')
    expect(owner.statusCode).toBe(400)
    expect(owner.json()).toEqual({ error: 'invalid_role' })
    expect((await invite(app, s.org.id, s.admin, 'admin')).statusCode).toBe(403)
    expect((await invite(app, s.org.id, s.admin, 'member')).statusCode).toBe(201)
    expect((await invite(app, s.org.id, s.owner, 'admin')).statusCode).toBe(201)
  })

  it('removal: nobody removes the owner, only the owner removes an admin, members may leave', async () => {
    const s = await setup()
    const del = (user: any, target: any) =>
      app.inject({ method: 'DELETE', url: `/api/orgs/${s.org.id}/members/${target.id}`, headers: as(user) })
    const o = await del(s.admin, s.owner)
    expect(o.statusCode).toBe(400)
    expect(o.json()).toEqual({ error: 'Transfer ownership first' })
    expect((await del(s.owner, s.owner)).statusCode).toBe(400)
    expect((await del(s.admin, s.admin2)).statusCode).toBe(403)
    expect((await del(s.member, s.member)).statusCode).toBe(204)
    expect((await del(s.admin, s.admin)).statusCode).toBe(204)
    expect((await del(s.owner, s.admin2)).statusCode).toBe(204)
  })

  it('validates org creation, logoUrl scheme, invite email/no-store headers, and malformed UUID params', async () => {
    const s = await setup()

    // Empty / punctuation-only slug rejected with 400
    const badSlug = await app.inject({ method: 'POST', url: '/api/orgs', headers: as(s.owner), payload: { name: '!!!' } })
    expect(badSlug.statusCode).toBe(400)

    // Unsafe logoUrl scheme rejected with 400; https and null allowed
    const xssLogo = await app.inject({
      method: 'PUT',
      url: `/api/orgs/${s.org.id}`,
      headers: as(s.owner),
      payload: { logoUrl: 'javascript:alert(1)' },
    })
    expect(xssLogo.statusCode).toBe(400)

    const okLogo = await app.inject({
      method: 'PUT',
      url: `/api/orgs/${s.org.id}`,
      headers: as(s.owner),
      payload: { logoUrl: 'https://cdn.virvi.io/logo.png' },
    })
    expect(okLogo.statusCode).toBe(200)
    expect(okLogo.json().organization.logoUrl).toBe('https://cdn.virvi.io/logo.png')

    // Invalid invite email rejected with 400; valid invite carries no-store/no-cache
    const badEmail = await app.inject({
      method: 'POST',
      url: `/api/orgs/${s.org.id}/invites`,
      headers: as(s.owner),
      payload: { email: 'not-an-email' },
    })
    expect(badEmail.statusCode).toBe(400)

    const goodInvite = await invite(app, s.org.id, s.owner, 'member')
    expect(goodInvite.statusCode).toBe(201)
    expect(goodInvite.headers['cache-control']).toBe('no-store')
    expect(goodInvite.headers['pragma']).toBe('no-cache')

    // Malformed UUIDs return 403/404 cleanly instead of Postgres 500
    const badOrg = await app.inject({ method: 'GET', url: '/api/orgs/not-a-uuid/members', headers: as(s.owner) })
    expect(badOrg.statusCode).toBe(403)
    const badUser = await app.inject({
      method: 'DELETE',
      url: `/api/orgs/${s.org.id}/members/not-a-uuid`,
      headers: as(s.owner),
    })
    expect(badUser.statusCode).toBe(404)
  })

  it('requires verified email on invite acceptance, clears activeOrgId on removal, rejects credentialed logoUrl/control chars, and sets private no-store', async () => {
    const s = await setup()

    // Unverified account with the invited email cannot accept an invite
    const sent = (await invite(app, s.org.id, s.owner, 'member')).json().invite
    const unverified = await createUser({ email: 'new@x.io', emailVerified: false })
    const res = await app.inject({
      method: 'POST',
      url: '/api/orgs/accept-invite',
      headers: as(unverified),
      payload: { token: sent.token },
    })
    expect(res.statusCode).toBe(403)
    const [pendingRow] = await db.select().from(orgInvites).where(eq(orgInvites.id, sent.id))
    expect(pendingRow.status).toBe('pending')

    // Removing a member clears their stale users.activeOrgId
    await db.update(users).set({ activeOrgId: s.org.id }).where(eq(users.id, s.member.id))
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/orgs/${s.org.id}/members/${s.member.id}`,
      headers: as(s.owner),
    })
    expect(del.statusCode).toBe(204)
    const [removedUser] = await db.select({ activeOrgId: users.activeOrgId }).from(users).where(eq(users.id, s.member.id))
    expect(removedUser.activeOrgId).toBeNull()

    // Reject credentialed logoUrl and control characters in org name / invite email
    expect(
      (await app.inject({
        method: 'PUT',
        url: `/api/orgs/${s.org.id}`,
        headers: as(s.owner),
        payload: { logoUrl: 'https://user:secret@cdn.virvi.io/logo.png' },
      })).statusCode,
    ).toBe(400)
    expect(
      (await app.inject({
        method: 'POST',
        url: '/api/orgs',
        headers: as(s.owner),
        payload: { name: 'Bad\nOrg' },
      })).statusCode,
    ).toBe(400)
    expect(
      (await app.inject({
        method: 'POST',
        url: `/api/orgs/${s.org.id}/invites`,
        headers: as(s.owner),
        payload: { email: 'user\r\n@x.io' },
      })).statusCode,
    ).toBe(400)

    // Org list & members carry Cache-Control: private, no-store
    const listRes = await app.inject({ method: 'GET', url: '/api/orgs', headers: as(s.owner) })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.headers['cache-control']).toBe('private, no-store')

    const membersRes = await app.inject({ method: 'GET', url: `/api/orgs/${s.org.id}/members`, headers: as(s.owner) })
    expect(membersRes.statusCode).toBe(200)
    expect(membersRes.headers['cache-control']).toBe('private, no-store')

    // API keys (full and read-only) cannot manage or read org memberships / invites
    for (const extra of [{ viaApiKey: true }, { readOnlyKey: true }]) {
      const headers = { authorization: `Bearer ${tokenFor(s.owner, extra)}` }
      const blockedList = await app.inject({ method: 'GET', url: `/api/orgs/${s.org.id}/members`, headers })
      expect(blockedList.statusCode).toBe(403)
      expect(blockedList.json().error).toBe('account_required')

      const blockedInvite = await app.inject({
        method: 'POST',
        url: `/api/orgs/${s.org.id}/invites`,
        headers,
        payload: { email: 'attacker@example.com', role: 'admin' },
      })
      expect(blockedInvite.statusCode).toBe(403)
      expect(blockedInvite.json().error).toBe('account_required')
    }
  })
})
