import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, beatScenes, mediaAssets, sceneCollaborators, userAuthMethods } from '../src/db/schema.js'
import { nameFromScan, walletFromScan } from '../src/beats/scan.js'
import { ensResolver } from '../src/beats/recipient.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-181 method 1: the host's staff scan an attendee's wallet QR code at an in-person event. */
const H = 3_600_000
const at = (ms: number) => new Date(Date.now() + ms)

describe('walletFromScan', () => {
  it('reads plain addresses and ethereum: links, and nothing else', () => {
    const w = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
    expect(walletFromScan(w)).toBe(w.toLowerCase())
    expect(walletFromScan(`ethereum:${w}`)).toBe(w.toLowerCase())
    expect(walletFromScan(`ethereum:pay-${w}@137`)).toBe(w.toLowerCase())
    expect(walletFromScan(`ethereum:${w}?value=0`)).toBe(w.toLowerCase())
    expect(walletFromScan('https://virvi.io')).toBeNull()
    expect(walletFromScan('0x1234')).toBeNull()
    expect(walletFromScan(undefined)).toBeNull()
  })

  it('a token payment link names the attendee in address=, never the token; other calls and the zero address are not wallets', () => {
    const token = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'
    const guest = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
    expect(walletFromScan(`ethereum:${token}@137/transfer?address=${guest}&uint256=1e6`)).toBe(guest.toLowerCase())
    expect(walletFromScan(`ethereum:pay-${token}@137/transfer?uint256=1&address=${guest}`)).toBe(guest.toLowerCase())
    expect(walletFromScan(`ethereum:${token}/approve?address=${guest}`)).toBeNull()
    expect(walletFromScan(`ethereum:${token}/transfer?uint256=1`)).toBeNull()
    expect(walletFromScan('0x0000000000000000000000000000000000000000')).toBeNull()
    expect(walletFromScan('ethereum:0x0000000000000000000000000000000000000000@137')).toBeNull()
  })

  it('takes a QR a wallet wrote in capitals, and a trailing slash or fragment', () => {
    const w = '0xabcdef0123456789abcdef0123456789abcdef01'
    expect(walletFromScan(`ETHEREUM:${w.toUpperCase()}@137`)).toBe(w)
    expect(walletFromScan(`${w}/`)).toBe(w)
    expect(walletFromScan(`ethereum:${w}#x`)).toBe(w)
  })
})

describe('nameFromScan', () => {
  it('reads a .eth name, bare or as an ethereum: link, and nothing else', () => {
    expect(nameFromScan(' Steve.ETH ')).toBe('Steve.ETH')
    expect(nameFromScan('ethereum:steve.eth@1')).toBe('steve.eth')
    expect(nameFromScan('ethereum:pay-pay.steve.eth?value=0')).toBe('pay.steve.eth')
    expect(nameFromScan('steve.com')).toBeNull()
    expect(nameFromScan('0xAbCdEf0123456789aBcDeF0123456789AbCdEf01')).toBeNull()
    expect(nameFromScan(7)).toBeNull()
  })
})

