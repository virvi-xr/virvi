import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import {
  DEFAULT_NOTIFICATION_CHANNELS,
  inWorldNoticeText,
  isInWorldNotice,
  isNotificationEmailMode,
  isNotificationGroup,
  NOTIFICATION_GROUPS,
  notificationGroupOf,
  resolveGroupChannels,
  type NotificationChannelPrefs,
  type NotificationEmailMode,
  type NotificationGroupChannels,
  type NotificationGroupId,
} from '@virvixr/shared'
import { isUuid } from '../auth/scene-from.js'
import { publishOnBus } from '../realtime/bus.js'
import { db } from '../db/connection.js'
import { beatClaims, beats, giveawayClaims, giveaways, notificationSettings, notifications, studioDesignInvites, studioDesignMembers, studioDesigns, users } from '../db/schema.js'
import { memberIds } from '../studio/members.js'
import type { Exec } from '../studio/quota.js'
import { deliverInstantNotificationEmail } from './email.js'
import { errorText } from '../db/errors.js'

/**
 * In-app notifications (LIV-159). A row carries names and design titles only, never prompt or chat text. With a
 * groupKey, an unread row for the same key is updated in place (its data merged, updatedAt moved) instead of adding
 * another; once it is read, the next one starts a new row. Kept 90 days from their last update.
 */
export type NotificationKind = 'studio_invite' | 'studio_prompts' | 'studio_package_ready' | 'studio_owner' | 'studio_support_note' | 'studio_help'
  // LIV-30: a scene's Decentraland HUD is behind the latest release; a shared model was taken down, or its appeal decided
  | 'scene_update' | 'model_taken_down' | 'model_appeal'
  // LIV-30 / LIV-11: a visitor's BEAT or giveaway item reached their wallet
  | 'beat_minted' | 'giveaway_sent'
  // LIV-248: an account's automatic backup failed (always shown: a backup that quietly stopped is no backup)
  | 'backup_failed'
  // LIV-34: a site admin hid the owner's event from What's on (always shown, like model takedowns)
  | 'listing_hidden'
  // LIV-34: a site admin warned the account holder (always shown)
  | 'account_warning'
  // LIV-163: support reviewed a community stream (or an edit to one)
  | 'community_stream'
  // LIV-90: a listing elsewhere that an event is linked to moved or was cancelled
  | 'event_listing_changed'
  | 'dcl_stream_ending'
  | 'dcl_stream_stopped'
  | 'dcl_stream_key_expiring'
  | 'dcl_stream_key_expired'
  // LIV-272: Virvi Proof security alerts (recovery initiated/objected/completed, policy/key changes) — never mutable off
  | 'proof_security_alert'
  // LIV-294: Virvi Proof Welcome Drop 100 MANA payout confirmed on Polygon
  | 'proof_welcome_drop_paid'
  // LIV-275: Split / Waterfall contract received a payment or auto-distributed funds to beneficiaries
  | 'contract_payment'
  | 'contract_distributed'
  // LIV-176: Streaming & Studio prompt allowance crossed 80% warning or reached 100% exhaustion
  | 'streaming_meter_warning'
  | 'streaming_meter_exhausted'
  | 'studio_prompt_meter_warning'
  | 'studio_prompt_meter_exhausted'
type Data = Record<string, unknown>

export const NOTIFICATION_DAYS = 90
const PAGE = 20
const MAX_PAGE = 50
const MAX_PROMPT_SENDERS = 50
// Each lost race means another writer made progress, so this only has to outlast the writers that can meet at once
const TRIES = 10

/** The bus topic for a person's in-world notices (LIV-30): every scene room they're in listens. */
export const userNoticeTopic = (userId: string) => `notice:${userId}`
export interface InWorldNoticeEvent { type: 'notice'; kind: string; text: string }

