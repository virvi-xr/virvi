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
    for (const p of ['/drops', '/rewards', '/giveaways', '/beats', '/beats/abc']) expect(navActive(p, '/drops'), p).toBe(true)
    expect(navActive('/demo/drops', '/demo/drops')).toBe(true)
  })
  it('highlights Library on media, library and assets', () => {
    for (const p of ['/media', '/library', '/assets']) expect(navActive(p, '/media'), p).toBe(true)
    expect(navActive('/drops', '/media')).toBe(false)
  })
})

describe('pillarTabsFor', () => {
  it('returns sub-tabs on top-level pillar pages and hides them on detail/editor sub-routes', () => {
    expect(pillarTabsFor('/scenes')?.tabs.map((t) => t.href)).toEqual(['/scenes', '/sync', '/import', '/ar-apps'])
    expect(pillarTabsFor('/sync/')?.label).toBe('Spaces')
    expect(pillarTabsFor('/scenes/new')).toBeNull()
    expect(pillarTabsFor('/scenes/abc-123')).toBeNull()

    expect(pillarTabsFor('/events')?.tabs.map((t) => t.href)).toEqual(['/events', '/command-center', '/streaming'])
    expect(pillarTabsFor('/command-center')?.label).toBe('Events')
    expect(pillarTabsFor('/streaming')?.label).toBe('Events')

    expect(pillarTabsFor('/media')?.tabs.map((t) => t.href)).toEqual(['/media', '/assets'])
    expect(pillarTabsFor('/assets')?.label).toBe('Library')
  })

  it('shows Rewards tabs only when BEATs are available', () => {
    expect(pillarTabsFor('/drops', { beatsOn: false })).toBeNull()
    expect(pillarTabsFor('/drops', { beatsOn: true })?.tabs.map((t) => t.href)).toEqual(['/drops', '/beats'])
    expect(pillarTabsFor('/beats', { beatsOn: true })?.label).toBe('Rewards')
    expect(pillarTabsFor('/beats/new', { beatsOn: true })).toBeNull()
  })

  it('returns null on single-view pillars and studio (which has StudioTabs)', () => {
    for (const p of ['/studio', '/analytics', '/settings', '/admin', '/collection']) expect(pillarTabsFor(p), p).toBeNull()
  })
})
