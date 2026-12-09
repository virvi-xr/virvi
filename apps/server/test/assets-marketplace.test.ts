import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { assetLibraryItems } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

describe('asset marketplace discovery: creator filter & performance budgets (LIV-21)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  it('filters community models by creator author and platform triangle/file-size budgets without leaking private models', async () => {
    const creatorA = await createUser()
    const creatorB = await createUser()
    const viewer = await createUser()

    await db.insert(assetLibraryItems).values([
      {
        name: 'Low-Poly Cafe Chair',
        category: 'furniture',
        storageKey: 'models/chair.glb',
        cdnUrl: 'https://cdn.virvi.io/models/chair.glb',
        fileSizeBytes: 1_200_000,
        triangleCount: 1_800,
        author: 'Aria Craft',
        license: 'cc-by-4.0',
        isPublic: true,
        uploadedBy: creatorA.id,
        status: 'ready',
      },
      {
        name: 'Grand Concert Hall',
        category: 'architecture',
        storageKey: 'models/hall.glb',
        cdnUrl: 'https://cdn.virvi.io/models/hall.glb',
        fileSizeBytes: 18_000_000,
        triangleCount: 28_000,
        author: 'Aria Craft',
        license: 'cc-by-4.0',
        isPublic: true,
        uploadedBy: creatorA.id,
        status: 'ready',
      },
      {
        name: 'Secret Unreleased Draft',
        category: 'furniture',
        storageKey: 'models/secret.glb',
        cdnUrl: 'https://cdn.virvi.io/models/secret.glb',
        fileSizeBytes: 500_000,
        triangleCount: 900,
        author: 'Aria Craft',
        isPublic: false,
        uploadedBy: creatorA.id,
        status: 'ready',
      },
      {
        name: 'Neon Lamp',
        category: 'furniture',
        storageKey: 'models/lamp.glb',
        cdnUrl: 'https://cdn.virvi.io/models/lamp.glb',
        fileSizeBytes: 800_000,
        triangleCount: 1_100,
        author: 'Milo Studio',
        license: 'cc0',
        isPublic: true,
        uploadedBy: creatorB.id,
        status: 'ready',
      },
    ])

    const headers = { authorization: `Bearer ${tokenFor(viewer)}` }

    // Filter by creator author (case-insensitive): sees only Aria Craft's 2 public models, never her private draft
    const byCreator = await app.inject({
      method: 'GET',
      url: '/api/assets?scope=community&author=aria%20craft',
      headers,
    })
    expect(byCreator.statusCode).toBe(200)
    expect(byCreator.json().total).toBe(2)
    expect(byCreator.json().assets.map((a: any) => a.name).sort()).toEqual(['Grand Concert Hall', 'Low-Poly Cafe Chair'])

    // Wildcard characters in author do not match unrelated creators
    const wildcard = await app.inject({
      method: 'GET',
      url: '/api/assets?scope=community&author=%25',
      headers,
    })
    expect(wildcard.statusCode).toBe(200)
    expect(wildcard.json().total).toBe(0)

    // Combine creator + Mobile/AR performance budget (<= 5k tris, <= 5 MB)
    const mobile = await app.inject({
      method: 'GET',
      url: '/api/assets?scope=community&author=Aria%20Craft&maxTriangles=5000&maxFileSize=5242880',
      headers,
    })
    expect(mobile.statusCode).toBe(200)
    expect(mobile.json().total).toBe(1)
    expect(mobile.json().assets[0].name).toBe('Low-Poly Cafe Chair')
  })
})
