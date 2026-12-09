import { and, eq, gte, lt, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { studioPromptCredits, studioUsageDays, studioTrialSpendDays, users } from '../db/schema.js'
import { config } from '../config.js'
import { entitlements } from '../billing/entitlements.js'
import { notifyStudioPromptMeter } from '../notifications/notifications.js'
import { giveBackToDesignPool, spendFromDesignPool } from './pool.js'

/**
 * The Design Studio's daily prompt allowance and the hidden daily cost ceiling, per user and UTC day. A prompt counts
 * when it is accepted and is given back when its job ends in `error` or is lost. The allowance applies even when
 * config.allFeaturesUnlocked: prompts run on Virvi's paid agent keys.
 *
 * Spending order (LIV-159 phase 2, LIV-176):
 * 1. Sender's own daily allowance (obeys daily & monthly cost ceilings)
 * 2. Design's shared prompt pool (oldest open contribution first; pooled gifts and bought prompts skip cost ceilings)
 * 3. Sender's own gifted prompts (skip cost ceilings)
 * 4. Sender's own bought prompts (skip cost ceilings; free/uncounted runs never spend bought prompts)
 */

export type PromptSource = 'allowance' | 'pool_gift' | 'pool_credit' | 'gift' | 'credit'

/** A database handle or an open transaction. */
export type Exec = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export const utcDay = (now: Date) => now.toISOString().slice(0, 10)

function nextUtcMidnight(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString()
}

function nextUtcMonth(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString()
}

/** Trials keep their usage on this sentinel day, so their allowance is a total, not per day. */
export const TRIAL_DAY = '1970-01-01'

export async function isTrialUser(userId: string, exec: Exec = db): Promise<boolean> {
  const [u] = await exec.select({ isTrial: users.isTrial }).from(users).where(eq(users.id, userId))
  return !!u?.isTrial
}

/**
 * The day a job's cost and give-back go on. A job counted on TRIAL_DAY whose owner is no longer a trial (converted, or
 * merged into an account, while it ran) books on today's row: the account's usage is per day and its trial row is gone.
 */
export async function jobDay(userId: string, countedDay: string | null, now: Date, exec: Exec = db): Promise<string> {
  if (countedDay === TRIAL_DAY) return (await isTrialUser(userId, exec)) ? TRIAL_DAY : utcDay(now)
  return countedDay ?? utcDay(now)
}

/** The usage day a user's prompts and cost are kept on. */
export async function usageDay(userId: string, now: Date): Promise<string> {
  return (await isTrialUser(userId)) ? TRIAL_DAY : utcDay(now)
}

async function limitsFor(userId: string, exec: Exec = db) {
  if (await isTrialUser(userId, exec)) {
    // A trial's usage is one total on TRIAL_DAY, capped by its own ceiling and the shared trial budget
    return { trial: true, plan: 'trial', allowance: config.trialPrompts, ceiling: config.trialCostCeilingUsd, monthCeiling: Infinity }
  }
  // LIV-157: a self-hosted Studio runs on the owner's own agent keys: the owner sets each account's daily prompts, and
  // a daily cost ceiling only if they want one
  if (config.studioFree) {
    return { trial: false, plan: 'self_hosted', allowance: config.studioSelfHostedPromptsPerDay, ceiling: config.studioSelfHostedDailyCostUsd ?? Infinity, monthCeiling: Infinity }
  }
  const ent = await entitlements(userId)
  return {
    trial: false,
    plan: ent.tier as string,
    allowance: ent.limits.studioPromptsPerDay,
    ceiling: ent.limits.studioDailyCostCeilingUsd,
    monthCeiling: ent.limits.studioMonthlyCostCeilingUsd,
  }
}

/** What a user's Studio use has cost this UTC calendar month. */
async function monthCost(userId: string, now: Date, exec: Exec = db): Promise<number> {
  const first = utcDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)))
  const next = nextUtcMonth(now).slice(0, 10)
  const [row] = await exec.select({ cost: sql<number>`coalesce(sum(${studioUsageDays.costUsd}), 0)` }).from(studioUsageDays)
    .where(and(eq(studioUsageDays.userId, userId), gte(studioUsageDays.day, first), lt(studioUsageDays.day, next)))
  return Number(row?.cost ?? 0)
}

/** True when this month's included Studio use is spent; trials never are (their usage isn't kept by month). */
async function overMonth(userId: string, now: Date, trial: boolean, monthCeiling: number, exec: Exec = db): Promise<boolean> {
  if (trial || !Number.isFinite(monthCeiling)) return false
  return (await monthCost(userId, now, exec)) >= monthCeiling
}

async function usage(userId: string, day: string, exec: Exec = db) {
  const [row] = await exec.select().from(studioUsageDays)
    .where(and(eq(studioUsageDays.userId, userId), eq(studioUsageDays.day, day)))
  return { prompts: row?.prompts ?? 0, costUsd: row?.costUsd ?? 0 }
}

