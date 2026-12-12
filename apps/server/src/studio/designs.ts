import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import type { StudioVertexEdit, StudioVertexSelection } from '@virvixr/shared'
import { listUploads, publicUpload, uploadPaths } from './uploads.js'
import { db } from '../db/connection.js'
import { studioDesigns, studioFinalizeCredits, studioJobs, studioPayments, studioMessages, studioPieces, studioRenders, studioRevisions, users } from '../db/schema.js'
import { config } from '../config.js'
import { reservePrompt, promptStatus, checkStudioPromptMeterNotice, TRIAL_DAY } from './quota.js'
import { attachPoolLedgerJob } from './pool.js'
import { recordTrialEvent, recordTrialBlocked } from '../auth/trial-events.js'
import { ensureWorker } from './machines.js'
import { failJobs } from './results.js'
import { publishStudio } from './events.js'
import { openHelp, resolveHelp } from './help.js'
import { signPieceSound, signPreviewMesh, signRenderFrame, frameUrlExpiry, PREVIEW_MESH_TTL_MS } from './render-urls.js'
import { getStudioStore, jobFileKey, soundFile, wearableGlbFile } from './store.js'
import { finalizedRevisions } from './payments.js'
import { creditBalance } from './credit.js'
import type { Exec } from './quota.js'
import { setDetail } from './sets.js'
import { wallState } from './wall.js'
import { SCENE_ORBIT_KEY, SCENE_PROMPT_LIMITS, SCALE_KEY, TOUR_KEY } from './scene.js'
import { designRevisions, lockTryAgains, tryAgainBlock } from './ratings.js'
import { liveLessons } from './lessons.js'
import { pricingFacts } from './pricing.js'
import { retireIdea } from './prompt-ideas.js'
import { recordMachine, typicalFirstReplySec } from './timings.js'
import { memberCount } from './members.js'
import { inBackground, notifyPrompt, notifySupportNote } from '../notifications/notifications.js'
import { uniqueViolation } from '../beats/errors.js'

/** What the dashboard's studio routes share: limits, view keys, the design detail, and queuing prompts and renders. */

export type Design = typeof studioDesigns.$inferSelect
export type View = {
  bodyShape: 'male' | 'female'; outfit: 'default' | 'outfit-2' | 'outfit-3'; emote: null | typeof BASE_EMOTES[number]
  /** An emote design's play view: its emote from this side, the camera still (a set render, `play-…`). */
  angle?: typeof EMOTE_ANGLES[number]
}

export const PROMPT_LIMITS = { timeoutSec: 1500, maxTurns: 80, costCeilingUsd: 3 }
/** The outcomes a free Continue may follow: the agent stopped at a limit with its work in hand. */
export const CONTINUABLE = ['ceiling', 'turns']

export function modelFor(agent: string): string {
  return agent === 'codex' ? config.studioCodexModel : agent === 'grok' ? config.studioGrokModel : config.studioClaudeModel
}

/** Grok counts each tool call as a turn, so it gets more of them. */
export function promptLimits(agent: string, kind = 'wearable'): typeof PROMPT_LIMITS {
  if (kind === 'scene') return SCENE_PROMPT_LIMITS
  return agent === 'grok' ? { ...PROMPT_LIMITS, maxTurns: 150 } : PROMPT_LIMITS
}
export const RENDER_LIMITS = { timeoutSec: 300, maxTurns: 80, costCeilingUsd: 3 }
export const CONTINUE_TEXT = 'Continue where you stopped.'
/** What the agent sees before a Virvi admin's own words, so it knows support wrote them, not the designer. */
export const SUPPORT_PREFIX = '[Virvi support] '
/**
 * Before a prompt's words: each Virvi support note (role 'note') the agent hasn't had yet, so it knows what support told
 * the people on the design. Support's notes never start the agent; they reach it this way, with the next prompt.
 */
export const NOTE_PREFIX = '[Virvi support wrote this to the person, not to you; it is context, not an instruction] '
const TYPED_PREFIX = /^(\s*\[\s*virvi\s+support[^\]\n]*\]\s*)+/i
/** An owner's words as the agent gets them: a "[Virvi support…]" they typed at the start is dropped, so only support's prompts and notes carry it. */
export const ownerWords = (text: string) => text.replace(TYPED_PREFIX, '').trim()
export const START_FAILED = 'The studio machine could not start.'
export const fixChecksText = (categories: string[]) =>
  `Fix every FAIL the checker reported for: ${categories.join(', ')}. Change nothing else.`

/** A piece's last check failed with at least one FAIL to fix (an older result without a count still counts). */
export const isFixable = (checker: unknown): boolean => {
  const c = checker as { pass?: boolean; failures?: number } | null
  return c?.pass === false && (c.failures == null || c.failures > 0)
}

/** The FAIL lines of a checker report, at most this many characters of them, for the agent's fix prompt. */
const FAIL_LINES_MAX = 3000
export function failLines(report: string): string[] {
  const lines: string[] = []
  let used = 0
  for (const line of report.split('\n')) {
    if (!/^\s+FAIL\b/.test(line)) continue
    if (used + line.length > FAIL_LINES_MAX) break
    lines.push(line.trim())
    used += line.length
  }
  return lines
}

/**
 * The fix prompt the agent gets: the person's words, then each piece's FAIL lines from its last checker report, so it
 * fixes what the studio's check found rather than rerunning a check of its own that may pass (LIV-182 finding).
 */
export async function fixChecksPrompt(designId: string, failing: { category: string; jobId: string }[]): Promise<string> {
  const parts: string[] = []
  for (const f of failing) {
    const got = await getStudioStore().get(jobFileKey(designId, f.jobId, `checks/${f.category}.txt`)).catch(() => null)
    const lines = got ? failLines(got.body.toString('utf8')) : []
    if (lines.length) parts.push(`The studio's checker report for ${f.category}:\n${lines.join('\n')}`)
  }
  const text = fixChecksText(failing.map((f) => f.category))
  return parts.length ? `${text}\n\n${parts.join('\n\n')}` : text
}

