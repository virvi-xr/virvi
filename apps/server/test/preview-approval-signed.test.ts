import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../src/db/connection.js'
import { previewApprovals } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp } from './helpers/factories.js'
import { SCENE_META, signedSceneHeaders } from './helpers/dcl-sign.js'

// The start route against the REAL signed-fetch verifier (no mock): the realm and guest gates read what the explorer signed.
const PATH = '/api/preview/requests'

describe('POST /api/preview/requests with a real Decentraland signed fetch', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let sceneId: string

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    sceneId = (await createScene(await createUser({ name: 'Owner' }))).scene.id
  })
  afterEach(async () => {
    await app.close()
  })

  const post = async (metadata: Record<string, unknown>) => {
    const body = JSON.stringify({ sceneId })
    const { headers, wallet } = await signedSceneHeaders({ method: 'POST', path: PATH, body, metadata })
    const res = await app.inject({ method: 'POST', url: PATH, headers: { ...headers, 'content-type': 'application/json' }, payload: body })
    return { res, wallet }
  }
  const localhost = { hostname: 'localhost:8000', protocol: 'v3', serverName: 'LocalPreview' }

  it('201 for a signed fetch from a localhost realm, and the request is for the signed wallet and scene id', async () => {
    const { res, wallet } = await post({ realm: localhost })
    expect(res.statusCode).toBe(201)
    const [row] = await db.select().from(previewApprovals)
    expect(row).toMatchObject({ wallet, sceneId })
  })

  it('403 preview_only for a signed fetch from a deployed realm', async () => {
    const { res } = await post({ realm: SCENE_META.realm })
    expect(res.statusCode).toBe(403)
    expect(res.json().error).toBe('preview_only')
    expect(await db.select().from(previewApprovals)).toHaveLength(0)
  })

  it('403 preview_only for a hostname that only starts like localhost', async () => {
    const { res } = await post({ realm: { ...localhost, hostname: 'localhost.evil.example' } })
    expect(res.statusCode).toBe(403)
    expect(res.json().error).toBe('preview_only')
  })

  it('403 guest for a signed guest fetch from a localhost realm', async () => {
    const { res } = await post({ realm: localhost, isGuest: true })
    expect(res.statusCode).toBe(403)
    expect(res.json().error).toBe('guest')
    expect(await db.select().from(previewApprovals)).toHaveLength(0)
  })
})
