import { describe, expect, it } from 'vitest'
import {
  buildAccessibleAltText,
  buildCreatorFilename,
  buildCreatorMetadata,
  CREATOR_PRESETS,
  DCL_POSTER_MAX_BYTES,
  formatEventDateLine,
  getPreset,
  prefillFromEvent,
  prefillFromScene,
  type CreatorSpec,
} from './studio-creator'

const BASE_SPEC: CreatorSpec = {
  presetId: 'event_flyer',
  sizeId: 'square',
  styleId: 'neon_club',
  layoutId: 'spotlight',
  eyebrow: 'LIVE EVENT',
  title: 'Midnight Synth Showcase',
  subtitle: 'Live DJs and BEAT drops',
  dateLine: 'Fri, Dec 11, 8:00 PM EST',
  locationLine: 'Decentraland · Pulse Club',
  hostLine: 'Hosted by Nova',
  accentColor: '#22d3ee',
  fontChoice: 'sans',
  aiGenerated: true,
  aiPrompt: 'Neon synthwave club stage',
  aiModel: 'virvi-creator-typesetter-v1',
  eventId: '11111111-1111-4111-8111-111111111111',
  sceneId: '22222222-2222-4222-8222-222222222222',
}

describe('LIV-255: Studio Creator presets, event/scene prefill, Decentraland limits, and provenance', () => {
  it('defines all 7 presets with exact target dimensions and Decentraland <= 500 KB poster caps', () => {
    expect(CREATOR_PRESETS.map((p) => p.id)).toEqual([
      'event_flyer',
      'dcl_poster',
      'whats_on_card',
      'scene_thumbnail',
      'beat_artwork',
      'screen_slate',
      'billboard_ad',
    ])

    const flyer = getPreset('event_flyer')
    expect(flyer.sizes.map((s) => `${s.width}x${s.height}`)).toEqual(['1080x1080', '1080x1350', '1080x1920'])

    const dclPoster = getPreset('dcl_poster')
    expect(dclPoster.sizes).toHaveLength(2)
    expect(dclPoster.sizes.every((s) => s.maxBytes === DCL_POSTER_MAX_BYTES)).toBe(true)
    expect(dclPoster.sizes[1]).toMatchObject({ width: 716, height: 1814 })

    const shareCard = getPreset('whats_on_card')
    expect(shareCard.sizes[0]).toMatchObject({ width: 1200, height: 630 })
  })

  it('auto-fills event and scene details with timezone-aware dates', () => {
    const dateEst = formatEventDateLine('2026-12-12T01:00:00Z', 'America/New_York')
    expect(dateEst).toContain('Dec 11')
    expect(dateEst).toContain('8:00')

    const evFill = prefillFromEvent(
      {
        id: 'ev-1',
        name: 'Winter Gala',
        description: 'Live orchestra in the plaza',
        eventStart: '2026-12-12T01:00:00Z',
        sceneName: 'Mega City',
        platform: 'decentraland',
        hostName: 'Aria',
      },
      'America/New_York',
    )
    expect(evFill.title).toBe('Winter Gala')
    expect(evFill.locationLine).toBe('Decentraland · Mega City')
    expect(evFill.hostLine).toBe('Hosted by Aria')
    expect(evFill.dateLine).toContain('Dec 11')

    const scFill = prefillFromScene({ id: 'sc-1', name: 'Sky Loft', platform: 'hyperfy', world: 'skyloft.world' }, 'Kai')
    expect(scFill.title).toBe('Sky Loft')
    expect(scFill.locationLine).toBe('Hyperfy · skyloft.world')
    expect(scFill.eyebrow).toBe('HYPERFY SCENE')
  })

  it('produces accessible alt text, AI provenance metadata, and clean filenames', () => {
    const alt = buildAccessibleAltText(BASE_SPEC)
    expect(alt).toContain('Midnight Synth Showcase')
    expect(alt).toContain('Decentraland · Pulse Club')
    expect(alt).toContain('Hosted by Nova')

    const meta = buildCreatorMetadata(BASE_SPEC)
    expect(meta).toMatchObject({
      source: 'studio-creator',
      preset: 'event_flyer',
      sizeId: 'square',
      style: 'neon_club',
      aiGenerated: true,
      prompt: 'Neon synthwave club stage',
      model: 'virvi-creator-typesetter-v1',
      width: 1080,
      height: 1080,
    })
    expect(meta.altText).toBe(alt)
    expect(buildCreatorFilename(BASE_SPEC)).toBe('midnight-synth-showcase-event_flyer-square.png')
  })
})
