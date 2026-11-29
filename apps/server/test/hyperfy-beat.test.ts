import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { BEAT_CODE_CONSENT_VERSION } from '@virvixr/shared'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, beatScenes, hyperfyWorlds } from '../src/db/schema.js'
import { codeFor, readCode, readCodeWay, readTicket, readTicketWay, ticketFor } from '../src/beats/claim-code.js'
import { createWorldKey } from '../src/hyperfy/worlds.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-193: a Hyperfy world running the Virvi app shows its visitors the BEAT's rotating code to claim on virvi.io. */
const H = 3_600_000
const at = (ms: number) => new Date(Date.now() + ms)
const ID = '0d2b496b-760b-4d41-b912-9938fefd58f8'

describe('Hyperfy codes', () => {
  it('are their own way: a Hyperfy code is not a door code, and neither can be relabelled', () => {
    const t = 1_800_000_000_000
    const h = codeFor(ID, t, 'hyperfy')
    expect(h.endsWith('.h')).toBe(true)
    expect(readCodeWay(h, t)).toEqual({ beatId: ID, way: 'hyperfy' })
    expect(readCode(h, t)).toBeNull()
    // The door code's signature with `.h` added, and the Hyperfy code without it, both fail
    expect(readCodeWay(`${codeFor(ID, t)}.h`, t)).toBeNull()
    expect(readCodeWay(h.slice(0, -2), t)).toBeNull()
    expect(readCodeWay(`${h}.x`, t)).toBeNull()
    const ticket = ticketFor(ID, t, 'hyperfy')
    expect(readTicketWay(ticket, t)).toEqual({ beatId: ID, way: 'hyperfy' })
    expect(readTicket(ticket, t)).toBeNull()
    expect(readTicketWay(ticket.slice(0, -2), t)).toBeNull()
  })
})

describe('GET /api/hyperfy/beat and claiming with it', () => {
  const prev = config.beats
  let app: Awaited<ReturnType<typeof testApp>>
  let host: TestUser, sceneId: string, key: string
  beforeEach(async () => {
    await resetDb()
    ;(config as any).beats = { ...config.beats, enabled: true, chain: 'polygon' }
    app = await testApp()
    host = await createUser({ wallet: randomWallet() })
    sceneId = (await createScene(host, 'A')).scene.id
    const k = createWorldKey()
    key = k.raw
    await db.insert(hyperfyWorlds).values({ sceneId, ownerId: host.id, name: 'W', keyHash: k.hash, keyPrefix: k.prefix })
  })
  afterEach(async () => { ;(config as any).beats = prev; await app.close() })
  let seq = 1900
  async function seed(over: Partial<typeof beats.$inferInsert> = {}, scene = sceneId) {
    const [b] = await db.insert(beats).values({
      chain: 'polygon', ownerUserId: host.id, name: 'Gig', description: 'Thanks', imageUrl: 'https://cdn.example/f.png',
      tokenId: seq++, status: 'live', minPresentSeconds: 600, supplyCap: 5, startsAt: at(-H), endsAt: at(H), ...over,
    }).returning()
    await db.insert(beatScenes).values({ beatId: b.id, sceneId: scene })
    return b
  }
  const worldBeat = (k = key) => app.inject({ method: 'GET', url: '/api/hyperfy/beat', headers: { authorization: `Bearer ${k}` } })

  it('gives the world its running BEAT, a Hyperfy code, its link and QR', async () => {
    const b = await seed()
    const res = await worldBeat()
    expect(res.statusCode).toBe(200)
    const beat = res.json().beat
    expect(beat).toMatchObject({ id: b.id, name: 'Gig', minPresentSeconds: 600, imageUrl: 'https://cdn.example/f.png' })
    expect(readCodeWay(beat.code)).toEqual({ beatId: b.id, way: 'hyperfy' })
    expect(beat.claimUrl).toContain(`/claim/?c=${encodeURIComponent(beat.code)}`)
    const qr = await app.inject({ method: 'GET', url: beat.qrUrl.replace(/^https?:\/\/[^/]+/, '') })
    expect(qr.statusCode).toBe(200)
    expect(qr.headers['content-type']).toBe('image/png')
    // A door code, or nonsense, gets no QR here
    expect((await app.inject({ method: 'GET', url: `/api/hyperfy/beat-qr.png?c=${encodeURIComponent(codeFor(b.id))}` })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/api/hyperfy/beat-qr.png?c=x' })).statusCode).toBe(404)
  })

  it('gives nothing for a bad key, a BEAT not allowed in Hyperfy, one not started or ended, or another scene', async () => {
    expect((await worldBeat('nope')).statusCode).toBe(401)
    await seed({ allowedClaims: ['decentraland'] })
    await seed({ startsAt: at(H), endsAt: at(2 * H) })
    await seed({ startsAt: at(-2 * H), endsAt: at(-H / 2), status: 'ended' })
    await seed({ status: 'draft' })
    await seed({}, (await createScene(host, 'B')).scene.id)
    expect((await worldBeat()).json()).toEqual({ beat: null })
    const ok = await seed({ allowedClaims: ['hyperfy'] })
    expect((await worldBeat()).json().beat.id).toBe(ok.id)
  })

  it('a visitor claims with the Hyperfy code on virvi.io; a door-only BEAT refuses it', async () => {
    const b = await seed()
    const { code } = (await worldBeat()).json().beat
    const opened = await app.inject({ method: 'POST', url: '/api/beats/claim-code/open', payload: { code } })
    expect(opened.statusCode, opened.body).toBe(200)
    const wallet = randomWallet()
    const visitor = await createUser({ wallet })
    const res = await app.inject({ method: 'POST', url: '/api/beats/claim-code/claim', headers: { authorization: `Bearer ${tokenFor(visitor)}` }, payload: { ticket: opened.json().ticket, consentVersion: BEAT_CODE_CONSENT_VERSION } })
    expect(res.statusCode, res.body).toBe(200)
    const [row] = await db.select().from(beatClaims).where(eq(beatClaims.beatId, b.id))
    expect(row).toMatchObject({ source: 'hyperfy', status: 'claimed', wallet: wallet.toLowerCase() })

    // The host later limits it to the door: the Hyperfy code (and its ticket) no longer work
    await db.update(beats).set({ allowedClaims: ['code'] }).where(eq(beats.id, b.id))
    const again = await app.inject({ method: 'POST', url: '/api/beats/claim-code/open', payload: { code: codeFor(b.id, Date.now(), 'hyperfy') } })
    expect(again.json().error).toBe('platform_not_allowed')
  })
})
