import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { OWN_TOOLS, ToolError, type Call } from '../src/mcp/tools.js'
import { PROMPTS } from '../src/mcp/prompts.js'

const SCENE_ID = '11111111-1111-4111-8111-111111111111'
const VENUE_ID = '22222222-2222-4222-8222-222222222222'
const BOOKING_ID = '33333333-3333-4333-8333-333333333333'
const GRANT_ID = '44444444-4444-4444-8444-444444444444'
const BUILDING_ID = '55555555-5555-4555-8555-555555555555'
const LEASE_ID = '66666666-6666-4666-8666-666666666666'
const ARCHIVE_ID = '77777777-7777-4777-8777-777777777777'
const FOLDER_ID = '88888888-8888-4888-8888-888888888888'
const ELEMENT_ID = '99999999-9999-4999-8999-999999999999'
const INSTANCE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SESSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SERIES_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

function toolNamed(name: string) {
  const t = OWN_TOOLS.find((x) => x.name === name)
  if (!t) throw new Error(`Missing OWN_TOOL: ${name}`)
  return t
}

describe('MCP expanded tools (venues, city zoning, layout, folders, open mic)', () => {
  it('has unique tool names and no collisions with assistant tools', async () => {
    const ownNames = OWN_TOOLS.map((t) => t.name)
    expect(new Set(ownNames).size).toBe(ownNames.length)
    const { toolsFor } = await import('../src/mcp/server.js')
    const all = toolsFor(false)
    expect(new Set(all.map((t) => t.name)).size).toBe(all.length)
    const ro = toolsFor(true)
    expect(ro.every((t) => t.annotations.readOnlyHint === true)).toBe(true)
    expect(ro.map((t) => t.name)).toContain('list_public_venues')
    expect(ro.map((t) => t.name)).toContain('list_scene_city_buildings')
    expect(ro.map((t) => t.name)).toContain('list_library_folders')
    expect(ro.map((t) => t.name)).toContain('list_scene_open_mic')
    expect(ro.map((t) => t.name)).not.toContain('book_venue')
    expect(ro.map((t) => t.name)).not.toContain('create_city_building')
    expect(ro.map((t) => t.name)).not.toContain('update_city_building')
  })

  it('keeps use-virvi-with-your-agent.md table and starter prompts 100% in sync with offered tools', async () => {
    const { toolsFor } = await import('../src/mcp/server.js')
    const { TOOLS } = await import('../src/assistant/tools/index.js')
    const md = readFileSync(new URL('../../docs/src/content/docs/agents/use-virvi-with-your-agent.md', import.meta.url), 'utf8')
    const section = md.slice(md.indexOf('## Connect with MCP'), md.indexOf('## Prompts that work'))
    const table = section.slice(section.indexOf('| Area |'), section.indexOf('What costs money'))
    const documented = new Set([...table.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]))
    const offered = new Set(toolsFor(false).map((t) => t.name))
    expect([...offered].filter((n) => !documented.has(n))).toEqual([])
    const gated = new Set(Object.values(TOOLS).filter((t) => t.available && !t.available()).map((t) => t.name))
    expect([...documented].filter((n) => !offered.has(n) && !gated.has(n))).toEqual([])

    for (const p of PROMPTS) {
      const text = p.text({ event: 'x', scene: 'y', where: 'z', plan: 'zoning', when: 'Friday', venue: 'Club' })
      for (const [, name] of text.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)) {
        if (name in TOOLS || /^(list|get|create|add|link|update|remove|book|cancel|delete|lease|renew|release|restore|duplicate|shift|move|batch|control|revoke)_/.test(name)) {
          expect(offered.has(name), `${p.name}: ${name}`).toBe(true)
        }
      }
    }
  })

  it('dispatches venue setup, availability, booking, cancellation, and crew grants accurately', async () => {
    const mockCall = vi.fn<Call>(async () => ({ status: 200, body: { ok: true } }))

    await toolNamed('list_public_venues').run({}, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('GET', '/api/public/venues')

    await toolNamed('get_venue_availability').run({ venueId: VENUE_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('GET', `/api/public/venues/${VENUE_ID}/availability`)

    await toolNamed('get_scene_venue').run({ sceneId: SCENE_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('GET', `/api/scenes/${SCENE_ID}/venue`)

    await toolNamed('create_venue').run(
      { sceneId: SCENE_ID, name: 'Main Stage', slug: 'main-stage', timezone: 'UTC', isListed: true },
      mockCall,
    )
    expect(mockCall).toHaveBeenLastCalledWith('POST', '/api/venues', {
      sceneId: SCENE_ID,
      name: 'Main Stage',
      slug: 'main-stage',
      timezone: 'UTC',
      isListed: true,
    })

    await toolNamed('update_venue').run({ venueId: VENUE_ID, isListed: false }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('PATCH', `/api/venues/${VENUE_ID}`, { isListed: false })

    await toolNamed('book_venue').run(
      { venueId: VENUE_ID, title: 'DJ Set', startsAt: '2027-01-01T20:00:00Z', endsAt: '2027-01-01T22:00:00Z' },
      mockCall,
    )
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/venues/${VENUE_ID}/book`, {
      title: 'DJ Set',
      startsAt: '2027-01-01T20:00:00Z',
      endsAt: '2027-01-01T22:00:00Z',
    })

    await toolNamed('add_booking_grant').run(
      { bookingId: BOOKING_ID, walletAddress: '0x1234567890abcdef1234567890abcdef12345678', role: 'vj' },
      mockCall,
    )
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/venues/bookings/${BOOKING_ID}/grants`, {
      walletAddress: '0x1234567890abcdef1234567890abcdef12345678',
      role: 'vj',
    })

    await toolNamed('revoke_booking_grant').run({ grantId: GRANT_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('DELETE', `/api/venues/grants/${GRANT_ID}`)

    await toolNamed('cancel_venue_booking').run({ bookingId: BOOKING_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/venues/bookings/${BOOKING_ID}/cancel`, {})
  })

  it('dispatches city building creation, 3D zoning updates, leases, and archives accurately', async () => {
    const mockCall = vi.fn<Call>(async (_m, url) =>
      url.endsWith('/lease')
        ? { status: 201, body: { mode: 'checkout', checkoutUrl: 'https://checkout.stripe.test/city' } }
        : { status: 200, body: { ok: true } },
    )

    await toolNamed('list_city_buildings').run({ zone: 'gallery', sceneId: SCENE_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('GET', `/api/city/buildings?zone=gallery&sceneId=${SCENE_ID}`)

    await toolNamed('list_scene_city_buildings').run({ sceneId: SCENE_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('GET', `/api/scenes/${SCENE_ID}/city-buildings`)

    await toolNamed('create_city_building').run(
      {
        sceneId: SCENE_ID,
        name: 'North Gallery',
        zone: 'gallery',
        area: { minX: 4, maxX: 20, minZ: 4, maxZ: 20, minY: 0, maxY: 12 },
        zoneRules: { allowAudio: false, maxItems: 60 },
        monthlyPriceCents: 0,
      },
      mockCall,
    )
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/scenes/${SCENE_ID}/city-buildings`, {
      name: 'North Gallery',
      zone: 'gallery',
      area: { minX: 4, maxX: 20, minZ: 4, maxZ: 20, minY: 0, maxY: 12 },
      zoneRules: { allowAudio: false, maxItems: 60 },
      monthlyPriceCents: 0,
    })

    await toolNamed('update_city_building').run(
      { buildingId: BUILDING_ID, area: { minX: 4, maxX: 24, minZ: 4, maxZ: 24, minY: 0, maxY: 16 } },
      mockCall,
    )
    expect(mockCall).toHaveBeenLastCalledWith('PATCH', `/api/city/buildings/${BUILDING_ID}`, {
      area: { minX: 4, maxX: 24, minZ: 4, maxZ: 24, minY: 0, maxY: 16 },
    })

    const leaseRes = (await toolNamed('lease_city_building').run({ buildingId: BUILDING_ID }, mockCall)) as Record<string, unknown>
    expect(leaseRes.checkoutUrl).toBe('https://checkout.stripe.test/city')
    expect(leaseRes.nextStep).toContain('checkoutUrl')

    await toolNamed('restore_city_archive').run({ leaseId: LEASE_ID, archiveId: ARCHIVE_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/city/leases/${LEASE_ID}/restore-archive/${ARCHIVE_ID}`, {})

    await toolNamed('release_city_lease').run({ leaseId: LEASE_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/city/leases/${LEASE_ID}/release`, {})
  })

  it('dispatches layout duplication, shift, media folders, batch scene models, and open mic tools', async () => {
    const mockCall = vi.fn<Call>(async () => ({ status: 200, body: { ok: true } }))

    await toolNamed('duplicate_element').run({ elementId: ELEMENT_ID, mode: 'instance', offset: { x: 2, y: 0, z: 0 } }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/elements/${ELEMENT_ID}/duplicate`, {
      mode: 'instance',
      offset: { x: 2, y: 0, z: 0 },
    })

    await toolNamed('duplicate_instance').run({ instanceId: INSTANCE_ID, position: { x: 8, y: 1, z: 8 } }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/instances/${INSTANCE_ID}/duplicate`, {
      position: { x: 8, y: 1, z: 8 },
    })

    await toolNamed('shift_scene_layout').run({ sceneId: SCENE_ID, dx: 16, dz: -16 }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/scenes/${SCENE_ID}/shift-layout`, { dx: 16, dz: -16 })

    await toolNamed('create_library_folder').run({ name: 'Lighting', parentId: FOLDER_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', '/api/library/folders', { name: 'Lighting', parentId: FOLDER_ID })

    await toolNamed('move_library_items').run({ folderId: FOLDER_ID, mediaIds: [ELEMENT_ID] }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', '/api/library/folders/move', { folderId: FOLDER_ID, mediaIds: [ELEMENT_ID] })

    await toolNamed('batch_link_scene_models').run({ sceneId: SCENE_ID, assetItemIds: [ELEMENT_ID] }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/scenes/${SCENE_ID}/library/batch`, { assetItemIds: [ELEMENT_ID] })

    await toolNamed('create_open_mic_series').run({ sceneId: SCENE_ID, title: 'Friday Open Mic', startsAt: '2027-01-01T20:00:00Z' }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/scenes/${SCENE_ID}/open-mic/series`, {
      title: 'Friday Open Mic',
      startsAt: '2027-01-01T20:00:00Z',
    })

    await toolNamed('control_open_mic_timer').run({ sessionId: SESSION_ID, action: 'extend', minutes: 3 }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('POST', `/api/open-mic/sessions/${SESSION_ID}/timer`, { action: 'extend', minutes: 3 })

    await toolNamed('delete_open_mic_series').run({ seriesId: SERIES_ID }, mockCall)
    expect(mockCall).toHaveBeenLastCalledWith('DELETE', `/api/open-mic/series/${SERIES_ID}`)

    // Invalid UUIDs fail cleanly with ToolError before hitting REST routes
    expect(() => toolNamed('update_city_building').run({ buildingId: 'not-a-uuid' }, mockCall)).toThrow(ToolError)
  })
})
