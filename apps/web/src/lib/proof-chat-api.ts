'use client'

import {
  computeChatMessageContentHash,
  computeChatPrekeyBundleHash,
  verifyChatMessageProof,
  verifyChatPrekeyBundleBinding,
  type ChatAttachmentHash,
  type ChatDevicePrekeyBundle,
  type PublicKeyManifestV1,
  type VirviProofArtifact,
} from '@virvixr/proof-verify'
import { API_URL } from './config'
import { generateQuickProof } from './proof'
import {
  acceptHybridPqSession,
  decryptSenderCopy,
  generateLocalChatDevice,
  initiateHybridPqSession,
  ratchetDecryptMessage,
  ratchetEncryptMessage,
  unwrapChatDeviceKeysWithPassphrase,
  wrapChatDeviceKeysWithPassphrase,
  type ChatEncryptedEnvelope,
  type ChatEncryptedKeyVault,
  type ChatMessagePlaintext,
  type ChatSenderCopyEnvelope,
  type LocalChatDeviceKeys,
} from './proof-chat-crypto'
import {
  loadCachedDecryptedMessages,
  loadLocalChatDeviceKeys,
  loadRatchetSession,
  saveCachedDecryptedMessage,
  saveLocalChatDeviceKeys,
  saveRatchetSession,
  type CachedDecryptedMessage,
} from './proof-chat-storage'

export type ProofChatContactPolicy = 'requests' | 'anyone' | 'attested_only'

export interface ChatOverviewDevice {
  id: string
  label: string
  x25519IdentityKey: string
  mlKem768PublicKey: string
  hasEncryptedKeyVault: boolean
  encryptedKeyVault: ChatEncryptedKeyVault | null
  remainingOneTimePrekeys: number
  createdAt: string
}

export interface ChatOverviewIdentity {
  id: string
  urn: string
  handle: string
  displayName: string
  avatarUrl: string | null
  genesisFingerprint: string
  shortGenesisFingerprint: string
  contactPolicy: ProofChatContactPolicy
  devices: ChatOverviewDevice[]
  pendingRequestsCount: number
}

export interface ChatDirectoryEntry {
  id: string
  urn: string
  handle: string
  displayName: string
  avatarUrl: string | null
  shortGenesisFingerprint: string
  hasChatDevice: boolean
  contactPolicy: ProofChatContactPolicy
  verifiedBindings: Array<{ kind: string; displayLabel: string }>
}

export interface ChatConversationSummary {
  id: string
  status: 'pending' | 'accepted' | 'declined' | 'blocked'
  initiatedByMe: boolean
  isIncomingRequest: boolean
  blockedByMe: boolean
  lastMessageAt: string | null
  createdAt: string
  messageCount: number
  proofSignedCount: number
  peer: {
    id: string
    urn: string
    handle: string
    displayName: string
    avatarUrl: string | null
    shortGenesisFingerprint: string
    hasChatDevice: boolean
    activeDeviceId: string | null
  } | null
}

export interface ServerChatMessage {
  id: string
  conversationId: string
  senderIdentityId: string
  senderDeviceId: string
  recipientDeviceId: string
  messageKind: 'message' | 'proof_challenge' | 'proof_response'
  hasProofSignature: boolean
  envelopeJson: ChatEncryptedEnvelope
  senderCopyJson: ChatSenderCopyEnvelope | null
  deliveredAt: string | null
  readAt: string | null
  createdAt: string
}

export interface PeerChatBundleResponse {
  peer: {
    id: string
    urn: string
    handle: string
    displayName: string
    avatarUrl: string | null
    genesisFingerprint: string
    shortGenesisFingerprint: string
    contactPolicy: ProofChatContactPolicy
    verifiedBindings: Array<{ kind: string; displayLabel: string }>
  }
  manifest: PublicKeyManifestV1 | null
  device: {
    id: string
    label: string
    bundle: ChatDevicePrekeyBundle
    bundleProof: VirviProofArtifact
    oneTimePrekey: { keyId: number; publicKey: string } | null
    createdAt: string
  } | null
  recentCredentialNotice: {
    label: string
    category: string
    reason: string | null
    revokedAt: string | null
  } | null
}

