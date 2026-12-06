/**
 * @virvixr/sdk: a typed client for the Virvi API (LIV-39). No dependencies: it uses the platform's fetch (Node 18+,
 * browsers, Deno, Bun, Workers) and Web Crypto. Every call runs as the API key's account, through the same checks as the
 * dashboard; a read-only or scene-limited key is refused what it can't do (VirviApiError with status 403).
 */

export interface Vec3 { x: number; y: number; z: number }

export interface SceneSummary {
  id: string
  name: string
  description?: string | null
  activePresetId: string | null
  relationship?: string
  updatedAt?: string
  [key: string]: unknown
}

export interface Instance {
  id: string
  elementId: string
  enabled: boolean
  position: Vec3 | null
  rotation: Vec3 | null
  scale: Vec3 | null
  parentInstanceId?: string | null
  properties?: Record<string, unknown> | null
  [key: string]: unknown
}

export type ElementType = 'image' | 'video' | 'model' | 'sound' | 'nft' | 'widget' | 'custom' | 'ad_space' | 'claim_point'

export interface Element {
  id: string
  presetId: string
  type: ElementType | string
  name: string
  enabled: boolean
  properties: Record<string, unknown> | null
  clickEvent?: Record<string, unknown> | null
  instances?: Instance[]
  [key: string]: unknown
}

export interface Preset { id: string; sceneId: string; name: string; elements?: Element[]; [key: string]: unknown }

export interface Scene extends SceneSummary { presets: Preset[] }

export interface VirviEvent { id: string; name: string; startTime: string | null; endTime: string | null; timezone?: string | null; [key: string]: unknown }

export interface MediaAsset { id: string; name?: string; url?: string; contentType?: string; [key: string]: unknown }

export type ProofWebhookEventType =
  | 'proof.credential_revoked'
  | 'proof.binding_compromised'
  | 'proof.policy_updated'
  | 'proof.recovery_initiated'
  | 'proof.recovery_objected'
  | 'proof.recovery_completed'

export type WebhookEventType = 'deployment.finished' | 'event.started' | ProofWebhookEventType | 'webhook.test'
export interface Webhook { id: string; url: string; events: WebhookEventType[]; createdAt: string }
export interface WebhookDelivery { id: string; event: WebhookEventType; status: 'pending' | 'delivered' | 'failed'; attempts: number; responseStatus: number | null; lastError: string | null; createdAt: string; deliveredAt: string | null }

/** A webhook request's body, once its signature checks out. */
export interface WebhookPayload<T = Record<string, unknown>> { id: string; type: WebhookEventType; createdAt: string; data: T }

export interface ProofHandleAvailability {
  available: boolean
  valid: boolean
  handle?: string
  reason: string | null
}

export interface ProofTargetSummary {
  id?: string
  urn: string
  handle: string
  displayName: string
  genesisFingerprint: string
  shortGenesisFingerprint: string
}

export interface ProofContext {
  platform?: string
  recipient?: string
  description?: string
  contentSha256?: string
  contentName?: string
  contentType?: string
  contentBytes?: number
  [key: string]: unknown
}

export interface ProofChallengeRequest {
  /** Target Virvi Proof handle (e.g. "alice") or identity URN ("urn:virvi:id:..."). */
  target: string
  purpose?: string
  platform?: string
  recipient?: string
  description?: string
  /** Challenge validity window in seconds (60–900, default 300). */
  ttlSeconds?: number
  /** Require a Virvi Proof v2 post-quantum ML-DSA signature (hybrid or standalone PQ). */
  requirePostQuantum?: boolean
}

export interface ProofChallengeCreated {
  challengeCode: string
  status: 'pending'
  requirePostQuantum: boolean
  target: ProofTargetSummary
  purpose: string
  nonce: string
  context: ProofContext
  expiresAt: string
  createdAt: string
  challengeUrl: string
  pollUrl: string
}

export interface ProofChallengeStatus {
  challengeCode: string
  status: 'pending' | 'fulfilled' | 'expired'
  requirePostQuantum: boolean
  target: ProofTargetSummary
  purpose: string
  nonce: string
  context: ProofContext
  expiresAt: string
  createdAt: string
  fulfilledAt: string | null
  proof: Record<string, unknown> | null
  proofShortCode: string | null
  fragmentUrl: string | null
  verifyUrl: string | null
}

