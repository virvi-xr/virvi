import { createHash, randomInt } from 'node:crypto'
import { and, desc, eq, gt, isNotNull, isNull, ne } from 'drizzle-orm'
import { HYPERFY_PAIRING } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { previewApprovals, scenes } from '../db/schema.js'
import { sha256 } from '../auth/hash.js'
import { uniqueViolation } from '../beats/errors.js'
import type { Actor } from '../auth/actor.js'
import { getSceneAccess, roleForAccess } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'

/**
 * Dashboard approval for a Decentraland local preview to edit one scene. The preview asks with its wallet and signed
 * scene id and gets a short code; a signed-in user with edit access approves the code, and the approval lasts 24 hours
 * or until it is revoked. Codes are credentials: only their sha256 is stored, and it is cleared on approval.
 */

export const PREVIEW_APPROVAL_TTL_MS = 24 * 60 * 60_000
export const PREVIEW_CODE_TTL_MS = 10 * 60_000

export type PreviewApprovalRow = typeof previewApprovals.$inferSelect
type PreviewRole = 'host' | 'cohost' | 'editor'

export class PreviewError extends Error {
  constructor(public status: number, public code: string) {
    super(code)
  }
}

/** Who and what a preview is: its wallet (any case) and the scene id it signs with. */
export function previewKeyFor(wallet: string, signedSceneId: string): string {
  return createHash('sha256').update(`${wallet.toLowerCase()}\n${signedSceneId}`).digest('hex')
}

const MAX_LABEL = 80
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

/** A name the approver recognises: the folder of a `b64-` signed id (it encodes the project path), else a generic one. */
export function previewLabel(signedSceneId: string): string {
  if (!signedSceneId.startsWith('b64-')) return 'Local preview'
  const decoded = Buffer.from(signedSceneId.slice(4), 'base64').toString('utf8')
  const segment = decoded.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const label = segment.replace(CONTROL_CHARS, '').slice(0, MAX_LABEL)
  return label || 'Local preview'
}

function newCode(): string {
  let code = ''
  for (let i = 0; i < HYPERFY_PAIRING.codeLength; i++) code += HYPERFY_PAIRING.codeAlphabet[randomInt(HYPERFY_PAIRING.codeAlphabet.length)]
  return code
}

/**
 * Starts (or restarts) a request for this preview and scene. A pending, unexpired request for the same preview is
 * reused and given a new code, so asking again never piles up rows.
 */
export async function startPreviewRequest(
  input: { sceneId: string; wallet: string; signedSceneId: string },
  now = new Date(),
): Promise<{ code: string; expiresAt: Date }> {
  const [scene] = await db.select({ id: scenes.id, deletedAt: scenes.deletedAt }).from(scenes).where(eq(scenes.id, input.sceneId)).limit(1)
  if (!scene || scene.deletedAt) throw new PreviewError(404, 'scene_not_found')

  const wallet = input.wallet.toLowerCase()
  const previewKey = previewKeyFor(wallet, input.signedSceneId)
  const expiresAt = new Date(now.getTime() + PREVIEW_CODE_TTL_MS)
  const [pending] = await db
    .select({ id: previewApprovals.id })
    .from(previewApprovals)
    .where(and(
      eq(previewApprovals.previewKey, previewKey),
      eq(previewApprovals.sceneId, input.sceneId),
      isNull(previewApprovals.approvedAt),
      isNull(previewApprovals.revokedAt),
      isNotNull(previewApprovals.codeHash),
      gt(previewApprovals.codeExpiresAt, now),
    ))
    .limit(1)

  let reuse: string | null = pending?.id ?? null
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode()
    try {
      if (reuse) {
        const [moved] = await db
          .update(previewApprovals)
          .set({ codeHash: sha256(code), codeExpiresAt: expiresAt })
          .where(and(eq(previewApprovals.id, reuse), isNull(previewApprovals.approvedAt), isNull(previewApprovals.revokedAt)))
          .returning({ id: previewApprovals.id })
        if (moved) return { code, expiresAt }
        reuse = null // approved or revoked meanwhile: start a fresh request instead
      }
      await db.insert(previewApprovals).values({
        sceneId: input.sceneId,
        wallet,
        previewKey,
        label: previewLabel(input.signedSceneId),
        codeHash: sha256(code),
        codeExpiresAt: expiresAt,
        createdAt: now,
      })
      return { code, expiresAt }
    } catch (err) {
      // A live code collided with this one (unique code_hash): draw another.
      if (attempt === 4 || uniqueViolation(err) === null) throw err
    }
  }
  throw new Error('unreachable')
}