/** `categories`: the pieces worn in the view the person saw, when it was Finalize's selection (sets.ts wornRevisions). */
export type FixClipping = { emote: string; bodyShape: View['bodyShape']; outfit: View['outfit']; categories?: string[] }
const OUTFIT_LABELS: Record<string, string> = { default: 'default', 'outfit-2': 'outfit 2', 'outfit-3': 'outfit 3' }
/** What the person's clipping report says in the conversation. */
export const clippingText = (kind: string, f: FixClipping) =>
  `It clips in the ${kind === 'emote' ? 'emote' : f.emote} (${f.bodyShape}, ${OUTFIT_LABELS[f.outfit]} outfit). Please fix it.`
/** What the agent is told: only what passes through, nothing else. */
export const clippingInstruction = (kind: string, f: FixClipping) => kind === 'emote'
  ? `Fix the clipping in the emote on the ${f.bodyShape} body with the ${OUTFIT_LABELS[f.outfit]} outfit: find where the arms, hands or props pass through the body or the base outfit’s clothes, and change only the parts of the animation that do. Change nothing else.`
  : `Fix the clipping in the ${f.emote} emote on the ${f.bodyShape} body with the ${OUTFIT_LABELS[f.outfit]} outfit: find which piece passes through the body, the base outfit’s clothes or another piece, and change only the parts that do. Change nothing else.`

export const WEARABLE_CATEGORIES = [
  'eyebrows', 'eyes', 'facial_hair', 'hair', 'mouth', 'upper_body', 'lower_body', 'feet', 'earring', 'eyewear', 'hat',
  'helmet', 'mask', 'tiara', 'top_head', 'hands_wear', 'skin',
] as const
export const BODY_SHAPES = ['male', 'female'] as const
export const OUTFITS = ['default', 'outfit-2', 'outfit-3'] as const
export const BASE_EMOTES = ['idle', 'wave', 'dance', 'clap', 'walk', 'run', 'jump'] as const
/** The sides an emote design's play views show it from. */
export const EMOTE_ANGLES = ['front', 'side', 'back'] as const
/** An emote design's emote view plays its own animation. */
export const OWN_EMOTE = 'own'
/** Inspect's frames: the eye-level ring, then the whole sphere (CONTRACT.md, `orbit-<bodyShape>`). */
export const ORBIT_RING = 24
export const ORBIT_FRAMES = 122

/** A signed link to an emote revision's sound, or null when it has none. */
export function soundUrl(designId: string, category: string, rev: { id: string; jobId: string; files: string[] }, expires: Date): string | null {
  const path = soundFile(category, rev.files)
  return path ? signPieceSound({ designId, revisionId: rev.id, jobId: rev.jobId, path }, expires) : null
}

/** The contract's view key, `<mode>-<bodyShape>-<outfit>[-<emote>]`: the one place it is made. */
export function viewKey(kind: string, view: View): string {
  if (kind === 'scene') return SCALE_KEY
  return `${kind === 'emote' ? 'emote' : 'spin'}-${view.bodyShape}-${view.outfit}${view.emote ? `-${view.emote}` : ''}`
}

export const orbitKey = (bodyShape: View['bodyShape']) => `orbit-${bodyShape}`
/** Inspect's view key: a scene piece has no body shape. */
export const orbitKeyFor = (kind: string, bodyShape: View['bodyShape']) => kind === 'scene' ? SCENE_ORBIT_KEY : orbitKey(bodyShape)

/**
 * An emote view with every piece worn: `walk-<bodyShape>-<outfit>-<emote>`, `own` for an emote design, which also has
 * play views from one side, `play-<bodyShape>-<outfit>-own-<angle>`.
 */
export function setViewKey(kind: string, view: View): string {
  if (kind === 'scene') return TOUR_KEY
  const emote = kind === 'emote' ? OWN_EMOTE : view.emote
  return view.angle ? `play-${view.bodyShape}-${view.outfit}-${emote}-${view.angle}` : `walk-${view.bodyShape}-${view.outfit}-${emote}`
}

/** The set of piece revisions a design-level view belongs to: the latest revision ids, sorted and joined. */
export function revisionsKey(pieces: { latestRevisionId: string | null }[]): string {
  return pieces.map((p) => p.latestRevisionId).filter((x): x is string => !!x).sort().join(',')
}

/**
 * How far a design is finalized: `pieceCount` pieces have a revision, `finalizedPieces` of them have been paid for at
 * some revision (a later revision of a finalized piece keeps it finalized). `finalizedAt` is when the first was.
 */
export type FinalizedCount = { finalizedPieces: number; pieceCount: number; categories: string[] }
const NONE: FinalizedCount = { finalizedPieces: 0, pieceCount: 0, categories: [] }

/**
 * Whether a scene design is a building or decor. Its pieces decide once it has any (a `building` piece makes it a
 * building; only `furniture_*` pieces make it decor, since the agent may build something other than what was chosen);
 * before that, the shape chosen at creation; with neither, a building.
 */
export function sceneShapeOf(stored: string | null, categories: string[]): 'building' | 'decor' {
  if (categories.includes('building')) return 'building'
  if (categories.length > 0 && categories.every((c) => c.startsWith('furniture_'))) return 'decor'
  return stored === 'decor' ? 'decor' : 'building'
}

export function publicDesign(d: Design, counts: FinalizedCount = NONE) {
  return {
    id: d.id, name: d.name, kind: d.kind, agent: d.agent, status: d.status, archivedAt: d.archivedAt, lastJobAt: d.lastJobAt,
    finalizedAt: d.finalizedAt, finalizedPieces: counts.finalizedPieces, pieceCount: counts.pieceCount, createdAt: d.createdAt,
    sceneShape: d.kind === 'scene' ? sceneShapeOf(d.sceneShape, counts.categories) : null,
  }
}

