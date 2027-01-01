'use client'

import { x25519 } from '@noble/curves/ed25519'
import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  generateMlKem768KeyPair,
  mlKem768Decapsulate,
  mlKem768Encapsulate,
  utf8Decode,
  utf8Encode,
  type ChatAttachmentHash,
  type ChatDevicePrekeyBundle,
  type VirviProofArtifact,
} from '@virvixr/proof-verify'

/**
 * Virvi Proof Hybrid Post-Quantum E2EE Chat Engine (LIV-358)
 *
 * - Key agreement: Hybrid PQXDH (X25519 3-DH/4-DH + FIPS 203 ML-KEM-768 KEM)
 * - Session ratchet: Double Ratchet (X25519 DH ratchet + HKDF-SHA-384 chain ratchet)
 * - Message cipher: AES-256-GCM with canonical header AAD
 * - Self-copy encryption: AES-256-GCM under the device's local history key (never readable by server)
 * - Zero-knowledge key backup vault: AES-256-GCM wrapped by WebAuthn PRF or PBKDF2-SHA-384 passphrase
 */

const PQXDH_INFO = 'virvi-proof:chat:pqxdh:v1'
const ROOT_KDF_INFO = 'virvi-proof:chat:root-ratchet:v1'
const CHAIN_MSG_INFO = 'virvi-proof:chat:chain-msg:v1'
const CHAIN_NEXT_INFO = 'virvi-proof:chat:chain-next:v1'
const HISTORY_KEY_INFO = 'virvi-proof:chat:history-key:v1'
const VAULT_PRF_INFO = 'virvi-proof:chat:vault-prf:v1'
const MAX_SKIPPED_KEYS = 100

export interface LocalOneTimePrekey {
  keyId: number
  publicKey: string
  privateKey: string
}

export interface LocalChatDeviceKeys {
  version: 1
  identityId: string
  identityUrn: string
  genesisFingerprint: string
  deviceId: string
  deviceLabel: string
  x25519IdentityPriv: string
  x25519IdentityPub: string
  x25519SignedPrekeyPriv: string
  x25519SignedPrekeyPub: string
  x25519SignedPrekeyId: number
  mlKem768SecretKey: string
  mlKem768PublicKey: string
  mlKem768PrekeyId: number
  /** 32-byte symmetric key for encrypting sender self-copies of sent messages (never sent in plaintext to server). */
  historyKey: string
  oneTimePrekeys: Record<number, LocalOneTimePrekey>
  createdAt: string
}

export interface ChatEncryptedKeyVault {
  version: 1
  kdf: 'webauthn-prf-hkdf-sha384' | 'pbkdf2-sha384'
  cipher: 'aes-256-gcm'
  salt: string
  iv: string
  ciphertext: string
  wrappingCredentialId?: string
  iterations?: number
}

export interface ChatInitHeader {
  senderDeviceId: string
  senderX25519IdentityKey: string
  ephemeralX25519Key: string
  mlKem768CipherText: string
  recipientSignedPrekeyId: number
  recipientMlKem768PrekeyId: number
  recipientOneTimePrekeyId?: number
}

export interface ChatRatchetHeader {
  v: 1
  dhPub: string
  pn: number
  n: number
  init?: ChatInitHeader
}

export interface ChatEncryptedEnvelope {
  v: 1
  alg: 'pqxdh-x25519-mlkem768-dr-aes256gcm'
  header: ChatRatchetHeader
  iv: string
  ciphertext: string
}

export interface ChatSenderCopyEnvelope {
  v: 1
  alg: 'aes-256-gcm-self'
  deviceId: string
  iv: string
  ciphertext: string
}

