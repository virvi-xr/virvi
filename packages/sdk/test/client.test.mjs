import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { VirviClient, VirviApiError, sha256Hex, verifyWebhook } from '../dist/index.js'

function fakeFetch(answers) {
  const calls = []
  const f = async (url, init) => {
    calls.push({ url, init })
    const [status, body] = answers.shift() ?? [200, {}]
    return new Response(body === undefined ? '' : JSON.stringify(body), { status })
  }
  return { f, calls }
}

test('calls the route with the key and unwraps the answer', async () => {
  const { f, calls } = fakeFetch([[200, { scenes: [{ id: 's1', name: 'Club', activePresetId: 'p1' }] }]])
  const v = new VirviClient({ apiKey: 'virvi_k1_x', baseUrl: 'https://api.example/', fetch: f })
  assert.deepEqual(await v.scenes.list(), [{ id: 's1', name: 'Club', activePresetId: 'p1' }])
  assert.equal(calls[0].url, 'https://api.example/api/v1/scenes')
  assert.equal(calls[0].init.headers.authorization, 'Bearer virvi_k1_x')
  assert.equal(calls[0].init.body, undefined)
})

test('sends JSON bodies and escapes ids', async () => {
  const { f, calls } = fakeFetch([[201, { instance: { id: 'i1', position: { x: 1, y: 0, z: 2 } } }]])
  const v = new VirviClient({ apiKey: 'k', fetch: f })
  const i = await v.instances.create('a/b', { position: { x: 1, y: 0, z: 2 } })
  assert.equal(i.id, 'i1')
  assert.equal(calls[0].url, 'https://api.virvi.io/api/v1/elements/a%2Fb/instances')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].init.body), { position: { x: 1, y: 0, z: 2 } })
})

test("a refusal is a VirviApiError with the route's code and words", async () => {
  const { f } = fakeFetch([[403, { error: 'read_only_key', message: 'This API key can only read.' }]])
  const v = new VirviClient({ apiKey: 'k', fetch: f })
  await assert.rejects(v.elements.update('e1', { name: 'x' }), (err) => err instanceof VirviApiError && err.status === 403 && err.code === 'read_only_key' && err.message === 'This API key can only read.')
})

test('a client needs a key', () => {
  assert.throws(() => new VirviClient({ apiKey: '' }), /needs an apiKey/)
})

test('verifyWebhook accepts a genuine delivery and refuses tampering, other secrets and old ones', async () => {
  const secret = 'whsec_test'
  const body = JSON.stringify({ id: 'd1', type: 'webhook.test', createdAt: '2026-11-28T00:00:00Z', data: { message: 'hi' } })
  const now = new Date('2026-11-28T00:00:10Z')
  const t = Math.floor(now.getTime() / 1000) - 10
  const header = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
  assert.deepEqual((await verifyWebhook(body, header, secret, { now }))?.data, { message: 'hi' })
  assert.equal(await verifyWebhook(body.replace('hi', 'ho'), header, secret, { now }), null)
  assert.equal(await verifyWebhook(body, header, 'whsec_other', { now }), null)
  assert.equal(await verifyWebhook(body, header, secret, { now: new Date(now.getTime() + 600_000) }), null)
  assert.equal(await verifyWebhook(body, undefined, secret, { now }), null)
})

test('verifyWebhook validates proof security events and rejects malformed signature headers', async () => {
  const secret = 'whsec_proof_secret'
  const body = JSON.stringify({
    id: 'd2',
    type: 'proof.credential_revoked',
    createdAt: '2026-11-28T00:00:00Z',
    data: { identityUrn: 'urn:virvi:id:test', handle: 'alice', credentialRef: 'pq_123', reason: 'Lost key' },
  })
  const now = new Date('2026-11-28T00:00:10Z')
  const t = Math.floor(now.getTime() / 1000)
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
  const valid = `t=${t},v1=${v1}`
  const parsed = await verifyWebhook(body, valid, secret, { now })
  assert.equal(parsed?.type, 'proof.credential_revoked')
  assert.equal(parsed?.data.credentialRef, 'pq_123')

  // Reject empty timestamp (must not coerce '' -> 0), non-digit timestamps, missing '=', non-hex v1, future skew
  assert.equal(await verifyWebhook(body, `t=,v1=${v1}`, secret, { now: new Date(0) }), null)
  assert.equal(await verifyWebhook(body, `t=-1,v1=${v1}`, secret, { now }), null)
  assert.equal(await verifyWebhook(body, `garbage,v1=${v1}`, secret, { now }), null)
  assert.equal(await verifyWebhook(body, `t=${t},v1=${v1.slice(0, 62)}zz`, secret, { now }), null)
  assert.equal(await verifyWebhook(body, valid, secret, { now: new Date(now.getTime() - 600_000) }), null)
})