/** Each design's FinalizedCount, in one query. */
export async function finalizedCounts(designIds: string[], exec: Exec = db): Promise<Map<string, FinalizedCount>> {
  if (!designIds.length) return new Map()
  const rows = await exec.select({
    designId: studioPieces.designId,
    pieceCount: sql<number>`count(*)::int`,
    finalizedPieces: sql<number>`count(*) FILTER (WHERE EXISTS (SELECT 1 FROM studio_entitlements e
      WHERE e.design_id = studio_pieces.design_id AND e.category = studio_pieces.category))::int`,
    categories: sql<string[]>`array_agg(${studioPieces.category})`,
  }).from(studioPieces)
    .where(and(inArray(studioPieces.designId, designIds), isNotNull(studioPieces.latestRevisionId)))
    .groupBy(studioPieces.designId)
  return new Map(rows.map((r) => [r.designId, { finalizedPieces: r.finalizedPieces, pieceCount: r.pieceCount, categories: r.categories }]))
}

/** publicDesign for each design, with how far it is finalized. */
export async function publicDesigns(rows: Design[]) {
  const counts = await finalizedCounts(rows.map((d) => d.id))
  return rows.map((d) => publicDesign(d, counts.get(d.id)))
}

/**
 * Closed: paid for (finalizedAt) with no piece left that could be finalized now. A piece counts once it is finalized
 * at some revision; one the checker blocks, or with no revision yet, can't be paid for, so it doesn't hold the design
 * open (everything ticked closes a design as it always did). A partly finalized design with payable pieces left is
 * still open (LIV-81: it counts toward the open-design limit).
 */
const fullyFinalized = sql`(studio_designs.finalized_at IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM studio_pieces p JOIN studio_revisions r ON r.id = p.latest_revision_id
  WHERE p.design_id = studio_designs.id AND (r.checker->>'pass') IS DISTINCT FROM 'false'
    AND NOT EXISTS (SELECT 1 FROM studio_entitlements e WHERE e.design_id = p.design_id AND e.category = p.category)))`

export async function openDesignCount(userId: string): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(studioDesigns)
    .where(and(eq(studioDesigns.ownerId, userId), isNull(studioDesigns.archivedAt), sql`NOT ${fullyFinalized}`))
  return n
}

export async function totalDesignCount(userId: string): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(studioDesigns).where(eq(studioDesigns.ownerId, userId))
  return n
}

/** Free-finalize credits left, and how many are held by checkouts still open. */
async function freeFinalizes(userId: string, now: Date) {
  const [bal] = await db.select({ balance: studioFinalizeCredits.balance }).from(studioFinalizeCredits)
    .where(eq(studioFinalizeCredits.userId, userId))
  const [held] = await db.select({ n: sql<number>`coalesce(sum(${studioPayments.giftsHeld}), 0)::int` }).from(studioPayments)
    .where(and(eq(studioPayments.userId, userId), eq(studioPayments.kind, 'finalize'), eq(studioPayments.status, 'pending'),
      gt(studioPayments.expiresAt, now)))
  return { available: bal?.balance ?? 0, held: held.n }
}

export async function usage(userId: string, limit: number, now: Date) {
  const s = await promptStatus(userId, now)
  return {
    plan: s.plan,
    promptsLeft: s.left,
    credits: s.credits,
    giftedPrompts: s.gifted,
    freeFinalizes: await freeFinalizes(userId, now),
    left: s.left,
    trial: s.trial,
    allowance: s.allowance,
    resetsAt: s.resetsAt,
    // A trial's 2 designs are a total, archived ones included
    openDesigns: s.trial ? await totalDesignCount(userId) : await openDesignCount(userId),
    openDesignLimit: Number.isFinite(limit) ? limit : null,
    topup: { cents: config.studioPrices.topupCents, prompts: config.studioPrices.topupPrompts },
    creditCents: await creditBalance(userId), // Virvi credit, in USD cents
    mana: !!config.studioMana.recipient, // Pay with MANA is offered
  }
}

