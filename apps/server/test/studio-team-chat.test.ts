import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { studioDesignMembers, studioDesigns, studioJobs, studioPauses, studioUsageDays } from '../src/db/schema.js'
import { config } from '../src/config.js'
import { TEAM_MESSAGE_MAX, trimTeamContext } from '../src/studio/designs.js'
import { initBus } from '../src/realtime/bus.js'
import { studioTopic } from '../src/studio/events.js'
import { setMachineDeps } from '../src/studio/machines.js'
import { memoryStudioStore, setStudioStore } from '../src/studio/store.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'
import { fakeFly } from './helpers/studio.js'

describe('LIV-159 Phase 3: Design Studio team chat and worker teamContext', () => {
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

  it('trimTeamContext keeps the most recent messages within the word cap in chronological order', () => {
    expect(trimTeamContext([])).toEqual([])
    const trimmed = trimTeamContext([
      { sender: 'A', text: 'one two three four' },
      { sender: 'B', text: 'five six' },
      { sender: 'C', text: 'seven eight nine' },
    ], 5)
    expect(trimmed).toEqual([
      { sender: 'B', text: 'five six' },
      { sender: 'C', text: 'seven eight nine' },
    ])
    // Even if a single newest message exceeds maxWords, its trailing maxWords words are kept
    expect(trimTeamContext([{ sender: 'C', text: 'alpha beta gamma delta' }], 2)).toEqual([
      { sender: 'C', text: 'gamma delta' },
    ])
  })

  it('enforces roles, pause, archive, length limits, live publish, and works while a prompt is running', async () => {
    const d = await makeSharedDesign()
    const received: Array<{ topic: string; data: unknown }> = []
    initBus({
      publish: (topic, data) => { received.push({ topic, data }) },
      subscribe: () => {},
      unsubscribe: () => {},
    })

    try {
      // Owner posts a team message
      const r1 = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(owner),
        payload: { text: '  Should we go matte gold on the visor?  ' },
      })
      expect(r1.statusCode).toBe(201)
      expect(r1.json().message).toMatchObject({
        role: 'team',
        text: 'Should we go matte gold on the visor?',
        support: false,
        sender: { userId: owner.id, displayName: 'Owner Maya' },
      })

      // Starts no job and uses no prompts
      const jobsAfter = await db.select().from(studioJobs).where(eq(studioJobs.designId, d.id))
      expect(jobsAfter).toHaveLength(0)
      const usageAfter = await db.select().from(studioUsageDays)
      expect(usageAfter).toHaveLength(0)
      expect(received).toContainEqual({ topic: studioTopic(d.id), data: { type: 'message' } })

      // Queue a running prompt, then verify collaborator can STILL post team chat while busy
      const p = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/prompts`,
        headers: as(owner),
        payload: { text: 'Make a sleek visor cap' },
      })
      expect(p.statusCode).toBe(202)

      const r2 = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(collab),
        payload: { text: 'Yes! And let us keep the brim thin.' },
      })
      expect(r2.statusCode).toBe(201)
      expect(r2.json().message.sender).toEqual({ userId: collab.id, displayName: 'Collab Sam' })

      // Detail endpoint returns both team messages with sender info
      const detail = await app.inject({
        method: 'GET',
        url: `/api/studio/designs/${d.id}`,
        headers: as(viewer),
      })
      expect(detail.statusCode).toBe(200)
      const teamMsgs = detail.json().messages.filter((m: { role: string }) => m.role === 'team')
      expect(teamMsgs).toHaveLength(2)
      expect(teamMsgs[0].sender).toEqual({ userId: owner.id, displayName: 'Owner Maya' })
      expect(teamMsgs[1].sender).toEqual({ userId: collab.id, displayName: 'Collab Sam' })

      // Viewer cannot post team chat (403 viewer)
      const rv = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(viewer),
        payload: { text: 'I want to chime in' },
      })
      expect(rv.statusCode).toBe(403)
      expect(rv.json().code).toBe('viewer')

      // Stranger gets 404
      const rs = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(stranger),
        payload: { text: 'Sneaking in' },
      })
      expect(rs.statusCode).toBe(404)

      // Validation: blank and > 2000 chars rejected
      expect((await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(owner),
        payload: { text: '   ' },
      })).statusCode).toBe(400)
      expect((await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(owner),
        payload: { text: 'a'.repeat(TEAM_MESSAGE_MAX + 1) },
      })).statusCode).toBe(400)

      // Paused collaborator gets 403 studio_paused
      await db.insert(studioPauses).values({ userId: collab.id, reason: 'test', byAdminId: owner.id })
      const rp = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(collab),
        payload: { text: 'Still here?' },
      })
      expect(rp.statusCode).toBe(403)
      expect(rp.json().code).toBe('studio_paused')

      // Archived design gets 409 archived
      await db.update(studioDesigns).set({ archivedAt: new Date() }).where(eq(studioDesigns.id, d.id))
      const ra = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${d.id}/team-messages`,
        headers: as(owner),
        payload: { text: 'After archiving' },
      })
      expect(ra.statusCode).toBe(409)
      expect(ra.json().code).toBe('archived')
    } finally {
      initBus(null as any)
    }
  })

  it('attaches recent teamContext on prompt jobs without polluting prompt, and resets window after completed replies only', async () => {
    const d = await makeSharedDesign()

    // Post two team messages
    await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/team-messages`,
      headers: as(owner),
      payload: { text: 'Let us try dark navy with gold trim.' },
    })
    await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/team-messages`,
      headers: as(collab),
      payload: { text: 'Sounds great, keep the logo minimal.' },
    })

    // First prompt picks up both team messages as `teamContext`, never inside `prompt`
    const p1 = await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/prompts`,
      headers: as(collab),
      payload: { text: 'Build a baseball cap' },
    })
    expect(p1.statusCode).toBe(202)
    const job1Id = p1.json().jobId
    const [job1] = await db.select().from(studioJobs).where(eq(studioJobs.id, job1Id))
    const payload1 = job1.payload as { prompt: string; teamContext?: Array<{ sender: string; text: string }> }
    expect(payload1.prompt).toBe('Collab Sam: Build a baseball cap')
    expect(payload1.prompt).not.toContain('dark navy')
    expect(payload1.teamContext).toEqual([
      { sender: 'Owner Maya', text: 'Let us try dark navy with gold trim.' },
      { sender: 'Collab Sam', text: 'Sounds great, keep the logo minimal.' },
    ])

    // If job1 ended off_topic (never reached the agent), those team messages still go on the next prompt
    await db.update(studioJobs)
      .set({ status: 'done', result: { outcome: 'off_topic' } })
      .where(eq(studioJobs.id, job1Id))

    const p2 = await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/prompts`,
      headers: as(owner),
      payload: { text: 'Make a classic cap' },
    })
    expect(p2.statusCode).toBe(202)
    const job2Id = p2.json().jobId
    const [job2] = await db.select().from(studioJobs).where(eq(studioJobs.id, job2Id))
    const payload2 = job2.payload as { teamContext?: Array<{ sender: string; text: string }> }
    expect(payload2.teamContext).toHaveLength(2)

    // Once job2 completes normally (reached the agent), a subsequent prompt with no new team chat omits teamContext
    await db.update(studioJobs)
      .set({ status: 'done', result: { outcome: 'ok' } })
      .where(eq(studioJobs.id, job2Id))

    const p3 = await app.inject({
      method: 'POST',
      url: `/api/studio/designs/${d.id}/prompts`,
      headers: as(owner),
      payload: { text: 'Make the brim slightly wider' },
    })
    expect(p3.statusCode).toBe(202)
    const [job3] = await db.select().from(studioJobs).where(eq(studioJobs.id, p3.json().jobId))
    const payload3 = job3.payload as { teamContext?: unknown }
    expect(payload3.teamContext).toBeUndefined()
  })
})
