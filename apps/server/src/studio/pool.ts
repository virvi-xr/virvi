/**
 * Design Studio shared prompt pool (LIV-159 phase 2).
 *
 * Rules from docs/superpowers/specs/2026-11-10-studio-collaboration-design.md:
 * - Any owner or collaborator can contribute their own gifted or bought prompts (never daily allowance) into a design's pool.
 * - Spending order: sender's daily allowance -> design pool (oldest open contribution first) -> sender's own gifted -> bought.
 * - Pooled bought prompts remain subject to the sender's daily cost ceiling; pooled gifted prompts skip it.
 * - A given-back prompt (job error, lost, free off-topic) returns to its pool contribution if still open & contributor still on
 *   the active design; otherwise returns directly to the original contributor's account balance.
 * - Contributors can take back their unspent prompts any time; unspent prompts auto-return on leave, remove, demote to viewer,
 *   archive, or design delete. On account delete, the deleted user's unspent pool contributions are dropped (returned to nobody).
 * - Every movement is recorded in studio_design_pool_ledger.
 */
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  studioDesignMembers,
  studioDesignPoolContributions,
  studioDesignPoolLedger,
  studioDesigns,
  studioPromptCredits,
  users,
} from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'

export type PoolExec = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]
export type PoolKind = 'gift' | 'credit'

export class PoolError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code)
  }
}

export const POOL_MAX_ADD = 1000

async function creditUserPrompts(exec: PoolExec, userId: string, kind: PoolKind, amount: number, now: Date): Promise<void> {
  if (amount <= 0) return
  if (kind === 'gift') {
    await exec.insert(studioPromptCredits).values({ userId, gifted: amount, updatedAt: now })
      .onConflictDoUpdate({
        target: studioPromptCredits.userId,
        set: { gifted: sql`${studioPromptCredits.gifted} + ${amount}`, updatedAt: now },
      })
  } else {
    await exec.insert(studioPromptCredits).values({ userId, balance: amount, updatedAt: now })
      .onConflictDoUpdate({
        target: studioPromptCredits.userId,
        set: { balance: sql`${studioPromptCredits.balance} + ${amount}`, updatedAt: now },
      })
  }
}

/** Contribute gifted or bought prompts from the caller's own balance into the design's shared pool. */
export async function addToDesignPool(
  designId: string,
  userId: string,
  kind: PoolKind,
  amount: number,
  now = new Date(),
): Promise<{ contributionId: string }> {
  if (!Number.isInteger(amount) || amount < 1 || amount > POOL_MAX_ADD) {
    throw new PoolError(400, 'invalid_amount', `Amount must be a whole number between 1 and ${POOL_MAX_ADD}.`)
  }

  return db.transaction(async (tx) => {
    const [d] = await tx.select({ id: studioDesigns.id, archivedAt: studioDesigns.archivedAt })
      .from(studioDesigns).where(eq(studioDesigns.id, designId)).for('update')
    if (!d) throw new PoolError(404, 'not_found')
    if (d.archivedAt) throw new PoolError(409, 'archived', 'Archived designs cannot accept pool prompts.')

    const deducted = kind === 'gift'
      ? await tx.execute(sql`
          UPDATE studio_prompt_credits
          SET gifted = gifted - ${amount}, updated_at = ${now.toISOString()}::timestamptz
          WHERE user_id = ${userId} AND gifted >= ${amount}
          RETURNING gifted`)
      : await tx.execute(sql`
          UPDATE studio_prompt_credits
          SET balance = balance - ${amount}, updated_at = ${now.toISOString()}::timestamptz
          WHERE user_id = ${userId} AND balance >= ${amount}
          RETURNING balance`)

    if (!(deducted as unknown as unknown[]).length) {
      throw new PoolError(409, 'insufficient_prompts', kind === 'gift' ? 'Not enough gifted prompts.' : 'Not enough bought prompts.')
    }

    const [contrib] = await tx.insert(studioDesignPoolContributions).values({
      designId,
      userId,
      kind,
      amount,
      remaining: amount,
      createdAt: now,
    }).returning({ id: studioDesignPoolContributions.id })

    await tx.insert(studioDesignPoolLedger).values({
      designId,
      contributionId: contrib.id,
      userId,
      kind,
      action: 'add',
      delta: amount,
      createdAt: now,
    })

    return { contributionId: contrib.id }
  })
}