/** A notice that's shown in-world goes to the person's scene rooms too (localized via LIV-28). Only after a write outside a transaction. */
async function pushInWorld(userId: string, kind: string, data: Data, exec: Exec): Promise<void> {
  if (exec !== db || !isInWorldNotice(kind)) return
  const [u] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId)).limit(1)
  const text = inWorldNoticeText(kind, data as Record<string, unknown>, u?.locale)
  if (text) await publishOnBus(userNoticeTopic(userId), { type: 'notice', kind, text } satisfies InWorldNoticeEvent)
}

/**
 * Adds a notification, or merges into the user's unread one with the same groupKey. Respects per-channel
 * preferences (`inApp`, `inWorld`, `email`: `'off' | 'instant' | 'daily'`) while keeping critical ungrouped
 * notices (invitations, moderation takedowns/appeals, backups, security alerts) always delivered.
 */
export async function notify(
  userId: string, kind: NotificationKind, data: Data,
  opts: { groupKey?: string; merge?: (old: Data, next: Data) => Data } = {}, exec: Exec = db,
): Promise<void> {
  const { groupKey, merge } = opts
  const ch = await channelsForKind(userId, kind, exec)
  if (!ch.inApp && !ch.inWorld && ch.email === 'off') return

  let notifId: string | null = null
  let deliveredData: Data = data

  if (ch.inApp) {
    if (!groupKey) {
      const [inserted] = await exec.insert(notifications).values({ userId, kind, data }).returning({ id: notifications.id })
      notifId = inserted?.id ?? null
    } else {
      let wrote = false
      for (let i = 0; i < TRIES; i++) {
        const [row] = await exec.select({ id: notifications.id, data: notifications.data }).from(notifications)
          .where(and(eq(notifications.userId, userId), eq(notifications.groupKey, groupKey), isNull(notifications.readAt)))
        if (!row) {
          const made = await exec.insert(notifications).values({ userId, kind, data, groupKey }).onConflictDoNothing().returning({ id: notifications.id })
          if (made.length) {
            notifId = made[0].id
            deliveredData = data
            wrote = true
            break
          }
          continue // another one landed first: merge into it
        }
        const merged = merge ? merge(row.data as Data, data) : data
        const done = await exec.update(notifications).set({ data: merged, updatedAt: sql`now()` })
          .where(and(eq(notifications.id, row.id), isNull(notifications.readAt), sql`${notifications.data} = ${JSON.stringify(row.data)}::jsonb`))
          .returning({ id: notifications.id })
        if (done.length) {
          notifId = done[0].id
          deliveredData = merged
          wrote = true
          break
        }
      }
      if (!wrote) throw new Error('notification kept changing under us')
    }
  }

  if (ch.inWorld) {
    await pushInWorld(userId, kind, deliveredData, exec)
  }

  if (exec === db && ch.email === 'instant') {
    inBackground(quietly('instant email', async () => {
      await deliverInstantNotificationEmail(userId, notifId, kind, deliveredData)
    }))
  }
}

/** The notifications of invites that were answered (accepted, declined, cancelled) are read. */
export async function markInvitesRead(inviteIds: string[], now: Date, exec: Exec = db): Promise<void> {
  if (!inviteIds.length) return
  await exec.update(notifications).set({ readAt: now })
    .where(and(eq(notifications.kind, 'studio_invite'), isNull(notifications.readAt), inArray(sql`${notifications.data}->>'inviteId'`, inviteIds)))
}

/** Every unanswered invite of the design was cancelled (archiving it): their notifications are read. */
export async function markDesignInvitesRead(designId: string, now: Date, exec: Exec = db): Promise<void> {
  await exec.update(notifications).set({ readAt: now })
    .where(and(eq(notifications.kind, 'studio_invite'), isNull(notifications.readAt), sql`${notifications.data}->>'designId' = ${designId}`))
}

/** Invites that expired unanswered: their notifications are read (a resend makes a fresh one). Run by the sweep. */
export async function markExpiredInvitesRead(now: Date): Promise<void> {
  await db.update(notifications).set({ readAt: now }).where(and(
    eq(notifications.kind, 'studio_invite'), isNull(notifications.readAt),
    sql`${notifications.data}->>'inviteId' IN (SELECT id::text FROM studio_design_invites
      WHERE accepted_at IS NULL AND declined_at IS NULL AND cancelled_at IS NULL AND expires_at <= ${now.toISOString()}::timestamptz)`,
  ))
}

