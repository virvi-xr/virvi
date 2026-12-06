import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { BEAT_CODE_CONSENT_VERSION } from '@virvixr/shared'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, beatScenes, mediaAssets, users } from '../src/db/schema.js'
import { CODE_SLOT_MS, codeFor, readCode, readTicket, TICKET_MS, ticketFor } from '../src/beats/claim-code.js'
import { passFor, readPass } from '../src/beats/pass.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-181 method 2: a code at the door that changes every 30 s; the claim page swaps it for a 15-minute ticket. */
const H = 3_600_000
const at = (ms: number) => new Date(Date.now() + ms)
const ID = '0d2b496b-760b-4d41-b912-9938fefd58f8'

describe('door codes and tickets', () => {
  it('a code is fresh for the grace, then expires; tampering fails', () => {
    const t = 1_800_000_000_000
    const code = codeFor(ID, t)
    expect(readCode(code, t)).toBe(ID)
    expect(readCode(code, t + 2 * CODE_SLOT_MS)).toBe(ID)
    expect(readCode(code, t + 4 * CODE_SLOT_MS)).toBeNull()
    expect(readCode(code.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), t)).toBeNull()
    expect(readCode(code.replace(ID, '11111111-1111-1111-1111-111111111111'), t)).toBeNull()
    const ticket = ticketFor(ID, t)
    expect(readTicket(ticket, t + TICKET_MS - 1)).toBe(ID)
    expect(readTicket(ticket, t + TICKET_MS + 1)).toBeNull()

    // Multibyte UTF-8 signature with identical UTF-16 length must return null (never throw RangeError in timingSafeEqual)
    const [cid, slotStr] = code.split('.')
    const utf8Sig = 'é'.repeat(22)
    expect(readCode(`${cid}.${slotStr}.${utf8Sig}`, t)).toBeNull()
    const [tid, untilStr] = ticket.split('.')
    expect(readTicket(`${tid}.${untilStr}.${utf8Sig}`, t)).toBeNull()

    // Non-canonical numeric slot / until (leading zeros or spaces) are rejected
    expect(readCode(`${cid}.0${slotStr}.${code.split('.')[2]}`, t)).toBeNull()
    expect(readCode(`${cid}. ${slotStr} .${code.split('.')[2]}`, t)).toBeNull()
    expect(readTicket(`${tid}.0${untilStr}.${ticket.split('.')[2]}`, t)).toBeNull()

    // Passes reject multibyte signatures, leading zeros, and trailing segments
    const pass = passFor(ID, t)
    expect(readPass(pass, t)).toBe(ID)
    expect(readPass(`${pass}.extra`, t)).toBeNull()
    const passParts = pass.split('.')
    expect(readPass(`${passParts[0]}.${passParts[1]}.${utf8Sig}`, t)).toBeNull()
    expect(readPass(`${passParts[0]}.0${passParts[1]}.${passParts[2]}`, t)).toBeNull()
  })
})

