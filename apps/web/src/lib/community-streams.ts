/** Community streams (LIV-163): the dashboard's words for them. */
import { COMMUNITY_RATING_LABELS, type CommunityRating } from '@virvixr/shared'

export interface MyCommunityStream {
  id: string
  kind: 'virvi' | 'outside'
  streamingServerId: string | null
  url: string | null
  name: string
  description: string
  thumbnailUrl: string | null
  rating: CommunityRating
  schedule: string
  status: 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'suspended' | 'withdrawn'
  pendingChanges: Record<string, unknown> | null
  reviewNote: string | null
  live: boolean
  /** Scenes whose screens list it (approved streams only). */
  shownIn?: string[]
  /** Roughly how many people are watching it now, and in how many venues (those playing it right now). */
  watching?: { venues: number; people: number }
}

export interface QueuedCommunityStream extends MyCommunityStream {
  ownerName: string | null
  streamUrl: string | null
}

/** Where a creator's stream stands, in a sentence. */
export function communityStatusLine(s: Pick<MyCommunityStream, 'status' | 'pendingChanges' | 'reviewNote'>): string {
  const note = s.reviewNote ? `: ${s.reviewNote}` : '.'
  switch (s.status) {
    case 'pending': return 'Waiting for Virvi to review it.'
    case 'approved': return s.pendingChanges ? 'Approved. Your edit is waiting for review; venues see the approved version until then.' : 'Approved: venues can show it.'
    case 'changes_requested': return `Virvi asked for changes${note} Edit it to send it back.`
    case 'rejected': return `Not approved${note}`
    case 'suspended': return `Suspended by Virvi${note}`
    case 'withdrawn': return 'Withdrawn: venues no longer show it.'
  }
}

export const ratingLabel = (r: CommunityRating) => COMMUNITY_RATING_LABELS[r]

/** The fields an edit waiting for review changes, as "name, rating". */
export function pendingFields(changes: Record<string, unknown> | null): string {
  const names: Record<string, string> = { name: 'name', description: 'description', thumbnailUrl: 'thumbnail', rating: 'rating', schedule: 'schedule', url: 'link', streamingServerId: 'stream' }
  return Object.keys(changes ?? {}).map((k) => names[k] ?? k).join(', ')
}

/** The fallback list's rows in order: each listed stream's name and whether it's live, or why it can't play. */
export function fallbackRows(ids: string[], all: Array<{ id: string; name: string; live: boolean }> | null): Array<{ id: string; name: string; live: boolean; note: string | null }> {
  return ids.map((id) => {
    const s = all?.find((x) => x.id === id)
    if (s) return { id, name: s.name, live: s.live, note: s.live ? 'live now' : null }
    // Not in the approved list: withdrawn, suspended, or an edit under review that replaced it
    return { id, name: all ? 'Not shown here' : 'Loading…', live: false, note: all ? 'no longer shared, or rated above this scene\'s limit: skipped' : null }
  })
}

/** `list` with the item at `i` moved by `by` (-1 up, 1 down), unchanged at the ends. */
export function moveItem<T>(list: T[], i: number, by: -1 | 1): T[] {
  const j = i + by
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return list
  const next = [...list]
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}

/** "Listed by screens in A and B" for a creator's approved stream; null when it isn't approved. */
export function shownInLine(s: Pick<MyCommunityStream, 'status' | 'shownIn'>): string | null {
  if (s.status !== 'approved') return null
  const names = s.shownIn ?? []
  if (!names.length) return 'No venue lists it yet.'
  const shown = names.slice(0, 3)
  const more = names.length - shown.length
  const list = more ? `${shown.join(', ')} and ${more} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0]
  return `Listed by screens in ${list}.`
}

/** "About 12 people watching now, in 2 venues." while it plays somewhere; null otherwise. */
export function watchingLine(s: Pick<MyCommunityStream, 'watching'>): string | null {
  const w = s.watching
  if (!w || !w.venues) return null
  const people = w.people === 1 ? 'About 1 person' : `About ${w.people} people`
  return `${people} watching now, in ${w.venues === 1 ? '1 venue' : `${w.venues} venues`}. Visitors who turned analytics off aren't counted.`
}
