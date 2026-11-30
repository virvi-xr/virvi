/**
 * Publishing an event to Decentraland's calendar (LIV-90 part 3). The user's wallet signs the request in the browser
 * (Decentraland signed fetch); Virvi forwards it. Signed: method, path, timestamp and metadata, lowercased.
 */
export const DCL_EVENTS_PATH = '/api/events'

/** The signed-fetch headers for POST /api/events, signed with `sign` (a sign session's). */
export function dclSignedHeaders(sign: (payload: string) => unknown[], now = Date.now()): Record<string, string> {
  const timestamp = String(now)
  const metadata = '{}'
  const chain = sign(['post', DCL_EVENTS_PATH, timestamp, metadata].join(':').toLowerCase())
  const headers: Record<string, string> = { 'x-identity-timestamp': timestamp, 'x-identity-metadata': metadata }
  chain.forEach((link, i) => { headers[`x-identity-auth-chain-${i}`] = JSON.stringify(link) })
  return headers
}

export interface DclPublishPrep {
  listing: { name: string; start_at: string; duration: number; x: number; y: number; world?: boolean; server?: string } | null
  where: string | null
  problems: string[]
  published: { externalId: string; status: string; url: string | null } | null
}

/** "Sat, Dec 5, 20:00 for 2 h, at 52,-20" for what would be listed. */
export function dclListingLine(p: DclPublishPrep, locale?: string, timeZone?: string): string | null {
  if (!p.listing) return null
  const when = new Date(p.listing.start_at).toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  const mins = Math.round(p.listing.duration / 60_000)
  const length = mins % 60 === 0 ? `${mins / 60} h` : mins > 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`
  return `${when} for ${length}, at ${p.where ?? `${p.listing.x},${p.listing.y}`}`
}

/** Where a published listing stands. */
export function dclPublishedLine(p: NonNullable<DclPublishPrep['published']>): string {
  return p.status === 'active'
    ? "Listed on Decentraland's events calendar."
    : "Sent to Decentraland: waiting for its moderators to approve it. If it doesn't appear, check your events on Decentraland."
}
