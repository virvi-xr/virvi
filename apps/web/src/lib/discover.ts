/** Discover (LIV-90): upcoming events on other platforms, as the dashboard shows them. */
export type DiscoverPlatform = 'decentraland' | 'vrchat' | 'secondlife' | 'other'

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

export const PLATFORM_LABELS: Record<string, string> = { decentraland: 'Decentraland', vrchat: 'VRChat', secondlife: 'Second Life', other: 'Other' }
export const platformLabel = (p: string) => PLATFORM_LABELS[p] ?? 'Other'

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