export interface ChatMessagePlaintext {
  v: 1
  conversationId: string
  messageId: string
  senderIdentityUrn: string
  recipientIdentityUrn: string
  sentAt: string
  kind: 'message' | 'proof_challenge' | 'proof_response'
  body: string
  attachmentHashes?: ChatAttachmentHash[]
  /** Present when the sender opted to sign this message with Virvi Proof. */
  proofArtifact?: VirviProofArtifact
  /** Present on in-thread `proof_challenge` cards. */
  liveChallenge?: {
    challengeCode: string
    prompt: string
    requirePostQuantum: boolean
    expiresAt: string
  }
  /** Present on `proof_response` messages answering an in-thread Live Proof challenge. */
  inReplyToChallengeCode?: string
}

export interface DoubleRatchetSession {
  version: 1
  conversationId: string
  peerIdentityUrn: string
  peerDeviceId: string
  peerX25519IdentityKey: string
  rootKey: string
  sendingChainKey: string | null
  receivingChainKey: string | null
  dhSelfPriv: string
  dhSelfPub: string
  dhPeerPub: string | null
  ns: number
  nr: number
  pn: number
  /** Map of `${dhPub}:${n}` -> base64url 32-byte message key for out-of-order messages. */
  skippedKeys: Record<string, string>
  /** Pending PQXDH init header attached to the initial outgoing flight until peer replies. */
  pendingInit?: ChatInitHeader
  updatedAt: string
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  globalThis.crypto.getRandomValues(out)
  return out
}

async function hkdfSha384(ikm: Uint8Array, salt: Uint8Array, info: string, lengthBytes: number): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey('raw', toArrayBuffer(ikm), 'HKDF', false, ['deriveBits'])
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-384',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(utf8Encode(info)),
    },
    key,
    lengthBytes * 8,
  )
  return new Uint8Array(bits)
}

async function aesGcmEncrypt(
  keyBytes: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
  ivOverride?: Uint8Array,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const iv = ivOverride ?? randomBytes(12)
  const key = await globalThis.crypto.subtle.importKey('raw', toArrayBuffer(keyBytes), { name: 'AES-GCM' }, false, ['encrypt'])
  const ct = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      ...(aad ? { additionalData: toArrayBuffer(aad) } : {}),
    },
    key,
    toArrayBuffer(plaintext),
  )
  return { iv, ciphertext: new Uint8Array(ct) }
}

async function aesGcmDecrypt(
  keyBytes: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey('raw', toArrayBuffer(keyBytes), { name: 'AES-GCM' }, false, ['decrypt'])
  const pt = await globalThis.crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      ...(aad ? { additionalData: toArrayBuffer(aad) } : {}),
    },
    key,
    toArrayBuffer(ciphertext),
  )
  return new Uint8Array(pt)
}

async function kdfRoot(rootKey: Uint8Array, dhOut: Uint8Array): Promise<{ nextRootKey: Uint8Array; chainKey: Uint8Array }> {
  const derived = await hkdfSha384(dhOut, rootKey, ROOT_KDF_INFO, 64)
  return {
    nextRootKey: derived.slice(0, 32),
    chainKey: derived.slice(32, 64),
  }
}

async function kdfChain(chainKey: Uint8Array): Promise<{ messageKey: Uint8Array; nextChainKey: Uint8Array }> {
  const zeroSalt = new Uint8Array(48)
  const [messageKey, nextChainKey] = await Promise.all([
    hkdfSha384(chainKey, zeroSalt, CHAIN_MSG_INFO, 32),
    hkdfSha384(chainKey, zeroSalt, CHAIN_NEXT_INFO, 32),
  ])
  return { messageKey, nextChainKey }
}

function buildEnvelopeAad(
  conversationId: string,
  messageId: string,
  senderDeviceId: string,
  recipientDeviceId: string,
  header: ChatRatchetHeader,
): Uint8Array {
  return utf8Encode(
    canonicalJson({
      conversationId,
      messageId,
      senderDeviceId,
      recipientDeviceId,
      header,
    }),
  )
}

