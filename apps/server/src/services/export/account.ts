/**
 * LIV-249: everything an account owns, in plain JSON and CSV, so leaving Virvi needs no one's help.
 *
 * What's in it (see README.md written into the zip, and the docs page "Export your data"):
 * - account.json: the account and how it signs in (wallets, email), never a password hash or token
 * - scenes/<id>/scene.json: each scene with its presets, elements, instances, rules, schedules, where it deploys,
 *   and its code versions' source files; scenes/<id>/elements.csv flattens the elements
 * - events.json / events.csv, beats.json, beats/<id>/attendance.csv (the claimants the host already sees), giveaways.json,
 *   my-beats.csv (the BEATs this account claimed)
 * - media.json and assets.csv: the asset manifest, every file the account uploaded with its public URL and size
 * - manifest.json: every file above with its size and SHA-256, so a copy can be checked
 *
 * Secrets never leave: password hashes, API keys and their hashes, world keys, giveaway wallet keys, build tokens,
 * storage keys. Only rows this account owns are included, not scenes or events it was invited to.
 */
import { createHash } from 'node:crypto'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../../db/connection.js'
import { trackingGaps } from '../../beats/tracking.js'
import {
  beatClaims, beatContracts, beats, dclWorldDestinations, eventSceneLinks, events, giveawayItems, giveaways, hyperfyWorlds, mediaAssets,
  sceneCodeVersions, sceneElementInstances, sceneElements, scenePresetSchedules, scenePresets, sceneRules, scenes,
  userAuthMethods, users,
} from '../../db/schema.js'

export const EXPORT_FORMAT = 'virvi-account-export'
export const EXPORT_VERSION = 1

/** Columns never exported, whichever table they're in. */
const SECRET = new Set([
  'credentialHash', 'keyHash', 'worldSecretHash', 'adminCodeEnc', 'walletKeyEnc', 'buildTokenHash', 'buildMachineId',
  'storageKey', 'thumbnailKey', 'bundleKey', 'networkSalt', 'installKeyId',
  'secretEnc', 'secretHash', 'passwordHash', 'signingSecret', 'webhookSecret',
])

/** A row without its secret columns. */
export function clean<T extends Record<string, unknown>>(row: T): Partial<T> {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !SECRET.has(k))) as Partial<T>
}

/** RFC 4180 CSV: a header row, then one row each; dates as ISO, objects as JSON. */
export function toCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return ''
    const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v)
    // A leading =, +, - or @ (even after spaces/newlines) would run as a formula in a spreadsheet: a quote mark keeps it text
    const safe = /^[ \t\r\n]*[=+\-@]|^[\t\r\n]/.test(s) ? `'${s}` : s
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  return [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n'
}

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n'
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

export interface ManifestEntry { path: string; bytes: number; sha256: string }
export interface ExportManifest {
  format: typeof EXPORT_FORMAT
  version: number
  createdAt: string
  accountId: string
  counts: Record<string, number>
  files: ManifestEntry[]
}

