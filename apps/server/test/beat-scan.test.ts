import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, beatScenes, mediaAssets, sceneCollaborators } from '../src/db/schema.js'
import { walletFromScan } from '../src/beats/scan.js'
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

  it('GET /api/beats/pass gives the signed-in person their pass as a QR', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/beats/pass', headers: { authorization: `Bearer ${tokenFor(host)}` } })
    expect(res.statusCode).toBe(200)
    expect(res.json().svg).toMatch(/^<svg/)
    expect(res.json().refreshInMs).toBeLessThanOrEqual(60_000)
  })
})