/** The pending request a code names, or null when it is unknown, used up or expired. */
export async function previewRequestByCode(code: string, now = new Date()): Promise<PreviewApprovalRow | null> {
  const [row] = await db
    .select()
    .from(previewApprovals)
    .where(and(
      eq(previewApprovals.codeHash, sha256(code)),
      isNull(previewApprovals.approvedAt),
      isNull(previewApprovals.revokedAt),
      gt(previewApprovals.codeExpiresAt, now),
    ))
  return row ?? null
}

/**
 * Approves a pending code for `userId` (the caller has already checked that user may edit the scene). The approval
 * lasts 24 hours, the code is spent, and any earlier live approval for the same preview and scene is revoked.
 */
export async function approvePreview(input: { code: string; userId: string; role: PreviewRole }, now = new Date()): Promise<PreviewApprovalRow> {
  const row = await db.transaction(async (tx) => {
    const [approved] = await tx
      .update(previewApprovals)
      .set({ userId: input.userId, role: input.role, approvedAt: now, expiresAt: new Date(now.getTime() + PREVIEW_APPROVAL_TTL_MS), codeHash: null, codeExpiresAt: null })
      .where(and(
        eq(previewApprovals.codeHash, sha256(input.code)),
        isNull(previewApprovals.approvedAt),
        isNull(previewApprovals.revokedAt),
        gt(previewApprovals.codeExpiresAt, now),
      ))
      .returning()
    if (!approved) return null
    const revoked = await tx
      .update(previewApprovals)
      .set({ revokedAt: now })
      .where(and(
        eq(previewApprovals.previewKey, approved.previewKey),
        eq(previewApprovals.sceneId, approved.sceneId),
        ne(previewApprovals.id, approved.id),
        isNotNull(previewApprovals.approvedAt),
        isNull(previewApprovals.revokedAt),
      ))
      .returning({ id: previewApprovals.id })
    return { approved, revokedIds: revoked.map((r) => r.id) }
  })
  if (!row) throw new PreviewError(404, 'code_not_found')
  for (const id of row.revokedIds) forget(id)
  return row.approved
}

function liveWhere(now: Date) {
  return and(isNotNull(previewApprovals.approvedAt), isNull(previewApprovals.revokedAt), gt(previewApprovals.expiresAt, now))
}

/** The live approval for this preview (wallet and signed scene id) on this scene, or null. */
export async function liveApproval(input: { wallet: string; signedSceneId: string; sceneId: string }, now = new Date()): Promise<PreviewApprovalRow | null> {
  const [row] = await db
    .select()
    .from(previewApprovals)
    .where(and(
      eq(previewApprovals.previewKey, previewKeyFor(input.wallet, input.signedSceneId)),
      eq(previewApprovals.sceneId, input.sceneId),
      liveWhere(now),
    ))
    .orderBy(desc(previewApprovals.approvedAt))
    .limit(1)
  return row ?? null
}

async function readLive(id: string, now: Date): Promise<boolean> {
  const [row] = await db.select({ id: previewApprovals.id }).from(previewApprovals).where(and(eq(previewApprovals.id, id), liveWhere(now)))
  return !!row
}