/** Drops notifications not updated for 90 days. */
export async function pruneNotifications(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - NOTIFICATION_DAYS * 24 * 3600_000)
  const rows = await db.delete(notifications).where(lt(notifications.updatedAt, cutoff)).returning({ id: notifications.id })
  return rows.length
}

// ── Studio hooks ──

const inflight = new Set<Promise<void>>()
/** Runs a notify without holding up the caller; `flushNotifications` waits for the ones started (tests). */
export function inBackground(p: Promise<void>): void {
  inflight.add(p)
  void p.finally(() => inflight.delete(p))
}
export async function flushNotifications(): Promise<void> {
  while (inflight.size) await Promise.all([...inflight])
}

/** Never throws: a notification must not fail what it reports. */
async function quietly(what: string, fn: () => Promise<void>) {
  try { await fn() } catch (err) { console.error(`[notifications] ${what} failed:`, errorText(err)) }
}

const nameOf = async (userId: string): Promise<string> =>
  (await db.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId)))[0]?.displayName || 'Someone'

/** An invite to an existing account: it goes to that account until it is answered. */
export async function notifyInvite(i: { id: string; designId: string; userId: string | null; invitedBy: string; role: string }): Promise<void> {
  if (!i.userId) return
  await quietly('invite', async () => {
    // A resend shows it again: the earlier one (if still unread) gives way
    await markInvitesRead([i.id], new Date())
    const [d] = await db.select({ name: studioDesigns.name }).from(studioDesigns).where(eq(studioDesigns.id, i.designId))
    await notify(i.userId!, 'studio_invite', {
      inviteId: i.id, designId: i.designId, designName: d?.name ?? '', inviterName: await nameOf(i.invitedBy), role: i.role,
    })
  })
}

export const SUPPORT_NAME = 'Virvi support'

/**
 * A prompt was queued: everyone on the design but its sender hears of it, as one unread item per design (the count
 * and the names of who asked grow). Support's prompt (`support`) goes to the owner and the members.
 */
export async function notifyPrompt(design: { id: string; name: string }, senderId: string, senderName: string | null, support: boolean): Promise<void> {
  await quietly('prompt', async () => {
    const sender = support ? SUPPORT_NAME : senderName || 'Someone'
    const ids = (await memberIds(design.id)).filter((id) => support || id !== senderId)
    for (const id of ids) {
      await notify(id, 'studio_prompts', { designId: design.id, designName: design.name, senders: [sender], count: 1 }, {
        groupKey: `studio_prompts:${design.id}`,
        merge: (old, next) => {
          const senders = Array.isArray(old.senders) ? old.senders as string[] : []
          const nextSenders = senders.includes(sender) || senders.length >= MAX_PROMPT_SENDERS ? senders : [...senders, sender]
          return { ...next, senders: nextSenders, count: (Number(old.count) || 0) + 1 }
        },
      })
    }
  })
}

/** Virvi support wrote to the people on a design: each of them hears of it, as one unread item per design (the count grows). */
export async function notifySupportNote(design: { id: string; name: string }): Promise<void> {
  await quietly('support note', async () => {
    for (const id of await memberIds(design.id)) {
      await notify(id, 'studio_support_note', { designId: design.id, designName: design.name, count: 1 }, {
        groupKey: `studio_support_note:${design.id}`,
        merge: (old, next) => ({ ...next, count: (Number(old.count) || 0) + 1 }),
      })
    }
  })
}