export type ChatStreamEvent =
  | { type: 'connected'; identityId: string; timestamp: string }
  | { type: 'message_created'; conversationId: string; message: ServerChatMessage }
  | { type: 'conversation_updated'; conversationId: string; status: string; updatedAt: string }
  | { type: 'device_changed'; identityId: string; deviceId: string; action: 'registered' | 'revoked' }

async function chatFetch<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { message: text }
  }
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `Request failed (${res.status})`)
  }
  return data as T
}

export function fetchChatOverview(token: string) {
  return chatFetch<{ identities: ChatOverviewIdentity[] }>(token, '/api/proof/chat/me')
}

export function updateChatContactPolicy(token: string, identityId: string, contactPolicy: ProofChatContactPolicy) {
  return chatFetch<{ identityId: string; contactPolicy: ProofChatContactPolicy }>(
    token,
    `/api/proof/chat/identities/${encodeURIComponent(identityId)}/settings`,
    { method: 'PUT', body: JSON.stringify({ contactPolicy }) },
  )
}

export function searchChatDirectory(token: string, q: string, excludeIdentityId?: string) {
  const params = new URLSearchParams({ q })
  if (excludeIdentityId) params.set('excludeIdentityId', excludeIdentityId)
  return chatFetch<{ results: ChatDirectoryEntry[] }>(token, `/api/proof/chat/directory/search?${params.toString()}`)
}

export function fetchPeerChatBundle(token: string, peer: string, opts: { peek?: boolean } = {}) {
  const qs = opts.peek ? '?peek=1' : ''
  return chatFetch<PeerChatBundleResponse>(token, `/api/proof/chat/peers/${encodeURIComponent(peer)}/bundle${qs}`)
}

export function listChatConversations(token: string, identityId: string) {
  return chatFetch<{ conversations: ChatConversationSummary[] }>(
    token,
    `/api/proof/chat/conversations?identityId=${encodeURIComponent(identityId)}`,
  )
}

export function openChatConversation(token: string, identityId: string, peer: string) {
  return chatFetch<{
    conversation: { id: string; status: string; initiatedByMe: boolean; isIncomingRequest: boolean }
    created: boolean
  }>(token, '/api/proof/chat/conversations', {
    method: 'POST',
    body: JSON.stringify({ identityId, peer }),
  })
}

export function respondChatConversation(
  token: string,
  identityId: string,
  conversationId: string,
  action: 'accept' | 'decline' | 'block' | 'unblock',
) {
  return chatFetch<{ conversation: { id: string; status: string; blockedByMe: boolean } }>(
    token,
    `/api/proof/chat/conversations/${encodeURIComponent(conversationId)}/respond`,
    { method: 'POST', body: JSON.stringify({ identityId, action }) },
  )
}

export function listChatMessages(token: string, identityId: string, conversationId: string, limit = 80) {
  return chatFetch<{ messages: ServerChatMessage[] }>(
    token,
    `/api/proof/chat/conversations/${encodeURIComponent(conversationId)}/messages?identityId=${encodeURIComponent(identityId)}&limit=${limit}`,
  )
}

export function uploadChatDeviceVault(
  token: string,
  identityId: string,
  deviceId: string,
  encryptedKeyVault: ChatEncryptedKeyVault | null,
) {
  return chatFetch<{ deviceId: string; hasEncryptedKeyVault: boolean }>(
    token,
    `/api/proof/chat/identities/${encodeURIComponent(identityId)}/devices/${encodeURIComponent(deviceId)}/vault`,
    { method: 'PUT', body: JSON.stringify({ encryptedKeyVault }) },
  )
}

export function revokeChatDeviceApi(token: string, identityId: string, deviceId: string) {
  return chatFetch<{ deviceId: string; revokedAt: string }>(
    token,
    `/api/proof/chat/identities/${encodeURIComponent(identityId)}/devices/${encodeURIComponent(deviceId)}`,
    { method: 'DELETE' },
  )
}

