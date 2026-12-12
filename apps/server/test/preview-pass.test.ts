import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { locationSetups, previewApprovals, sceneCollaborators, sceneRoles, scenes } from '../src/db/schema.js'
import { verifySessionToken } from '../src/auth/tokens.js'
import { setDclDirectory } from '../src/analytics/dcl-directory.js'
import { approvePreview, revokePreviewApproval, startPreviewRequest } from '../src/preview/approvals.js'
import { resetDb } from './helpers/db.js'
import { createElement, createInstance, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'
import { createAnalyticsScene } from './helpers/analytics.js'
import { createSetup } from './helpers/setups.js'
import { FakeDclDirectory } from './helpers/fake-dcl.js'
import { SCENE_META, signedSceneHeaders } from './helpers/dcl-sign.js'

// A database error inside the approval checks (sign-in's liveApproval, authenticate's previewPassLive), switched on per test
const failing = vi.hoisted(() => ({ on: false }))
vi.mock('../src/preview/approvals.js', async (orig) => {
  const m = await orig<typeof import('../src/preview/approvals.js')>()
  const fail = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    if (failing.on) throw new Error('db down')
    return fn(...a)
  }
  return { ...m, liveApproval: fail(m.liveApproval), previewPassLive: fail(m.previewPassLive) }
})

// Sign-in names the editing state, and an approved local preview gets a preview pass held to the HUD's routes.
// Every sign-in here is a REAL Decentraland signed fetch (no verifier mock).
const PATH = '/api/auth/platform'
const LOCALHOST = { hostname: 'localhost:8000', protocol: 'v3', serverName: 'LocalPreview' }
const PREVIEW_ID = `b64-${Buffer.from('/Users/me/projects/heliovora-host').toString('base64')}`
const OTHER_PREVIEW_ID = `b64-${Buffer.from('/Users/me/projects/something-else-host').toString('base64')}`