describe('claiming with the door code', () => {
  const prev = config.beats
  let app: Awaited<ReturnType<typeof testApp>>
  let host: TestUser, sceneA: string, imageId: string
  beforeEach(async () => {
    await resetDb()
    ;(config as any).beats = { ...config.beats, enabled: true, chain: 'polygon' }
    app = await testApp()
    host = await createUser({ wallet: randomWallet() })
    sceneA = (await createScene(host, 'A')).scene.id
    const [m] = await db.insert(mediaAssets).values({ ownerId: host.id, filename: 'b.png', contentType: 'image/png', sizeBytes: 1, storageKey: 'k', publicUrl: 'https://cdn.example/b.png' }).returning()
    imageId = m.id
  })
  afterEach(async () => { ;(config as any).beats = prev; await app.close() })
  let seq = 900
  async function seed(over: Partial<typeof beats.$inferInsert> = {}) {
    const [b] = await db.insert(beats).values({
      chain: 'polygon', ownerUserId: host.id, name: 'Gig', description: 'Thanks', imageMediaId: imageId, imageUrl: 'https://cdn.example/f.png',
      tokenId: seq++, status: 'live', minPresentSeconds: 3600, supplyCap: 5, startsAt: at(-H), endsAt: at(H), ...over,
    }).returning()
    await db.insert(beatScenes).values({ beatId: b.id, sceneId: sceneA })
    return b
  }
  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const doorCode = async (beatId: string) => (await app.inject({ method: 'GET', url: `/api/beats/${beatId}/claim-code`, headers: as(host) })).json()
  const open = (code: string) => app.inject({ method: 'POST', url: '/api/beats/claim-code/open', payload: { code } })
  const claim = (u: TestUser, ticket: string, extra: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: '/api/beats/claim-code/claim', headers: as(u), payload: { ticket, consentVersion: BEAT_CODE_CONSENT_VERSION, ...extra } })

  it('the host gets a code, its link and a QR; strangers do not', async () => {
    const b = await seed()
    const d = await doorCode(b.id)
    expect(d.url).toContain('/claim/?c=')
    expect(d.svg).toMatch(/^<svg/)
    expect(d.refreshInMs).toBeLessThanOrEqual(CODE_SLOT_MS)
    expect((await app.inject({ method: 'GET', url: `/api/beats/${b.id}/claim-code`, headers: as(await createUser()) })).statusCode).toBeGreaterThanOrEqual(403)
  })

  it('opening the code needs no sign-in and gives a ticket; claiming sends to the one wallet, once', async () => {
    const b = await seed()
    const opened = await open((await doorCode(b.id)).code)
    expect(opened.statusCode).toBe(200)
    expect(opened.json().beat).toMatchObject({ name: 'Gig', walletRequired: false })
    const wallet = randomWallet()
    const guest = await createUser({ wallet })
    const res = await claim(guest, opened.json().ticket)
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toEqual({ status: 'claimed', wallet: wallet.toLowerCase() })
    const [row] = await db.select().from(beatClaims).where(eq(beatClaims.beatId, b.id))
    expect(row).toMatchObject({ source: 'code', status: 'claimed', userId: guest.id, consentVersion: BEAT_CODE_CONSENT_VERSION })
    expect((await claim(guest, opened.json().ticket)).json().error).toBe('already_claimed')
  })

  it('no wallet: a confirmed account waits for one, unless the BEAT needs a wallet; an unconfirmed one is refused', async () => {
    const b = await seed()
    const { ticket } = (await open((await doorCode(b.id)).code)).json()
    const noWallet = await createUser({ emailVerified: true })
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, noWallet.id))
    expect((await claim(noWallet, ticket)).json()).toEqual({ status: 'waiting', wallet: null })
    const unconfirmed = await createUser()
    await db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, unconfirmed.id))
    expect((await claim(unconfirmed, ticket)).json().error).toBe('verify_email')
    const needs = await seed({ walletRequired: true })
    const t2 = (await open((await doorCode(needs.id)).code)).json().ticket
    const other = await createUser()
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, other.id))
    expect((await claim(other, t2)).json().error).toBe('wallet_required')
  })

  it('refuses a stale code, a bad ticket, no consent, the cap and the window', async () => {
    const b = await seed({ supplyCap: 1 })
    expect((await open(codeFor(b.id, Date.now() - 5 * CODE_SLOT_MS))).json().error).toBe('code_expired')
    const { ticket } = (await open((await doorCode(b.id)).code)).json()
    const u1 = await createUser({ wallet: randomWallet() })
    expect((await claim(u1, ticket, { consentVersion: 0 })).json().error).toBe('bad_consent')
    expect((await claim(u1, 'nope')).json().error).toBe('code_expired')
    expect((await claim(u1, ticket)).statusCode).toBe(200)
    expect((await claim(await createUser({ wallet: randomWallet() }), ticket)).json().error).toBe('all_claimed')
    const later = await seed({ startsAt: at(H), endsAt: at(2 * H) })
    const t3 = (await open((await doorCode(later.id)).code)).json().ticket
    expect((await claim(await createUser({ wallet: randomWallet() }), t3)).json().error).toBe('not_started')
  })

  it('a BEAT that leaves codes out has no door code and refuses old tickets (LIV-181 allowed list)', async () => {
    const b = await seed()
    const ticket = (await open((await doorCode(b.id)).code)).json().ticket
    await db.update(beats).set({ allowedClaims: ['scan'] }).where(eq(beats.id, b.id))
    expect((await app.inject({ method: 'GET', url: `/api/beats/${b.id}/claim-code`, headers: as(host) })).json().error).toBe('platform_not_allowed')
    expect((await claim(await createUser({ wallet: randomWallet() }), ticket)).json().error).toBe('platform_not_allowed')
  })

  it("the in-world announcement skips a BEAT Decentraland can't claim", async () => {
    const { availableBeat } = await import('../src/beats/visitor.js')
    const b = await seed()
    expect((await availableBeat(sceneA))?.name).toBe('Gig')
    await db.update(beats).set({ allowedClaims: ['scan', 'code'] }).where(eq(beats.id, b.id))
    expect(await availableBeat(sceneA)).toBeNull()
  })

  it('sets no-store cache headers on door claim codes, opened tickets, and personal BEAT passes', async () => {
    const b = await seed()
    const codeRes = await app.inject({ method: 'GET', url: `/api/beats/${b.id}/claim-code`, headers: as(host) })
    expect(codeRes.statusCode).toBe(200)
    expect(codeRes.headers['cache-control']).toBe('private, no-store')
    expect(codeRes.headers['pragma']).toBe('no-cache')

    const openRes = await open(codeRes.json().code)
    expect(openRes.statusCode).toBe(200)
    expect(openRes.headers['cache-control']).toBe('no-store')
    expect(openRes.headers['pragma']).toBe('no-cache')

    const passRes = await app.inject({ method: 'GET', url: '/api/beats/pass', headers: as(host) })
    expect(passRes.statusCode).toBe(200)
    expect(passRes.headers['cache-control']).toBe('private, no-store')
    expect(passRes.headers['pragma']).toBe('no-cache')
  })

  it('rejects multibyte UTF-8 door codes cleanly with 410, blocks API keys/trials on pass & claim, and refuses claiming over deleteRequested rows', async () => {
    const b = await seed()
    const slot = Math.floor(Date.now() / CODE_SLOT_MS)
    const utf8Open = await open(`${b.id}.${slot}.${'é'.repeat(22)}`)
    expect(utf8Open.statusCode).toBe(410)
    expect(utf8Open.json().error).toBe('code_expired')

    const { ticket } = (await open((await doorCode(b.id)).code)).json()

    // API keys and trials cannot fetch a BEAT pass or claim via door ticket
    const apiKeyHeaders = { authorization: `Bearer ${tokenFor(host, { viaApiKey: true })}` }
    const roKeyHeaders = { authorization: `Bearer ${tokenFor(host, { readOnlyKey: true })}` }
    const trialHeaders = { authorization: `Bearer ${tokenFor(host, { trial: true })}` }

    expect((await app.inject({ method: 'GET', url: '/api/beats/pass', headers: apiKeyHeaders })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/api/beats/pass', headers: roKeyHeaders })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/api/beats/pass', headers: trialHeaders })).statusCode).toBe(403)
    expect(
      (await app.inject({ method: 'POST', url: '/api/beats/claim-code/claim', headers: apiKeyHeaders, payload: { ticket, consentVersion: BEAT_CODE_CONSENT_VERSION } })).statusCode,
    ).toBe(403)
    expect(
      (await app.inject({ method: 'POST', url: '/api/beats/claim-code/claim', headers: trialHeaders, payload: { ticket, consentVersion: BEAT_CODE_CONSENT_VERSION } })).statusCode,
    ).toBe(403)

    // Cannot claim over a deleteRequested tracking row
    const attendee = await createUser({ wallet: randomWallet() })
    await db.insert(beatClaims).values({
      beatId: b.id,
      userId: attendee.id,
      wallet: attendee.wallet,
      status: 'present',
      deleteRequested: true,
      consentVersion: BEAT_CODE_CONSENT_VERSION,
      secondsPresent: 0,
    })
    const res = await claim(attendee, ticket)
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toBe('not_available')
  })
})