async function creditBalance(userId: string, exec: Exec = db): Promise<number> {
  const [row] = await exec.select({ balance: studioPromptCredits.balance }).from(studioPromptCredits)
    .where(eq(studioPromptCredits.userId, userId))
  return row?.balance ?? 0
}

async function giftedBalance(userId: string, exec: Exec = db): Promise<number> {
  const [row] = await exec.select({ gifted: studioPromptCredits.gifted }).from(studioPromptCredits)
    .where(eq(studioPromptCredits.userId, userId))
  return row?.gifted ?? 0
}

export async function promptStatus(userId: string, now: Date) {
  const { trial, plan, allowance, ceiling, monthCeiling } = await limitsFor(userId)
  const { prompts, costUsd } = await usage(userId, trial ? TRIAL_DAY : utcDay(now))
  const monthSpent = await overMonth(userId, now, trial, monthCeiling)
  // Gifts and credits never apply to a trial
  const credits = trial ? 0 : await creditBalance(userId)
  const gifted = trial ? 0 : await giftedBalance(userId)
  const daySpent = costUsd >= ceiling
  return {
    plan,
    trial,
    allowance,
    used: prompts,
    credits,
    gifted,
    // Past the daily or monthly cost ceiling the day's included allowance is gone; gifted and bought prompts still run
    left: (monthSpent || daySpent ? 0 : Math.max(0, allowance - prompts)) + credits + gifted,
    resetsAt: trial ? null : nextUtcMidnight(now),
    overCostCeiling: daySpent && gifted === 0 && credits === 0,
    overMonthCeiling: monthSpent,
    monthResetsAt: trial ? null : nextUtcMonth(now),
  }
}

/**
 * Takes one prompt from today's allowance (when counted) in a single statement, so concurrent reservations never pass
 * it; once the allowance is spent, spends from the design pool, then gifted prompts, then bought credits, each in a
 * single statement. The hidden daily and monthly cost ceilings stop the plan's included allowance and free runs, while
 * gifted and bought prompts still run past them (LIV-176; the worker's $3 per-prompt stop stays). Past a ceiling, an
 * uncounted reservation (otherwise free) takes one gifted prompt (never a bought prompt), unless `gifts: false`
 * (a free try-again, LIV-142), which is refused.
 */
export async function reservePrompt(
  userId: string,
  now: Date,
  opts: { counted: boolean; gifts?: boolean; designId?: string },
  exec: Exec = db,
): Promise<
  | { ok: true; day: string; from: PromptSource | null; poolContributionId?: string; poolLedgerId?: string }
  | { ok: false; reason: 'allowance' | 'cost_ceiling' | 'month_ceiling' | 'trial_busy' }
> {
  const { trial, allowance, ceiling, monthCeiling } = await limitsFor(userId, exec)
  const day = trial ? TRIAL_DAY : utcDay(now)
  if (trial) {
    // All trials together are capped per UTC day; accounts are never stopped by it
    const [spend] = await exec.select().from(studioTrialSpendDays).where(eq(studioTrialSpendDays.day, utcDay(now)))
    if ((spend?.costUsd ?? 0) >= config.trialDailyBudgetUsd) return { ok: false, reason: 'trial_busy' }
  }
  // Past the monthly ceiling the plan's included use stops: no allowance and no free runs, only pool/gifted/bought prompts
  const monthSpent = await overMonth(userId, now, trial, monthCeiling, exec)
  const inc = opts.counted ? 1 : 0
  const rows = monthSpent ? [] : await exec.execute(sql`
    INSERT INTO studio_usage_days (user_id, day, prompts, cost_usd)
    SELECT ${userId}, ${day}, ${inc}, 0 WHERE ${inc} <= ${allowance} AND 0 < ${ceiling}
    ON CONFLICT (user_id, day) DO UPDATE SET prompts = studio_usage_days.prompts + EXCLUDED.prompts
    WHERE studio_usage_days.cost_usd < ${ceiling}
      AND (EXCLUDED.prompts = 0 OR studio_usage_days.prompts < ${allowance})
    RETURNING prompts`)
  if ((rows as unknown as unknown[]).length) return { ok: true, day, from: opts.counted ? 'allowance' : null }
  const { costUsd } = await usage(userId, day, exec)
  if (trial) return { ok: false, reason: costUsd >= ceiling ? 'cost_ceiling' : 'allowance' }

  // 2. Design's shared prompt pool (LIV-159 phase 2, LIV-176): oldest open contribution first.
  // Both pooled gifted prompts and pooled bought prompts skip the sender's plan cost ceilings;
  // uncounted (free) runs never spend bought prompts.
  if (opts.designId) {
    const allowGift = opts.counted || ((costUsd >= ceiling || monthSpent) && opts.gifts !== false)
    const allowCredit = opts.counted
    const hit = await spendFromDesignPool(exec, opts.designId, userId, { allowGift, allowCredit }, now)
    if (hit) {
      return {
        ok: true,
        day,
        from: hit.kind === 'gift' ? 'pool_gift' : 'pool_credit',
        poolContributionId: hit.contributionId,
        poolLedgerId: hit.ledgerId,
      }
    }
  }

  // 3. Sender's own gifted prompts
  if (opts.counted || ((costUsd >= ceiling || monthSpent) && opts.gifts !== false)) {
    const gift = await exec.execute(sql`
      UPDATE studio_prompt_credits SET gifted = gifted - 1, updated_at = now()
      WHERE user_id = ${userId} AND gifted > 0
      RETURNING gifted`)
    if ((gift as unknown as unknown[]).length) return { ok: true, day, from: 'gift' }
  }
  // A run that is free under the plan (uncounted) never takes a bought prompt
  if (!opts.counted) return { ok: false, reason: costUsd >= ceiling ? 'cost_ceiling' : 'month_ceiling' }

  // 4. Sender's own bought prompts (skip daily & monthly hidden plan cost ceilings: LIV-176)
  const credit = await exec.execute(sql`
    UPDATE studio_prompt_credits SET balance = balance - 1, updated_at = now()
    WHERE user_id = ${userId} AND balance > 0
    RETURNING balance`)
  if ((credit as unknown as unknown[]).length) return { ok: true, day, from: 'credit' }
  return { ok: false, reason: costUsd >= ceiling ? 'cost_ceiling' : monthSpent ? 'month_ceiling' : 'allowance' }
}

