import { describe, expect, it } from 'vitest'
import { formatEventSubmissionCopy, submitTargetsForEvent } from './submit-elsewhere'

describe('Submit on another platform hand-off (LIV-90)', () => {
  it('prioritizes non-Decentraland event locations first and deduplicates curated targets', () => {
    const targets = submitTargetsForEvent(
      [
        { platformSlug: 'decentraland', platformName: 'Decentraland', joinUrl: 'https://decentraland.org/play/?position=0,0' },
        { platformSlug: 'vrchat', platformName: 'VRChat', joinUrl: 'https://vrchat.com/home/world/wrld_1' },
        { platformSlug: 'hyperfy', platformName: 'Hyperfy', joinUrl: 'https://play.hyperfy.io/club' },
      ],
      [{ slug: 'hyperfy', name: 'Hyperfy', homepageUrl: 'https://hyperfy.io' }],
    )
    expect(targets.some((t) => t.slug === 'decentraland')).toBe(false)
    expect(targets[0].slug).toBe('vrchat')
    expect(targets[1]).toMatchObject({ slug: 'hyperfy', name: 'Hyperfy', submitUrl: 'https://hyperfy.io' })
    expect(targets.filter((t) => t.slug === 'vrchat')).toHaveLength(1)
    expect(targets.some((t) => t.slug === 'second-life')).toBe(true)
  })

  it('formats copy-ready event details including timezone, UTC, duration, location and cover image', () => {
    const text = formatEventSubmissionCopy(
      {
        name: 'Midnight Groove',
        description: 'Live DJ set across worlds.',
        startTime: '2026-12-10T20:00:00Z',
        endTime: '2026-12-10T22:30:00Z',
        timezone: 'America/New_York',
        imageUrl: 'https://cdn.virvi.io/events/cover.png',
      },
      {
        label: 'Club Neon',
        joinUrl: 'https://maps.secondlife.com/secondlife/Neon/128/128/25',
        platformName: 'Second Life',
      },
      'en-US',
    )
    expect(text).toContain('Title: Midnight Groove')
    expect(text).toContain('(America/New_York) · 2 h 30 min')
    expect(text).toContain('UTC: Thu, Dec 10, 2026, 20:00 UTC')
    expect(text).toContain('Location: Club Neon — https://maps.secondlife.com/secondlife/Neon/128/128/25')
    expect(text).toContain('Cover image: https://cdn.virvi.io/events/cover.png')
    expect(text).toContain('Live DJ set across worlds.')
  })
})
