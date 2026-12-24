import { randomUUID } from 'node:crypto'
import { and, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { isDclStream, type MultiSceneWorld } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { accessGrants, analyticsScenes, bookings, locationSetups, sceneElements, scenes, venues, worldCastRelays as relays } from '../db/schema.js'
import { liveWindowEnd } from '../auth/permissions.js'
import { currentLayout, ownsRelay, readGrant, relayRuntime, type Relay } from './cast-access.js'
import { runWorker, type Worker, type RelayEvent } from './cast-worker.js'
import { recordStreamReport } from './dcl-stream.js'

const TICK = 4_000
const LEASE = 25_000
const RECHECK = 60_000
const BACKOFF = 30_000
const MAX_WORKERS = 8

async function program(sceneId: string, preset: string | null, now: Date) {
  const [live] = await db.select({ booking: bookings, venue: venues }).from(bookings)
    .innerJoin(venues, eq(venues.id, bookings.venueId))
    .where(and(eq(venues.sceneId, sceneId), eq(bookings.status, 'live')))
  const bookingId = live?.booking.id ?? null
  const off = { active: false, bookingId, until: 0 }
  if (!preset) return off
  const screens = await db.select().from(sceneElements).where(and(eq(sceneElements.presetId, preset),
    eq(sceneElements.type, 'video'), eq(sceneElements.enabled, true)))
  const native = screens.filter(s => {
    const p = s.properties as Record<string, unknown> | null
    return p?.enableLiveStream === true && isDclStream(p.liveSrc)
  })
  if (!native.length) return off
  if (!live) return { active: true, bookingId, until: Infinity }
  // No new rights for renters. Honor the live booking, private copy of the
  // screen, current screen permission and end of the grant (including grace).
  if (preset !== live.booking.bookingPresetId ||
      !native.some(s => live.venue.rentableElementIds.includes(s.clonedFromId ?? s.id))) return off
  const grants = await db.select().from(accessGrants).where(and(eq(accessGrants.bookingId, live.booking.id),
    eq(accessGrants.sceneId, sceneId), isNull(accessGrants.revokedAt), lte(accessGrants.validFrom, now), gt(accessGrants.validUntil, now)))
  const authorized = grants.filter(grant => grant.scopes.includes('screens'))
  const until = Math.min(liveWindowEnd(live.booking, live.venue.rules).getTime(), ...authorized.map(g => g.validUntil.getTime()))
  return { active: !!authorized.length && until > now.getTime(), bookingId, until }
}

type Job = {
  stop: () => void; expires: NodeJS.Timeout; event: RelayEvent
  fingerprint: string; bookingId: string | null; notified?: boolean; reportedAt?: number; degradedAt?: number
}

// One short database lease per setup across all Railway replicas. No process
// may keep forwarding on a lost lease or indefinitely during a DB outage.
export class CastSupervisor {
  private readonly id = randomUUID()
  private jobs = new Map<string, Job>()
  private verified = new Map<string, { layout: MultiSceneWorld; until: number }>()
  private retries = new Map<string, number>()
  private checking = new Set<string>()
  private closed = false
  constructor(private launch: Worker = runWorker) {}

  private stop(generation: string) {
    const job = this.jobs.get(generation)
    if (job) {
      this.jobs.delete(generation)
      clearTimeout(job.expires)
      job.stop()
    }
  }

  close() {
    this.closed = true
    for (const id of this.jobs.keys()) this.stop(id)
  }

  async tick() {
    if (this.closed) return
    try {
      const rows = await db.select({
        relay: relays, layout: locationSetups.worldLayout, ended: locationSetups.endedAt,
        world: analyticsScenes.worldName, owner: scenes.ownerId, deleted: scenes.deletedAt,
        sceneId: scenes.id, preset: scenes.activePresetId,
      }).from(relays).innerJoin(locationSetups, eq(relays.setupId, locationSetups.id))
        .innerJoin(analyticsScenes, eq(analyticsScenes.id, locationSetups.analyticsSceneId))
        .innerJoin(scenes, eq(scenes.id, locationSetups.virviSceneId))
      const active = new Set(rows.map(r => r.relay.generation))
      for (const id of this.jobs.keys()) if (!active.has(id)) this.stop(id)
      for (const map of [this.verified, this.retries]) for (const id of map.keys()) if (!active.has(id)) map.delete(id)
      await Promise.all(rows.map(async row => {
        const { relay, layout, sceneId } = row
        const id = relay.generation
        if (this.closed || this.checking.has(id)) return
        const now = Date.now()
        const same = and(eq(relays.setupId, relay.setupId), eq(relays.generation, id))
        if (relay.lease && relay.lease !== this.id && relay.leaseUntil && +relay.leaseUntil > now) {
          this.stop(id)
          return
        }
        // Slow directory lookups for one World cannot starve another World's heartbeat.
        this.checking.add(id)
        const mine = and(same, eq(relays.lease, this.id))
        try {
          if (!layout || row.ended || row.deleted || row.owner !== relay.ownerId || row.world?.toLowerCase() !== layout.world) {
            this.stop(id)
            await db.delete(relays).where(same)
            return
          }
          const runtime = relayRuntime()
          if (!runtime) { this.stop(id); return }
          if (!this.jobs.has(id) && (this.retries.get(id) ?? 0) > now) return
          if (!this.jobs.has(id) && this.jobs.size >= MAX_WORKERS) return
          const [claimed] = await db.update(relays).set({ lease: this.id, leaseUntil: new Date(now + LEASE) })
            .where(and(same, or(eq(relays.lease, this.id), isNull(relays.leaseUntil), lt(relays.leaseUntil, new Date(now)))))
            .returning({ id: relays.setupId })
          if (!claimed) { this.stop(id); return }

          const current = await program(sceneId, row.preset, new Date())
          const changed = current.bookingId !== relay.bookingId
          const waitClear = relay.waitClear || (changed && relay.bookingId !== null)
          const pause = async (state: string) => {
            this.stop(id)
            await db.update(relays).set({ state, parts: {}, bookingId: current.bookingId, waitClear,
              lease: null, leaseUntil: null }).where(mine)
          }
          if (changed || !current.active) this.stop(id)
          let checked = this.verified.get(id)
          // A fresh grant can beat our directory cache after a redeploy.
          const differentEntity = checked?.layout.scenes.some(s => relay.grants[s.id] && relay.grants[s.id].entity !== s.sceneId)
          if (!checked || checked.until <= now || differentEntity) {
            if (!await ownsRelay(relay.wallet, relay.ownerId, layout.world)) {
              this.stop(id)
              await db.delete(relays).where(mine)
              return
            }
            const pinned = await currentLayout(layout)
            if (!pinned) {
              this.verified.delete(id)
              return await pause('pairing')
            }
            checked = { layout: pinned, until: now + RECHECK }
            this.verified.set(id, checked)
          }
          const config = checked.layout
          const keys: Record<string, string> = {}
          let until = Math.min(current.until, now + 96 * 3_600_000)
          for (const part of config.scenes) {
            const key = readGrant(runtime.key, relay, part.id, part.sceneId!)
            if (key) {
              keys[part.id] = key
              until = Math.min(until, relay.grants[part.id].expiresAt)
            }
          }
          if (Object.keys(keys).length !== config.scenes.length) {
            // A concurrent pairing or a redeployment must not erase another
            // part's fresh grant. Prune only from an unchanged snapshot.
            const kept = Object.fromEntries(Object.entries(relay.grants).filter(([part]) => !!keys[part]))
            if (Object.keys(kept).length !== Object.keys(relay.grants).length) {
              this.verified.delete(id)
              await db.update(relays).set({ grants: kept }).where(and(mine,
                sql`${relays.grants} = ${JSON.stringify(relay.grants)}::jsonb`))
            }
            return await pause('pairing')
          }
          if (!current.active || until <= Date.now()) return await pause('paused')
          const fingerprint = JSON.stringify(relay.grants)
          let job = this.jobs.get(id)
          if (job && (job.fingerprint !== fingerprint || job.bookingId !== current.bookingId)) {
            this.stop(id)
            job = undefined
          }
          const remaining = Math.min(now + LEASE - 3000, until) - Date.now()
          if (remaining <= 0 || this.closed) return await pause('paused')
          const expire = () => this.stop(id)
          if (!job) {
            if (this.jobs.size >= MAX_WORKERS) return await pause('paused')
            // Recheck the lease after potentially slow external lookups.
            const [valid] = await db.update(relays).set({ state: 'starting', parts: {}, bookingId: current.bookingId, waitClear })
              .where(and(mine, gt(relays.leaseUntil, new Date()), sql`${relays.grants} = ${fingerprint}::jsonb`)).returning({ id: relays.setupId })
            if (!valid || this.closed) return
            const next: Job = { stop: () => {}, fingerprint, bookingId: current.bookingId,
              expires: setTimeout(expire, remaining).unref(), event: { state: 'starting', parts: {} } }
            this.jobs.set(id, next)
            next.stop = this.launch({ file: runtime.file, config, keys, duration: until - Date.now(), waitClear },
              event => { if (this.jobs.get(id) === next) next.event = event })
            job = next
          } else {
            clearTimeout(job.expires)
            job.expires = setTimeout(expire, remaining).unref()
          }
          const { state, parts } = job.event
          const ended = state === 'ended' || state === 'failed'
          const live = state === 'live'
          // A previously occupied destination can become available between
          // shows. Reconnect only while idle so a healthy live output is safe.
          if (state === 'waiting' && Object.values(parts).some(s => s === 'failed' || s === 'busy')) {
            job.degradedAt ??= now
            if (now - job.degradedAt >= RECHECK) return await pause('starting')
          } else job.degradedAt = undefined
          if (live || state === 'waiting' || state === 'ended') {
            if (job.notified !== live || (live && now - (job.reportedAt ?? 0) >= 120_000)) {
              await recordStreamReport(sceneId, live)
              job.notified = live
              job.reportedAt = now
            }
          }
          if (ended) {
            this.stop(id)
            if (state === 'failed') this.retries.set(id, Date.now() + BACKOFF)
          }
          await db.update(relays).set({
            state: state === 'ended' ? 'starting' : state,
            parts: { ...parts, [config.source]: live ? 'live' : state === 'waiting' ? 'connected' : 'paired' },
            waitClear: waitClear && state !== 'waiting' && !live,
            ...(ended ? { lease: null, leaseUntil: null } : {}),
          }).where(mine)
        } catch {
          this.stop(id)
          this.retries.set(id, Date.now() + BACKOFF)
          await db.update(relays).set({ state: 'failed', parts: {}, lease: null, leaseUntil: null }).where(mine).catch(() => {})
        } finally { this.checking.delete(id) }
      }))
    } catch {
      // No raw database errors are logged. The per-job watchdog bounds any outage.
      console.warn('[cast-relay] Could not renew World leases')
    }
  }
}

// Expired grants are unusable even before this sweep. Delete the encrypted
// bytes too, including on installations with hosting turned off or no live map.
export async function purgeExpiredCastGrants() {
  await db.execute(sql`
    UPDATE world_cast_relays AS r
    SET grants = COALESCE((
      SELECT jsonb_object_agg(g.key, g.value) FROM jsonb_each(r.grants) AS g
      WHERE (g.value->>'expiresAt')::bigint > extract(epoch FROM now()) * 1000
    ), '{}'::jsonb)
    WHERE EXISTS (
      SELECT 1 FROM jsonb_each(r.grants) AS g
      WHERE (g.value->>'expiresAt')::bigint <= extract(epoch FROM now()) * 1000
    )
  `)
}

export function startCastSupervisor() {
  const purge = () => void purgeExpiredCastGrants().catch(() => console.warn('[cast-relay] Grant cleanup unavailable'))
  purge()
  setInterval(purge, RECHECK).unref()
  if (!relayRuntime()) return
  const supervisor = new CastSupervisor()
  const timer = setInterval(() => void supervisor.tick(), TICK)
  timer.unref()
  void supervisor.tick()
  process.once('exit', () => supervisor.close())
}
