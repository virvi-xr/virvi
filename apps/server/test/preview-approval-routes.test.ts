import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { buildApp } from '../src/app.js'
import { config } from '../src/config.js'
import { previewApprovals, sceneActivity, sceneCollaborators } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'

// A signed fetch is `x-identity-auth-chain-0: <realm>|<signed scene id>|<guest?>|<wallet>` here; the real verifier is covered elsewhere.
vi.mock('../src/middleware/dcl-auth.js', () => ({
  hasDclAuthHeaders: (h: Record<string, unknown>) => !!h['x-identity-auth-chain-0'],
  verifyDclSignedFetch: async () => { throw new Error('unused') },
  verifyDclSceneRequest: async (_m: string, _p: string, h: Record<string, string>) => {
    const [hostname, sceneId, guest, wallet] = String(h['x-identity-auth-chain-0']).split('|')
    if (!wallet) throw new Error('bad signature')
    return { wallet, scene: { sceneId, parcel: '0,0', realm: { hostname, serverName: 'x' }, isGuest: guest === 'guest' }, bodySigned: true }
  },
}))

const SIGNED_SCENE = `b64-${Buffer.from('/Users/me/projects/my-scene-host').toString('base64')}`

describe('preview approval routes', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let owner: TestUser
  let stranger: TestUser
  let wallet: string
  let sceneId: string

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    wallet = randomWallet()
    owner = await createUser({ name: 'Owner', wallet })
    stranger = await createUser({ name: 'Stranger', wallet: randomWallet() })
    sceneId = (await createScene(owner, 'Preview Scene')).scene.id
  })
  afterEach(async () => {
    await app.close()
  })

  const as = (u: TestUser, extra: Record<string, unknown> = {}) => ({ authorization: `Bearer ${tokenFor(u, extra)}` })
  const signed = (w: string, over: { realm?: string; guest?: boolean } = {}) =>
    ({ 'x-identity-auth-chain-0': `${over.realm ?? 'localhost:8000'}|${SIGNED_SCENE}|${over.guest ? 'guest' : 'ok'}|${w}` })
  const start = (headers: Record<string, string>, body: unknown = { sceneId }) =>
    app.inject({ method: 'POST', url: '/api/preview/requests', headers, payload: body as object })
  const codeOf = (approveUrl: string) => approveUrl.split('/').pop()!
  const request = async (w = wallet) => {
    const res = await start(signed(w))
    expect(res.statusCode).toBe(201)
    return codeOf(res.json().approveUrl)
  }

  describe('POST /api/preview/requests', () => {
    it('201 with the approve link and expiry for a local preview', async () => {
      const res = await start(signed(wallet))
      expect(res.statusCode).toBe(201)
      const { approveUrl, expiresAt } = res.json()
      expect(approveUrl).toMatch(new RegExp(`^${config.webAppUrl}/pair/preview/[A-Z0-9]+$`))
      expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now())
      expect(Object.keys(res.json()).sort()).toEqual(['approveUrl', 'expiresAt'])
    })

    it('403 preview_only for a deployed realm', async () => {
      const res = await start(signed(wallet, { realm: 'peer.decentraland.org' }))
      expect(res.statusCode).toBe(403)
      expect(res.json().error).toBe('preview_only')
      expect(await db.select().from(previewApprovals)).toHaveLength(0)
    })

    it('403 guest for a guest', async () => {
      const res = await start(signed(wallet, { guest: true }))
      expect(res.statusCode).toBe(403)
      expect(res.json().error).toBe('guest')
    })

    it('401 without a valid signed fetch, 400 without a scene id, 404 for an unknown scene', async () => {
      expect((await start({})).statusCode).toBe(401)
      expect((await start(signed(wallet), {})).statusCode).toBe(400)
      expect((await start(signed(wallet), { sceneId: '00000000-0000-4000-8000-000000000009' })).statusCode).toBe(404)
    })

    it('is rate limited to 10 a minute', async () => {
      const limited = await buildApp({ logger: false, backfill: false })
      await limited.ready()
      try {
        const codes: number[] = []
        for (let i = 0; i < 11; i++) codes.push((await limited.inject({ method: 'POST', url: '/api/preview/requests', headers: signed(wallet), payload: { sceneId } })).statusCode)
        expect(codes.slice(0, 10).every((c) => c === 201)).toBe(true)
        expect(codes[10]).toBe(429)
      } finally {
        await limited.close()
      }
    })
  })

  describe('GET /api/preview/requests/:code', () => {
    it('shows the scene, label and wallet, and that the owner can approve', async () => {
      const code = await request()
      const res = await app.inject({ method: 'GET', url: `/api/preview/requests/${code}`, headers: as(owner) })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({ scene: { id: sceneId, name: 'Preview Scene' }, label: 'my-scene-host', wallet, canApprove: true, reason: null, hours: 24 })
    })

    it('reports no_access for an account with no role on the scene, and wallet_not_linked for an unlinked wallet', async () => {
      const code = await request()
      const b = await app.inject({ method: 'GET', url: `/api/preview/requests/${code}`, headers: as(stranger) })
      expect(b.json()).toMatchObject({ canApprove: false, reason: 'no_access' })
      // A code is not a way to read a scene's name: an account that can't edit it doesn't get one
      expect(b.json().scene).toEqual({ id: sceneId, name: null })

      const editor = await createUser({ name: 'Editor', wallet: randomWallet() })
      await db.insert(sceneCollaborators).values({ sceneId, userId: editor.id, role: 'editor' })
      const e = await app.inject({ method: 'GET', url: `/api/preview/requests/${code}`, headers: as(editor) })
      expect(e.json()).toMatchObject({ canApprove: false, reason: 'wallet_not_linked', scene: { id: sceneId, name: 'Preview Scene' } })
    })

    it('404 for an unknown or expired code', async () => {
      expect((await app.inject({ method: 'GET', url: '/api/preview/requests/ZZZZZZ', headers: as(owner) })).statusCode).toBe(404)
      const code = await request()
      await db.update(previewApprovals).set({ codeExpiresAt: new Date(Date.now() - 1000) }).where(eq(previewApprovals.sceneId, sceneId))
      expect((await app.inject({ method: 'GET', url: `/api/preview/requests/${code}`, headers: as(owner) })).statusCode).toBe(404)
    })

    it('refuses a trial token, a scene pass and no session', async () => {
      const code = await request()
      expect((await app.inject({ method: 'GET', url: `/api/preview/requests/${code}` })).statusCode).toBe(401)
      expect((await app.inject({ method: 'GET', url: `/api/preview/requests/${code}`, headers: as(owner, { trial: true }) })).statusCode).toBe(403)
      expect((await app.inject({ method: 'GET', url: `/api/preview/requests/${code}`, headers: as(owner, { kind: 'scene', sceneId }) })).statusCode).toBe(403)
    })
  })

  describe('POST /api/preview/requests/:code/approve', () => {
    const approve = (code: string, u: TestUser, extra: Record<string, unknown> = {}) =>
      app.inject({ method: 'POST', url: `/api/preview/requests/${code}/approve`, headers: as(u, extra), payload: {} })

    it('200 with the approval, lasting 24 hours, and records activity via preview', async () => {
      const code = await request()
      const res = await approve(code, owner)
      expect(res.statusCode).toBe(200)
      const { approval } = res.json()
      expect(Object.keys(approval).sort()).toEqual(['expiresAt', 'id'])
      expect(new Date(approval.expiresAt).getTime() - Date.now()).toBeGreaterThan(23.9 * 3600_000)
      const [row] = await db.select().from(previewApprovals).where(eq(previewApprovals.id, approval.id))
      expect(row).toMatchObject({ userId: owner.id, role: 'host', sceneId })
      const [act] = await db.select().from(sceneActivity).where(eq(sceneActivity.sceneId, sceneId))
      expect(act).toMatchObject({ via: 'preview', action: 'preview.approved', actorUserId: owner.id, subjectId: approval.id })
      // the code is spent
      expect((await approve(code, owner)).statusCode).toBe(404)
    })

    it('403 no_access for an account with no edit role, leaving the request pending', async () => {
      const code = await request()
      const res = await approve(code, stranger)
      expect(res.statusCode).toBe(403)
      expect(res.json().error).toBe('no_access')
      expect((await db.select().from(previewApprovals))[0].approvedAt).toBeNull()
    })

    it('403 wallet_not_linked for the right account with an unlinked wallet', async () => {
      const code = await request(randomWallet())
      const res = await approve(code, owner)
      expect(res.statusCode).toBe(403)
      expect(res.json().error).toBe('wallet_not_linked')
      expect((await db.select().from(previewApprovals))[0].approvedAt).toBeNull()
    })

    it('an editor may approve a preview of their own wallet', async () => {
      const w = randomWallet()
      const editor = await createUser({ name: 'Editor', wallet: w })
      await db.insert(sceneCollaborators).values({ sceneId, userId: editor.id, role: 'editor' })
      const res = await approve(await request(w), editor)
      expect(res.statusCode).toBe(200)
      expect((await db.select().from(previewApprovals))[0].role).toBe('editor')
    })

    it('404 for an unknown code; refuses a trial token and a scene pass', async () => {
      expect((await approve('ZZZZZZ', owner)).statusCode).toBe(404)
      const code = await request()
      expect((await approve(code, owner, { trial: true })).statusCode).toBe(403)
      expect((await approve(code, owner, { kind: 'scene', sceneId })).statusCode).toBe(403)
      expect((await db.select().from(previewApprovals))[0].approvedAt).toBeNull()
    })
  })

  describe('scene approvals list and revoke', () => {
    const list = (u: TestUser, id = sceneId, extra: Record<string, unknown> = {}) =>
      app.inject({ method: 'GET', url: `/api/scenes/${id}/preview-approvals`, headers: as(u, extra) })
    const revoke = (u: TestUser, approvalId: string, id = sceneId) =>
      app.inject({ method: 'DELETE', url: `/api/scenes/${id}/preview-approvals/${approvalId}`, headers: as(u) })
    const approved = async () => {
      const code = await request()
      return (await app.inject({ method: 'POST', url: `/api/preview/requests/${code}/approve`, headers: as(owner), payload: {} })).json().approval.id as string
    }

    it('lists the live approvals with the exact shape', async () => {
      const id = await approved()
      const res = await list(owner)
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({
        approvals: [{ id, label: 'my-scene-host', wallet, role: 'host', approvedAt: expect.any(String), expiresAt: expect.any(String), lastSeenAt: null }],
      })
    })

    it('revokes with 204, then the approval is gone and a repeat is 404; records activity', async () => {
      const id = await approved()
      expect((await revoke(owner, id)).statusCode).toBe(204)
      expect((await list(owner)).json().approvals).toEqual([])
      expect((await revoke(owner, id)).statusCode).toBe(404)
      const acts = await db.select().from(sceneActivity).where(eq(sceneActivity.action, 'preview.revoked'))
      expect(acts).toHaveLength(1)
      expect(acts[0].via).toBe('preview')
    })

    it('404 when the approval is not that scene\'s', async () => {
      const id = await approved()
      const other = (await createScene(owner, 'Other')).scene.id
      expect((await revoke(owner, id, other)).statusCode).toBe(404)
      expect((await list(owner)).json().approvals).toHaveLength(1)
    })

    it('another account cannot list or revoke, and nothing changes', async () => {
      const id = await approved()
      expect((await list(stranger)).statusCode).toBe(403)
      expect((await revoke(stranger, id)).statusCode).toBe(403)
      expect((await list(owner)).json().approvals).toHaveLength(1)
    })

    it('refuses a trial token and a scene pass', async () => {
      await approved()
      expect((await list(owner, sceneId, { trial: true })).statusCode).toBe(403)
      expect((await list(owner, sceneId, { kind: 'scene', sceneId })).statusCode).toBe(403)
    })
  })
})
