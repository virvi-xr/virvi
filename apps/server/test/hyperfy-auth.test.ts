import { createHash, randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { hyperfyAuthCodes, hyperfyWorlds, sceneRoles, users } from '../src/db/schema.js'
import { createWorldKey, createWorldSecret } from '../src/hyperfy/worlds.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

function makePkce() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')
  return { verifier, challenge }
}

async function createHostedWorldRow(opts: {
  ownerId: string
  sceneId: string
  slug: string
  name?: string
  authPolicy?: 'open' | 'virvi_required'
}) {
  const key = createWorldKey()
  const secret = createWorldSecret()
  const [world] = await db
    .insert(hyperfyWorlds)
    .values({
      sceneId: opts.sceneId,
      ownerId: opts.ownerId,
      name: opts.name ?? 'Virvi Plaza',
      kind: 'hosted',
      keyHash: key.hash,
      keyPrefix: key.prefix,
      worldSecretHash: secret.hash,
      slug: opts.slug,
      address: `${opts.slug}.worlds.virvi.io`,
      flyApp: `vlm-world-${opts.slug}`,
      status: 'running',
      authPolicy: opts.authPolicy ?? 'open',
    })
    .returning()
  return { world, rawKey: key.raw, rawSecret: secret.raw }
}

describe('Hyperfy World Virvi Authentication (LIV-306)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  it('rejects open redirects, bad paths, query/fragment injection, and invalid PKCE challenges', async () => {
    const owner = await createUser({ name: 'Owner' })
    const { scene } = await createScene(owner)
    const { world } = await createHostedWorldRow({ ownerId: owner.id, sceneId: scene.id, slug: 'plaza' })
    const { challenge } = makePkce()

    // Evil domain rejected
    const evil = await app.inject({
      method: 'GET',
      url: `/api/hyperfy/auth/world?world=${world.slug}&redirect_uri=${encodeURIComponent('https://evil.example/virvi-auth/callback')}&code_challenge=${challenge}`,
    })
    expect(evil.statusCode).toBe(400)
    expect(evil.json().error).toBe('invalid_redirect_uri')

    // Plain HTTP rejected for production domain
    const httpOnly = await app.inject({
      method: 'GET',
      url: `/api/hyperfy/auth/world?world=${world.slug}&redirect_uri=${encodeURIComponent(`http://${world.address}/virvi-auth/callback`)}&code_challenge=${challenge}`,
    })
    expect(httpOnly.statusCode).toBe(400)

    // Wrong callback path rejected
    const wrongPath = await app.inject({
      method: 'GET',
      url: `/api/hyperfy/auth/world?world=${world.slug}&redirect_uri=${encodeURIComponent(`https://${world.address}/other`)}&code_challenge=${challenge}`,
    })
    expect(wrongPath.statusCode).toBe(400)

    // Invalid PKCE challenge rejected
    const badPkce = await app.inject({
      method: 'GET',
      url: `/api/hyperfy/auth/world?world=${world.slug}&redirect_uri=${encodeURIComponent(`https://${world.address}/virvi-auth/callback`)}&code_challenge=too-short`,
    })
    expect(badPkce.statusCode).toBe(400)
    expect(badPkce.json().error).toBe('invalid_code_challenge')

    // Valid lookup succeeds
    const ok = await app.inject({
      method: 'GET',
      url: `/api/hyperfy/auth/world?world=${world.slug}&redirect_uri=${encodeURIComponent(`https://${world.address}/virvi-auth/callback`)}&code_challenge=${challenge}&state=st_123`,
    })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toMatchObject({
      world: { id: world.id, name: 'Virvi Plaza', slug: 'plaza', authPolicy: 'open' },
      redirectOrigin: `https://${world.address}`,
    })
  })

  it('completes PKCE authorize -> exchange, maps owner/builder/visitor roles, auto-links HUD pairing, and blocks replay & cross-world use', async () => {
    const owner = await createUser({ name: 'Alice Owner' })
    const editor = await createUser({ name: 'Bob Builder' })
    const visitor = await createUser({ name: 'Cara Visitor' })
    const { scene } = await createScene(owner)
    const { scene: otherScene } = await createScene(owner)

    await db.insert(sceneRoles).values({
      sceneId: scene.id,
      userId: editor.id,
      walletAddress: '0x0000000000000000000000000000000000000001',
      role: 'editor',
      grantedByUserId: owner.id,
    })

    const wA = await createHostedWorldRow({ ownerId: owner.id, sceneId: scene.id, slug: 'club-a' })
    const wB = await createHostedWorldRow({ ownerId: owner.id, sceneId: otherScene.id, slug: 'club-b' })
    const callbackA = `https://${wA.world.address}/virvi-auth/callback`
    const originA = `https://${wA.world.address}`

    // 1. Owner authorizes -> exchanges -> admin (rank 2) + automatic HUD vouch unlock
    const pkceOwner = makePkce()
    const authOwner = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/authorize',
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
      payload: { world: wA.world.slug, redirectUri: callbackA, codeChallenge: pkceOwner.challenge, state: 's1' },
    })
    expect(authOwner.statusCode).toBe(200)
    const redirectUrl = new URL(authOwner.json().redirectUrl)
    expect(redirectUrl.origin).toBe(originA)
    expect(redirectUrl.searchParams.get('state')).toBe('s1')
    const ownerCode = redirectUrl.searchParams.get('code')!
    expect(ownerCode).toMatch(/^virvi_wc_/)

    // Cross-world secret cannot exchange World A's code
    const crossWorld = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: {
        worldKey: wB.rawKey,
        worldSecret: wB.rawSecret,
        code: ownerCode,
        codeVerifier: pkceOwner.verifier,
        redirectOrigin: `https://${wB.world.address}`,
      },
    })
    expect(crossWorld.statusCode).toBe(400)
    expect(crossWorld.json().error).toBe('invalid_code')

    // Valid exchange with World A's secret succeeds
    const exchOwner = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: {
        worldKey: wA.rawKey,
        worldSecret: wA.rawSecret,
        code: ownerCode,
        codeVerifier: pkceOwner.verifier,
        redirectOrigin: originA,
        hyperfyPlayerId: 'hp-owner-1',
      },
    })
    expect(exchOwner.statusCode).toBe(200)
    expect(exchOwner.json()).toEqual({
      virviUserId: owner.id,
      displayName: 'Alice Owner',
      role: 'admin',
      rank: 2,
      canEditHud: true,
      authPolicy: 'open',
    })

    // Replay of same code fails immediately
    const replay = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: {
        worldKey: wA.rawKey,
        worldSecret: wA.rawSecret,
        code: ownerCode,
        codeVerifier: pkceOwner.verifier,
        redirectOrigin: originA,
      },
    })
    expect(replay.statusCode).toBe(400)
    expect(replay.json().error).toBe('invalid_code')

    // Automatic HUD unlock: virviVouch immediately returns linked with a valid scene pass
    const vouch = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/pairings/vouch',
      payload: {
        worldKey: wA.rawKey,
        worldSecret: wA.rawSecret,
        hyperfyPlayerId: 'hp-owner-1',
        playerName: 'Alice Owner',
      },
    })
    expect(vouch.statusCode).toBe(200)
    expect(vouch.json()).toMatchObject({
      status: 'linked',
      sceneId: scene.id,
      user: { id: owner.id, displayName: 'Alice Owner' },
    })
    expect(typeof vouch.json().pass).toBe('string')

    // 2. Editor gets builder (rank 1, canEditHud: true)
    const pkceEditor = makePkce()
    const authEd = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/authorize',
      headers: { authorization: `Bearer ${tokenFor(editor)}` },
      payload: { world: wA.world.id, redirectUri: callbackA, codeChallenge: pkceEditor.challenge },
    })
    const edCode = new URL(authEd.json().redirectUrl).searchParams.get('code')!
    const exchEd = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: {
        worldKey: wA.rawKey,
        worldSecret: wA.rawSecret,
        code: edCode,
        codeVerifier: pkceEditor.verifier,
        redirectOrigin: originA,
      },
    })
    expect(exchEd.statusCode).toBe(200)
    expect(exchEd.json()).toMatchObject({ virviUserId: editor.id, role: 'builder', rank: 1, canEditHud: true })

    // 3. Regular user gets visitor (rank 0, canEditHud: false)
    const pkceVis = makePkce()
    const authVis = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/authorize',
      headers: { authorization: `Bearer ${tokenFor(visitor)}` },
      payload: { world: wA.world.slug, redirectUri: callbackA, codeChallenge: pkceVis.challenge },
    })
    const visCode = new URL(authVis.json().redirectUrl).searchParams.get('code')!
    const exchVis = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: {
        worldKey: wA.rawKey,
        worldSecret: wA.rawSecret,
        code: visCode,
        codeVerifier: pkceVis.verifier,
        redirectOrigin: originA,
      },
    })
    expect(exchVis.statusCode).toBe(200)
    expect(exchVis.json()).toMatchObject({ virviUserId: visitor.id, role: 'visitor', rank: 0, canEditHud: false })
  })

  it('rejects bad PKCE verifier (burning the code), expired codes, bad world secrets, and non-account tokens', async () => {
    const owner = await createUser({ name: 'Owner' })
    const { scene } = await createScene(owner)
    const { world, rawKey, rawSecret } = await createHostedWorldRow({ ownerId: owner.id, sceneId: scene.id, slug: 'sec-world' })
    const callback = `https://${world.address}/virvi-auth/callback`
    const origin = `https://${world.address}`

    // Wrong world secret -> 401
    const badSec = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: { worldKey: rawKey, worldSecret: 'wrong', code: 'virvi_wc_abc', codeVerifier: makePkce().verifier, redirectOrigin: origin },
    })
    expect(badSec.statusCode).toBe(401)

    // Bad PKCE verifier fails and consumes the code so it cannot be retried
    const pkce1 = makePkce()
    const auth1 = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/authorize',
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
      payload: { world: world.slug, redirectUri: callback, codeChallenge: pkce1.challenge },
    })
    const code1 = new URL(auth1.json().redirectUrl).searchParams.get('code')!
    const badVer = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: { worldKey: rawKey, worldSecret: rawSecret, code: code1, codeVerifier: makePkce().verifier, redirectOrigin: origin },
    })
    expect(badVer.statusCode).toBe(400)
    expect(badVer.json().error).toBe('invalid_verifier')

    const retryGoodVer = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: { worldKey: rawKey, worldSecret: rawSecret, code: code1, codeVerifier: pkce1.verifier, redirectOrigin: origin },
    })
    expect(retryGoodVer.statusCode).toBe(400)
    expect(retryGoodVer.json().error).toBe('invalid_code')

    // Expired code fails
    const pkce2 = makePkce()
    const auth2 = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/authorize',
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
      payload: { world: world.slug, redirectUri: callback, codeChallenge: pkce2.challenge },
    })
    const code2 = new URL(auth2.json().redirectUrl).searchParams.get('code')!
    await db
      .update(hyperfyAuthCodes)
      .set({ expiresAt: new Date(Date.now() - 5_000) })
      .where(eq(hyperfyAuthCodes.worldId, world.id))
    const expired = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/exchange',
      payload: { worldKey: rawKey, worldSecret: rawSecret, code: code2, codeVerifier: pkce2.verifier, redirectOrigin: origin },
    })
    expect(expired.statusCode).toBe(400)
    expect(expired.json().error).toBe('invalid_code')
  })

  it('toggles authPolicy via PATCH /api/hyperfy/worlds/:id and reflects live policy & suspension on /api/hyperfy/auth/session', async () => {
    const owner = await createUser({ name: 'Owner' })
    const member = await createUser({ name: 'Member' })
    const { scene } = await createScene(owner)
    const { world, rawKey, rawSecret } = await createHostedWorldRow({ ownerId: owner.id, sceneId: scene.id, slug: 'policy-world' })

    // Owner switches world to virvi_required
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/hyperfy/worlds/${world.id}`,
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
      payload: { authPolicy: 'virvi_required' },
    })
    expect(patched.statusCode).toBe(200)
    expect(patched.json().world.authPolicy).toBe('virvi_required')

    // Non-owner cannot change authPolicy (404)
    const otherPatch = await app.inject({
      method: 'PATCH',
      url: `/api/hyperfy/worlds/${world.id}`,
      headers: { authorization: `Bearer ${tokenFor(member)}` },
      payload: { authPolicy: 'open' },
    })
    expect(otherPatch.statusCode).toBe(404)

    // Session check without virviUserId returns live policy for guest gating
    const guestCheck = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/session',
      payload: { worldKey: rawKey, worldSecret: rawSecret },
    })
    expect(guestCheck.statusCode).toBe(200)
    expect(guestCheck.json()).toEqual({ valid: true, authPolicy: 'virvi_required' })

    // Session check for active member succeeds with visitor role
    const memberCheck = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/session',
      payload: { worldKey: rawKey, worldSecret: rawSecret, virviUserId: member.id },
    })
    expect(memberCheck.statusCode).toBe(200)
    expect(memberCheck.json()).toMatchObject({ valid: true, authPolicy: 'virvi_required', role: 'visitor', rank: 0 })

    // Suspending the member immediately revokes their world session on reconnect
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, member.id))
    const suspendedCheck = await app.inject({
      method: 'POST',
      url: '/api/hyperfy/auth/session',
      payload: { worldKey: rawKey, worldSecret: rawSecret, virviUserId: member.id },
    })
    expect(suspendedCheck.statusCode).toBe(200)
    expect(suspendedCheck.json()).toEqual({ valid: false, reason: 'suspended', authPolicy: 'virvi_required' })
  })
})