export interface ProofArtifactRecord {
  shortCode: string
  mode: string
  proof: Record<string, unknown>
  createdAt: string
  retainUntil: string
}

export interface ProofVerifyRequest {
  proof: string | Record<string, unknown>
  expectedChallenge?: string
  expectedIdentity?: string
  expectedRecipient?: string
  /** Expected 64-char hex SHA-256 content hash for content-authenticity proofs. */
  expectedContentSha256?: string
  /** Require a verified Virvi Proof v2 post-quantum ML-DSA signature (rejects classical v1 proofs). */
  requirePostQuantum?: boolean
}

export interface ProofVerificationDetail {
  overallStatus: 'valid' | 'valid_expired' | 'valid_not_yet_valid' | 'valid_credential_revoked' | 'invalid'
  cryptographicallyValid: boolean
  securityLevel: 'classical' | 'hybrid_pq' | 'pq_only' | 'none'
  temporalStatus: 'active' | 'expired' | 'not_yet_valid' | 'unknown'
  credentialStatus: 'active' | 'revoked_after_issuance' | 'pinned_key' | 'unknown'
  errorCode: string | null
  errorMessage: string | null
  headline: string
  warnings: string[]
  proof: Record<string, unknown> | null
  details?: Record<string, unknown>
}

export interface ProofVerifyResponse {
  checkedAt: string
  registryFreshness: 'live' | 'unrecognized_identity'
  verification: ProofVerificationDetail
  recipientMatch: 'matched' | 'mismatch' | 'not_checked'
  challengeMatch: 'matched' | 'mismatch' | 'not_checked'
  contentHashMatch?: 'matched' | 'mismatch' | 'not_checked'
  identity: Record<string, unknown> | null
}

export interface WaitForChallengeOptions {
  /** Polling interval in milliseconds (default 2000, minimum 200). */
  intervalMs?: number
  /** Maximum time to wait in milliseconds before throwing (default 120000). */
  timeoutMs?: number
  /** Optional AbortSignal to cancel polling early. */
  signal?: AbortSignal
}

export class VirviApiError extends Error {
  constructor(public readonly status: number, public readonly code: string | null, message: string, public readonly body: unknown) {
    super(message)
    this.name = 'VirviApiError'
  }
}

export interface VirviClientOptions {
  /** An API key from virvi.io Settings → API Keys (or an OAuth access token). */
  apiKey: string
  /** The API's address; https://api.virvi.io by default, or your own server's when self-hosting. */
  baseUrl?: string
  /** A fetch to use instead of the global one (tests, proxies). */
  fetch?: typeof fetch
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
const enc = encodeURIComponent
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

export class VirviClient {
  private readonly base: string
  private readonly key: string
  private readonly f: typeof fetch

  constructor(opts: VirviClientOptions) {
    if (!opts?.apiKey || typeof opts.apiKey !== 'string' || CONTROL_CHAR_RE.test(opts.apiKey)) {
      throw new Error('VirviClient needs an apiKey (virvi.io Settings → API Keys)')
    }
    const rawBase = opts.baseUrl ?? 'https://api.virvi.io'
    if (typeof rawBase !== 'string' || CONTROL_CHAR_RE.test(rawBase)) {
      throw new Error('VirviClient baseUrl must be a valid http(s) URL')
    }
    let parsedBase: URL
    try {
      parsedBase = new URL(rawBase)
    } catch {
      throw new Error('VirviClient baseUrl must be a valid http(s) URL')
    }
    if ((parsedBase.protocol !== 'https:' && parsedBase.protocol !== 'http:') || parsedBase.username || parsedBase.password) {
      throw new Error('VirviClient baseUrl must be an http(s) URL without embedded credentials')
    }
    this.key = opts.apiKey
    this.base = rawBase.replace(/\/+$/, '')
    this.f = opts.fetch ?? globalThis.fetch.bind(globalThis)
  }

