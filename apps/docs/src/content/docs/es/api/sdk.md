---
title: SDK de TypeScript
description: "@virvixr/sdk, cliente tipado para la API de Virvi: escenas, presets, elementos, eventos, medios, webhooks y Virvi Proof."
sidebar:
  order: 4
---

`@virvixr/sdk` envuelve la [API REST](/docs/es/api/rest-reference/) con métodos tipados, sin dependencias externas, y funciona en Node 18+, navegadores, Deno, Bun y Workers.

```sh
npm install @virvixr/sdk
```

```ts
import { VirviClient } from '@virvixr/sdk'

const virvi = new VirviClient({ apiKey: process.env.VIRVI_API_KEY! })
// Autoalojado: new VirviClient({ apiKey, baseUrl: 'https://virvi.example.com' })
```

## Métodos principales

- **Escenas y presets:** `scenes.{list,get,update,performance,activity}`, `presets.{create,rename,activate}`.
- **Elementos, instancias, eventos y medios:** `elements.{create,update,delete}`, `instances.{create,update,delete}`, `events.{list,create}`, `media.list()`.
- **Webhooks:** `webhooks.{list,create,delete,test,deliveries}` y `verifyWebhook(rawBody, signatureHeader, secret)`.
- **Virvi Proof (v1, v2 PQ y Fase 2):** `proof.requestChallenge()`, `proof.waitForChallenge()`, `proof.verify()`, `proof.verifyLocal()`, `proof.transparencyCheckpoint()`, `proof.verifyDelegatedStatement()`, `proof.verifyPeerAttestation()`, `proof.verifyOrgStatement()` y `sha256Hex()`.
- **Cualquier otra ruta:** `request(method, path, body?)`.

## Verificación de firmas de webhooks

```ts
import { verifyWebhook } from '@virvixr/sdk'

const event = await verifyWebhook(rawBody, request.headers.get('virvi-signature'), process.env.VIRVI_WEBHOOK_SECRET!)
if (!event) return new Response('bad signature', { status: 400 })
```

## Verificación local de Virvi Proof

```ts
import { verifyProof } from '@virvixr/proof-verify'

const { result } = await virvi.proof.verifyLocal(completed.proof, verifyProof, {
  expectedChallenge: challenge.nonce,
  expectedIdentity: challenge.target.urn,
  requirePostQuantum: true,
})
```

Las llamadas rechazadas lanzan `VirviApiError` con `status`, `code` y `message`.