// Per-approval answer for the auth middleware, kept for 5 s; revoking on this process drops the entry.
const LIVE_CACHE_MS = 5_000
const liveCache = new Map<string, { live: boolean; until: number }>()
/** Bumped by every revoke: a read that started before one may have seen the row still live, so it isn't cached. */
let revokeGeneration = 0

function forget(id: string): void {
  revokeGeneration++
  liveCache.delete(id)
}

/** Is this approval still good: approved, not revoked, not expired? Cached; a caller-supplied `now` skips the cache. */
export async function approvalLive(id: string, now?: Date): Promise<boolean> {
  if (now) return readLive(id, now)
  const hit = liveCache.get(id)
  if (hit && hit.until > Date.now()) return hit.live
  const generation = revokeGeneration
  const live = await readLive(id, new Date())
  if (generation === revokeGeneration) liveCache.set(id, { live, until: Date.now() + LIVE_CACHE_MS })
  return live
}

/**
 * The approving user's edit role on the scene now: host, co-host or editor, or null. The same check the Approve route
 * makes, so a pass stops working the moment its approver could no longer approve it.
 */
export async function approverRole(actor: Actor, sceneId: string): Promise<PreviewRole | null> {
  if (!actor.userId) return null
  return roleForAccess(await getSceneAccess(actor, sceneId))
}

/**
 * May a preview pass act? Its approval is live (cached 5 s; revoking on this process takes effect at once) and the
 * approving user, the pass's own `actor`, still has edit access to the pass's scene (not cached).
 */
export async function previewPassLive(approvalId: string | undefined, actor: Actor, sceneId: string | null | undefined, now?: Date): Promise<boolean> {
  if (!approvalId || !isUuid(approvalId) || !sceneId || !isUuid(sceneId)) return false
  if (!(await approvalLive(approvalId, now))) return false
  return (await approverRole(actor, sceneId)) !== null
}

// When this process last stamped each approval's last_seen_at, so a busy HUD writes at most once a minute.
const SEEN_EVERY_MS = 60_000
const SEEN_MAX = 10_000
const lastStamped = new Map<string, number>()

/** Notes a preview pass in use: stamps the approval's last_seen_at at most once a minute, off the caller's way. */
export function notePreviewSeen(id: string): void {
  const now = Date.now()
  const last = lastStamped.get(id)
  if (last !== undefined && now - last < SEEN_EVERY_MS) return
  if (lastStamped.size >= SEEN_MAX) {
    for (const [k, at] of lastStamped) if (now - at >= SEEN_EVERY_MS) lastStamped.delete(k)
    if (lastStamped.size >= SEEN_MAX) lastStamped.clear()
  }
  lastStamped.set(id, now)
  // Fire-and-forget: stamping never slows or fails the request
  db.update(previewApprovals).set({ lastSeenAt: new Date(now) }).where(eq(previewApprovals.id, id)).then(() => {}).catch(() => {})
}

/** The scene's live approvals, newest first. */
export async function listPreviewApprovals(sceneId: string, now = new Date()): Promise<PreviewApprovalRow[]> {
  return db
    .select()
    .from(previewApprovals)
    .where(and(eq(previewApprovals.sceneId, sceneId), liveWhere(now)))
    .orderBy(desc(previewApprovals.approvedAt), desc(previewApprovals.createdAt))
}

/** Ends a live approval of this scene. False when it is not one of this scene's live approvals. */
export async function revokePreviewApproval(id: string, sceneId: string): Promise<boolean> {
  const rows = await db
    .update(previewApprovals)
    .set({ revokedAt: new Date() })
    .where(and(eq(previewApprovals.id, id), eq(previewApprovals.sceneId, sceneId), isNotNull(previewApprovals.approvedAt), isNull(previewApprovals.revokedAt)))
    .returning({ id: previewApprovals.id })
  forget(id)
  return rows.length > 0
}
