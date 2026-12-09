/**
 * Streaming Hours, Pack Balance, Meter Notifications & Concurrency Enforcement (LIV-176, step 4 of LIV-172).
 *
 * Counts streaming minutes per billing period (from `subscriptions.currentPeriodStart`, falling
 * back to the start of the current UTC calendar month) across completed AND currently live
 * sessions, adds any carried-over `stream_hour_credits` pack balance, enforces both the effective
 * allowance and the shared streaming server's concurrent-stream cap (`STREAMING_MAX_CONCURRENT`,
 * default 4), and sends deduplicated 80% / 100% alerts linking to Settings.
 */

import { and, count, eq, gte, isNull, ne, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { streamHourCredits, streamingServers, streamingSessions, subscriptions, users } from '../db/schema.js'
import { config } from '../config.js'
import { FEATURE_UNLOCK } from '../billing/catalogue.js'
import { entitlements } from '../billing/entitlements.js'
import { notifyStreamingMeter } from '../notifications/notifications.js'

export const DEFAULT_MAX_CONCURRENT_STREAMS = 4
export const LIVE_STREAM_GRACE_MINUTES = 15
export const STREAMING_QUOTA_SWEEP_MS = 60_000

export function maxConcurrentStreams(): number {
  const raw = Number(process.env.STREAMING_MAX_CONCURRENT)
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_MAX_CONCURRENT_STREAMS
}

function startOfUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

export interface StreamingQuotaStatus {
  unlimited: boolean
  streamingAllowed: boolean
  limitMinutes: number | null
  usedMinutes: number
  packMinutes: number
  remainingMinutes: number | null
  pctUsed: number
  liveConcurrent: number
  maxConcurrent: number
  periodStart: string
}

/** Adds purchased or gifted stream-hour pack minutes to a user's carry-over balance. */
export async function grantStreamPackMinutes(userId: string, minutes: number): Promise<number> {
  const add = Math.max(0, Math.floor(minutes))
  if (add === 0) return 0
  const [row] = await db
    .insert(streamHourCredits)
    .values({ userId, balanceMinutes: add, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: streamHourCredits.userId,
      set: {
        balanceMinutes: sql`${streamHourCredits.balanceMinutes} + ${add}`,
        updatedAt: new Date(),
      },
    })
    .returning({ balanceMinutes: streamHourCredits.balanceMinutes })
  return row?.balanceMinutes ?? add
}

/**
 * Computes a user's streaming usage, carry-over pack balance, and remaining allowance in their
 * current billing period. Includes completed session durations and elapsed time on active sessions.
 */
export async function streamingQuotaStatus(userId: string, now = new Date()): Promise<StreamingQuotaStatus> {
  const [ent, sub, liveCountRow, creditRow] = await Promise.all([
    entitlements(userId),
    db.query.subscriptions.findFirst({ where: eq(subscriptions.userId, userId), columns: { currentPeriodStart: true } }),
    db.select({ n: count() }).from(streamingServers).where(eq(streamingServers.status, 'live')),
    db.select({ balanceMinutes: streamHourCredits.balanceMinutes }).from(streamHourCredits).where(eq(streamHourCredits.userId, userId)).limit(1),
  ])

  const periodStart = sub?.currentPeriodStart ?? startOfUtcMonth(now)
  const liveConcurrent = Number(liveCountRow[0]?.n ?? 0)
  const maxConcurrent = maxConcurrentStreams()
  const packMinutes = Math.max(0, Number(creditRow[0]?.balanceMinutes ?? 0))

  // Sum completed sessions plus elapsed time of still-running sessions in this period
  const [completed] = await db
    .select({ totalSeconds: sql<number>`coalesce(sum(${streamingSessions.durationSeconds}), 0)`.mapWith(Number) })
    .from(streamingSessions)
    .innerJoin(streamingServers, eq(streamingSessions.serverId, streamingServers.id))
    .where(and(eq(streamingServers.ownerId, userId), gte(streamingSessions.startedAt, periodStart)))

  const activeSessions = await db
    .select({ startedAt: streamingSessions.startedAt })
    .from(streamingSessions)
    .innerJoin(streamingServers, eq(streamingSessions.serverId, streamingServers.id))
    .where(and(
      eq(streamingServers.ownerId, userId),
      isNull(streamingSessions.endedAt),
      gte(streamingSessions.startedAt, periodStart),
    ))

  const activeSeconds = activeSessions.reduce((sum, s) => sum + Math.max(0, Math.floor((now.getTime() - s.startedAt.getTime()) / 1000)), 0)
  const usedMinutes = Math.round(((completed?.totalSeconds ?? 0) + activeSeconds) / 60)

  const unlimited = config.allFeaturesUnlocked || ent.limits.streamMinutes === Infinity
  const limitMinutes = unlimited ? null : ent.limits.streamMinutes
  const periodRemaining = unlimited ? null : Math.max(0, ent.limits.streamMinutes - usedMinutes)
  const remainingMinutes = unlimited ? null : (periodRemaining ?? 0) + packMinutes
  const pctUsed = unlimited
    ? 0
    : ent.limits.streamMinutes <= 0
      ? (packMinutes > 0 ? 0 : 100)
      : Math.min(100, Math.round((usedMinutes / ent.limits.streamMinutes) * 100))

  return {
    unlimited,
    streamingAllowed: config.allFeaturesUnlocked || ent.features.streaming || packMinutes > 0,
    limitMinutes,
    usedMinutes,
    packMinutes,
    remainingMinutes,
    pctUsed,
    liveConcurrent,
    maxConcurrent,
    periodStart: periodStart.toISOString(),
  }
}

export type StreamAuthorizeDecision =
  | { ok: true; warning80?: boolean; remainingMinutes?: number | null }
  | { ok: false; reason: 'upgrade_required'; requiredAddon: string; requiredAddonLabel: string }
  | { ok: false; reason: 'stream_hours_exhausted'; usedMinutes: number; limitMinutes: number; packMinutes: number }
  | { ok: false; reason: 'concurrency_limit'; liveConcurrent: number; maxConcurrent: number }

/**
 * Checks whether `ownerId` may start/publish a stream on `serverId` right now.
 * Self-hosted installs (`config.allFeaturesUnlocked`) and admins bypass plan limits.
 */
export async function canAuthorizeStream(
  ownerId: string,
  serverId: string,
  now = new Date(),
): Promise<StreamAuthorizeDecision> {
  if (config.allFeaturesUnlocked) return { ok: true }

  const [owner] = await db.select({ role: users.role }).from(users).where(eq(users.id, ownerId)).limit(1)
  if (owner?.role === 'admin') return { ok: true }

  const status = await streamingQuotaStatus(ownerId, now)
  if (!status.streamingAllowed) {
    const unlock = FEATURE_UNLOCK.streaming
    return { ok: false, reason: 'upgrade_required', requiredAddon: unlock.addonKey, requiredAddonLabel: unlock.addonLabel }
  }

  if (!status.unlimited && status.remainingMinutes !== null && status.remainingMinutes <= 0) {
    return {
      ok: false,
      reason: 'stream_hours_exhausted',
      usedMinutes: status.usedMinutes,
      limitMinutes: status.limitMinutes ?? 0,
      packMinutes: status.packMinutes,
    }
  }

  // Count other live servers (allow a reconnect for the same serverId if it is already marked live)
  const [otherLive] = await db
    .select({ n: count() })
    .from(streamingServers)
    .where(and(eq(streamingServers.status, 'live'), ne(streamingServers.id, serverId)))
  const otherLiveCount = Number(otherLive?.n ?? 0)
  if (otherLiveCount >= status.maxConcurrent) {
    return { ok: false, reason: 'concurrency_limit', liveConcurrent: otherLiveCount, maxConcurrent: status.maxConcurrent }
  }

  return {
    ok: true,
    warning80: !status.unlimited && status.pctUsed >= 80,
    remainingMinutes: status.remainingMinutes,
  }
}

/**
 * Called when a streaming session ends: deducts any overage minutes past the period's included
 * allowance from `stream_hour_credits`, and sends deduplicated 80% / 100% meter notifications.
 */
export async function settleEndedStreamSession(
  ownerId: string,
  durationSeconds: number,
  now = new Date(),
): Promise<void> {
  if (config.allFeaturesUnlocked) return
  const sessionMinutes = Math.max(0, Math.round(durationSeconds / 60))
  const status = await streamingQuotaStatus(ownerId, now)
  if (status.unlimited || status.limitMinutes === null) return

  // Deduct overage minutes past the included period allowance from the carry-over pack balance
  const overageMinutes = Math.min(sessionMinutes, Math.max(0, status.usedMinutes - status.limitMinutes))
  let remainingPack = status.packMinutes
  if (overageMinutes > 0 && status.packMinutes > 0) {
    const [updated] = await db
      .update(streamHourCredits)
      .set({
        balanceMinutes: sql`GREATEST(${streamHourCredits.balanceMinutes} - ${overageMinutes}, 0)`,
        updatedAt: new Date(),
      })
      .where(eq(streamHourCredits.userId, ownerId))
      .returning({ balanceMinutes: streamHourCredits.balanceMinutes })
    remainingPack = updated?.balanceMinutes ?? Math.max(0, status.packMinutes - overageMinutes)
  }

  const effectiveRemaining = Math.max(0, status.limitMinutes - status.usedMinutes) + remainingPack
  if (effectiveRemaining <= 0) {
    await notifyStreamingMeter(ownerId, 100, {
      usedMinutes: status.usedMinutes,
      limitMinutes: status.limitMinutes,
      remainingMinutes: 0,
      periodStart: status.periodStart,
    })
  } else if (status.pctUsed >= 80 && remainingPack === 0) {
    await notifyStreamingMeter(ownerId, 80, {
      usedMinutes: status.usedMinutes,
      limitMinutes: status.limitMinutes,
      remainingMinutes: effectiveRemaining,
      periodStart: status.periodStart,
    })
  }
}

/**
 * Periodic sweep for currently live streams (LIV-176): warns owners in-flight when their
 * live broadcast crosses 80% or hits 100% of their period allowance (granting a grace period
 * to wrap up or add hours rather than abruptly disconnecting an active broadcast).
 */
export async function sweepLiveStreamingQuotas(now = new Date()): Promise<number> {
  if (config.allFeaturesUnlocked) return 0
  const liveOwners = await db
    .selectDistinct({ ownerId: streamingServers.ownerId, role: users.role })
    .from(streamingServers)
    .innerJoin(users, eq(streamingServers.ownerId, users.id))
    .where(eq(streamingServers.status, 'live'))

  let notified = 0
  for (const row of liveOwners) {
    if (row.role === 'admin') continue
    const status = await streamingQuotaStatus(row.ownerId, now)
    if (status.unlimited || status.limitMinutes === null) continue
    if (status.remainingMinutes !== null && status.remainingMinutes <= 0) {
      await notifyStreamingMeter(row.ownerId, 100, {
        usedMinutes: status.usedMinutes,
        limitMinutes: status.limitMinutes,
        remainingMinutes: 0,
        periodStart: status.periodStart,
        liveGraceMinutes: LIVE_STREAM_GRACE_MINUTES,
      })
      notified++
    } else if (status.pctUsed >= 80 && status.packMinutes === 0) {
      await notifyStreamingMeter(row.ownerId, 80, {
        usedMinutes: status.usedMinutes,
        limitMinutes: status.limitMinutes,
        remainingMinutes: status.remainingMinutes ?? 0,
        periodStart: status.periodStart,
      })
      notified++
    }
  }
  return notified
}

export function startStreamingQuotaSweep(): () => void {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      await sweepLiveStreamingQuotas()
    } catch (err) {
      console.error('[streaming-quota] sweep failed:', err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  }
  const timer = setInterval(tick, STREAMING_QUOTA_SWEEP_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
