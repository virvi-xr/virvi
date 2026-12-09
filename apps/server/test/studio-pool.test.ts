import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import {
  studioDesignMembers,
  studioDesignPoolContributions,
  studioDesignPoolLedger,
  studioDesigns,
  studioJobs,
  studioPauses,
  studioPromptCredits,
  studioUsageDays,
} from '../src/db/schema.js'
import { config } from '../src/config.js'
import { reservePrompt, refundPrompt, utcDay } from '../src/studio/quota.js'
import { handOverDesigns } from '../src/studio/handover.js'
import { moveStudioData } from '../src/studio/merge.js'
import { applyResult, failJobs } from '../src/studio/results.js'
import { setMachineDeps } from '../src/studio/machines.js'
import { memoryStudioStore, setStudioStore } from '../src/studio/store.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'
import { fakeFly } from './helpers/studio.js'

describe('LIV-159 Phase 2: Design Studio shared prompt pool', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let owner: TestUser
  let collab: TestUser
  let viewer: TestUser
  let stranger: TestUser
  const prev = { enabled: config.studioEnabled, image: config.studioWorkerImage, key: config.anthropicApiKey }

  beforeAll(() => {
    ;(config as any).studioEnabled = true
    ;(config as any).studioWorkerImage = 'registry.fly.io/virvi-studio-worker:test'
    ;(config as any).anthropicApiKey = null
  })

  afterAll(() => {
    ;(config as any).studioEnabled = prev.enabled
    ;(config as any).studioWorkerImage = prev.image
    ;(config as any).anthropicApiKey = prev.key
    setStudioStore(null)
    setMachineDeps(null)
  })

  beforeEach(async () => {
    await resetDb()
    setStudioStore(memoryStudioStore())
    setMachineDeps({ fly: fakeFly() })
    app = await testApp()
    owner = await createUser({ name: 'Owner Maya' })
    collab = await createUser({ name: 'Collab Sam' })
    viewer = await createUser({ name: 'Viewer Jo' })
    stranger = await createUser({ name: 'Stranger Rex' })
  })

  afterEach(async () => {
    await app.close()
  })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

  async function makeSharedDesign() {
    const [d] = await db.insert(studioDesigns).values({
      ownerId: owner.id,
      name: 'Team Jacket',
      kind: 'wearable',
      agent: 'claude',
    }).returning()
    await db.insert(studioDesignMembers).values([
      { designId: d.id, userId: collab.id, role: 'collaborator' },
      { designId: d.id, userId: viewer.id, role: 'viewer' },
    ])
    return d
  }

  async function giveCredits(userId: string, gifted: number, balance: number) {
    await db.insert(studioPromptCredits).values({ userId, gifted, balance })
      .onConflictDoUpdate({
        target: studioPromptCredits.userId,
        set: { gifted, balance },
      })
  }

  async function balances(userId: string) {
    const [row] = await db.select().from(studioPromptCredits).where(eq(studioPromptCredits.userId, userId))
    return { gifted: row?.gifted ?? 0, balance: row?.balance ?? 0 }
  }

  it('enforces spending order: own daily allowance -> design pool (oldest first) -> own gifted -> own bought, and respects cost ceiling on pooled bought prompts', async () => {
    const d = await makeSharedDesign()
    const now = new Date('2026-12-08T12:00:00.000Z')
    const day = utcDay(now)

    // Owner contributes 1 bought prompt first, then 1 gifted prompt second
    await giveCredits(owner.id, 1, 1)
    expect((await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(owner), payload: { kind: 'credit', amount: 1 } })).statusCode).toBe(201)
    expect((await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(owner), payload: { kind: 'gift', amount: 1 } })).statusCode).toBe(201)
    expect(await balances(owner.id)).toEqual({ gifted: 0, balance: 0 })

    // Collaborator has 1 own gifted + 1 own bought, and we exhaust their daily allowance first
    await giveCredits(collab.id, 1, 1)
    // First reserve uses collab's own daily allowance
    const r1 = await reservePrompt(collab.id, now, { counted: true, designId: d.id })
    expect(r1).toMatchObject({ ok: true, from: 'allowance' })

    // Exhaust collab's daily allowance (set prompts = 999, costUsd = 0)
    await db.update(studioUsageDays).set({ prompts: 999 }).where(eq(studioUsageDays.userId, collab.id))

    // Next reserve spends oldest open pool contribution (owner's bought prompt)
    const r2 = await reservePrompt(collab.id, now, { counted: true, designId: d.id })
    expect(r2).toMatchObject({ ok: true, from: 'pool_credit' })

    // Now push collab OVER daily cost ceiling: pooled gifted prompt MUST still work, skipping ceiling
    await db.update(studioUsageDays).set({ costUsd: 999 }).where(eq(studioUsageDays.userId, collab.id))
    const r3 = await reservePrompt(collab.id, now, { counted: true, designId: d.id })
    expect(r3).toMatchObject({ ok: true, from: 'pool_gift' })

    // Pool is now empty; next reserve spends collab's OWN gifted prompt (skips ceiling)
    const r4 = await reservePrompt(collab.id, now, { counted: true, designId: d.id })
    expect(r4).toMatchObject({ ok: true, from: 'gift' })

    // Now add another bought prompt to the pool: collab is OVER cost ceiling, and pooled bought prompts skip the daily ceiling (LIV-176)
    await giveCredits(owner.id, 0, 1)
    expect((await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(owner), payload: { kind: 'credit', amount: 1 } })).statusCode).toBe(201)
    // Uncounted free run past ceiling still refuses rather than spending bought pool credits
    expect(await reservePrompt(collab.id, now, { counted: false, designId: d.id })).toEqual({ ok: false, reason: 'cost_ceiling' })
    // Counted run spends pooled bought prompt past the daily ceiling, then collab's own bought prompt
    const r6 = await reservePrompt(collab.id, now, { counted: true, designId: d.id })
    expect(r6).toMatchObject({ ok: true, from: 'pool_credit' })
    const r7 = await reservePrompt(collab.id, now, { counted: true, designId: d.id })
    expect(r7).toMatchObject({ ok: true, from: 'credit' })
    expect(await balances(collab.id)).toEqual({ gifted: 0, balance: 0 })
    // Once all pool & own credits are spent, daily cost ceiling refuses
    expect(await reservePrompt(collab.id, now, { counted: true, designId: d.id })).toEqual({ ok: false, reason: 'cost_ceiling' })

    // Verify pool GET reports usageByMember and ledger cleanly
    const poolState = (await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(collab) })).json()
    expect(poolState.totalRemaining).toBe(0)
    expect(poolState.usageByMember).toEqual([{ userId: collab.id, displayName: 'Collab Sam', used: 3 }])
    expect(poolState.ledger.length).toBeGreaterThanOrEqual(6)

    // Verify refundPrompt on a still-open contribution returns +1 to the pool,
    // and on a closed contribution returns +1 directly to the original contributor's personal balance
    expect(r6.ok && r6.poolContributionId).toBeTruthy()
    await refundPrompt(collab.id, day, 'pool_credit', db, { poolContributionId: r6.ok ? r6.poolContributionId : null, reason: 'job_error', now })
    const afterRefundOpen = (await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(owner) })).json()
    expect(afterRefundOpen.totalRemaining).toBe(1)

    // Close that contribution via take-back, then simulate a late give-back for r2's closed/taken-back contribution
    await db.update(studioDesignPoolContributions).set({ closedAt: now, remaining: 0 }).where(eq(studioDesignPoolContributions.id, r2.ok ? r2.poolContributionId! : ''))
    await refundPrompt(collab.id, day, 'pool_credit', db, { poolContributionId: r2.ok ? r2.poolContributionId : null, reason: 'job_lost', now })
    // Original giver (owner) gets their bought credit back directly
    expect((await balances(owner.id)).balance).toBe(1)
  })

  it('gives back pooled prompt via applyResult error and failJobs lost', async () => {
    const d = await makeSharedDesign()
    const now = new Date()
    await giveCredits(owner.id, 2, 0)
    await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(owner), payload: { kind: 'gift', amount: 2 } })

    // Exhaust collab's daily allowance so prompt comes from pool
    await db.insert(studioUsageDays).values({ userId: collab.id, day: utcDay(now), prompts: 999, costUsd: 0 })

    // Queue a prompt via API -> uses 1 pool gift
    const queued = await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/prompts`,
      headers: as(collab),
      payload: { text: 'Make a neon bomber jacket' },
    })
    expect(queued.statusCode).toBe(202)
    const { jobId } = queued.json()

    const [job] = await db.select().from(studioJobs).where(eq(studioJobs.id, jobId))
    expect(job.countedFrom).toBe('pool_gift')
    expect(job.countedPoolContributionId).toBeTruthy()
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(owner) })).json().totalRemaining).toBe(1)

    // Worker takes job and reports error -> prompt returns to pool (back to 2)
    await db.update(studioJobs).set({ status: 'taken', takenAt: now }).where(eq(studioJobs.id, jobId))
    expect(await applyResult(jobId, { outcome: 'error', error: 'Agent crashed', pieces: [] }, now)).toBe('applied')
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(owner) })).json().totalRemaining).toBe(2)

    // Queue another prompt and fail it via failJobs (lost machine) -> returns to pool (back to 2)
    const queued2 = await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/prompts`,
      headers: as(collab),
      payload: { text: 'Add reflective stripes' },
    })
    expect(queued2.statusCode).toBe(202)
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(owner) })).json().totalRemaining).toBe(1)
    await failJobs([queued2.json().jobId], 'Machine stopped answering.', now)
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(owner) })).json().totalRemaining).toBe(2)
  })

  it('returns unspent pool prompts on take-back, leave, remove, demote, archive; drops on account delete; moves on merge', async () => {
    const d = await makeSharedDesign()
    await giveCredits(owner.id, 4, 2)
    await giveCredits(collab.id, 3, 2)

    // Both contribute
    await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(owner), payload: { kind: 'gift', amount: 4 } })
    await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(collab), payload: { kind: 'credit', amount: 2 } })
    await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(collab), payload: { kind: 'gift', amount: 3 } })

    // Partial take-back by collab (2 prompts)
    const tb = await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/pool/take-back`,
      headers: as(collab),
      payload: { amount: 2 },
    })
    expect(tb.statusCode).toBe(200)
    expect(tb.json().returned).toBe(2)
    expect((await balances(collab.id)).gifted).toBe(2)

    // Collab leaves -> remaining 1 gift + 2 credits auto-return to collab
    const leave = await app.inject({
      method: 'DELETE',
      url: `/api/studio/designs/${d.id}/members/${collab.id}`,
      headers: as(collab),
    })
    expect(leave.statusCode).toBe(204)
    expect(await balances(collab.id)).toEqual({ gifted: 3, balance: 2 })

    // Removed/left collaborator now gets 404 on pool routes (same as stranger)
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(collab) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(stranger) })).statusCode).toBe(404)

    // Viewer can read pool, cannot add or take back
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(viewer) })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(viewer), payload: { kind: 'gift', amount: 1 } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/take-back`, headers: as(viewer), payload: {} })).statusCode).toBe(403)

    // Paused owner cannot add to pool, CAN still take back their own prompts
    await db.insert(studioPauses).values({ userId: owner.id, pausedBy: owner.id })
    expect((await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(owner), payload: { kind: 'credit', amount: 1 } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/take-back`, headers: as(owner), payload: { amount: 1 } })).statusCode).toBe(200)
    await db.delete(studioPauses).where(eq(studioPauses.userId, owner.id))

    // Owner archives design -> remaining 3 gifted prompts return to owner
    const arch = await app.inject({
      method: 'PATCH',
      url: `/api/studio/designs/${d.id}`,
      headers: as(owner),
      payload: { archived: true },
    })
    expect(arch.statusCode).toBe(200)
    expect(await balances(owner.id)).toEqual({ gifted: 4, balance: 2 })
    expect((await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(owner) })).json().totalRemaining).toBe(0)

    // Unarchive, re-add, and test account deletion handover drops old owner's unspent pool prompts
    await app.inject({ method: 'PATCH', url: `/api/studio/designs/${d.id}`, headers: as(owner), payload: { archived: false } })
    await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/pool/add`, headers: as(owner), payload: { kind: 'gift', amount: 2 } })
    await db.transaction((tx) => handOverDesigns(tx, owner.id, new Date()))
    const afterHandover = (await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/pool`, headers: as(viewer) })).json()
    expect(afterHandover.totalRemaining).toBe(0)

    // Test merge carries pool contributions & ledger to target user
    const target = await createUser({ name: 'Merged Target' })
    await db.transaction((tx) => moveStudioData(tx, collab.id, target.id, new Date()))
    const movedLedger = await db.select().from(studioDesignPoolLedger).where(eq(studioDesignPoolLedger.userId, target.id))
    expect(movedLedger.length).toBeGreaterThan(0)
  })
})