describe('sign-in editing state and the preview pass', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let walletA: string
  let walletB: string
  const prevMode = config.mode

  beforeAll(async () => {
    ;(config as any).mode = 'cloud'
    walletA = (await signedSceneHeaders({ method: 'POST', path: PATH, wallet: 'a' })).wallet
    walletB = (await signedSceneHeaders({ method: 'POST', path: PATH, wallet: 'b' })).wallet
  })
  afterAll(() => {
    ;(config as any).mode = prevMode
  })
  beforeEach(async () => {
    await resetDb()
    setDclDirectory(new FakeDclDirectory())
    app = await testApp()
  })
  afterEach(async () => {
    vi.useRealTimers()
    failing.on = false
    await app.close()
  })

  async function signIn(opts: { body?: Record<string, unknown>; metadata?: Record<string, unknown>; wallet?: 'a' | 'b' } = {}) {
    const body = JSON.stringify(opts.body ?? {})
    const { headers } = await signedSceneHeaders({ method: 'POST', path: PATH, body, metadata: opts.metadata, wallet: opts.wallet })
    const res = await app.inject({ method: 'POST', url: PATH, headers: { ...headers, 'content-type': 'application/json' }, payload: body })
    expect(res.statusCode, res.body).toBe(200)
    return res.json()
  }
  const previewSignIn = (sceneId: string, signedSceneId = PREVIEW_ID, wallet: 'a' | 'b' = 'a') =>
    signIn({ body: { sceneId, user: { displayName: 'Me' } }, metadata: { realm: LOCALHOST, sceneId: signedSceneId }, wallet })
  const deployedSignIn = (sceneId: string | undefined, wallet: 'a' | 'b' = 'a', metadata: Record<string, unknown> = {}) =>
    signIn({ body: { ...(sceneId !== undefined ? { sceneId } : {}), user: { displayName: 'Me' } }, wallet, metadata })

  /** Starts a request for the preview and approves it, as the dashboard would. */
  async function approve(sceneId: string, userId: string, role: 'host' | 'cohost' | 'editor', opts: { signedSceneId?: string; wallet?: string; now?: Date } = {}) {
    const input = { sceneId, wallet: opts.wallet ?? walletA, signedSceneId: opts.signedSceneId ?? PREVIEW_ID }
    const { code } = await startPreviewRequest(input, opts.now)
    return approvePreview({ code, userId, role }, opts.now)
  }

  /** The owner (wallet a), their scene with one instance, and a live approval for the preview. */
  async function approvedFixture() {
    const owner = await createUser({ wallet: walletA, name: 'Owner' })
    const { scene, preset } = await createScene(owner)
    const element = await createElement(preset.id)
    const instance = await createInstance(element.id)
    const approval = await approve(scene.id, owner.id, 'host')
    const answer = await previewSignIn(scene.id)
    return { owner, scene, preset, element, instance, approval, answer, h: { authorization: `Bearer ${answer.accessToken}` } }
  }
  const move = { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }

  describe('local preview (cloud mode)', () => {
    it('no approval: a visitor pass, editing off as preview_unapproved', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      const answer = await previewSignIn(scene.id)
      expect(answer.scene.sceneId).toBeNull()
      expect(answer.editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
      const claims = verifySessionToken(answer.accessToken)!
      expect(claims.via).toBeUndefined()
      expect(claims.sceneId).toBeNull()
    })

    it('approved: a preview pass for the scene, acting as the approver, editing on as host', async () => {
      const { owner, scene, approval, answer } = await approvedFixture()
      expect(answer.scene.sceneId).toBe(scene.id)
      expect(answer.editing).toEqual({
        state: 'on', role: 'host', editAreas: null,
        preview: { approvalId: approval.id, expiresAt: approval.expiresAt!.toISOString() },
      })
      const claims = verifySessionToken(answer.accessToken)! as any
      expect(claims).toMatchObject({ kind: 'scene', via: 'preview', approvalId: approval.id, sceneId: scene.id, locationId: null, id: owner.id, wallet: walletA, verified: true })
      expect(answer.refreshToken).toBeNull()
      // Never outlives the approval
      expect(claims.exp * 1000).toBeLessThanOrEqual(approval.expiresAt!.getTime())
    })

    it('an approval near its end caps the pass at the approval end', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      const approval = await approve(scene.id, owner.id, 'host', { now: new Date(Date.now() - 24 * 3600_000 + 60_000) })
      const answer = await previewSignIn(scene.id)
      expect(answer.editing.state).toBe('on')
      const exp = (verifySessionToken(answer.accessToken)! as any).exp * 1000
      expect(exp).toBeLessThanOrEqual(approval.expiresAt!.getTime())
      expect(exp).toBeGreaterThan(Date.now())
    })

    it('the pass edits in its scene, and is refused off the HUD routes and in other scenes', async () => {
      const { owner, scene, instance, h } = await approvedFixture()
      expect((await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })).statusCode).toBe(200)
      const cohost = '0x00000000000000000000000000000000000000c4'
      const refused: Array<[string, string, object | undefined]> = [
        ['POST', `/api/scenes/${scene.id}/roles`, { wallet: cohost, role: 'cohost' }],
        ['POST', `/api/scenes/${scene.id}/transfer-host`, { wallet: cohost }],
        ['POST', '/api/upload-tokens', { sceneId: scene.id }],
        ['POST', '/api/auth/handoff', {}],
        ['GET', '/api/keys', undefined],
      ]
      for (const [method, url, payload] of refused) {
        const res = await app.inject({ method: method as any, url, headers: h, payload })
        expect([res.statusCode, res.json().error], `${method} ${url}`).toEqual([403, 'preview_pass_not_allowed'])
      }
      const roles = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/roles`, headers: { authorization: `Bearer ${tokenFor(owner)}` } })
      expect(JSON.stringify(roles.json())).not.toContain(cohost)
      const [still] = await db.select({ ownerId: scenes.ownerId }).from(scenes).where(eq(scenes.id, scene.id))
      expect(still.ownerId).toBe(owner.id)

      // The same owner's other scene: the pass is bound to its own
      const other = await createScene(owner, 'Other')
      const theirs = await createInstance((await createElement(other.preset.id)).id)
      const res = await app.inject({ method: 'PUT', url: `/api/instances/${theirs.id}`, headers: h, payload: move })
      expect(res.statusCode).toBe(403)
      expect(res.json().error).toBe('scene_pass_not_allowed')
    })

    it('an edit through the pass is recorded as via preview', async () => {
      const { scene, instance, h } = await approvedFixture()
      expect((await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })).statusCode).toBe(200)
      const { sceneActivity } = await import('../src/db/schema.js')
      const rows = await db.select().from(sceneActivity).where(and(eq(sceneActivity.sceneId, scene.id), eq(sceneActivity.action, 'instance.updated')))
      expect(rows.map((r) => r.via)).toEqual(['preview'])
    })

    it('revoked: the next request is 401 preview_approval_ended, and sign-in is unapproved again', async () => {
      const { scene, instance, approval, h } = await approvedFixture()
      expect((await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })).statusCode).toBe(200)
      expect(await revokePreviewApproval(approval.id, scene.id)).toBe(true)
      const res = await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })
      expect([res.statusCode, res.json().error]).toEqual([401, 'preview_approval_ended'])
      expect((await previewSignIn(scene.id)).editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
    })

    it('24 h + 1 ms after approval: a pass that is still valid is refused 401 preview_approval_ended', async () => {
      const { scene, approval, answer, h } = await approvedFixture()
      // A pass whose own life would run past the approval (as if issued without the cap): only the approval check stops it
      const { exp: _exp, iat: _iat, ...claims } = verifySessionToken(answer.accessToken)! as any
      const longPass = app.jwt.sign(claims, { expiresIn: '72h' })
      expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: { authorization: `Bearer ${longPass}` } })).statusCode).toBe(200)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(approval.approvedAt!.getTime() + 24 * 3600_000 + 1))
      const res = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: { authorization: `Bearer ${longPass}` } })
      expect([res.statusCode, res.json().error]).toEqual([401, 'preview_approval_ended'])
      // The pass sign-in issued has expired by then on its own
      expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: h })).statusCode).toBe(401)
    })

    it('approver loses edit access: the next request is 401, and a fresh sign-in is unapproved', async () => {
      const owner = await createUser({ wallet: '0x00000000000000000000000000000000000000d1' })
      const editor = await createUser({ wallet: walletA, name: 'Editor' })
      const { scene, preset } = await createScene(owner)
      const instance = await createInstance((await createElement(preset.id)).id)
      await db.insert(sceneCollaborators).values({ sceneId: scene.id, userId: editor.id, role: 'editor' })
      await approve(scene.id, editor.id, 'editor')
      const answer = await previewSignIn(scene.id)
      expect(answer.editing).toMatchObject({ state: 'on', role: 'editor' })
      const h = { authorization: `Bearer ${answer.accessToken}` }
      expect((await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })).statusCode).toBe(200)

      await db.delete(sceneCollaborators).where(eq(sceneCollaborators.userId, editor.id))
      const res = await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })
      expect([res.statusCode, res.json().error]).toEqual([401, 'preview_approval_ended'])
      // Also on a route the pass may not use: the approval check comes first
      const keys = await app.inject({ method: 'GET', url: '/api/keys', headers: h })
      expect([keys.statusCode, keys.json().error]).toEqual([401, 'preview_approval_ended'])
      const again = await previewSignIn(scene.id)
      expect(again.editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
      expect(again.scene.sceneId).toBeNull()
    })

    it('a host demoted to editor signs in as editor (role recomputed, not the approved one)', async () => {
      const owner = await createUser({ wallet: walletA })
      const newHost = await createUser({ wallet: '0x00000000000000000000000000000000000000d2' })
      const { scene } = await createScene(owner)
      await approve(scene.id, owner.id, 'host')
      await db.update(scenes).set({ ownerId: newHost.id }).where(eq(scenes.id, scene.id))
      await db.insert(sceneCollaborators).values({ sceneId: scene.id, userId: owner.id, role: 'editor' })
      const answer = await previewSignIn(scene.id)
      expect(answer.editing).toMatchObject({ state: 'on', role: 'editor' })
      expect(answer.scene.sceneId).toBe(scene.id)
    })

    it('the same wallet with another signed scene id is unapproved', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      await approve(scene.id, owner.id, 'host')
      const answer = await previewSignIn(scene.id, OTHER_PREVIEW_ID)
      expect(answer.editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
      expect(answer.scene.sceneId).toBeNull()
    })

    it('another wallet with the same signed scene id is unapproved', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      await approve(scene.id, owner.id, 'host')
      const answer = await previewSignIn(scene.id, PREVIEW_ID, 'b')
      expect(answer.editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
      expect(answer.scene.sceneId).toBeNull()
    })

    it('an approval for one scene does not open another scene named in the body', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      const other = await createScene(owner, 'Other')
      await approve(scene.id, owner.id, 'host')
      const answer = await previewSignIn(other.scene.id)
      expect(answer.editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
      expect(answer.scene.sceneId).toBeNull()
    })

    it('the wallet no longer on the approving account: unapproved', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      await approve(scene.id, owner.id, 'host')
      const { userAuthMethods } = await import('../src/db/schema.js')
      await db.delete(userAuthMethods).where(eq(userAuthMethods.identifier, walletA))
      const answer = await previewSignIn(scene.id)
      expect(answer.editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
      expect(verifySessionToken(answer.accessToken)!.id).not.toBe(owner.id)
    })

    it('a deleted scene: unapproved, and the pass already issued stops', async () => {
      const { scene, h } = await approvedFixture()
      await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, scene.id))
      const res = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: h })
      expect([res.statusCode, res.json().error]).toEqual([401, 'preview_approval_ended'])
      expect((await previewSignIn(scene.id)).editing).toEqual({ state: 'off', reason: 'preview_unapproved', preview: true })
    })

    it('a signed guest in preview: editing off as guest', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      const answer = await signIn({ body: { sceneId: scene.id }, metadata: { realm: LOCALHOST, sceneId: PREVIEW_ID, isGuest: true } })
      expect(answer.guest).toBe(true)
      expect(answer.editing).toEqual({ state: 'off', reason: 'guest', preview: true })
    })

    it('a signed guest at a deployed realm: editing off as guest, not in preview (the HUD shows nothing)', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      const answer = await deployedSignIn(scene.id, 'a', { isGuest: true })
      expect(answer.guest).toBe(true)
      expect(answer.editing).toEqual({ state: 'off', reason: 'guest', preview: false })
      // An old package (no scene id in the body) still gets no editing key
      const old = await deployedSignIn(undefined, 'a', { isGuest: true })
      expect(old.guest).toBe(true)
      expect(old.editing).toBeUndefined()
    })

    it('a database error checking the pass on a request is 503 auth_unavailable (a retry), not 401', async () => {
      const { instance, h } = await approvedFixture()
      failing.on = true
      const res = await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })
      expect([res.statusCode, res.json().error]).toEqual([503, 'auth_unavailable'])
      failing.on = false
      expect((await app.inject({ method: 'PUT', url: `/api/instances/${instance.id}`, headers: h, payload: move })).statusCode).toBe(200)
    })

    it('a database error checking the approval at sign-in is 503 auth_unavailable, not a visitor pass', async () => {
      const { scene } = await approvedFixture()
      failing.on = true
      const body = JSON.stringify({ sceneId: scene.id, user: { displayName: 'Me' } })
      const { headers } = await signedSceneHeaders({ method: 'POST', path: PATH, body, metadata: { realm: LOCALHOST, sceneId: PREVIEW_ID } })
      const res = await app.inject({ method: 'POST', url: PATH, headers: { ...headers, 'content-type': 'application/json' }, payload: body })
      expect([res.statusCode, res.json().error]).toEqual([503, 'auth_unavailable'])
      expect(res.json().accessToken).toBeUndefined()
      failing.on = false
      expect((await previewSignIn(scene.id)).editing).toMatchObject({ state: 'on' })
    })

    it('stamps last seen on use, at most once a minute', async () => {
      const { approval, scene, h } = await approvedFixture()
      await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: h })
      await vi.waitFor(async () => {
        const [row] = await db.select({ lastSeenAt: previewApprovals.lastSeenAt }).from(previewApprovals).where(eq(previewApprovals.id, approval.id))
        expect(row.lastSeenAt).not.toBeNull()
      })
      const [first] = await db.select({ lastSeenAt: previewApprovals.lastSeenAt }).from(previewApprovals).where(eq(previewApprovals.id, approval.id))
      await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: h })
      await new Promise((r) => setTimeout(r, 50))
      const [second] = await db.select({ lastSeenAt: previewApprovals.lastSeenAt }).from(previewApprovals).where(eq(previewApprovals.id, approval.id))
      expect(second.lastSeenAt!.getTime()).toBe(first.lastSeenAt!.getTime())
    })
  })

  describe('deployed realms never match a preview approval', () => {
    it('an official realm with the approved signed scene id gets no preview pass', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      await approve(scene.id, owner.id, 'host', { signedSceneId: SCENE_META.sceneId })
      const answer = await deployedSignIn(scene.id)
      expect(answer.scene.sceneId).toBeNull()
      expect(verifySessionToken(answer.accessToken)!.via).toBeUndefined()
      expect(answer.editing).toEqual({ state: 'off', reason: 'not_linked', preview: false })
    })

    it('a hostname that only starts like localhost is not a preview', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      await approve(scene.id, owner.id, 'host')
      const answer = await signIn({ body: { sceneId: scene.id }, metadata: { realm: { ...LOCALHOST, hostname: 'localhost.evil.example' }, sceneId: PREVIEW_ID } })
      expect(answer.scene.sceneId).toBeNull()
      expect(verifySessionToken(answer.accessToken)!.via).toBeUndefined()
      expect(answer.editing).toEqual({ state: 'off', reason: 'deployment_unrecognised', preview: false })
    })
  })

  describe('old packages', () => {
    // An old core sends `config.sceneId || sceneInfo.sceneId` (scene.json), so a UUID can arrive from a package that
    // predates `editing`. It reads user, accessToken, refreshToken, verified, scene and guest; the added `editing` key is
    // ignored. Those fields must be what the same sign-in gets with no scene id at all.
    const oldBody = (sceneId?: string) => ({
      ...(sceneId ? { sceneId } : {}),
      user: { displayName: 'Me', userId: 'x', isGuest: false },
      world: 'decentraland',
      location: { sceneId: sceneId ?? null, parcel: '10,20' },
      environment: { platform: 'decentraland' },
    })
    const oldFields = (a: any) => {
      const { iat: _i, exp: _e, ...claims } = verifySessionToken(a.accessToken)! as any
      return { user: a.user, refreshToken: a.refreshToken, verified: a.verified, scene: a.scene, guest: a.guest, claims }
    }

    it('a UUID scene id with an old-style body: the fields an old client reads are unchanged', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      // Preview (cloud mode), no approval
      const previewWith = await signIn({ body: oldBody(scene.id), metadata: { realm: LOCALHOST, sceneId: PREVIEW_ID } })
      const previewWithout = await signIn({ body: oldBody(), metadata: { realm: LOCALHOST, sceneId: PREVIEW_ID } })
      expect(oldFields(previewWith)).toEqual(oldFields(previewWithout))
      expect(previewWith.scene).toEqual({ sceneId: null, locationId: null })
      // Deployed, unlinked
      expect(oldFields(await signIn({ body: oldBody(scene.id) }))).toEqual(oldFields(await signIn({ body: oldBody() })))
      // Deployed, linked: the same binding as a sign-in that names no scene
      const loc = await createAnalyticsScene({ locationKey: 'gc:10,20', baseParcel: '10,20', parcels: ['10,20'], activeEntityId: SCENE_META.sceneId } as any)
      const setup = await createSetup(loc.id, scene.id)
      await db.update(locationSetups).set({ deploymentEntityId: SCENE_META.sceneId }).where(eq(locationSetups.id, setup.id))
      const linkedWith = await signIn({ body: oldBody(scene.id) })
      expect(oldFields(linkedWith)).toEqual(oldFields(await signIn({ body: oldBody() })))
      expect(linkedWith.scene.sceneId).toBe(scene.id)
      // A stranger there too
      expect(oldFields(await signIn({ body: oldBody(scene.id), wallet: 'b' }))).toEqual(oldFields(await signIn({ body: oldBody(), wallet: 'b' })))
    })

    it('no scene id in the body: no editing key at all, in preview or deployed', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      await approve(scene.id, owner.id, 'host')
      const preview = await signIn({ body: { user: { displayName: 'Me' } }, metadata: { realm: LOCALHOST, sceneId: PREVIEW_ID } })
      expect(Object.keys(preview).sort()).toEqual(['accessToken', 'refreshToken', 'scene', 'user', 'verified'])
      expect(preview.scene).toEqual({ sceneId: null, locationId: null })
      const deployed = await deployedSignIn(undefined)
      expect(Object.keys(deployed).sort()).toEqual(['accessToken', 'refreshToken', 'scene', 'user', 'verified'])
      const notUuid = await deployedSignIn('not-a-uuid')
      expect(notUuid.editing).toBeUndefined()
      const guest = await signIn({ body: {}, metadata: { realm: LOCALHOST, sceneId: PREVIEW_ID, isGuest: true } })
      expect(Object.keys(guest).sort()).toEqual(['accessToken', 'guest', 'refreshToken', 'user', 'verified'])
    })
  })

  describe('deployed', () => {
    /** The owner (wallet a) and their scene, set up at the signed parcel with the signed deployment recorded. */
    async function linked() {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      const loc = await createAnalyticsScene({ locationKey: 'gc:10,20', baseParcel: '10,20', parcels: ['10,20'], activeEntityId: SCENE_META.sceneId } as any)
      const setup = await createSetup(loc.id, scene.id)
      await db.update(locationSetups).set({ deploymentEntityId: SCENE_META.sceneId }).where(eq(locationSetups.id, setup.id))
      return { owner, scene, loc }
    }

    it('bound, owner wallet: editing on as host', async () => {
      const { scene } = await linked()
      const answer = await deployedSignIn(scene.id)
      expect(answer.scene.sceneId).toBe(scene.id)
      expect(answer.editing).toEqual({ state: 'on', role: 'host', editAreas: null })
      expect(verifySessionToken(answer.accessToken)!.via).toBeUndefined()
    })

    it("bound, a stranger's wallet: editing off as no_role", async () => {
      const { scene } = await linked()
      const answer = await deployedSignIn(scene.id, 'b')
      expect(answer.scene.sceneId).toBe(scene.id)
      expect(answer.editing).toEqual({ state: 'off', reason: 'no_role', preview: false })
    })

    it('no destination for the scene: not_linked', async () => {
      const owner = await createUser({ wallet: walletA })
      const { scene } = await createScene(owner)
      expect((await deployedSignIn(scene.id)).editing).toEqual({ state: 'off', reason: 'not_linked', preview: false })
      // A location with no active setup is not linked either
      await createAnalyticsScene({ locationKey: 'gc:10,20', baseParcel: '10,20', parcels: ['10,20'] } as any)
      expect((await deployedSignIn(scene.id)).editing).toEqual({ state: 'off', reason: 'not_linked', preview: false })
    })

    it('the location is set up for another scene: linked_elsewhere', async () => {
      const { owner } = await linked()
      const mine = await createScene(owner, 'Mine')
      const answer = await deployedSignIn(mine.scene.id)
      expect(answer.editing).toEqual({ state: 'off', reason: 'linked_elsewhere', preview: false })
    })

    it('a deployment Virvi did not record: deployment_unrecognised; directory down: directory_down', async () => {
      const { scene } = await linked()
      await db.update(locationSetups).set({ deploymentEntityId: 'bafyrecordedbefore' })
      // The directory shows the signed entity live, by a deployer it cannot name: the setup is kept, unbound
      const dir = new FakeDclDirectory()
      dir.addScene({ entityId: SCENE_META.sceneId, base: '10,20', parcels: ['10,20'] } as any)
      setDclDirectory(dir)
      expect((await deployedSignIn(scene.id)).editing).toEqual({ state: 'off', reason: 'deployment_unrecognised', preview: false })
      dir.down = true
      expect((await deployedSignIn(scene.id)).editing).toEqual({ state: 'off', reason: 'directory_down', preview: false })
    })

    it('a deleted scene: scene_deleted', async () => {
      const { scene } = await linked()
      await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, scene.id))
      expect((await deployedSignIn(scene.id)).editing).toEqual({ state: 'off', reason: 'scene_deleted', preview: false })
    })

    // A wallet with no role gets no HUD at a deployed place, whatever the binding (spec, "Who sees the HUD"): the
    // reason the place isn't bound is only for wallets with a role
    describe('a stranger at a place that is not bound to the scene: no_role; the owner there: the real reason', () => {
      const NO_ROLE = { state: 'off', reason: 'no_role', preview: false }

      it('an unlinked place', async () => {
        const owner = await createUser({ wallet: walletA })
        const { scene } = await createScene(owner)
        expect((await deployedSignIn(scene.id, 'b')).editing).toEqual(NO_ROLE)
        expect((await deployedSignIn(scene.id, 'a')).editing).toEqual({ state: 'off', reason: 'not_linked', preview: false })
      })

      it('a place linked to another scene', async () => {
        const { owner } = await linked()
        const mine = await createScene(owner, 'Mine')
        expect((await deployedSignIn(mine.scene.id, 'b')).editing).toEqual(NO_ROLE)
        expect((await deployedSignIn(mine.scene.id, 'a')).editing).toEqual({ state: 'off', reason: 'linked_elsewhere', preview: false })
      })

      it('a deployment Virvi did not record, and the directory down', async () => {
        const { scene } = await linked()
        await db.update(locationSetups).set({ deploymentEntityId: 'bafyrecordedbefore' })
        const dir = new FakeDclDirectory()
        dir.addScene({ entityId: SCENE_META.sceneId, base: '10,20', parcels: ['10,20'] } as any)
        setDclDirectory(dir)
        expect((await deployedSignIn(scene.id, 'b')).editing).toEqual(NO_ROLE)
        expect((await deployedSignIn(scene.id, 'a')).editing).toEqual({ state: 'off', reason: 'deployment_unrecognised', preview: false })
        dir.down = true
        expect((await deployedSignIn(scene.id, 'b')).editing).toEqual(NO_ROLE)
        expect((await deployedSignIn(scene.id, 'a')).editing).toEqual({ state: 'off', reason: 'directory_down', preview: false })
      })

      it('a deleted scene', async () => {
        const { scene } = await linked()
        await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, scene.id))
        expect((await deployedSignIn(scene.id, 'b')).editing).toEqual(NO_ROLE)
        expect((await deployedSignIn(scene.id, 'a')).editing).toEqual({ state: 'off', reason: 'scene_deleted', preview: false })
      })

      it('a realm Virvi does not recognise', async () => {
        const owner = await createUser({ wallet: walletA })
        const { scene } = await createScene(owner)
        const realm = { ...LOCALHOST, hostname: 'localhost.evil.example' }
        expect((await signIn({ body: { sceneId: scene.id }, metadata: { realm, sceneId: PREVIEW_ID }, wallet: 'b' })).editing).toEqual(NO_ROLE)
        expect((await signIn({ body: { sceneId: scene.id }, metadata: { realm, sceneId: PREVIEW_ID }, wallet: 'a' })).editing).toEqual({ state: 'off', reason: 'deployment_unrecognised', preview: false })
      })

      it('a wallet with a scene role (an editor) at an unlinked place gets the real reason', async () => {
        const owner = await createUser({ wallet: '0x00000000000000000000000000000000000000d3' })
        const { scene } = await createScene(owner)
        await db.insert(sceneRoles).values({ sceneId: scene.id, walletAddress: walletB, role: 'editor' })
        expect((await deployedSignIn(scene.id, 'b')).editing).toEqual({ state: 'off', reason: 'not_linked', preview: false })
      })
    })
  })
})