/** Take back unspent prompts contributed by the caller (all, a specific contribution, or up to `amount`). */
export async function takeBackFromDesignPool(
  designId: string,
  userId: string,
  opts: { contributionId?: string; amount?: number },
  now = new Date(),
): Promise<{ returned: number }> {
  if (opts.amount !== undefined && (!Number.isInteger(opts.amount) || opts.amount < 1)) {
    throw new PoolError(400, 'invalid_amount', 'Amount must be a positive whole number.')
  }
  if (opts.contributionId !== undefined && !isUuid(opts.contributionId)) {
    throw new PoolError(404, 'contribution_not_found')
  }

  return db.transaction(async (tx) => {
    await tx.select({ id: studioDesigns.id }).from(studioDesigns).where(eq(studioDesigns.id, designId)).for('update')

    const conds = [
      eq(studioDesignPoolContributions.designId, designId),
      eq(studioDesignPoolContributions.userId, userId),
      isNull(studioDesignPoolContributions.closedAt),
      gt(studioDesignPoolContributions.remaining, 0),
    ]
    if (opts.contributionId) conds.push(eq(studioDesignPoolContributions.id, opts.contributionId))

    // Take back newest contributions first so partial take-backs leave older queue positions intact
    const open = await tx.select().from(studioDesignPoolContributions)
      .where(and(...conds))
      .orderBy(desc(studioDesignPoolContributions.createdAt), desc(studioDesignPoolContributions.id))
      .for('update')

    if (!open.length) {
      if (opts.contributionId) throw new PoolError(404, 'contribution_not_found')
      throw new PoolError(409, 'nothing_to_take_back', 'You have no unspent prompts in this pool.')
    }

    let leftToTake = opts.amount ?? open.reduce((sum, c) => sum + c.remaining, 0)
    let returned = 0

    for (const c of open) {
      if (leftToTake <= 0) break
      const take = Math.min(c.remaining, leftToTake)
      const nextRem = c.remaining - take
      await tx.update(studioDesignPoolContributions)
        .set({ remaining: nextRem, ...(nextRem === 0 ? { closedAt: now } : {}) })
        .where(eq(studioDesignPoolContributions.id, c.id))
      await creditUserPrompts(tx, userId, c.kind, take, now)
      await tx.insert(studioDesignPoolLedger).values({
        designId,
        contributionId: c.id,
        userId,
        kind: c.kind,
        action: 'take_back',
        delta: -take,
        createdAt: now,
      })
      leftToTake -= take
      returned += take
    }

    return { returned }
  })
}

/**
 * Atomically spends 1 prompt from the oldest open eligible pool contribution on `designId`.
 * Runs inside the prompt-reservation transaction.
 */
export async function spendFromDesignPool(
  exec: PoolExec,
  designId: string,
  senderId: string,
  opts: { allowGift: boolean; allowCredit: boolean },
  now: Date,
): Promise<{ contributionId: string; ledgerId: string; kind: PoolKind } | null> {
  if (!opts.allowGift && !opts.allowCredit) return null

  const kindCond =
    opts.allowGift && opts.allowCredit
      ? undefined
      : eq(studioDesignPoolContributions.kind, opts.allowGift ? 'gift' : 'credit')

  const [contrib] = await exec
    .select()
    .from(studioDesignPoolContributions)
    .where(and(
      eq(studioDesignPoolContributions.designId, designId),
      isNull(studioDesignPoolContributions.closedAt),
      gt(studioDesignPoolContributions.remaining, 0),
      ...(kindCond ? [kindCond] : []),
    ))
    .orderBy(asc(studioDesignPoolContributions.createdAt), asc(studioDesignPoolContributions.id))
    .limit(1)
    .for('update')

  if (!contrib) return null

  await exec.update(studioDesignPoolContributions)
    .set({ remaining: sql`${studioDesignPoolContributions.remaining} - 1` })
    .where(eq(studioDesignPoolContributions.id, contrib.id))

  const [entry] = await exec.insert(studioDesignPoolLedger).values({
    designId,
    contributionId: contrib.id,
    userId: senderId,
    kind: contrib.kind,
    action: 'spend',
    delta: -1,
    createdAt: now,
  }).returning({ id: studioDesignPoolLedger.id })

  return { contributionId: contrib.id, ledgerId: entry.id, kind: contrib.kind }
}

