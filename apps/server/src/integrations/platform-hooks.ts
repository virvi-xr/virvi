/**
 * Platform Hooks — HTTP push dispatch for non-WebSocket platforms.
 *
 * When scene data changes via the Colyseus room, this module pushes updates
 * to all registered callback URLs for the affected scene. Designed primarily
 * for Second Life (LSL scripts), but platform-agnostic.
 *
 * Callbacks that fail 3 times consecutively are removed.
 * Callbacks that haven't re-registered in 5 minutes are cleaned up.
 */

import { and, eq, isNull, lt, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { platformCallbacks, scenes } from '../db/schema.js'
import { type Agent, fetch as undiciFetch } from 'undici'
import { isUuid } from '../auth/scene-from.js'
import { assertPublicHttpUrl } from '../net/public-url.js'
import { guardedAgent as publicAgent, type Lookup } from '../net/public-agent.js'
import { config } from '../config.js'

const PING_CONCURRENCY = 20

function safeCallbackTarget(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin
  } catch {
    return '(invalid-url)'
  }
}

/** Refuse non-public targets at send time too: DNS may have changed since registration. */
const checkTarget = (url: string, lookup?: Lookup) =>
  assertPublicHttpUrl(url, { allowPrivate: config.allowPrivateCallbackUrls, lookup })

const guardedAgent = (lookup?: Lookup) => publicAgent(lookup, { allowPrivate: () => config.allowPrivateCallbackUrls })

const defaultAgent = guardedAgent()

async function post(cb: { callbackUrl: string }, body: string, agent: Agent, lookup?: Lookup) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)
  try {
    await checkTarget(cb.callbackUrl, lookup)
    const res = await undiciFetch(cb.callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: controller.signal,
      redirect: 'manual',
      dispatcher: agent,
    })
    // Drain so the socket is released
    await res.body?.cancel().catch(() => {})
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  } finally {
    clearTimeout(timeout)
  }
}

async function recordCallbackFailure(cb: { id: string; platform: string; callbackUrl: string }, logRemoval: boolean) {
  const [updated] = await db
    .update(platformCallbacks)
    .set({ failureCount: sql`${platformCallbacks.failureCount} + 1` })
    .where(eq(platformCallbacks.id, cb.id))
    .returning({ failureCount: platformCallbacks.failureCount })
  if (updated && updated.failureCount >= 3) {
    await db.delete(platformCallbacks).where(eq(platformCallbacks.id, cb.id))
    if (logRemoval) {
      console.log(
        `[platform-hooks] Removed callback ${cb.id} after ${updated.failureCount} failures (${cb.platform} → ${safeCallbackTarget(cb.callbackUrl)})`,
      )
    }
  }
}

/**
 * Dispatch a payload to all registered callbacks for a scene.
 * Fire-and-forget with a short timeout — does not block the caller.
 */
export async function dispatchPlatformCallbacks(
  sceneId: string,
  payload: Record<string, unknown>,
  opts: { lookup?: Lookup } = {},
): Promise<void> {
  if (!isUuid(sceneId)) return
  let callbacks: (typeof platformCallbacks.$inferSelect)[]
  try {
    const rows = await db
      .select({ cb: platformCallbacks })
      .from(platformCallbacks)
      .innerJoin(scenes, eq(scenes.id, platformCallbacks.sceneId))
      .where(and(eq(platformCallbacks.sceneId, sceneId), isNull(scenes.deletedAt)))
    callbacks = rows.map((r) => r.cb)
  } catch (err) {
    console.error('[platform-hooks] Error querying callbacks:', err)
    return
  }

  if (callbacks.length === 0) return

  const body = JSON.stringify(payload)
  const customAgent = opts.lookup ? guardedAgent(opts.lookup) : null
  const agent = customAgent ?? defaultAgent

  try {
    await Promise.allSettled(
      callbacks.map(async (cb) => {
        try {
          await post(cb, body, agent, opts.lookup)

          // Reset failure count on success
          if (cb.failureCount > 0) {
            await db
              .update(platformCallbacks)
              .set({ failureCount: 0 })
              .where(eq(platformCallbacks.id, cb.id))
          }
        } catch {
          await recordCallbackFailure(cb, true)
        }
      }),
    )
  } finally {
    if (customAgent) await customAgent.close().catch(() => {})
  }
}

/**
 * Remove callbacks that haven't re-registered within the last 5 minutes.
 * Called by the cleanup cron.
 */
export async function cleanupStaleCallbacks(): Promise<number> {
  const cutoff = new Date(Date.now() - 5 * 60 * 1000)
  const result = await db
    .delete(platformCallbacks)
    .where(lt(platformCallbacks.lastRegistered, cutoff))
    .returning({ id: platformCallbacks.id })
  return result.length
}

/**
 * Send a keepalive ping to all registered callbacks.
 * Also prunes any that fail.
 */
export async function pingAllCallbacks(): Promise<void> {
  let callbacks: (typeof platformCallbacks.$inferSelect)[]
  try {
    callbacks = await db.select().from(platformCallbacks)
  } catch {
    return
  }

  if (callbacks.length === 0) return

  const body = JSON.stringify({ action: 'ping' })

  for (let i = 0; i < callbacks.length; i += PING_CONCURRENCY) {
    const batch = callbacks.slice(i, i + PING_CONCURRENCY)
    await Promise.allSettled(
      batch.map(async (cb) => {
        try {
          await post(cb, body, defaultAgent)
        } catch {
          await recordCallbackFailure(cb, false)
        }
      }),
    )
  }
}

/**
 * Start periodic cron jobs for callback maintenance.
 * Returns a cleanup function to stop the timers.
 */
export function startHookCrons(): () => void {
  let cleaning = false
  let pinging = false
  // Cleanup stale callbacks every 60 seconds
  const cleanupInterval = setInterval(async () => {
    if (cleaning) return
    cleaning = true
    try {
      const removed = await cleanupStaleCallbacks()
      if (removed > 0) {
        console.log(`[platform-hooks] Cleaned up ${removed} stale callback(s)`)
      }
    } catch (err) {
      console.error('[platform-hooks] Cleanup cron error:', err)
    } finally {
      cleaning = false
    }
  }, 60_000)
  cleanupInterval.unref?.()

  // Keepalive ping every 60 seconds
  const pingInterval = setInterval(async () => {
    if (pinging) return
    pinging = true
    try {
      await pingAllCallbacks()
    } catch (err) {
      console.error('[platform-hooks] Ping cron error:', err)
    } finally {
      pinging = false
    }
  }, 60_000)
  pingInterval.unref?.()

  return () => {
    clearInterval(cleanupInterval)
    clearInterval(pingInterval)
  }
}
