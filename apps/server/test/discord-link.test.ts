import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, and } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { userAuthMethods, userPasskeys, walletBlocks } from '../src/db/schema.js'
import { config } from '../src/config.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, tokenFor } from './helpers/factories.js'

describe('Discord OAuth account linking', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const prevId = config.discordClientId
  const prevSecret = config.discordClientSecret
  const prevOrigins = { webAppUrl: config.webAppUrl, publicUrl: config.publicUrl, proof: config.proof }

  beforeEach(async () => {
    await resetDb()
    ;(config as any).discordClientId = 'test-discord-client-id'
    ;(config as any).discordClientSecret = 'test-discord-client-secret'
    app = await testApp()
  })

  afterEach(async () => {
    Object.assign(config, prevOrigins)
    ;(config as any).discordClientId = prevId
    ;(config as any).discordClientSecret = prevSecret
    vi.restoreAllMocks()
    await app.close()
  })

  it('links Discord OAuth to an existing account, reports it on /api/auth/linked-accounts, and refuses linking an already-claimed Discord to another account', async () => {
    const alice = await createUser({ email: 'alice-discord@example.com' })
    const bob = await createUser({ email: 'bob-discord@example.com' })

    const before = await app.inject({
      method: 'GET',
      url: '/api/auth/linked-accounts',
      headers: { authorization: `Bearer ${tokenFor(alice)}` },
    })
    expect(before.statusCode).toBe(200)
    expect(before.json().discord).toBeNull()
    expect(before.json().providers.discord).toBe(true)

    // Even a tab opened on the legacy API host returns to the dashboard after linking.
    const web = 'https://dashboard.example'
    const api = 'https://api.example'
    Object.assign(config, {
      webAppUrl: web, publicUrl: api,
      proof: { ...config.proof, expectedOrigins: [web, api] },
    })
    const startRes = await app.inject({
      method: 'POST',
      url: '/api/auth/discord/link/start',
      headers: { authorization: `Bearer ${tokenFor(alice)}`, origin: api },
      payload: { returnTo: '/proof/manage/' },
    })
    expect(startRes.statusCode).toBe(200)
    const linkUrl = startRes.json().url as string
    expect(linkUrl).toContain('/api/auth/discord?linkToken=')

    const authRedirect = await app.inject({ method: 'GET', url: linkUrl })
    expect(authRedirect.statusCode).toBe(302)
    const loc = new URL(authRedirect.headers.location as string)
    expect(loc.hostname).toBe('discord.com')
    const state = loc.searchParams.get('state')!
    const rawCookies = authRedirect.headers['set-cookie']
    const cookieHeader = (Array.isArray(rawCookies) ? rawCookies : [rawCookies])
      .filter(Boolean)
      .map((c) => String(c).split(';')[0])
      .join('; ')
    expect(cookieHeader).toContain(`virvi_oauth_${state}=1`)
    expect(cookieHeader).toContain(`virvi_oauth_link_${state}=`)

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('discord.com/api/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-123', token_type: 'Bearer' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('discord.com/api/users/@me')) {
        return new Response(
          JSON.stringify({ id: '9988776655', username: 'alice_dcl', email: 'alice@discord.test', verified: true, avatar: null }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/auth/discord/callback?code=ok-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader },
    })
    expect(cbRes.statusCode).toBe(302)
    expect(cbRes.headers.location).toContain(`${web}/proof/manage/?discord_linked=1`)
    expect(cbRes.headers.location).toContain('discord_user=alice_dcl')
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    const after = await app.inject({
      method: 'GET',
      url: '/api/auth/linked-accounts',
      headers: { authorization: `Bearer ${tokenFor(alice)}` },
    })
    expect(after.statusCode).toBe(200)
    expect(after.json().discord).toEqual({ id: '9988776655', username: 'alice_dcl' })

    // Verify stored in user_auth_methods for Virvi Proof Discord binding
    const [method] = await db
      .select()
      .from(userAuthMethods)
      .where(and(eq(userAuthMethods.userId, alice.id), eq(userAuthMethods.identifier, 'discord:9988776655')))
    expect(method).toBeTruthy()

    // Bob cannot hijack Alice's already-linked Discord account
    const bobStart = await app.inject({
      method: 'POST',
      url: '/api/auth/discord/link/start',
      headers: { authorization: `Bearer ${tokenFor(bob)}` },
      payload: { returnTo: '/settings' },
    })
    const bobAuth = await app.inject({ method: 'GET', url: bobStart.json().url })
    const bobState = new URL(bobAuth.headers.location as string).searchParams.get('state')!
    const bobCookies = (Array.isArray(bobAuth.headers['set-cookie'])
      ? bobAuth.headers['set-cookie']
      : [bobAuth.headers['set-cookie']])
      .filter(Boolean)
      .map((c) => String(c).split(';')[0])
      .join('; ')

    const bobCb = await app.inject({
      method: 'GET',
      url: `/api/auth/discord/callback?code=ok-code&state=${encodeURIComponent(bobState)}`,
      headers: { cookie: bobCookies },
    })
    expect(bobCb.statusCode).toBe(302)
    expect(bobCb.headers.location).toBe(`${web}/settings?discord_error=already_linked`)

    // Refuses disconnecting Discord when it is the user's only auth method
    const blockedUnlink = await app.inject({
      method: 'DELETE',
      url: '/api/auth/discord/link',
      headers: { authorization: `Bearer ${tokenFor(alice)}` },
    })
    expect(blockedUnlink.statusCode).toBe(409)
    expect(blockedUnlink.json().error).toBe('last_auth_method')

    // Once Alice has another sign-in method (email), she can disconnect Discord cleanly
    await db.insert(userAuthMethods).values({
      userId: alice.id,
      type: 'email',
      identifier: 'alice-discord@example.com',
      credentialHash: 'hash',
    })
    const unlinkRes = await app.inject({
      method: 'DELETE',
      url: '/api/auth/discord/link',
      headers: { authorization: `Bearer ${tokenFor(alice)}` },
    })
    expect(unlinkRes.statusCode).toBe(200)
    expect(unlinkRes.json().disconnected).toBe(true)

    const afterUnlink = await app.inject({
      method: 'GET',
      url: '/api/auth/linked-accounts',
      headers: { authorization: `Bearer ${tokenFor(alice)}` },
    })
    expect(afterUnlink.json().discord).toBeNull()
  })

  it('prevents account lockout when only unverified/blocked wallets exist, and allows unlinking Discord when an active passkey exists', async () => {
    const carol = await createUser({ email: 'carol-lockout@example.com' })
    const unverifiedWallet = '0x' + 'a'.repeat(40)
    const blockedWallet = '0x' + 'b'.repeat(40)

    await db.insert(userAuthMethods).values([
      { userId: carol.id, type: 'oauth', identifier: 'discord:5544332211', metadata: { username: 'carol' } },
      { userId: carol.id, type: 'wallet', identifier: unverifiedWallet, metadata: { verified: false } },
      { userId: carol.id, type: 'wallet', identifier: blockedWallet, metadata: { verified: true } },
    ])
    await db.insert(walletBlocks).values({ wallet: blockedWallet, userId: carol.id, reason: 'reissue' })

    // Neither the unverified wallet nor the blocked wallet counts as a usable sign-in method
    const blockedRes = await app.inject({
      method: 'DELETE',
      url: '/api/auth/discord/link',
      headers: { authorization: `Bearer ${tokenFor(carol)}` },
    })
    expect(blockedRes.statusCode).toBe(409)
    expect(blockedRes.json().error).toBe('last_auth_method')

    // Enrolling an active passkey counts as a real sign-in method, allowing Discord disconnect
    await db.insert(userPasskeys).values({
      userId: carol.id,
      credentialId: 'cred-carol-passkey-1',
      publicKey: 'cHVibGljLWtleQ',
      counter: 0,
      label: 'Carol Touch ID',
    })

    const okRes = await app.inject({
      method: 'DELETE',
      url: '/api/auth/discord/link',
      headers: { authorization: `Bearer ${tokenFor(carol)}` },
    })
    expect(okRes.statusCode).toBe(200)
    expect(okRes.json().disconnected).toBe(true)
  })
})