/** Generates a fresh local hybrid PQ chat device keyset + public prekey bundle + batch of X25519 one-time prekeys. */
export async function generateLocalChatDevice(params: {
  identityId: string
  identityUrn: string
  genesisFingerprint: string
  deviceLabel: string
  oneTimePrekeyCount?: number
  now?: Date
}): Promise<{
  localKeys: LocalChatDeviceKeys
  publicBundle: ChatDevicePrekeyBundle
  publicOneTimePrekeys: Array<{ keyId: number; publicKey: string }>
}> {
  const now = params.now ?? new Date()
  const deviceId = globalThis.crypto.randomUUID()
  const ikPriv = x25519.utils.randomPrivateKey()
  const ikPub = x25519.getPublicKey(ikPriv)
  const spkPriv = x25519.utils.randomPrivateKey()
  const spkPub = x25519.getPublicKey(spkPriv)
  const kem = generateMlKem768KeyPair()
  const historyKey = await hkdfSha384(ikPriv, randomBytes(32), HISTORY_KEY_INFO, 32)

  const opkCount = Math.max(1, Math.min(50, params.oneTimePrekeyCount ?? 20))
  const oneTimePrekeys: Record<number, LocalOneTimePrekey> = {}
  const publicOneTimePrekeys: Array<{ keyId: number; publicKey: string }> = []
  for (let keyId = 1; keyId <= opkCount; keyId++) {
    const priv = x25519.utils.randomPrivateKey()
    const pub = x25519.getPublicKey(priv)
    const pubB64 = bytesToBase64Url(pub)
    oneTimePrekeys[keyId] = {
      keyId,
      publicKey: pubB64,
      privateKey: bytesToBase64Url(priv),
    }
    publicOneTimePrekeys.push({ keyId, publicKey: pubB64 })
  }

  const issuedAt = now.toISOString()
  const expiresAt = new Date(now.getTime() + 90 * 86400_000).toISOString()

  const localKeys: LocalChatDeviceKeys = {
    version: 1,
    identityId: params.identityId,
    identityUrn: params.identityUrn,
    genesisFingerprint: params.genesisFingerprint,
    deviceId,
    deviceLabel: params.deviceLabel.trim().slice(0, 80) || 'Browser Device',
    x25519IdentityPriv: bytesToBase64Url(ikPriv),
    x25519IdentityPub: bytesToBase64Url(ikPub),
    x25519SignedPrekeyPriv: bytesToBase64Url(spkPriv),
    x25519SignedPrekeyPub: bytesToBase64Url(spkPub),
    x25519SignedPrekeyId: 1,
    mlKem768SecretKey: kem.secretKeyBase64Url,
    mlKem768PublicKey: kem.publicKeyBase64Url,
    mlKem768PrekeyId: 1,
    historyKey: bytesToBase64Url(historyKey),
    oneTimePrekeys,
    createdAt: issuedAt,
  }

  const publicBundle: ChatDevicePrekeyBundle = {
    version: 1,
    identityUrn: params.identityUrn,
    genesisFingerprint: params.genesisFingerprint,
    deviceId,
    deviceLabel: localKeys.deviceLabel,
    x25519IdentityKey: localKeys.x25519IdentityPub,
    x25519SignedPrekey: localKeys.x25519SignedPrekeyPub,
    x25519SignedPrekeyId: 1,
    mlKem768PublicKey: localKeys.mlKem768PublicKey,
    mlKem768PrekeyId: 1,
    issuedAt,
    expiresAt,
  }

  return { localKeys, publicBundle, publicOneTimePrekeys }
}

/**
 * Initiates a new Hybrid Post-Quantum (PQXDH: X25519 + ML-KEM-768) Double Ratchet session as the sender (Alice).
 * Call ONLY after verifying `peerBundle` against the peer's `PublicKeyManifestV1` via `verifyChatPrekeyBundleBinding`.
 */
