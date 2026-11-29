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
