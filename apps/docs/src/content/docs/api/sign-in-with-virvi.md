---
title: Sign in with Virvi (OpenID Connect)
description: Add "Sign in with Virvi" to your website, game, or virtual world using standard OpenID Connect (OIDC) with optional Virvi Proof identity and verified wallet claims.
---

Virvi acts as a standard **OpenID Connect (OIDC) 1.0** Identity Provider with **ES256** asymmetric JWT signing and **PKCE S256**. Any standard OIDC library — including **Auth.js / NextAuth**, **Passport**, **Keycloak**, **Supabase Auth**, **Clerk**, or custom server/SPA code — works out of the box.

Unlike Virvi API keys or MCP OAuth tokens, **"Sign in with Virvi" tokens are strictly identity-only**: they can only read `/oauth/userinfo` and can never access or modify a user's scenes, media, or account settings.

## 1. Register an OAuth App

Open **Settings → Developer → OAuth Apps (Sign in with Virvi)** in the Virvi dashboard and click **+ Register OAuth App**:

1. Choose **Confidential** for a server-rendered web app or backend that can store a `client_secret`, or **Public (PKCE)** for an SPA, mobile app, or game client.
2. Add one or more exact **Redirect URIs** (`https://` or loopback `http://localhost`).
3. Pick the minimum **Allowed scopes** your app needs.
4. Copy your **Client ID** (and **Client Secret**, shown once for confidential apps).

## 2. Discovery & Endpoints

| Endpoint | URL |
|---|---|
| **Issuer** | `https://api.virvi.io` |
| **Discovery** | `https://api.virvi.io/.well-known/openid-configuration` |
| **JWKS (ES256)** | `https://api.virvi.io/.well-known/jwks.json` |
| **Authorization** | `https://virvi.io/oauth/authorize/` |
| **Token** | `https://api.virvi.io/oauth/token` |
| **UserInfo** | `https://api.virvi.io/oauth/userinfo` |
| **Revocation (RFC 7009)** | `https://api.virvi.io/oauth/revoke` |

## 3. Identity Scopes & Claims

Always include `openid` in the `scope` parameter. Additional claims are only returned when both the app is allowed to request the scope **and** the user approves it on the consent screen:

| Scope | Claims returned in `id_token` & `/oauth/userinfo` |
|---|---|
| `openid` | `sub` (stable Virvi user UUID) |
| `profile` | `name`, `preferred_username` (Virvi Proof handle, if active), `picture` (avatar URL, if set) |
| `email` | `email`, `email_verified` |
| `proof` | `virvi_proof`: `{ urn, handle, genesis_fingerprint, verified, bindings_count, karma, trust_tier }` (or `null` if the user has not set up Virvi Proof yet) |
| `wallets` | `virvi_wallets`: `string[]` (lowercase Ethereum/EVM wallet addresses cryptographically verified on Virvi) |

### Example `id_token` Payload

```json
{
  "iss": "https://api.virvi.io",
  "aud": "vc_a1b2c3d4...",
  "sub": "8f2e4a7c-...",
  "iat": 1796800000,
  "exp": 1796803600,
  "auth_time": 1796800000,
  "nonce": "your-random-nonce",
  "name": "Ada Lovelace",
  "preferred_username": "ada-proof",
  "email": "ada@example.com",
  "email_verified": true,
  "virvi_proof": {
    "urn": "urn:virvi:identity:...",
    "handle": "ada-proof",
    "genesis_fingerprint": "9f86d081...",
    "verified": true,
    "bindings_count": 3,
    "karma": 14.5,
    "trust_tier": "contributor"
  },
  "virvi_wallets": [
    "0x71c7656ec7ab88b098defb751b7401b5f6d8976f"
  ]
}
```

## 4. Auth.js / NextAuth v5 Example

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

## 5. Custom PKCE / Authorization Code Flow

1. Redirect the user to:

```text
https://virvi.io/oauth/authorize
  ?response_type=code
  &client_id=YOUR_CLIENT_ID
  &redirect_uri=https%3A%2F%2Fapp.example.com%2Fauth%2Fcallback
  &scope=openid%20profile%20proof
  &state=RANDOM_CSRF_STATE
  &nonce=RANDOM_NONCE
  &code_challenge=BASE64URL_SHA256_VERIFIER
  &code_challenge_method=S256
```

2. Exchange the one-time `code` on your backend at `POST https://api.virvi.io/oauth/token` (`application/x-www-form-urlencoded`):

```bash
curl -X POST https://api.virvi.io/oauth/token \
  -u "YOUR_CLIENT_ID:YOUR_CLIENT_SECRET" \
  -d "grant_type=authorization_code" \
  -d "code=RETURNED_CODE" \
  -d "redirect_uri=https://app.example.com/auth/callback" \
  -d "code_verifier=YOUR_PKCE_VERIFIER"
```

3. Verify the `id_token` signature against `https://api.virvi.io/.well-known/jwks.json` (`alg: "ES256"`), and check `iss`, `aud`, `exp`, and `nonce`.

## Security Guarantees

- **Strict token isolation:** `virvi_oidc_...` access tokens are stored separately from Virvi API keys and are rejected with `401` by all Virvi dashboard and MCP routes.
- **PKCE S256:** Mandatory for all public clients and supported (recommended) for confidential clients.
- **Single-use authorization codes:** Codes expire after 5 minutes and are atomically burned on exchange.
- **Instant user revocation:** Users can see and revoke any app they signed in to from **Settings → Account → Apps Signed In With Virvi**, and apps can call `POST /oauth/revoke` (RFC 7009) on logout.