export async function initiateHybridPqSession(params: {
  conversationId: string
  myKeys: LocalChatDeviceKeys
  peerBundle: ChatDevicePrekeyBundle
  peerOneTimePrekey?: { keyId: number; publicKey: string } | null
}): Promise<DoubleRatchetSession> {
  const myIkPriv = base64UrlToBytes(params.myKeys.x25519IdentityPriv)
  const peerIkPub = base64UrlToBytes(params.peerBundle.x25519IdentityKey)
  const peerSpkPub = base64UrlToBytes(params.peerBundle.x25519SignedPrekey)

  const ekPriv = x25519.utils.randomPrivateKey()
  const ekPub = x25519.getPublicKey(ekPriv)

  const dh1 = x25519.getSharedSecret(myIkPriv, peerSpkPub)
  const dh2 = x25519.getSharedSecret(ekPriv, peerIkPub)
  const dh3 = x25519.getSharedSecret(ekPriv, peerSpkPub)
  const dh4 = params.peerOneTimePrekey
    ? x25519.getSharedSecret(ekPriv, base64UrlToBytes(params.peerOneTimePrekey.publicKey))
    : null

  const kemEnc = mlKem768Encapsulate(params.peerBundle.mlKem768PublicKey)

  const ikm = dh4
    ? concatBytes(dh1, dh2, dh3, dh4, kemEnc.sharedSecret)
    : concatBytes(dh1, dh2, dh3, kemEnc.sharedSecret)
  const sk = await hkdfSha384(ikm, new Uint8Array(48), `${PQXDH_INFO}:${params.conversationId}`, 32)

  // First Double Ratchet sending DH keypair ratcheted against peer's signed prekey
  const dhSelfPriv = x25519.utils.randomPrivateKey()
  const dhSelfPub = x25519.getPublicKey(dhSelfPriv)
  const dhStep = x25519.getSharedSecret(dhSelfPriv, peerSpkPub)
  const { nextRootKey, chainKey } = await kdfRoot(sk, dhStep)

  const initHeader: ChatInitHeader = {
    senderDeviceId: params.myKeys.deviceId,
    senderX25519IdentityKey: params.myKeys.x25519IdentityPub,
    ephemeralX25519Key: bytesToBase64Url(ekPub),
    mlKem768CipherText: kemEnc.cipherTextBase64Url,
    recipientSignedPrekeyId: params.peerBundle.x25519SignedPrekeyId,
    recipientMlKem768PrekeyId: params.peerBundle.mlKem768PrekeyId,
    ...(params.peerOneTimePrekey ? { recipientOneTimePrekeyId: params.peerOneTimePrekey.keyId } : {}),
  }

  return {
    version: 1,
    conversationId: params.conversationId,
    peerIdentityUrn: params.peerBundle.identityUrn,
    peerDeviceId: params.peerBundle.deviceId,
    peerX25519IdentityKey: params.peerBundle.x25519IdentityKey,
    rootKey: bytesToBase64Url(nextRootKey),
    sendingChainKey: bytesToBase64Url(chainKey),
    receivingChainKey: null,
    dhSelfPriv: bytesToBase64Url(dhSelfPriv),
    dhSelfPub: bytesToBase64Url(dhSelfPub),
    dhPeerPub: params.peerBundle.x25519SignedPrekey,
    ns: 0,
    nr: 0,
    pn: 0,
    skippedKeys: {},
    pendingInit: initHeader,
    updatedAt: new Date().toISOString(),
  }
}

/**
 * Accepts an incoming PQXDH initial header as the recipient (Bob) and derives the matching Double Ratchet root key.
 */
