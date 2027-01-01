import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import {
  X25519_PUBLIC_KEY_BYTES,
  base64UrlToBytes,
  validateChatPrekeyBundleShape,
  verifyChatPrekeyBundleBinding,
  type ChatDevicePrekeyBundle,
  type PublicKeyManifestV1,
  type VirviProofArtifact,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import {
  identities,
  identityAttestations,
  identityBindings,
  identityCredentials,
  proofChatConversations,
  proofChatDevices,
  proofChatMessages,
  proofChatOneTimePrekeys,
  proofChatSettings,
  type ProofChatContactPolicy,
  type ProofChatMessageKind,
} from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { publishOnBus, subscribeOnBus } from '../realtime/bus.js'
import { ProofError, getPublicKeyManifest } from './service.js'

/**
 * Virvi Proof End-to-End Encrypted Chat Server Service (LIV-358)
 *
 * Zero-knowledge relay & prekey directory:
 * - Stores ONLY public signed prekey bundles (cryptographically verified against the owner's manifest),
 *   opaque client-encrypted key backup vaults, and opaque Hybrid PQ Double Ratchet ciphertext envelopes.
 * - Never handles, logs, or stores plaintext chat messages or private decryption keys.
 */

const MAX_ENVELOPE_BYTES = 96 * 1024 // Fits hybrid PQ init header + AES-GCM ciphertext + optional VirviProofV2 artifact
const MAX_VAULT_BYTES = 64 * 1024
const MAX_OTPK_BATCH = 50
const MAX_PENDING_REQUEST_MESSAGES = 3
const MAX_DEVICES_PER_IDENTITY = 10

const CONTACT_POLICIES = new Set<ProofChatContactPolicy>(['requests', 'anyone', 'attested_only'])
const MESSAGE_KINDS = new Set<ProofChatMessageKind>(['message', 'proof_challenge', 'proof_response'])

export type ProofChatStreamEvent =
  | { type: 'connected'; identityId: string; timestamp: string }
  | {
      type: 'message_created'
      conversationId: string
      message: SerializedChatMessage
    }
  | {
      type: 'conversation_updated'
      conversationId: string
      status: string
      updatedAt: string
    }
  | {
      type: 'device_changed'
      identityId: string
      deviceId: string
      action: 'registered' | 'revoked'
    }

export interface SerializedChatMessage {
  id: string
  conversationId: string
  senderIdentityId: string
  senderDeviceId: string
  recipientDeviceId: string
  messageKind: ProofChatMessageKind
  hasProofSignature: boolean
  envelopeJson: Record<string, unknown>
  senderCopyJson: Record<string, unknown> | null
  deliveredAt: string | null
  readAt: string | null
  createdAt: string
}

export function chatTopicForIdentity(identityId: string): string {
  return `proof-chat:${identityId}`
}

export async function subscribeToChatEvents(
  identityId: string,
  cb: (event: ProofChatStreamEvent) => void,
): Promise<() => Promise<void>> {
  return subscribeOnBus(chatTopicForIdentity(identityId), cb)
}

async function emitChatEvent(identityIds: string[], event: ProofChatStreamEvent): Promise<void> {
  const unique = [...new Set(identityIds)]
  await Promise.all(unique.map((id) => publishOnBus(chatTopicForIdentity(id), event)))
}

function shortFp(fp: string): string {
  const clean = fp.replace(/[^a-f0-9]/gi, '').toUpperCase().slice(0, 16)
  return `VP-${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}`
}

function sortIdentityPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a]
}

async function loadOwnedActiveIdentity(userId: string, identityId: string) {
  if (!isUuid(identityId)) {
    throw new ProofError(404, 'identity_not_found', 'Virvi Proof identity not found')
  }
  const [identity] = await db
    .select()
    .from(identities)
    .where(and(eq(identities.id, identityId), eq(identities.ownerUserId, userId)))
    .limit(1)
  if (!identity) {
    throw new ProofError(404, 'identity_not_found', 'Virvi Proof identity not found')
  }
  if (identity.status !== 'active') {
    throw new ProofError(403, 'identity_inactive', 'Only active Virvi Proof identities can use Encrypted Chat')
  }
  return identity
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function resolveTargetIdentity(handleOrIdOrUrn: string) {
  const raw = handleOrIdOrUrn.trim()
  if (!raw) throw new ProofError(404, 'identity_not_found', 'Peer Virvi Proof identity not found')
  const normalized = raw.replace(/^@/, '')
  let row
  if (UUID_RE.test(normalized)) {
    ;[row] = await db.select().from(identities).where(eq(identities.id, normalized)).limit(1)
  } else if (normalized.toLowerCase().startsWith('urn:virvi:identity:')) {
    ;[row] = await db.select().from(identities).where(eq(identities.urn, normalized.toLowerCase())).limit(1)
  } else {
    ;[row] = await db.select().from(identities).where(eq(identities.handle, normalized.toLowerCase())).limit(1)
  }
  if (!row || row.status !== 'active') {
    throw new ProofError(404, 'identity_not_found', 'Peer Virvi Proof identity not found')
  }
  return row
}

function validateVaultPayload(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProofError(400, 'invalid_vault', 'Encrypted key vault must be a JSON object')
  }
  const serialized = JSON.stringify(raw)
  if (serialized.length > MAX_VAULT_BYTES) {
    throw new ProofError(413, 'vault_too_large', 'Encrypted key vault exceeds maximum size')
  }
  const v = raw as Record<string, unknown>
  if (v.version !== 1 || v.cipher !== 'aes-256-gcm') {
    throw new ProofError(400, 'invalid_vault', 'Unsupported encrypted key vault format')
  }
  if (v.kdf !== 'webauthn-prf-hkdf-sha384' && v.kdf !== 'pbkdf2-sha384') {
    throw new ProofError(400, 'invalid_vault', 'Unsupported vault KDF')
  }
  if (typeof v.salt !== 'string' || typeof v.iv !== 'string' || typeof v.ciphertext !== 'string') {
    throw new ProofError(400, 'invalid_vault', 'Encrypted key vault is missing salt, iv, or ciphertext')
  }
  if (v.kdf === 'pbkdf2-sha384' && (typeof v.iterations !== 'number' || v.iterations < 310_000)) {
    throw new ProofError(400, 'invalid_vault', 'PBKDF2 vault requires at least 310,000 iterations')
  }
  return v
}

