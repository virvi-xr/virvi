import { describe, expect, it } from 'vitest'
import { navActive, pillarTabsFor } from './nav'

describe('navActive', () => {
  it('highlights Design Studio on /studio routes only', () => {
    for (const p of ['/studio', '/studio/', '/studio/abc/']) expect(navActive(p, '/studio')).toBe(true)
    expect(navActive('/scenes', '/studio')).toBe(false)
    expect(navActive('/studio', '/scenes')).toBe(false)
  })
  it('highlights Spaces on scenes, sync, deploy, publish, import, spaces and ar-apps', () => {
    for (const p of ['/scenes', '/scenes/', '/scenes/new', '/spaces', '/sync', '/sync/', '/deploy', '/publish', '/import', '/ar-apps']) {
      expect(navActive(p, '/scenes'), p).toBe(true)
    }
    expect(navActive('/ar-apps', '/ar')).toBe(false)
  })
  it('highlights Events on events, command-center and streaming', () => {
    for (const p of ['/events', '/events/', '/command-center', '/streaming']) expect(navActive(p, '/events'), p).toBe(true)
    expect(navActive('/command-center', '/scenes')).toBe(false)
  })
  it('highlights Rewards on drops, rewards, giveaways and beats', () => {
    for (const p of ['/rewards', '/drops', '/giveaways', '/beats', '/beats/abc']) expect(navActive(p, '/rewards'), p).toBe(true)
    expect(navActive('/demo/drops', '/demo/drops')).toBe(true)
  })
  it('highlights Library on library, media and assets', () => {
    for (const p of ['/library', '/media', '/assets']) expect(navActive(p, '/library'), p).toBe(true)
    expect(navActive('/drops', '/library')).toBe(false)
  })
})

describe('pillarTabsFor', () => {
  it('returns sub-tabs on top-level pillar pages and hides them on detail/editor sub-routes', () => {
    expect(pillarTabsFor('/scenes')?.tabs.map((t) => t.href)).toEqual(['/scenes', '/sync', '/import', '/ar-apps'])
    expect(pillarTabsFor('/sync/')?.label).toBe('Spaces')
    expect(pillarTabsFor('/scenes/new')).toBeNull()
    expect(pillarTabsFor('/scenes/abc-123')).toBeNull()

    expect(pillarTabsFor('/events')?.tabs.map((t) => t.href)).toEqual(['/events', '/events?tab=discover', '/command-center', '/streaming'])
    expect(pillarTabsFor('/command-center')?.label).toBe('Events')
    expect(pillarTabsFor('/streaming')?.label).toBe('Events')
  })

  it('returns null on single-view pillars and pillars with their own tabs (/studio, /library, /rewards)', () => {
    for (const p of ['/studio', '/library', '/rewards', '/drops', '/beats', '/beats/new', '/analytics', '/settings', '/admin', '/collection']) {
      expect(pillarTabsFor(p, { beatsOn: true }), p).toBeNull()
    }
  })
})