export async function acceptHybridPqSession(params: {
  conversationId: string
  peerIdentityUrn: string
  myKeys: LocalChatDeviceKeys
  init: ChatInitHeader
}): Promise<{ session: DoubleRatchetSession; consumedOneTimePrekeyId?: number }> {
  const myIkPriv = base64UrlToBytes(params.myKeys.x25519IdentityPriv)
  const mySpkPriv = base64UrlToBytes(params.myKeys.x25519SignedPrekeyPriv)
  const senderIkPub = base64UrlToBytes(params.init.senderX25519IdentityKey)
  const senderEkPub = base64UrlToBytes(params.init.ephemeralX25519Key)

  const dh1 = x25519.getSharedSecret(mySpkPriv, senderIkPub)
  const dh2 = x25519.getSharedSecret(myIkPriv, senderEkPub)
  const dh3 = x25519.getSharedSecret(mySpkPriv, senderEkPub)

  let dh4: Uint8Array | null = null
  let consumedOneTimePrekeyId: number | undefined
  if (params.init.recipientOneTimePrekeyId !== undefined) {
    const opk = params.myKeys.oneTimePrekeys[params.init.recipientOneTimePrekeyId]
    if (!opk) {
      throw new Error(`Missing local one-time prekey #${params.init.recipientOneTimePrekeyId}`)
    }
    dh4 = x25519.getSharedSecret(base64UrlToBytes(opk.privateKey), senderEkPub)
    consumedOneTimePrekeyId = opk.keyId
  }

  const kemSecret = mlKem768Decapsulate(params.init.mlKem768CipherText, params.myKeys.mlKem768SecretKey)

  const ikm = dh4 ? concatBytes(dh1, dh2, dh3, dh4, kemSecret) : concatBytes(dh1, dh2, dh3, kemSecret)
  const sk = await hkdfSha384(ikm, new Uint8Array(48), `${PQXDH_INFO}:${params.conversationId}`, 32)

  return {
    session: {
      version: 1,
      conversationId: params.conversationId,
      peerIdentityUrn: params.peerIdentityUrn,
      peerDeviceId: params.init.senderDeviceId,
      peerX25519IdentityKey: params.init.senderX25519IdentityKey,
      rootKey: bytesToBase64Url(sk),
      sendingChainKey: null,
      receivingChainKey: null,
      dhSelfPriv: params.myKeys.x25519SignedPrekeyPriv,
      dhSelfPub: params.myKeys.x25519SignedPrekeyPub,
      dhPeerPub: null,
      ns: 0,
      nr: 0,
      pn: 0,
      skippedKeys: {},
      updatedAt: new Date().toISOString(),
    },
    consumedOneTimePrekeyId,
  }
}

/** Encrypts a chat message plaintext using the Double Ratchet and returns the envelope + updated session state + sender self-copy. */
export async function ratchetEncryptMessage(params: {
  session: DoubleRatchetSession
  myKeys: LocalChatDeviceKeys
  plaintext: ChatMessagePlaintext
}): Promise<{
  envelope: ChatEncryptedEnvelope
  senderCopy: ChatSenderCopyEnvelope
  nextSession: DoubleRatchetSession
}> {
  let rootKey: Uint8Array = base64UrlToBytes(params.session.rootKey)
  let dhSelfPriv: Uint8Array = base64UrlToBytes(params.session.dhSelfPriv)
  let dhSelfPub = params.session.dhSelfPub
  let sendingChainKey: Uint8Array | null = params.session.sendingChainKey
    ? base64UrlToBytes(params.session.sendingChainKey)
    : null
  let pn = params.session.pn
  let ns = params.session.ns

  // If this device hasn't started sending yet (e.g. Bob's first reply after receiving Alice's message),
  // perform a fresh DH ratchet step first!
  if (!sendingChainKey) {
    if (!params.session.dhPeerPub) {
      throw new Error('Cannot send before peer DH ratchet key is established')
    }
    pn = ns
    ns = 0
    dhSelfPriv = x25519.utils.randomPrivateKey()
    dhSelfPub = bytesToBase64Url(x25519.getPublicKey(dhSelfPriv))
    const dhOut = x25519.getSharedSecret(dhSelfPriv, base64UrlToBytes(params.session.dhPeerPub))
    const stepped = await kdfRoot(rootKey, dhOut)
    rootKey = stepped.nextRootKey
    sendingChainKey = stepped.chainKey
  }

  const activeSendChainKey = sendingChainKey
  const { messageKey, nextChainKey } = await kdfChain(activeSendChainKey)
  const header: ChatRatchetHeader = {
    v: 1,
    dhPub: dhSelfPub,
    pn,
    n: ns,
    ...(params.session.pendingInit ? { init: params.session.pendingInit } : {}),
  }

  const aad = buildEnvelopeAad(
    params.plaintext.conversationId,
    params.plaintext.messageId,
    params.myKeys.deviceId,
    params.session.peerDeviceId,
    header,
  )
  const ptBytes = utf8Encode(JSON.stringify(params.plaintext))
  const encrypted = await aesGcmEncrypt(messageKey, ptBytes, aad)

  // Sender self-copy encrypted with local device historyKey (opaque to server)
  const selfAad = utf8Encode(
    canonicalJson({
      conversationId: params.plaintext.conversationId,
      messageId: params.plaintext.messageId,
      deviceId: params.myKeys.deviceId,
    }),
  )
  const selfEnc = await aesGcmEncrypt(base64UrlToBytes(params.myKeys.historyKey), ptBytes, selfAad)

  const nextSession: DoubleRatchetSession = {
    ...params.session,
    rootKey: bytesToBase64Url(rootKey),
    sendingChainKey: bytesToBase64Url(nextChainKey),
    dhSelfPriv: bytesToBase64Url(dhSelfPriv),
    dhSelfPub,
    ns: ns + 1,
    pn,
    updatedAt: new Date().toISOString(),
  }

  return {
    envelope: {
      v: 1,
      alg: 'pqxdh-x25519-mlkem768-dr-aes256gcm',
      header,
      iv: bytesToBase64Url(encrypted.iv),
      ciphertext: bytesToBase64Url(encrypted.ciphertext),
    },
    senderCopy: {
      v: 1,
      alg: 'aes-256-gcm-self',
      deviceId: params.myKeys.deviceId,
      iv: bytesToBase64Url(selfEnc.iv),
      ciphertext: bytesToBase64Url(selfEnc.ciphertext),
    },
    nextSession,
  }
}

