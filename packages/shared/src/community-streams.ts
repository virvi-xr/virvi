/**
 * Community streams (LIV-163): streams their creators share for other venues to show when their own screen is off air.
 * Virvi reviews every submission (and every later edit) before venues can pick it.
 */

/** A stream hosted on Virvi (live status from the stream server), or an outside HLS playlist. */
export type CommunityStreamKind = 'virvi' | 'outside'
export type CommunityStreamStatus = 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'suspended' | 'withdrawn'

/** Content ratings, mildest first. A venue allows up to one of them. */
export const COMMUNITY_RATINGS = ['all', 'teen', 'mature'] as const
export type CommunityRating = (typeof COMMUNITY_RATINGS)[number]
export const COMMUNITY_RATING_LABELS: Record<CommunityRating, string> = {
  all: 'Everyone',
  teen: 'Teen (13+)',
  mature: 'Mature (18+)',
}
export const isCommunityRating = (v: unknown): v is CommunityRating => (COMMUNITY_RATINGS as readonly unknown[]).includes(v)
/** Whether a stream rated `rating` may show in a venue that allows up to `max`. */
export const ratingAllowed = (rating: CommunityRating, max: CommunityRating) => COMMUNITY_RATINGS.indexOf(rating) <= COMMUNITY_RATINGS.indexOf(max)

export const COMMUNITY_LIMITS = { name: 60, description: 280, schedule: 200, note: 500 } as const

/** The consent a submitter gives, stored with the version. Bump the version when the text changes. */
export const COMMUNITY_CONSENT_VERSION = 1
export const COMMUNITY_CONSENT_TEXT =
  'I run this stream or have the right to share it, and I agree that Virvi venues may show it on their screens while it is live. I can withdraw it at any time.'

/** Why an outside stream link can't be used, or null when it looks like a playable HLS playlist. */
export function outsideStreamProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return 'Paste the stream\'s link.'
  // No URL class here: this also runs in scene sandboxes that have none
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s:]+)(?::\d+)?([^?#\s]*)(?:[?#]\S*)?$/i.exec(raw.trim())
  if (!m) return 'That isn\'t a link. It should start with https://.'
  if (m[1].toLowerCase() !== 'https') return 'The link must start with https://.'
  const host = m[2].toLowerCase().replace(/^www\./, '')
  if (/(^|\.)(twitch\.tv|youtube\.com|youtu\.be|kick\.com|facebook\.com|tiktok\.com)$/.test(host)) {
    return "Decentraland can't play a Twitch, YouTube, Kick, Facebook or TikTok page. Use the stream's HLS link (ending in .m3u8), or restream to Virvi from the Streaming page and share that stream instead."
  }
  if (!/\.m3u8$/i.test(m[3])) return 'Use the stream\'s HLS link: it ends in .m3u8.'
  return null
}

/** A community stream as venues browse it. Never the stream key; outside links only to owners and support. */
export interface CommunityStreamListing {
  id: string
  name: string
  description: string
  thumbnailUrl: string | null
  rating: CommunityRating
  schedule: string
  live: boolean
  creator: string | null
}
