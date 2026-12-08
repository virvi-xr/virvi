/**
 * Publishing an event to Decentraland's calendar (LIV-90 part 3). The user's wallet signs the request in the browser
 * (Decentraland signed fetch); Virvi forwards it. Signed: method, path, timestamp and metadata, lowercased.
 */
export const DCL_EVENTS_PATH = '/api/events'

/** The signed-fetch headers for POST /api/events, signed with `sign` (a sign session's). */
export function dclSignedHeaders(sign: (payload: string) => unknown[], now = Date.now()): Record<string, string> {
  return dclSignedRequestHeaders('post', DCL_EVENTS_PATH, sign, now)
}

/** The signed-fetch headers for PATCH /api/events/:id (pushing edits to an existing Decentraland listing). */
export function dclSignedPatchHeaders(externalId: string, sign: (payload: string) => unknown[], now = Date.now()): Record<string, string> {
  return dclSignedRequestHeaders('patch', `${DCL_EVENTS_PATH}/${encodeURIComponent(externalId)}`, sign, now)
}

function dclSignedRequestHeaders(method: 'post' | 'patch', path: string, sign: (payload: string) => unknown[], now = Date.now()): Record<string, string> {
  const timestamp = String(now)
  const metadata = '{}'
  const chain = sign([method, path, timestamp, metadata].join(':').toLowerCase())
  const headers: Record<string, string> = { 'x-identity-timestamp': timestamp, 'x-identity-metadata': metadata }
  chain.forEach((link, i) => { headers[`x-identity-auth-chain-${i}`] = JSON.stringify(link) })
  return headers
}

export type DclChangedField = 'name' | 'description' | 'time' | 'location'

export interface DclUpdatePrep {
  changedFields: DclChangedField[]
  needsModeration: boolean
  problems: string[]
}

export interface DclPublishPrep {
  listing: { name: string; start_at: string; duration: number; x: number; y: number; world?: boolean; server?: string } | null
  where: string | null
  problems: string[]
  published: { externalId: string; status: string; url: string | null } | null
  update?: DclUpdatePrep | null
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

const FIELD_LABELS: Record<DclChangedField, string> = {
  name: 'name',
  description: 'description',
  time: 'time',
  location: 'location',
}

/** Plain summary of what changed in Virvi since the Decentraland listing was last synced. */
export function dclChangedSummary(u: DclUpdatePrep | null | undefined): string | null {
  if (!u || !u.changedFields.length) return null
  return `Changed since publishing: ${u.changedFields.map((f) => FIELD_LABELS[f]).join(', ')}.`
}

/** Decentraland moderation rule: time-only edits keep approval; content edits go back to moderation. */
export function dclModerationNotice(u: DclUpdatePrep): string {
  return u.needsModeration
    ? 'Decentraland will review this again because the name, description or location changed.'
    : 'Time-only changes keep your Decentraland approval.'
}