test('virvi.proof wraps v1 lookup, live challenge, polling, and verification routes', async () => {
  const { f, calls } = fakeFetch([
    [200, { available: true, valid: true, handle: 'alice', reason: null }],
    [200, { identity: { urn: 'urn:virvi:id:abc', handle: 'alice' } }],
    [200, { version: 2, identity: { urn: 'urn:virvi:id:abc', handle: 'alice' }, credentials: [] }],
    [200, { shortCode: 'sc123', mode: 'live', proof: { version: 2 } }],
    [201, { challengeCode: 'ch_123', status: 'pending', requirePostQuantum: true, nonce: 'n_1', target: { urn: 'urn:virvi:id:abc' } }],
    [200, { challengeCode: 'ch_123', status: 'pending', requirePostQuantum: true, proof: null }],
    [200, { challengeCode: 'ch_123', status: 'fulfilled', requirePostQuantum: true, proof: { version: 2, signatureType: 'hybrid' } }],
    [200, { registryFreshness: 'live', verification: { overallStatus: 'valid', securityLevel: 'hybrid_pq', cryptographicallyValid: true } }],
  ])
  const v = new VirviClient({ apiKey: 'virvi_k1_test', baseUrl: 'https://api.example', fetch: f })

  assert.equal((await v.proof.handleAvailable('alice')).available, true)
  assert.equal(calls[0].url, 'https://api.example/api/v1/proof/handle-available?handle=alice')

  await v.proof.profile('urn:virvi:id:abc')
  assert.equal(calls[1].url, 'https://api.example/api/v1/proof/profiles/urn%3Avirvi%3Aid%3Aabc')

  await v.proof.manifest('alice')
  assert.equal(calls[2].url, 'https://api.example/api/v1/proof/profiles/alice/manifest.json')

  assert.equal((await v.proof.artifact('sc123')).shortCode, 'sc123')
  assert.equal(calls[3].url, 'https://api.example/api/v1/proof/artifacts/sc123')

  const created = await v.proof.requestChallenge({ target: 'alice', purpose: 'wire', requirePostQuantum: true })
  assert.equal(created.challengeCode, 'ch_123')
  assert.equal(calls[4].url, 'https://api.example/api/v1/proof/challenges')
  assert.deepEqual(JSON.parse(calls[4].init.body), { target: 'alice', purpose: 'wire', requirePostQuantum: true })

  const done = await v.proof.waitForChallenge('ch_123', { intervalMs: 200, timeoutMs: 2000 })
  assert.equal(done.status, 'fulfilled')
  assert.equal(calls[5].url, 'https://api.example/api/v1/proof/challenges/ch_123')
  assert.equal(calls[6].url, 'https://api.example/api/v1/proof/challenges/ch_123')

  const verified = await v.proof.verify({ proof: done.proof, expectedChallenge: 'n_1', requirePostQuantum: true })
  assert.equal(verified.verification.overallStatus, 'valid')
  assert.equal(verified.verification.securityLevel, 'hybrid_pq')
  assert.equal(calls[7].url, 'https://api.example/api/v1/proof/proofs/verify')
})