/** The account's export, path to bytes, ending with manifest.json. Null when the account doesn't exist. */
export async function buildAccountExport(userId: string, now = new Date()): Promise<Map<string, Uint8Array> | null> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) })
  if (!user) return null
  const text = new Map<string, string>()

  const methods = await db.select().from(userAuthMethods).where(eq(userAuthMethods.userId, userId))
  const { trialIpHash: _ip, trialDeviceHash: _dev, ...account } = user
  text.set('account.json', json({ ...clean(account), signIn: methods.map((m) => clean({ type: m.type, identifier: m.identifier, linkedAt: m.linkedAt ?? m.createdAt })) }))

  // ── Scenes ──
  const ownScenes = await db.select().from(scenes).where(and(eq(scenes.ownerId, userId), isNull(scenes.deletedAt))).orderBy(asc(scenes.createdAt))
  for (const s of ownScenes) {
    const presets = await db.select().from(scenePresets).where(eq(scenePresets.sceneId, s.id)).orderBy(asc(scenePresets.createdAt))
    const presetIds = presets.map((p) => p.id)
    const elements = presetIds.length ? await db.select().from(sceneElements).where(inArray(sceneElements.presetId, presetIds)).orderBy(asc(sceneElements.createdAt)) : []
    const elementIds = elements.map((e) => e.id)
    const instances = elementIds.length ? await db.select().from(sceneElementInstances).where(inArray(sceneElementInstances.elementId, elementIds)).orderBy(asc(sceneElementInstances.createdAt)) : []
    const rules = presetIds.length ? await db.select().from(sceneRules).where(inArray(sceneRules.presetId, presetIds)) : []
    const schedules = await db.select().from(scenePresetSchedules).where(eq(scenePresetSchedules.sceneId, s.id))
    const destinations = await db.select().from(dclWorldDestinations).where(eq(dclWorldDestinations.sceneId, s.id))
    const worlds = await db.select().from(hyperfyWorlds).where(eq(hyperfyWorlds.sceneId, s.id))
    const code = await db.select().from(sceneCodeVersions).where(eq(sceneCodeVersions.sceneId, s.id)).orderBy(asc(sceneCodeVersions.version))
    text.set(`scenes/${s.id}/scene.json`, json({
      scene: clean(s),
      presets: presets.map((p) => ({
        ...clean(p),
        elements: elements.filter((e) => e.presetId === p.id).map((e) => ({ ...clean(e), instances: instances.filter((i) => i.elementId === e.id).map(clean) })),
        rules: rules.filter((r) => r.presetId === p.id).map(clean),
      })),
      schedules: schedules.map(clean),
      decentraland: destinations.map((d) => clean({ id: d.id, kind: d.kind, worldName: d.worldName, base: d.base, parcels: d.parcels, ownerWallet: d.ownerWallet, mode: d.mode, spawn: d.spawn, lastEntityId: d.lastEntityId, adopted: d.adopted })),
      hyperfy: worlds.map((w) => clean({ id: w.id, name: w.name, kind: w.kind, slug: w.slug, address: w.address, keyPrefix: w.keyPrefix, appVersion: w.appVersion, status: w.status })),
      code: code.map((v) => clean({ version: v.version, message: v.message, files: v.files, buildStatus: v.buildStatus, createdAt: v.createdAt })),
    }))
    text.set(`scenes/${s.id}/elements.csv`, toCsv(
      ['presetId', 'presetName', 'elementId', 'type', 'name', 'customId', 'enabled', 'instances', 'properties'],
      elements.map((e) => ({
        presetId: e.presetId, presetName: presets.find((p) => p.id === e.presetId)?.name, elementId: e.id, type: e.type, name: e.name,
        customId: e.customId, enabled: e.enabled, instances: instances.filter((i) => i.elementId === e.id).length, properties: e.properties,
      })),
    ))
  }

  // ── Events ──
  const ownEvents = await db.select().from(events).where(eq(events.ownerId, userId)).orderBy(asc(events.startTime))
  const links = ownEvents.length ? await db.select().from(eventSceneLinks).where(inArray(eventSceneLinks.eventId, ownEvents.map((e) => e.id))) : []
  text.set('events.json', json(ownEvents.map((e) => ({ ...clean(e), sceneIds: links.filter((l) => l.eventId === e.id).map((l) => l.sceneId) }))))
  text.set('events.csv', toCsv(['id', 'name', 'startTime', 'endTime', 'timezone', 'listedPublic', 'goUrl', 'description'], ownEvents))

  // ── BEATs: the ones this account issued, its custom contracts, with consented attendance; and the ones it claimed ──
  const ownBeatContracts = await db.select().from(beatContracts).where(eq(beatContracts.ownerUserId, userId)).orderBy(asc(beatContracts.createdAt))
  text.set('beat-contracts.json', json(ownBeatContracts.map(clean)))
  const ownBeats = await db.select().from(beats).where(eq(beats.ownerUserId, userId)).orderBy(asc(beats.startsAt))
  text.set('beats.json', json(ownBeats.map(clean)))
  for (const b of ownBeats) {
    // The same claimants the host sees on the BEAT's page: not one its visitor asked to delete, nor a deleted visitor's
    // wallet-only tombstone (listClaimants)
    const claims = await db.select().from(beatClaims)
      .where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.deleteRequested, false), sql`not (${beatClaims.status} = 'removed' and ${beatClaims.userId} is null)`))
      .orderBy(asc(beatClaims.createdAt))
    text.set(`beats/${b.id}/attendance.csv`, toCsv(['wallet', 'displayName', 'status', 'source', 'claimedAt', 'mintedAt', 'mintTx', 'reissueTx', 'secondsBridged'], claims))
    // LIV-252: when no Virvi server was watching attendance, so time across these may be short
    text.set(`beats/${b.id}/tracking-gaps.csv`, toCsv(['startedAt', 'endedAt'], await trackingGaps(b.id)))
  }
  const mine = await db.select({ claim: beatClaims, beat: { name: beats.name, chain: beats.chain, tokenId: beats.tokenId, contractAddress: beats.contractAddress } })
    .from(beatClaims).innerJoin(beats, eq(beats.id, beatClaims.beatId)).where(eq(beatClaims.userId, userId)).orderBy(asc(beatClaims.createdAt))
  text.set('my-beats.csv', toCsv(
    ['beat', 'chain', 'contractAddress', 'tokenId', 'wallet', 'status', 'claimedAt', 'mintedAt', 'mintTx'],
    mine.map((r) => ({ ...r.claim, beat: r.beat.name, chain: r.beat.chain, contractAddress: r.beat.contractAddress, tokenId: r.beat.tokenId })),
  ))

  // ── Giveaways (the wallet's key never leaves) ──
  const ownGiveaways = await db.select().from(giveaways).where(and(eq(giveaways.ownerId, userId), isNull(giveaways.deletedAt)))
  const items = ownGiveaways.length ? await db.select().from(giveawayItems).where(inArray(giveawayItems.giveawayId, ownGiveaways.map((g) => g.id))) : []
  text.set('giveaways.json', json(ownGiveaways.map((g) => ({ ...clean(g), items: items.filter((i) => i.giveawayId === g.id).map(clean) }))))

  // ── Media: the asset manifest ──
  const media = await db.select().from(mediaAssets).where(eq(mediaAssets.ownerId, userId)).orderBy(asc(mediaAssets.createdAt))
  text.set('media.json', json(media.map(clean)))
  text.set('assets.csv', toCsv(['id', 'filename', 'contentType', 'sizeBytes', 'folder', 'status', 'publicUrl', 'createdAt'], media))

  text.set('README.md', readme(user.displayName ?? user.email ?? userId, now))

  const files = new Map<string, Uint8Array>()
  for (const [path, s] of text) files.set(path, new TextEncoder().encode(s))
  const manifest: ExportManifest = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    createdAt: now.toISOString(),
    accountId: userId,
    counts: { scenes: ownScenes.length, events: ownEvents.length, beats: ownBeats.length, beatContracts: ownBeatContracts.length, giveaways: ownGiveaways.length, media: media.length },
    files: [...files].map(([path, b]) => ({ path, bytes: b.byteLength, sha256: sha256(b) })),
  }
  files.set('manifest.json', new TextEncoder().encode(json(manifest)))
  return files
}

function readme(who: string, now: Date): string {
  return `# Virvi export

Everything the Virvi account "${who}" owned on ${now.toISOString()}, in plain JSON and CSV.

- account.json: the account and how it signs in
- scenes/<scene id>/scene.json: a scene with its presets, elements, instances, rules, schedules, where it deploys,
  and the source files of its code versions; elements.csv beside it lists the elements
- events.json, events.csv: events
- beats.json: the BEATs you issued; beat-contracts.json: your custom BEAT contracts; beats/<beat id>/attendance.csv: their claimants, as on the BEAT's page
- my-beats.csv: the BEATs you claimed
- giveaways.json: giveaways and their items
- media.json, assets.csv: every file you uploaded, with its public address and size. Download the ones you want
  from those addresses before you delete your account.
- manifest.json: every file here with its size and SHA-256. Check a copy with: shasum -a 256 <file>

Not included: scenes and events you were invited to (their owners export them), and secrets such as API keys,
world keys and giveaway wallet keys. Times are UTC (ISO 8601). Read more at https://virvi.io/docs/dashboard/export-your-data/
`
}
