/**
 * Streaming Hours & Concurrency Enforcement (LIV-176, step 4 of LIV-172).
 *
 * Counts streaming minutes per billing period (from `subscriptions.currentPeriodStart`, falling
 * back to the start of the current UTC calendar month) across completed AND currently live
 * sessions, and enforces both the user's entitlement minute allowance and the shared streaming
 * server's concurrent-stream cap (`STREAMING_MAX_CONCURRENT`, default 4).
 */

import { and, count, eq, gte, isNull, ne, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { streamingServers, streamingSessions, subscriptions, users } from '../db/schema.js'
import { config } from '../config.js'
import { FEATURE_UNLOCK } from '../billing/catalogue.js'
import { entitlements } from '../billing/entitlements.js'

export const DEFAULT_MAX_CONCURRENT_STREAMS = 4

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
  remainingMinutes: number | null
  pctUsed: number
  liveConcurrent: number
  maxConcurrent: number
  periodStart: string
}

/**
 * Computes a user's streaming usage and remaining allowance in their current billing period.
 * Includes both completed session durations and elapsed time on currently active sessions.
 */
export async function streamingQuotaStatus(userId: string, now = new Date()): Promise<StreamingQuotaStatus> {
  const [ent, sub, liveCountRow] = await Promise.all([
    entitlements(userId),
    db.query.subscriptions.findFirst({ where: eq(subscriptions.userId, userId), columns: { currentPeriodStart: true } }),
    db.select({ n: count() }).from(streamingServers).where(eq(streamingServers.status, 'live')),
  ])

  const periodStart = sub?.currentPeriodStart ?? startOfUtcMonth(now)
  const liveConcurrent = Number(liveCountRow[0]?.n ?? 0)
  const maxConcurrent = maxConcurrentStreams()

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
  const remainingMinutes = unlimited ? null : Math.max(0, ent.limits.streamMinutes - usedMinutes)
  const pctUsed = unlimited
    ? 0
    : ent.limits.streamMinutes <= 0
      ? 100
      : Math.min(100, Math.round((usedMinutes / ent.limits.streamMinutes) * 100))

  return {
    unlimited,
    streamingAllowed: config.allFeaturesUnlocked || ent.features.streaming,
    limitMinutes,
    usedMinutes,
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
  | { ok: false; reason: 'stream_hours_exhausted'; usedMinutes: number; limitMinutes: number }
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

  if (!status.unlimited && status.limitMinutes !== null && status.usedMinutes >= status.limitMinutes) {
    return { ok: false, reason: 'stream_hours_exhausted', usedMinutes: status.usedMinutes, limitMinutes: status.limitMinutes }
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