/** Attach the created jobId onto the pool spend ledger row inside the same transaction. */
export async function attachPoolLedgerJob(exec: PoolExec, ledgerId: string, jobId: string): Promise<void> {
  await exec.update(studioDesignPoolLedger)
    .set({ jobId })
    .where(eq(studioDesignPoolLedger.id, ledgerId))
}

/**
 * Returns 1 prompt from a failed/lost/free-off-topic job back to its originating pool contribution.
 * If the contribution has since been closed/taken back, or the contributor left, or the design was archived,
 * returns the prompt directly to the original contributor's personal balance.
 */
export async function giveBackToDesignPool(
  exec: PoolExec,
  contributionId: string | null | undefined,
  fallbackKind: PoolKind,
  senderId: string,
  jobId: string | null | undefined,
  reason: string,
  now: Date,
): Promise<void> {
  if (!contributionId) {
    // Fallback if contribution row was deleted
    await creditUserPrompts(exec, senderId, fallbackKind, 1, now)
    return
  }

  const [contrib] = await exec
    .select()
    .from(studioDesignPoolContributions)
    .where(eq(studioDesignPoolContributions.id, contributionId))
    .for('update')

  if (!contrib) {
    await creditUserPrompts(exec, senderId, fallbackKind, 1, now)
    return
  }

  // Check whether the design is still active and the contributor is still an active member/owner
  const [design] = await exec
    .select({ ownerId: studioDesigns.ownerId, archivedAt: studioDesigns.archivedAt })
    .from(studioDesigns)
    .where(eq(studioDesigns.id, contrib.designId))

  let contributorActiveOnDesign = false
  if (design && !design.archivedAt && contrib.userId) {
    if (design.ownerId === contrib.userId) {
      contributorActiveOnDesign = true
    } else {
      const [m] = await exec
        .select({ role: studioDesignMembers.role })
        .from(studioDesignMembers)
        .where(and(
          eq(studioDesignMembers.designId, contrib.designId),
          eq(studioDesignMembers.userId, contrib.userId),
          isNull(studioDesignMembers.leftAt),
        ))
      contributorActiveOnDesign = m?.role === 'collaborator'
    }
  }

  if (!contrib.closedAt && contributorActiveOnDesign) {
    await exec.update(studioDesignPoolContributions)
      .set({ remaining: sql`${studioDesignPoolContributions.remaining} + 1` })
      .where(eq(studioDesignPoolContributions.id, contrib.id))

    await exec.insert(studioDesignPoolLedger).values({
      designId: contrib.designId,
      contributionId: contrib.id,
      userId: senderId,
      kind: contrib.kind,
      action: 'give_back',
      delta: 1,
      reason,
      jobId: jobId ?? null,
      createdAt: now,
    })
    return
  }

  // Contribution was closed/returned or contributor left: return directly to the original giver's account
  if (contrib.userId) {
    await creditUserPrompts(exec, contrib.userId, contrib.kind, 1, now)
  }
  await exec.insert(studioDesignPoolLedger).values({
    designId: contrib.designId,
    contributionId: contrib.id,
    userId: contrib.userId ?? senderId,
    kind: contrib.kind,
    action: 'give_back',
    delta: 0,
    reason: `${reason}:returned_to_contributor`,
    jobId: jobId ?? null,
    createdAt: now,
  })
}

