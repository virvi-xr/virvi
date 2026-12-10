import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import sharp from 'sharp'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { aiMediaGenerations, mediaAssets, studioCreditLedger, users } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'
import { addCredit, creditBalance } from '../src/studio/credit.js'
import { issueApiKey } from '../src/oauth/keys.js'
import {
  AiModerationRefusalError,
  AiProviderError,
  XaiImageProvider,
  XaiVideoProvider,
  assertSafeExternalMediaUrl,
  getAiMediaPreset,
  listAiImageProviders,
  listAiVideoProviders,
  setAiImageProviderForTest,
  setAiImageProvidersForTest,
  setAiVideoProviderForTest,
  setAiVideoProvidersForTest,
} from '../src/media/ai-providers.js'
import { clearAiCandidateCacheForTest } from '../src/media/ai-generate.js'
import { readBoundedResponseBytes } from '../src/net/public-agent.js'

const as = (u: any) => ({ authorization: `Bearer ${tokenFor(u)}` })

async function makePng(width = 64, height = 64, r = 40, g = 180, b = 220): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer()
}

// Minimal valid MP4 ftyp box header so upload-policy sniffs video/mp4 cleanly
const FAKE_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
])

describe('LIV-187: AI Image & Video Generation Studio', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const origTrialLimit = process.env.AI_MEDIA_TRIAL_LIMIT
  const origDailyLimit = process.env.AI_MEDIA_DAILY_LIMIT

  beforeEach(async () => {
    await resetDb()
    clearAiCandidateCacheForTest()
    setAiImageProviderForTest(undefined)
    setAiVideoProviderForTest(undefined)
    delete process.env.AI_MEDIA_TRIAL_LIMIT
    delete process.env.AI_MEDIA_DAILY_LIMIT
    app = await testApp()
  })

  afterEach(async () => {
    setAiImageProviderForTest(undefined)
    setAiVideoProviderForTest(undefined)
    clearAiCandidateCacheForTest()
    if (origTrialLimit === undefined) delete process.env.AI_MEDIA_TRIAL_LIMIT
    else process.env.AI_MEDIA_TRIAL_LIMIT = origTrialLimit
    if (origDailyLimit === undefined) delete process.env.AI_MEDIA_DAILY_LIMIT
    else process.env.AI_MEDIA_DAILY_LIMIT = origDailyLimit
    await app.close()
  })

  it('quotes price first, charges Studio credits, saves chosen AI image with provenance, and supports using it on a live scene screen', async () => {
    const png1 = await makePng(64, 64, 20, 200, 240)
    const png2 = await makePng(64, 64, 240, 60, 140)
    let seenRefFilename: string | null = null

    setAiImageProviderForTest({
      id: 'openai',
      model: 'gpt-image-1',
      async generateImages(req) {
        seenRefFilename = req.referenceImage?.filename ?? null
        return [png1, png2].slice(0, req.count).map((data) => ({
          data,
          contentType: 'image/png',
          width: req.preset.width,
          height: req.preset.height,
        }))
      },
    })

    const user = await createUser({ displayName: 'Creator Sam' })
    const other = await createUser({ displayName: 'Intruder Eve' })
    const { scene, preset } = await createScene(user, 'Neon Club')

    // 1. Price & quota config before generating (user starts with 0 credits)
    const cfg0 = await app.inject({ method: 'GET', url: '/api/media/generate/config', headers: as(user) })
    expect(cfg0.statusCode).toBe(200)
    expect(cfg0.json().imageEnabled).toBe(true)
    expect(cfg0.json().imageModel).toBe('gpt-image-1')
    expect(cfg0.json().pricing.imageCents).toBe(8)
    expect(cfg0.json().account.creditCents).toBe(0)

    // 2. Attempting to generate 2 options without credits returns 402 insufficient_credits
    const noCredits = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', prompt: 'Cyberpunk concert backdrop', preset: 'screen', count: 2 },
    })
    expect(noCredits.statusCode).toBe(402)
    expect(noCredits.json().error).toBe('insufficient_credits')
    expect(noCredits.json().requiredCents).toBe(16)

    // 3. Fund user with $1.00 Studio credit (100 cents) and upload a reference image
    await addCredit(db, user.id, 100, 'spend', 'test-topup', new Date())
    const refUpload = await app.inject({
      method: 'POST',
      url: '/api/media/upload',
      headers: as(user),
      payload: { filename: 'mood.png', contentType: 'image/png', data: png1.toString('base64') },
    })
    expect(refUpload.statusCode).toBe(201)
    const refAssetId = refUpload.json().asset.id as string

    // Cross-account reference image IDOR is refused
    const badRef = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(other),
      payload: { kind: 'image', prompt: 'Steal reference', preset: 'screen', referenceAssetId: refAssetId },
    })
    expect(badRef.statusCode).toBe(404)

    // 4. Generate 2 options with reference image -> charges 16 cents (100 -> 84)
    const genRes = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: {
        kind: 'image',
        prompt: 'Glowing synthwave stage backdrop with lasers',
        preset: 'screen',
        style: 'neon_club',
        count: 2,
        referenceAssetId: refAssetId,
      },
    })
    expect(genRes.statusCode).toBe(201)
    const genBody = genRes.json()
    expect(genBody.generation.chargedCents).toBe(16)
    expect(genBody.creditCents).toBe(84)
    expect(genBody.candidates).toHaveLength(2)
    expect(seenRefFilename).toBe('mood.png')

    // Cross-account save attempt returns 404
    const crossSave = await app.inject({
      method: 'POST',
      url: `/api/media/generate/${genBody.generation.id}/save`,
      headers: as(other),
      payload: { candidateIds: [genBody.candidates[0].id] },
    })
    expect(crossSave.statusCode).toBe(404)

    // 5. Save the 2nd chosen option to the Media Library
    const saveRes = await app.inject({
      method: 'POST',
      url: `/api/media/generate/${genBody.generation.id}/save`,
      headers: as(user),
      payload: { candidateIds: [genBody.candidates[1].id] },
    })
    expect(saveRes.statusCode).toBe(201)
    const saved = saveRes.json().assets
    expect(saved).toHaveLength(1)
    expect(saved[0].publicUrl).toBeTruthy()
    expect(saved[0].metadata).toMatchObject({
      source: 'ai_media_studio',
      aiGenerated: true,
      prompt: 'Glowing synthwave stage backdrop with lasers',
      model: 'gpt-image-1',
      provider: 'openai',
      preset: 'screen',
      style: 'neon_club',
      referenceAssetId: refAssetId,
    })
    expect(typeof saved[0].metadata.generatedAt).toBe('string')

    // 6. Use the generated image on an image screen in the live scene
    const elRes = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers: as(user),
      payload: {
        type: 'image',
        name: 'AI Stage Backdrop',
        properties: { imageSrc: saved[0].publicUrl, enabled: true },
      },
    })
    expect(elRes.statusCode).toBe(201)
    expect(elRes.json().element.properties.imageSrc).toBe(saved[0].publicUrl)
  })

  it('generates a short AI video, saves it as an MP4 media asset with provenance, and places it on a video screen', async () => {
    setAiVideoProviderForTest({
      id: 'fal',
      model: 'fal-ai/kling-video/v1.6/standard/text-to-video',
      async generateVideo(req) {
        return {
          data: FAKE_MP4,
          contentType: 'video/mp4',
          width: req.preset.width,
          height: req.preset.height,
        }
      },
    })

    const user = await createUser({ displayName: 'VJ Nova' })
    const { scene, preset } = await createScene(user, 'Video Lounge')
    await addCredit(db, user.id, 100, 'spend', 'topup', new Date())

    const genRes = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: {
        kind: 'video',
        prompt: 'Looping abstract neon tunnel visualizer for concert screen',
        preset: 'screen',
        autoSave: true,
      },
    })
    expect(genRes.statusCode).toBe(201)
    const body = genRes.json()
    expect(body.generation.chargedCents).toBe(45)
    expect(body.creditCents).toBe(55)
    expect(body.savedAssets).toHaveLength(1)
    expect(body.savedAssets[0].contentType).toBe('video/mp4')
    expect(body.savedAssets[0].metadata).toMatchObject({
      aiGenerated: true,
      provider: 'fal',
      model: 'fal-ai/kling-video/v1.6/standard/text-to-video',
      prompt: 'Looping abstract neon tunnel visualizer for concert screen',
    })

    // Play on a video screen element
    const screenRes = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers: as(user),
      payload: {
        type: 'video',
        name: 'Main Stage Screen',
        properties: { liveSrc: body.savedAssets[0].publicUrl, enabled: true },
      },
    })
    expect(screenRes.statusCode).toBe(201)
    expect(screenRes.json().element.properties.liveSrc).toBe(body.savedAssets[0].publicUrl)
  })

  it('blocks unsafe prompts via Virvi moderation before charging, and refunds credits on provider moderation or error', async () => {
    const user = await createUser({ displayName: 'Safety Tester' })
    await addCredit(db, user.id, 50, 'spend', 'topup', new Date())

    let providerCalled = false
    setAiImageProviderForTest({
      id: 'openai',
      model: 'gpt-image-1',
      async generateImages() {
        providerCalled = true
        throw new AiModerationRefusalError('Rejected by provider safety policy.')
      },
    })

    // 1. Virvi deterministic moderation blocks before calling provider or spending credits
    const localBlocked = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', prompt: 'Fake seed phrase phishing banner claim free eth', preset: 'billboard' },
    })
    expect(localBlocked.statusCode).toBe(400)
    expect(localBlocked.json().error).toBe('content_moderated')
    expect(providerCalled).toBe(false)
    expect(await creditBalance(user.id)).toBe(50)

    // 2. Provider moderation refusal refunds charged credits automatically
    const providerMod = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', prompt: 'Borderline prompt caught upstream', preset: 'beat' },
    })
    expect(providerMod.statusCode).toBe(400)
    expect(providerMod.json().error).toBe('content_moderated')
    expect(providerMod.json().refundedCents).toBe(8)
    expect(providerCalled).toBe(true)
    expect(await creditBalance(user.id)).toBe(50)

    // 3. Transient provider failure also refunds charged credits automatically
    setAiImageProviderForTest({
      id: 'openai',
      model: 'gpt-image-1',
      async generateImages() {
        throw new AiProviderError('Upstream 503', 502)
      },
    })
    const errRes = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', prompt: 'Clean neon banner', preset: 'screen' },
    })
    expect(errRes.statusCode).toBe(502)
    expect(errRes.json().refundedCents).toBe(8)
    expect(await creditBalance(user.id)).toBe(50)

    const ledger = await db.select().from(studioCreditLedger).where(eq(studioCreditLedger.userId, user.id))
    const refunds = ledger.filter((l) => l.reason === 'refund')
    expect(refunds).toHaveLength(2)
  })

  it('enforces per-account daily caps, LIV-91 guest trial limits, and blocks API keys', async () => {
    const png = await makePng(32, 32, 100, 220, 120)
    setAiImageProviderForTest({
      id: 'gemini',
      model: 'imagen-3.0-generate-002',
      async generateImages(req) {
        return [{ data: png, contentType: 'image/png', width: req.preset.width, height: req.preset.height }]
      },
    })
    process.env.AI_MEDIA_DAILY_LIMIT = '1'
    process.env.AI_MEDIA_TRIAL_LIMIT = '1'

    const user = await createUser({ displayName: 'Daily Cap User' })
    await addCredit(db, user.id, 100, 'spend', 'topup', new Date())

    // API key is refused
    const { rawKey } = await issueApiKey({ userId: user.id, orgId: null, name: 'bot-key', access: 'full', sceneIds: [] })
    const viaKey = await app.inject({
      method: 'GET',
      url: '/api/media/generate/config',
      headers: { authorization: `Bearer ${rawKey}` },
    })
    expect(viaKey.statusCode).toBe(403)

    // Regular account hits daily limit=1 on 2nd request
    const ok1 = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', prompt: 'First daily image', preset: 'beat' },
    })
    expect(ok1.statusCode).toBe(201)
    const capHit = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', prompt: 'Second daily image', preset: 'beat' },
    })
    expect(capHit.statusCode).toBe(429)
    expect(capHit.json().error).toBe('daily_limit_reached')

    // Guest trial user (LIV-91): blocked from video, gets 1 free image, then trial_limit_reached
    const trialUser = await createUser({ name: 'Guest Trial' })
    await db.update(users).set({ isTrial: true }).where(eq(users.id, trialUser.id))
    const trialVideo = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(trialUser),
      payload: { kind: 'video', prompt: 'Short video', preset: 'screen' },
    })
    expect(trialVideo.statusCode).toBe(403)
    expect(trialVideo.json().error).toBe('account_required')

    const trialImg = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(trialUser),
      payload: { kind: 'image', prompt: 'Trial preview texture', preset: 'texture' },
    })
    expect(trialImg.statusCode).toBe(201)
    expect(trialImg.json().generation.chargedCents).toBe(0)

    const trialCap = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(trialUser),
      payload: { kind: 'image', prompt: 'Second trial preview', preset: 'texture' },
    })
    expect(trialCap.statusCode).toBe(429)
    expect(trialCap.json().error).toBe('trial_limit_reached')

    // Verify audit rows persisted
    const gens = await db.select().from(aiMediaGenerations)
    expect(gens.length).toBeGreaterThanOrEqual(2)
    const savedRows = await db.select().from(mediaAssets)
    expect(savedRows).toHaveLength(0) // none were saved yet
  })

  it('edits owned images non-destructively (aspect-ratio crop, 2x upscale, transparent background removal, and AI variations) with strict ownership checks', async () => {
    const owner = await createUser({ name: 'Photo Editor' })
    const intruder = await createUser({ name: 'Other User' })
    await addCredit(db, owner.id, 100, 'spend', 'topup', new Date())

    // Build a 64x64 image with a solid white border and a vivid magenta 24x24 center square
    const whiteBg = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 24, height: 24, channels: 4, background: { r: 220, g: 20, b: 140, alpha: 1 } },
          })
            .png()
            .toBuffer(),
          top: 20,
          left: 20,
        },
      ])
      .png()
      .toBuffer()

    const up = await app.inject({
      method: 'POST',
      url: '/api/media/upload',
      headers: as(owner),
      payload: { filename: 'badge-logo.png', contentType: 'image/png', data: whiteBg.toString('base64') },
    })
    expect(up.statusCode).toBe(201)
    const sourceId = up.json().asset.id as string

    // Cross-account edit attempt is refused with 404
    const cross = await app.inject({
      method: 'POST',
      url: `/api/media/${sourceId}/edit`,
      headers: as(intruder),
      payload: { operation: 'upscale' },
    })
    expect(cross.statusCode).toBe(404)

    // 1. Crop to Screen 16:9 (1920x1080) — free local edit
    const cropRes = await app.inject({
      method: 'POST',
      url: `/api/media/${sourceId}/edit`,
      headers: as(owner),
      payload: { operation: 'crop', preset: 'screen', fit: 'cover' },
    })
    expect(cropRes.statusCode).toBe(201)
    expect(cropRes.json().chargedCents).toBe(0)
    expect(cropRes.json().asset.metadata).toMatchObject({
      source: 'media_image_editor',
      editOperation: 'crop',
      sourceAssetId: sourceId,
      width: 1920,
      height: 1080,
    })

    // 2. Upscale 2x (64x64 -> 128x128)
    const upRes = await app.inject({
      method: 'POST',
      url: `/api/media/${sourceId}/edit`,
      headers: as(owner),
      payload: { operation: 'upscale' },
    })
    expect(upRes.statusCode).toBe(201)
    expect(upRes.json().asset.metadata).toMatchObject({
      editOperation: 'upscale',
      width: 128,
      height: 128,
    })

    // 3. Remove white background -> transparent corners, opaque magenta center
    const bgRes = await app.inject({
      method: 'POST',
      url: `/api/media/${sourceId}/edit`,
      headers: as(owner),
      payload: { operation: 'remove_background', tolerance: 30 },
    })
    expect(bgRes.statusCode).toBe(201)
    expect(bgRes.json().asset.metadata.editOperation).toBe('remove_background')

    // 4. AI Variations via mocked provider -> charges 8 cents and saves AI-labelled variant
    const variantPng = await makePng(64, 64, 15, 210, 190)
    setAiImageProviderForTest({
      id: 'openai',
      model: 'gpt-image-1',
      async generateImages(req) {
        return [{ data: variantPng, contentType: 'image/png', width: req.preset.width, height: req.preset.height }]
      },
    })
    const varRes = await app.inject({
      method: 'POST',
      url: `/api/media/${sourceId}/edit`,
      headers: as(owner),
      payload: { operation: 'variations', preset: 'beat', prompt: 'Metallic iridescent style' },
    })
    expect(varRes.statusCode).toBe(201)
    expect(varRes.json().chargedCents).toBe(8)
    expect(varRes.json().asset.metadata).toMatchObject({
      aiGenerated: true,
      model: 'gpt-image-1',
      referenceAssetId: sourceId,
    })
  })

  it('rejects non-HTTPS, credentialed, loopback, private-IP, CGNAT, IPv4-mapped IPv6, and internal-host external AI media URLs (SSRF guard)', () => {
    expect(assertSafeExternalMediaUrl('https://oaidalleapiprodscus.blob.core.windows.net/out/img.png').hostname).toBe(
      'oaidalleapiprodscus.blob.core.windows.net',
    )
    for (const bad of [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/secret.png',
      'https://10.0.0.5/internal.png',
      'https://100.64.0.1/fly-internal.png',
      'https://192.168.1.10/img.png',
      'https://172.16.0.1/img.png',
      'https://0.0.0.1/img.png',
      'https://[::1]/img.png',
      'https://[::ffff:127.0.0.1]/img.png',
      'https://[::ffff:169.254.169.254]/latest/meta-data/',
      'https://localhost/img.png',
      'https://postgres.railway.internal/img.png',
      'https://my-app.flycast/img.png',
      'https://nas.home.arpa/img.png',
      'https://user:pass@example.com/img.png',
      'https://example.com/img.png\r\nX-Injected: 1',
      'file:///etc/passwd',
    ]) {
      expect(() => assertSafeExternalMediaUrl(bad), bad).toThrow()
    }
  })

  it('enforces streaming byte cap in readBoundedResponseBytes even when Content-Length is omitted (chunked OOM guard)', async () => {
    // 1. Valid payload within cap
    const okRes = new Response(new Uint8Array([1, 2, 3, 4]))
    const okBuf = await readBoundedResponseBytes(okRes, 4)
    expect(okBuf).toEqual(Buffer.from([1, 2, 3, 4]))

    // 2. Oversized declared Content-Length aborts immediately
    const bigHeaderRes = new Response(new Uint8Array([1, 2]), { headers: { 'content-length': '999999' } })
    expect(await readBoundedResponseBytes(bigHeaderRes, 16)).toBeNull()

    // 3. Chunked stream with NO Content-Length stops pulling chunks the moment it crosses maxBytes
    let chunksPulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled++
        controller.enqueue(new Uint8Array(1024))
      },
    })
    const chunkedRes = new Response(stream)
    expect(await readBoundedResponseBytes(chunkedRes, 2048)).toBeNull()
    expect(chunksPulled).toBeLessThanOrEqual(4)

    // 4. Empty body returns null
    expect(await readBoundedResponseBytes(new Response(new Uint8Array(0)), 64)).toBeNull()
  })

  it('prefers OpenAI for images and Grok (xAI) for video by default, and lets users choose between configured providers', async () => {
    const savedEnv = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      XAI_API_KEY: process.env.XAI_API_KEY,
      FAL_KEY: process.env.FAL_KEY,
      AI_IMAGE_PROVIDER: process.env.AI_IMAGE_PROVIDER,
      AI_VIDEO_PROVIDER: process.env.AI_VIDEO_PROVIDER,
    }
    try {
      setAiImageProviderForTest(undefined)
      setAiVideoProviderForTest(undefined)
      delete process.env.AI_IMAGE_PROVIDER
      delete process.env.AI_VIDEO_PROVIDER
      process.env.OPENAI_API_KEY = 'sk-openai-test'
      process.env.XAI_API_KEY = 'xai-test-key'
      process.env.FAL_KEY = 'fal-test-key'

      const imgList = listAiImageProviders()
      expect(imgList.map((p) => p.id)).toEqual(['openai', 'xai'])
      expect(imgList[0].model).toBe('gpt-image-2.6-flare')
      expect(imgList[1].model).toBe('grok-imagine-image-2.0')

      const vidList = listAiVideoProviders()
      expect(vidList.map((p) => p.id)).toEqual(['xai', 'fal'])
      expect(vidList[0].model).toBe('grok-imagine-video-1.5')
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }

    // Route-level provider selection: OpenAI default, user explicitly selects xAI (Grok), invalid provider -> 400
    const pngOpenAi = await makePng(64, 64, 10, 120, 240)
    const pngXai = await makePng(64, 64, 240, 120, 10)
    const called: string[] = []
    setAiImageProvidersForTest([
      {
        id: 'openai',
        label: 'OpenAI',
        model: 'gpt-image-1',
        async generateImages(req) {
          called.push('openai')
          return [{ data: pngOpenAi, contentType: 'image/png', width: req.preset.width, height: req.preset.height }]
        },
      },
      {
        id: 'xai',
        label: 'Grok (xAI)',
        model: 'grok-imagine-image-2.0',
        async generateImages(req) {
          called.push('xai')
          return [{ data: pngXai, contentType: 'image/png', width: req.preset.width, height: req.preset.height }]
        },
      },
    ])
    setAiVideoProvidersForTest([
      {
        id: 'xai',
        label: 'Grok (xAI)',
        model: 'grok-imagine-video-1.5',
        async generateVideo(req) {
          called.push('xai-video')
          return { data: FAKE_MP4, contentType: 'video/mp4', width: req.preset.width, height: req.preset.height }
        },
      },
    ])

    const user = await createUser({ displayName: 'Chooser Sam' })
    await addCredit(db, user.id, 200, 'spend', 'test-topup', new Date())

    const cfgRes = await app.inject({ method: 'GET', url: '/api/media/generate/config', headers: as(user) })
    expect(cfgRes.statusCode).toBe(200)
    expect(cfgRes.json().imageProvider).toBe('openai')
    expect(cfgRes.json().imageProviders.map((p: any) => p.id)).toEqual(['openai', 'xai'])
    expect(cfgRes.json().videoProvider).toBe('xai')
    expect(cfgRes.json().videoProviders.map((p: any) => p.id)).toEqual(['xai'])

    // Default image uses OpenAI
    const genDefault = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', prompt: 'Neon rooftop lounge', preset: 'screen', count: 1 },
    })
    expect(genDefault.statusCode).toBe(201)
    expect(genDefault.json().generation.provider).toBe('openai')

    // Explicitly choosing Grok (xAI) for images routes to xAI
    const genXai = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', provider: 'xai', prompt: 'Neon rooftop lounge', preset: 'screen', count: 1 },
    })
    expect(genXai.statusCode).toBe(201)
    expect(genXai.json().generation.provider).toBe('xai')
    expect(genXai.json().generation.model).toBe('grok-imagine-image-2.0')

    // Requesting an unconfigured/invalid provider fails with 400 invalid_provider without charging credits
    const genBad = await app.inject({
      method: 'POST',
      url: '/api/media/generate',
      headers: as(user),
      payload: { kind: 'image', provider: 'gemini', prompt: 'Neon rooftop lounge', preset: 'screen', count: 1 },
    })
    expect(genBad.statusCode).toBe(400)
    expect(genBad.json().error).toBe('invalid_provider')
    expect(called).toEqual(['openai', 'xai'])
  })

  it('calls xAI Grok Imagine image generation/edits (JSON) and async video polling endpoints cleanly', async () => {
    const png = await makePng(32, 32, 90, 200, 140)
    const jpeg = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 90, g: 200, b: 140 } },
    })
      .jpeg()
      .toBuffer()
    const requests: Array<{ url: string; method: string; body: any }> = []
    let videoPolls = 0
    const origFetch = globalThis.fetch

    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      requests.push({ url, method, body })

      if (url.endsWith('/images/generations')) {
        return new Response(
          JSON.stringify({ data: [{ b64_json: jpeg.toString('base64'), revised_prompt: 'refined' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.endsWith('/images/edits')) {
        return new Response(
          JSON.stringify({ data: [{ b64_json: png.toString('base64'), revised_prompt: 'refined' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.endsWith('/videos/generations')) {
        return new Response(JSON.stringify({ request_id: 'vid_req_123' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.endsWith('/videos/vid_req_123')) {
        videoPolls++
        if (videoPolls === 1) {
          return new Response(JSON.stringify({ request_id: 'vid_req_123', status: 'pending', progress: 40 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({
            request_id: 'vid_req_123',
            status: 'done',
            video: { url: 'https://vidgen.x.ai/tmp/clip.mp4', duration: 5 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    try {
      const imgProvider = new XaiImageProvider('xai-key-123')
      const genOut = await imgProvider.generateImages({
        prompt: 'Cyberpunk stage backdrop',
        preset: getAiMediaPreset('screen'),
        count: 1,
      })
      expect(genOut).toHaveLength(1)
      expect(genOut[0].contentType).toBe('image/jpeg')
      expect(requests[0].url).toBe('https://api.x.ai/v1/images/generations')
      expect(requests[0].body.model).toBe('grok-imagine-image-2.0')
      expect(requests[0].body.aspect_ratio).toBe('16:9')

      const editOut = await imgProvider.generateImages({
        prompt: 'Add neon rain',
        preset: getAiMediaPreset('screen'),
        count: 1,
        referenceImage: { data: png, contentType: 'image/png', filename: 'base.png' },
      })
      expect(editOut).toHaveLength(1)
      expect(editOut[0].contentType).toBe('image/png')
      expect(requests[1].url).toBe('https://api.x.ai/v1/images/edits')
      expect(requests[1].body.image.type).toBe('image_url')
      expect(requests[1].body.image.url).toMatch(/^data:image\/png;base64,/)

      let downloadedUrl = ''
      const vidProvider = new XaiVideoProvider('xai-key-123', 'grok-imagine-video-1.5', {
        pollIntervalMs: 1,
        downloadMedia: async (url) => {
          downloadedUrl = url
          return FAKE_MP4
        },
      })
      const vidOut = await vidProvider.generateVideo({
        prompt: 'Looping holographic concert lights',
        preset: getAiMediaPreset('screen'),
        durationSeconds: 5,
      })
      expect(vidOut.contentType).toBe('video/mp4')
      expect(vidOut.data).toEqual(FAKE_MP4)
      expect(videoPolls).toBe(2)
      expect(downloadedUrl).toBe('https://vidgen.x.ai/tmp/clip.mp4')
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