/** A piece's package is ready: the owner and every current member hear of it. */
export async function notifyPackageReady(designId: string, categories: string[]): Promise<void> {
  if (!categories.length) return
  await quietly('package ready', async () => {
    const [d] = await db.select({ name: studioDesigns.name }).from(studioDesigns).where(eq(studioDesigns.id, designId))
    if (!d) return
    for (const id of await memberIds(designId)) {
      for (const category of categories) await notify(id, 'studio_package_ready', { designId, designName: d.name, category })
    }
  })
}

// ── Reading ──

/** The designs, out of these, the user has a role on. */
async function designsWithRole(userId: string, designIds: string[]): Promise<Set<string>> {
  const valid = designIds.filter((id) => isUuid(id))
  if (!valid.length || !isUuid(userId)) return new Set()
  const owned = await db.select({ id: studioDesigns.id }).from(studioDesigns)
    .where(and(inArray(studioDesigns.id, valid), eq(studioDesigns.ownerId, userId)))
  const member = await db.select({ id: studioDesignMembers.designId }).from(studioDesignMembers)
    .where(and(inArray(studioDesignMembers.designId, valid), eq(studioDesignMembers.userId, userId), isNull(studioDesignMembers.leftAt)))
  return new Set([...owned.map((r) => r.id), ...member.map((r) => r.id)])
}

/** The ids of the invites still open (unanswered, unexpired). */
async function openInvites(inviteIds: string[], now: Date): Promise<Set<string>> {
  const valid = inviteIds.filter((id) => isUuid(id))
  if (!valid.length) return new Set()
  const rows = await db.select({ id: studioDesignInvites.id }).from(studioDesignInvites).where(and(
    inArray(studioDesignInvites.id, valid), isNull(studioDesignInvites.acceptedAt), isNull(studioDesignInvites.declinedAt),
    isNull(studioDesignInvites.cancelledAt), sql`${studioDesignInvites.expiresAt} > ${now.toISOString()}::timestamptz`,
  ))
  return new Set(rows.map((r) => r.id))
}

/** The user's notifications, newest update first, a page before `before`; `gone` marks ones that point at nothing they can reach now, `open` an invite still waiting on an answer. */
export async function listNotifications(userId: string, before: Date | null, limit: number, now: Date) {
  if (!isUuid(userId)) return { items: [], more: false }
  const take = Math.min(Math.max(Math.floor(limit) || PAGE, 1), MAX_PAGE)
  const rows = await db.select().from(notifications)
    .where(and(eq(notifications.userId, userId), before ? lt(notifications.updatedAt, before) : undefined))
    .orderBy(desc(notifications.updatedAt), desc(notifications.id)).limit(take + 1)
  const page = rows.slice(0, take)
  const dataOf = (n: typeof page[number]) => (n.data && typeof n.data === 'object' ? n.data as Data : {})
  const roles = await designsWithRole(userId, [...new Set(page.filter((n) => n.kind.startsWith('studio_')).map((n) => String(dataOf(n).designId ?? '')))])
  const open = await openInvites(page.filter((n) => n.kind === 'studio_invite').map((n) => String(dataOf(n).inviteId ?? '')), now)
  return {
    items: page.map((n) => ({
      id: n.id, kind: n.kind, data: n.data, createdAt: n.createdAt, updatedAt: n.updatedAt, readAt: n.readAt,
      // An invite is gone only when it is closed and I'm not on the design (an accepted one is closed but not gone)
      // A help request goes to Virvi support, who reach any design: it is never gone
      // Only Studio items point at a design; the others (scene updates, moderation) are never gone
      gone: n.kind.startsWith('studio_') && n.kind !== 'studio_help' && !roles.has(String(dataOf(n).designId ?? '')) && (n.kind !== 'studio_invite' || !open.has(String(dataOf(n).inviteId ?? ''))),
      open: n.kind === 'studio_invite' && open.has(String(dataOf(n).inviteId ?? '')),
    })),
    more: rows.length > take,
  }
}

export async function unreadCount(userId: string): Promise<number> {
  if (!isUuid(userId)) return 0
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
  return n
}