function validateOneTimePrekeys(raw: unknown): Array<{ keyId: number; publicKey: string }> {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new ProofError(400, 'invalid_prekeys', 'oneTimePrekeys must be an array')
  }
  if (raw.length > MAX_OTPK_BATCH) {
    throw new ProofError(400, 'too_many_prekeys', `Up to ${MAX_OTPK_BATCH} one-time prekeys can be uploaded per request`)
  }
  const out: Array<{ keyId: number; publicKey: string }> = []
  const seen = new Set<number>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      throw new ProofError(400, 'invalid_prekeys', 'Each one-time prekey must be an object')
    }
    const { keyId, publicKey } = item as { keyId?: unknown; publicKey?: unknown }
    if (!Number.isInteger(keyId) || (keyId as number) < 1 || seen.has(keyId as number)) {
      throw new ProofError(400, 'invalid_prekeys', 'Each one-time prekey needs a unique positive integer keyId')
    }
    if (typeof publicKey !== 'string') {
      throw new ProofError(400, 'invalid_prekeys', 'One-time prekey publicKey must be a base64url string')
    }
    try {
      if (base64UrlToBytes(publicKey).byteLength !== X25519_PUBLIC_KEY_BYTES) {
        throw new Error('bad length')
      }
    } catch {
      throw new ProofError(400, 'invalid_prekeys', 'Each one-time prekey must be a 32-byte base64url X25519 public key')
    }
    seen.add(keyId as number)
    out.push({ keyId: keyId as number, publicKey })
  }
  return out
}

