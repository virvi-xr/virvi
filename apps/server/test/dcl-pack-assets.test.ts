import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { sceneElementInstances, sceneElements } from '../src/db/schema.js'
import { assembleFresh, assembleRedeploy, pendingModels, wizardSceneJson } from '../src/services/dcl/assemble.js'
import {
  CAT_KIT_PREFIX,
  LOUNGE_KIT_PREFIX,
  packAssetsInScene,
  readPackAssetFile,
  resolveCatCoatKey,
  resolveLoungeModelRelPath,
  SITTABLES_PERMISSIONS,
} from '../src/services/dcl/pack-assets.js'
import { DCL_RUNTIME_VERSION } from '../src/services/dcl/runtime.js'
import type { LiveEntity } from '../src/services/dcl/worlds-client.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser } from './helpers/factories.js'

describe('Virvi-managed Decentraland Interactive Pack assets', () => {
  beforeEach(async () => {
    await resetDb()
  })

  it('resolves cat coat aliases and lounge furniture models safely', async () => {
    expect(resolveCatCoatKey('calico')).toBe('smudge')
    expect(resolveCatCoatKey('tuxedo')).toBe('faith')
    expect(resolveCatCoatKey('orange_tabby')).toBe('tigger')
    expect(resolveCatCoatKey('void_black')).toBe('smoky')
    expect(resolveCatCoatKey('unknown')).toBe('smudge')

    expect(resolveLoungeModelRelPath({ seatCount: 1 })).toBe('models/stools/backrest_barstool.glb')
    expect(resolveLoungeModelRelPath({ seatCount: 2 })).toBe('models/benches/metapetal-garden-bench.glb')
    expect(resolveLoungeModelRelPath({ seatCount: 4 })).toBe('models/couches/silt-couch.glb')

    // Valid files exist on disk from dcl-cat-kit & dcl-sittables
    const body = await readPackAssetFile(`${CAT_KIT_PREFIX}cats/smudge-body.glb`)
    expect(body && body.byteLength > 1000).toBe(true)
    const couch = await readPackAssetFile(`${LOUNGE_KIT_PREFIX}models/couches/silt-couch.glb`)
    expect(couch && couch.byteLength > 1000).toBe(true)

    // Reject path traversal and unrelated prefixes
    expect(await readPackAssetFile(`${CAT_KIT_PREFIX}../package.json`)).toBeNull()
    expect(await readPackAssetFile('models/virvi/foo.glb')).toBeNull()
  })

  it('bundles cat & lounge assets on fresh deploy, flags pendingModels, and removes assets on uninstall (Virvi-managed only)', async () => {
    const user = await createUser()
    const { scene, preset } = await createScene(user, 'Cat Lounge')

    // Install calico cat + 3-seat lounge couch
    const [catEl] = await db
      .insert(sceneElements)
      .values({
        presetId: preset.id,
        type: 'custom',
        name: 'Calico Cat',
        enabled: true,
        properties: {
          interactivePackId: 'dcl-cat-kit',
          variantId: 'roaming_cat',
          packVersion: '1.0.0',
          config: { coat: 'calico', wanderRadiusMeters: 4, pettable: true },
        },
      })
      .returning()
    await db.insert(sceneElementInstances).values({ elementId: catEl.id, enabled: true, position: { x: 8, y: 0, z: 8 } })

    const [loungeEl] = await db
      .insert(sceneElements)
      .values({
        presetId: preset.id,
        type: 'custom',
        name: 'Silt Couch',
        enabled: true,
        properties: {
          interactivePackId: 'dcl-lounge-kit',
          variantId: 'lounge_seating',
          packVersion: '1.0.0',
          config: { seatCount: 3, showSitPrompt: true },
        },
      })
      .returning()
    await db.insert(sceneElementInstances).values({ elementId: loungeEl.id, enabled: true, position: { x: 4, y: 0, z: 4 } })

    const plan = await packAssetsInScene(scene.id)
    expect(plan.packs.map((p) => p.packId).sort()).toEqual(['dcl-cat-kit', 'dcl-lounge-kit'])
    expect(plan.files.has(`${CAT_KIT_PREFIX}cats/smudge-body.glb`)).toBe(true)
    expect(plan.files.has(`${CAT_KIT_PREFIX}sounds/purr.mp3`)).toBe(true)
    expect(plan.files.has(`${LOUNGE_KIT_PREFIX}models/couches/silt-couch.glb`)).toBe(true)
    expect(plan.requiredPermissions).toEqual([...SITTABLES_PERMISSIONS])

    // Virvi-managed destination without pack files yet -> pendingModels reports both packs
    const pendingVirvi = await pendingModels({ sceneId: scene.id, deployedFiles: ['bin/index.js'], adopted: false })
    expect(pendingVirvi.filter((m) => m.kind === 'pack').map((m) => m.name).sort()).toEqual([
      'Companion Cat Kit',
      'Lounge & Seating Kit',
    ])
    // Self-deployed / adopted destination -> pendingModels ignores Virvi-managed pack assets
    const pendingAdopted = await pendingModels({ sceneId: scene.id, deployedFiles: ['bin/index.js'], adopted: true })
    expect(pendingAdopted.filter((m) => m.kind === 'pack')).toEqual([])

    // Fresh Virvi deploy includes all pack assets + sittables requiredPermissions
    const metadata = wizardSceneJson({
      title: scene.name,
      world: 'cats.dcl.eth',
      base: '0,0',
      parcels: ['0,0'],
      spawn: { x: 8, y: 0, z: 8 },
    })
    const fresh = await assembleFresh({ metadata, models: [], timestamp: Date.now(), packAssets: plan })
    expect(fresh.deployedFiles).toContain(`${CAT_KIT_PREFIX}cats/smudge-body.glb`)
    expect(fresh.deployedFiles).toContain(`${LOUNGE_KIT_PREFIX}models/couches/silt-couch.glb`)
    expect(fresh.metadata.requiredPermissions).toEqual([...SITTABLES_PERMISSIONS])

    // Once deployed, pendingModels is empty
    expect(await pendingModels({ sceneId: scene.id, deployedFiles: fresh.deployedFiles, adopted: false })).toEqual([])

    // Uninstall both packs -> pendingModels flags removal and assembleRedeploy drops pack assets + permissions
    await db.delete(sceneElements)
    const pendingRemoval = await pendingModels({ sceneId: scene.id, deployedFiles: fresh.deployedFiles, adopted: false })
    expect(pendingRemoval.filter((m) => m.kind === 'pack' && m.removed).length).toBe(2)

    const freshEntity = JSON.parse(new TextDecoder().decode(fresh.files.get(fresh.entityId)!)) as { content: Array<{ file: string; hash: string }> }
    const live: LiveEntity = {
      id: fresh.entityId,
      pointers: fresh.pointers,
      content: freshEntity.content,
      metadata: { ...fresh.metadata, virvi: { ...fresh.metadata.virvi!, runtime: DCL_RUNTIME_VERSION } },
    }
    const emptyPlan = await packAssetsInScene(scene.id)
    const redeploy = await assembleRedeploy({
      live,
      adopted: false,
      models: [],
      timestamp: Date.now(),
      packAssets: emptyPlan,
    })
    expect(redeploy.changed).toBe(true)
    expect(redeploy.deployedFiles.some((f) => f.startsWith(CAT_KIT_PREFIX) || f.startsWith(LOUNGE_KIT_PREFIX))).toBe(false)
    expect(redeploy.metadata.requiredPermissions).toBeUndefined()
  })
})
