export type ProofMode = 'quick' | 'live'

export type ProofSignatureType = 'webauthn' | 'jws-es256' | 'ed25519' | 'piv' | 'hybrid' | 'pq'

export type AllowedVerificationAlgorithm = 'ES256' | 'ES384' | 'EdDSA' | 'RS256'

/** NIST FIPS 204 Post-Quantum signature algorithms supported in Virvi Proof v2. */
export type AllowedPqAlgorithm = 'ML-DSA-65' | 'ML-DSA-87'

export type ProofSecurityLevel = 'hybrid_pq' | 'pq_only' | 'classical'

export interface VirviProofContext {
  platform?: string
  recipient?: string
  description?: string
  url?: string
  /** Lowercase 64-char hex SHA-256 digest of a signed content artifact (file, statement, GLB, release). */
  contentSha256?: string
  /** Optional filename or label of the signed content artifact. */
  contentName?: string
  /** Optional MIME type of the signed content artifact. */
  contentType?: string
  /** Optional exact byte size of the signed content artifact. */
  contentBytes?: number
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
  /** Reserved field in v1 (not verified by v1; use version: 2 for real PQ hybrid/standalone verification). */
  signatures?: VirviProofHybridSignature[]
}

/** Anti-downgrade commitment inside a Virvi Proof v2 canonical payload. */
export interface VirviProofV2SignatureTarget {
  type: 'webauthn' | 'pq'
  credentialId: string
  algorithm: AllowedVerificationAlgorithm | AllowedPqAlgorithm
  keyFingerprint: string
}

export interface VirviProofV2WebAuthnLeg {
  credentialId: string
  keyFingerprint: string
  assertion: VirviProofWebAuthnAssertion
}

export interface VirviProofV2PqSignature {
  credentialId: string
  algorithm: AllowedPqAlgorithm
  keyFingerprint: string
  /** Base64url-encoded NIST FIPS 204 ML-DSA signature over canonical v2 bytes with context 'virvi-proof:artifact:v2'. */
  signature: string
}

/**
 * Virvi Proof Format v2 — Hybrid Post-Quantum (WebAuthn + FIPS 204 ML-DSA) or Standalone Post-Quantum.
 *
 * All participating keys/algorithms are committed in `requiredSignatures` inside the canonical signed payload
 * so stripping or downgrading any signature invalidates every remaining signature.
 */
export interface VirviProofV2 {
  version: 2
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
  signatureType: 'hybrid' | 'pq'
  requiredSignatures: VirviProofV2SignatureTarget[]
  /** Required when signatureType === 'hybrid'; must be omitted when signatureType === 'pq'. */
  webauthn?: VirviProofV2WebAuthnLeg
  /** Required non-empty list of FIPS 204 ML-DSA signatures matching every `type === 'pq'` entry in requiredSignatures. */
  pqSignatures: VirviProofV2PqSignature[]
}

export type VirviProofArtifact = VirviProofV1 | VirviProofV2

export interface PublicKeyManifestCredential {
  id: string
  reference: string
  label: string
  kind: string
  algorithm: string
  publicKeyCose?: string
  publicKeyJwk: Record<string, unknown> | null
  /** Base64url-encoded raw FIPS 204 ML-DSA public key bytes (required for ML-DSA-65 / ML-DSA-87 credentials). */
  publicKeyRaw?: string | null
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
  /** Optional FIPS 204 ML-DSA signature over the canonical continuity log event (manifest v2). */
  pqSignature?: VirviProofV2PqSignature | null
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
  manifestVersion: 1 | 2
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

export type PublicKeyManifest = PublicKeyManifestV1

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
  | 'POST_QUANTUM_REQUIRED'
  | 'SIGNATURE_SET_MISMATCH'
  | 'PQ_KEY_INVALID'
  | 'PQ_SIGNATURE_INVALID'
  | 'CONTENT_HASH_MISMATCH'

export type TemporalStatus = 'valid' | 'expired' | 'not_yet_valid'
export type CredentialAuthStatus = 'active' | 'revoked_after_issuance' | 'revoked_before_issuance' | 'pinned_key'
export type OverallVerificationStatus =
  | 'valid'
  | 'valid_expired'
  | 'valid_not_yet_valid'
  | 'valid_credential_revoked'
  | 'invalid'

export interface PinnedPqKey {
  identity: string
  credentialId: string
  keyFingerprint: string
  algorithm: AllowedPqAlgorithm
  publicKeyRaw: string
}

export interface VerifyProofOptions {
  /** Trusted identity public key manifest (downloaded offline or fetched from Virvi). */
  manifest?: PublicKeyManifestV1
  /** Alternative to full manifest: an explicitly pinned trusted classical JWK + identity URN. */
  pinnedKey?: {
    identity: string
    credentialId: string
    keyFingerprint: string
    algorithm: AllowedVerificationAlgorithm
    publicKeyJwk: Record<string, unknown>
  }
  /** Alternative to full manifest for v2 PQ / hybrid proofs: explicitly pinned FIPS 204 PQ public key(s). */
  pinnedPqKeys?: PinnedPqKey[]
  /** When true, rejects classical-only v1 proofs with `POST_QUANTUM_REQUIRED`. */
  requirePostQuantum?: boolean
  /** Expected WebAuthn origin(s). Defaults to `[proof.issuer]` origin, validated against `rpId`. */
  expectedOrigins?: string[]
  /** Expected Relying Party ID (optional stricter override; always validated against `rpIdHash`). */
  expectedRpId?: string
  /** Expected challenge nonce (for Live Challenge Proofs). */
  expectedChallenge?: string
  /** Expected identity URN (e.g. from recipient's pinned bookmark). */
  expectedIdentity?: string
  /** Expected 64-char hex SHA-256 content hash for content-authenticity proofs. */
  expectedContentSha256?: string
  /** Evaluation timestamp in Unix seconds (defaults to `Math.floor(Date.now() / 1000)`). */
  nowSeconds?: number
  /** Allowed clock skew in seconds (defaults to 30). */
  clockSkewSeconds?: number
}

export interface VerifiedPqLegDetail {
  credentialId: string
  algorithm: AllowedPqAlgorithm
  keyFingerprint: string
  credentialStatus: CredentialAuthStatus
  credentialLabel?: string
  revokedAt?: string | null
  revokeReason?: string | null
}

export interface VerificationResult {
  overallStatus: OverallVerificationStatus
  /** True ONLY when canonical binding and ALL required cryptographic signatures pass. */
  cryptographicallyValid: boolean
  /** Cryptographic strength achieved: 'hybrid_pq' (WebAuthn + FIPS 204), 'pq_only' (FIPS 204), or 'classical' (v1 WebAuthn). */
  securityLevel?: ProofSecurityLevel | null
  temporalStatus: TemporalStatus | null
  credentialStatus: CredentialAuthStatus | null
  errorCode: ProofErrorCode | null
  errorMessage: string | null
  /** Human-readable status headline separating signature authenticity from expiration/revocation. */
  headline: string
  warnings: string[]
  proof: VirviProofArtifact | null
  details?: {
    canonicalChallenge: string
    origin?: string
    rpId: string
    signCount?: number
    flags?: {
      userPresent: boolean
      userVerified: boolean
      backupEligible: boolean
      backupState: boolean
    }
    storageClass?: 'device_bound' | 'synced' | 'unknown'
    algorithm: AllowedVerificationAlgorithm | AllowedPqAlgorithm
    manifestChainValid: boolean | null
    credentialLabel?: string
    revokedAt?: string | null
    revokeReason?: string | null
    pqSignatures?: VerifiedPqLegDetail[]
  }
}
