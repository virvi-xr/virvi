import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { resetDb } from './helpers/db.js'
import { createUser, createScene, createElement, createInstance, tokenFor } from './helpers/factories.js'
import { db } from '../src/db/connection.js'
import { sceneCollaborators } from '../src/db/schema.js'
import { approvePreview, startPreviewRequest } from '../src/preview/approvals.js'
import { ANONYMOUS } from '../src/auth/actor.js'
import { startGameServer, joinScene, serverRoom } from './helpers/game-server.js'

// Every scene access lookup, whoever makes it (the room's own lookup, or the preview approval check)
const lookups = vi.hoisted(() => ({ byUser: new Map<string, number>() }))
vi.mock('../src/auth/permissions.js', async (orig) => {
  const m = await orig<typeof import('../src/auth/permissions.js')>()
  return {
    ...m,
    getSceneAccess: async (...a: Parameters<typeof m.getSceneAccess>) => {
      const id = a[0]?.userId
      if (id) lookups.byUser.set(id, (lookups.byUser.get(id) ?? 0) + 1)
      return m.getSceneAccess(...a)
    },
  }
})

const draft = (sk: string, x: number) => ({ element: 'video', sk, position: { x, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } })
const screenUpdate = (id: string) => ({ action: 'update', element: 'video', elementData: { sk: id, liveSrc: 'https://x/live.m3u8' } })

/** Ages every cached access in the room past its 10 s life. */
function lapseAccessCache(roomId: string) {
  for (const v of serverRoom(roomId).accessCache.values()) v.at -= 10_001
}

describe('preview pass in the scene room: access is cached like any session, and capped at the approver', () => {
  let gs: Awaited<ReturnType<typeof startGameServer>>
  beforeAll(async () => { gs = await startGameServer() })
  afterAll(async () => { await gs.stop() })
  beforeEach(async () => {
    await resetDb()
    lookups.byUser.clear()
  })

  const WALLET = '0x00000000000000000000000000000000000000e1'
  async function previewSession() {
    const owner = await createUser({ wallet: '0x00000000000000000000000000000000000000e0' })
    const editor = await createUser({ wallet: WALLET })
    const { scene, preset } = await createScene(owner, 'P')
    const screen = await createElement(preset.id)
    const inst = await createInstance(screen.id)
    await db.insert(sceneCollaborators).values({ sceneId: scene.id, userId: editor.id, role: 'editor' })
    const { code } = await startPreviewRequest({ sceneId: scene.id, wallet: WALLET, signedSceneId: 'b64-room' })
    const approval = await approvePreview({ code, userId: editor.id, role: 'editor' })
    const pass = tokenFor(editor, { kind: 'scene', sceneId: scene.id, orgId: null, via: 'preview', approvalId: approval.id })
    const watcher = await joinScene(gs.url, scene.id, tokenFor(owner))
    const c = await joinScene(gs.url, scene.id, pass)
    await watcher.waitFor('scene_preset_update') // init
    await c.waitFor('scene_preset_update') // init
    return { editor, scene, screen, inst, watcher, c }
  }

  it('a drag burst does not look the approver\'s access up once per message', async () => {
    const { editor, inst, watcher, c } = await previewSession()
    lookups.byUser.set(editor.id, 0)
    for (let i = 0; i < 12; i++) c.room.send('transform_draft', draft(inst.id, i))
    for (let i = 0; i < 12; i++) await watcher.waitFor('transform_draft')
    // The room's one lookup for its 10 s cache, not one per draft
    expect(lookups.byUser.get(editor.id)).toBeLessThanOrEqual(1)
    c.room.leave()
    watcher.room.leave()
  })

  it('an approver who loses edit access: edits go on within the cache, and are refused once it lapses', async () => {
    const { editor, screen, c } = await previewSession()
    c.room.send('scene_preset_update', screenUpdate(screen.id))
    await c.waitFor('scene_preset_update_ack')
    await db.delete(sceneCollaborators).where(eq(sceneCollaborators.userId, editor.id))
    c.room.send('scene_preset_update', screenUpdate(screen.id))
    await c.waitFor('scene_preset_update_ack')
    lapseAccessCache(c.room.roomId)
    c.room.send('scene_preset_update', screenUpdate(screen.id))
    expect((await c.waitFor('virvi_error')).code).toBe('forbidden')
    c.room.leave()
  })

  it('an approver demoted to a role that cannot edit (viewer) is anonymous once the cache lapses, not a viewer', async () => {
    const { editor, screen, c } = await previewSession()
    c.room.send('scene_preset_update', screenUpdate(screen.id))
    await c.waitFor('scene_preset_update_ack')
    await db.update(sceneCollaborators).set({ role: 'viewer' }).where(eq(sceneCollaborators.userId, editor.id))
    lapseAccessCache(c.room.roomId)
    c.room.send('scene_preset_update', screenUpdate(screen.id))
    expect((await c.waitFor('virvi_error')).code).toBe('forbidden')
    const room = serverRoom(c.room.roomId)
    const client = room.clients.find((x: any) => x.sessionId === c.room.sessionId)
    expect(await room.getAccess(client)).toEqual(await room.lookupAccess(ANONYMOUS))
    c.room.leave()
  })
})