describe('POST /api/beats/:beatId/scan', () => {
  const prev = config.beats
  let app: Awaited<ReturnType<typeof testApp>>
  let host: TestUser, sceneA: string, imageId: string
  beforeEach(async () => {
    await resetDb()
    ;(config as any).beats = { ...config.beats, enabled: true, chain: 'polygon' }
    app = await testApp()
    host = await createUser({ wallet: randomWallet(), name: 'Door Staff' })
    sceneA = (await createScene(host, 'A')).scene.id
    const [m] = await db.insert(mediaAssets).values({ ownerId: host.id, filename: 'b.png', contentType: 'image/png', sizeBytes: 1, storageKey: 'k', publicUrl: 'https://cdn.example/b.png' }).returning()
    imageId = m.id
  })
  afterEach(async () => { ;(config as any).beats = prev; await app.close() })

  let tokenSeq = 500
  async function seed(over: Partial<typeof beats.$inferInsert> = {}) {
    const [b] = await db.insert(beats).values({
      chain: 'polygon', ownerUserId: host.id, name: 'Gig', description: '', imageMediaId: imageId, imageUrl: 'https://cdn.example/f.png',
      tokenId: tokenSeq++, status: 'live', minPresentSeconds: 3600, supplyCap: 2, startsAt: at(-H), endsAt: at(H), ...over,
    }).returning()
    await db.insert(beatScenes).values({ beatId: b.id, sceneId: sceneA })
    return b
  }
  const scan = (beatId: string, code: string, u: TestUser = host) =>
    app.inject({ method: 'POST', url: `/api/beats/${beatId}/scan`, headers: { authorization: `Bearer ${tokenFor(u)}` }, payload: { code } })

  it('claims for the scanned wallet with no time-present check, once, links the account, and the list says who scanned', async () => {
    const b = await seed()
    const wallet = randomWallet()
    const attendee = await createUser({ wallet })
    const res = await scan(b.id, `ethereum:${wallet}`)
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toMatchObject({ result: 'claimed', wallet: expect.stringMatching(/^0x/) })
    const [claim] = await db.select().from(beatClaims).where(eq(beatClaims.beatId, b.id))
    expect(claim).toMatchObject({ status: 'claimed', source: 'scan', scannedBy: host.id, userId: attendee.id, wallet: wallet.toLowerCase() })
    expect((await scan(b.id, wallet)).json().error).toBe('already_claimed')
    const list = await app.inject({ method: 'GET', url: `/api/beats/${b.id}/claimants`, headers: { authorization: `Bearer ${tokenFor(host)}` } })
    expect(list.json().claimants?.[0] ?? list.json()[0]).toMatchObject({ scanned: { by: 'Door Staff' } })
  })

  it('keeps the cap and the window, refuses nonsense, and refuses anyone who can’t run the event', async () => {
    const b = await seed({ supplyCap: 1 })
    expect((await scan(b.id, randomWallet())).statusCode).toBe(200)
    expect((await scan(b.id, randomWallet())).json().error).toBe('all_claimed')
    expect((await scan(b.id, 'hello')).json().error).toBe('bad_code')
    const later = await seed({ startsAt: at(H), endsAt: at(2 * H) })
    expect((await scan(later.id, randomWallet())).json().error).toBe('not_started')
    const viewer = await createUser()
    await db.insert(sceneCollaborators).values({ sceneId: sceneA, userId: viewer.id, role: 'viewer' })
    expect((await scan(later.id, randomWallet(), viewer)).statusCode).toBe(403)
    const stranger = await createUser()
    expect([403, 404]).toContain((await scan(later.id, randomWallet(), stranger)).statusCode)
  })

  it('refuses a BEAT whose host left scanning out (LIV-181 allowed list)', async () => {
    const b = await seed({ allowedClaims: ['code'] })
    expect((await scan(b.id, randomWallet())).json().error).toBe('platform_not_allowed')
  })

  it('a BEAT pass claims for the account: to its first wallet, or waiting; old passes and unconfirmed accounts are refused', async () => {
    const { passFor, PASS_SLOT_MS } = await import('../src/beats/pass.js')
    const { users } = await import('../src/db/schema.js')
    const b = await seed({ supplyCap: 10 })
    const wallet = randomWallet()
    const withWallet = await createUser({ wallet })
    const r1 = await scan(b.id, passFor(withWallet.id))
    expect(r1.json(), r1.body).toMatchObject({ result: 'claimed', waiting: false })
    const [c1] = await db.select().from(beatClaims).where(eq(beatClaims.userId, withWallet.id))
    expect(c1).toMatchObject({ wallet: wallet.toLowerCase(), status: 'claimed', source: 'scan' })
    expect((await scan(b.id, passFor(withWallet.id))).json().error).toBe('already_claimed')

    const noWallet = await createUser()
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, noWallet.id))
    expect((await scan(b.id, passFor(noWallet.id))).json()).toMatchObject({ result: 'claimed', waiting: true, wallet: null })
    expect((await db.select().from(beatClaims).where(eq(beatClaims.userId, noWallet.id)))[0].status).toBe('waiting')

    const unconfirmed = await createUser()
    await db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, unconfirmed.id))
    expect((await scan(b.id, passFor(unconfirmed.id))).json().error).toBe('verify_email')
    expect((await scan(b.id, passFor(noWallet.id, Date.now() - 3 * PASS_SLOT_MS))).json().error).toBe('pass_expired')
    expect((await scan(b.id, passFor(noWallet.id).replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A')))).json().error).toBe('pass_expired')
  })

  const check = (beatId: string, code: string, u: TestUser = host) =>
    app.inject({ method: 'POST', url: `/api/beats/${beatId}/scan/check`, headers: { authorization: `Bearer ${tokenFor(u)}` }, payload: { code } })

  it('a .eth name claims for the wallet it points to, and the answer names it', async () => {
    const b = await seed()
    const wallet = randomWallet()
    ensResolver.resolve = async (n) => (n === 'guest.eth' ? wallet : null)
    const res = await scan(b.id, 'Guest.eth')
    expect(res.json(), res.body).toMatchObject({ result: 'claimed', name: 'guest.eth', wallet: expect.stringMatching(/^0x/) })
    const [claim] = await db.select().from(beatClaims).where(eq(beatClaims.beatId, b.id))
    expect(claim).toMatchObject({ wallet: wallet.toLowerCase(), source: 'scan', scannedBy: host.id })
    expect((await scan(b.id, 'nobody.eth')).json().error).toBe('name_not_found')
    ensResolver.resolve = async () => { throw new Error('down') }
    expect((await scan(b.id, 'guest.eth')).statusCode).toBe(503)
  })

  it('check says who a code is, without claiming, and only for someone who can run the event', async () => {
    const b = await seed()
    const wallet = randomWallet()
    ensResolver.resolve = async () => wallet
    expect((await check(b.id, 'guest.eth')).json()).toEqual({ wallet: wallet.toLowerCase(), name: 'guest.eth', pass: false })
    expect((await check(b.id, `ethereum:${wallet}@137`)).json()).toEqual({ wallet: wallet.toLowerCase(), name: null, pass: false })
    const { passFor } = await import('../src/beats/pass.js')
    expect((await check(b.id, passFor(host.id))).json()).toEqual({ wallet: null, name: null, pass: true })
    expect((await check(b.id, 'hello')).json().error).toBe('bad_code')
    expect(await db.select().from(beatClaims).where(eq(beatClaims.beatId, b.id))).toHaveLength(0)
    const stranger = await createUser()
    expect([403, 404]).toContain((await check(b.id, wallet, stranger)).statusCode)
  })

  it('GET /api/beats/scannable lists only BEATs the caller runs that can be scanned for now or within a day', async () => {
    const list = async (u: TestUser = host) =>
      (await app.inject({ method: 'GET', url: '/api/beats/scannable', headers: { authorization: `Bearer ${tokenFor(u)}` } })).json().map((b: any) => b.name)
    await seed({ name: 'Now' })
    await seed({ name: 'Tonight', status: 'paid', startsAt: at(5 * H), endsAt: at(8 * H) })
    await seed({ name: 'Ran over', status: 'ended', startsAt: at(-5 * H), endsAt: at(-H) })
    await seed({ name: 'Next week', status: 'paid', startsAt: at(7 * 24 * H), endsAt: at(7 * 24 * H + H) })
    await seed({ name: 'Long over', status: 'ended', startsAt: at(-50 * H), endsAt: at(-49 * H) })
    await seed({ name: 'Code only', allowedClaims: ['code'] })
    await seed({ name: 'Draft', status: 'draft' })
    expect((await list()).sort()).toEqual(['Now', 'Ran over', 'Tonight'])
    const attendee = await createUser()
    expect(await list(attendee)).toEqual([])
    const admin = await createUser({ role: 'admin' })
    expect(await list(admin)).toEqual([])
  })

  it('GET /api/beats/pass gives the signed-in person their pass as a QR', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/beats/pass', headers: { authorization: `Bearer ${tokenFor(host)}` } })
    expect(res.statusCode).toBe(200)
    expect(res.json().svg).toMatch(/^<svg/)
    expect(res.json().refreshInMs).toBeLessThanOrEqual(60_000)
  })

  it('does not attribute a scanned wallet claim to an account with an unverified wallet auth method', async () => {
    const b = await seed()
    const wallet = randomWallet()
    const attacker = await createUser()
    await db.insert(userAuthMethods).values({
      userId: attacker.id,
      type: 'wallet',
      identifier: wallet.toLowerCase(),
      metadata: { verified: false },
    })
    const res = await scan(b.id, wallet)
    expect(res.statusCode, res.body).toBe(200)
    const [claim] = await db.select().from(beatClaims).where(eq(beatClaims.beatId, b.id))
    expect(claim.wallet).toBe(wallet.toLowerCase())
    expect(claim.userId).toBeNull()
  })

  it('refuses scanning a wallet whose tracking row was opted out (deleteRequested)', async () => {
    const b = await seed()
    const wallet = randomWallet()
    const attendee = await createUser({ wallet })
    await db.insert(beatClaims).values({
      beatId: b.id,
      userId: attendee.id,
      wallet: wallet.toLowerCase(),
      status: 'present',
      deleteRequested: true,
      consentVersion: 0,
      secondsPresent: 0,
    })
    const res = await scan(b.id, wallet)
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toBe('not_available')
  })
})