/** Decrypts an incoming Double Ratchet envelope, handling DH ratchet steps & bounded out-of-order skipped keys. */
export async function ratchetDecryptMessage(params: {
  session: DoubleRatchetSession
  myDeviceId: string
  senderDeviceId: string
  conversationId: string
  messageId: string
  envelope: ChatEncryptedEnvelope
}): Promise<{
  plaintext: ChatMessagePlaintext
  nextSession: DoubleRatchetSession
}> {
  const { header } = params.envelope
  const aad = buildEnvelopeAad(
    params.conversationId,
    params.messageId,
    params.senderDeviceId,
    params.myDeviceId,
    header,
  )
  const iv = base64UrlToBytes(params.envelope.iv)
  const ct = base64UrlToBytes(params.envelope.ciphertext)

  const skippedKeys = { ...params.session.skippedKeys }
  const skipKeyId = `${header.dhPub}:${header.n}`

  // 1. Out-of-order message whose key was previously cached
  if (skippedKeys[skipKeyId]) {
    const mk = base64UrlToBytes(skippedKeys[skipKeyId])
    delete skippedKeys[skipKeyId]
    const ptBytes = await aesGcmDecrypt(mk, iv, ct, aad)
    return {
      plaintext: JSON.parse(utf8Decode(ptBytes)) as ChatMessagePlaintext,
      nextSession: {
        ...params.session,
        skippedKeys,
        pendingInit: undefined,
        updatedAt: new Date().toISOString(),
      },
    }
  }

  let rootKey: Uint8Array = base64UrlToBytes(params.session.rootKey)
  let dhSelfPriv: Uint8Array = base64UrlToBytes(params.session.dhSelfPriv)
  let dhSelfPub = params.session.dhSelfPub
  let dhPeerPub = params.session.dhPeerPub
  let sendingChainKey: Uint8Array | null = params.session.sendingChainKey
    ? base64UrlToBytes(params.session.sendingChainKey)
    : null
  let receivingChainKey: Uint8Array | null = params.session.receivingChainKey
    ? base64UrlToBytes(params.session.receivingChainKey)
    : null
  let nr = params.session.nr
  let ns = params.session.ns
  let pn = params.session.pn

  const skipMessageKeys = async (until: number) => {
    if (!receivingChainKey || !dhPeerPub) return
    if (until - nr > MAX_SKIPPED_KEYS) {
      throw new Error('Too many skipped messages in ratchet chain')
    }
    while (nr < until) {
      const currentRecvKey = receivingChainKey
      if (!currentRecvKey) break
      const stepped = await kdfChain(currentRecvKey)
      receivingChainKey = stepped.nextChainKey
      skippedKeys[`${dhPeerPub}:${nr}`] = bytesToBase64Url(stepped.messageKey)
      nr++
    }
    // Bound skipped key cache size
    const keys = Object.keys(skippedKeys)
    if (keys.length > MAX_SKIPPED_KEYS) {
      for (const k of keys.slice(0, keys.length - MAX_SKIPPED_KEYS)) {
        delete skippedKeys[k]
      }
    }
  }

  // 2. Peer rotated their DH ratchet key -> perform DH ratchet receive + send step
  if (header.dhPub !== dhPeerPub) {
    await skipMessageKeys(header.pn)
    pn = ns
    ns = 0
    nr = 0
    dhPeerPub = header.dhPub

    const dhRecv = x25519.getSharedSecret(dhSelfPriv, base64UrlToBytes(dhPeerPub))
    const recvStep = await kdfRoot(rootKey, dhRecv)
    rootKey = recvStep.nextRootKey
    receivingChainKey = recvStep.chainKey

    // Pre-rotate our own DH key for our next outgoing reply (post-compromise security)
    dhSelfPriv = x25519.utils.randomPrivateKey()
    dhSelfPub = bytesToBase64Url(x25519.getPublicKey(dhSelfPriv))
    const dhSend = x25519.getSharedSecret(dhSelfPriv, base64UrlToBytes(dhPeerPub))
    const sendStep = await kdfRoot(rootKey, dhSend)
    rootKey = sendStep.nextRootKey
    sendingChainKey = sendStep.chainKey
  }

  if (!receivingChainKey) {
    throw new Error('Receiving ratchet chain not initialized')
  }

  await skipMessageKeys(header.n)
  const finalRecvChainKey = receivingChainKey
  if (!finalRecvChainKey) {
    throw new Error('Receiving ratchet chain not initialized')
  }
  const { messageKey, nextChainKey } = await kdfChain(finalRecvChainKey)
  receivingChainKey = nextChainKey
  nr++

  const ptBytes = await aesGcmDecrypt(messageKey, iv, ct, aad)
  const plaintext = JSON.parse(utf8Decode(ptBytes)) as ChatMessagePlaintext

  return {
    plaintext,
    nextSession: {
      ...params.session,
      rootKey: bytesToBase64Url(rootKey),
      sendingChainKey: sendingChainKey ? bytesToBase64Url(sendingChainKey) : null,
      receivingChainKey: bytesToBase64Url(receivingChainKey),
      dhSelfPriv: bytesToBase64Url(dhSelfPriv),
      dhSelfPub,
      dhPeerPub,
      ns,
      nr,
      pn,
      skippedKeys,
      pendingInit: undefined,
      updatedAt: new Date().toISOString(),
    },
  }
}