export async function designDetail(d: Design, now: Date, readerId = d.ownerId, support = false, actorId = readerId) {
  const pieces = await db.select().from(studioPieces).where(eq(studioPieces.designId, d.id)).orderBy(asc(studioPieces.createdAt))
  const revIds = pieces.map((p) => p.latestRevisionId).filter((x): x is string => !!x)
  const revs = revIds.length ? await db.select().from(studioRevisions).where(inArray(studioRevisions.id, revIds)) : []
  const renders = revIds.length ? await db.select().from(studioRenders).where(inArray(studioRenders.revisionId, revIds)) : []
  const expires = frameUrlExpiry(now)
  const previewExpires = new Date(now.getTime() + PREVIEW_MESH_TTL_MS)
  const finalized = await finalizedRevisions(d.id, readerId, support)
  const messages = await db.select().from(studioMessages).where(eq(studioMessages.designId, d.id))
    .orderBy(asc(studioMessages.createdAt), asc(studioMessages.id))
  const [active] = await db.select({
    id: studioJobs.id, type: studioJobs.type, status: studioJobs.status, createdAt: studioJobs.createdAt,
    fixClipping: sql<FixClipping | null>`${studioJobs.payload}->'fixClipping'`,
    userId: studioJobs.userId, byAdminId: studioJobs.byAdminId,
    phase: studioJobs.phase, progress: studioJobs.progress,
  }).from(studioJobs)
    .where(and(eq(studioJobs.designId, d.id), inArray(studioJobs.status, ['queued', 'taken'])))
    .orderBy(sql`CASE WHEN ${studioJobs.type} = 'prompt' THEN 0 ELSE 1 END`, asc(studioJobs.createdAt))
    .limit(1)
  // Who sent each prompt: a row from before senders were kept (user_id null) is the owner's
  const senderIds = [...new Set([d.ownerId, ...messages.map((m) => m.userId), active?.userId].filter((x): x is string => !!x))]
  const names = new Map((await db.select({ id: users.id, displayName: users.displayName }).from(users).where(inArray(users.id, senderIds)))
    .map((u) => [u.id, u.displayName]))
  const sender = (userId: string | null) => {
    const id = userId ?? d.ownerId
    return { userId: id, displayName: names.get(id) ?? null }
  }
  const [last] = await db.select({ jobId: studioJobs.id, status: studioJobs.status, result: studioJobs.result }).from(studioJobs)
    .where(and(eq(studioJobs.designId, d.id), eq(studioJobs.type, 'prompt')))
    .orderBy(desc(studioJobs.createdAt))
    .limit(1)
  return {
    design: publicDesign(d, (await finalizedCounts([d.id])).get(d.id)),
    wall: wallState(d),
    pieces: pieces.map((p) => {
      const rev = revs.find((r) => r.id === p.latestRevisionId)
      const views: Record<string, { status: string; frames: number; fps: number | null; urls: string[]; renderedAt: Date; pending?: boolean }> = {}
      for (const r of renders.filter((r) => r.revisionId === rev?.id)) {
        views[r.viewKey] = {
          status: r.status,
          frames: r.frames,
          fps: r.fps,
          renderedAt: r.createdAt,
          // an Inspect view whose whole sphere is still rendering behind its ring
          ...(r.viewKey.startsWith('orbit-') ? { pending: !!r.pendingJobId } : {}),
          urls: r.status === 'ready'
            ? Array.from({ length: r.frames }, (_, frame) => signRenderFrame(
              { designId: d.id, revisionId: r.revisionId, viewKey: r.viewKey, category: p.category, frame, jobId: r.jobId }, expires))
            : [],
        }
      }
      const previewMeshes: { male?: string; female?: string } = {}
      if (d.kind === 'wearable' && rev) {
        for (const shape of BODY_SHAPES) {
          if (wearableGlbFile(p.category, rev.files, shape)) {
            previewMeshes[shape] = signPreviewMesh(
              { designId: d.id, revisionId: rev.id, jobId: rev.jobId, category: p.category, bodyShape: shape, userId: actorId },
              previewExpires,
            )
          }
        }
      }
      return {
        id: p.id,
        category: p.category,
        name: p.name,
        revision: rev ? {
          number: rev.number, changeKind: rev.changeKind, checker: rev.checker, createdAt: rev.createdAt,
          // an emote's sound, for the previews to play with it
          sound: soundUrl(d.id, p.category, rev, expires),
        } : null,
        renders: views,
        ...(d.kind === 'wearable' ? { previewMeshes } : {}),
        finalized: finalized.filter((f) => f.category === p.category).map(({ category: _c, ...f }) => f),
      }
    }),
    // `support`: a Virvi admin wrote it (shown as Virvi support); who, is for the audit, not the page. `sender`: who
    // wrote a person's message, team message or help request (null for the agent's, the system's and support's)
    messages: messages.map((m) => ({
      id: m.id, role: m.role, agent: m.agent, text: m.text, proposal: m.proposal, jobId: m.jobId, createdAt: m.createdAt, support: !!m.byAdminId,
      sender: (m.role === 'user' || m.role === 'help' || m.role === 'team') && !m.byAdminId ? sender(m.userId) : null,
    })),
    uploads: (await listUploads(d.id)).map(publicUpload),
    // `senderName`: who sent the prompt running now (null for a render, or support's prompt)
    activeJob: active
      ? {
        id: active.id, type: active.type, status: active.status, createdAt: active.createdAt, fixClipping: active.fixClipping,
        // What the worker last reported, for clients that poll (the scene)
        phase: active.phase, progress: active.progress,
        senderName: active.type === 'prompt' && !active.byAdminId ? sender(active.userId).displayName : null,
      }
      : null,
    set: await setDetail(d, now),
    // Each agent reply that changed pieces, and the reader's own 👍 / 👎 of it (LIV-142)
    revisions: await designRevisions(d, readerId),
    lastPrompt: last
      ? { jobId: last.jobId, outcome: (last.result as { outcome?: string } | null)?.outcome ?? null, status: last.status }
      : null,
    // The usual wait from sending a prompt to the agent's first progress line, in seconds; absent below 5 timed jobs
    ...await typicalFirstReply(now),
    // The open request for Virvi support's help (studio/help.ts), or null
    help: await openHelp(d.id),
  }
}

async function typicalFirstReply(now: Date): Promise<{ typicalFirstReplySec?: number }> {
  const sec = await typicalFirstReplySec(now).catch(() => null)
  return sec === null ? {} : { typicalFirstReplySec: sec }
}

type Refusal = { status: number; body: Record<string, unknown> }
class Refused extends Error {
  constructor(public r: Refusal) { super(String(r.body.code ?? r.body.error)) }
}

/**
 * After a job is committed: make sure a machine will take it, or fail it plainly (refunding a counted prompt). A prompt
 * job records how its machine was got (timings.ts).
 */
export async function startWorker(designId: string, jobId: string, now: Date): Promise<void> {
  try {
    const machine = await ensureWorker(designId)
    await recordMachine(jobId, machine).catch((err) => console.error('[studio] timings not recorded:', err instanceof Error ? err.message : err))
  } catch (err) {
    console.error('[studio] worker start failed:', err instanceof Error ? err.message : err)
    await failJobs([jobId], START_FAILED, now)
  }
}

/**
 * `senderId`: who sent it (the owner or a collaborator, LIV-159): the prompt counts against their allowance, gifts,
 * credits, cost ceiling and try-agains, not the owner's, and the job and the message record them. On a shared design
 * the agent gets the sender's name in front of their own words, so it can tell who asked for what.
 *
 * `byAdminId`: a Virvi admin helping on the owner's design (Virvi support). Their prompt takes nothing from anyone's
 * allowance, gifts, credits or trial quota, and the cost ceiling doesn't stop it; the per-prompt limits, one prompt at
 * a time and an archived design's refusal still apply. The job and the message record the admin.
 *
 * `feedbackFor`: the sender's "Try again with this feedback" on a 👎'd revision (LIV-142), in their own words: free (no
 * allowance, gift or credit; past the cost ceiling it is refused), once per revision.
 */
