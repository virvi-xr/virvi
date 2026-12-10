import { describe, it, expect } from 'vitest'
import type { RemoteSceneRow } from '@virvixr/shared'
import { decideHud, parcelOf, standingIn } from '../src/hud/wearable-handoff.js'

function row(overrides: Partial<RemoteSceneRow> = {}): RemoteSceneRow {
  return {
    sceneId: 'scene-1',
    name: 'Test Club',
    role: 'host',
    parcels: ['10,20', '10,21'],
    baseParcel: '10,20',
    world: null,
    visitorsNow: 1,
    todayVisitors: 5,
    todayPeak: 3,
    streamLive: false,
    activePreset: { id: 'p1', name: 'Default' },
    hudActive: false,
    lastPanel: null,
    ...overrides,
  }
}

describe('Smart wearable hand-off logic (LIV-192)', () => {
  it('converts global Decentraland coordinates into parcel strings', () => {
    expect(parcelOf(-0.1, 15.9)).toBe('-1,0')
    expect(parcelOf(16, -16)).toBe('1,-1')
    expect(parcelOf(0, 0)).toBe('0,0')
    expect(parcelOf(160.5, 320.2)).toBe('10,20')
  })

  it('matches Genesis City parcels and World realms accurately', () => {
    const gcScene = row({ sceneId: 'gc', parcels: ['10,20'], world: null })
    const worldScene = row({ sceneId: 'w1', parcels: ['0,0'], world: 'MyClub.dcl.eth' })
    const unplaced = row({ sceneId: 'u1', parcels: [], world: null })
    const rows = [gcScene, worldScene, unplaced]

    expect(standingIn(rows, { parcel: '10,20', realm: { isWorld: false, worldName: null } })?.sceneId).toBe('gc')
    expect(standingIn(rows, { parcel: '10,20', realm: { isWorld: true, worldName: 'other.dcl.eth' } })).toBeNull()
    expect(standingIn(rows, { parcel: '0,0', realm: { isWorld: true, worldName: 'myclub.dcl.eth' } })?.sceneId).toBe('w1')
    expect(standingIn(rows, { parcel: '99,99', realm: { isWorld: false, worldName: null } })).toBeNull()
  })

  it('implements zero-gap hand-off and viewer restrictions', () => {
    const gcWhere = { parcel: '10,20', realm: { isWorld: false, worldName: null } }
    const outside = { parcel: '0,0', realm: { isWorld: false, worldName: null } }

    // Walk into scene before scene HUD connects: wearable HUD stays open (no gap)
    expect(decideHud([row({ sceneId: 's1', hudActive: false })], gcWhere, 's1')).toEqual({
      showHud: true,
      sceneId: 's1',
      reason: 'no-hud-here',
    })

    // Next poll: scene HUD connected -> wearable hides its HUD cleanly
    expect(decideHud([row({ sceneId: 's1', hudActive: true })], gcWhere, 's1')).toEqual({
      showHud: false,
      sceneId: null,
      reason: 'in-scene-hud',
    })

    // Outside with picked scene -> wearable HUD opens for picked scene
    expect(decideHud([row({ sceneId: 's1', hudActive: false })], outside, 's1')).toEqual({
      showHud: true,
      sceneId: 's1',
      reason: 'outside',
    })

    // Outside with no pick -> My Scenes panel only
    expect(decideHud([row({ sceneId: 's1' })], outside, null)).toEqual({
      showHud: false,
      sceneId: null,
      reason: 'none',
    })

    // Viewer role never gets edit HUD (inside or outside)
    expect(decideHud([row({ sceneId: 'v1', role: 'viewer' })], outside, 'v1')).toEqual({
      showHud: false,
      sceneId: null,
      reason: 'viewer',
    })
    expect(decideHud([row({ sceneId: 'v1', role: 'viewer', hudActive: false })], gcWhere, 'v1')).toEqual({
      showHud: false,
      sceneId: null,
      reason: 'viewer',
    })
  })
})
