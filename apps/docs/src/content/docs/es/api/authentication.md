---
title: Autenticación
description: Cómo iniciar sesión en la API de Virvi, renovar tokens y crear claves de API para scripts y servidores.
---

Toda solicitud autenticada envía un token en el encabezado `Authorization`:

```http
Authorization: Bearer <token de acceso o clave de API>
```

`<base>` es `https://virvi.io` en el servicio alojado, o la `PUBLIC_URL` de tu servidor autoalojado.

## Claves de API

Usa una clave de API para scripts, automatizaciones o agentes. Créala en **Configuración → Claves de API** o mediante `POST <base>/api/keys` con tu token de sesión (`name`, `expiresAt?`, `orgId?`). La clave (`virvi_k1_…`) se muestra una sola vez (el servidor guarda solo un hash).

- Puede hacer lo mismo que tu cuenta (salvo crear otras claves, que devuelve `403`), con permisos opcionales de **solo lectura** o **limitada a escenas específicas**.
- `GET /api/keys` lista tus claves y `DELETE /api/keys/:keyId` revoca una de inmediato.
- Guarda las claves en variables de entorno o un gestor de secretos; nunca en código público de una escena.

## Correo y contraseña

- `POST /api/auth/register` (`{ email, password, displayName }`) y `POST /api/auth/login` (`{ email, password }`) devuelven `{ user, accessToken, refreshToken }` (límite de 20 req/min por IP).
- `POST /api/auth/refresh` enviando el **refresh token** como Bearer devuelve un nuevo `{ accessToken }`. Los tokens de acceso duran 15 minutos (`JWT_ACCESS_EXPIRY`) y los de renovación 7 días (`JWT_REFRESH_EXPIRY`).
- También están disponibles `/api/auth/providers`, `/api/auth/google`, `/api/auth/discord`, `/api/auth/forgot-password`, `/api/auth/reset-password`, `/api/auth/profile`, `/api/auth/password`, `/api/auth/account`, `/api/auth/wallet/challenge`, `/api/auth/wallet/verify` y `/api/auth/wallets`.

## Inicio de sesión en el mundo (platform auth)

El código de escena no usa contraseñas ni claves: `@virvixr/dcl` llama a `POST <base>/api/auth/platform` con los encabezados de signed-fetch de Decentraland y obtiene un **pase de escena** ([Pase de escena](/docs/es/security/scene-pass/)) o un token de invitado de solo lectura.

## Errores comunes

| Estado | Significado |
|---|---|
| `401` | Token o clave faltante, inválido o vencido |
| `403` | Autenticado, pero sin permiso suficiente |
| `404` | No encontrado o perteneciente a otra cuenta |
| `429` | Límite de solicitudes excedido (`RATE_LIMIT_MAX`, 300/min por defecto) |
