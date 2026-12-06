/**
 * LIV-249: bringing a Virvi export (services/export/account.ts) into a self-hosted Virvi, as the signed-in account's own.
 *
 * The file is the person's, so nothing in it is trusted: each file must match the manifest's SHA-256, only known
 * columns are copied (never an owner, organisation, deletion mark, or anything Virvi works out for itself), and every
 * row gets a new id, with the export's ids swapped for the new ones wherever they appear (a rule's items, a selector's
 * options, a copy's parent). It all goes in one transaction: a file that fails anywhere imports nothing.
 *
 * Imported: scenes (presets, items and their copies, rules, preset schedules, code versions' source) and events with
 * their scenes. Not imported: where scenes deploy (connect them again, from the new server), BEATs and giveaways (they
 * live on the blockchain and in their own wallets), uploaded files (items keep pointing at their old addresses).
 */
import { createHash, randomUUID } from 'node:crypto'
import { unzipSync } from 'fflate'
import { eq } from 'drizzle-orm'
import { checkClickEvent } from '@virvixr/shared'
import { db } from '../../db/connection.js'
import {
  eventSceneLinks, events, sceneCodeVersions, sceneElementInstances, sceneElements, scenePresetSchedules, scenePresets,
  sceneRules, scenes,
} from '../../db/schema.js'
import { EXPORT_FORMAT, EXPORT_VERSION, type ExportManifest } from './account.js'
import { checkFiles } from '../../scene-code/files.js'

export class ImportError extends Error {
  constructor(public code: string, message: string) { super(message) }
}

/** Caps on what one import may hold. */
export const IMPORT_LIMITS = { zipBytes: 50 * 1024 * 1024, unzippedBytes: 200 * 1024 * 1024, files: 5000, scenes: 500, events: 5000, elements: 20_000 }

type Row = Record<string, unknown>
const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)

/** Reads and checks the zip: its files, by path, once each matches the manifest. */
export function readExport(zip: Uint8Array): Map<string, string> {
  if (zip.byteLength > IMPORT_LIMITS.zipBytes) throw new ImportError('too_big', 'That file is over 50 MB.')
  let total = 0
  let count = 0
  let raw: Record<string, Uint8Array>
  try {
    raw = unzipSync(zip, {
      // Sizes are checked before anything is unpacked: a small zip can't unpack into gigabytes
      filter: (f) => {
        count++
        if (!Number.isFinite(f.originalSize) || !Number.isFinite(f.size) || f.originalSize < 0 || f.size < 0) {
          throw new ImportError('not_zip', "That isn't a zip file.")
        }
        total += f.compression === 0 ? Math.max(f.originalSize, f.size) : f.originalSize
        if (count > IMPORT_LIMITS.files || total > IMPORT_LIMITS.unzippedBytes) throw new ImportError('too_big', 'That export unpacks to more than Virvi can import at once.')
        return true
      },
    })
  } catch (e) {
    if (e instanceof ImportError) throw e
    throw new ImportError('not_zip', "That isn't a zip file.")
  }
  let actualTotal = 0
  for (const bytes of Object.values(raw)) {
    actualTotal += bytes.byteLength
    if (actualTotal > IMPORT_LIMITS.unzippedBytes) throw new ImportError('too_big', 'That export unpacks to more than Virvi can import at once.')
  }
  const text = (b: Uint8Array) => new TextDecoder().decode(b)
  if (!Object.prototype.hasOwnProperty.call(raw, 'manifest.json')) throw new ImportError('not_export', "That zip isn't a Virvi export: it has no manifest.json.")
  let manifest: ExportManifest
  try { manifest = JSON.parse(text(raw['manifest.json'])) } catch { throw new ImportError('not_export', "manifest.json isn't readable.") }
  if (manifest?.format !== EXPORT_FORMAT) throw new ImportError('not_export', "That zip isn't a Virvi export.")
  if (typeof manifest.version !== 'number' || !Number.isInteger(manifest.version) || manifest.version < 1) {
    throw new ImportError('not_export', "That zip isn't a Virvi export.")
  }
  if (manifest.version > EXPORT_VERSION) throw new ImportError('newer_export', 'That export is from a newer Virvi. Update this server, then try again.')
  if (!Array.isArray(manifest.files)) throw new ImportError('not_export', 'manifest.json lists no files.')
  if (manifest.files.length > IMPORT_LIMITS.files) throw new ImportError('too_big', 'That export lists more files than Virvi can import at once.')
  const out = new Map<string, string>()
  for (const f of manifest.files) {
    const bytes = typeof f?.path === 'string' && Object.prototype.hasOwnProperty.call(raw, f.path) ? raw[f.path] : undefined
    if (!bytes) throw new ImportError('damaged', `The export is missing ${String(f?.path)}.`)
    if (typeof f.sha256 !== 'string' || createHash('sha256').update(bytes).digest('hex') !== f.sha256) {
      throw new ImportError('damaged', `${f.path} doesn't match its checksum: the export was changed or damaged.`)
    }
    out.set(f.path, text(bytes))
  }
  return out
}