/** Marks one of the user's notifications read; false when it isn't theirs. */
export async function markRead(userId: string, id: string, now: Date): Promise<boolean> {
  if (!isUuid(userId) || !isUuid(id)) return false
  const [row] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
  if (!row) return false
  await db.update(notifications).set({ readAt: now }).where(and(eq(notifications.id, id), eq(notifications.userId, userId), isNull(notifications.readAt)))
  return true
}

export async function markAllRead(userId: string, now: Date): Promise<void> {
  await db.update(notifications).set({ readAt: now }).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
}

// ── LIV-30: scene updates and moderation ──

/** Whether this user was ever told about `groupKey`, read or not: a one-off notice (a release, a takedown) isn't sent twice. */
async function everNotified(userId: string, groupKey: string): Promise<boolean> {
  const [row] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.groupKey, groupKey))).limit(1)
  return !!row
}

/** Once per scene per release: the scene's Decentraland HUD is behind the latest. */
export async function notifySceneUpdate(s: { ownerId: string; sceneId: string; sceneName: string; version: string | null; latest: string; virviDeploys: boolean }): Promise<boolean> {
  const groupKey = `scene_update:${s.sceneId}:${s.latest}`
  if (await everNotified(s.ownerId, groupKey)) return false
  await notify(s.ownerId, 'scene_update', { sceneId: s.sceneId, sceneName: s.sceneName, version: s.version, latest: s.latest, virviDeploys: s.virviDeploys }, { groupKey })
  return true
}

/** The owner of a shared model hears it was taken down, and why (LIV-34). Never throws. */
export async function notifyTakedown(ownerId: string | null, asset: { id: string; name: string }, reason: string): Promise<void> {
  if (!ownerId) return
  await quietly('takedown', () => notify(ownerId, 'model_taken_down', { assetId: asset.id, assetName: asset.name, reason }))
}

/** A creator hears how the review of their community stream (or an edit to it) went (LIV-163). Never throws. */
export async function notifyCommunityStreamReviewed(ownerId: string, s: { id: string; name: string; action: 'approve' | 'reject' | 'changes' | 'suspend'; edit: boolean; note: string | null }): Promise<void> {
  await quietly('community stream', () => notify(ownerId, 'community_stream', { streamId: s.id, streamName: s.name, action: s.action, edit: s.edit, note: s.note }))
}

/** An event's owner hears that the listing it's linked to moved or was cancelled (LIV-90). Never throws. */
export async function notifyListingChanged(ownerId: string, d: { eventId: string; eventName: string; listingTitle: string; platform: string; cancelled: boolean }): Promise<void> {
  await quietly('listing change', () => notify(ownerId, 'event_listing_changed', d))
}

/** Decentraland stream warnings (LIV-245): near the 4-hour cut-off, cut off, and the key expiring or expired. Never throws. */
export async function notifyDclStream(ownerId: string, kind: 'dcl_stream_ending' | 'dcl_stream_stopped' | 'dcl_stream_key_expiring' | 'dcl_stream_key_expired', d: { sceneId: string; sceneName: string; minutesLeft?: number; hoursLeft?: number }): Promise<void> {
  await quietly('dcl stream', () => notify(ownerId, kind, d))
}

/** Streaming period meter notice at 80% or 100%, sent at most once per billing period and threshold (LIV-176). Never throws. */
export async function notifyStreamingMeter(
  userId: string,
  threshold: 80 | 100,
  d: { usedMinutes: number; limitMinutes: number; remainingMinutes: number; periodStart: string; liveGraceMinutes?: number },
): Promise<void> {
  const kind: NotificationKind = threshold === 100 ? 'streaming_meter_exhausted' : 'streaming_meter_warning'
  const periodKey = d.periodStart.slice(0, 10)
  const groupKey = `stream_meter:${periodKey}:${threshold}`
  await quietly('streaming meter', async () => {
    const [existing] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.groupKey, groupKey)))
      .limit(1)
    if (existing) return
    await notify(userId, kind, { threshold, ...d }, { groupKey })
  })
}

