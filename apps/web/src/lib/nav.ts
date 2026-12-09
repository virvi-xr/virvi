import type { MessageKey } from '@/lib/i18n/messages'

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
  '/drops': '/rewards',
  '/giveaways': '/rewards',
  '/beats': '/rewards',
  '/media': '/library',
  '/assets': '/library',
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

export type PillarTab = { label: string; labelKey: MessageKey; href: string }
export type PillarTabsGroup = { label: string; labelKey: MessageKey; tabs: PillarTab[] }

const SPACES_TABS: PillarTab[] = [
  { label: 'My Spaces', labelKey: 'nav.sub.mySpaces', href: '/scenes' },
  { label: 'Sync & Worlds', labelKey: 'nav.sub.syncWorlds', href: '/sync' },
  { label: 'Import', labelKey: 'nav.sub.import', href: '/import' },
  { label: 'AR Apps', labelKey: 'nav.sub.arApps', href: '/ar-apps' },
]

const EVENTS_TABS: PillarTab[] = [
  { label: 'Events', labelKey: 'nav.sub.events', href: '/events' },
  { label: 'Discover', labelKey: 'nav.sub.discover', href: '/events?tab=discover' },
  { label: 'Live Console', labelKey: 'nav.sub.liveConsole', href: '/command-center' },
  { label: 'Streaming', labelKey: 'nav.sub.streaming', href: '/streaming' },
]

const SPACES_TOP = new Set(['/scenes', '/sync', '/import', '/ar-apps'])
const EVENTS_TOP = new Set(['/events', '/demo/events', '/command-center', '/streaming'])

/**
 * Horizontal sub-tabs shown at the top of a pillar's top-level pages (LIV-260).
 * Returns null on detail/editor sub-routes (e.g. `/scenes/<id>`, `/scenes/new`, `/beats/new`) and on pillars with own tabs (`/studio`, `/library`, `/rewards`).
 */
export function pillarTabsFor(pathname: string, _opts: { beatsOn?: boolean } = {}): PillarTabsGroup | null {
  const p = stripTrailing(pathname)
  if (SPACES_TOP.has(p)) return { label: 'Spaces', labelKey: 'nav.spaces', tabs: SPACES_TABS }
  if (EVENTS_TOP.has(p)) return { label: 'Events', labelKey: 'nav.events', tabs: EVENTS_TABS }
  return null
}
