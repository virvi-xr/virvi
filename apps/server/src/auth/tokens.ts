import { createVerifier } from 'fast-jwt'
import type { SignInMethod } from '@virvixr/shared'
import { isSuspended } from './suspensions.js'
import { config } from '../config.js'

export type TokenKind = 'account' | 'scene' | 'trial'
export interface SessionClaims {
  id: string
  email: string | null
  role: string
  orgId?: string | null
  wallet?: string | null
  verified?: boolean
  guest?: boolean
  refresh?: boolean
  kind?: TokenKind
  sceneId?: string | null
  locationId?: string | null
  worldPart?: import('@virvixr/shared').WorldPartBinding
  /** Set on a Hyperfy HUD pass, Second Life HUD pass, AR pass, Studio pass, or Decentraland preview pass; checked on every request. */
  via?: 'hyperfy' | 'ar' | 'studio' | 'second_life' | 'preview'
  pairingId?: string
  /** On a preview pass: the dashboard approval it lives by (revoked, expired or the approver's access gone → refused). */
  approvalId?: string
  worldId?: string
  deviceId?: string
  avatarKey?: string
  avatarName?: string
  /** On a Decentraland scene pass: the name the visitor signed in with (raffle entries copy it, LIV-55). */
  displayName?: string
  /** How an account session signed in (LIV-11 reissue provenance); absent on older tokens. */
  am?: SignInMethod
}

const verifier = createVerifier({ key: config.jwtSecret, algorithms: ['HS256'] })

/** Verify an access token outside Fastify (e.g. Colyseus onAuth). Refresh and kind-less (pre-scene-pass) tokens are rejected; guest tokens pass (they carry guest: true). */
export function verifySessionToken(token: string | undefined | null): SessionClaims | null {
  if (typeof token !== 'string' || !token || token.length > 8192) return null
  try {
    const claims = verifier(token) as SessionClaims
    if (claims.refresh) return null
    if (!claims.guest && claims.kind !== 'account' && claims.kind !== 'scene') return null
    // LIV-34: a suspended account's token is no token (a room treats them as any visitor)
    if (isSuspended((claims as { id?: string }).id)) return null
    return claims
  } catch {
    return null
  }
}
