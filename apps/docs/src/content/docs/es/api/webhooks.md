---
title: Webhooks
description: Recibe solicitudes POST firmadas en tu servidor cuando termina un despliegue, comienza un evento o cambia una credencial de Virvi Proof.
sidebar:
  order: 3
---

Un **webhook** es una URL pública (`https://`) en tu servidor a la que Virvi envía una solicitud `POST` firmada cuando ocurre un evento en tu cuenta. Configúralo en **Configuración → Webhooks** (hasta 10 por cuenta) y copia el **secreto de firma** que se muestra una sola vez.

## Eventos disponibles

- `deployment.finished`: un despliegue en Decentraland quedó publicado o falló.
- `event.started`: uno de tus eventos alcanzó su hora de inicio.
- `proof.credential_revoked`, `proof.binding_compromised`, `proof.policy_updated`, `proof.recovery_initiated`, `proof.recovery_objected`, `proof.recovery_completed`: eventos de seguridad y ciclo de vida de Virvi Proof.
- `webhook.test`: prueba manual enviada con **Enviar prueba**.

## Encabezados y verificación de firma

Cada entrega incluye `Virvi-Event`, `Virvi-Delivery` (idempotente entre reintentos) y `Virvi-Signature: t=<segundos unix>,v1=<hmac-sha256 hex>`.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

function fromVirvi(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')))
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
  return v1.length === expected.length && timingSafeEqual(Buffer.from(v1), Buffer.from(expected))
}
```

Con `@virvixr/sdk`, usa directamente `verifyWebhook(rawBody, signatureHeader, secret)`.

## Respuestas y reintentos

Responde con cualquier código `2xx` en menos de 10 segundos (no se siguen redirecciones). Ante fallos, Virvi reintenta tras 1 min, 5 min, 30 min, 2 h, 6 h y 12 h. Puedes revisar las últimas 50 entregas en **Entregas** (conservadas 30 días) o vía `/api/webhooks`.
