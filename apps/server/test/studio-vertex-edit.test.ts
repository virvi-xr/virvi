import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  computeSoftTransformDeltas,
  smoothFalloffWeight,
  validateStudioVertexEdit,
} from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import {
  studioDesignMembers, studioDesigns, studioJobs, studioPieces, studioRevisions, studioUsageDays,
} from '../src/db/schema.js'
import { config } from '../src/config.js'
import { setMachineDeps } from '../src/studio/machines.js'
import { memoryStudioStore, setStudioStore } from '../src/studio/store.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'
import { fakeFly } from './helpers/studio.js'

describe('LIV-179 Phase 2A: manual vertex edits (soft falloff, mirror symmetry, free edit job)', () => {
  describe('shared validation, soft falloff, and mirror X symmetry math', () => {
    it('computes smooth proportional falloff and X-axis mirror symmetry deltas', () => {
      expect(smoothFalloffWeight(0, 1)).toBe(1)
      expect(smoothFalloffWeight(0.5, 1)).toBeCloseTo(0.5, 6)
      expect(smoothFalloffWeight(1, 1)).toBe(0)

      // 4 Blender vertices:
      // 0: (+1.0, 0, 0) [selected]
      // 1: (+1.5, 0, 0) [unselected, distance 0.5 from v0 -> within falloff radius 1.0 -> weight 0.5]
      // 2: (-1.0, 0, 0) [mirror partner of v0 across X=0]
      // 3: (-1.5, 0, 0) [mirror partner of v1 across X=0]
      const positions = new Float32Array([
        1.0, 0, 0,
        1.5, 0, 0,
        -1.0, 0, 0,
        -1.5, 0, 0,
      ])
      const blenderAttr = new Float32Array([0, 1, 2, 3])
      const deltas = computeSoftTransformDeltas({
        positions,
        blenderIndexAttr: blenderAttr,
        selectedBlenderIndices: new Set([0]),
        pivot: [1.0, 0, 0],
        mode: 'translate',
        translation: [0.2, 0.4, 0],
        falloffRadius: 1.0,
        mirrorX: true,
      })

      const byIdx = new Map(deltas.map((d) => [d.index, d.delta]))
      expect(byIdx.get(0)).toEqual([0.2, 0.4, 0])
      expect(byIdx.get(1)).toEqual([0.1, 0.2, 0]) // smooth falloff weight 0.5
      expect(byIdx.get(2)).toEqual([-0.2, 0.4, 0]) // mirrored X delta
      expect(byIdx.get(3)).toEqual([-0.1, 0.2, 0]) // mirrored soft-falloff delta
    })

    it('supports rotate and scale around pivot and validates StudioVertexEdit payloads', () => {
      const positions = new Float32Array([
        1, 0, 0, // blender 0
      ])
      const blenderAttr = new Float32Array([0])
      // 90-degree rotation around Z about origin: (1, 0, 0) -> (0, 1, 0), delta = (-1, 1, 0)
      const rot = computeSoftTransformDeltas({
        positions,
        blenderIndexAttr: blenderAttr,
        selectedBlenderIndices: new Set([0]),
        pivot: [0, 0, 0],
        mode: 'rotate',
        rotationEuler: [0, 0, Math.PI / 2],
      })
      expect(rot[0].delta[0]).toBeCloseTo(-1, 5)
      expect(rot[0].delta[1]).toBeCloseTo(1, 5)

      // 2x scale about origin: (1, 0, 0) -> (2, 0, 0), delta = (+1, 0, 0)
      const scl = computeSoftTransformDeltas({
        positions,
        blenderIndexAttr: blenderAttr,
        selectedBlenderIndices: new Set([0]),
        pivot: [0, 0, 0],
        mode: 'scale',
        scale: [2, 1, 1],
      })
      expect(scl[0].delta).toEqual([1, 0, 0])

      // Validation rejects duplicates, >5m jumps, and zero-only deltas
      expect(validateStudioVertexEdit({
        category: 'hat', bodyShape: 'male', object: 'Cap',
        deltas: [{ index: 1, delta: [0.1, 0, 0] }, { index: 1, delta: [0.2, 0, 0] }],
      }).ok).toBe(false)
      expect(validateStudioVertexEdit({
        category: 'hat', bodyShape: 'male', object: 'Cap',
        deltas: [{ index: 1, delta: [9.0, 0, 0] }],
      }).ok).toBe(false)
      expect(validateStudioVertexEdit({
        category: 'hat', bodyShape: 'male', object: 'Cap',
        deltas: [{ index: 1, delta: [0, 0, 0] }],
      }).ok).toBe(false)
    })
  })

  describe('POST /api/studio/designs/:id/vertex-edits', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    let owner: TestUser
    let collab: TestUser
    let viewer: TestUser
    let stranger: TestUser
    const prev = { enabled: config.studioEnabled, image: config.studioWorkerImage }

    beforeAll(() => {
      ;(config as any).studioEnabled = true
      ;(config as any).studioWorkerImage = 'registry.fly.io/virvi-studio-worker:test'
    })

    afterAll(() => {
      ;(config as any).studioEnabled = prev.enabled
      ;(config as any).studioWorkerImage = prev.image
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

    async function makeWearableWithPiece() {
      const [design] = await db.insert(studioDesigns).values({
        ownerId: owner.id, name: 'Neon Cap', kind: 'wearable', agent: 'claude',
      }).returning()
      await db.insert(studioDesignMembers).values([
        { designId: design.id, userId: collab.id, role: 'collaborator' },
        { designId: design.id, userId: viewer.id, role: 'viewer' },
      ])
      const [job] = await db.insert(studioJobs).values({
        designId: design.id, type: 'prompt', status: 'done', payload: {},
      }).returning()
      const [piece] = await db.insert(studioPieces).values({
        designId: design.id, category: 'hat', name: 'Neon Cap',
      }).returning()
      const [rev] = await db.insert(studioRevisions).values({
        pieceId: piece.id, number: 1, jobId: job.id, changeKind: 'new', meta: {}, files: ['pieces/hat/cap_male.glb'],
      }).returning()
      await db.update(studioPieces).set({ latestRevisionId: rev.id }).where(eq(studioPieces.id, piece.id))
      return { design, piece, rev }
    }

    const sampleEdit = {
      category: 'hat',
      bodyShape: 'male',
      revision: 1,
      object: 'Cap_Brim',
      mirrorX: true,
      deltas: [
        { index: 5, delta: [0.02, 0.01, 0] },
        { index: 12, delta: [-0.02, 0.01, 0] },
      ],
    }

    it('queues a free edit job without using prompt allowance and enforces mutual exclusion with prompts & collaborators', async () => {
      const { design } = await makeWearableWithPiece()

      // Collaborator submits a manual vertex edit -> 202, counted: false, zero usage rows!
      const res = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${design.id}/vertex-edits`,
        headers: as(collab),
        payload: sampleEdit,
      })
      expect(res.statusCode).toBe(202)
      const jobId = res.json().jobId

      const [job] = await db.select().from(studioJobs).where(eq(studioJobs.id, jobId))
      expect(job.type).toBe('prompt')
      expect(job.counted).toBe(false)
      expect((job.payload as { type: string; vertexEdit: unknown }).type).toBe('edit')
      expect((job.payload as { vertexEdit: { deltas: unknown[] } }).vertexEdit.deltas).toHaveLength(2)

      // Manual edits are FREE: zero rows in studio_usage_days
      expect(await db.select().from(studioUsageDays)).toHaveLength(0)

      // While manual edit is queued, owner cannot overlap with either an agent prompt OR another manual edit (409 busy)
      const overlapPrompt = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${design.id}/prompts`,
        headers: as(owner),
        payload: { text: 'Change the color' },
      })
      expect(overlapPrompt.statusCode).toBe(409)
      expect(overlapPrompt.json().code).toBe('busy')

      const overlapEdit = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${design.id}/vertex-edits`,
        headers: as(owner),
        payload: sampleEdit,
      })
      expect(overlapEdit.statusCode).toBe(409)
      expect(overlapEdit.json().code).toBe('busy')
    })

    it('enforces wearable-only scope, piece existence, role checks, and archived lock', async () => {
      const { design } = await makeWearableWithPiece()
      const [emote] = await db.insert(studioDesigns).values({
        ownerId: owner.id, name: 'Wave', kind: 'emote', agent: 'claude',
      }).returning()

      // Non-wearable rejected
      expect((await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${emote.id}/vertex-edits`,
        headers: as(owner),
        payload: sampleEdit,
      })).statusCode).toBe(400)

      // Missing piece category -> 404 piece_not_found
      const missingPiece = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${design.id}/vertex-edits`,
        headers: as(owner),
        payload: { ...sampleEdit, category: 'eyewear' },
      })
      expect(missingPiece.statusCode).toBe(404)
      expect(missingPiece.json().code).toBe('piece_not_found')

      // Viewer -> 403 viewer; stranger -> 404
      expect((await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${design.id}/vertex-edits`,
        headers: as(viewer),
        payload: sampleEdit,
      })).statusCode).toBe(403)
      expect((await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${design.id}/vertex-edits`,
        headers: as(stranger),
        payload: sampleEdit,
      })).statusCode).toBe(404)

      // Archived -> 409 archived
      await db.update(studioDesigns).set({ archivedAt: new Date() }).where(eq(studioDesigns.id, design.id))
      const archived = await app.inject({
        method: 'POST',
        url: `/api/studio/designs/${design.id}/vertex-edits`,
        headers: as(owner),
        payload: sampleEdit,
      })
      expect(archived.statusCode).toBe(409)
      expect(archived.json().code).toBe('archived')
    })
  })
})