/** Auto-return all open unspent pool prompts of one member on one design (on leave, remove, or demote to viewer). */
export async function returnMemberPool(
  exec: PoolExec,
  designId: string,
  userId: string,
  reason: 'leave' | 'remove' | 'demote',
  now: Date,
): Promise<number> {
  const open = await exec.select().from(studioDesignPoolContributions)
    .where(and(
      eq(studioDesignPoolContributions.designId, designId),
      eq(studioDesignPoolContributions.userId, userId),
      isNull(studioDesignPoolContributions.closedAt),
      gt(studioDesignPoolContributions.remaining, 0),
    ))
    .orderBy(asc(studioDesignPoolContributions.createdAt), asc(studioDesignPoolContributions.id))
    .for('update')

  let total = 0
  for (const c of open) {
    await exec.update(studioDesignPoolContributions)
      .set({ remaining: 0, closedAt: now })
      .where(eq(studioDesignPoolContributions.id, c.id))
    await creditUserPrompts(exec, userId, c.kind, c.remaining, now)
    await exec.insert(studioDesignPoolLedger).values({
      designId,
      contributionId: c.id,
      userId,
      kind: c.kind,
      action: 'return',
      delta: -c.remaining,
      reason,
      createdAt: now,
    })
    total += c.remaining
  }
  return total
}

/** Auto-return every contributor's open unspent pool prompts on a design (on archive or delete). */
export async function returnDesignPool(
  exec: PoolExec,
  designId: string,
  reason: 'archive' | 'delete',
  now: Date,
): Promise<number> {
  const open = await exec.select().from(studioDesignPoolContributions)
    .where(and(
      eq(studioDesignPoolContributions.designId, designId),
      isNull(studioDesignPoolContributions.closedAt),
      gt(studioDesignPoolContributions.remaining, 0),
    ))
    .orderBy(asc(studioDesignPoolContributions.createdAt), asc(studioDesignPoolContributions.id))
    .for('update')

  let total = 0
  for (const c of open) {
    await exec.update(studioDesignPoolContributions)
      .set({ remaining: 0, closedAt: now })
      .where(eq(studioDesignPoolContributions.id, c.id))
    if (c.userId) {
      await creditUserPrompts(exec, c.userId, c.kind, c.remaining, now)
    }
    await exec.insert(studioDesignPoolLedger).values({
      designId,
      contributionId: c.id,
      userId: c.userId,
      kind: c.kind,
      action: 'return',
      delta: -c.remaining,
      reason,
      createdAt: now,
    })
    total += c.remaining
  }
  return total
}

/**
 * When a user deletes their account (LIV-159 spec):
 * their unspent pool contributions on any design are dropped (zeroed & closed, returned to nobody).
 */
export async function dropUserPoolOnAccountDelete(exec: PoolExec, userId: string, now: Date): Promise<number> {
  const open = await exec.select().from(studioDesignPoolContributions)
    .where(and(
      eq(studioDesignPoolContributions.userId, userId),
      isNull(studioDesignPoolContributions.closedAt),
      gt(studioDesignPoolContributions.remaining, 0),
    ))
    .orderBy(asc(studioDesignPoolContributions.id))
    .for('update')

  let total = 0
  for (const c of open) {
    await exec.update(studioDesignPoolContributions)
      .set({ remaining: 0, closedAt: now })
      .where(eq(studioDesignPoolContributions.id, c.id))
    await exec.insert(studioDesignPoolLedger).values({
      designId: c.designId,
      contributionId: c.id,
      userId: null,
      kind: c.kind,
      action: 'return',
      delta: -c.remaining,
      reason: 'account_delete',
      createdAt: now,
    })
    total += c.remaining
  }
  return total
}

/** Fast count of remaining open prompts in a design's shared pool. */
export async function designPoolRemaining(designId: string, exec: PoolExec = db): Promise<number> {
  const [row] = await exec
    .select({ total: sql<number>`coalesce(sum(${studioDesignPoolContributions.remaining}), 0)::int` })
    .from(studioDesignPoolContributions)
    .where(and(
      eq(studioDesignPoolContributions.designId, designId),
      isNull(studioDesignPoolContributions.closedAt),
      gt(studioDesignPoolContributions.remaining, 0),
    ))
  return Number(row?.total ?? 0)
}