  /** Any route (such as '/api/v1/scenes'), for what the typed methods don't cover yet. Throws VirviApiError for a non-2xx answer. */
  async request<T = unknown>(method: Method, path: string, body?: unknown): Promise<T> {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\') || CONTROL_CHAR_RE.test(path)) {
      throw new Error(`VirviClient path must start with a single '/': ${path}`)
    }
    const res = await this.f(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.key}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()
    let json: unknown = null
    if (text) { try { json = JSON.parse(text) } catch { json = text } }
    if (!res.ok) {
      const o = (json && typeof json === 'object' ? json : {}) as { error?: unknown; message?: unknown }
      const code = typeof o.error === 'string' ? o.error : null
      throw new VirviApiError(res.status, code, typeof o.message === 'string' ? o.message : code ?? `HTTP ${res.status}`, json)
    }
    return json as T
  }

  readonly scenes = {
    list: async (): Promise<SceneSummary[]> => (await this.request<{ scenes: SceneSummary[] }>('GET', '/api/v1/scenes')).scenes,
    get: async (sceneId: string): Promise<Scene> => (await this.request<{ scene: Scene }>('GET', `/api/v1/scenes/${enc(sceneId)}`)).scene,
    update: async (sceneId: string, changes: { name?: string; description?: string; activePresetId?: string }): Promise<Scene> =>
      (await this.request<{ scene: Scene }>('PUT', `/api/v1/scenes/${enc(sceneId)}`, changes)).scene,
    /** How the live preset compares with Decentraland's limits, and suggested fixes. */
    performance: (sceneId: string) => this.request<Record<string, unknown>>('GET', `/api/v1/scenes/${enc(sceneId)}/health`),
    /** Who changed what, newest first (hosts and co-hosts). */
    activity: (sceneId: string) => this.request<Record<string, unknown>>('GET', `/api/v1/scenes/${enc(sceneId)}/activity`),
  }

  readonly presets = {
    create: async (sceneId: string, name: string, fromPresetId?: string): Promise<Preset> =>
      (await this.request<{ preset: Preset }>('POST', `/api/v1/scenes/${enc(sceneId)}/presets`, { name, ...(fromPresetId ? { fromPresetId } : {}) })).preset,
    rename: async (presetId: string, name: string): Promise<Preset> => (await this.request<{ preset: Preset }>('PATCH', `/api/v1/presets/${enc(presetId)}`, { name })).preset,
    /** Makes it the live preset: everyone in the scene sees the switch within seconds. */
    activate: (sceneId: string, presetId: string) => this.scenes.update(sceneId, { activePresetId: presetId }),
  }

  readonly elements = {
    create: async (presetId: string, element: { type: ElementType; name: string; enabled?: boolean; properties?: Record<string, unknown> }): Promise<Element> =>
      (await this.request<{ element: Element }>('POST', `/api/v1/presets/${enc(presetId)}/elements`, element)).element,
    /** Note: `properties` replaces the element's properties whole; send them all (get the scene first to merge). */
    update: async (elementId: string, changes: { name?: string; enabled?: boolean; properties?: Record<string, unknown>; clickEvent?: Record<string, unknown> | null }): Promise<Element> =>
      (await this.request<{ element: Element }>('PUT', `/api/v1/elements/${enc(elementId)}`, changes)).element,
    delete: async (elementId: string): Promise<void> => { await this.request('DELETE', `/api/v1/elements/${enc(elementId)}`) },
  }

  readonly instances = {
    create: async (elementId: string, at: { position: Vec3; rotation?: Vec3; scale?: Vec3; enabled?: boolean }): Promise<Instance> =>
      (await this.request<{ instance: Instance }>('POST', `/api/v1/elements/${enc(elementId)}/instances`, at)).instance,
    update: async (instanceId: string, changes: { position?: Vec3; rotation?: Vec3; scale?: Vec3; enabled?: boolean }): Promise<Instance> =>
      (await this.request<{ instance: Instance }>('PUT', `/api/v1/instances/${enc(instanceId)}`, changes)).instance,
    delete: async (instanceId: string): Promise<void> => { await this.request('DELETE', `/api/v1/instances/${enc(instanceId)}`) },
  }

