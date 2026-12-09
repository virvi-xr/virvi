import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { STUDIO_BLENDER_VERTEX_INDEX_ATTR } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import {
  studioDesignMembers, studioDesigns, studioJobs, studioPieces, studioPreviewMeshFetches, studioRevisions,
} from '../src/db/schema.js'
import { config } from '../src/config.js'
import { noteSuspension, resetSuspensions } from '../src/auth/suspensions.js'
import { setMachineDeps } from '../src/studio/machines.js'
import { PreviewMeshError, stripGlbToClayPreview } from '../src/studio/preview-mesh.js'
import { signPreviewMesh, verifyPreviewMesh } from '../src/studio/render-urls.js'
import { jobFileKey, memoryStudioStore, previewMeshPath, setStudioStore } from '../src/studio/store.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'
import { fakeFly } from './helpers/studio.js'

function buildTestGlb(opts: { includeBlenderIdx?: boolean } = {}): Buffer {
  const pad4 = (b: Buffer, fill = 0) => (b.length % 4 === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]))
  const parts: Buffer[] = []
  const views: Array<{ buffer: number; byteOffset: number; byteLength: number }> = []
  let cursor = 0
  const push = (buf: Buffer) => {
    const p = pad4(buf)
    const idx = views.length
    views.push({ buffer: 0, byteOffset: cursor, byteLength: buf.length })
    parts.push(p)
    cursor += p.length
    return idx
  }

  // 4 vertices where v1 and v3 share exact position (UV seam + hard-normal split)
  const pos = Buffer.alloc(4 * 12)
  const posArr = [0, 0, 0, 1.00004, 0, 0, 0, 1, 0, 1.00004, 0, 0]
  posArr.forEach((v, i) => pos.writeFloatLE(v, i * 4))

  const norm = Buffer.alloc(4 * 12)
  const normArr = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0]
  normArr.forEach((v, i) => norm.writeFloatLE(v, i * 4))

  const uv = Buffer.alloc(4 * 8)
  ;[0, 0, 0.5, 0, 0, 1, 0.6, 0].forEach((v, i) => uv.writeFloatLE(v, i * 4))

  const ind = Buffer.alloc(6 * 2)
  ;[0, 1, 2, 3, 2, 0].forEach((v, i) => ind.writeUInt16LE(v, i * 2))

  const fakePng = Buffer.from('\x89PNG\r\n\x1a\nSECRET_TEXTURE_PIXELS', 'latin1')

  const vPos = push(pos)
  const vNorm = push(norm)
  const vUv = push(uv)
  const vInd = push(ind)
  const vImg = push(fakePng)

  const accessors: Array<Record<string, unknown>> = [
    { bufferView: vPos, componentType: 5126, count: 4, type: 'VEC3' },
    { bufferView: vNorm, componentType: 5126, count: 4, type: 'VEC3' },
    { bufferView: vUv, componentType: 5126, count: 4, type: 'VEC2' },
    { bufferView: vInd, componentType: 5123, count: 6, type: 'SCALAR' },
  ]
  const attributes: Record<string, number> = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }

  if (opts.includeBlenderIdx) {
    const bIdx = Buffer.alloc(4 * 4)
    ;[10, 20, 30, 20].forEach((v, i) => bIdx.writeFloatLE(v, i * 4))
    const vBidx = push(bIdx)
    accessors.push({ bufferView: vBidx, componentType: 5126, count: 4, type: 'SCALAR' })
    attributes[STUDIO_BLENDER_VERTEX_INDEX_ATTR] = 4
  }

  const doc = {
    asset: { version: '2.0', generator: 'Blender 4.4', extras: { secret: true } },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: [0] }],
    nodes: [{ name: 'Cap_Brim', mesh: 0, skin: 0 }],
    meshes: [{ name: 'Cap_Brim', primitives: [{ attributes, indices: 3, material: 0 }] }],
    materials: [{ name: 'Mat', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{}],
    images: [{ bufferView: vImg, mimeType: 'image/png' }],
    skins: [{ joints: [0] }],
    animations: [{ name: 'Spin', channels: [], samplers: [] }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: cursor }],
  }
  const jsonBuf = pad4(Buffer.from(JSON.stringify(doc), 'utf8'), 0x20)
  const binBuf = Buffer.concat(parts)
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length
  const hdr = Buffer.alloc(12)
  hdr.writeUInt32LE(0x46546c67, 0)
  hdr.writeUInt32LE(2, 4)
  hdr.writeUInt32LE(total, 8)
  const jHdr = Buffer.alloc(8)
  jHdr.writeUInt32LE(jsonBuf.length, 0)
  jHdr.writeUInt32LE(0x4e4f534a, 4)
  const bHdr = Buffer.alloc(8)
  bHdr.writeUInt32LE(binBuf.length, 0)
  bHdr.writeUInt32LE(0x004e4942, 4)
  return Buffer.concat([hdr, jHdr, jsonBuf, bHdr, binBuf])
}

