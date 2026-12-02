import { describe, expect, it } from 'vitest'
import {
  AD_SPACE_MIN_VISITORS,
  adSpacePromptDismissKey,
  adSpaceSetupHref,
  eventCreateHref,
  newSpaceHref,
  parseEventCreatePrefill,
  parseNewSpacePrefill,
  sceneTabFromParam,
  shouldShowAdSpacePrompt,
  studioNextSteps,
} from './conversion-bridges'

describe('studioNextSteps', () => {
  it('returns nothing when no finalized revision is ready or in support view', () => {
    expect(studioNextSteps({ kind: 'scene', sceneShape: 'building', designName: 'Gallery', readyCount: 0 })).toEqual([])
    expect(studioNextSteps({ kind: 'wearable', designName: 'Jacket', readyCount: 1, support: true })).toEqual([])
  })

  it('offers Space wizard + Library + Virvi City for finalized buildings and decor', () => {
    const building = studioNextSteps({ kind: 'scene', sceneShape: 'building', designName: 'Neon Gallery', readyCount: 1 })
    expect(building.map((s) => s.id)).toEqual(['place-in-space', 'virvi-city'])
    expect(building[0].title).toContain('build')
    expect(building[0].ctaHref).toBe('/scenes/new?name=Neon+Gallery')
    expect(building[0].secondaryHref).toBe('/library?tab=mine&type=model')
    expect(building[1].ctaHref).toBe('/virvi-cities?showcase=Neon+Gallery')

    const decor = studioNextSteps({ kind: 'scene', sceneShape: 'decor', designName: 'Lounge Chair', readyCount: 2 })
    expect(decor[0].title).toContain('decor piece')
  })

  it('offers pre-filled Release Event + Wearable Drop for finalized wearables', () => {
    const steps = studioNextSteps({ kind: 'wearable', designName: 'Cyber Visor', readyCount: 1 })
    expect(steps.map((s) => s.id)).toEqual(['release-event', 'wearable-drop'])
    expect(steps[0].ctaHref).toContain('/events?')
    const parsed = parseEventCreatePrefill(new URLSearchParams(steps[0].ctaHref.split('?')[1]))
    expect(parsed).toEqual({
      open: true,
      name: 'Cyber Visor Release Party',
      description: expect.stringContaining('Cyber Visor'),
    })
    expect(steps[1].ctaHref).toBe('/drops')
  })

  it('offers pre-filled Showcase Event + Virvi City for finalized emotes', () => {
    const steps = studioNextSteps({ kind: 'emote', designName: 'Moonwalk', readyCount: 1 })
    expect(steps.map((s) => s.id)).toEqual(['showcase-event', 'virvi-city'])
    const parsed = parseEventCreatePrefill(new URLSearchParams(steps[0].ctaHref.split('?')[1]))
    expect(parsed?.name).toBe('Moonwalk Showcase')
    expect(steps[1].ctaHref).toBe('/virvi-cities?showcase=Moonwalk')
  })
})

describe('URL prefill helpers', () => {
  it('round-trips event create params and ignores unrelated URLs', () => {
    expect(parseEventCreatePrefill(new URLSearchParams(''))).toBeNull()
    expect(parseEventCreatePrefill(new URLSearchParams('tab=discover'))).toBeNull()
    const href = eventCreateHref({ name: '  Launch Night  ', description: '  Live DJ + drops  ' })
    const parsed = parseEventCreatePrefill(new URLSearchParams(href.split('?')[1]))
    expect(parsed).toEqual({ open: true, name: 'Launch Night', description: 'Live DJ + drops' })
  })

  it('round-trips new space name prefill', () => {
    expect(newSpaceHref('')).toBe('/scenes/new')
    const href = newSpaceHref('  Rooftop Club  ')
    expect(href).toBe('/scenes/new?name=Rooftop+Club')
    expect(parseNewSpacePrefill(href.split('?')[1])).toBe('Rooftop Club')
  })

  it('validates scene tab query params', () => {
    const tabs = ['video', 'ad_space', 'settings'] as const
    expect(sceneTabFromParam('ad_space', tabs, 'video')).toBe('ad_space')
    expect(sceneTabFromParam('unknown', tabs, 'video')).toBe('video')
    expect(sceneTabFromParam(null, tabs, 'video')).toBe('video')
  })
})

describe('shouldShowAdSpacePrompt', () => {
  const base = {
    virviSceneId: 'scene-123',
    canManage: true,
    ended: false,
    uniqueVisitors: AD_SPACE_MIN_VISITORS,
    hasAdSpaces: false,
    layoutKnown: true,
    dismissed: false,
  }

  it('returns true once a manageable live scene hits the visitor threshold without ad spaces', () => {
    expect(shouldShowAdSpacePrompt(base)).toBe(true)
    expect(adSpaceSetupHref('scene-123')).toBe('/scenes?id=scene-123&tab=ad_space')
    expect(adSpacePromptDismissKey('scene-123')).toBe('virvi.analytics.adPrompt.dismissed.scene-123')
  })

  it('stays hidden when any guard fails', () => {
    expect(shouldShowAdSpacePrompt({ ...base, virviSceneId: null })).toBe(false)
    expect(shouldShowAdSpacePrompt({ ...base, canManage: false })).toBe(false)
    expect(shouldShowAdSpacePrompt({ ...base, ended: true })).toBe(false)
    expect(shouldShowAdSpacePrompt({ ...base, layoutKnown: false })).toBe(false)
    expect(shouldShowAdSpacePrompt({ ...base, hasAdSpaces: true })).toBe(false)
    expect(shouldShowAdSpacePrompt({ ...base, dismissed: true })).toBe(false)
    expect(shouldShowAdSpacePrompt({ ...base, uniqueVisitors: AD_SPACE_MIN_VISITORS - 1 })).toBe(false)
    expect(shouldShowAdSpacePrompt({ ...base, uniqueVisitors: null })).toBe(false)
  })
})