  readonly events = {
    list: async (): Promise<VirviEvent[]> => (await this.request<{ events: VirviEvent[] }>('GET', '/api/v1/events')).events,
    create: async (event: { name: string; description?: string; startTime?: string; endTime?: string; timezone?: string }): Promise<VirviEvent> =>
      (await this.request<{ event: VirviEvent }>('POST', '/api/v1/events', event)).event,
  }

  readonly media = {
    list: async (): Promise<MediaAsset[]> => (await this.request<{ assets: MediaAsset[] }>('GET', '/api/v1/media')).assets,
  }

  readonly webhooks = {
    list: async (): Promise<Webhook[]> => (await this.request<{ webhooks: Webhook[] }>('GET', '/api/v1/webhooks')).webhooks,
    /** The signing secret comes back here only: keep it to check deliveries with verifyWebhook. */
    create: (url: string, events: Array<Exclude<WebhookEventType, 'webhook.test'>>) =>
      this.request<{ webhook: Webhook; secret: string }>('POST', '/api/v1/webhooks', { url, events }),
    delete: async (webhookId: string): Promise<void> => { await this.request('DELETE', `/api/v1/webhooks/${enc(webhookId)}`) },
    test: (webhookId: string) => this.request<{ delivery: WebhookDelivery | null }>('POST', `/api/v1/webhooks/${enc(webhookId)}/test`),
    deliveries: async (webhookId: string): Promise<WebhookDelivery[]> =>
      (await this.request<{ deliveries: WebhookDelivery[] }>('GET', `/api/v1/webhooks/${enc(webhookId)}/deliveries`)).deliveries,
  }

