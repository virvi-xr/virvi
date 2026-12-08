import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

// 1x1 transparent PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

describe('LIV-255: Media upload provenance & accessibility metadata', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let creator: TestUser

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    creator = await createUser({ name: 'Creator' })
  })

  afterEach(async () => {
    await app.close()
  })

  it('sanitizes and persists Studio Creator provenance and altText metadata on POST /api/media/upload', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/media/upload',
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: {
        filename: 'opening-night-flyer.png',
        contentType: 'image/png',
        data: TINY_PNG_B64,
        metadata: {
          source: 'studio-creator',
          preset: 'event_flyer',
          sizeId: 'square',
          style: 'neon_club',
          aiGenerated: true,
          prompt: 'Neon nightclub stage',
          model: 'virvi-creator-typesetter-v1',
          altText: 'Event flyer: Opening Night — Decentraland',
          width: 1080,
          height: 1080,
          eventId: 'not-a-uuid',
          evilField: 'should-be-stripped',
        },
      },
    })
    expect(res.statusCode).toBe(201)
    const asset = res.json().asset
    expect(asset.metadata).toEqual({
      source: 'studio-creator',
      preset: 'event_flyer',
      sizeId: 'square',
      style: 'neon_club',
      aiGenerated: true,
      prompt: 'Neon nightclub stage',
      model: 'virvi-creator-typesetter-v1',
      altText: 'Event flyer: Opening Night — Decentraland',
      width: 1080,
      height: 1080,
    })
    expect(asset.metadata.evilField).toBeUndefined()
    expect(asset.metadata.eventId).toBeUndefined()
  })
})