test('virvi.proof.waitForChallenge respects AbortSignal and timeoutMs', async () => {
  const { f } = fakeFetch([
    [200, { challengeCode: 'ch_slow', status: 'pending', proof: null }],
    [200, { challengeCode: 'ch_slow', status: 'pending', proof: null }],
  ])
  const v = new VirviClient({ apiKey: 'k', fetch: f })
  const ac = new AbortController()
  setTimeout(() => ac.abort(new Error('cancelled by user')), 50)
  await assert.rejects(
    v.proof.waitForChallenge('ch_slow', { intervalMs: 200, timeoutMs: 5000, signal: ac.signal }),
    /cancelled by user/,
  )

  const alwaysPending = async () =>
    new Response(JSON.stringify({ challengeCode: 'ch_timeout', status: 'pending', proof: null }), { status: 200 })
  const v2 = new VirviClient({ apiKey: 'k', fetch: alwaysPending })
  await assert.rejects(
    v2.proof.waitForChallenge('ch_timeout', { intervalMs: 200, timeoutMs: 10 }),
    /Timed out waiting for challenge ch_timeout/,
  )
})

test('sha256Hex matches standard NIST vector for strings and Uint8Array', async () => {
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  assert.equal(await sha256Hex('abc'), expected)
  assert.equal(await sha256Hex(new TextEncoder().encode('abc')), expected)
})

test('virvi.proof.verifyLocal fetches live manifest and delegates verification locally', async () => {
  const liveManifest = { manifestVersion: 2, identity: { urn: 'urn:virvi:identity:11111111-2222-4333-8444-555555555555' }, credentials: [] }
  const { f, calls } = fakeFetch([
    [200, liveManifest],
    [404, { error: 'identity_not_found', message: 'Not found' }],
  ])
  const v = new VirviClient({ apiKey: 'virvi_k1_test', baseUrl: 'https://api.example', fetch: f })
  const proof = { version: 2, identity: 'urn:virvi:identity:11111111-2222-4333-8444-555555555555' }

  let receivedOpts = null
  const fakeLocalVerifier = async (_p, opts) => {
    receivedOpts = opts
    return { overallStatus: 'valid', cryptographicallyValid: true }
  }

  const out = await v.proof.verifyLocal(proof, fakeLocalVerifier, { requirePostQuantum: true })
  assert.equal(calls[0].url, 'https://api.example/api/v1/proof/profiles/urn%3Avirvi%3Aidentity%3A11111111-2222-4333-8444-555555555555/manifest.json')
  assert.deepEqual(out.manifest, liveManifest)
  assert.deepEqual(receivedOpts, { requirePostQuantum: true, manifest: liveManifest })
  assert.equal(out.result.overallStatus, 'valid')

  // 404 manifest still delegates cleanly to local verifier with manifest omitted
  const missingOut = await v.proof.verifyLocal(JSON.stringify(proof), fakeLocalVerifier, { requirePostQuantum: true })
  assert.equal(missingOut.manifest, null)
  assert.deepEqual(receivedOpts, { requirePostQuantum: true })
})

test('virvi.proof transparency log methods call v1 checkpoint, inclusion, and consistency endpoints', async () => {
  const { f, calls } = fakeFetch([
    [200, { origin: 'https://virvi.io', algorithm: 'SHA-384-RFC6962', treeSize: 5, rootHash: 'a'.repeat(96) }],
    [200, { origin: 'https://virvi.io', entry: { eventId: 'ev-1' }, proof: { treeSize: 5 } }],
    [200, { origin: 'https://virvi.io', proof: { firstSize: 2, secondSize: 5 } }],
  ])
  const v = new VirviClient({ apiKey: 'virvi_k1_test', baseUrl: 'https://api.example', fetch: f })
  assert.equal((await v.proof.transparencyCheckpoint()).treeSize, 5)
  assert.equal(calls[0].url, 'https://api.example/api/v1/proof/transparency/checkpoint')
  assert.equal((await v.proof.transparencyInclusion('ev-1')).entry.eventId, 'ev-1')
  assert.equal(calls[1].url, 'https://api.example/api/v1/proof/transparency/inclusion/ev-1')
  assert.equal((await v.proof.transparencyConsistency(2, 5)).proof.secondSize, 5)
  assert.equal(calls[2].url, 'https://api.example/api/v1/proof/transparency/consistency?first=2&second=5')
})

