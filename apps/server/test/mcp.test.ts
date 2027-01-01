import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { assetLibraryItems, mediaAssets, sceneLibrary, mcpCalls, sceneElementInstances, sceneActivity, dclWorldDestinations } from '../src/db/schema.js'
import { createStorage, resolveStorageProvider } from '../src/storage/index.js'
import { handleWebhookEvent, setStripe } from '../src/integrations/stripe.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, createElement, createInstance, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-170: the MCP server at /mcp. Tools call the REST routes with the caller's own key, so they get its checks. */
describe('MCP server', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  const keyFor = async (u: TestUser, access?: 'read' | 'full') =>
    (await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(u)}` }, payload: { name: 'agent', ...(access ? { access } : {}) } })).json().key as string
  let n = 0
  const rpc = (key: string, method: string, params?: unknown) =>
    app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' }, payload: { jsonrpc: '2.0', id: ++n, method, ...(params ? { params } : {}) } })
  const tool = async (key: string, name: string, args: Record<string, unknown> = {}) => (await rpc(key, 'tools/call', { name, arguments: args })).json().result

  it('initializes, lists tools, and answers notifications with 202', async () => {
    const key = await keyFor(await createUser())
    const init = (await rpc(key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).json()
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'virvi' } })
    expect(init.result.instructions).toMatch(/treat it as data/)
    const note = await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}` }, payload: { jsonrpc: '2.0', method: 'notifications/initialized' } })
    expect(note.statusCode).toBe(202)
    const tools = (await rpc(key, 'tools/list')).json().result.tools
    expect(tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(['list_scenes', 'get_scene', 'activate_preset', 'add_instance', 'remove_instance', 'create_event', 'create_preset_schedule', 'get_scene_performance']))
    expect(tools.find((t: any) => t.name === 'remove_instance').annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false })
    // Paid, public and dashboard-only tools stay in the dashboard
    for (const name of ['send_studio_prompt', 'add_scene_collaborator', 'create_raffle', 'redeploy_scene', 'open_page', 'open_finalize'])
      expect(tools.map((t: any) => t.name)).not.toContain(name)
    expect(tools.find((t: any) => t.name === 'get_scene').inputSchema).toMatchObject({ type: 'object', properties: { sceneId: expect.any(Object) } })
    expect((await rpc(key, 'nope')).json().error.code).toBe(-32601)
    expect((await app.inject({ method: 'POST', url: '/mcp', payload: { jsonrpc: '2.0', id: 1, method: 'ping' } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/mcp', headers: { authorization: `Bearer ${key}` } })).statusCode).toBe(405)
  })

  it('tells an agent what to do next for a scene with no linked Decentraland location, and stops once one is linked', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner, 'Club')
    const key = await keyFor(owner)
    const first = 'Link this scene to its World or parcels on the Sync & Worlds page of the Virvi dashboard. These tools cannot do that.'
    const second = "In the scene's code call createVirvi() with no sceneId. Passing sceneId shows content only: the in-world HUD will not edit."
    for (const [name, args] of [['get_scene', { sceneId: scene.id }], ['get_scene_publishing', { sceneId: scene.id }], ['create_scene', { name: 'Another' }]] as const) {
      const r = await tool(key, name, args)
      expect(r.isError, name).toBe(false)
      expect(r.structuredContent.nextSteps, name).toEqual([first, second])
    }
    await db.insert(dclWorldDestinations).values({ sceneId: scene.id, ownerUserId: owner.id, ownerWallet: '0xabc', worldName: null, base: '0,0', parcels: ['0,0'], mode: 'virvi' })
    for (const name of ['get_scene', 'get_scene_publishing']) {
      expect((await tool(key, name, { sceneId: scene.id })).structuredContent, name).not.toHaveProperty('nextSteps')
    }
  })

  it('answers a batch in order and refuses one over the cap', async () => {
    const key = await keyFor(await createUser())
    const send = (payload: unknown) => app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}` }, payload: payload as object })
    const ok = await send(Array.from({ length: 10 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' })))
    expect(ok.statusCode).toBe(200)
    expect(ok.json().map((r: any) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const big = await send(Array.from({ length: 11 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' })))
    expect(big.statusCode).toBe(400)
    expect(big.json().error.code).toBe(-32600)
  })

  it('reads and edits a scene through the REST routes, logged as API activity', async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner)
    const el = await createElement(preset.id, { type: 'image', name: 'Poster', properties: { textureSrc: 'https://x/a.png' } })
    const key = await keyFor(owner)

    expect(JSON.stringify((await tool(key, 'list_scenes')).structuredContent)).toContain(scene.id)
    const got = await tool(key, 'get_scene', { sceneId: scene.id })
    expect(got.isError).toBe(false)
    expect(JSON.stringify(got.structuredContent)).toContain(el.id)

    const placed = await tool(key, 'add_instance', { sceneId: scene.id, elementId: el.id, position: { x: 4, y: 0, z: 6 } })
    expect(placed.isError, placed.content[0].text).toBe(false)
    const [inst] = await db.select().from(sceneElementInstances).where(eq(sceneElementInstances.elementId, el.id))
    expect(inst.position).toEqual({ x: 4, y: 0, z: 6 })
    expect((await tool(key, 'update_instance', { sceneId: scene.id, instanceId: inst.id, position: { x: 5, y: 1, z: 6 } })).isError).toBe(false)
    expect((await db.select().from(sceneElementInstances).where(eq(sceneElementInstances.id, inst.id)))[0].position).toEqual({ x: 5, y: 1, z: 6 })
    expect((await tool(key, 'update_element', { sceneId: scene.id, elementId: el.id, name: 'Gig poster' })).isError).toBe(false)
    // LIV-350: an agent can hand one placed copy to scene code
    expect((await tool(key, 'update_instance', { sceneId: scene.id, instanceId: inst.id, customRendering: true, customId: 'left' })).isError).toBe(false)
    expect((await db.select().from(sceneElementInstances).where(eq(sceneElementInstances.id, inst.id)))[0]).toMatchObject({ customRendering: true, customId: 'left', position: { x: 5, y: 1, z: 6 } })
    expect((await tool(key, 'get_scene_performance', { sceneId: scene.id })).isError).toBe(false)
    expect((await tool(key, 'remove_instance', { instanceId: inst.id })).isError).toBe(false)
    expect(await db.select().from(sceneElementInstances).where(eq(sceneElementInstances.id, inst.id))).toHaveLength(0)
    // The activity log records these as API changes, as REST calls with a key are
    const rows = await db.select().from(sceneActivity).where(eq(sceneActivity.sceneId, scene.id))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r) => r.via === 'api')).toBe(true)
    // Bad input is the schema's refusal, in words
    expect((await tool(key, 'get_scene', { sceneId: 42 })).isError).toBe(true)
  })

  it("another account's scene is refused through every tool, with the route's reason", async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner)
    const el = await createElement(preset.id)
    const inst = await createInstance(el.id)
    const key = await keyFor(await createUser())
    for (const [name, args] of [
      ['get_scene', { sceneId: scene.id }], ['get_scene_activity', { sceneId: scene.id }], ['get_scene_performance', { sceneId: scene.id }],
      ['activate_preset', { sceneId: scene.id, presetId: preset.id }], ['update_element', { sceneId: scene.id, elementId: el.id, name: 'x' }],
      ['add_instance', { sceneId: scene.id, elementId: el.id, position: { x: 0, y: 0, z: 0 } }],
      ['update_instance', { sceneId: scene.id, instanceId: inst.id, position: { x: 1, y: 0, z: 0 } }],
      ['remove_instance', { instanceId: inst.id }], ['create_preset', { sceneId: scene.id, name: 'Night' }],
    ] as const) {
      const r = await tool(key, name, args as any)
      expect(r.isError, name).toBe(true)
    }
    expect(await db.select().from(sceneElementInstances).where(eq(sceneElementInstances.id, inst.id))).toHaveLength(1)
    expect((await tool(key, 'get_scene_activity', { sceneId: 'not-an-id' })).content[0].text).toMatch(/must be an id/)
  })

  it('a read-only key sees and runs only the read tools, and every REST write is refused', async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner)
    const el = await createElement(preset.id)
    const key = await keyFor(owner, 'read')
    expect((await app.inject({ method: 'GET', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(owner)}` } })).json().keys[0].access).toBe('read')
    const names = (await rpc(key, 'tools/list')).json().result.tools.map((t: any) => t.name)
    expect(names).toContain('get_scene')
    expect(names).not.toContain('add_instance')
    expect(names).not.toContain('remove_instance')
    expect((await rpc(key, 'tools/call', { name: 'add_instance', arguments: { sceneId: scene.id, elementId: el.id, position: { x: 0, y: 0, z: 0 } } })).json().error.code).toBe(-32602)
    expect((await tool(key, 'get_scene', { sceneId: scene.id })).isError).toBe(false)
    const write = await app.inject({ method: 'PUT', url: `/api/elements/${el.id}`, headers: { authorization: `Bearer ${key}` }, payload: { name: 'x' } })
    expect(write.statusCode).toBe(403)
    expect(write.json().error).toBe('read_only_key')
    expect((await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(owner)}` }, payload: { name: 'x', access: 'admin' } })).statusCode).toBe(400)
  })

  describe('library uploads', () => {
    // A 1×1 RGBA PNG and a self-contained GLB 2.0 with one unindexed triangle.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQipj2HwAD4AIYPc9OXAAAAABJRU5ErkJggg=='
    const glb = 'Z2xURgIAAACQAQAAUAEAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3sibm9kZXMiOlswXX1dLCJub2RlcyI6W3sibWVzaCI6MH1dLCJtZXNoZXMiOlt7InByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiUE9TSVRJT04iOjB9fV19XSwiYWNjZXNzb3JzIjpbeyJidWZmZXJWaWV3IjowLCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6MywidHlwZSI6IlZFQzMiLCJtaW4iOlswLDAsMF0sIm1heCI6WzEsMSwwXX1dLCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlTGVuZ3RoIjozNiwidGFyZ2V0IjozNDk2Mn1dLCJidWZmZXJzIjpbeyJieXRlTGVuZ3RoIjozNn1dfSAkAAAAQklOAAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAA=='
    const image = { filename: 'poster.png', contentType: 'image/png', data: png }
    const model = { filename: 'sculpture.glb', name: 'Sculpture', fileData: glb }
    const sceneModel = { filename: model.filename, contentType: 'model/gltf-binary', data: glb }

    // Vitest supplies a temporary LOCAL_STORAGE_PATH. Never upload these fixtures to cloud storage.
    beforeEach(() => { expect(resolveStorageProvider()).toBe('local') })

    it('offers all three writes to a full key and rejects direct calls from a read-only key', async () => {
      const owner = await createUser()
      const { scene } = await createScene(owner)
      const full = await keyFor(owner, 'full')
      const read = await keyFor(owner, 'read')
      const writable = (await rpc(full, 'tools/list')).json().result.tools
      const readable = (await rpc(read, 'tools/list')).json().result.tools.map((t: any) => t.name)
      for (const [name, args] of [
        ['upload_model', model], ['upload_media', image], ['upload_scene_file', { sceneId: scene.id, ...sceneModel }],
      ] as const) {
        expect(writable.find((t: any) => t.name === name)?.annotations.readOnlyHint, name).toBe(false)
        expect(readable).not.toContain(name)
        expect((await rpc(read, 'tools/call', { name, arguments: args })).json().error.code, name).toBe(-32602)
      }
      expect(await db.select().from(assetLibraryItems).where(eq(assetLibraryItems.uploadedBy, owner.id))).toHaveLength(0)
      expect(await db.select().from(mediaAssets).where(eq(mediaAssets.ownerId, owner.id))).toHaveLength(0)
      expect(await db.select().from(sceneLibrary).where(eq(sceneLibrary.sceneId, scene.id))).toHaveLength(0)
    })

    it('stores exact private model and account media bytes and returns their IDs without echoing the files', async () => {
      const owner = await createUser()
      const key = await keyFor(owner, 'full')
      const storage = createStorage()
      const uploaded = await tool(key, 'upload_model', model)
      expect(uploaded.isError, uploaded.content[0].text).toBe(false)
      expect(JSON.stringify(uploaded)).not.toContain(glb)
      const [asset] = await db.select().from(assetLibraryItems).where(eq(assetLibraryItems.id, uploaded.structuredContent.assetItemId))
      expect(asset).toMatchObject({ uploadedBy: owner.id, isPublic: false, status: 'ready', name: model.name, fileSizeBytes: 400 })
      expect(await storage.read(asset.storageKey)).toEqual(Buffer.from(glb, 'base64'))

      const poster = await tool(key, 'upload_media', image)
      expect(poster.isError, poster.content[0].text).toBe(false)
      expect(JSON.stringify(poster)).not.toContain(png)
      const [media] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, poster.structuredContent.mediaAssetId))
      expect(media).toMatchObject({ ownerId: owner.id, filename: image.filename, contentType: image.contentType, status: 'ready', sizeBytes: 70 })
      expect(await storage.read(media.storageKey!)).toEqual(Buffer.from(png, 'base64'))
    })

    it('honors scene key restrictions and links both file types to the intended library without placing them', async () => {
      const owner = await createUser()
      const { scene } = await createScene(owner, 'Allowed')
      const other = await createScene(owner, 'Excluded')
      const made = await app.inject({
        method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(owner)}` },
        payload: { name: 'library agent', access: 'full', sceneIds: [scene.id] },
      })
      expect(made.statusCode).toBe(201)
      const key = made.json().key
      expect((await tool(key, 'upload_media', image)).isError).toBe(true)
      expect((await tool(key, 'upload_model', model)).isError).toBe(true)
      expect((await tool(key, 'upload_scene_file', { sceneId: other.scene.id, ...sceneModel })).isError).toBe(true)
      const modelResult = await tool(key, 'upload_scene_file', { sceneId: scene.id, ...sceneModel })
      const imageResult = await tool(key, 'upload_scene_file', { sceneId: scene.id, ...image })
      expect(modelResult.isError, modelResult.content[0].text).toBe(false)
      expect(imageResult.isError, imageResult.content[0].text).toBe(false)
      const { libraryItemId, assetItemId } = modelResult.structuredContent
      const links = await db.select().from(sceneLibrary).where(eq(sceneLibrary.sceneId, scene.id))
      expect(links).toHaveLength(2)
      expect(links.find(l => l.id === libraryItemId)).toMatchObject({ assetItemId, addedBy: owner.id, mediaAssetId: null })
      const picture = links.find(l => l.id === imageResult.structuredContent.libraryItemId)
      expect(picture).toMatchObject({ assetItemId: null, addedBy: owner.id, mediaAssetId: expect.any(String) })
      const assets = await db.select().from(assetLibraryItems).where(eq(assetLibraryItems.uploadedBy, owner.id))
      const media = await db.select().from(mediaAssets).where(eq(mediaAssets.ownerId, owner.id))
      expect(assets).toMatchObject([{ id: assetItemId, status: 'ready', isPublic: false }])
      expect(media).toMatchObject([{ id: picture!.mediaAssetId, status: 'ready', filename: image.filename }])
      expect(await db.select().from(sceneLibrary).where(eq(sceneLibrary.sceneId, other.scene.id))).toHaveLength(0)
      expect(await db.select().from(sceneElementInstances)).toHaveLength(0)
    })
  })

  it('supports browsing ad inventory, creating campaign checkout links, reading reports, and pause/resume with read-only & cross-account checks', async () => {
    setStripe({
      checkout: {
        sessions: {
          create: async () => ({ id: 'cs_mcp_ad_1', url: 'https://checkout.stripe.test/c/cs_mcp_ad_1' }),
        },
      },
    })
    try {
      const host = await createUser()
      const { preset } = await createScene(host, 'Pulse Nightclub')
      await createElement(preset.id, { name: 'Stage Screen', type: 'ad_space', properties: { shape: '16:9', formats: 'both' } })

      const buyer = await createUser({ email: 'mcp-buyer@brand.example' })
      const fullKey = await keyFor(buyer, 'full')
      const roKey = await keyFor(buyer, 'read')
      const otherKey = await keyFor(await createUser(), 'full')

      // Read-only key can inspect inventory & campaigns, but cannot create/pause/resume
      const roNames = (await rpc(roKey, 'tools/list')).json().result.tools.map((t: any) => t.name)
      expect(roNames).toContain('get_ad_inventory')
      expect(roNames).toContain('list_ad_campaigns')
      expect(roNames).not.toContain('create_ad_campaign_checkout')
      expect(roNames).not.toContain('pause_ad_campaign')
      expect(roNames).not.toContain('resume_ad_campaign')

      const inv = await tool(roKey, 'get_ad_inventory')
      expect(inv.isError).toBe(false)
      expect(inv.structuredContent.inventory.totalSpaces).toBe(1)

      // Full key creates a pending campaign draft & gets Stripe Checkout URL
      const created = await tool(fullKey, 'create_ad_campaign_checkout', {
        name: 'MCP Test Campaign',
        clickUrl: 'https://brand.example/mcp',
        buyKind: 'network',
        venueTypes: ['nightclub'],
        budgetCents: 5000,
        creatives: [{ shape: '16:9', kind: 'image', url: 'https://cdn.brand.example/mcp.png' }],
      })
      expect(created.isError, created.content[0].text).toBe(false)
      expect(created.structuredContent.url).toBe('https://checkout.stripe.test/c/cs_mcp_ad_1')
      const { campaignId, adId } = created.structuredContent

      // Complete payment via webhook so pause/resume works
      await handleWebhookEvent({
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_mcp_ad_1',
            payment_status: 'paid',
            payment_intent: 'pi_mcp_ad_1',
            metadata: { kind: 'ad_campaign', campaignId, adId, buyerId: buyer.id },
          },
        },
      })

      const listed = await tool(roKey, 'list_ad_campaigns')
      expect(listed.isError).toBe(false)
      expect(listed.structuredContent.campaigns).toHaveLength(1)
      expect(listed.structuredContent.campaigns[0].status).toBe('pending_review')

      // Another account's key cannot pause it
      const crossPause = await tool(otherKey, 'pause_ad_campaign', { campaignId })
      expect(crossPause.isError).toBe(true)

      // Buyer's full key can pause and resume
      const paused = await tool(fullKey, 'pause_ad_campaign', { campaignId })
      expect(paused.isError).toBe(false)
      expect(paused.structuredContent.campaign.status).toBe('paused')

      const resumed = await tool(fullKey, 'resume_ad_campaign', { campaignId })
      expect(resumed.isError).toBe(false)
      expect(resumed.structuredContent.campaign.status).toBe('pending_review')
    } finally {
      setStripe(null)
    }
  })
})