/** Studio prompt meter notice at 80% or 100%, sent at most once per usage period and threshold (LIV-176). Never throws. */
export async function notifyStudioPromptMeter(
  userId: string,
  threshold: 80 | 100,
  d: { used: number; allowance: number; remaining: number; periodKey: string },
): Promise<void> {
  const kind: NotificationKind = threshold === 100 ? 'studio_prompt_meter_exhausted' : 'studio_prompt_meter_warning'
  const groupKey = `studio_prompt_meter:${d.periodKey}:${threshold}`
  await quietly('studio prompt meter', async () => {
    const [existing] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.groupKey, groupKey)))
      .limit(1)
    if (existing) return
    await notify(userId, kind, { threshold, ...d }, { groupKey })
  })
}

/** The owner hears how their appeal went (LIV-34). Never throws. */
export async function notifyAppealDecided(ownerId: string, asset: { id: string; name: string }, decision: 'restored' | 'rejected', response: string | null): Promise<void> {
  await quietly('appeal', () => notify(ownerId, 'model_appeal', { assetId: asset.id, assetName: asset.name, decision, response }))
}

/**
 * Visitors whose BEAT reached their wallet hear it (LIV-30, LIV-11): one notice per claim, with the BEAT's name and the
 * wallet it went to. Called after the mint is confirmed; never throws. Claims with no account (app installs) are skipped.
 */
export async function notifyBeatsMinted(claimIds: string[]): Promise<void> {
  if (!claimIds.length) return
  await quietly('beat', async () => {
    const rows = await db.select({ id: beatClaims.id, userId: beatClaims.userId, wallet: beatClaims.wallet, beatId: beats.id, beatName: beats.name })
      .from(beatClaims).innerJoin(beats, eq(beats.id, beatClaims.beatId))
      .where(and(inArray(beatClaims.id, claimIds), eq(beatClaims.status, 'minted')))
    for (const r of rows) {
      if (!r.userId) continue
      await notify(r.userId, 'beat_minted', { beatId: r.beatId, beatName: r.beatName, wallet: r.wallet }, { groupKey: `beat_minted:${r.id}` })
    }
  })
}

/** Visitors whose giveaway item was sent hear it, once per claim (LIV-30). Never throws. */
export async function notifyGiveawaysSent(claimIds: string[]): Promise<void> {
  if (!claimIds.length) return
  await quietly('giveaway', async () => {
    const rows = await db.select({ id: giveawayClaims.id, userId: giveawayClaims.userId, wallet: giveawayClaims.wallet, giveawayId: giveaways.id, giveawayName: giveaways.name })
      .from(giveawayClaims).innerJoin(giveaways, eq(giveaways.id, giveawayClaims.giveawayId))
      .where(and(inArray(giveawayClaims.id, claimIds), eq(giveawayClaims.status, 'sent')))
    for (const r of rows) {
      if (!r.userId) continue
      await notify(r.userId, 'giveaway_sent', { giveawayId: r.giveawayId, giveawayName: r.giveawayName, wallet: r.wallet }, { groupKey: `giveaway_sent:${r.id}` })
    }
  })
}

/** Delete my data: notices that say which events a visitor attended go with the rest of their visitor data. */
export async function deleteAttendanceNotices(userId: string): Promise<number> {
  const gone = await db.delete(notifications).where(and(eq(notifications.userId, userId), inArray(notifications.kind, ['beat_minted', 'giveaway_sent'])))
    .returning({ id: notifications.id })
  return gone.length
}

// ── settings (LIV-30) ───────────────────────────────────────────────────────

async function rawSettingsRow(userId: string, exec: Exec = db) {
  const [row] = await exec
    .select({
      muted: notificationSettings.muted,
      channels: notificationSettings.channels,
      emailDigestEnabled: notificationSettings.emailDigestEnabled,
    })
    .from(notificationSettings)
    .where(eq(notificationSettings.userId, userId))
  return {
    muted: (row?.muted ?? []).filter(isNotificationGroup),
    channels: (row?.channels ?? {}) as NotificationChannelPrefs,
    emailDigestEnabled: row?.emailDigestEnabled ?? true,
  }
}