  /**
   * Virvi Proof identity lookup, live challenge-response, and server-assisted verification (v1 & post-quantum v2).
   * For air-gapped / zero-network verification against a downloaded manifest, use `@virvixr/proof-verify`.
   */
  readonly proof = {
    handleAvailable: (handle: string): Promise<ProofHandleAvailability> =>
      this.request<ProofHandleAvailability>('GET', `/api/v1/proof/handle-available?handle=${enc(handle)}`),
    profile: (handleOrUrn: string): Promise<Record<string, unknown>> =>
      this.request<Record<string, unknown>>('GET', `/api/v1/proof/profiles/${enc(handleOrUrn)}`),
    manifest: (handleOrUrn: string): Promise<Record<string, unknown>> =>
      this.request<Record<string, unknown>>('GET', `/api/v1/proof/profiles/${enc(handleOrUrn)}/manifest.json`),
    artifact: (shortCode: string): Promise<ProofArtifactRecord> =>
      this.request<ProofArtifactRecord>('GET', `/api/v1/proof/artifacts/${enc(shortCode)}`),
    requestChallenge: (params: ProofChallengeRequest): Promise<ProofChallengeCreated> =>
      this.request<ProofChallengeCreated>('POST', '/api/v1/proof/challenges', params),
    getChallenge: (challengeCode: string): Promise<ProofChallengeStatus> =>
      this.request<ProofChallengeStatus>('GET', `/api/v1/proof/challenges/${enc(challengeCode)}`),
    /** Polls a live challenge until it is fulfilled or expired, or rejects on timeout / AbortSignal. */
    waitForChallenge: async (challengeCode: string, opts: WaitForChallengeOptions = {}): Promise<ProofChallengeStatus> => {
      const rawInterval = opts.intervalMs
      const intervalMs = typeof rawInterval === 'number' && Number.isFinite(rawInterval) ? Math.max(200, rawInterval) : 2000
      const rawTimeout = opts.timeoutMs
      const timeoutMs = typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 120_000
      const deadline = Date.now() + timeoutMs
      for (;;) {
        if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('Challenge polling aborted')
        const state = await this.proof.getChallenge(challengeCode)
        if (state.status !== 'pending') return state
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error(`Timed out waiting for challenge ${challengeCode}`)
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            opts.signal?.removeEventListener('abort', onAbort)
            resolve()
          }, Math.min(intervalMs, remaining))
          const onAbort = () => {
            clearTimeout(timer)
            reject(opts.signal?.reason ?? new Error('Challenge polling aborted'))
          }
          if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true })
        })
      }
    },
    verify: (params: ProofVerifyRequest): Promise<ProofVerifyResponse> =>
      this.request<ProofVerifyResponse>('POST', '/api/v1/proof/proofs/verify', params),
    /**
     * Fetches the signer's live Public Key Manifest and delegates cryptographic verification locally to
     * `@virvixr/proof-verify`'s `verifyProof` so your app never trusts a remote boolean.
     */
    verifyLocal: async <TResult = unknown, TOptions extends Record<string, unknown> = Record<string, unknown>>(
      proof: string | Record<string, unknown>,
      localVerifyProof: (proof: string | Record<string, unknown>, options: TOptions & { manifest?: Record<string, unknown> }) => Promise<TResult>,
      options: Omit<TOptions, 'manifest'> = {} as Omit<TOptions, 'manifest'>,
    ): Promise<{ manifest: Record<string, unknown> | null; result: TResult }> => {
      let identity: string | null = null
      try {
        const parsed = typeof proof === 'string' ? JSON.parse(proof) : proof
        if (parsed && typeof parsed === 'object' && typeof (parsed as { identity?: unknown }).identity === 'string') {
          const rawId = (parsed as { identity: string }).identity.trim()
          if (rawId && rawId.length <= 128 && !CONTROL_CHAR_RE.test(rawId)) identity = rawId
        }
      } catch {
        // Let localVerifyProof return INVALID_JSON
      }
      let manifest: Record<string, unknown> | null = null
      if (identity) {
        try {
          manifest = await this.proof.manifest(identity)
        } catch (err) {
          if (!(err instanceof VirviApiError && err.status === 404)) throw err
        }
      }
      const result = await localVerifyProof(proof, {
        ...(options as TOptions),
        ...(manifest ? { manifest } : {}),
      })
      return { manifest, result }
    },
    transparencyCheckpoint: (): Promise<{
      origin: string
      algorithm: string
      treeSize: number
      rootHash: string
      latestOccurredAt: string | null
      issuedAt: string
    }> => this.request('GET', '/api/v1/proof/transparency/checkpoint'),
    transparencyInclusion: (eventId: string): Promise<{
      origin: string
      entry: Record<string, unknown>
      proof: Record<string, unknown>
    }> => this.request('GET', `/api/v1/proof/transparency/inclusion/${enc(eventId)}`),
    transparencyConsistency: (firstSize: number, secondSize?: number): Promise<{
      origin: string
      proof: Record<string, unknown>
    }> =>
      this.request(
        'GET',
        `/api/v1/proof/transparency/consistency?first=${enc(String(firstSize))}${secondSize !== undefined ? `&second=${enc(String(secondSize))}` : ''}`,
      ),
    delegationStatus: (delegationId: string): Promise<{
      delegationId: string
      identityUrn: string
      identityHandle: string
      delegateLabel: string
      delegateAlgorithm: string
      delegateKeyFingerprint: string
      scopes: string[]
      audience: string
      grantHash: string
      status: 'active' | 'revoked' | 'expired'
      revoked: boolean
      revokedAt: string | null
      notBefore: string
      expiresAt: string
    }> => this.request('GET', `/api/v1/proof/delegations/${enc(delegationId)}/status`),
    verifyDelegatedStatement: (params: {
      statement: Record<string, unknown>
      expectedIssuerIdentity?: string
      expectedAudience?: string
      expectedScope?: string
    }): Promise<Record<string, unknown>> =>
      this.request('POST', '/api/v1/proof/delegations/verify', params),
    attestationStatus: (attestationId: string): Promise<{
      attestationId: string
      attesterIdentity: string
      attesterHandle: string
      subjectIdentity: string
      subjectGenesisFingerprint: string
      category: string
      attestationHash: string
      isReputationScore: false
      status: 'active' | 'revoked' | 'expired'
      revoked: boolean
      revokedAt: string | null
      issuedAt: string
      expiresAt: string | null
    }> => this.request('GET', `/api/v1/proof/attestations/${enc(attestationId)}/status`),
    profileAttestations: (handleOrUrn: string): Promise<{
      subjectIdentity: string
      subjectHandle: string
      subjectGenesisFingerprint: string
      isReputationScore: false
      attestations: Array<Record<string, unknown>>
    }> => this.request('GET', `/api/v1/proof/profiles/${enc(handleOrUrn)}/attestations`),
    verifyPeerAttestation: (params: {
      attestation: Record<string, unknown>
      expectedAttesterIdentity?: string
      expectedSubjectIdentity?: string
      expectedCategory?: string
      expectedContentSha256?: string
    }): Promise<Record<string, unknown>> =>
      this.request('POST', '/api/v1/proof/attestations/verify', params),
    orgAuthStatus: (authorizationId: string): Promise<{
      authorizationId: string
      orgIdentity: string
      orgHandle: string
      memberIdentity: string
      role: string
      scopes: string[]
      status: 'active' | 'revoked' | 'expired'
      revoked: boolean
      revokedAt: string | null
    }> => this.request('GET', `/api/v1/proof/org/authorizations/${enc(authorizationId)}/status`),
    orgAuditTrail: (handleOrUrn: string): Promise<{
      orgIdentity: string
      orgHandle: string
      verification: Record<string, unknown>
      events: Array<Record<string, unknown>>
    }> => this.request('GET', `/api/v1/proof/profiles/${enc(handleOrUrn)}/org-audit`),
    verifyOrgStatement: (params: {
      statement: Record<string, unknown>
      expectedOrgIdentity?: string
      expectedRole?: string
      expectedScope?: string
      expectedAudience?: string
      expectedContentSha256?: string
    }): Promise<Record<string, unknown>> =>
      this.request('POST', '/api/v1/proof/org/verify', params),
  }
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** Computes a lowercase 64-char hex SHA-256 digest of text or bytes using Web Crypto (for content-authenticity proofs). */
export async function sha256Hex(data: string | Uint8Array | ArrayBuffer): Promise<string> {
  let buf: ArrayBuffer
  if (typeof data === 'string') {
    const encoded = new TextEncoder().encode(data)
    buf = new ArrayBuffer(encoded.byteLength)
    new Uint8Array(buf).set(encoded)
  } else if (data instanceof ArrayBuffer) {
    buf = data
  } else {
    buf = new ArrayBuffer(data.byteLength)
    new Uint8Array(buf).set(data)
  }
  return hex(await crypto.subtle.digest('SHA-256', buf))
}

