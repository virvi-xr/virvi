/**
 * VirviCommandCenterRoom — Colyseus room for multi-world event orchestration.
 *
 * Clients join filtered by eventId (or userId for global view).
 * The room aggregates status from all scene rooms linked to the event
 * and broadcasts command_center_status updates periodically.
 *
 * Also handles cross_world_update messages that fan out preset/video changes
 * to all scenes linked to an event.
 */

import { createRequire } from 'node:module'
const _require = createRequire(import.meta.url)
const { Room } = _require('colyseus') as any
type Client = any
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { events, eventSceneLinks } from '../db/schema.js'
import { dispatchCrossWorldAction, eventWorldsStatus } from '../realtime/cross-world.js'
import { verifySessionToken } from '../auth/tokens.js'
import { freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { claimsWalletBlocked } from '../auth/wallet-blocks.js'
import { type Actor } from '../auth/actor.js'
import { checkedActor, isVirviAdmin } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { accessibleSceneIds, viewableSceneIds } from '../routes/command-center.js'
import { RelayLimiter } from './relay-limit.js'

interface JoinOptions {
  sessionToken: string
  eventId?: string
  userId?: string
  [key: string]: unknown
}

const MAX_TARGET_SCENES = 200

export class VirviCommandCenterRoom extends Room {
  private eventId: string = ''
  private userId: string = ''
  private statusInterval: ReturnType<typeof setInterval> | null = null
  private broadcasting = false
  private readonly relayLimit = new RelayLimiter()

  async onAuth(_client: Client, options: JoinOptions): Promise<Actor> {
    await freshSuspensions()
    const claims = verifySessionToken(options?.sessionToken)
    if (await claimsWalletBlocked(claims)) throw new Error('Unauthorized') // a blocked wallet (LIV-11 reissue)
    const actor = await checkedActor(claims) // an admin claim is checked against the database
    // Account sessions only: no anonymous visitors, no scene/app passes, no unverified wallets.
    if (claims?.kind !== 'account' || claims.via || claims.guest || !actor.userId || !actor.verified) throw new Error('Unauthorized')
    return actor
  }

  onCreate(options: JoinOptions) {
    this.eventId = typeof options?.eventId === 'string' ? options.eventId : ''
    console.log(`[VirviCommandCenter] Created for event ${this.eventId || 'global'}`)

    // ── Cross-World Update ─────────────────────────────────────────────
    // Receives an action and fans it out to all scene rooms linked to this event
    this.onMessage('cross_world_update', async (client, message) => {
      const actor = client.auth as Actor
      if (!actor?.userId || !actor.verified) {
        return client.send('virvi_error', { code: 'forbidden', messageType: 'cross_world_update' })
      }
      if (!this.relayLimit.take(client.sessionId, 'cross_world_update')) {
        return client.send('virvi_error', { code: 'rate_limited', messageType: 'cross_world_update' })
      }
      console.log(`[VirviCommandCenter] cross_world_update from ${client.sessionId}`)

      if (!this.eventId) {
        client.send('error', { message: 'No event context for cross-world update' })
        return
      }

      try {
        await freshSuspensions()
        if (isSuspended(actor.userId)) {
          client.send('virvi_error', { code: 'account_suspended', messageType: 'cross_world_update' })
          client.leave(4003)
          return
        }
        const isAdmin = actor.role === 'admin' && (await isVirviAdmin(actor.userId))
        const effectiveActor: Actor = isAdmin ? actor : actor.role === 'admin' ? { ...actor, role: 'viewer' } : actor
        if (actor.role === 'admin' && !isAdmin) client.auth = effectiveActor

        // Same rule as POST /api/command-center/:eventId/broadcast: event owner or live DB admin.
        const event = await db.query.events.findFirst({ where: eq(events.id, this.eventId), columns: { ownerId: true } })
        if (!event || (event.ownerId !== actor.userId && !isAdmin)) {
          return client.send('virvi_error', { code: 'forbidden', messageType: 'cross_world_update' })
        }

        const msg = message && typeof message === 'object' ? (message as Record<string, unknown>) : {}
        const rawAction = msg.action ?? msg.data
        const action = rawAction && typeof rawAction === 'object' && !Array.isArray(rawAction) ? (rawAction as Record<string, unknown>) : {}

        // Get all scenes linked to this event
        const links = await db
          .select({ sceneId: eventSceneLinks.sceneId })
          .from(eventSceneLinks)
          .where(eq(eventSceneLinks.eventId, this.eventId))

        let sceneIds = await accessibleSceneIds(effectiveActor, links.map((l) => l.sceneId))
        if (Array.isArray(msg.targetScenes)) {
          if (msg.targetScenes.length > MAX_TARGET_SCENES) {
            return client.send('virvi_error', { code: 'bad_request', messageType: 'cross_world_update' })
          }
          const allowed = new Set(msg.targetScenes.filter((id: unknown): id is string => typeof id === 'string'))
          sceneIds = sceneIds.filter((id) => allowed.has(id))
        }

        // Fan out to live Colyseus VirviSceneRooms (DCL, Hyperfy, AR) via the venue bus
        // AND to HTTP platform callbacks (Second Life / custom webhooks).
        const { appliedScenes } = await dispatchCrossWorldAction(this.eventId, sceneIds, action)

        // Deliver confirmation only to still-authorized, non-suspended command center clients
        const dispatchedPayload = {
          eventId: this.eventId,
          targetScenes: sceneIds,
          appliedScenes,
          action,
        }
        await Promise.all(
          [...this.clients].map(async (c: Client) => {
            const cActor = c.auth as Actor | undefined
            if (!cActor?.userId || !cActor.verified || isSuspended(cActor.userId)) {
              c.leave(4003)
              return
            }
            const cAdmin = cActor.role === 'admin' && (await isVirviAdmin(cActor.userId))
            if (event.ownerId !== cActor.userId && !cAdmin) {
              if (cActor.role === 'admin') c.auth = { ...cActor, role: 'viewer' }
              c.leave(4003)
              return
            }
            c.send('cross_world_dispatched', dispatchedPayload)
          }),
        )
        await this.broadcastStatus()
      } catch (err) {
        console.error('[VirviCommandCenter] Error dispatching cross-world update:', err)
        client.send('error', { message: 'Failed to dispatch cross-world update' })
      }
    })

    // ── Start periodic status broadcasts ───────────────────────────────
    this.statusInterval = setInterval(() => {
      void this.broadcastStatus()
    }, 5000) // Every 5 seconds
    this.statusInterval.unref?.()
  }

  async onJoin(client: Client, options: JoinOptions) {
    // this.eventId is the room's own event (set in onCreate); a joining client's options.eventId can be faked via joinById.
    const actor = client.auth as Actor
    if (!isUuid(this.eventId)) throw new Error('Forbidden')
    if (actor.role !== 'admin') {
      const event = await db.query.events.findFirst({ where: eq(events.id, this.eventId), columns: { ownerId: true } })
      if (!event || event.ownerId !== actor.userId) throw new Error('Forbidden')
    }
    this.userId = options.userId || client.sessionId
    console.log(`[VirviCommandCenter] Client joined: ${client.sessionId}`)

    // Send initial status immediately
    await this.broadcastStatus()
  }

  onLeave(client: Client) {
    this.relayLimit.forget(client.sessionId)
    console.log(`[VirviCommandCenter] Client left: ${client.sessionId}`)
  }

  onDispose() {
    if (this.statusInterval) {
      clearInterval(this.statusInterval)
    }
    console.log(`[VirviCommandCenter] Disposed (event: ${this.eventId || 'global'})`)
  }

  /**
   * Gather status from all worlds linked to the event and broadcast.
   */
  private async broadcastStatus() {
    if (this.clients.length === 0 || this.broadcasting) return
    this.broadcasting = true
    try {
      await freshSuspensions().catch(() => {})
      const event = this.eventId && isUuid(this.eventId)
        ? await db.query.events.findFirst({ where: eq(events.id, this.eventId), columns: { ownerId: true } })
        : null
      const { worlds } = this.eventId
        ? await eventWorldsStatus(this.eventId)
        : { worlds: [] }
      const sceneIds = worlds.map((w) => w.sceneId)
      const timestamp = Date.now()

      await Promise.all(
        [...this.clients].map(async (client: Client) => {
          const actor = client.auth as Actor | undefined
          if (!actor?.userId || !actor.verified || isSuspended(actor.userId)) {
            client.leave(4003)
            return
          }
          const isAdmin = actor.role === 'admin' && (await isVirviAdmin(actor.userId))
          const effectiveActor: Actor = isAdmin ? actor : actor.role === 'admin' ? { ...actor, role: 'viewer' } : actor
          if (actor.role === 'admin' && !isAdmin) client.auth = effectiveActor
          if (!event || (event.ownerId !== actor.userId && !isAdmin)) {
            client.leave(4003)
            return
          }
          const allowed = new Set(await viewableSceneIds(effectiveActor, sceneIds))
          const visible = worlds.filter((w) => allowed.has(w.sceneId))
          client.send('command_center_status', {
            eventId: this.eventId || null,
            worlds: visible,
            aggregate: {
              totalVisitors: visible.reduce((sum, w) => sum + w.visitorCount, 0),
              worldCount: visible.length,
              deployedCount: visible.filter((w) => w.deploymentStatus === 'deployed').length,
            },
            timestamp,
          })
        }),
      )
    } catch (err) {
      console.error('[VirviCommandCenter] Error broadcasting status:', err)
    } finally {
      this.broadcasting = false
    }
  }
}
