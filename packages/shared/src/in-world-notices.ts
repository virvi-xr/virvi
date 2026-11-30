/**
 * Notices shown in-world as well as in the bell (LIV-30): the ones a person can act on while they're in a scene. The
 * server writes the text with these, so every platform's HUD shows the same words; the website's bell uses them too.
 */
export const IN_WORLD_NOTICE_KINDS = [
  'dcl_stream_ending', 'dcl_stream_stopped', 'dcl_stream_key_expiring', 'dcl_stream_key_expired', 'beat_minted', 'giveaway_sent',
] as const
export type InWorldNoticeKind = (typeof IN_WORLD_NOTICE_KINDS)[number]

export const isInWorldNotice = (kind: string): kind is InWorldNoticeKind => (IN_WORLD_NOTICE_KINDS as readonly string[]).includes(kind)

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : fallback)
const shortWallet = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`

/** The notice's text, or null for a kind that isn't shown in-world. */
export function inWorldNoticeText(kind: string, d: Record<string, unknown>): string | null {
  const scene = str(d.sceneName, 'your scene')
  switch (kind) {
    case 'dcl_stream_ending': {
      const mins = typeof d.minutesLeft === 'number' ? d.minutesLeft : 30
      return `Decentraland stops streams after 4 hours: your stream in ${scene} stops in about ${mins} minutes. Start it again in OBS straight after to carry on.`
    }
    case 'dcl_stream_stopped':
      return `Your stream in ${scene} stopped at Decentraland's 4-hour limit. Start it again in OBS to carry on.`
    case 'dcl_stream_key_expiring': {
      const hours = typeof d.hoursLeft === 'number' ? d.hoursLeft : 24
      return `The Decentraland stream key for ${scene} expires in about ${hours} ${hours === 1 ? 'hour' : 'hours'}. Get a new one in Decentraland's admin tools and put it into OBS.`
    }
    case 'dcl_stream_key_expired':
      return `The Decentraland stream key for ${scene} has expired. Get a new one in Decentraland's admin tools and put it into OBS.`
    case 'beat_minted': {
      const wallet = typeof d.wallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(d.wallet) ? d.wallet : null
      return `Your BEAT ${str(d.beatName, 'from an event')} is in your wallet${wallet ? ` ${shortWallet(wallet)}` : ''}`
    }
    case 'giveaway_sent':
      return `${str(d.giveawayName, 'Your giveaway item')}: your item was sent to your wallet. It shows in Decentraland once it settles.`
    default:
      return null
  }
}