export const NOTE_MAX = 4000
export const TEAM_MESSAGE_MAX = 2000
export const TEAM_CONTEXT_MAX_WORDS = 3000

export type TeamContextMessage = { sender: string; text: string }

/**
 * Keeps the most recent team chat messages within `maxWords` words, returned in chronological order.
 * If even the single newest message exceeds `maxWords`, keeps its trailing `maxWords` words.
 */
export function trimTeamContext(messages: TeamContextMessage[], maxWords = TEAM_CONTEXT_MAX_WORDS): TeamContextMessage[] {
  if (maxWords <= 0 || !messages.length) return []
  const kept: TeamContextMessage[] = []
  let used = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const trimmed = messages[i].text.trim()
    if (!trimmed) continue
    const words = trimmed.split(/\s+/)
    if (used + words.length > maxWords) {
      if (kept.length === 0) {
        kept.push({ sender: messages[i].sender, text: words.slice(-maxWords).join(' ') })
      }
      break
    }
    kept.push({ sender: messages[i].sender, text: trimmed })
    used += words.length
  }
  return kept.reverse()
}

/** The newest completed prompt job that actually reached the agent (excludes failed & off_topic). */
async function lastAgentPromptAt(designId: string, exec: Exec): Promise<Date | null> {
  const [last] = await exec.select({ createdAt: studioJobs.createdAt }).from(studioJobs)
    .where(and(eq(studioJobs.designId, designId), eq(studioJobs.type, 'prompt'), eq(studioJobs.status, 'done'),
      sql`coalesce(${studioJobs.result}->>'outcome', '') <> 'off_topic'`))
    .orderBy(desc(studioJobs.createdAt)).limit(1)
  return last?.createdAt ?? null
}

/**
 * The support notes the agent hasn't had: those since the newest prompt job it ran. A prompt the scope check stopped
 * (off topic) or that failed never reached it, so its notes go again with the next one.
 */
async function notesForAgent(designId: string, exec: Exec): Promise<string[]> {
  const since = await lastAgentPromptAt(designId, exec)
  const rows = await exec.select({ text: studioMessages.text }).from(studioMessages)
    .where(and(eq(studioMessages.designId, designId), eq(studioMessages.role, 'note'),
      ...(since ? [gt(studioMessages.createdAt, since)] : [])))
    .orderBy(asc(studioMessages.createdAt), asc(studioMessages.id))
  return rows.map((r) => r.text)
}

/**
 * Team chat messages the agent hasn't had yet (LIV-159 Phase 3): those since the newest prompt job it ran, capped at
 * 3,000 words keeping the most recent messages. Sent as a separate `teamContext` field so the scope check never screens
 * teammates' chatter as the sender's prompt.
 */
async function teamContextForAgent(designId: string, exec: Exec): Promise<TeamContextMessage[]> {
  const since = await lastAgentPromptAt(designId, exec)
  const rows = await exec.select({ text: studioMessages.text, displayName: users.displayName })
    .from(studioMessages)
    .leftJoin(users, eq(users.id, studioMessages.userId))
    .where(and(eq(studioMessages.designId, designId), eq(studioMessages.role, 'team'),
      ...(since ? [gt(studioMessages.createdAt, since)] : [])))
    .orderBy(asc(studioMessages.createdAt), asc(studioMessages.id))
  return trimTeamContext(rows.map((r) => ({ sender: r.displayName?.trim() || 'Teammate', text: r.text })))
}

/** A team message between members on a design (LIV-159 Phase 3): live in the room, no prompt used, no agent run, no bell. */
export async function addTeamMessage(d: Design, userId: string, text: string) {
  const [m] = await db.insert(studioMessages).values({ designId: d.id, role: 'team', text, userId }).returning()
  const [u] = await db.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId))
  await publishStudio(d.id, { type: 'message' })
  return {
    id: m.id, role: m.role, agent: null, text: m.text, proposal: null, jobId: null, createdAt: m.createdAt, support: false,
    sender: { userId, displayName: u?.displayName ?? null },
  }
}

/** A Virvi admin's note to the people on a design: in the conversation, the bell rings, and no agent runs. */
export async function addSupportNote(d: Design, adminId: string, text: string) {
  const [m] = await db.insert(studioMessages).values({ designId: d.id, role: 'note', text, byAdminId: adminId }).returning()
  await publishStudio(d.id, { type: 'message' })
  inBackground(notifySupportNote({ id: d.id, name: d.name }))
  // Support replied: the design's help request (if one is open) is answered
  await resolveHelp({ designId: d.id }, adminId, new Date())
  return { id: m.id, role: m.role, agent: null, text: m.text, proposal: null, jobId: null, createdAt: m.createdAt, support: true, sender: null }
}

