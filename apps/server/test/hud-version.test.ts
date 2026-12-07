import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { DCL_HUD_LATEST, DCL_HUD_VERSION, HUD_VERSION_HEADER, compareHudVersions } from '@virvixr/shared'
import { resetDb } from './helpers/db.js'
import { db } from '../src/db/connection.js'
import { dclWorldDestinations, notifications, sceneDeployments, scenes } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'
import { testApp, createUser, createScene, tokenFor } from './helpers/factories.js'
import { clearHudVersionThrottle, dclHudStatus, noteDclHud, syncDclHudOnRuntimeDeploy } from '../src/scenes/hud-version.js'

const dclPass = (u: any, sceneId: string) => tokenFor(u, { kind: 'scene', sceneId, locationId: null, orgId: null })
const flush = () => new Promise((r) => setTimeout(r, 50))

describe('which Decentraland HUD release a scene runs (LIV-33)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); clearHudVersionThrottle(); app = await testApp() })
  afterEach(async () => { await app.close() })

  const detail = async (u: any, id: string) => (await app.inject({ method: 'GET', url: `/api/scenes/${id}`, headers: { authorization: `Bearer ${tokenFor(u)}` } })).json().scene
  const hudCall = (u: any, id: string, version?: string) => app.inject({
    method: 'GET', url: `/api/scenes/${id}`,
    headers: { authorization: `Bearer ${dclPass(u, id)}`, ...(version ? { [HUD_VERSION_HEADER]: version } : {}) },
  })

  it('no HUD has called: nothing to say', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner)
    expect((await detail(owner, scene.id)).dclHud).toBeNull()
  })

  it('a HUD from before the header is recorded with no version; the latest is not behind', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner)
    await hudCall(owner, scene.id)
    await flush()
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ version: null, latest: DCL_HUD_LATEST })
    clearHudVersionThrottle()
    await hudCall(owner, scene.id, DCL_HUD_VERSION)
    await flush()
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ version: DCL_HUD_VERSION, behind: false })
  })

  it('no version is behind only once the latest release sends one; an older version is behind', () => {
    const seen = new Date()
    expect(dclHudStatus({ dclHudVersion: null, dclHudSeenAt: seen }, '2.13.0')!.behind).toBe(false) // redeploying wouldn't help yet
    expect(dclHudStatus({ dclHudVersion: null, dclHudSeenAt: seen }, '2.14.0')!.behind).toBe(true)
    expect(dclHudStatus({ dclHudVersion: '2.14.0', dclHudSeenAt: seen }, '2.15.1')!.behind).toBe(true)
    expect(dclHudStatus({ dclHudVersion: '2.15.1', dclHudSeenAt: seen }, '2.15.1')!.behind).toBe(false)
    expect(dclHudStatus({ dclHudVersion: null, dclHudSeenAt: null })).toBeNull()
  })

  it('says whether Virvi deploys the scene, so the page offers Redeploy only where it helps (LIV-13)', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner)
    await hudCall(owner, scene.id, '2.14.0')
    await flush()
    // Deployed from the creator's own project: Virvi has nothing to redeploy
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ virviDeploys: false })
    const [d] = await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', status: 'deployed', deploymentType: 'world', target: {} }).returning()
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ virviDeploys: true })
    // Taken down, or a Hyperfy deployment: not a Decentraland deployment Virvi can replace
    await db.update(sceneDeployments).set({ removedAt: new Date() }).where(eq(sceneDeployments.id, d.id))
    await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'hyperfy', status: 'deployed', deploymentType: 'instance', target: {} })
    await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', status: 'failed', deploymentType: 'world', target: {} })
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ virviDeploys: false })
  })

  it('marks adopted destinations and custom Scene Code as not upgraded by Virvi redeploy, and syncs HUD version on runtime deploy', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner)
    await hudCall(owner, scene.id, '2.14.0')
    await flush()

    // Adopted destination (Creator Hub / imported scene): even with a deployed row, Virvi never replaces its runtime
    const [dest] = await db.insert(dclWorldDestinations).values({
      sceneId: scene.id, ownerUserId: owner.id, ownerWallet: '0x' + '11'.repeat(20),
      worldName: 'adopted.dcl.eth', base: '0,0', parcels: ['0,0'], mode: 'virvi', adopted: true,
    }).returning()
    await db.insert(sceneDeployments).values({
      sceneId: scene.id, destinationId: dest.id, platform: 'decentraland', status: 'deployed', deploymentType: 'world', target: {},
    })
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ behind: true, virviDeploys: false })

    // Switching to a Virvi-managed destination makes Redeploy applicable
    await db.update(dclWorldDestinations).set({ adopted: false }).where(eq(dclWorldDestinations.id, dest.id))
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ behind: true, virviDeploys: true })

    // Custom Scene Code overrides the plain runtime, so Redeploy won't upgrade @virvixr/dcl
    await db.update(scenes).set({ codeVersion: 1 }).where(eq(scenes.id, scene.id))
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ behind: true, virviDeploys: false })

    // Syncing after deploying Virvi's latest runtime clears the stale behind state and stale bell notification immediately
    await db.update(scenes).set({ codeVersion: null }).where(eq(scenes.id, scene.id))
    await db.insert(notifications).values({
      userId: owner.id,
      kind: 'scene_update',
      data: { sceneId: scene.id, sceneName: scene.name, version: '2.14.0', latest: DCL_HUD_LATEST, virviDeploys: true },
    })
    expect(await syncDclHudOnRuntimeDeploy(scene.id)).toBe(true)
    expect(await syncDclHudOnRuntimeDeploy(scene.id)).toBe(false)
    expect((await detail(owner, scene.id)).dclHud).toMatchObject({ version: DCL_HUD_LATEST, behind: false })
    expect(await db.select().from(notifications)).toHaveLength(0)
  })

  it('the newest release seen wins, so an old copy still running during a redeploy can\'t flip it back', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner)
    await noteDclHud(scene.id, '2.13.0', 1)
    await noteDclHud(scene.id, '2.12.0', 2)
    await noteDclHud(scene.id, undefined, 3)
    await noteDclHud(scene.id, 'not-a-version', 4)
    expect((await detail(owner, scene.id)).dclHud.version).toBe('2.13.0')
  })

  it('Hyperfy and headset passes, and the dashboard, record nothing', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner)
    await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: { authorization: `Bearer ${tokenFor(owner)}`, [HUD_VERSION_HEADER]: '1.0.0' } })
    await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: { authorization: `Bearer ${tokenFor(owner, { kind: 'scene', sceneId: scene.id, via: 'hyperfy', locationId: null, orgId: null })}`, [HUD_VERSION_HEADER]: '1.0.0' } })
    await flush()
    expect((await detail(owner, scene.id)).dclHud).toBeNull()
  })

  it('versions compare as numbers, and the shared constant matches the @virvixr/dcl release', () => {
    expect(compareHudVersions('2.9.0', '2.13.0')).toBeLessThan(0)
    expect(compareHudVersions('2.13.0', '2.13.0')).toBe(0)
    expect(compareHudVersions(null, '0.0.1')).toBeLessThan(0)
    const dcl = JSON.parse(readFileSync(new URL('../../../packages/dcl/package.json', import.meta.url), 'utf8'))
    // The package reports its own version, so a published release never claims to be the one before it
    expect(DCL_HUD_VERSION).toBe(dcl.version)
    // The dashboard's latest waits for npm, so it never runs ahead of what a HUD can report
    expect(compareHudVersions(DCL_HUD_LATEST, DCL_HUD_VERSION)).toBeLessThanOrEqual(0)
  })
})
