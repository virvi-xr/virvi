import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { scenes } from '../src/db/schema.js'
import {
  PREVIEW_APPROVAL_TTL_MS, PREVIEW_CODE_TTL_MS, PreviewError, approvalLive, approvePreview, listPreviewApprovals,
  liveApproval, previewKeyFor, previewLabel, previewRequestByCode, revokePreviewApproval, startPreviewRequest,
} from '../src/preview/approvals.js'
import { resetDb } from './helpers/db.js'
import { createUser, createScene, randomWallet } from './helpers/factories.js'

const b64 = (s: string) => 'b64-' + Buffer.from(s).toString('base64')

describe('previewLabel', () => {
  it('uses the last path segment of a b64 id', () => {
    expect(previewLabel(b64('/Users/a/Proj-Host'))).toBe('Proj-Host')
    expect(previewLabel(b64('C:\\Users\\a\\Proj-Win'))).toBe('Proj-Win')
  })
  it('falls back for a hash id', () => expect(previewLabel('bafkreiabc')).toBe('Local preview'))
  it('cuts to 80 characters and strips control characters', () => {
    expect(previewLabel(b64('/x/' + 'a'.repeat(300)))).toBe('a'.repeat(80))
    expect(previewLabel(b64('/x/ab\u0007\u001bc'))).toBe('abc')
  })
})

describe('previewKeyFor', () => {
  it('is stable and ignores wallet case', () => {
    expect(previewKeyFor('0xABC', 'id')).toBe(previewKeyFor('0xabc', 'id'))
    expect(previewKeyFor('0xabc', 'id')).toMatch(/^[0-9a-f]{64}$/)
    expect(previewKeyFor('0xabc', 'id')).not.toBe(previewKeyFor('0xabc', 'other'))
  })
})

describe('preview approvals', () => {
  let sceneId: string
  let otherSceneId: string
  let userId: string
  const wallet = randomWallet()
  const signed = b64('/Users/a/Proj-Host')
  const t0 = new Date('2026-12-12T10:00:00Z')

  beforeEach(async () => {
    await resetDb()
    const owner = await createUser({ wallet: randomWallet() })
    sceneId = (await createScene(owner)).scene.id
    otherSceneId = (await createScene(owner)).scene.id
    userId = owner.id
  })

  async function start(w = wallet, s = signed) {
    return startPreviewRequest({ sceneId, wallet: w, signedSceneId: s })
  }

  it('rejects an unknown or deleted scene', async () => {
    await expect(startPreviewRequest({ sceneId: '00000000-0000-4000-8000-000000000000', wallet, signedSceneId: signed })).rejects.toMatchObject({ status: 404, code: 'scene_not_found' })
    await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, sceneId))
    const err = await start().catch((e) => e)
    expect(err).toBeInstanceOf(PreviewError)
    expect(err.code).toBe('scene_not_found')
  })

  it('a request is found by code until 10 minutes pass', async () => {
    const { code, expiresAt } = await start()
    const row = await previewRequestByCode(code)
    expect(row).toMatchObject({ sceneId, wallet: wallet.toLowerCase(), label: 'Proj-Host', userId: null, expiresAt: null })
    expect(expiresAt.getTime() - row!.createdAt.getTime()).toBeGreaterThanOrEqual(PREVIEW_CODE_TTL_MS - 1000)
    expect(await previewRequestByCode('ZZZZZZ')).toBeNull()
    expect(await previewRequestByCode(code, new Date(expiresAt.getTime() + 1))).toBeNull()
  })

  it('asking again reuses the pending row with a new code', async () => {
    const a = await start(wallet.toUpperCase().replace('0X', '0x'))
    const b = await start()
    expect(b.code).not.toBe(a.code)
    expect(await previewRequestByCode(a.code)).toBeNull()
    expect((await previewRequestByCode(b.code))!.wallet).toBe(wallet.toLowerCase())
  })

  it('approval is live for the same wallet, signed id and scene, for 24 hours', async () => {
    const { code } = await start()
    const row = await approvePreview({ code, userId, role: 'host' }, t0)
    expect(row).toMatchObject({ userId, role: 'host', approvedAt: t0 })
    expect(row.expiresAt!.getTime()).toBe(t0.getTime() + PREVIEW_APPROVAL_TTL_MS)
    expect(await previewRequestByCode(code, t0)).toBeNull()
    const q = { wallet, signedSceneId: signed, sceneId }
    expect((await liveApproval(q, t0))?.id).toBe(row.id)
    expect(await liveApproval({ ...q, signedSceneId: b64('/other') }, t0)).toBeNull()
    expect(await liveApproval({ ...q, sceneId: otherSceneId }, t0)).toBeNull()
    expect(await liveApproval(q, new Date(t0.getTime() + PREVIEW_APPROVAL_TTL_MS - 1))).not.toBeNull()
    expect(await liveApproval(q, new Date(t0.getTime() + PREVIEW_APPROVAL_TTL_MS + 1))).toBeNull()
  })

  it('approving with an unknown or expired code throws', async () => {
    await expect(approvePreview({ code: 'ZZZZZZ', userId, role: 'host' })).rejects.toMatchObject({ status: 404 })
    const { code, expiresAt } = await start()
    await expect(approvePreview({ code, userId, role: 'host' }, new Date(expiresAt.getTime() + 1))).rejects.toBeInstanceOf(PreviewError)
  })

  it('approving a second request for the same key and scene revokes the first', async () => {
    const first = await approvePreview({ code: (await start()).code, userId, role: 'host' }, t0)
    const second = await approvePreview({ code: (await start()).code, userId, role: 'editor' }, t0)
    expect(first.id).not.toBe(second.id)
    expect(await approvalLive(first.id, t0)).toBe(false)
    expect(await approvalLive(second.id, t0)).toBe(true)
    expect((await listPreviewApprovals(sceneId, t0)).map((r) => r.id)).toEqual([second.id])
  })

  it('lists live approvals newest first, scoped to the scene', async () => {
    const a = await approvePreview({ code: (await start(randomWallet())).code, userId, role: 'host' }, t0)
    const b = await approvePreview({ code: (await start(randomWallet())).code, userId, role: 'host' }, new Date(t0.getTime() + 1000))
    const list = await listPreviewApprovals(sceneId, new Date(t0.getTime() + 2000))
    expect(list.map((r) => r.id)).toEqual([b.id, a.id])
    expect(await listPreviewApprovals(otherSceneId, t0)).toEqual([])
    expect(await listPreviewApprovals(sceneId, new Date(t0.getTime() + PREVIEW_APPROVAL_TTL_MS + 5000))).toEqual([])
  })

  it('revoking with another scene id returns false and leaves the row live', async () => {
    const row = await approvePreview({ code: (await start()).code, userId, role: 'host' }, new Date())
    expect(await revokePreviewApproval(row.id, otherSceneId)).toBe(false)
    expect(await approvalLive(row.id)).toBe(true)
    expect(await revokePreviewApproval(row.id, sceneId)).toBe(true)
    expect(await approvalLive(row.id)).toBe(false)
    expect(await revokePreviewApproval(row.id, sceneId)).toBe(false)
  })
})