/** Same length and every byte equal, without stopping early. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Checks a webhook request: `rawBody` exactly as received, its `Virvi-Signature` header and the webhook's secret.
 * Returns the parsed payload, or null when the signature is wrong or older than `toleranceSeconds` (5 minutes).
 */
export async function verifyWebhook<T = Record<string, unknown>>(
  rawBody: string, signatureHeader: string | null | undefined, secret: string, opts: { toleranceSeconds?: number; now?: Date } = {},
): Promise<WebhookPayload<T> | null> {
  if (typeof rawBody !== 'string' || typeof signatureHeader !== 'string' || !signatureHeader || signatureHeader.length > 4096 || typeof secret !== 'string' || !secret) {
    return null
  }
  const parts: Record<string, string> = Object.create(null)
  for (const segment of signatureHeader.split(',')) {
    const i = segment.indexOf('=')
    if (i <= 0) continue
    const k = segment.slice(0, i).trim()
    if (!k || k in parts) return null
    parts[k] = segment.slice(i + 1).trim()
  }
  if (!parts.t || !/^\d+$/.test(parts.t) || !parts.v1 || !/^[0-9a-f]{64}$/.test(parts.v1)) return null
  const t = Number(parts.t)
  const now = (opts.now ?? new Date()).getTime() / 1000
  const tolerance = opts.toleranceSeconds ?? 300
  if (!Number.isFinite(t) || !Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0) return null
  if (Math.abs(now - t) > tolerance) return null
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const expected = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${parts.t}.${rawBody}`)))
  if (!sameText(expected, parts.v1)) return null
  try { return JSON.parse(rawBody) as WebhookPayload<T> } catch { return null }
}