/** Full pool state for the design's Pool panel. */
export async function getDesignPool(designId: string, viewerUserId: string) {
  const [contribs, ledgerRows, myCreditRow] = await Promise.all([
    db.select({
      id: studioDesignPoolContributions.id,
      userId: studioDesignPoolContributions.userId,
      displayName: users.displayName,
      kind: studioDesignPoolContributions.kind,
      amount: studioDesignPoolContributions.amount,
      remaining: studioDesignPoolContributions.remaining,
      createdAt: studioDesignPoolContributions.createdAt,
      closedAt: studioDesignPoolContributions.closedAt,
    })
      .from(studioDesignPoolContributions)
      .leftJoin(users, eq(users.id, studioDesignPoolContributions.userId))
      .where(eq(studioDesignPoolContributions.designId, designId))
      .orderBy(asc(studioDesignPoolContributions.createdAt), asc(studioDesignPoolContributions.id)),

    db.select({
      id: studioDesignPoolLedger.id,
      contributionId: studioDesignPoolLedger.contributionId,
      userId: studioDesignPoolLedger.userId,
      displayName: users.displayName,
      kind: studioDesignPoolLedger.kind,
      action: studioDesignPoolLedger.action,
      delta: studioDesignPoolLedger.delta,
      reason: studioDesignPoolLedger.reason,
      createdAt: studioDesignPoolLedger.createdAt,
    })
      .from(studioDesignPoolLedger)
      .leftJoin(users, eq(users.id, studioDesignPoolLedger.userId))
      .where(eq(studioDesignPoolLedger.designId, designId))
      .orderBy(desc(studioDesignPoolLedger.createdAt), desc(studioDesignPoolLedger.id))
      .limit(100),

    db.select({ balance: studioPromptCredits.balance, gifted: studioPromptCredits.gifted })
      .from(studioPromptCredits)
      .where(eq(studioPromptCredits.userId, viewerUserId)),
  ])

  let giftedRemaining = 0
  let creditRemaining = 0
  for (const c of contribs) {
    if (c.closedAt || c.remaining <= 0) continue
    if (c.kind === 'gift') giftedRemaining += c.remaining
    else creditRemaining += c.remaining
  }

  // Net pool usage per person (spends minus give-backs)
  const usedMap = new Map<string, { userId: string | null; displayName: string | null; used: number }>()
  for (const row of ledgerRows) {
    if (row.action !== 'spend' && row.action !== 'give_back') continue
    const key = row.userId ?? 'deleted'
    const cur = usedMap.get(key) ?? { userId: row.userId, displayName: row.displayName, used: 0 }
    if (row.action === 'spend') cur.used += Math.abs(row.delta)
    else if (row.action === 'give_back') cur.used = Math.max(0, cur.used - 1)
    usedMap.set(key, cur)
  }

  return {
    totalRemaining: giftedRemaining + creditRemaining,
    giftedRemaining,
    creditRemaining,
    contributions: contribs.map((c) => ({
      id: c.id,
      userId: c.userId,
      displayName: c.displayName,
      kind: c.kind,
      amount: c.amount,
      remaining: c.remaining,
      createdAt: c.createdAt.toISOString(),
      closedAt: c.closedAt ? c.closedAt.toISOString() : null,
    })),
    usageByMember: [...usedMap.values()].filter((u) => u.used > 0).sort((a, b) => b.used - a.used),
    ledger: ledgerRows.slice(0, 50).map((l) => ({
      id: l.id,
      contributionId: l.contributionId,
      userId: l.userId,
      displayName: l.displayName,
      kind: l.kind,
      action: l.action,
      delta: l.delta,
      reason: l.reason,
      createdAt: l.createdAt.toISOString(),
    })),
    myCredits: {
      gifted: myCreditRow[0]?.gifted ?? 0,
      balance: myCreditRow[0]?.balance ?? 0,
    },
  }
}