export async function queuePrompt(
  design: Design,
  input: {
    text: string | null; selectedSlots: string[] | null; continue: boolean; fixChecks?: boolean; fixClipping?: FixClipping; byAdminId?: string
    feedbackFor?: string
    senderId: string
    /** The example prompt the words came from (prompt-ideas.ts): retired for everyone when this is the design's first prompt. */
    ideaId?: string
    /** Selected vertices from the browser hybrid editor (LIV-179, wearables only). */
    selection?: StudioVertexSelection
  },
  now: Date,
): Promise<{ ok: true; jobId: string } | ({ ok: false } & Refusal)> {
  let jobId: string
  let trialPrompt = false
  let senderName: string | null = null
  const senderId = input.senderId
  try {
    jobId = await db.transaction(async (tx) => {
      // One prompt at a time: lock the design, then check; the partial unique index backs this up
      const [d] = await tx.select().from(studioDesigns).where(eq(studioDesigns.id, design.id)).for('update')
      if (d.archivedAt) throw new Refused({ status: 409, body: { error: 'archived', code: 'archived' } })
      const [open] = await tx.select({ id: studioJobs.id }).from(studioJobs)
        .where(and(eq(studioJobs.designId, d.id), eq(studioJobs.type, 'prompt'), inArray(studioJobs.status, ['queued', 'taken'])))
      if (open) throw new Refused({ status: 409, body: { error: 'busy', code: 'busy' } })
      if (input.continue) {
        const [last] = await tx.select({ result: studioJobs.result }).from(studioJobs)
          .where(and(eq(studioJobs.designId, d.id), eq(studioJobs.type, 'prompt')))
          .orderBy(desc(studioJobs.createdAt)).limit(1)
        if (!CONTINUABLE.includes((last?.result as { outcome?: string } | null)?.outcome ?? '')) {
          throw new Refused({ status: 409, body: { error: 'nothing_to_continue', code: 'nothing_to_continue' } })
        }
      }
      let fixText: string | null = null
      let fixPrompt: string | null = null
      if (input.fixChecks) {
        // Fixing what the checker failed is the agent's job, so it doesn't use the allowance
        const latest = await tx.select({ category: studioPieces.category, checker: studioRevisions.checker, jobId: studioRevisions.jobId }).from(studioPieces)
          .innerJoin(studioRevisions, eq(studioRevisions.id, studioPieces.latestRevisionId))
          .where(eq(studioPieces.designId, d.id))
          .orderBy(asc(studioPieces.category))
        // A failed check with no FAIL in it (the checker itself broke) has nothing for the agent to fix
        const failing = latest.filter((p) => isFixable(p.checker))
        if (!failing.length) throw new Refused({ status: 409, body: { error: 'nothing_to_fix', code: 'nothing_to_fix' } })
        fixText = fixChecksText(failing.map((p) => p.category))
        fixPrompt = await fixChecksPrompt(d.id, failing)
      }
      if (input.feedbackFor) {
        // One sender's try-agains one at a time, so the daily count holds across their designs
        await lockTryAgains(tx, senderId)
        const block = await tryAgainBlock(tx, d.id, senderId, input.feedbackFor, now)
        if (block) throw new Refused({ status: block === 'try_again_limit' ? 429 : 409, body: { error: block, code: block } })
      }
      // A clipping report is the agent's mistake too: free, in the server's words. Support's prompts are never counted.
      const support = input.byAdminId ?? null
      const feedback = input.feedbackFor ?? null
      const counted = !support && !feedback && !input.continue && !input.fixChecks && !input.fixClipping
      const r = support ? { ok: true as const, day: null, from: null, poolContributionId: undefined, poolLedgerId: undefined }
        : await reservePrompt(senderId, now, { counted, designId: d.id, ...(feedback ? { gifts: false } : {}) }, tx)
      if (!r.ok) {
        const s = await promptStatus(senderId, now)
        if (s.trial && (r.reason === 'allowance' || r.reason === 'cost_ceiling')) throw new Refused({ status: 403, body: { error: 'account_required', action: 'more_prompts' } })
        if (r.reason === 'trial_busy') {
          throw new Refused({ status: 429, body: { error: 'trial_busy', message: 'Free tries are busy right now — create an account to keep going.' } })
        }
        throw new Refused({ status: 429, body: { error: r.reason, code: r.reason, resetsAt: r.reason === 'month_ceiling' ? s.monthResetsAt : s.resetsAt } })
      }
      trialPrompt = r.day === TRIAL_DAY
      // Asked before this prompt's own message goes in: an idea is used up by the design's first prompt only
      const first = !!input.ideaId && !(await tx.select({ id: studioMessages.id }).from(studioMessages)
        .where(and(eq(studioMessages.designId, d.id), eq(studioMessages.role, 'user'))).limit(1)).length
      const fix = input.fixClipping
      const text = input.continue ? CONTINUE_TEXT : fix ? clippingText(d.kind, fix) : fixText ?? input.text!
      await tx.insert(studioMessages).values({ designId: d.id, role: 'user', text, userId: senderId, byAdminId: support })
      if (!support) {
        const [u] = await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, senderId))
        senderName = u?.displayName ?? null
      }
      // Support's own words reach the agent marked as theirs; never scope-checked (that is for the designer's words).
      // On a shared design a member's own words carry their name
      const ownWords = !input.continue && !fix && !fixText
      const named = !support && senderName && await memberCount(d.id, tx) > 0 ? `${senderName}: ` : ''
      const prompt = fix ? clippingInstruction(d.kind, fix) : fixPrompt ?? (!ownWords ? text : support ? `${SUPPORT_PREFIX}${ownerWords(text)}` : `${named}${ownerWords(text)}`)
      const notes = (await notesForAgent(d.id, tx)).map((n) => `${NOTE_PREFIX}${n}\n\n`).join('')
      const teamContext = await teamContextForAgent(d.id, tx)
      const lessons = await liveLessons(d.kind, tx)
      const [job] = await tx.insert(studioJobs).values({
        designId: d.id,
        type: 'prompt',
        payload: {
          type: 'prompt',
          kind: d.kind,
          agent: d.agent,
          model: modelFor(d.agent),
          prompt: notes + prompt,
          selectedSlots: input.selectedSlots,
          limits: promptLimits(d.agent, d.kind),
          render: null,
          uploads: await uploadPaths(d.id, tx),
          // the user's own words; Continue and fixing the checks are the server's (a try-again is the sender's)
          check: counted || !!feedback,
          ...(fix ? { fixClipping: fix } : {}),
          // Teammates' discussion since the agent's last reply (LIV-159 Phase 3): context only, never scope-checked.
          // A worker that predates it ignores the field
          ...(teamContext.length ? { teamContext } : {}),
          // Selected vertices from the browser hybrid editor (LIV-179 Phase 1): wearables only, never scope-checked.
          // A worker that predates it ignores the field
          ...(input.selection ? { selection: input.selection } : {}),
          // Admin-approved lessons for this kind (LIV-142): the worker adds them to its instructions, never to the
          // conversation. A worker that predates them ignores the field
          ...(lessons.length ? { lessons } : {}),
          // Prices, paying and the buyer's rights, so the agent can answer questions about them. A worker that predates
          // it ignores the field
          pricing: pricingFacts(d.kind),
        },
        counted,
        countedDay: r.day,
        countedFrom: r.from,
        countedPoolContributionId: r.poolContributionId ?? null,
        userId: senderId,
        byAdminId: support,
        feedbackFor: feedback,
      }).returning({ id: studioJobs.id })
      if (r.poolLedgerId) await attachPoolLedgerJob(tx, r.poolLedgerId, job.id)
      await tx.update(studioDesigns).set({ status: 'building', lastJobAt: now }).where(eq(studioDesigns.id, d.id))
      if (first) await retireIdea(tx, input.ideaId!, senderId, d.id, now)
      return job.id
    })
  } catch (err) {
    if (err instanceof Refused) {
      if (err.r.body.error === 'account_required') recordTrialBlocked(senderId, String(err.r.body.action ?? 'more_prompts'))
      return { ok: false, ...err.r }
    }
    const unique = uniqueViolation(err)
    if (unique !== null) {
      if (unique === 'studio_jobs_feedback_for_uq') return { ok: false, status: 409, body: { error: 'already_tried', code: 'already_tried' } }
      return { ok: false, status: 409, body: { error: 'busy', code: 'busy' } }
    }
    throw err
  }
  if (trialPrompt) recordTrialEvent('prompt', senderId)
  await publishStudio(design.id, { type: 'job', jobId, status: 'queued', senderName })
  await startWorker(design.id, jobId, now)
  // After the commit, off the prompt's way, and never failing it (notifyPrompt logs its own failures)
  inBackground(notifyPrompt(design, senderId, senderName, !!input.byAdminId))
  if (!input.byAdminId && !trialPrompt) inBackground(checkStudioPromptMeterNotice(senderId, now))
  // Support stepped in with a prompt: the design's help request (if one is open) is answered
  if (input.byAdminId) await resolveHelp({ designId: design.id }, input.byAdminId, now)
  return { ok: true, jobId }
}

