import { describe, it, expect, beforeEach } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { mediaAssets, sceneElements } from '../src/db/schema.js'
import { buildVideoEditPlanFromPrompt, probeVideoFile } from '../src/media/video-edit.js'
import { storeMedia } from '../src/media/store.js'
import { LocalStorage } from '../src/storage/index.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

const execFileAsync = promisify(execFile)

async function makeTinyTestMp4(durationSec = 2): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'virvi-test-mp4-'))
  try {
    const out = join(dir, 'sample.mp4')
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', `color=c=blue:s=320x180:d=${durationSec}:r=15`,
      '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${durationSec}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      out,
    ])
    return readFileSync(out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('AI Video Editing Agent (LIV-188)', () => {
  beforeEach(async () => {
    await resetDb()
  })

  it('parses natural-language prompts into transparent editable operation lists', () => {
    const plan = buildVideoEditPlanFromPrompt(
      'Trim from 0:02 to 0:17, make a 9:16 vertical teaser, mute audio, add fade, and add caption "Live Tonight"',
      { durationSec: 60, width: 1920, height: 1080, hasAudio: true },
    )
    expect(plan.operations.map((o) => o.kind)).toEqual(['trim', 'aspect', 'mute', 'fade', 'caption'])
    expect(plan.operations[0]).toMatchObject({ kind: 'trim', startSec: 2, endSec: 17 })
    expect(plan.operations[1]).toMatchObject({ kind: 'aspect', preset: '9:16', fit: 'crop' })
    expect(plan.operations[4]).toMatchObject({ kind: 'caption', text: 'Live Tonight', position: 'bottom' })
  })

  it('plans, renders a real FFmpeg vertical trimmed+muted clip as a new asset, and syncs live scenes on replace mode', async () => {
    const app = await testApp()
    const owner = await createUser()
    const token = await tokenFor(owner)
    const { preset } = await createScene(owner, 'Main Stage')

    const mp4 = await makeTinyTestMp4(2)
    const original = await storeMedia(owner.id, {
      filename: 'promo-clip.mp4',
      contentType: 'video/mp4',
      data: mp4,
    })

    // Attach original video to a live scene video screen
    const screen = await createElement(preset.id, {
      name: 'Main Screen',
      type: 'video',
      properties: { videoSrc: original.publicUrl, playlist: [original.publicUrl] },
    })

    // 1. Plan edit via API
    const planRes = await app.inject({
      method: 'POST',
      url: `/api/media/${original.id}/video-edit/plan`,
      headers: { authorization: `Bearer ${token}` },
      payload: { prompt: 'Cut to the first 1 second, make it a 9:16 vertical teaser, and mute audio' },
    })
    expect(planRes.statusCode).toBe(200)
    const { plan } = planRes.json()
    expect(plan.sourceMeta.width).toBe(320)
    expect(plan.sourceMeta.height).toBe(180)
    expect(plan.operations.some((o: any) => o.kind === 'trim')).toBe(true)
    expect(plan.operations.some((o: any) => o.kind === 'aspect' && o.preset === '9:16')).toBe(true)
    expect(plan.operations.some((o: any) => o.kind === 'mute')).toBe(true)

    // 2. Render non-destructively (mode: 'new')
    const renderNew = await app.inject({
      method: 'POST',
      url: `/api/media/${original.id}/video-edit/render`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        mode: 'new',
        operations: [
          { kind: 'trim', startSec: 0, endSec: 1 },
          { kind: 'aspect', preset: '9:16', fit: 'crop' },
          { kind: 'mute', enabled: true },
        ],
      },
    })
    expect(renderNew.statusCode, renderNew.body).toBe(201)
    const created = renderNew.json()
    expect(created.mode).toBe('new')
    expect(created.asset.id).not.toBe(original.id)
    expect(created.meta.width).toBe(720)
    expect(created.meta.height).toBe(1280)
    expect(created.meta.hasAudio).toBe(false)
    expect(created.meta.durationSec).toBeLessThanOrEqual(1.3)

    // Verify stored MP4 on disk via ffprobe
    const local = new LocalStorage()
    const probed = await probeVideoFile(local.resolveKeyPath(created.asset.storageKey))
    expect(probed.width).toBe(720)
    expect(probed.height).toBe(1280)

    // 3. Render with mode: 'replace' -> updates existing asset AND syncs live scene screen with zero redeploy
    const renderReplace = await app.inject({
      method: 'POST',
      url: `/api/media/${original.id}/video-edit/render`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        mode: 'replace',
        operations: [
          { kind: 'aspect', preset: '1:1', fit: 'crop' },
          { kind: 'fade', inSec: 0.2, outSec: 0.2 },
        ],
      },
    })
    expect(renderReplace.statusCode, renderReplace.body).toBe(201)
    const replaced = renderReplace.json()
    expect(replaced.mode).toBe('replace')
    expect(replaced.asset.id).toBe(original.id)
    expect(replaced.asset.publicUrl).not.toBe(original.publicUrl)
    expect(replaced.syncedScenes).toBe(1)

    const [updatedScreen] = await db.select().from(sceneElements).where(eq(sceneElements.id, screen.id))
    const props = updatedScreen.properties as Record<string, unknown>
    expect(props.videoSrc).toBe(replaced.asset.publicUrl)
    expect(props.playlist).toEqual([replaced.asset.publicUrl])

    // Original + new edit = 2 media assets owned by user
    const allAssets = await db.select().from(mediaAssets).where(eq(mediaAssets.ownerId, owner.id))
    expect(allAssets).toHaveLength(2)

    await app.close()
  })
})