const MAX_REMAP_DEPTH = 32
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Every string anywhere in `v` that's one of the export's ids, swapped for the new id. */
export function remapIds<T>(v: T, ids: Map<string, string>, depth = 0): T {
  if (depth > MAX_REMAP_DEPTH) throw new ImportError('damaged', 'Export data is nested too deeply.')
  if (typeof v === 'string') return (ids.get(v) ?? v) as T
  if (Array.isArray(v)) return v.map((x) => remapIds(x, ids, depth + 1)) as T
  if (isObj(v)) {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      const nextKey = ids.get(k) ?? k
      if (FORBIDDEN_KEYS.has(nextKey)) continue
      out[nextKey] = remapIds(x, ids, depth + 1)
    }
    return out as T
  }
  return v
}

const str = (v: unknown, max = 10_000): string | null => (typeof v === 'string' ? v.slice(0, max) : null)
const safeThumbnailUrl = (v: unknown): string | null => {
  const s = str(v, 2000)?.trim()
  if (!s || /[\x00-\x1f\x7f\\]/.test(s)) return null
  if (s.startsWith('/') && !s.startsWith('//')) return s
  try {
    const u = new URL(s)
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? s : null
  } catch {
    return null
  }
}
const safeClickEvent = (v: unknown, ids: Map<string, string>) => {
  if (v === undefined || v === null) return null
  const remapped = remapIds(v, ids)
  const checked = checkClickEvent(remapped)
  return checked.ok ? checked.value : null
}
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)
const json = (v: unknown) => (v === undefined ? null : v)
const date = (v: unknown): Date | null => {
  const d = typeof v === 'string' ? new Date(v) : null
  return d && !Number.isNaN(d.getTime()) ? d : null
}
const list = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isObj) : [])

export interface ImportResult { scenes: number; events: number; elements: number; skipped: string[] }