function parseGlb(buf: Buffer) {
  expect(buf.readUInt32LE(0)).toBe(0x46546c67)
  expect(buf.readUInt32LE(4)).toBe(2)
  const jLen = buf.readUInt32LE(12)
  expect(buf.readUInt32LE(16)).toBe(0x4e4f534a)
  const doc = JSON.parse(buf.subarray(20, 20 + jLen).toString('utf8'))
  const bOff = 20 + jLen
  const bLen = buf.readUInt32LE(bOff)
  expect(buf.readUInt32LE(bOff + 4)).toBe(0x004e4942)
  return { doc, bin: buf.subarray(bOff + 8, bOff + 8 + bLen) }
}

describe('LIV-179 Phase 1B: untextured clay preview mesh & leak-traced signed route', () => {
  describe('stripGlbToClayPreview', () => {
    it('strips images, textures, materials, UVs, skins, animations and welds seam vertices into _BLENDER_VERTEX_INDEX', () => {
      const src = buildTestGlb({ includeBlenderIdx: false })
      const clay = stripGlbToClayPreview(src)
      expect(clay.includes(Buffer.from('SECRET_TEXTURE_PIXELS'))).toBe(false)

      const { doc, bin } = parseGlb(clay)
      expect(doc.images).toBeUndefined()
      expect(doc.textures).toBeUndefined()
      expect(doc.materials).toBeUndefined()
      expect(doc.skins).toBeUndefined()
      expect(doc.animations).toBeUndefined()
      expect(doc.asset.extras).toBeUndefined()

      const prim = doc.meshes[0].primitives[0]
      expect(prim.material).toBeUndefined()
      expect(Object.keys(prim.attributes).sort()).toEqual(['NORMAL', 'POSITION', STUDIO_BLENDER_VERTEX_INDEX_ATTR])

      const bAcc = doc.accessors[prim.attributes[STUDIO_BLENDER_VERTEX_INDEX_ATTR]]
      const bView = doc.bufferViews[bAcc.bufferView]
      const bVals = Array.from({ length: 4 }, (_, i) => bin.readFloatLE(bView.byteOffset + i * 4))
      expect(bVals).toEqual([0, 1, 2, 1])
    })

    it('preserves Blender-stamped _BLENDER_VERTEX_INDEX and rejects invalid binaries', () => {
      const src = buildTestGlb({ includeBlenderIdx: true })
      const clay = stripGlbToClayPreview(src)
      const { doc, bin } = parseGlb(clay)
      const prim = doc.meshes[0].primitives[0]
      const bAcc = doc.accessors[prim.attributes[STUDIO_BLENDER_VERTEX_INDEX_ATTR]]
      const bView = doc.bufferViews[bAcc.bufferView]
      const bVals = Array.from({ length: 4 }, (_, i) => bin.readFloatLE(bView.byteOffset + i * 4))
      expect(bVals).toEqual([10, 20, 30, 20])

      expect(() => stripGlbToClayPreview(Buffer.from('junk'))).toThrow(PreviewMeshError)
    })
  })

  describe('GET /api/studio/preview-meshes/* signed leak-traced route', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    let owner: TestUser
    let collab: TestUser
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
      resetSuspensions()
      setStudioStore(memoryStudioStore())
      setMachineDeps({ fly: fakeFly() })
      app = await testApp()
      owner = await createUser({ name: 'Owner Maya' })
      collab = await createUser({ name: 'Collab Sam' })
      stranger = await createUser({ name: 'Stranger Rex' })
    })

    afterEach(async () => {
      await app.close()
    })

    const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

    async function seedWearableWithGlb() {
      const [design] = await db.insert(studioDesigns).values({
        ownerId: owner.id, name: 'Neon Cap', kind: 'wearable', agent: 'claude',
      }).returning()
      await db.insert(studioDesignMembers).values({ designId: design.id, userId: collab.id, role: 'collaborator' })
      const [job] = await db.insert(studioJobs).values({
        designId: design.id, type: 'prompt', status: 'done', payload: {},
      }).returning()
      const [piece] = await db.insert(studioPieces).values({
        designId: design.id, category: 'hat', name: 'Neon Cap',
      }).returning()
      const [rev] = await db.insert(studioRevisions).values({
        pieceId: piece.id,
        number: 1,
        jobId: job.id,
        changeKind: 'new',
        meta: { name: 'Neon Cap', category: 'hat' },
        checker: { pass: true, failures: 0, warnings: 0 },
        files: ['pieces/hat/neon_cap_male.glb', 'pieces/hat/piece.json', 'checks/hat.txt'],
      }).returning()
      await db.update(studioPieces).set({ latestRevisionId: rev.id }).where(eq(studioPieces.id, piece.id))

      const store = memoryStudioStore()
      await store.put(jobFileKey(design.id, job.id, 'pieces/hat/neon_cap_male.glb'), buildTestGlb(), 'model/gltf-binary')
      setStudioStore(store)
      return { design, job, piece, rev, store }
    }

    it('issues short-lived signed clay preview URLs on design detail, strips & caches GLB, logs leak-trace audit, and revokes on removal/suspension', async () => {
      const { design, job, rev, store } = await seedWearableWithGlb()

      // Collaborator fetches design detail -> receives signed clay preview URL for male shape
      const detailRes = await app.inject({
        method: 'GET',
        url: `/api/studio/designs/${design.id}`,
        headers: as(collab),
      })
      expect(detailRes.statusCode).toBe(200)
      const meshUrl: string = detailRes.json().pieces[0].previewMeshes.male
      expect(meshUrl).toContain('/api/studio/preview-meshes/')
      expect(meshUrl).toMatch(/\/hat-male\.glb$/)

      const meshPath = new URL(meshUrl).pathname
      const fetchRes = await app.inject({ method: 'GET', url: meshPath })
      expect(fetchRes.statusCode).toBe(200)
      expect(fetchRes.headers['content-type']).toBe('model/gltf-binary')
      expect(fetchRes.headers['cache-control']).toBe('private, no-store')
      expect(fetchRes.rawPayload.includes(Buffer.from('SECRET_TEXTURE_PIXELS'))).toBe(false)

      // Clay preview cached in private store under previews/hat/male.glb
      const cached = await store.get(jobFileKey(design.id, job.id, previewMeshPath('hat', 'male')))
      expect(cached).not.toBeNull()

      // Leak-trace audit row recorded in studio_preview_mesh_fetches
      const auditRows = await db.select().from(studioPreviewMeshFetches).where(eq(studioPreviewMeshFetches.designId, design.id))
      expect(auditRows).toHaveLength(1)
      expect(auditRows[0]).toMatchObject({
        designId: design.id,
        revisionId: rev.id,
        category: 'hat',
        bodyShape: 'male',
        userId: collab.id,
      })

      // Once collaborator leaves / is removed, their previously issued signed URL immediately fails 403
      await db.update(studioDesignMembers)
        .set({ leftAt: new Date() })
        .where(eq(studioDesignMembers.userId, collab.id))
      const revokedRes = await app.inject({ method: 'GET', url: meshPath })
      expect(revokedRes.statusCode).toBe(403)

      // Stranger token (even if forged/expired) is rejected 403
      const expiredUrl = signPreviewMesh(
        { designId: design.id, revisionId: rev.id, jobId: job.id, category: 'hat', bodyShape: 'male', userId: owner.id },
        new Date(Date.now() - 1000),
      )
      expect((await app.inject({ method: 'GET', url: new URL(expiredUrl).pathname })).statusCode).toBe(403)
      expect(verifyPreviewMesh(new URL(expiredUrl).pathname.replace('/api/studio/preview-meshes/', ''), new Date())).toBeNull()

      const strangerUrl = signPreviewMesh(
        { designId: design.id, revisionId: rev.id, jobId: job.id, category: 'hat', bodyShape: 'male', userId: stranger.id },
        new Date(Date.now() + 60_000),
      )
      expect((await app.inject({ method: 'GET', url: new URL(strangerUrl).pathname })).statusCode).toBe(403)

      // Suspended owner's signed URL is also rejected 403
      const ownerUrl = signPreviewMesh(
        { designId: design.id, revisionId: rev.id, jobId: job.id, category: 'hat', bodyShape: 'male', userId: owner.id },
        new Date(Date.now() + 60_000),
      )
      noteSuspension(owner.id, true)
      expect((await app.inject({ method: 'GET', url: new URL(ownerUrl).pathname })).statusCode).toBe(403)
    })
  })
})