test('virvi.proof Phase 2 delegation and peer attestation helpers call v1 routes', async () => {
  const { f, calls } = fakeFetch([
    [200, { delegationId: 'del-1', status: 'active', revoked: false }],
    [200, { valid: true, actorType: 'delegated_agent', canAuthorizeHumanIdentity: false }],
    [200, { attestationId: 'att-1', status: 'active', isReputationScore: false }],
    [200, { subjectHandle: 'bob', isReputationScore: false, attestations: [] }],
    [200, { valid: true, isReputationScore: false, canAuthorizeHumanIdentity: false }],
  ])
  const v = new VirviClient({ apiKey: 'virvi_k1_test', baseUrl: 'https://api.example', fetch: f })
  assert.equal((await v.proof.delegationStatus('del-1')).status, 'active')
  assert.equal(calls[0].url, 'https://api.example/api/v1/proof/delegations/del-1/status')
  assert.equal((await v.proof.verifyDelegatedStatement({ statement: { kind: 'agent_delegated_statement' } })).actorType, 'delegated_agent')
  assert.equal(calls[1].url, 'https://api.example/api/v1/proof/delegations/verify')
  assert.equal((await v.proof.attestationStatus('att-1')).isReputationScore, false)
  assert.equal(calls[2].url, 'https://api.example/api/v1/proof/attestations/att-1/status')
  assert.equal((await v.proof.profileAttestations('bob')).isReputationScore, false)
  assert.equal(calls[3].url, 'https://api.example/api/v1/proof/profiles/bob/attestations')
  assert.equal((await v.proof.verifyPeerAttestation({ attestation: { kind: 'peer_attestation' } })).valid, true)
  assert.equal(calls[4].url, 'https://api.example/api/v1/proof/attestations/verify')
})

test('virvi.proof Phase 2 organizational identity helpers call v1 routes', async () => {
  const { f, calls } = fakeFetch([
    [200, { authorizationId: 'org-auth-1', status: 'active', revoked: false }],
    [200, { orgHandle: 'virvi_labs', verification: { valid: true }, events: [] }],
    [200, { valid: true, actorType: 'org_member', canImpersonateOrgRoot: false }],
  ])
  const v = new VirviClient({ apiKey: 'virvi_k1_test', baseUrl: 'https://api.example', fetch: f })
  assert.equal((await v.proof.orgAuthStatus('org-auth-1')).status, 'active')
  assert.equal(calls[0].url, 'https://api.example/api/v1/proof/org/authorizations/org-auth-1/status')
  assert.equal((await v.proof.orgAuditTrail('virvi_labs')).verification.valid, true)
  assert.equal(calls[1].url, 'https://api.example/api/v1/proof/profiles/virvi_labs/org-audit')
  assert.equal((await v.proof.verifyOrgStatement({ statement: { kind: 'org_signed_statement' } })).actorType, 'org_member')
  assert.equal(calls[2].url, 'https://api.example/api/v1/proof/org/verify')
})

test('VirviClient.request rejects relative and protocol-relative paths to protect the Bearer token', async () => {
  const { f, calls } = fakeFetch([])
  const v = new VirviClient({ apiKey: 'virvi_k1_secret', baseUrl: 'https://api.example', fetch: f })
  await assert.rejects(() => v.request('GET', '@evil.example/steal'), /single '\/'/)
  await assert.rejects(() => v.request('GET', '//evil.example/steal'), /single '\/'/)
  await assert.rejects(() => v.request('GET', '/\\evil.example/steal'), /single '\/'/)
  await assert.rejects(() => v.request('GET', '/api/v1/scenes\r\nX-Injected: 1'), /single '\/'/)
  await assert.rejects(() => v.request('GET', 'api/v1/scenes'), /single '\/'/)
  assert.equal(calls.length, 0)
})