/**
 * Generates a fresh Hybrid Post-Quantum (X25519 + ML-KEM-768) chat device on this browser,
 * authorizes the public prekey bundle with 1 biometric Virvi Proof tap, optionally wraps a
 * zero-knowledge passphrase backup vault, uploads the public bundle + 20 one-time prekeys,
 * and saves the private keys locally in IndexedDB.
 */
export async function setupEncryptedChatDevice(params: {
  token: string
  identity: ChatOverviewIdentity
  deviceLabel: string
  backupPassphrase?: string
}): Promise<{ localKeys: LocalChatDeviceKeys; hasVault: boolean }> {
  const generated = await generateLocalChatDevice({
    identityId: params.identity.id,
    identityUrn: params.identity.urn,
    genesisFingerprint: params.identity.genesisFingerprint,
    deviceLabel: params.deviceLabel,
    oneTimePrekeyCount: 20,
  })

  const bundleHash = await computeChatPrekeyBundleHash(generated.publicBundle)
  const signed = await generateQuickProof(params.token, {
    identityId: params.identity.id,
    platform: 'Virvi Proof Chat',
    description: `Authorize encrypted chat device ${generated.publicBundle.deviceLabel}`,
    contentSha256: bundleHash,
    version: 1,
  })

  let encryptedKeyVault: ChatEncryptedKeyVault | null = null
  if (params.backupPassphrase && params.backupPassphrase.trim().length >= 10) {
    encryptedKeyVault = await wrapChatDeviceKeysWithPassphrase({
      keys: generated.localKeys,
      passphrase: params.backupPassphrase.trim(),
    })
  }

  await chatFetch(params.token, `/api/proof/chat/identities/${encodeURIComponent(params.identity.id)}/devices`, {
    method: 'POST',
    body: JSON.stringify({
      bundle: generated.publicBundle,
      bundleProof: signed.proof,
      oneTimePrekeys: generated.publicOneTimePrekeys,
      encryptedKeyVault,
    }),
  })

  await saveLocalChatDeviceKeys(generated.localKeys)
  return { localKeys: generated.localKeys, hasVault: Boolean(encryptedKeyVault) }
}

/** Unlocks a saved zero-knowledge encrypted chat key backup vault on this browser and stores keys in IndexedDB. */
export async function unlockChatVaultOnThisBrowser(params: {
  identityId: string
  vault: ChatEncryptedKeyVault
  passphrase: string
}): Promise<LocalChatDeviceKeys> {
  const keys = await unwrapChatDeviceKeysWithPassphrase({
    vault: params.vault,
    passphrase: params.passphrase,
  })
  if (keys.identityId !== params.identityId) {
    throw new Error('Decrypted backup vault does not belong to this Virvi Proof identity')
  }
  await saveLocalChatDeviceKeys(keys)
  return keys
}

export interface DecryptedThreadMessage {
  id: string
  conversationId: string
  senderIdentityId: string
  createdAt: string
  decryptionError?: string
  plaintext?: ChatMessagePlaintext
  proofStatus?: CachedDecryptedMessage['proofStatus']
}

/**
 * Encrypts and sends a message (standard deniable E2EE, Proof-signed message, or in-thread Live Proof card).
 * Automatically verifies the peer's Virvi Proof signed prekey bundle against their `PublicKeyManifestV1` before
 * establishing a Hybrid Post-Quantum (X25519 + ML-KEM-768) Double Ratchet session!
 */
