/** Discover (LIV-90): upcoming events on other platforms, as the dashboard shows them. */
export type DiscoverPlatform = 'decentraland' | 'hyperfy' | 'vrchat' | 'secondlife' | 'other'

export interface DiscoverEvent {
  id: string
  platform: DiscoverPlatform | string
  title: string
  description: string
  startsAt: string
  endsAt: string | null
  imageUrl: string | null
  location: string | null
  url: string | null
  organiser: string | null
  categories: string[]
  attendees: number | null
  live: boolean
  source: string
}

export interface EventFeed { id: string; name: string; platform: string; public: boolean; mine: boolean; url: string | null; lastSyncedAt: string | null; lastError: string | null }

export const PLATFORM_LABELS: Record<string, string> = {
  decentraland: 'Decentraland',
  hyperfy: 'Hyperfy',
  vrchat: 'VRChat',
  secondlife: 'Second Life',
  'second-life': 'Second Life',
  spatial: 'Spatial',
  roblox: 'Roblox',
  'somnium-space': 'Somnium Space',
  'the-sandbox': 'The Sandbox',
  voxels: 'Voxels',
  resonite: 'Resonite',
  mona: 'Mona',
  cluster: 'Cluster',
  other: 'Other',
}
export const platformLabel = (p: string) => PLATFORM_LABELS[p] ?? 'Other'

const PLATFORM_ORDER = ['decentraland', 'hyperfy', 'secondlife', 'vrchat', 'other']

/** The platforms to offer: those with something coming up, plus the one chosen (so it can be cleared). */
export function platformOptions(counts: Record<string, number> | undefined, chosen: string): Array<{ value: string; label: string }> {
  return PLATFORM_ORDER.filter((p) => (counts?.[p] ?? 0) > 0 || p === chosen).map((p) => ({ value: p, label: platformLabel(p) }))
}

/** What an empty list says: how to see more, not just that there's nothing. */
export function discoverEmpty(f: { q: string; platform: string; live: boolean }): { title: string; body: string } {
  if (f.q.trim()) return { title: 'No events match', body: `Nothing coming up matches "${f.q.trim()}". Try another word, or clear the search.` }
  if (f.live) return { title: 'Nothing live right now', body: 'Untick Live now to see what is coming up.' }
  if (f.platform === 'vrchat') return { title: 'No VRChat events yet', body: "VRChat has no public calendar of its own. Add a VRChat group's calendar link below to see its events here." }
  if (f.platform === 'other') return { title: 'No events from other platforms yet', body: 'Add any public calendar link (.ics) below to see its events here.' }
  if (f.platform) return { title: `No ${platformLabel(f.platform)} events coming up`, body: 'Virvi checks again every 15 minutes. You can also add a calendar link below.' }
  return { title: 'Nothing coming up yet', body: 'Add a calendar below to see more.' }
}

/** "Live now · until 01:00", or "Sat, Dec 6, 20:00", in the viewer's time zone. */
export function discoverWhen(e: Pick<DiscoverEvent, 'startsAt' | 'endsAt' | 'live'>, locale?: string, timeZone?: string): string {
  const time = (iso: string) => new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  if (e.live) return e.endsAt ? `Live now · until ${time(e.endsAt)}` : 'Live now'
  return new Date(e.startsAt).toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
}

/** The query string for the filters. */
export function discoverQuery(f: { q: string; platform: string; live: boolean }): string {
  const p = new URLSearchParams()
  if (f.q.trim()) p.set('q', f.q.trim())
  if (f.platform) p.set('platform', f.platform)
  if (f.live) p.set('live', 'true')
  const s = p.toString()
  return s ? `?${s}` : ''
}

/** An event's link to a listing elsewhere (LIV-90 part 2), and what changed since the owner last looked. */
export interface ListingLink {
  id: string
  relation: 'mirrors' | 'related' | 'published'
  listing: { id: string; platform: string; title: string; startsAt: string; endsAt: string | null; url: string | null; location: string | null; status: 'active' | 'cancelled' }
  changed: { times: boolean; cancelled: boolean; wasStartsAt: string; wasEndsAt: string | null }
}

/** The banner for a changed listing, in the viewer's time zone; null when nothing changed. */
export function listingChangeLine(l: ListingLink, locale?: string, timeZone?: string): string | null {
  const where = platformLabel(l.listing.platform)
  if (l.changed.cancelled) return `This event was cancelled on ${where}. Your event hasn't changed.`
  if (!l.changed.times) return null
  const when = (iso: string) => discoverWhen({ startsAt: iso, endsAt: null, live: false }, locale, timeZone)
  return `It moved on ${where}: now ${when(l.listing.startsAt)} (was ${when(l.changed.wasStartsAt)}). Your event hasn't changed.`
}