test('VirviClient constructor validates apiKey and baseUrl against control chars, non-http schemes, and embedded credentials', () => {
  assert.throws(() => new VirviClient({ apiKey: 'virvi_k1_bad\r\nX-Header: 1' }), /needs an apiKey/)
  assert.throws(() => new VirviClient({ apiKey: 'k', baseUrl: 'ftp://api.example' }), /http\(s\) URL/)
  assert.throws(() => new VirviClient({ apiKey: 'k', baseUrl: 'https://user:pass@api.example' }), /embedded credentials/)
  assert.throws(() => new VirviClient({ apiKey: 'k', baseUrl: 'https://api.example\r\n' }), /http\(s\) URL/)
  assert.throws(() => new VirviClient({ apiKey: 'k', baseUrl: 'not-a-url' }), /http\(s\) URL/)
})

test('verifyWebhook rejects duplicate keys, non-finite tolerance/now, oversized headers, and non-string inputs', async () => {
  const secret = 'whsec_hardened'
  const body = JSON.stringify({ id: 'd3', type: 'webhook.test', createdAt: '2026-11-28T00:00:00Z', data: { ok: true } })
  const now = new Date('2026-11-28T00:00:10Z')
  const t = Math.floor(now.getTime() / 1000)
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
  const valid = `t=${t},v1=${v1}`

  // Duplicate timestamp or signature keys must fail closed (no header smuggling)
  assert.equal(await verifyWebhook(body, `t=1,t=${t},v1=${v1}`, secret, { now }), null)
  assert.equal(await verifyWebhook(body, `t=${t},v1=${'0'.repeat(64)},v1=${v1}`, secret, { now }), null)
  // NaN / Infinity / negative toleranceSeconds or invalid Date must fail closed (must not bypass replay window)
  assert.equal(await verifyWebhook(body, valid, secret, { now, toleranceSeconds: Number.NaN }), null)
  assert.equal(await verifyWebhook(body, valid, secret, { now, toleranceSeconds: Number.POSITIVE_INFINITY }), null)
  assert.equal(await verifyWebhook(body, valid, secret, { now, toleranceSeconds: -1 }), null)
  assert.equal(await verifyWebhook(body, valid, secret, { now: new Date('invalid') }), null)
  // Oversized header and non-string inputs must fail closed
  assert.equal(await verifyWebhook(body, `${valid},pad=${'a'.repeat(5000)}`, secret, { now }), null)
  assert.equal(await verifyWebhook(/** @type {any} */ (null), valid, secret, { now }), null)
  assert.equal(await verifyWebhook(body, /** @type {any} */ (12345), secret, { now }), null)
})

test('virvi.proof.verifyLocal skips manifest fetch on oversized or control-char untrusted proof.identity', async () => {
  const { f, calls } = fakeFetch([])
  const v = new VirviClient({ apiKey: 'virvi_k1_test', baseUrl: 'https://api.example', fetch: f })
  let receivedOpts = null
  const fakeVerifier = async (_p, opts) => {
    receivedOpts = opts
    return { overallStatus: 'invalid', cryptographicallyValid: false }
  }

  const badControl = await v.proof.verifyLocal({ version: 2, identity: 'alice\r\nInjected' }, fakeVerifier)
  assert.equal(badControl.manifest, null)
  assert.equal(calls.length, 0)
  assert.deepEqual(receivedOpts, {})

  const badLong = await v.proof.verifyLocal({ version: 2, identity: 'a'.repeat(200) }, fakeVerifier)
  assert.equal(badLong.manifest, null)
  assert.equal(calls.length, 0)
})

test('virvi.proof.waitForChallenge falls back safely on NaN intervalMs and timeoutMs', async () => {
  const { f, calls } = fakeFetch([
    [200, { challengeCode: 'ch_nan', status: 'fulfilled', proof: { version: 2 } }],
  ])
  const v = new VirviClient({ apiKey: 'k', fetch: f })
  const res = await v.proof.waitForChallenge('ch_nan', { intervalMs: Number.NaN, timeoutMs: Number.NaN })
  assert.equal(res.status, 'fulfilled')
  assert.equal(calls.length, 1)
})
