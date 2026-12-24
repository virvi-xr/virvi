import { constants, accessSync } from 'node:fs'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { pinWorldScenes, type MultiSceneWorld } from '@virvixr/shared'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { db } from '../db/connection.js'
import { locationSetups, scenes, worldCastRelays as relays } from '../db/schema.js'
import { getWorldsClient } from '../services/dcl/worlds-client.js'

export type Relay = typeof relays.$inferSelect
type Grant = Relay['grants'][string]
const keyPattern = /^[A-Za-z0-9_-]{8,512}$/
const fourDays = 4 * 86_400_000

// The hosting installation opts in separately from the World owner. No shared
// auth/JWT key, fallback key or user-selectable executable.
export function relayRuntime() {
  const hex = process.env.VIRVI_CAST_RELAY_KEY
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) return
  const file = process.env.VIRVI_CAST_RELAY_BIN || '/app/virvi-cast-relay'
  try { accessSync(file, constants.X_OK) } catch { return }
  return { file, key: Buffer.from(hex, 'hex') }
}

export async function currentLayout(layout: MultiSceneWorld) {
  const items = await getWorldsClient().getWorldEntities(layout.world)
  return pinWorldScenes(layout, items.flatMap(item => {
    const base = item.metadata.scene?.base
    return base && item.pointers.includes(base) ? [{ base, sceneId: item.id }] : []
  }))
}

export async function ownsRelay(wallet: string, userId: string, world: string) {
  const [wallets, access] = await Promise.all([verifiedWalletsOf(userId), getWorldsClient().getDeployers(world)])
  return wallets.includes(wallet) && access.owner?.toLowerCase() === wallet
}

const aad = (relay: Relay, part: string, grant: Omit<Grant, 'box'>) =>
  Buffer.from(JSON.stringify([relay.generation, relay.setupId, relay.ownerId, relay.wallet, part, grant.entity, grant.expiresAt]))

function seal(key: Buffer, relay: Relay, part: string, entity: string, expiresAt: number, token: string): Grant {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(relay, part, { entity, expiresAt }))
  const content = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return { entity, expiresAt, box: Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64') }
}

export function readGrant(key: Buffer, relay: Relay, part: string, entity: string, now = Date.now()) {
  const grant = relay.grants[part]
  if (!grant || grant.entity !== entity || grant.expiresAt <= now) return
  try {
    const buf = Buffer.from(grant.box, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
    decipher.setAAD(aad(relay, part, grant))
    decipher.setAuthTag(buf.subarray(12, 28))
    const token = Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8')
    if (keyPattern.test(token)) return token
  } catch { /* A replaced installation key needs a fresh signed pairing. */ }
}

// Validate with Gatekeeper itself. Never send a key in a URL or follow a redirect.
// A real key for a different scene of this same World is still the wrong key.
async function accepts(key: string, world: string, entity: string) {
  try {
    const reply = await fetch('https://comms-gatekeeper.decentraland.org/cast/streamer-token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(9000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: key, identity: 'Virvi relay' }),
    })
    if (!reply.ok) return false
    const body = await reply.json() as { roomId?: string; identity?: string; token?: string }
    const room = /^world-(?:[a-z0-9]+-)*?scene-room-(.+)-([a-z0-9]+)$/i.exec(body.roomId ?? '')
    return !!body.token && /^stream:[^:]+:[a-f0-9-]{36}$/i.test(body.identity ?? '') &&
      room?.[1].toLowerCase() === world && room[2].toLowerCase() === entity.toLowerCase()
  } catch { return false }
}

export async function storeGrant(relay: Relay, layout: MultiSceneWorld, part: string, entity: string, data: unknown) {
  const runtime = relayRuntime()
  if (!runtime || !data || typeof data !== 'object' || Object.keys(data).length !== 2) return false
  const { key, expiresAt } = data as { key: unknown; expiresAt: unknown }
  if (typeof key !== 'string' || !keyPattern.test(key) || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) ||
      expiresAt <= Date.now() || expiresAt > Date.now() + fourDays + 60_000) return false
  if (!await ownsRelay(relay.wallet, relay.ownerId, layout.world) || !await accepts(key, layout.world, entity)) return false
  const grant = seal(runtime.key, relay, part, entity, expiresAt, key)
  // Pairing happens concurrently in adjacent scenes. Lock only after the
  // external checks, and re-check authorization after a disable/re-enable.
  return db.transaction(async tx => {
    const [row] = await tx.select({ relay: relays }).from(relays)
      .innerJoin(locationSetups, eq(locationSetups.id, relays.setupId))
      .innerJoin(scenes, eq(scenes.id, locationSetups.virviSceneId))
      .where(and(eq(relays.generation, relay.generation), eq(relays.setupId, relay.setupId),
        eq(scenes.ownerId, relay.ownerId), isNull(scenes.deletedAt), isNull(locationSetups.endedAt)))
      .for('update', { of: relays })
    if (!row || expiresAt <= Date.now()) return false
    const current = row.relay
    if (readGrant(runtime.key, current, part, entity) === key) return true
    await tx.update(relays).set({ grants: { ...current.grants, [part]: grant }, parts: {}, state: 'pairing' })
      .where(eq(relays.setupId, relay.setupId))
    return true
  })
}

export async function relayStatus(setupId: string, layout: MultiSceneWorld | null, canManage: boolean) {
  const runtime = relayRuntime()
  const relay = await db.query.worldCastRelays.findFirst({ where: eq(relays.setupId, setupId) })
  const now = Date.now()
  const active = (relay?.leaseUntil?.getTime() ?? 0) > now
  const parts = (layout?.scenes ?? []).map(({ id }) => {
    const grant = relay?.grants[id]
    const present = runtime && grant && readGrant(runtime.key, relay!, id, grant.entity, now)
    return { id, state: present ? (active && relay?.parts[id] || 'paired') : 'missing',
      expiresAt: present ? new Date(grant!.expiresAt).toISOString() : null }
  })
  const state = !relay ? 'disabled' : !runtime ? 'paused' : parts.some(p => p.state === 'missing') ? 'pairing'
    : active || relay.state === 'failed' || relay.state === 'paused' ? relay.state : 'starting'
  return { available: !!runtime, canManage, enabled: !!relay, state, parts }
}