/** Decrypts the sender's own opaque self-copy of a previously sent message using `myKeys.historyKey`. */
export async function decryptSenderCopy(params: {
  myKeys: LocalChatDeviceKeys
  conversationId: string
  messageId: string
  senderCopy: ChatSenderCopyEnvelope
}): Promise<ChatMessagePlaintext> {
  const aad = utf8Encode(
    canonicalJson({
      conversationId: params.conversationId,
      messageId: params.messageId,
      deviceId: params.senderCopy.deviceId,
    }),
  )
  const pt = await aesGcmDecrypt(
    base64UrlToBytes(params.myKeys.historyKey),
    base64UrlToBytes(params.senderCopy.iv),
    base64UrlToBytes(params.senderCopy.ciphertext),
    aad,
  )
  return JSON.parse(utf8Decode(pt)) as ChatMessagePlaintext
}

// ── Zero-Knowledge Encrypted Chat Key Backup Vault (Passkey PRF or Passphrase) ──

export async function wrapChatDeviceKeysWithPrf(params: {
  keys: LocalChatDeviceKeys
  prfOutput: Uint8Array
  salt: Uint8Array
  wrappingCredentialId?: string
}): Promise<ChatEncryptedKeyVault> {
  const wrapKey = await hkdfSha384(params.prfOutput, params.salt, VAULT_PRF_INFO, 32)
  const pt = utf8Encode(JSON.stringify(params.keys))
  const enc = await aesGcmEncrypt(wrapKey, pt)
  return {
    version: 1,
    kdf: 'webauthn-prf-hkdf-sha384',
    cipher: 'aes-256-gcm',
    salt: bytesToBase64Url(params.salt),
    iv: bytesToBase64Url(enc.iv),
    ciphertext: bytesToBase64Url(enc.ciphertext),
    ...(params.wrappingCredentialId ? { wrappingCredentialId: params.wrappingCredentialId } : {}),
  }
}

