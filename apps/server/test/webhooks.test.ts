import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { bytesToBase64Url, generatePqKeyPair, signPqBytes } from '@virvixr/proof-verify'
import { db } from '../src/db/connection.js'
import { events, webhookDeliveries } from '../src/db/schema.js'
import { config } from '../src/config.js'
import { PROOF_V2_PQ_ENROLL_DOMAIN, buildPqEnrollmentSigningBytes } from '../src/proof/pq.js'
import { buildRecoverySigningBytes, type RecoverySigningEnvelope } from '../src/proof/recovery.js'
import { createWebhook, deliver, deliverDue, emitDeploymentFinished, MAX_WEBHOOKS, PROOF_WEBHOOK_EVENTS, RETRY_MS, signature, sweepEventStarts, verifySignature } from '../src/webhooks/webhooks.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, tokenFor, type TestUser } from './helpers/factories.js'

class WebhookTestWebAuthnKey {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  readonly publicKeyCose: Buffer
  counter = 0

  constructor() {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    this.privateKey = privateKey
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
    const coseMap = new Map<number, unknown>([
      [1, 2], [3, -7], [-1, 1],
      [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))],
      [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))],
    ])
    this.publicKeyCose = Buffer.from(isoCBOR.encode(coseMap))
  }

  register(params: { challenge: string; origin: string; rpId: string }): RegistrationResponseJSON {
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([0x01 | 0x04 | 0x40])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const credIdLen = Buffer.alloc(2)
    credIdLen.writeUInt16BE(this.credentialIdBytes.length, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount, Buffer.alloc(16, 0x44), credIdLen, this.credentialIdBytes, this.publicKeyCose])
    const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])))
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: params.challenge, origin: params.origin, crossOrigin: false }))
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)), attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)), transports: ['usb'] },
    }
  }

  authenticate(params: { challenge: string; origin: string; rpId: string }): AuthenticationResponseJSON {
    this.counter += 1
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([0x01 | 0x04])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount])
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: params.challenge, origin: params.origin, crossOrigin: false }))
    const sig = cryptoSign('sha256', Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()]), this.privateKey)
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { authenticatorData: isoBase64URL.fromBuffer(new Uint8Array(authData)), clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)), signature: isoBase64URL.fromBuffer(new Uint8Array(sig)) },
    }
  }
}