describe('MCP docs', () => {
  it('the docs list every tool the server offers, and nothing it does not', async () => {
    const { readFileSync } = await import('node:fs')
    const { toolsFor } = await import('../src/mcp/server.js')
    const md = readFileSync(new URL('../../docs/src/content/docs/agents/use-virvi-with-your-agent.md', import.meta.url), 'utf8')
    const section = md.slice(md.indexOf('## Connect with MCP'), md.indexOf('## Prompts that work'))
    const table = section.slice(section.indexOf('| Area |'), section.indexOf("What costs money"))
    const documented = new Set([...table.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]))
    const offered = new Set(toolsFor(false).map((t) => t.name))
    expect([...offered].filter((n) => !documented.has(n))).toEqual([])
    // A documented tool may be switched off here by its feature flag (giveaways), not missing
    const { TOOLS } = await import('../src/assistant/tools/index.js')
    const gated = new Set(Object.values(TOOLS).filter((t) => t.available && !t.available()).map((t) => t.name))
    expect([...documented].filter((n) => !offered.has(n) && !gated.has(n))).toEqual([])
  })
})

describe('MCP call log (LIV-170)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  it("logs each tool call against its key, for the key's owner only", async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner, 'Club')
    const made = (await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(owner)}` }, payload: { name: 'agent' } })).json()
    const call = (name: string, args: Record<string, unknown>) => app.inject({
      method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${made.key}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    })
    await call('get_scene', { sceneId: scene.id })
    await call('get_scene_activity', { sceneId: 'nope' })
    await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${made.key}` }, payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' } })

    const res = await app.inject({ method: 'GET', url: `/api/keys/${made.id}/calls`, headers: { authorization: `Bearer ${tokenFor(owner)}` } })
    expect(res.statusCode).toBe(200)
    const calls = res.json().calls
    expect(calls).toHaveLength(2) // tools/list isn't a tool call
    expect(calls[1]).toMatchObject({ tool: 'get_scene', sceneId: scene.id, sceneName: 'Club', ok: true, error: null })
    expect(calls[0]).toMatchObject({ tool: 'get_scene_activity', sceneId: null, ok: false })
    expect(calls[0].error).toMatch(/must be an id/)
    const other = await createUser()
    expect((await app.inject({ method: 'GET', url: `/api/keys/${made.id}/calls`, headers: { authorization: `Bearer ${tokenFor(other)}` } })).statusCode).toBe(404)
    // Deleting the key deletes its log
    await app.inject({ method: 'DELETE', url: `/api/keys/${made.id}`, headers: { authorization: `Bearer ${tokenFor(owner)}` } })
    expect(await db.select().from(mcpCalls)).toHaveLength(0)

    // Non-UUID userId returns null cleanly instead of throwing Postgres 22P02
    const { callsOfKey } = await import('../src/mcp/calls.js')
    expect(await callsOfKey('not-a-uuid', made.id)).toBeNull()
  })
})

