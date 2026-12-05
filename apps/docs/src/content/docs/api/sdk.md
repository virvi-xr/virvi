---
title: TypeScript SDK
description: "@virvixr/sdk, a typed client for the Virvi API: scenes, presets, items, events, media and webhooks."
sidebar:
  order: 4
---

`@virvixr/sdk` wraps the [REST API](/docs/api/rest-reference/) with typed methods. It has no dependencies and runs anywhere with `fetch` and Web Crypto: Node 18 and later, browsers, Deno, Bun and Workers.

```sh
npm install @virvixr/sdk
```

```ts
import { VirviClient } from '@virvixr/sdk'

const virvi = new VirviClient({ apiKey: process.env.VIRVI_API_KEY! })
// Self-hosting: new VirviClient({ apiKey, baseUrl: 'https://virvi.example.com' })
```

Make the key in **Settings → API Keys**. It acts as your account, through the same checks as the dashboard: a [read-only or scene-limited key](/docs/agents/use-virvi-with-your-agent/#connect-with-mcp) is refused what it can't do.

## Methods

| Area | Methods |
|------|---------|
| Scenes | `scenes.list()`, `scenes.get(sceneId)`, `scenes.update(sceneId, { name, description, activePresetId })`, `scenes.performance(sceneId)`, `scenes.activity(sceneId)` |
| Presets | `presets.create(sceneId, name, fromPresetId?)`, `presets.rename(presetId, name)`, `presets.activate(sceneId, presetId)` |
| Items | `elements.create(presetId, { type, name, properties })`, `elements.update(elementId, changes)`, `elements.delete(elementId)` |
| Placements | `instances.create(elementId, { position, rotation, scale })`, `instances.update(instanceId, changes)`, `instances.delete(instanceId)` |
| Events | `events.list()`, `events.create({ name, startTime, endTime, timezone })` |
| Media | `media.list()` |
| Webhooks | `webhooks.list()`, `webhooks.create(url, events)` (returns the signing secret, once), `webhooks.delete(id)`, `webhooks.test(id)`, `webhooks.deliveries(id)` |
| Virvi Proof | `proof.handleAvailable(handle)`, `proof.profile(handleOrUrn)`, `proof.manifest(handleOrUrn)`, `proof.artifact(shortCode)`, `proof.requestChallenge(params)`, `proof.getChallenge(code)`, `proof.waitForChallenge(code, opts?)`, `proof.verify(params)`, `proof.verifyLocal(proof, verifyProof, opts?)`, `sha256Hex(data)` |
| Anything else | `request(method, path, body?)` |

`elements.update` with `properties` replaces the item's properties whole, as the API does: read the scene first and send them all.

## Errors

A refused or failed call throws `VirviApiError`, with the HTTP `status`, the API's `code` (such as `read_only_key`, `key_scene_limited` or `outside_area`) and its `message`.

```ts
import { VirviApiError } from '@virvixr/sdk'

try {
  await virvi.instances.update(instanceId, { position: { x: 40, y: 0, z: 8 } })
} catch (err) {
  if (err instanceof VirviApiError && err.status === 403) console.log(err.code, err.message)
  else throw err
}
```

## Checking webhook signatures

```ts
import { verifyWebhook } from '@virvixr/sdk'

const event = await verifyWebhook(rawBody, request.headers.get('virvi-signature'), process.env.VIRVI_WEBHOOK_SECRET!)
if (!event) return new Response('bad signature', { status: 400 })
```

`verifyWebhook` returns the parsed body when the signature matches and is under 5 minutes old, and `null` otherwise. Pass the body exactly as received. See [Webhooks](/docs/api/webhooks/).

## Virvi Proof (v1 & post-quantum v2)

Request a live cryptographic identity challenge, wait for the person to sign with their hardware key (and optional FIPS 204 ML-DSA post-quantum key), and verify the resulting artifact against live revocation state:

```ts
const challenge = await virvi.proof.requestChallenge({
  target: 'alice',
  purpose: 'contract-approval',
  recipient: 'Acme Corp',
  requirePostQuantum: true,
})

console.log('Ask Alice to open:', challenge.challengeUrl)

const completed = await virvi.proof.waitForChallenge(challenge.challengeCode, { timeoutMs: 120_000 })
if (completed.status === 'fulfilled' && completed.proof) {
  const checked = await virvi.proof.verify({
    proof: completed.proof,
    expectedChallenge: challenge.nonce,
    expectedIdentity: challenge.target.urn,
    expectedRecipient: 'Acme Corp',
    requirePostQuantum: true,
  })
  console.log(checked.verification.overallStatus, checked.verification.securityLevel)
}
```

For local cryptographic verification without trusting Virvi's remote boolean (including air-gapped offline checks), pass `@virvixr/proof-verify`'s `verifyProof` into `virvi.proof.verifyLocal(...)`:

```ts
import { verifyProof } from '@virvixr/proof-verify'

const { result } = await virvi.proof.verifyLocal(completed.proof, verifyProof, {
  expectedChallenge: challenge.nonce,
  expectedIdentity: challenge.target.urn,
  requirePostQuantum: true,
})
```

See [Virvi Proof Format v2](/docs/proof/format-v2/).

### Phase 2: Transparency Log, AI Agent Delegations & Peer Attestations

The SDK also exposes the public Phase 2 Virvi Proof endpoints:

- **Merkle Transparency Log:** `virvi.proof.transparencyCheckpoint()`, `virvi.proof.transparencyInclusion(eventId)`, and `virvi.proof.transparencyConsistency(firstSize, secondSize?)` — verify append-only RFC 6962 / SHA-384 history locally with `@virvixr/proof-verify`.
- **AI Agent Scoped Delegations:** `virvi.proof.delegationStatus(delegationId)` and `virvi.proof.verifyDelegatedStatement({ statement, expectedAudience?, expectedScope? })` — see [AI Agent Scoped Delegation](/docs/proof/agent-delegation/).
- **Community Peer Attestations:** `virvi.proof.attestationStatus(attestationId)`, `virvi.proof.profileAttestations(handleOrUrn)`, and `virvi.proof.verifyPeerAttestation({ attestation, expectedCategory? })` — specific, revocable signed vouches (`isReputationScore: false`); see [Community Peer Attestations](/docs/proof/peer-attestations/).
- **Organizational Identities:** `virvi.proof.orgAuthStatus(authorizationId)`, `virvi.proof.orgAuditTrail(handleOrUrn)`, and `virvi.proof.verifyOrgStatement({ statement, expectedRole?, expectedScope? })` — see [Organizational Identities](/docs/proof/org-identities/).
- **M-of-N Guardian Recovery:** [M-of-N Guardian Recovery](/docs/proof/guardian-recovery/) ships with standalone offline quorum verification in `@virvixr/proof-verify` and server-enforced 48-hour hold / owner veto routes.
