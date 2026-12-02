/** The dashboard menu's pure decisions (LIV-200, LIV-260): active pillar matching and pillar sub-tabs. */

// Pages grouped under one of the top-level Creator Workspace pillars, which stays highlighted while they are open.
export const NAV_PARENT: Record<string, string> = {
  '/spaces': '/scenes',
  '/sync': '/scenes',
  '/deploy': '/scenes',
  '/publish': '/scenes',
  '/import': '/scenes',
  '/ar-apps': '/scenes',
  '/command-center': '/events',
  '/streaming': '/events',
  '/rewards': '/drops',
  '/giveaways': '/drops',
  '/beats': '/drops',
  '/library': '/media',
  '/assets': '/media',
}

/** `pathname` is `base` or a page under it (a whole path segment: /sync is not under /sy). */
export const under = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(base.endsWith('/') ? base : `${base}/`)

const stripTrailing = (pathname: string) => pathname.replace(/\/+$/, '') || '/'

/** Whether the menu item at `href` is the current page's. */
export function navActive(pathname: string, href: string): boolean {
  if (under(pathname, href)) return true
  return Object.entries(NAV_PARENT).some(([child, parent]) => parent === href && under(pathname, child))
}

export type PillarTab = { label: string; href: string }
export type PillarTabsGroup = { label: string; tabs: PillarTab[] }

const SPACES_TABS: PillarTab[] = [
  { label: 'My Spaces', href: '/scenes' },
  { label: 'Sync & Worlds', href: '/sync' },
  { label: 'Import', href: '/import' },
  { label: 'AR Apps', href: '/ar-apps' },
]

const EVENTS_TABS: PillarTab[] = [
  { label: 'Events', href: '/events' },
  { label: 'Live Console', href: '/command-center' },
  { label: 'Streaming', href: '/streaming' },
]

const LIBRARY_TABS: PillarTab[] = [
  { label: 'Images & Video', href: '/media' },
  { label: '3D Models & Catalog', href: '/assets' },
]

const SPACES_TOP = new Set(['/scenes', '/sync', '/import', '/ar-apps'])
const EVENTS_TOP = new Set(['/events', '/demo/events', '/command-center', '/streaming'])
const REWARDS_TOP = new Set(['/drops', '/demo/drops', '/beats'])
const LIBRARY_TOP = new Set(['/media', '/assets'])

/**
 * Horizontal sub-tabs shown at the top of a pillar's top-level pages (LIV-260).
 * Returns null on detail/editor sub-routes (e.g. `/scenes/<id>`, `/scenes/new`, `/beats/new`) and on single-view pillars.
 */
export function pillarTabsFor(pathname: string, opts: { beatsOn?: boolean } = {}): PillarTabsGroup | null {
  const p = stripTrailing(pathname)
  if (SPACES_TOP.has(p)) return { label: 'Spaces', tabs: SPACES_TABS }
  if (EVENTS_TOP.has(p)) return { label: 'Events', tabs: EVENTS_TABS }
  if (REWARDS_TOP.has(p)) {
    const tabs: PillarTab[] = [{ label: 'Drops', href: '/drops' }]
    if (opts.beatsOn) tabs.push({ label: 'BEATs', href: '/beats' })
    return tabs.length > 1 ? { label: 'Rewards', tabs } : null
  }
  if (LIBRARY_TOP.has(p)) return { label: 'Library', tabs: LIBRARY_TABS }
  return null
}