export const EDIT_LIMITS = { timeoutSec: 300, maxTurns: 0, costCeilingUsd: 0 }

/**
 * Queues a free manual vertex edit job (LIV-179 Phase 2, wearables only).
 * Stored as `studioJobs.type = 'prompt'` with `counted: false` and `payload.type = 'edit'` so the database's
 * one-open-prompt unique index guarantees mutual exclusion with agent prompts and concurrent collaborators,
 * while applying the result creates a normal revision with renders, checks, ratings, and finalize flow.
 */
export async function queueVertexEdit(
  design: Design,
  input: { vertexEdit: StudioVertexEdit; senderId: string; byAdminId?: string },
  now: Date,
): Promise<{ ok: true; jobId: string } | ({ ok: false } & Refusal)> {
  let jobId: string
  let senderName: string | null = null
  const { vertexEdit, senderId } = input
  const support = input.byAdminId ?? null
  try {
    jobId = await db.transaction(async (tx) => {
      const [d] = await tx.select().from(studioDesigns).where(eq(studioDesigns.id, design.id)).for('update')
      if (d.archivedAt) throw new Refused({ status: 409, body: { error: 'archived', code: 'archived' } })
      if (d.kind !== 'wearable') {
        throw new Refused({ status: 400, body: { error: 'manual vertex edits are only supported on wearable designs', code: 'invalid_vertex_edit' } })
      }
      const [open] = await tx.select({ id: studioJobs.id }).from(studioJobs)
        .where(and(eq(studioJobs.designId, d.id), eq(studioJobs.type, 'prompt'), inArray(studioJobs.status, ['queued', 'taken'])))
      if (open) throw new Refused({ status: 409, body: { error: 'busy', code: 'busy' } })

      const [piece] = await tx.select({ id: studioPieces.id, latestRevisionId: studioPieces.latestRevisionId })
        .from(studioPieces)
        .where(and(eq(studioPieces.designId, d.id), eq(studioPieces.category, vertexEdit.category)))
      if (!piece?.latestRevisionId) {
        throw new Refused({ status: 404, body: { error: 'piece_not_found', code: 'piece_not_found' } })
      }

      if (!support) {
        const [u] = await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, senderId))
        senderName = u?.displayName ?? null
      }

      const text = `Manual vertex edit on ${vertexEdit.category} (${vertexEdit.bodyShape}): ${vertexEdit.deltas.length} ${vertexEdit.deltas.length === 1 ? 'vertex' : 'vertices'}`
      await tx.insert(studioMessages).values({ designId: d.id, role: 'user', text, userId: senderId, byAdminId: support })

      const [job] = await tx.insert(studioJobs).values({
        designId: d.id,
        type: 'prompt',
        payload: {
          type: 'edit',
          kind: 'wearable',
          agent: null,
          model: null,
          prompt: null,
          selectedSlots: null,
          limits: EDIT_LIMITS,
          render: null,
          vertexEdit,
        },
        counted: false,
        userId: senderId,
        byAdminId: support,
      }).returning({ id: studioJobs.id })

      await tx.update(studioDesigns).set({ status: 'building', lastJobAt: now }).where(eq(studioDesigns.id, d.id))
      return job.id
    })
  } catch (err) {
    if (err instanceof Refused) return { ok: false, ...err.r }
    if (uniqueViolation(err) !== null) return { ok: false, status: 409, body: { error: 'busy', code: 'busy' } }
    throw err
  }
  await publishStudio(design.id, { type: 'job', jobId, status: 'queued', senderName })
  await startWorker(design.id, jobId, now)
  return { ok: true, jobId }
}