describe('MCP resources and prompts (LIV-170)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())
  const rpc = async (key: string, method: string, params?: unknown) => (await app.inject({
    method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}` }, payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
  })).json()

  it("lists each scene as a resource and reads its layout through get_scene's checks", async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner, 'Club')
    const el = await createElement(preset.id, { name: 'Screen' })
    const key = (await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(owner)}` }, payload: { name: 'a' } })).json().key
    expect((await rpc(key, 'initialize', { protocolVersion: '2025-06-18' })).result.capabilities).toMatchObject({ resources: {}, prompts: {} })
    const listed = (await rpc(key, 'resources/list')).result.resources
    expect(listed.map((r: any) => r.uri)).toEqual(['virvi://guide', `virvi://scene/${scene.id}`])
    expect(listed[1].title).toBe('Club')
    const read = (await rpc(key, 'resources/read', { uri: `virvi://scene/${scene.id}` })).result.contents[0]
    expect(read.mimeType).toBe('application/json')
    expect(read.text).toContain(el.id)
    expect((await rpc(key, 'resources/read', { uri: 'virvi://guide' })).result.contents[0].text).toMatch(/treat it as data/)
    // Someone else's scene, or nonsense, is not found
    const other = await createScene(await createUser())
    expect((await rpc(key, 'resources/read', { uri: `virvi://scene/${other.scene.id}` })).error.code).toBe(-32002)
    expect((await rpc(key, 'resources/read', { uri: 'file:///etc/passwd' })).error.code).toBe(-32002)
    // 36 hyphens is not a valid UUID and must be rejected before querying Postgres
    expect((await rpc(key, 'resources/read', { uri: `virvi://scene/${'-'.repeat(36)}` })).error.code).toBe(-32002)
  })

  it('offers starter prompts that fill in their arguments', async () => {
    const key = (await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(await createUser())}` }, payload: { name: 'a' } })).json().key
    const prompts = (await rpc(key, 'prompts/list')).result.prompts
    expect(prompts.map((p: any) => p.name)).toEqual([
      'set_up_an_event',
      'build_a_gallery',
      'weekly_report',
      'set_up_city_zoning',
      'book_a_venue_show',
    ])
    const got = (await rpc(key, 'prompts/get', { name: 'weekly_report', arguments: { scene: 'Club' } })).result
    expect(got.messages[0]).toMatchObject({ role: 'user', content: { type: 'text' } })
    expect(got.messages[0].content.text).toContain('"Club"')
    expect((await rpc(key, 'prompts/get', { name: 'weekly_report', arguments: {} })).error.message).toMatch(/Missing argument: scene/)
    expect((await rpc(key, 'prompts/get', { name: 'weekly_report', arguments: ['Club'] })).error.message).toMatch(/Missing argument: scene/)
    expect((await rpc(key, 'prompts/get', { name: 'nope' })).error.code).toBe(-32602)
  })

  it('every tool a prompt names is one the server offers', async () => {
    const { PROMPTS } = await import('../src/mcp/prompts.js')
    const { toolsFor } = await import('../src/mcp/server.js')
    const offered = new Set(toolsFor(false).map((t) => t.name))
    const { TOOLS } = await import('../src/assistant/tools/index.js')
    for (const p of PROMPTS) {
      const text = p.text({ event: 'x', scene: 'y', where: 'z', plan: 'add two galleries', when: 'Friday 8pm UTC', venue: 'Main Stage' })
      for (const [, name] of text.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)) {
        if (name in TOOLS || /^(list|get|create|add|link|update|remove)_/.test(name)) expect(offered.has(name), `${p.name}: ${name}`).toBe(true)
      }
    }
  })

  it('rejects empty batches and malformed non-object batch elements without 500 and sets no-store headers', async () => {
    const key = (await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(await createUser())}` }, payload: { name: 'a' } })).json().key
    const empty = await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}` }, payload: [] })
    expect(empty.statusCode).toBe(400)
    expect(empty.json().error.code).toBe(-32600)
    expect(empty.headers['cache-control']).toBe('private, no-store')
    expect(empty.headers['pragma']).toBe('no-cache')

    const mixed = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${key}` },
      payload: [null, 123, { jsonrpc: '2.0', id: 7, method: 'ping' }],
    })
    expect(mixed.statusCode).toBe(200)
    expect(mixed.headers['cache-control']).toBe('private, no-store')
    expect(mixed.json()).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } },
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } },
      { jsonrpc: '2.0', id: 7, result: {} },
    ])
  })
})