export async function unwrapChatDeviceKeysWithPrf(params: {
  vault: ChatEncryptedKeyVault
  prfOutput: Uint8Array
}): Promise<LocalChatDeviceKeys> {
  if (params.vault.kdf !== 'webauthn-prf-hkdf-sha384') {
    throw new Error('Vault is not wrapped with WebAuthn PRF')
  }
  const wrapKey = await hkdfSha384(params.prfOutput, base64UrlToBytes(params.vault.salt), VAULT_PRF_INFO, 32)
  const pt = await aesGcmDecrypt(
    wrapKey,
    base64UrlToBytes(params.vault.iv),
    base64UrlToBytes(params.vault.ciphertext),
  )
  return JSON.parse(utf8Decode(pt)) as LocalChatDeviceKeys
}

export async function wrapChatDeviceKeysWithPassphrase(params: {
  keys: LocalChatDeviceKeys
  passphrase: string
  iterations?: number
}): Promise<ChatEncryptedKeyVault> {
  const trimmed = params.passphrase.trim()
  if (trimmed.length < 10) {
    throw new Error('Backup passphrase must be at least 10 characters')
  }
  const iterations = Math.max(310_000, params.iterations ?? 310_000)
  const salt = randomBytes(32)
  const baseKey = await globalThis.crypto.subtle.importKey('raw', toArrayBuffer(utf8Encode(trimmed)), 'PBKDF2', false, [
    'deriveBits',
  ])
  const keyBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-384', salt: toArrayBuffer(salt), iterations },
    baseKey,
    256,
  )
  const pt = utf8Encode(JSON.stringify(params.keys))
  const enc = await aesGcmEncrypt(new Uint8Array(keyBits), pt)
  return {
    version: 1,
    kdf: 'pbkdf2-sha384',
    cipher: 'aes-256-gcm',
    salt: bytesToBase64Url(salt),
    iv: bytesToBase64Url(enc.iv),
    ciphertext: bytesToBase64Url(enc.ciphertext),
    iterations,
  }
}

export async function unwrapChatDeviceKeysWithPassphrase(params: {
  vault: ChatEncryptedKeyVault
  passphrase: string
}): Promise<LocalChatDeviceKeys> {
  if (params.vault.kdf !== 'pbkdf2-sha384') {
    throw new Error('Vault is not wrapped with a passphrase')
  }
  const iterations = params.vault.iterations ?? 310_000
  const salt = base64UrlToBytes(params.vault.salt)
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(utf8Encode(params.passphrase.trim())),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const keyBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-384', salt: toArrayBuffer(salt), iterations },
    baseKey,
    256,
  )
  const pt = await aesGcmDecrypt(
    new Uint8Array(keyBits),
    base64UrlToBytes(params.vault.iv),
    base64UrlToBytes(params.vault.ciphertext),
  )
  return JSON.parse(utf8Decode(pt)) as LocalChatDeviceKeys
}