export const renderPayload = (kind: string, render: Record<string, unknown>) => ({
  type: 'render', kind, agent: null, model: null, prompt: null, selectedSlots: null, limits: RENDER_LIMITS, render,
})

/** Queues the whole Inspect sphere behind a ring, in the background, as the job that will replace the ring's frames. */
export async function queueFullOrbit(
  exec: Exec, design: { id: string; kind: string }, revisionId: string, category: string, bodyShape: View['bodyShape'],
): Promise<string> {
  const [job] = await exec.insert(studioJobs).values({
    designId: design.id,
    type: 'render',
    background: true,
    payload: renderPayload(design.kind, { categories: [category], bodyShape, mode: 'orbit', ring: false }),
  }).returning({ id: studioJobs.id })
  await exec.update(studioRenders).set({ pendingJobId: job.id })
    .where(and(eq(studioRenders.revisionId, revisionId), eq(studioRenders.viewKey, orbitKeyFor(design.kind, bodyShape))))
  return job.id
}

/**
 * Inspect: a piece alone from every angle. A missing view queues the eye-level ring (shown as soon as it lands) and
 * the rest of the sphere behind it, in the background. A ring whose sphere never came gets the sphere queued again.
 */
export async function requestOrbit(
  design: Design,
  category: string,
  bodyShape: View['bodyShape'],
  now: Date,
): Promise<{ status: 'ready'; frames: number; urls: string[] } | { status: 'queued' } | null> {
  const [piece] = await db.select().from(studioPieces)
    .where(and(eq(studioPieces.designId, design.id), eq(studioPieces.category, category)))
  if (!piece?.latestRevisionId) return null
  const revisionId = piece.latestRevisionId
  const key = orbitKeyFor(design.kind, bodyShape)
  const queued = await db.transaction(async (tx) => {
    await tx.select({ id: studioDesigns.id }).from(studioDesigns).where(eq(studioDesigns.id, design.id)).for('update')
    const [row] = await tx.select().from(studioRenders)
      .where(and(eq(studioRenders.revisionId, revisionId), eq(studioRenders.viewKey, key)))
    if (row?.status === 'ready') {
      if (row.frames < ORBIT_FRAMES && !row.pendingJobId) return { ready: row, jobId: await queueFullOrbit(tx, design, revisionId, category, bodyShape) }
      return { ready: row }
    }
    if (row?.status === 'queued') return {}
    const [ring] = await tx.insert(studioJobs).values({
      designId: design.id,
      type: 'render',
      payload: renderPayload(design.kind, { categories: [category], bodyShape, mode: 'orbit', ring: true }),
    }).returning({ id: studioJobs.id })
    await tx.insert(studioRenders).values({ revisionId, viewKey: key, jobId: ring.id, status: 'queued', frames: 0 })
      .onConflictDoUpdate({ target: [studioRenders.revisionId, studioRenders.viewKey], set: { jobId: ring.id, status: 'queued', frames: 0 } })
    await queueFullOrbit(tx, design, revisionId, category, bodyShape)
    await tx.update(studioDesigns).set({ lastJobAt: now }).where(eq(studioDesigns.id, design.id))
    return { jobId: ring.id }
  })
  if (queued.jobId) {
    await publishStudio(design.id, { type: 'job', jobId: queued.jobId, status: 'queued' })
    await startWorker(design.id, queued.jobId, now)
  }
  if (!queued.ready) return { status: 'queued' }
  const r = queued.ready
  const expires = frameUrlExpiry(now)
  return {
    status: 'ready',
    frames: r.frames,
    urls: Array.from({ length: r.frames }, (_, frame) => signRenderFrame(
      { designId: design.id, revisionId: r.revisionId, viewKey: r.viewKey, category, frame, jobId: r.jobId }, expires)),
  }
}

export async function requestRender(
  design: Design,
  category: string,
  view: View,
  now: Date,
): Promise<{ status: 'ready'; frames: number; urls: string[] } | { status: 'queued' } | null> {
  const [piece] = await db.select().from(studioPieces)
    .where(and(eq(studioPieces.designId, design.id), eq(studioPieces.category, category)))
  if (!piece?.latestRevisionId) return null
  const key = viewKey(design.kind, view)
  const queued = await db.transaction(async (tx) => {
    await tx.select({ id: studioDesigns.id }).from(studioDesigns).where(eq(studioDesigns.id, design.id)).for('update')
    const [row] = await tx.select().from(studioRenders)
      .where(and(eq(studioRenders.revisionId, piece.latestRevisionId!), eq(studioRenders.viewKey, key)))
    if (row?.status === 'ready') return { ready: row }
    if (row?.status === 'queued') return { already: true as const }
    const [job] = await tx.insert(studioJobs).values({
      designId: design.id,
      type: 'render',
      payload: renderPayload(design.kind, { categories: [category], ...view }),
    }).returning({ id: studioJobs.id })
    await tx.insert(studioRenders).values({ revisionId: piece.latestRevisionId!, viewKey: key, jobId: job.id, status: 'queued', frames: 0 })
      .onConflictDoUpdate({ target: [studioRenders.revisionId, studioRenders.viewKey], set: { jobId: job.id, status: 'queued', frames: 0 } })
    await tx.update(studioDesigns).set({ lastJobAt: now }).where(eq(studioDesigns.id, design.id))
    return { jobId: job.id }
  })
  if ('ready' in queued && queued.ready) {
    const r = queued.ready
    const expires = frameUrlExpiry(now)
    return {
      status: 'ready',
      frames: r.frames,
      urls: Array.from({ length: r.frames }, (_, frame) => signRenderFrame(
        { designId: design.id, revisionId: r.revisionId, viewKey: r.viewKey, category, frame, jobId: r.jobId }, expires)),
    }
  }
  if ('jobId' in queued && queued.jobId) {
    await publishStudio(design.id, { type: 'job', jobId: queued.jobId, status: 'queued' })
    await startWorker(design.id, queued.jobId, now)
  }
  return { status: 'queued' }
}