export async function getChatOverviewForUser(userId: string) {
  const owned = await db
    .select()
    .from(identities)
    .where(and(eq(identities.ownerUserId, userId), eq(identities.status, 'active')))
    .orderBy(identities.createdAt)

  if (owned.length === 0) return { identities: [] }
  const idList = owned.map((i) => i.id)

  const [settingsRows, deviceRows, convRows] = await Promise.all([
    db.select().from(proofChatSettings).where(inArray(proofChatSettings.identityId, idList)),
    db
      .select()
      .from(proofChatDevices)
      .where(and(inArray(proofChatDevices.identityId, idList), eq(proofChatDevices.status, 'active')))
      .orderBy(desc(proofChatDevices.createdAt)),
    db
      .select({
        id: proofChatConversations.id,
        identityAId: proofChatConversations.identityAId,
        identityBId: proofChatConversations.identityBId,
        initiatedByIdentityId: proofChatConversations.initiatedByIdentityId,
        status: proofChatConversations.status,
      })
      .from(proofChatConversations)
      .where(
        or(
          inArray(proofChatConversations.identityAId, idList),
          inArray(proofChatConversations.identityBId, idList),
        ),
      ),
  ])

  const deviceIds = deviceRows.map((d) => d.id)
  const otpkCounts = new Map<string, number>()
  if (deviceIds.length > 0) {
    const counts = await db
      .select({
        deviceId: proofChatOneTimePrekeys.deviceId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(proofChatOneTimePrekeys)
      .where(and(inArray(proofChatOneTimePrekeys.deviceId, deviceIds), isNull(proofChatOneTimePrekeys.consumedAt)))
      .groupBy(proofChatOneTimePrekeys.deviceId)
    for (const c of counts) otpkCounts.set(c.deviceId, c.cnt)
  }

  const settingsMap = new Map(settingsRows.map((s) => [s.identityId, s.contactPolicy]))

  return {
    identities: owned.map((ident) => {
      const devices = deviceRows
        .filter((d) => d.identityId === ident.id)
        .map((d) => ({
          id: d.id,
          label: d.label,
          x25519IdentityKey: d.x25519IdentityKey,
          mlKem768PublicKey: d.mlKem768PublicKey,
          hasEncryptedKeyVault: Boolean(d.encryptedKeyVault),
          encryptedKeyVault: d.encryptedKeyVault ?? null,
          remainingOneTimePrekeys: otpkCounts.get(d.id) ?? 0,
          createdAt: d.createdAt.toISOString(),
        }))
      const pendingRequestsCount = convRows.filter(
        (c) =>
          (c.identityAId === ident.id || c.identityBId === ident.id) &&
          c.status === 'pending' &&
          c.initiatedByIdentityId !== ident.id,
      ).length

      return {
        id: ident.id,
        urn: ident.urn,
        handle: ident.handle,
        displayName: ident.displayName,
        avatarUrl: ident.avatarUrl,
        genesisFingerprint: ident.genesisFingerprint,
        shortGenesisFingerprint: shortFp(ident.genesisFingerprint),
        contactPolicy: settingsMap.get(ident.id) ?? ('requests' as ProofChatContactPolicy),
        devices,
        pendingRequestsCount,
      }
    }),
  }
}

export async function updateChatSettings(params: {
  userId: string
  identityId: string
  contactPolicy: unknown
}) {
  const ident = await loadOwnedActiveIdentity(params.userId, params.identityId)
  if (typeof params.contactPolicy !== 'string' || !CONTACT_POLICIES.has(params.contactPolicy as ProofChatContactPolicy)) {
    throw new ProofError(400, 'invalid_contact_policy', 'contactPolicy must be requests, anyone, or attested_only')
  }
  const policy = params.contactPolicy as ProofChatContactPolicy
  const now = new Date()
  await db
    .insert(proofChatSettings)
    .values({ identityId: ident.id, contactPolicy: policy, updatedAt: now })
    .onConflictDoUpdate({
      target: proofChatSettings.identityId,
      set: { contactPolicy: policy, updatedAt: now },
    })
  return { identityId: ident.id, contactPolicy: policy, updatedAt: now.toISOString() }
}

export async function registerChatDevice(params: {
  userId: string
  identityId: string
  bundle: unknown
  bundleProof: unknown
  oneTimePrekeys?: unknown
  encryptedKeyVault?: unknown
}) {
  const ident = await loadOwnedActiveIdentity(params.userId, params.identityId)
  const shaped = validateChatPrekeyBundleShape(params.bundle)
  if (!shaped.ok) {
    throw new ProofError(400, 'invalid_prekey_bundle', shaped.error)
  }
  const bundle: ChatDevicePrekeyBundle = shaped.bundle
  if (!isUuid(bundle.deviceId)) {
    throw new ProofError(400, 'invalid_device_id', 'bundle.deviceId must be a valid UUID')
  }
  if (bundle.identityUrn.toLowerCase() !== ident.urn.toLowerCase()) {
    throw new ProofError(403, 'identity_mismatch', 'Prekey bundle identityUrn does not match this Virvi Proof identity')
  }
  if (bundle.genesisFingerprint.toLowerCase() !== ident.genesisFingerprint.toLowerCase()) {
    throw new ProofError(403, 'genesis_mismatch', 'Prekey bundle genesisFingerprint does not match this identity')
  }
  if (!params.bundleProof || typeof params.bundleProof !== 'object') {
    throw new ProofError(400, 'bundle_proof_required', 'A signed Virvi Proof artifact binding this device prekey bundle is required')
  }

  const manifest = await getPublicKeyManifest(ident.handle)
  if (!manifest) {
    throw new ProofError(404, 'manifest_not_found', 'Public key manifest not found for identity')
  }

  const verified = await verifyChatPrekeyBundleBinding(
    bundle,
    params.bundleProof as VirviProofArtifact,
    manifest as PublicKeyManifestV1,
  )
  if (!verified.valid) {
    throw new ProofError(400, 'bundle_proof_invalid', verified.error ?? 'Device prekey bundle signature verification failed')
  }

  const otpks = validateOneTimePrekeys(params.oneTimePrekeys)
  const vault = validateVaultPayload(params.encryptedKeyVault)

  const existingDevices = await db
    .select({ id: proofChatDevices.id })
    .from(proofChatDevices)
    .where(and(eq(proofChatDevices.identityId, ident.id), eq(proofChatDevices.status, 'active')))
  if (existingDevices.length >= MAX_DEVICES_PER_IDENTITY) {
    throw new ProofError(409, 'device_limit_reached', `Up to ${MAX_DEVICES_PER_IDENTITY} active encrypted chat devices are allowed per identity`)
  }

  const now = new Date()
  const [created] = await db.transaction(async (tx) => {
    const [dev] = await tx
      .insert(proofChatDevices)
      .values({
        id: bundle.deviceId,
        identityId: ident.id,
        label: bundle.deviceLabel.trim().slice(0, 80),
        x25519IdentityKey: bundle.x25519IdentityKey,
        x25519SignedPrekey: bundle.x25519SignedPrekey,
        x25519SignedPrekeyId: bundle.x25519SignedPrekeyId,
        mlKem768PublicKey: bundle.mlKem768PublicKey,
        mlKem768PrekeyId: bundle.mlKem768PrekeyId,
        bundleJson: bundle as unknown as Record<string, unknown>,
        bundleProofJson: params.bundleProof as Record<string, unknown>,
        encryptedKeyVault: vault,
        status: 'active',
        createdAt: now,
      })
      .returning()

    if (otpks.length > 0) {
      await tx.insert(proofChatOneTimePrekeys).values(
        otpks.map((k) => ({
          deviceId: dev.id,
          keyId: k.keyId,
          publicKey: k.publicKey,
          createdAt: now,
        })),
      )
    }
    return [dev]
  })

  await emitChatEvent([ident.id], {
    type: 'device_changed',
    identityId: ident.id,
    deviceId: created.id,
    action: 'registered',
  })

  return {
    device: {
      id: created.id,
      label: created.label,
      x25519IdentityKey: created.x25519IdentityKey,
      mlKem768PublicKey: created.mlKem768PublicKey,
      hasEncryptedKeyVault: Boolean(created.encryptedKeyVault),
      remainingOneTimePrekeys: otpks.length,
      createdAt: created.createdAt.toISOString(),
    },
  }
}

export async function updateChatDeviceVault(params: {
  userId: string
  identityId: string
  deviceId: string
  encryptedKeyVault: unknown
}) {
  const ident = await loadOwnedActiveIdentity(params.userId, params.identityId)
  if (!isUuid(params.deviceId)) throw new ProofError(404, 'device_not_found', 'Chat device not found')
  const vault = validateVaultPayload(params.encryptedKeyVault)
  const [updated] = await db
    .update(proofChatDevices)
    .set({ encryptedKeyVault: vault })
    .where(
      and(
        eq(proofChatDevices.id, params.deviceId),
        eq(proofChatDevices.identityId, ident.id),
        eq(proofChatDevices.status, 'active'),
      ),
    )
    .returning({ id: proofChatDevices.id })
  if (!updated) throw new ProofError(404, 'device_not_found', 'Active chat device not found')
  return { deviceId: updated.id, hasEncryptedKeyVault: Boolean(vault) }
}

export async function replenishOneTimePrekeys(params: {
  userId: string
  identityId: string
  deviceId: string
  oneTimePrekeys: unknown
}) {
  const ident = await loadOwnedActiveIdentity(params.userId, params.identityId)
  if (!isUuid(params.deviceId)) throw new ProofError(404, 'device_not_found', 'Chat device not found')
  const [dev] = await db
    .select({ id: proofChatDevices.id })
    .from(proofChatDevices)
    .where(and(eq(proofChatDevices.id, params.deviceId), eq(proofChatDevices.identityId, ident.id), eq(proofChatDevices.status, 'active')))
    .limit(1)
  if (!dev) throw new ProofError(404, 'device_not_found', 'Active chat device not found')

  const otpks = validateOneTimePrekeys(params.oneTimePrekeys)
  if (otpks.length > 0) {
    await db
      .insert(proofChatOneTimePrekeys)
      .values(otpks.map((k) => ({ deviceId: dev.id, keyId: k.keyId, publicKey: k.publicKey })))
      .onConflictDoNothing({ target: [proofChatOneTimePrekeys.deviceId, proofChatOneTimePrekeys.keyId] })
  }
  const [{ cnt }] = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(proofChatOneTimePrekeys)
    .where(and(eq(proofChatOneTimePrekeys.deviceId, dev.id), isNull(proofChatOneTimePrekeys.consumedAt)))
  return { deviceId: dev.id, remainingOneTimePrekeys: cnt }
}

export async function revokeChatDevice(params: {
  userId: string
  identityId: string
  deviceId: string
}) {
  const ident = await loadOwnedActiveIdentity(params.userId, params.identityId)
  if (!isUuid(params.deviceId)) throw new ProofError(404, 'device_not_found', 'Chat device not found')
  const now = new Date()
  const [revoked] = await db
    .update(proofChatDevices)
    .set({ status: 'revoked', revokedAt: now, encryptedKeyVault: null })
    .where(and(eq(proofChatDevices.id, params.deviceId), eq(proofChatDevices.identityId, ident.id), eq(proofChatDevices.status, 'active')))
    .returning({ id: proofChatDevices.id })
  if (!revoked) throw new ProofError(404, 'device_not_found', 'Active chat device not found')

  await emitChatEvent([ident.id], {
    type: 'device_changed',
    identityId: ident.id,
    deviceId: revoked.id,
    action: 'revoked',
  })
  return { deviceId: revoked.id, revokedAt: now.toISOString() }
}

export async function searchChatDirectory(query: string, excludeIdentityId?: string) {
  const clean = query.trim().replace(/^@/, '').toLowerCase()
  if (clean.length < 2) return { results: [] }
  const pattern = `%${clean.replace(/[%_\\]/g, '\\$&')}%`

  const rows = await db
    .select()
    .from(identities)
    .where(
      and(
        eq(identities.status, 'active'),
        or(
          sql`lower(${identities.handle}) like ${pattern}`,
          sql`lower(${identities.displayName}) like ${pattern}`,
          sql`lower(${identities.urn}) = ${clean}`,
        ),
        ...(excludeIdentityId && isUuid(excludeIdentityId) ? [ne(identities.id, excludeIdentityId)] : []),
      ),
    )
    .limit(12)

  if (rows.length === 0) return { results: [] }
  const ids = rows.map((r) => r.id)
  const [devices, settings, bindings] = await Promise.all([
    db
      .select({ identityId: proofChatDevices.identityId })
      .from(proofChatDevices)
      .where(and(inArray(proofChatDevices.identityId, ids), eq(proofChatDevices.status, 'active'))),
    db.select().from(proofChatSettings).where(inArray(proofChatSettings.identityId, ids)),
    db
      .select({ identityId: identityBindings.identityId, kind: identityBindings.kind, displayLabel: identityBindings.displayLabel })
      .from(identityBindings)
      .where(and(inArray(identityBindings.identityId, ids), eq(identityBindings.status, 'active'))),
  ])

  const hasDev = new Set(devices.map((d) => d.identityId))
  const policyMap = new Map(settings.map((s) => [s.identityId, s.contactPolicy]))

  return {
    results: rows.map((r) => ({
      id: r.id,
      urn: r.urn,
      handle: r.handle,
      displayName: r.displayName,
      avatarUrl: r.avatarUrl,
      shortGenesisFingerprint: shortFp(r.genesisFingerprint),
      hasChatDevice: hasDev.has(r.id),
      contactPolicy: policyMap.get(r.id) ?? ('requests' as ProofChatContactPolicy),
      verifiedBindings: bindings
        .filter((b) => b.identityId === r.id)
        .slice(0, 4)
        .map((b) => ({ kind: b.kind, displayLabel: b.displayLabel })),
    })),
  }
}

export async function fetchPeerChatBundle(peerHandleOrId: string, opts: { consumeOneTimePrekey?: boolean } = {}) {
  const peer = await resolveTargetIdentity(peerHandleOrId)
  const [manifest, activeDevices, recentRevoked, activeBindings, settingRow] = await Promise.all([
    getPublicKeyManifest(peer.handle),
    db
      .select()
      .from(proofChatDevices)
      .where(and(eq(proofChatDevices.identityId, peer.id), eq(proofChatDevices.status, 'active')))
      .orderBy(desc(proofChatDevices.createdAt)),
    db
      .select({
        id: identityCredentials.id,
        label: identityCredentials.label,
        revokeCategory: identityCredentials.revokeCategory,
        revokeReason: identityCredentials.revokeReason,
        revokedAt: identityCredentials.revokedAt,
      })
      .from(identityCredentials)
      .where(
        and(
          eq(identityCredentials.identityId, peer.id),
          eq(identityCredentials.status, 'revoked'),
          sql`${identityCredentials.revokedAt} > now() - interval '30 days'`,
        ),
      )
      .orderBy(desc(identityCredentials.revokedAt))
      .limit(1),
    db
      .select({ kind: identityBindings.kind, displayLabel: identityBindings.displayLabel })
      .from(identityBindings)
      .where(and(eq(identityBindings.identityId, peer.id), eq(identityBindings.status, 'active'))),
    db.select().from(proofChatSettings).where(eq(proofChatSettings.identityId, peer.id)).limit(1),
  ])

  const primaryDevice = activeDevices[0] ?? null
  let oneTimePrekey: { keyId: number; publicKey: string } | null = null

  if (primaryDevice && opts.consumeOneTimePrekey !== false) {
    // Atomically pop one available one-time prekey using FOR UPDATE SKIP LOCKED
    const popped = await db.execute<{ id: string; key_id: number; public_key: string }>(sql`
      UPDATE proof_chat_one_time_prekeys
      SET consumed_at = NOW()
      WHERE id = (
        SELECT id FROM proof_chat_one_time_prekeys
        WHERE device_id = ${primaryDevice.id}::uuid AND consumed_at IS NULL
        ORDER BY key_id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id, key_id, public_key
    `)
    const row = Array.isArray(popped) ? popped[0] : (popped as { rows?: Array<{ key_id: number; public_key: string }> })?.rows?.[0]
    if (row) {
      oneTimePrekey = { keyId: Number(row.key_id), publicKey: row.public_key }
    }
  }

  return {
    peer: {
      id: peer.id,
      urn: peer.urn,
      handle: peer.handle,
      displayName: peer.displayName,
      avatarUrl: peer.avatarUrl,
      genesisFingerprint: peer.genesisFingerprint,
      shortGenesisFingerprint: shortFp(peer.genesisFingerprint),
      contactPolicy: settingRow[0]?.contactPolicy ?? ('requests' as ProofChatContactPolicy),
      verifiedBindings: activeBindings,
    },
    manifest,
    device: primaryDevice
      ? {
          id: primaryDevice.id,
          label: primaryDevice.label,
          bundle: primaryDevice.bundleJson,
          bundleProof: primaryDevice.bundleProofJson,
          oneTimePrekey,
          createdAt: primaryDevice.createdAt.toISOString(),
        }
      : null,
    recentCredentialNotice: recentRevoked[0]
      ? {
          label: recentRevoked[0].label,
          category: recentRevoked[0].revokeCategory ?? 'other',
          reason: recentRevoked[0].revokeReason,
          revokedAt: recentRevoked[0].revokedAt?.toISOString() ?? null,
        }
      : null,
  }
}

export async function listConversationsForIdentity(userId: string, identityId: string) {
  const me = await loadOwnedActiveIdentity(userId, identityId)
  const convs = await db
    .select()
    .from(proofChatConversations)
    .where(or(eq(proofChatConversations.identityAId, me.id), eq(proofChatConversations.identityBId, me.id)))
    .orderBy(desc(sql`coalesce(${proofChatConversations.lastMessageAt}, ${proofChatConversations.createdAt})`))

  if (convs.length === 0) return { conversations: [] }

  const peerIds = [...new Set(convs.map((c) => (c.identityAId === me.id ? c.identityBId : c.identityAId)))]
  const convIds = convs.map((c) => c.id)

  const [peerRows, peerDevices, msgCounts] = await Promise.all([
    db.select().from(identities).where(inArray(identities.id, peerIds)),
    db
      .select({ identityId: proofChatDevices.identityId, id: proofChatDevices.id })
      .from(proofChatDevices)
      .where(and(inArray(proofChatDevices.identityId, peerIds), eq(proofChatDevices.status, 'active')))
      .orderBy(desc(proofChatDevices.createdAt)),
    db
      .select({
        conversationId: proofChatMessages.conversationId,
        cnt: sql<number>`count(*)::int`,
        proofCnt: sql<number>`count(*) filter (where ${proofChatMessages.hasProofSignature})::int`,
      })
      .from(proofChatMessages)
      .where(inArray(proofChatMessages.conversationId, convIds))
      .groupBy(proofChatMessages.conversationId),
  ])

  const peerMap = new Map(peerRows.map((p) => [p.id, p]))
  const peerDeviceMap = new Map<string, string>()
  for (const d of peerDevices) {
    if (!peerDeviceMap.has(d.identityId)) peerDeviceMap.set(d.identityId, d.id)
  }
  const msgCountMap = new Map(msgCounts.map((m) => [m.conversationId, m]))

  return {
    conversations: convs.map((c) => {
      const peerId = c.identityAId === me.id ? c.identityBId : c.identityAId
      const peer = peerMap.get(peerId)
      const counts = msgCountMap.get(c.id)
      return {
        id: c.id,
        status: c.status,
        initiatedByMe: c.initiatedByIdentityId === me.id,
        isIncomingRequest: c.status === 'pending' && c.initiatedByIdentityId !== me.id,
        blockedByMe: c.status === 'blocked' && c.blockedByIdentityId === me.id,
        lastMessageAt: c.lastMessageAt ? c.lastMessageAt.toISOString() : null,
        createdAt: c.createdAt.toISOString(),
        messageCount: counts?.cnt ?? 0,
        proofSignedCount: counts?.proofCnt ?? 0,
        peer: peer
          ? {
              id: peer.id,
              urn: peer.urn,
              handle: peer.handle,
              displayName: peer.displayName,
              avatarUrl: peer.avatarUrl,
              shortGenesisFingerprint: shortFp(peer.genesisFingerprint),
              hasChatDevice: peerDeviceMap.has(peer.id),
              activeDeviceId: peerDeviceMap.get(peer.id) ?? null,
            }
          : null,
      }
    }),
  }
}

export async function openOrCreateConversation(params: {
  userId: string
  myIdentityId: string
  peerHandleOrId: string
}) {
  const me = await loadOwnedActiveIdentity(params.userId, params.myIdentityId)
  const peer = await resolveTargetIdentity(params.peerHandleOrId)
  if (me.id === peer.id) {
    throw new ProofError(400, 'cannot_message_self', 'Choose a different Virvi Proof identity to start an encrypted chat')
  }

  const [identityAId, identityBId] = sortIdentityPair(me.id, peer.id)
  const [existing] = await db
    .select()
    .from(proofChatConversations)
    .where(and(eq(proofChatConversations.identityAId, identityAId), eq(proofChatConversations.identityBId, identityBId)))
    .limit(1)

  if (existing) {
    if (existing.status === 'blocked') {
      throw new ProofError(403, 'conversation_blocked', 'This conversation is blocked')
    }
    return {
      conversation: {
        id: existing.id,
        status: existing.status,
        initiatedByMe: existing.initiatedByIdentityId === me.id,
        isIncomingRequest: existing.status === 'pending' && existing.initiatedByIdentityId !== me.id,
      },
      created: false,
    }
  }

  // Check peer's contact policy
  const [peerSetting] = await db
    .select()
    .from(proofChatSettings)
    .where(eq(proofChatSettings.identityId, peer.id))
    .limit(1)
  const policy: ProofChatContactPolicy = peerSetting?.contactPolicy ?? 'requests'

  let initialStatus: 'pending' | 'accepted' = policy === 'anyone' ? 'accepted' : 'pending'

  if (policy === 'attested_only') {
    const [attestation] = await db
      .select({ id: identityAttestations.id })
      .from(identityAttestations)
      .where(
        and(
          eq(identityAttestations.status, 'active'),
          or(
            and(eq(identityAttestations.attesterIdentityId, peer.id), eq(identityAttestations.subjectIdentityId, me.id)),
            and(eq(identityAttestations.attesterIdentityId, me.id), eq(identityAttestations.subjectIdentityId, peer.id)),
          ),
        ),
      )
      .limit(1)
    if (!attestation) {
      throw new ProofError(
        403,
        'attestation_required',
        `@${peer.handle} only accepts encrypted chats from verified/attested contacts`,
      )
    }
    initialStatus = 'accepted'
  }

  const now = new Date()
  const [created] = await db
    .insert(proofChatConversations)
    .values({
      identityAId,
      identityBId,
      initiatedByIdentityId: me.id,
      status: initialStatus,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  await emitChatEvent([me.id, peer.id], {
    type: 'conversation_updated',
    conversationId: created.id,
    status: created.status,
    updatedAt: now.toISOString(),
  })

  return {
    conversation: {
      id: created.id,
      status: created.status,
      initiatedByMe: true,
      isIncomingRequest: false,
    },
    created: true,
  }
}

export async function respondToConversation(params: {
  userId: string
  myIdentityId: string
  conversationId: string
  action: unknown
}) {
  const me = await loadOwnedActiveIdentity(params.userId, params.myIdentityId)
  if (!isUuid(params.conversationId)) throw new ProofError(404, 'conversation_not_found', 'Conversation not found')
  const action = params.action
  if (action !== 'accept' && action !== 'decline' && action !== 'block' && action !== 'unblock') {
    throw new ProofError(400, 'invalid_action', 'Action must be accept, decline, block, or unblock')
  }

  const [conv] = await db
    .select()
    .from(proofChatConversations)
    .where(eq(proofChatConversations.id, params.conversationId))
    .limit(1)
  if (!conv || (conv.identityAId !== me.id && conv.identityBId !== me.id)) {
    throw new ProofError(404, 'conversation_not_found', 'Conversation not found')
  }

  const now = new Date()
  let nextStatus = conv.status
  let blockedBy = conv.blockedByIdentityId

  if (action === 'accept') {
    if (conv.status === 'blocked') throw new ProofError(403, 'conversation_blocked', 'Unblock this conversation first')
    if (conv.initiatedByIdentityId === me.id && conv.status === 'pending') {
      throw new ProofError(403, 'recipient_must_accept', 'Only the recipient can accept a message request')
    }
    nextStatus = 'accepted'
    blockedBy = null
  } else if (action === 'decline') {
    if (conv.initiatedByIdentityId === me.id && conv.status === 'pending') {
      throw new ProofError(403, 'recipient_must_decline', 'Only the recipient can decline a message request')
    }
    nextStatus = 'declined'
  } else if (action === 'block') {
    nextStatus = 'blocked'
    blockedBy = me.id
  } else if (action === 'unblock') {
    if (conv.status !== 'blocked' || conv.blockedByIdentityId !== me.id) {
      throw new ProofError(403, 'cannot_unblock', 'Only the person who blocked this conversation can unblock it')
    }
    nextStatus = 'accepted'
    blockedBy = null
  }

  const [updated] = await db
    .update(proofChatConversations)
    .set({ status: nextStatus, blockedByIdentityId: blockedBy, updatedAt: now })
    .where(eq(proofChatConversations.id, conv.id))
    .returning()

  await emitChatEvent([conv.identityAId, conv.identityBId], {
    type: 'conversation_updated',
    conversationId: updated.id,
    status: updated.status,
    updatedAt: now.toISOString(),
  })

  return {
    conversation: {
      id: updated.id,
      status: updated.status,
      blockedByMe: updated.status === 'blocked' && updated.blockedByIdentityId === me.id,
      updatedAt: now.toISOString(),
    },
  }
}

function serializeMessageForViewer(
  row: typeof proofChatMessages.$inferSelect,
  viewerIdentityId: string,
): SerializedChatMessage {
  return {
    id: row.id,
    conversationId: row.conversationId,
    senderIdentityId: row.senderIdentityId,
    senderDeviceId: row.senderDeviceId,
    recipientDeviceId: row.recipientDeviceId,
    messageKind: row.messageKind,
    hasProofSignature: row.hasProofSignature,
    envelopeJson: row.envelopeJson,
    // Never expose the sender's encrypted self-copy to anyone other than the sender
    senderCopyJson: row.senderIdentityId === viewerIdentityId ? (row.senderCopyJson ?? null) : null,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function listConversationMessages(params: {
  userId: string
  myIdentityId: string
  conversationId: string
  before?: string
  limit?: number
}) {
  const me = await loadOwnedActiveIdentity(params.userId, params.myIdentityId)
  if (!isUuid(params.conversationId)) throw new ProofError(404, 'conversation_not_found', 'Conversation not found')

  const [conv] = await db
    .select()
    .from(proofChatConversations)
    .where(eq(proofChatConversations.id, params.conversationId))
    .limit(1)
  if (!conv || (conv.identityAId !== me.id && conv.identityBId !== me.id)) {
    throw new ProofError(404, 'conversation_not_found', 'Conversation not found')
  }

  const limit = Math.max(1, Math.min(100, params.limit ?? 50))
  const beforeDate = params.before && !Number.isNaN(Date.parse(params.before)) ? new Date(params.before) : null

  const rows = await db
    .select()
    .from(proofChatMessages)
    .where(
      and(
        eq(proofChatMessages.conversationId, conv.id),
        ...(beforeDate ? [lt(proofChatMessages.createdAt, beforeDate)] : []),
      ),
    )
    .orderBy(desc(proofChatMessages.createdAt))
    .limit(limit)

  return {
    messages: rows.reverse().map((r) => serializeMessageForViewer(r, me.id)),
  }
}

export async function sendEncryptedMessage(params: {
  userId: string
  myIdentityId: string
  conversationId: string
  messageId: unknown
  senderDeviceId: unknown
  recipientDeviceId: unknown
  messageKind?: unknown
  hasProofSignature?: unknown
  envelopeJson: unknown
  senderCopyJson?: unknown
}) {
  const me = await loadOwnedActiveIdentity(params.userId, params.myIdentityId)
  if (!isUuid(params.conversationId)) throw new ProofError(404, 'conversation_not_found', 'Conversation not found')
  if (typeof params.messageId !== 'string' || !isUuid(params.messageId)) {
    throw new ProofError(400, 'invalid_message_id', 'messageId must be a valid UUID')
  }
  if (typeof params.senderDeviceId !== 'string' || !isUuid(params.senderDeviceId)) {
    throw new ProofError(400, 'invalid_sender_device', 'senderDeviceId must be a valid UUID')
  }
  if (typeof params.recipientDeviceId !== 'string' || !isUuid(params.recipientDeviceId)) {
    throw new ProofError(400, 'invalid_recipient_device', 'recipientDeviceId must be a valid UUID')
  }

  const messageKind: ProofChatMessageKind =
    typeof params.messageKind === 'string' && MESSAGE_KINDS.has(params.messageKind as ProofChatMessageKind)
      ? (params.messageKind as ProofChatMessageKind)
      : 'message'

  if (!params.envelopeJson || typeof params.envelopeJson !== 'object' || Array.isArray(params.envelopeJson)) {
    throw new ProofError(400, 'invalid_envelope', 'Encrypted message envelope is required')
  }
  const envStr = JSON.stringify(params.envelopeJson)
  if (envStr.length > MAX_ENVELOPE_BYTES) {
    throw new ProofError(413, 'envelope_too_large', 'Encrypted message envelope exceeds 96 KB limit')
  }

  let senderCopy: Record<string, unknown> | null = null
  if (params.senderCopyJson !== undefined && params.senderCopyJson !== null) {
    if (typeof params.senderCopyJson !== 'object' || Array.isArray(params.senderCopyJson)) {
      throw new ProofError(400, 'invalid_sender_copy', 'senderCopyJson must be an object')
    }
    if (JSON.stringify(params.senderCopyJson).length > MAX_ENVELOPE_BYTES) {
      throw new ProofError(413, 'sender_copy_too_large', 'Encrypted self-copy exceeds 96 KB limit')
    }
    senderCopy = params.senderCopyJson as Record<string, unknown>
  }

  const [conv] = await db
    .select()
    .from(proofChatConversations)
    .where(eq(proofChatConversations.id, params.conversationId))
    .limit(1)
  if (!conv || (conv.identityAId !== me.id && conv.identityBId !== me.id)) {
    throw new ProofError(404, 'conversation_not_found', 'Conversation not found')
  }
  if (conv.status === 'blocked') {
    throw new ProofError(403, 'conversation_blocked', 'This conversation is blocked')
  }
  if (conv.status === 'declined') {
    throw new ProofError(403, 'conversation_declined', 'This message request was declined')
  }

  const peerIdentityId = conv.identityAId === me.id ? conv.identityBId : conv.identityAId

  // Verify sender owns senderDeviceId and peer owns recipientDeviceId
  const [senderDev, recipientDev] = await Promise.all([
    db
      .select({ id: proofChatDevices.id })
      .from(proofChatDevices)
      .where(and(eq(proofChatDevices.id, params.senderDeviceId), eq(proofChatDevices.identityId, me.id), eq(proofChatDevices.status, 'active')))
      .limit(1),
    db
      .select({ id: proofChatDevices.id })
      .from(proofChatDevices)
      .where(and(eq(proofChatDevices.id, params.recipientDeviceId), eq(proofChatDevices.identityId, peerIdentityId), eq(proofChatDevices.status, 'active')))
      .limit(1),
  ])
  if (!senderDev[0]) throw new ProofError(403, 'sender_device_not_found', 'Active sender chat device not found')
  if (!recipientDev[0]) throw new ProofError(409, 'recipient_device_not_found', 'Recipient chat device is no longer active; refresh peer bundle')

  // Spam guard on pending message requests: initiator can send up to 3 intro messages until accepted
  if (conv.status === 'pending' && conv.initiatedByIdentityId === me.id) {
    const [{ cnt }] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(proofChatMessages)
      .where(eq(proofChatMessages.conversationId, conv.id))
    if (cnt >= MAX_PENDING_REQUEST_MESSAGES) {
      throw new ProofError(
        429,
        'pending_request_limit',
        'Wait for the recipient to accept your message request before sending more messages',
      )
    }
  }

  const now = new Date()
  const [inserted] = await db.transaction(async (tx) => {
    // If the recipient replies directly to a pending request, auto-accept the conversation
    const autoAccept = conv.status === 'pending' && conv.initiatedByIdentityId !== me.id
    const [msg] = await tx
      .insert(proofChatMessages)
      .values({
        id: params.messageId as string,
        conversationId: conv.id,
        senderIdentityId: me.id,
        senderDeviceId: params.senderDeviceId as string,
        recipientDeviceId: params.recipientDeviceId as string,
        messageKind,
        hasProofSignature: params.hasProofSignature === true,
        envelopeJson: params.envelopeJson as Record<string, unknown>,
        senderCopyJson: senderCopy,
        createdAt: now,
      })
      .returning()

    await tx
      .update(proofChatConversations)
      .set({
        lastMessageAt: now,
        updatedAt: now,
        ...(autoAccept ? { status: 'accepted' as const } : {}),
      })
      .where(eq(proofChatConversations.id, conv.id))

    return [msg]
  })

  const forRecipient = serializeMessageForViewer(inserted, peerIdentityId)
  const forSender = serializeMessageForViewer(inserted, me.id)

  await Promise.all([
    emitChatEvent([peerIdentityId], { type: 'message_created', conversationId: conv.id, message: forRecipient }),
    emitChatEvent([me.id], { type: 'message_created', conversationId: conv.id, message: forSender }),
  ])

  return { message: forSender }
}
