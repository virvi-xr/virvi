---
title: Iniciar sesión con Virvi (OpenID Connect)
description: Agrega «Iniciar sesión con Virvi» a tu sitio web, juego o mundo virtual mediante OpenID Connect (OIDC) estándar con identidad Virvi Proof y wallets verificadas opcionales.
---

Virvi funciona como un proveedor de identidad **OpenID Connect (OIDC) 1.0** estándar con firma JWT asimétrica **ES256** y **PKCE S256**. Cualquier librería OIDC estándar — incluyendo **Auth.js / NextAuth**, **Passport**, **Keycloak**, **Supabase Auth**, **Clerk** o implementaciones propias de servidor/SPA — funciona directamente.

A diferencia de las claves API de Virvi o los tokens OAuth de MCP, los tokens de **«Iniciar sesión con Virvi» son estrictamente de identidad**: solo pueden leer `/oauth/userinfo` y nunca pueden acceder ni modificar tus escenas, archivos multimedia o ajustes de cuenta.

## 1. Registra una app OAuth

Abre **Ajustes → Desarrollador → Apps OAuth (Iniciar sesión con Virvi)** en el panel de Virvi y haz clic en **+ Registrar app OAuth**:

1. Elige **Confidencial** para una app web con servidor que pueda guardar un `client_secret`, o **Público (PKCE)** para una SPA, app móvil o cliente de juego.
2. Agrega una o más **URIs de redirección** exactas (`https://` o `http://localhost` para desarrollo local).
3. Selecciona los **Alcances permitidos** mínimos que necesita tu app.
4. Copia tu **ID de cliente** (y el **Secreto de cliente**, que se muestra una sola vez en apps confidenciales).

## 2. Descubrimiento y endpoints

| Endpoint | URL |
|---|---|
| **Emisor (`issuer`)** | `https://api.virvi.io` |
| **Descubrimiento OIDC** | `https://api.virvi.io/.well-known/openid-configuration` |
| **JWKS (ES256)** | `https://api.virvi.io/.well-known/jwks.json` |
| **Autorización** | `https://virvi.io/oauth/authorize/` |
| **Token** | `https://api.virvi.io/oauth/token` |
| **UserInfo** | `https://api.virvi.io/oauth/userinfo` |
| **Revocación (RFC 7009)** | `https://api.virvi.io/oauth/revoke` |

## 3. Alcances de identidad y claims

Incluye siempre `openid` en el parámetro `scope`. Los claims adicionales solo se devuelven cuando la app tiene permitido el alcance **y** la persona lo aprueba en la pantalla de consentimiento:

| Alcance (`scope`) | Claims en `id_token` y `/oauth/userinfo` |
|---|---|
| `openid` | `sub` (UUID estable de la cuenta Virvi) |
| `profile` | `name`, `preferred_username` (handle de Virvi Proof, si está activo), `picture` (avatar, si existe) |
| `email` | `email`, `email_verified` |
| `proof` | `virvi_proof`: `{ urn, handle, genesis_fingerprint, verified, bindings_count, karma, trust_tier }` (o `null` si aún no configura Virvi Proof) |
| `wallets` | `virvi_wallets`: `string[]` (direcciones Ethereum/EVM verificadas criptográficamente en Virvi) |

## 4. Ejemplo con Auth.js / NextAuth v5

```ts
import type { OIDCConfig } from 'next-auth/providers'

export const VirviProvider: OIDCConfig<any> = {
  id: 'virvi',
  name: 'Virvi',
  type: 'oidc',
  issuer: 'https://api.virvi.io',
  clientId: process.env.VIRVI_CLIENT_ID!,
  clientSecret: process.env.VIRVI_CLIENT_SECRET!,
  authorization: {
    params: {
      scope: 'openid profile email proof wallets',
    },
  },
  checks: ['pkce', 'state', 'nonce'],
  profile(profile) {
    return {
      id: profile.sub,
      name: profile.name,
      email: profile.email,
      image: profile.picture,
      virviProof: profile.virvi_proof ?? null,
      virviWallets: profile.virvi_wallets ?? [],
    }
  },
}
```

## Garantías de seguridad

- **Aislamiento estricto de tokens:** los tokens `virvi_oidc_...` se almacenan separados de las claves API de Virvi y todas las rutas del panel y MCP los rechazan con `401`.
- **PKCE S256:** obligatorio en todos los clientes públicos y recomendado en clientes confidenciales.
- **Códigos de un solo uso:** los códigos de autorización caducan en 5 minutos y se consumen de forma atómica al canjearlos.
- **Revocación inmediata:** las personas pueden ver y revocar cualquier app desde **Ajustes → Cuenta → Apps con «Iniciar sesión con Virvi»**, y tu app puede llamar a `POST /oauth/revoke` (RFC 7009) al cerrar sesión.