export async function encryptAndSendChatMessage(params: {
  token: string
  myIdentity: ChatOverviewIdentity
  conversationId: string
  peerHandle: string
  peerIdentityUrn: string
  kind: 'message' | 'proof_challenge' | 'proof_response'
  body: string
  attachmentHashes?: ChatAttachmentHash[]
  signWithVirviProof?: boolean
  proofSigningMode?: 'v1' | 'v2_hybrid' | 'v2_pq'
  pqPassphrase?: string
  liveChallenge?: ChatMessagePlaintext['liveChallenge']
  existingProofArtifact?: VirviProofArtifact
  inReplyToChallengeCode?: string
}): Promise<DecryptedThreadMessage> {
  const myKeys = await loadLocalChatDeviceKeys(params.myIdentity.id)
  if (!myKeys) {
    throw new Error('Encrypted chat keys are not unlocked on this browser yet')
  }

  let session = await loadRatchetSession(params.myIdentity.id, params.conversationId)

  // Always verify peer's active device bundle if we don't have a ratchet session yet
  if (!session) {
    const peerData = await fetchPeerChatBundle(params.token, params.peerHandle)
    if (!peerData.device || !peerData.manifest) {
      throw new Error(`@${params.peerHandle} hasn't enabled Encrypted Chat yet — ask them to open /proof/chat/ once`)
    }
    const bundleCheck = await verifyChatPrekeyBundleBinding(
      peerData.device.bundle,
      peerData.device.bundleProof,
      peerData.manifest,
    )
    if (!bundleCheck.valid) {
      throw new Error(`Refusing to encrypt: peer prekey verification failed (${bundleCheck.error})`)
    }
    session = await initiateHybridPqSession({
      conversationId: params.conversationId,
      myKeys,
      peerBundle: peerData.device.bundle,
      peerOneTimePrekey: peerData.device.oneTimePrekey,
    })
  }

  const messageId = globalThis.crypto.randomUUID()
  const sentAt = new Date().toISOString()

  let proofArtifact: VirviProofArtifact | undefined = params.existingProofArtifact
  if (params.signWithVirviProof && !proofArtifact) {
    const contentSha256 = await computeChatMessageContentHash({
      version: 1,
      conversationId: params.conversationId,
      messageId,
      senderIdentityUrn: params.myIdentity.urn,
      recipientIdentityUrn: params.peerIdentityUrn,
      sentAt,
      body: params.body,
      attachmentHashes: params.attachmentHashes,
    })
    const signingMode = params.proofSigningMode ?? 'v1'
    const signed = await generateQuickProof(params.token, {
      identityId: params.myIdentity.id,
      recipient: `@${params.peerHandle}`,
      platform: 'Virvi Proof Chat',
      description: 'Signed encrypted chat message',
      contentSha256,
      ...(signingMode === 'v1'
        ? { version: 1 as const }
        : { version: 2 as const, signatureType: signingMode === 'v2_pq' ? ('pq' as const) : ('hybrid' as const) }),
      pqPassphrase: params.pqPassphrase,
    })
    proofArtifact = signed.proof
  }

  const plaintext: ChatMessagePlaintext = {
    v: 1,
    conversationId: params.conversationId,
    messageId,
    senderIdentityUrn: params.myIdentity.urn,
    recipientIdentityUrn: params.peerIdentityUrn,
    sentAt,
    kind: params.kind,
    body: params.body,
    ...(params.attachmentHashes && params.attachmentHashes.length > 0
      ? { attachmentHashes: params.attachmentHashes }
      : {}),
    ...(proofArtifact ? { proofArtifact } : {}),
    ...(params.liveChallenge ? { liveChallenge: params.liveChallenge } : {}),
    ...(params.inReplyToChallengeCode ? { inReplyToChallengeCode: params.inReplyToChallengeCode } : {}),
  }

  const { envelope, senderCopy, nextSession } = await ratchetEncryptMessage({
    session,
    myKeys,
    plaintext,
  })

  const sent = await chatFetch<{ message: ServerChatMessage }>(
    params.token,
    `/api/proof/chat/conversations/${encodeURIComponent(params.conversationId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify({
        identityId: params.myIdentity.id,
        messageId,
        senderDeviceId: myKeys.deviceId,
        recipientDeviceId: session.peerDeviceId,
        messageKind: params.kind,
        hasProofSignature: Boolean(proofArtifact),
        envelopeJson: envelope,
        senderCopyJson: senderCopy,
      }),
    },
  )

  await saveRatchetSession(params.myIdentity.id, nextSession)

  const cached: CachedDecryptedMessage = {
    cacheKey: `${params.myIdentity.id}:${messageId}`,
    identityId: params.myIdentity.id,
    conversationId: params.conversationId,
    messageId,
    senderIdentityId: params.myIdentity.id,
    createdAt: sent.message.createdAt,
    plaintext,
    proofStatus: proofArtifact
      ? {
          valid: true,
          error: null,
          securityLevel: proofArtifact.version === 2 ? (proofArtifact.signatureType === 'hybrid' ? 'hybrid_pq' : 'pq_only') : 'classical',
          headline: 'Signed by you with Virvi Proof',
        }
      : null,
  }
  await saveCachedDecryptedMessage(cached)

  return {
    id: messageId,
    conversationId: params.conversationId,
    senderIdentityId: params.myIdentity.id,
    createdAt: sent.message.createdAt,
    plaintext,
    proofStatus: cached.proofStatus,
  }
}

/**
 * Decrypts a batch of opaque server envelopes locally (using IndexedDB cache + Double Ratchet + sender self-copies)
 * and cryptographically verifies any inline Virvi Proof signatures against the peer's `PublicKeyManifestV1`.
 */
export async function decryptThreadMessages(params: {
  myIdentityId: string
  conversationId: string
  peerIdentityUrn: string
  peerManifest: PublicKeyManifestV1 | null
  myManifest: PublicKeyManifestV1 | null
  serverMessages: ServerChatMessage[]
}): Promise<DecryptedThreadMessage[]> {
  const myKeys = await loadLocalChatDeviceKeys(params.myIdentityId)
  const cachedMap = await loadCachedDecryptedMessages(params.myIdentityId, params.conversationId)
  let session = await loadRatchetSession(params.myIdentityId, params.conversationId)
  let keysDirty = false
  let sessionDirty = false

  const results: DecryptedThreadMessage[] = []

  for (const msg of params.serverMessages) {
    const existing = cachedMap.get(msg.id)
    if (existing) {
      results.push({
        id: msg.id,
        conversationId: msg.conversationId,
        senderIdentityId: msg.senderIdentityId,
        createdAt: msg.createdAt,
        plaintext: existing.plaintext,
        proofStatus: existing.proofStatus,
      })
      continue
    }

    if (!myKeys) {
      results.push({
        id: msg.id,
        conversationId: msg.conversationId,
        senderIdentityId: msg.senderIdentityId,
        createdAt: msg.createdAt,
        decryptionError: 'Unlock your chat keys to decrypt this message',
      })
      continue
    }

    try {
      let plaintext: ChatMessagePlaintext

      if (msg.senderIdentityId === params.myIdentityId) {
        if (!msg.senderCopyJson) {
          throw new Error('Sent from another device without a local copy')
        }
        plaintext = await decryptSenderCopy({
          myKeys,
          conversationId: msg.conversationId,
          messageId: msg.id,
          senderCopy: msg.senderCopyJson,
        })
      } else {
        const init = msg.envelopeJson?.header?.init
        if (init && (!session || session.peerDeviceId !== init.senderDeviceId)) {
          const accepted = await acceptHybridPqSession({
            conversationId: msg.conversationId,
            peerIdentityUrn: params.peerIdentityUrn,
            myKeys,
            init,
          })
          session = accepted.session
          sessionDirty = true
          if (accepted.consumedOneTimePrekeyId !== undefined) {
            delete myKeys.oneTimePrekeys[accepted.consumedOneTimePrekeyId]
            keysDirty = true
          }
        }
        if (!session) {
          throw new Error('No encryption session available for this message')
        }
        const dec = await ratchetDecryptMessage({
          session,
          myDeviceId: myKeys.deviceId,
          senderDeviceId: msg.senderDeviceId,
          conversationId: msg.conversationId,
          messageId: msg.id,
          envelope: msg.envelopeJson,
        })
        plaintext = dec.plaintext
        session = dec.nextSession
        sessionDirty = true
      }

      // Verify embedded Virvi Proof signature offline if present
      let proofStatus: CachedDecryptedMessage['proofStatus'] = null
      if (plaintext.proofArtifact) {
        const manifest = msg.senderIdentityId === params.myIdentityId ? params.myManifest : params.peerManifest
        if (manifest) {
          if (plaintext.kind === 'proof_response') {
            // Live challenge response proofs verify against the sender's manifest directly
            const { verifyProof } = await import('@virvixr/proof-verify')
            const vRes = await verifyProof(plaintext.proofArtifact, {
              manifest,
              expectedIdentity: plaintext.senderIdentityUrn,
            })
            const ok =
              vRes.cryptographicallyValid &&
              (vRes.overallStatus === 'valid' || vRes.overallStatus === 'valid_expired')
            proofStatus = {
              valid: ok,
              error: ok ? null : (vRes.errorMessage ?? vRes.headline),
              securityLevel: vRes.securityLevel ?? null,
              headline: vRes.headline,
              verification: vRes,
            }
          } else {
            const vRes = await verifyChatMessageProof(
              {
                version: 1,
                conversationId: plaintext.conversationId,
                messageId: plaintext.messageId,
                senderIdentityUrn: plaintext.senderIdentityUrn,
                recipientIdentityUrn: plaintext.recipientIdentityUrn,
                sentAt: plaintext.sentAt,
                body: plaintext.body,
                attachmentHashes: plaintext.attachmentHashes,
              },
              plaintext.proofArtifact,
              manifest,
            )
            proofStatus = {
              valid: vRes.valid,
              error: vRes.error,
              securityLevel: vRes.proofVerification?.securityLevel ?? null,
              headline: vRes.proofVerification?.headline ?? null,
              verification: vRes.proofVerification,
            }
          }
        } else {
          proofStatus = { valid: false, error: 'Sender manifest unavailable for offline proof verification' }
        }
      }

      const cached: CachedDecryptedMessage = {
        cacheKey: `${params.myIdentityId}:${msg.id}`,
        identityId: params.myIdentityId,
        conversationId: msg.conversationId,
        messageId: msg.id,
        senderIdentityId: msg.senderIdentityId,
        createdAt: msg.createdAt,
        plaintext,
        proofStatus,
      }
      await saveCachedDecryptedMessage(cached)
      cachedMap.set(msg.id, cached)

      results.push({
        id: msg.id,
        conversationId: msg.conversationId,
        senderIdentityId: msg.senderIdentityId,
        createdAt: msg.createdAt,
        plaintext,
        proofStatus,
      })
    } catch (err) {
      results.push({
        id: msg.id,
        conversationId: msg.conversationId,
        senderIdentityId: msg.senderIdentityId,
        createdAt: msg.createdAt,
        decryptionError: err instanceof Error ? err.message : 'Unable to decrypt message on this device',
      })
    }
  }

  if (keysDirty && myKeys) await saveLocalChatDeviceKeys(myKeys)
  if (sessionDirty && session) await saveRatchetSession(params.myIdentityId, session)

  return results
}

/** Subscribes to the authenticated real-time SSE stream for encrypted chat events with automatic reconnect. */
export function subscribeToChatStream(params: {
  token: string
  identityId: string
  onEvent: (ev: ChatStreamEvent) => void
  onStatus?: (connected: boolean) => void
}): () => void {
  let stopped = false
  let controller: AbortController | null = null
  let retryMs = 1000

  const connect = async () => {
    while (!stopped) {
      controller = new AbortController()
      try {
        const res = await fetch(
          `${API_URL}/api/proof/chat/stream?identityId=${encodeURIComponent(params.identityId)}`,
          {
            headers: {
              Accept: 'text/event-stream',
              Authorization: `Bearer ${params.token}`,
            },
            signal: controller.signal,
          },
        )
        if (!res.ok || !res.body) {
          throw new Error(`Stream error (${res.status})`)
        }
        params.onStatus?.(true)
        retryMs = 1000

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        while (!stopped) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const frames = buffer.split('\n\n')
          buffer = frames.pop() ?? ''
          for (const frame of frames) {
            for (const line of frame.split('\n')) {
              if (!line.startsWith('data: ')) continue
              try {
                const parsed = JSON.parse(line.slice(6)) as ChatStreamEvent
                params.onEvent(parsed)
              } catch {
                // ignore malformed frame
              }
            }
          }
        }
      } catch {
        // reconnect with bounded backoff
      }
      params.onStatus?.(false)
      if (stopped) break
      await new Promise((r) => setTimeout(r, retryMs))
      retryMs = Math.min(15_000, retryMs * 2)
    }
  }

  void connect()

  return () => {
    stopped = true
    controller?.abort()
  }
}