async function channelsForKind(userId: string, kind: NotificationKind, exec: Exec): Promise<NotificationGroupChannels> {
  const group = notificationGroupOf(kind)
  // Ungrouped notices (invitations, moderation takedowns/appeals, backups, Virvi Proof security alerts) are always delivered.
  // `studio_invite` already sends its own dedicated invite email with the tokenized accept link, so avoid double-emailing.
  if (!group) return { inApp: true, inWorld: true, email: kind === 'studio_invite' ? 'off' : 'instant' }
  const { muted, channels } = await rawSettingsRow(userId, exec)
  return resolveGroupChannels(group, muted, channels)
}

/** Each group with its effective in-app, in-world, and email preferences (plus backwards-compatible `on`). */
export async function notificationSettingsOf(userId: string) {
  const { muted, channels, emailDigestEnabled } = await rawSettingsRow(userId)
  return {
    emailDigestEnabled,
    groups: NOTIFICATION_GROUPS.map((g) => {
      const ch = resolveGroupChannels(g.id, muted, channels)
      return {
        id: g.id,
        label: g.label,
        description: g.description,
        on: ch.inApp,
        inApp: ch.inApp,
        inWorld: ch.inWorld,
        supportsInWorld: g.supportsInWorld,
        email: ch.email,
      }
    }),
  }
}

/** Legacy master toggle: turns all channels for one group on or off together. */
export async function setNotificationGroup(userId: string, group: NotificationGroupId, on: boolean) {
  const current = await rawSettingsRow(userId)
  const muted = new Set(current.muted)
  if (on) muted.delete(group)
  else muted.add(group)
  const nextChannels: NotificationChannelPrefs = {
    ...current.channels,
    [group]: {
      inApp: on,
      inWorld: on,
      email: on ? DEFAULT_NOTIFICATION_CHANNELS.email : 'off',
    },
  }
  const mutedValue = [...muted]
  await db
    .insert(notificationSettings)
    .values({ userId, muted: mutedValue, channels: nextChannels })
    .onConflictDoUpdate({
      target: notificationSettings.userId,
      set: { muted: mutedValue, channels: nextChannels, updatedAt: sql`now()` },
    })
  return notificationSettingsOf(userId)
}

/** Fine-grained per-channel update for a group and/or account-level email digest toggle (LIV-30). */
export async function setNotificationChannels(
  userId: string,
  patch: {
    group?: NotificationGroupId
    inApp?: boolean
    inWorld?: boolean
    email?: NotificationEmailMode
    emailDigestEnabled?: boolean
  },
) {
  const current = await rawSettingsRow(userId)
  const muted = new Set(current.muted)
  const nextChannels: NotificationChannelPrefs = { ...current.channels }
  const nextDigest = typeof patch.emailDigestEnabled === 'boolean' ? patch.emailDigestEnabled : current.emailDigestEnabled

  if (patch.group) {
    const resolved = resolveGroupChannels(patch.group, current.muted, current.channels)
    const updated: NotificationGroupChannels = {
      inApp: typeof patch.inApp === 'boolean' ? patch.inApp : resolved.inApp,
      inWorld: typeof patch.inWorld === 'boolean' ? patch.inWorld : resolved.inWorld,
      email: isNotificationEmailMode(patch.email) ? patch.email : resolved.email,
    }
    nextChannels[patch.group] = updated
    if (updated.inApp) muted.delete(patch.group)
    else muted.add(patch.group)
  }

  const mutedValue = [...muted]
  await db
    .insert(notificationSettings)
    .values({ userId, muted: mutedValue, channels: nextChannels, emailDigestEnabled: nextDigest })
    .onConflictDoUpdate({
      target: notificationSettings.userId,
      set: { muted: mutedValue, channels: nextChannels, emailDigestEnabled: nextDigest, updatedAt: sql`now()` },
    })
  return notificationSettingsOf(userId)
}