/** Imports a checked export (readExport) as `userId`'s, all or nothing. */
export async function importExport(files: Map<string, string>, userId: string): Promise<ImportResult> {
  const parse = (path: string): unknown => {
    try { return JSON.parse(files.get(path)!) } catch { throw new ImportError('damaged', `${path} isn't readable.`) }
  }
  const sceneFiles = [...files.keys()].filter((p) => /^scenes\/[^/]+\/scene\.json$/.test(p))
  if (sceneFiles.length > IMPORT_LIMITS.scenes) throw new ImportError('too_big', `That export has more than ${IMPORT_LIMITS.scenes} scenes.`)
  const sceneDocs = sceneFiles.map((p) => parse(p)).filter(isObj)
  const eventRows = files.has('events.json') ? list(parse('events.json')) : []
  if (eventRows.length > IMPORT_LIMITS.events) throw new ImportError('too_big', `That export has more than ${IMPORT_LIMITS.events} events.`)

  // A new id for every row the export names
  const ids = new Map<string, string>()
  const fresh = (old: unknown) => {
    if (typeof old !== 'string' || !old) throw new ImportError('damaged', 'A row in the export has no id.')
    if (!ids.has(old)) ids.set(old, randomUUID())
    return ids.get(old)!
  }
  let elementCount = 0
  for (const doc of sceneDocs) {
    fresh((doc.scene as Row | undefined)?.id)
    for (const p of list(doc.presets)) {
      fresh(p.id)
      for (const e of list(p.elements)) {
        fresh(e.id)
        elementCount++
        for (const i of list(e.instances)) fresh(i.id)
      }
      for (const r of list(p.rules)) fresh(r.id)
    }
    for (const s of list(doc.schedules)) fresh(s.id)
  }
  for (const e of eventRows) fresh(e.id)
  if (elementCount > IMPORT_LIMITS.elements) throw new ImportError('too_big', `That export has more than ${IMPORT_LIMITS.elements} items.`)
  const id = (old: unknown) => (typeof old === 'string' ? ids.get(old) ?? null : null)

  const skipped: string[] = []
  const now = new Date()
  try {
    await db.transaction(async (tx) => {
      for (const e of eventRows) {
        const start = date(e.startTime)
        const end = date(e.endTime)
        if (!start || !end) throw new ImportError('damaged', `The event "${str(e.name, 80)}" has no start or end time.`)
        await tx.insert(events).values({
          id: id(e.id)!, ownerId: userId, name: str(e.name, 500) ?? 'Event', description: str(e.description), startTime: start, endTime: end,
          timezone: str(e.timezone, 100) ?? undefined, createdAt: now, updatedAt: now,
        })
      }
      for (const doc of sceneDocs) {
        const s = doc.scene as Row
        const sceneId = id(s.id)!
        await tx.insert(scenes).values({ id: sceneId, ownerId: userId, name: str(s.name, 500) ?? 'Imported scene', description: str(s.description), thumbnailUrl: safeThumbnailUrl(s.thumbnailUrl), createdAt: now, updatedAt: now })
        for (const p of list(doc.presets)) {
          await tx.insert(scenePresets).values({ id: id(p.id)!, sceneId, name: str(p.name, 500) ?? 'Preset', locale: str(p.locale, 20) ?? undefined })
          for (const e of list(p.elements)) {
            await tx.insert(sceneElements).values({
              id: id(e.id)!, presetId: id(p.id)!, type: str(e.type, 40) as never, name: str(e.name, 500) ?? '', enabled: bool(e.enabled, true),
              customId: str(e.customId, 200), customRendering: bool(e.customRendering, false), clickEvent: safeClickEvent(json(e.clickEvent), ids) as never,
              properties: remapIds(json(e.properties) ?? {}, ids) as never,
            })
          }
          // Copies after their items, parents before children
          const instances: Row[] = list(p.elements).flatMap((e) => list(e.instances).map((i): Row => ({ ...i, elementId: e.id })))
          const done = new Set<unknown>()
          const pending = [...instances]
          while (pending.length) {
            const i = pending.findIndex((x) => !x.parentInstanceId || done.has(x.parentInstanceId) || !ids.has(String(x.parentInstanceId)))
            const [x] = pending.splice(i < 0 ? 0 : i, 1)
            await tx.insert(sceneElementInstances).values({
              id: id(x.id)!, elementId: id(x.elementId)!, enabled: bool(x.enabled, true), customId: str(x.customId, 200), customRendering: bool(x.customRendering, false),
              position: json(x.position) as never, rotation: json(x.rotation) as never, scale: json(x.scale) as never, clickEvent: safeClickEvent(json(x.clickEvent), ids) as never,
              parentInstanceId: id(x.parentInstanceId), withCollisions: bool(x.withCollisions, true), properties: remapIds(json(x.properties) ?? {}, ids) as never,
            })
            done.add(x.id)
          }
          for (const r of list(p.rules)) {
            await tx.insert(sceneRules).values({
              id: id(r.id)!, presetId: id(p.id)!, name: str(r.name, 200) ?? 'Rule', enabled: bool(r.enabled, true),
              trigger: remapIds(json(r.trigger), ids) as never, actions: remapIds(json(r.actions) ?? [], ids) as never,
            })
          }
        }
        const active = id(s.activePresetId) ?? id(list(doc.presets)[0]?.id)
        if (active) await tx.update(scenes).set({ activePresetId: active }).where(eq(scenes.id, sceneId))
        for (const sc of list(doc.schedules)) {
          if (!id(sc.presetId)) { skipped.push(`a schedule in "${str(s.name, 80)}" for a preset the export doesn't have`); continue }
          await tx.insert(scenePresetSchedules).values({
            id: id(sc.id)!, sceneId, presetId: id(sc.presetId)!, recurrence: str(sc.recurrence, 20) as never, startDate: str(sc.startDate, 20)!, startTime: str(sc.startTime, 10)!,
            weekdays: Array.isArray(sc.weekdays) ? sc.weekdays.filter((d): d is number => Number.isInteger(d)) : [], durationMinutes: sc.durationMinutes as never,
            timezone: str(sc.timezone, 100) ?? 'UTC', returnToPresetId: id(sc.returnToPresetId), enabled: bool(sc.enabled, true), eventId: id(sc.eventId), createdBy: userId,
          })
        }
        // Code versions come back as source; the next build makes them deployable again
        for (const v of list(doc.code)) {
          if (!Number.isInteger(v.version) || !isObj(v.files)) continue
          const filesOf = Object.fromEntries(Object.entries(v.files).filter(([, t]) => typeof t === 'string')) as Record<string, string>
          const problems = checkFiles(filesOf)
          if (problems.length > 0) throw new ImportError('damaged', `Scene code version ${v.version} has invalid files: ${problems[0].message}`)
          await tx.insert(sceneCodeVersions).values({ sceneId, version: v.version as number, files: filesOf, message: str(v.message, 500) ?? '', authorId: userId, buildStatus: 'unavailable' })
        }
        if (list(doc.decentraland).length || list(doc.hyperfy).length) skipped.push(`where "${str(s.name, 80)}" deploys: connect it again from this server`)
      }
      for (const e of eventRows) {
        for (const sid of Array.isArray(e.sceneIds) ? e.sceneIds : []) {
          if (id(sid)) await tx.insert(eventSceneLinks).values({ eventId: id(e.id)!, sceneId: id(sid)! })
        }
      }
    })
  } catch (e) {
    if (e instanceof ImportError) throw e
    // A row the database refused: nothing was imported
    console.warn('[import] refused:', (e as Error)?.message?.slice(0, 200))
    throw new ImportError('damaged', "Part of that export couldn't be imported, so nothing was. Check it came from Virvi unchanged.")
  }
  if (files.has('beats.json') && list(parse('beats.json')).length) skipped.push('BEATs: they stay on the blockchain and on the server that issued them')
  if (files.has('giveaways.json') && list(parse('giveaways.json')).length) skipped.push('giveaways: their wallets stay with the server that made them')
  return { scenes: sceneDocs.length, events: eventRows.length, elements: elementCount, skipped }
}