/** LIV-39: webhooks, signed and retried. A local receiver stands in for the customer's endpoint. */
describe('webhooks', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let server: Server
  let url = ''
  let got: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = []
  let answer = 200
  const allowPrivate = config.allowPrivateCallbackUrls

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    got = []
    answer = 200
    ;(config as { allowPrivateCallbackUrls: boolean }).allowPrivateCallbackUrls = true
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => { got.push({ headers: req.headers, body }); res.statusCode = answer; res.end('ok') })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`
  })
  afterEach(async () => {
    ;(config as { allowPrivateCallbackUrls: boolean }).allowPrivateCallbackUrls = allowPrivate
    await new Promise<void>((r) => server.close(() => r()))
    await app.close()
  })

  const as = (u: TestUser, method: string, path: string, payload?: unknown) =>
    app.inject({ method: method as any, url: path, headers: { authorization: `Bearer ${tokenFor(u)}` }, ...(payload ? { payload: payload as any } : {}) })
  const settle = async (n: number) => { for (let i = 0; i < 100 && got.length < n; i++) await new Promise((r) => setTimeout(r, 20)) }

  it('makes a webhook, shows the secret once, and signs a test delivery with it', async () => {
    const u = await createUser()
    const made = await as(u, 'POST', '/api/webhooks', { url, events: ['deployment.finished'] })
    expect(made.statusCode).toBe(201)
    const { webhook, secret } = made.json()
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/)
    expect((await as(u, 'GET', '/api/webhooks')).json().webhooks).toEqual([expect.not.objectContaining({ secret: expect.anything() })])

    const test = await as(u, 'POST', `/api/webhooks/${webhook.id}/test`)
    expect(test.json().delivery).toMatchObject({ event: 'webhook.test', status: 'delivered', responseStatus: 200 })
    expect(got).toHaveLength(1)
    const h = got[0].headers
    expect(h['virvi-event']).toBe('webhook.test')
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(h['virvi-signature']))!
    expect(createHmac('sha256', secret).update(`${t}.${got[0].body}`).digest('hex')).toBe(v1)
    expect(JSON.parse(got[0].body)).toMatchObject({ id: h['virvi-delivery'], type: 'webhook.test', data: { message: 'A test from Virvi' } })
  })

  it("deployment.finished reaches the scene owner's webhooks once, not someone else's", async () => {
    const owner = await createUser()
    const other = await createUser()
    const { scene } = await createScene(owner, 'Club')
    await as(owner, 'POST', '/api/webhooks', { url, events: ['deployment.finished'] })
    await as(other, 'POST', '/api/webhooks', { url, events: ['deployment.finished'] })
    const id = crypto.randomUUID()
    await emitDeploymentFinished({ deploymentId: id, sceneId: scene.id, status: 'deployed', entityId: 'bafy' })
    await emitDeploymentFinished({ deploymentId: id, sceneId: scene.id, status: 'deployed', entityId: 'bafy' }) // repeated: deduped
    await settle(1)
    await new Promise((r) => setTimeout(r, 100))
    expect(got).toHaveLength(1)
    expect(JSON.parse(got[0].body)).toMatchObject({ type: 'deployment.finished', data: { deploymentId: id, sceneId: scene.id, sceneName: 'Club', status: 'deployed', entityId: 'bafy' } })
  })

  it('retries a failed delivery with backoff, then gives up', async () => {
    const u = await createUser()
    const { webhook } = (await as(u, 'POST', '/api/webhooks', { url, events: ['event.started'] })).json()
    answer = 500
    const start = new Date(Date.now() - 60_000)
    const [e] = await db.insert(events).values({ ownerId: u.id, name: 'Gig', startTime: start }).returning()
    expect(await sweepEventStarts()).toBe(1)
    await settle(1)
    await new Promise((r) => setTimeout(r, 100))
    let [d] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhook.id))
    expect(d).toMatchObject({ event: 'event.started', status: 'pending', attempts: 1, responseStatus: 500, lastError: 'HTTP 500' })
    expect(d.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(RETRY_MS[0] - 5_000)
    // A second sweep doesn't make another delivery for the same start
    await sweepEventStarts()
    expect(await db.select().from(webhookDeliveries)).toHaveLength(1)
    // Each due retry is tried; after the last it stays failed
    let t = Date.now()
    for (const wait of RETRY_MS) { t += wait + 1000; await deliverDue(new Date(t)) }
    ;[d] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhook.id))
    expect(d).toMatchObject({ status: 'failed', attempts: RETRY_MS.length + 1, nextAttemptAt: null })
    expect(JSON.parse(got[0].body).data).toMatchObject({ eventId: e.id, name: 'Gig' })
    // The owner sees the history
    const list = (await as(u, 'GET', `/api/webhooks/${webhook.id}/deliveries`)).json().deliveries
    expect(list[0]).toMatchObject({ event: 'event.started', status: 'failed' })
  })

  it('refuses private or non-https addresses, unknown events, and another account', async () => {
    const u = await createUser()
    ;(config as { allowPrivateCallbackUrls: boolean }).allowPrivateCallbackUrls = false
    expect((await as(u, 'POST', '/api/webhooks', { url: 'http://example.com/h', events: ['deployment.finished'] })).json().error).toBe('bad_url')
    expect((await as(u, 'POST', '/api/webhooks', { url: 'https://127.0.0.1/h', events: ['deployment.finished'] })).json().error).toBe('bad_url')
    expect((await as(u, 'POST', '/api/webhooks', { url: 'https://user:pass@example.com/h', events: ['deployment.finished'] })).json().error).toBe('bad_url')
    ;(config as { allowPrivateCallbackUrls: boolean }).allowPrivateCallbackUrls = true
    expect((await as(u, 'POST', '/api/webhooks', { url, events: ['asset.sold'] })).json().error).toBe('bad_events')
    const created = await as(u, 'POST', '/api/webhooks', { url, events: ['deployment.finished'] })
    expect(created.headers['cache-control']).toBe('no-store')
    expect(created.headers['pragma']).toBe('no-cache')
    const { webhook } = created.json()
    const other = await createUser()
    for (const [m, p] of [['DELETE', `/api/webhooks/${webhook.id}`], ['POST', `/api/webhooks/${webhook.id}/test`], ['GET', `/api/webhooks/${webhook.id}/deliveries`]] as const) {
      expect((await as(other, m, p)).statusCode, p).toBe(404)
    }
    expect((await as(u, 'DELETE', `/api/webhooks/${webhook.id}`)).statusCode).toBe(204)
  })

  it('signature() and verifySignature() enforce HMAC-SHA256 and replay window', () => {
    const at = new Date('2026-11-28T00:00:00Z')
    const body = '{"a":1}'
    const hdr = signature('whsec_x', body, at)
    expect(hdr).toBe(`t=${at.getTime() / 1000},v1=${createHmac('sha256', 'whsec_x').update(`${at.getTime() / 1000}.${body}`).digest('hex')}`)
    expect(verifySignature('whsec_x', body, hdr, { now: new Date(at.getTime() + 60_000) })).toBe(true)
    expect(verifySignature('whsec_x', '{"a":2}', hdr, { now: at })).toBe(false)
    expect(verifySignature('whsec_other', body, hdr, { now: at })).toBe(false)
    expect(verifySignature('whsec_x', body, hdr, { now: new Date(at.getTime() + 301_000) })).toBe(false)
    expect(verifySignature('whsec_x', body, hdr, { now: new Date(at.getTime() - 301_000) })).toBe(false)
    expect(verifySignature('whsec_x', body, 't=,v1=' + '0'.repeat(64), { now: new Date(0) })).toBe(false)
    expect(verifySignature('whsec_x', body, undefined, { now: at })).toBe(false)
    // Prototype-pollution keys in signature header are ignored cleanly
    expect(verifySignature('whsec_x', body, `__proto__=polluted,${hdr}`, { now: at })).toBe(true)
    expect(({} as any).polluted).toBeUndefined()
    // Duplicate keys, non-finite/negative tolerance, invalid Date, oversized headers, and non-string inputs fail closed
    expect(verifySignature('whsec_x', body, `t=1,${hdr}`, { now: at })).toBe(false)
    expect(verifySignature('whsec_x', body, `${hdr},v1=${'0'.repeat(64)}`, { now: at })).toBe(false)
    expect(verifySignature('whsec_x', body, hdr, { now: at, toleranceSeconds: Number.NaN })).toBe(false)
    expect(verifySignature('whsec_x', body, hdr, { now: at, toleranceSeconds: Number.POSITIVE_INFINITY })).toBe(false)
    expect(verifySignature('whsec_x', body, hdr, { now: at, toleranceSeconds: -1 })).toBe(false)
    expect(verifySignature('whsec_x', body, hdr, { now: new Date('invalid') })).toBe(false)
    expect(verifySignature('whsec_x', body, `${hdr},pad=${'a'.repeat(5000)}`, { now: at })).toBe(false)
    expect(verifySignature('whsec_x', null as any, hdr, { now: at })).toBe(false)
  })

  it('rejects control chars in webhook URLs and malformed 36-char hyphen IDs without 500', async () => {
    const u = await createUser()
    const badUrl = await as(u, 'POST', '/api/webhooks', { url: 'https://example.com/hook\r\nX-Test: 1', events: ['deployment.finished'] })
    expect(badUrl.statusCode).toBe(400)
    // 36 hyphens previously matched /^[0-9a-f-]{36}$/i and hit Postgres UUID cast error
    const badId = await as(u, 'DELETE', `/api/webhooks/${'-'.repeat(36)}`)
    expect(badId.statusCode).toBe(404)
  })

  it('delivers signed Virvi Proof security webhooks to the identity owner only', async () => {
    const owner = await createUser()
    const other = await createUser()
    const eventsResp = await as(owner, 'GET', '/api/webhooks')
    expect(eventsResp.statusCode).toBe(200)
    for (const ev of PROOF_WEBHOOK_EVENTS) {
      expect(eventsResp.json().events).toContain(ev)
    }

    const made = await as(owner, 'POST', '/api/webhooks', {
      url,
      events: ['proof.policy_updated', 'proof.credential_revoked', 'proof.recovery_initiated', 'proof.recovery_objected'],
    })
    expect(made.statusCode).toBe(201)
    const { secret } = made.json()
    // Other user subscribes to the exact same events — must never receive owner's events
    const otherMade = await as(other, 'POST', '/api/webhooks', {
      url: `${url}?other=1`,
      events: ['proof.policy_updated', 'proof.credential_revoked', 'proof.recovery_initiated', 'proof.recovery_objected'],
    })
    expect(otherMade.statusCode).toBe(201)

    const key = new WebhookTestWebAuthnKey()
    const origin = config.proof.expectedOrigins[0]
    const rpId = config.proof.rpId

    const stepUp = async (identityId: string, action: string, extra: Record<string, unknown> = {}) => {
      const s = await as(owner, 'POST', `/api/proof/identities/${identityId}/step-up/options`, { action, ...extra })
      expect(s.statusCode).toBe(200)
      const sj = s.json()
      const f = await as(owner, 'POST', `/api/proof/identities/${identityId}/step-up/verify`, {
        ceremonyId: sj.ceremonyId,
        response: key.authenticate({ challenge: sj.options.challenge, origin, rpId }),
      })
      expect(f.statusCode).toBe(200)
      return f.json().stepUpToken as string
    }

    // 1. Create Virvi Proof identity
    const startCreate = await as(owner, 'POST', '/api/proof/identities/create/options', { handle: 'hook-alice', displayName: 'Hook Alice' })
    expect(startCreate.statusCode).toBe(200)
    const created = await as(owner, 'POST', '/api/proof/identities/create/verify', {
      ceremonyId: startCreate.json().ceremonyId,
      response: key.register({ challenge: startCreate.json().options.challenge, origin, rpId }),
    })
    expect(created.statusCode).toBe(201)
    const identity = created.json().identity

    // 2. Enroll a PQ key so we can revoke it
    const pqStepUp = await stepUp(identity.id, 'credential_enroll')
    const pqStart = await as(owner, 'POST', `/api/proof/identities/${identity.id}/credentials/pq/options`, {
      stepUpToken: pqStepUp,
      algorithm: 'ML-DSA-65',
      label: 'PQ Test',
    })
    expect(pqStart.statusCode).toBe(200)
    const pqOpt = pqStart.json()
    const pqKey = await generatePqKeyPair('ML-DSA-65')
    const popBytes = buildPqEnrollmentSigningBytes({
      domain: PROOF_V2_PQ_ENROLL_DOMAIN,
      action: 'enroll_pq_credential',
      identityUrn: pqOpt.identityUrn,
      genesisFingerprint: pqOpt.genesisFingerprint,
      challenge: pqOpt.challenge,
      algorithm: 'ML-DSA-65',
      keyFingerprint: pqKey.keyFingerprint,
    })
    const pqVerify = await as(owner, 'POST', `/api/proof/identities/${identity.id}/credentials/pq/verify`, {
      ceremonyId: pqOpt.ceremonyId,
      stepUpToken: pqStepUp,
      algorithm: 'ML-DSA-65',
      publicKeyRaw: pqKey.publicKeyRaw,
      proofOfPossessionSignature: bytesToBase64Url(signPqBytes('ML-DSA-65', popBytes, pqKey.secretKey, PROOF_V2_PQ_ENROLL_DOMAIN)),
    })
    expect(pqVerify.statusCode).toBe(201)
    const pqCredId = pqVerify.json().credential.id as string

    // 3. Update security policy -> emits proof.policy_updated
    const polToken = await stepUp(identity.id, 'policy_update')
    const polRes = await as(owner, 'PATCH', `/api/proof/identities/${identity.id}/policy`, {
      stepUpToken: polToken,
      recoveryHoldHours: 96,
      requirePostQuantumProofs: true,
    })
    expect(polRes.statusCode).toBe(200)

    // 4. Revoke the PQ credential -> emits proof.credential_revoked
    const revToken = await stepUp(identity.id, 'credential_revoke', { targetCredentialId: pqCredId })
    const revRes = await as(owner, 'POST', `/api/proof/identities/${identity.id}/credentials/${pqCredId}/revoke`, {
      stepUpToken: revToken,
      reason: 'Rotated PQ key',
    })
    expect(revRes.statusCode).toBe(200)

    // 5. Enroll Offline Recovery Kit, initiate recovery -> emits proof.recovery_initiated, then freeze -> emits proof.recovery_objected
    const recKeyPair = generateKeyPairSync('ed25519')
    const recPubJwk = recKeyPair.publicKey.export({ format: 'jwk' })
    const recEnrollToken = await stepUp(identity.id, 'recovery_method_add')
    const recStart = await as(owner, 'POST', `/api/proof/identities/${identity.id}/recovery-methods/start`, {
      stepUpToken: recEnrollToken,
    })
    expect(recStart.statusCode).toBe(200)
    const recStartJson = recStart.json()
    const recEnroll = await as(owner, 'POST', `/api/proof/identities/${identity.id}/recovery-methods/complete`, {
      ceremonyId: recStartJson.ceremonyId,
      stepUpToken: recEnrollToken,
      label: 'Paper Kit',
      algorithm: 'Ed25519',
      publicKeyJwk: recPubJwk,
      signature: cryptoSign(null, buildRecoverySigningBytes(recStartJson.envelope), recKeyPair.privateKey).toString('base64url'),
    })
    expect(recEnroll.statusCode).toBe(201)
    const methodId = recEnroll.json().recoveryMethod.id as string

    const recChall = await as(owner, 'POST', `/api/proof/identities/${identity.id}/recovery/challenge`, { recoveryMethodId: methodId })
    expect(recChall.statusCode).toBe(200)
    const initEnv: RecoverySigningEnvelope = {
      domain: 'virvi-proof:recovery:v1',
      action: 'initiate_recovery',
      identityUrn: identity.urn,
      genesisFingerprint: identity.genesisFingerprint,
      challenge: recChall.json().challenge,
      recoveryMethodId: methodId,
      reason: 'Lost phone',
    }
    const recInit = await as(owner, 'POST', `/api/proof/identities/${identity.id}/recovery/initiate`, {
      ceremonyId: recChall.json().ceremonyId,
      reason: 'Lost phone',
      signature: cryptoSign(null, buildRecoverySigningBytes(initEnv), recKeyPair.privateKey).toString('base64url'),
    })
    expect(recInit.statusCode).toBe(201)
    const requestId = recInit.json().recoveryRequest.id as string

    const objToken = await stepUp(identity.id, 'recovery_object', { targetRecoveryRequestId: requestId })
    const recObj = await as(owner, 'POST', `/api/proof/identities/${identity.id}/recovery/${requestId}/object`, {
      stepUpToken: objToken,
      reason: 'False alarm',
    })
    expect(recObj.statusCode).toBe(200)

    await settle(4)
    await new Promise((r) => setTimeout(r, 100))
    expect(got).toHaveLength(4)

    const byType = new Map<string, Record<string, any>>()
    for (const req of got) {
      const sigHeader = String(req.headers['virvi-signature'] ?? '')
      expect(verifySignature(secret, req.body, sigHeader)).toBe(true)
      const parsed = JSON.parse(req.body)
      expect(req.headers['virvi-event']).toBe(parsed.type)
      expect(parsed.data.identityUrn).toBe(identity.urn)
      expect(parsed.data.handle).toBe('hook-alice')
      expect(typeof parsed.data.eventSeq).toBe('number')
      expect(typeof parsed.data.eventHash).toBe('string')
      byType.set(parsed.type, parsed.data)
    }

    expect(byType.get('proof.policy_updated')?.policy).toMatchObject({ recoveryHoldHours: 96, requirePostQuantumProofs: true })
    expect(byType.get('proof.credential_revoked')).toMatchObject({ kind: 'pq_mldsa', algorithm: 'ML-DSA-65', reason: 'Rotated PQ key' })
    expect(byType.get('proof.recovery_initiated')).toMatchObject({ recoveryRequestId: requestId, holdHours: 96, reason: 'Lost phone' })
    expect(byType.get('proof.recovery_objected')).toMatchObject({ recoveryRequestId: requestId, reason: 'False alarm' })
  })

  it('enforces MAX_WEBHOOKS atomically under concurrency, blocks plaintext HTTP at delivery time, and sets private no-store on GET', async () => {
    const u = await createUser()
    const listRes = await as(u, 'GET', '/api/webhooks')
    expect(listRes.statusCode).toBe(200)
    expect(listRes.headers['cache-control']).toBe('private, no-store')

    // Concurrent webhook creations cannot bypass MAX_WEBHOOKS
    const results = await Promise.allSettled(
      Array.from({ length: MAX_WEBHOOKS + 4 }, (_, i) =>
        createWebhook(u.id, { url: `${url}?i=${i}`, events: ['deployment.finished'] }),
      ),
    )
    const ok = results.filter((r) => r.status === 'fulfilled')
    const failed = results.filter((r) => r.status === 'rejected')
    expect(ok).toHaveLength(MAX_WEBHOOKS)
    expect(failed).toHaveLength(4)

    // A stored http:// webhook is refused at delivery time when allowPrivateCallbackUrls is disabled
    const firstHookId = (ok[0] as PromiseFulfilledResult<{ webhook: { id: string } }>).value.webhook.id
    const [delRow] = await db.insert(webhookDeliveries).values({
      webhookId: firstHookId,
      event: 'webhook.test',
      nextAttemptAt: new Date(),
      payload: { type: 'webhook.test', createdAt: new Date().toISOString(), data: {} },
    }).returning({ id: webhookDeliveries.id })
    ;(config as { allowPrivateCallbackUrls: boolean }).allowPrivateCallbackUrls = false
    await deliver(delRow.id)
    const [after] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, delRow.id))
    expect(after.lastError).toMatch(/https:\/\//)
    expect(got).toHaveLength(0)

    // API keys (full and read-only) cannot list, register, or delete security/event webhooks
    for (const extra of [{ viaApiKey: true }, { readOnlyKey: true }]) {
      const tok = tokenFor(u, extra)
      const listBlocked = await app.inject({ method: 'GET', url: '/api/webhooks', headers: { authorization: `Bearer ${tok}` } })
      expect(listBlocked.statusCode).toBe(403)
      expect(listBlocked.json().error).toBe('account_required')

      const createBlocked = await app.inject({
        method: 'POST',
        url: '/api/webhooks',
        headers: { authorization: `Bearer ${tok}` },
        payload: { url, events: ['proof.recovery_initiated'] },
      })
      expect(createBlocked.statusCode).toBe(403)
      expect(createBlocked.json().error).toBe('account_required')
    }
  })
})
