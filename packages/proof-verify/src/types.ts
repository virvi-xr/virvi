export type ProofMode = 'quick' | 'live'

export type ProofSignatureType = 'webauthn' | 'jws-es256' | 'ed25519' | 'piv' | 'hybrid'

export type AllowedVerificationAlgorithm = 'ES256' | 'ES384' | 'EdDSA' | 'RS256'

export interface VirviProofContext {
  platform?: string
  recipient?: string
  description?: string
  url?: string
}

export interface VirviProofWebAuthnAssertion {
  authenticatorData: string
  clientDataJSON: string
  signature: string
  userHandle?: string
}

export interface VirviProofHybridSignature {
  algorithm: string
  keyFingerprint: string
  signature: string
}

export interface VirviProofV1 {
  version: 1
  mode: ProofMode
  issuer: string
  rpId: string
  identity: string
  handle?: string
  purpose: string
  proofId: string
  challenge: string
  issuedAt: number
  notBefore: number
  expiresAt: number
  context?: VirviProofContext
  credentialId: string
  keyFingerprint: string
  signatureType: ProofSignatureType
  assertion: VirviProofWebAuthnAssertion
  /** Extensible PQ/hybrid co-signatures (e.g. ML-DSA-87) for post-quantum crypto-agility. */
  signatures?: VirviProofHybridSignature[]
}

export interface PublicKeyManifestCredential {
  id: string
  reference: string
  label: string
  kind: string
  algorithm: string
  publicKeyCose?: string
  publicKeyJwk: Record<string, unknown> | null
  keyFingerprint: string
  storageClass?: 'device_bound' | 'synced' | 'unknown'
  attestationType?: string
  status: 'active' | 'revoked'
  isGenesis?: boolean
  createdAt: string
  revokedAt?: string | null
  revokeReason?: string | null
  archivedAt?: string | null
}

export interface PublicKeyManifestEvent {
  seq: number
  eventType: string
  payload: Record<string, unknown>
  prevEventHash: string | null
  eventHash: string
  occurredAt: string
}

export interface PublicKeyManifestBinding {
  id: string
  kind: string
  externalId: string
  displayLabel?: string | null
  status: 'active' | 'revoked' | 'compromised' | 'disputed'
  anchorsGenesisFingerprint?: boolean
  verifiedAt: string
  revokedAt?: string | null
  compromisedAt?: string | null
  compromiseNote?: string | null
  disputedAgainstBindingId?: string | null
  archivedAt?: string | null
}

export interface PublicKeyManifestV1 {
  manifestVersion: 1
  hashAlgorithm: string
  issuer: string
  rpId?: string
  identity: {
    urn: string
    handle: string
    displayName: string
    genesisFingerprint: string
    status?: string
    createdAt: string
  }
  credentials: PublicKeyManifestCredential[]
  bindings?: PublicKeyManifestBinding[]
  continuityLog?: PublicKeyManifestEvent[]
}

export type ProofErrorCode =
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_JSON'
  | 'UNSUPPORTED_VERSION'
  | 'UNSIGNED_EXTRA_CLAIMS'
  | 'SCHEMA_INVALID'
  | 'UNSUPPORTED_SIGNATURE_TYPE'
  | 'UNSUPPORTED_ALGORITHM'
  | 'TRUST_ANCHOR_REQUIRED'
  | 'IDENTITY_MISMATCH'
  | 'CREDENTIAL_NOT_FOUND'
  | 'KEY_FINGERPRINT_MISMATCH'
  | 'CREDENTIAL_REVOKED_BEFORE_ISSUANCE'
  | 'MANIFEST_CHAIN_INVALID'
  | 'CHALLENGE_MISMATCH'
  | 'CEREMONY_TYPE_INVALID'
  | 'ORIGIN_MISMATCH'
  | 'RP_ID_HASH_MISMATCH'
  | 'USER_PRESENCE_MISSING'
  | 'USER_VERIFICATION_MISSING'
  | 'SIGNATURE_INVALID'

export type TemporalStatus = 'valid' | 'expired' | 'not_yet_valid'
export type CredentialAuthStatus = 'active' | 'revoked_after_issuance' | 'revoked_before_issuance' | 'pinned_key'
export type OverallVerificationStatus =
  | 'valid'
  | 'valid_expired'
  | 'valid_not_yet_valid'
  | 'valid_credential_revoked'
  | 'invalid'

export interface VerifyProofOptions {
  /** Trusted identity public key manifest (downloaded offline or fetched from Virvi). */
  manifest?: PublicKeyManifestV1
  /** Alternative to full manifest: an explicitly pinned trusted JWK + identity URN. */
  pinnedKey?: {
    identity: string
    credentialId: string
    keyFingerprint: string
    algorithm: AllowedVerificationAlgorithm
    publicKeyJwk: Record<string, unknown>
  }
  /** Expected WebAuthn origin(s). Defaults to `[proof.issuer]` origin, validated against `rpId`. */
  expectedOrigins?: string[]
  /** Expected Relying Party ID (optional stricter override; always validated against `rpIdHash`). */
  expectedRpId?: string
  /** Expected challenge nonce (for Live Challenge Proofs). */
  expectedChallenge?: string
  /** Expected identity URN (e.g. from recipient's pinned bookmark). */
  expectedIdentity?: string
  /** Evaluation timestamp in Unix seconds (defaults to `Math.floor(Date.now() / 1000)`). */
  nowSeconds?: number
  /** Allowed clock skew in seconds (defaults to 30). */
  clockSkewSeconds?: number
}

export interface VerificationResult {
  overallStatus: OverallVerificationStatus
  /** True ONLY when canonical binding, WebAuthn flags (UP+UV), RP ID hash, origin, and signature all pass. */
  cryptographicallyValid: boolean
  temporalStatus: TemporalStatus | null
  credentialStatus: CredentialAuthStatus | null
  errorCode: ProofErrorCode | null
  errorMessage: string | null
  /** Human-readable status headline separating signature authenticity from expiration/revocation. */
  headline: string
  warnings: string[]
  proof: VirviProofV1 | null
  details?: {
    canonicalChallenge: string
    origin: string
    rpId: string
    signCount: number
    flags: {
      userPresent: boolean
      userVerified: boolean
      backupEligible: boolean
      backupState: boolean
    }
    storageClass: 'device_bound' | 'synced' | 'unknown'
    algorithm: AllowedVerificationAlgorithm
    manifestChainValid: boolean | null
    credentialLabel?: string
    revokedAt?: string | null
    revokeReason?: string | null
  }
}
