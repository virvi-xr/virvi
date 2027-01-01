'use client'

import type {
  ChatMessagePlaintext,
  DoubleRatchetSession,
  LocalChatDeviceKeys,
} from './proof-chat-crypto'
import type { ChatMessageProofVerificationResult } from '@virvixr/proof-verify'

/**
 * Local browser IndexedDB store for Virvi Proof Encrypted Chat (LIV-358).
 * Private X25519 + ML-KEM-768 keys, Double Ratchet sessions, and already-decrypted message
 * plaintexts stay strictly on this device (scoped by Virvi Proof identity ID).
 */

const DB_NAME = 'virvi-proof-chat-v1'
const DB_VERSION = 1
const STORE_DEVICES = 'devices'
const STORE_SESSIONS = 'sessions'
const STORE_MESSAGES = 'messages'

export interface CachedDecryptedMessage {
  /** Composite key: `${identityId}:${messageId}` */
  cacheKey: string
  identityId: string
  conversationId: string
  messageId: string
  senderIdentityId: string
  createdAt: string
  plaintext: ChatMessagePlaintext
  proofStatus?: {
    valid: boolean
    error: string | null
    securityLevel?: string | null
    headline?: string | null
    verification?: ChatMessageProofVerificationResult['proofVerification']
  } | null
}

let dbPromise: Promise<IDBDatabase> | null = null

function openChatDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment'))
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_DEVICES)) {
          db.createObjectStore(STORE_DEVICES, { keyPath: 'identityId' })
        }
        if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
          db.createObjectStore(STORE_SESSIONS, { keyPath: 'sessionKey' })
        }
        if (!db.objectStoreNames.contains(STORE_MESSAGES)) {
          const store = db.createObjectStore(STORE_MESSAGES, { keyPath: 'cacheKey' })
          store.createIndex('by_conv', ['identityId', 'conversationId'], { unique: false })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('Failed to open chat IndexedDB'))
    })
  }
  return dbPromise
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

export async function loadLocalChatDeviceKeys(identityId: string): Promise<LocalChatDeviceKeys | null> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_DEVICES, 'readonly')
  const row = await idbReq<LocalChatDeviceKeys | undefined>(tx.objectStore(STORE_DEVICES).get(identityId))
  return row ?? null
}

export async function saveLocalChatDeviceKeys(keys: LocalChatDeviceKeys): Promise<void> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_DEVICES, 'readwrite')
  await idbReq(tx.objectStore(STORE_DEVICES).put(keys))
}

export async function deleteLocalChatDeviceKeys(identityId: string): Promise<void> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_DEVICES, 'readwrite')
  await idbReq(tx.objectStore(STORE_DEVICES).delete(identityId))
}

type StoredSessionRecord = DoubleRatchetSession & { sessionKey: string; identityId: string }

function sessionKeyFor(identityId: string, conversationId: string): string {
  return `${identityId}:${conversationId}`
}

export async function loadRatchetSession(
  identityId: string,
  conversationId: string,
): Promise<DoubleRatchetSession | null> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_SESSIONS, 'readonly')
  const row = await idbReq<StoredSessionRecord | undefined>(
    tx.objectStore(STORE_SESSIONS).get(sessionKeyFor(identityId, conversationId)),
  )
  return row ?? null
}

export async function saveRatchetSession(identityId: string, session: DoubleRatchetSession): Promise<void> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_SESSIONS, 'readwrite')
  const rec: StoredSessionRecord = {
    ...session,
    identityId,
    sessionKey: sessionKeyFor(identityId, session.conversationId),
  }
  await idbReq(tx.objectStore(STORE_SESSIONS).put(rec))
}

export async function deleteRatchetSession(identityId: string, conversationId: string): Promise<void> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_SESSIONS, 'readwrite')
  await idbReq(tx.objectStore(STORE_SESSIONS).delete(sessionKeyFor(identityId, conversationId)))
}

export async function loadCachedDecryptedMessages(
  identityId: string,
  conversationId: string,
): Promise<Map<string, CachedDecryptedMessage>> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_MESSAGES, 'readonly')
  const index = tx.objectStore(STORE_MESSAGES).index('by_conv')
  const rows = await idbReq<CachedDecryptedMessage[]>(index.getAll([identityId, conversationId]))
  return new Map(rows.map((r) => [r.messageId, r]))
}

export async function saveCachedDecryptedMessage(entry: CachedDecryptedMessage): Promise<void> {
  const db = await openChatDb()
  const tx = db.transaction(STORE_MESSAGES, 'readwrite')
  await idbReq(tx.objectStore(STORE_MESSAGES).put(entry))
}