/**
 * Gives a counted prompt back: to the day's allowance, to the originating design pool contribution, to the gifted
 * balance, or as a credit when a credit paid for it. Pass the job's counted day, not `jobDay`: a trial prompt whose
 * owner has since become an account was dropped with the trial's allowance at conversion, so there is nothing to give
 * back (giving it to today would be a free prompt).
 */
export async function refundPrompt(
  userId: string,
  day: string,
  from: PromptSource | null,
  exec: Exec = db,
  opts: { poolContributionId?: string | null; jobId?: string | null; reason?: string; now?: Date } = {},
): Promise<void> {
  if (day === TRIAL_DAY && from === 'allowance' && !(await isTrialUser(userId, exec))) return
  if (from === 'pool_gift' || from === 'pool_credit') {
    await giveBackToDesignPool(
      exec,
      opts.poolContributionId,
      from === 'pool_gift' ? 'gift' : 'credit',
      userId,
      opts.jobId,
      opts.reason ?? 'job_error',
      opts.now ?? new Date(),
    )
    return
  }
  if (from === 'credit') {
    await exec.insert(studioPromptCredits).values({ userId, balance: 1 })
      .onConflictDoUpdate({ target: studioPromptCredits.userId, set: { balance: sql`${studioPromptCredits.balance} + 1`, updatedAt: new Date() } })
    return
  }
  if (from === 'gift') {
    await exec.insert(studioPromptCredits).values({ userId, gifted: 1 })
      .onConflictDoUpdate({ target: studioPromptCredits.userId, set: { gifted: sql`${studioPromptCredits.gifted} + 1`, updatedAt: new Date() } })
    return
  }
  await exec.update(studioUsageDays)
    .set({ prompts: sql`GREATEST(${studioUsageDays.prompts} - 1, 0)` })
    .where(and(eq(studioUsageDays.userId, userId), eq(studioUsageDays.day, day)))
}

export async function recordCost(userId: string, day: string, costUsd: number, exec: Exec = db): Promise<void> {
  if (!(costUsd > 0)) return
  if (await isTrialUser(userId, exec)) {
    day = TRIAL_DAY
    await exec.insert(studioTrialSpendDays).values({ day: utcDay(new Date()), costUsd })
      .onConflictDoUpdate({ target: studioTrialSpendDays.day, set: { costUsd: sql`${studioTrialSpendDays.costUsd} + ${costUsd}` } })
  }
  await exec.insert(studioUsageDays).values({ userId, day, prompts: 0, costUsd })
    .onConflictDoUpdate({
      target: [studioUsageDays.userId, studioUsageDays.day],
      set: { costUsd: sql`${studioUsageDays.costUsd} + ${costUsd}` },
    })
}

/**
 * Checks whether a user just crossed 80% or reached 100% of their included Studio prompt allowance
 * (with no carry-over gifted or bought prompt packs remaining) and sends a deduplicated once-per-day
 * notice linking directly to prompt pack checkout (LIV-176). Never throws.
 */
export async function checkStudioPromptMeterNotice(userId: string, now = new Date()): Promise<void> {
  try {
    const s = await promptStatus(userId, now)
    if (s.trial || s.plan === 'self_hosted' || s.allowance <= 0) return
    if (s.credits > 0 || s.gifted > 0) return
    const periodKey = utcDay(now)
    if (s.left <= 0) {
      await notifyStudioPromptMeter(userId, 100, {
        used: s.used,
        allowance: s.allowance,
        remaining: 0,
        periodKey,
      })
    } else if (s.allowance >= 5 && s.used / s.allowance >= 0.8) {
      await notifyStudioPromptMeter(userId, 80, {
        used: s.used,
        allowance: s.allowance,
        remaining: s.left,
        periodKey,
      })
    }
  } catch (err) {
    console.error('[studio-quota] prompt meter notice failed:', err instanceof Error ? err.message : err)
  }
}
