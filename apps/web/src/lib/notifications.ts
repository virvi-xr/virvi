import { inWorldNoticeText } from '@virvixr/shared'
import { walletPageHref } from './beats'
import { categoryLabel, pieceLabel } from './studio'

/** A finished package's piece in a sentence: a scene piece by its own name ("round table"), never its folder. */
const packageWord = (category: string) => (category === 'building' || category.startsWith('furniture_') ? pieceLabel(category).toLowerCase() : categoryLabel(category))

/**
 * The bell (LIV-159): the server's notification shapes (apps/server/src/notifications/notifications.ts) and their copy.
 * A notification carries names and design titles only.
 */
export type NotificationItem = {
  id: string
  kind: 'studio_invite' | 'studio_prompts' | 'studio_package_ready' | 'studio_owner' | 'studio_support_note' | 'studio_help' | 'scene_update' | 'model_taken_down' | 'model_appeal' | 'beat_minted' | 'giveaway_sent' | 'community_stream' | 'event_listing_changed' | 'proof_security_alert' | 'contract_payment' | 'contract_distributed' | string
  data: Record<string, unknown>
  createdAt: string
  updatedAt: string
  readAt: string | null
  /** The invite was answered or ran out, or I'm no longer on the design. */
  gone: boolean
  /** An invite still waiting on my answer (false for every other kind). */
  open: boolean
}

/** The unread badge: nothing at 0, the number up to 9, then 9+. */
export function badgeText(count: number): string | null {
  if (!(count > 0)) return null
  return count > 9 ? '9+' : String(Math.floor(count))
}

/** "Sam", "Sam and Alex", "Sam, Alex and 2 others". */
export function senderNames(senders: string[]): string {
  const names = senders.filter((s) => s.trim())
  if (names.length === 0) return 'Someone'
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  const rest = names.length - 2
  return `${names[0]}, ${names[1]} and ${rest} other${rest === 1 ? '' : 's'}`
}

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v : fallback)

/** Accept and Decline show only while the invite is still open. */
export function inviteActionable(item: Pick<NotificationItem, 'kind' | 'gone' | 'open'>): boolean {
  return item.kind === 'studio_invite' && !item.gone && item.open
}

/** A notification's line and where clicking it goes (null when there is nowhere to go). */
export function notificationText(item: Pick<NotificationItem, 'kind' | 'data' | 'gone' | 'open'>): { text: string; href: string | null } {
  const d = item.data
  // LIV-30: scene updates and moderation point at a scene or a model, not a design
  switch (item.kind) {
    case 'scene_update': {
      const scene = str(d.sceneName, 'Your scene')
      const sceneId = typeof d.sceneId === 'string' && d.sceneId ? d.sceneId : null
      const how = d.virviDeploys ? 'Redeploy it to update.' : 'Update @virvixr/dcl in its project and deploy it.'
      return { text: `${scene} can update to Virvi ${str(d.latest, 'the latest release')}. ${how}`, href: sceneId ? `/scenes/${sceneId}` : '/scenes' }
    }
    case 'model_taken_down':
      return { text: `Virvi took down your model ${str(d.assetName, 'a model')}: ${str(d.reason, 'see the model for why')}. You can appeal.`, href: '/assets/' }
    case 'model_appeal':
      return d.decision === 'restored'
        ? { text: `Your appeal was accepted: ${str(d.assetName, 'your model')} can be shared again`, href: '/assets/' }
        : { text: `Your appeal for ${str(d.assetName, 'your model')} was turned down${typeof d.response === 'string' && d.response ? `: ${d.response}` : ''}`, href: '/assets/' }
    case 'beat_minted': {
      const wallet = typeof d.wallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(d.wallet) ? d.wallet : null
      return { text: inWorldNoticeText('beat_minted', d) ?? '', href: wallet ? walletPageHref(wallet) : null }
    }
    case 'event_listing_changed': {
      const ev = str(d.eventName, 'Your event')
      const where = typeof d.platform === 'string' ? ({ decentraland: 'Decentraland', vrchat: 'VRChat', secondlife: 'Second Life' } as Record<string, string>)[d.platform] ?? 'another platform' : 'another platform'
      const href = typeof d.eventId === 'string' && d.eventId ? `/events?id=${d.eventId}` : '/events'
      return d.cancelled
        ? { text: `${str(d.listingTitle, 'The listing')} was cancelled on ${where}. ${ev} hasn't changed.`, href }
        : { text: `${str(d.listingTitle, 'The listing')} moved on ${where}. Check ${ev}'s times.`, href }
    }
    // Decentraland's own stream (LIV-245): the shared in-world wording (LIV-30)
    case 'dcl_stream_ending':
    case 'dcl_stream_stopped':
    case 'dcl_stream_key_expiring':
    case 'dcl_stream_key_expired':
      return { text: inWorldNoticeText(item.kind, d) ?? '', href: typeof d.sceneId === 'string' && d.sceneId ? `/scenes/${d.sceneId}` : '/scenes' }
    case 'streaming_meter_warning': {
      const rem = typeof d.remainingMinutes === 'number' ? d.remainingMinutes : 0
      return {
        text: `You've used 80% of your streaming allowance this billing period (${rem} minutes left). Add streaming hours in Settings to avoid interruptions.`,
        href: '/settings',
      }
    }
    case 'streaming_meter_exhausted':
      return {
        text: "You've used 100% of your streaming allowance for this billing period. Add a streaming pack or upgrade your plan in Settings to keep going live.",
        href: '/settings',
      }
    case 'community_stream': {
      const name = str(d.streamName, 'Your stream')
      const note = typeof d.note === 'string' && d.note ? `: ${d.note}` : ''
      if (d.edit) {
        return d.action === 'approve'
          ? { text: `Your edit to ${name} is approved and live`, href: '/streaming/' }
          : { text: `Your edit to ${name} wasn't approved; the approved version stays live${note}`, href: '/streaming/' }
      }
      const said = d.action === 'approve' ? 'is approved: venues can now show it'
        : d.action === 'changes' ? 'needs changes before it can be approved'
        : d.action === 'suspend' ? 'was suspended: venues no longer show it'
        : "wasn't approved"
      return { text: `Your community stream ${name} ${said}${d.action === 'approve' ? '' : note}`, href: '/streaming/' }
    }
    case 'giveaway_sent':
      return { text: inWorldNoticeText('giveaway_sent', d) ?? '', href: '/collection' }
    // LIV-34: a site admin warned the account holder
    case 'account_warning':
      return { text: `A warning from Virvi about your account: ${str(d.reason, 'please follow the Terms')}. If it happens again, your account may be suspended.`, href: '/terms/' }
    // LIV-34: a site admin hid the owner's event from What's on
    case 'listing_hidden':
      return { text: `${str(d.eventName, 'Your event')} was taken off What's on: ${str(d.reason, 'it broke the rules')}. It's still yours, and still runs. Contact support if you think this is wrong.`, href: typeof d.eventId === 'string' && d.eventId ? `/events?id=${d.eventId}` : '/events' }
    // LIV-248: automatic backups to the owner's storage stopped working
    case 'backup_failed':
      return { text: `Your automatic backup didn't work: ${str(d.error, 'the storage refused it')} Virvi tries again every 3 hours.`, href: '/settings#backups' }
    // LIV-272: Virvi Proof security alerts (recovery holds, methods, policy changes)
    case 'proof_security_alert': {
      const headline = str(d.headline, 'Virvi Proof security update')
      const handle = typeof d.handle === 'string' && d.handle.trim() ? ` (@${d.handle.trim()})` : ''
      const detail = typeof d.detail === 'string' && d.detail.trim() ? `: ${d.detail.trim()}` : ''
      return {
        text: `${headline}${handle}${detail}`,
        href: '/identity',
      }
    }
    // LIV-275: revenue-sharing contract received incoming funds or auto-distributed
    case 'contract_payment': {
      const name = str(d.contractName, 'Your split contract')
      const amount = str(d.amount, 'Funds')
      const sym = str(d.tokenSymbol, '')
      const chain = str(d.chainLabel, '')
      const share = typeof d.estimatedShare === 'string' && d.estimatedShare ? ` (your est. share: ${d.estimatedShare} ${sym})` : ''
      const contractId = typeof d.contractId === 'string' && d.contractId ? d.contractId : null
      return {
        text: `${name} received ${amount}${sym ? ` ${sym}` : ''}${chain ? ` on ${chain}` : ''}${share}`,
        href: contractId ? `/contracts?id=${contractId}` : '/contracts',
      }
    }
    case 'contract_distributed': {
      const name = str(d.contractName, 'Your split contract')
      const amount = str(d.amount, 'Funds')
      const sym = str(d.tokenSymbol, '')
      const chain = str(d.chainLabel, '')
      const contractId = typeof d.contractId === 'string' && d.contractId ? d.contractId : null
      return {
        text: `${name} auto-distributed ${amount}${sym ? ` ${sym}` : ''}${chain ? ` on ${chain}` : ''} to beneficiaries`,
        href: contractId ? `/contracts?id=${contractId}` : '/contracts',
      }
    }
  }
  if (!item.kind.startsWith('studio_')) {
    const fallback = str(d.headline, str(d.message, str(d.title, 'New notification')))
    return { text: fallback, href: null }
  }
  const design = str(d.designName, 'a design')
  const designId = typeof d.designId === 'string' && d.designId ? d.designId : null
  if (item.gone) return { text: `${design} is no longer shared with you`, href: null }
  const href = designId ? `/studio/${designId}` : null
  // An open invite is answered on the Studio page (or right in the list); once answered and I'm on it, it opens the design
  if (item.kind === 'studio_invite') return { text: `${str(d.inviterName, 'Someone')} invited you to ${design}`, href: item.open ? '/studio' : href }
  switch (item.kind) {
    case 'studio_prompts': {
      const senders = Array.isArray(d.senders) ? d.senders.filter((s): s is string => typeof s === 'string') : []
      const count = Number(d.count) || 1
      if (count > 1) return { text: `${senderNames(senders)} sent ${count} prompts on ${design}`, href }
      return { text: `${senderNames(senders.slice(0, 1))} sent a prompt on ${design}`, href }
    }
    case 'studio_package_ready':
      return { text: `The ${packageWord(str(d.category, 'piece'))} package for ${design} is ready to download`, href }
    case 'studio_owner':
      return { text: `You're now the owner of ${design}`, href }
    case 'studio_support_note': {
      const count = Number(d.count) || 1
      return { text: count > 1 ? `Virvi support sent you ${count} messages on ${design}` : `Virvi support sent you a message on ${design}`, href }
    }
    case 'studio_help':
      return { text: `${str(d.requesterName, 'Someone')} asked for help on ${design}`, href }
    default:
      return { text: design, href }
  }
}


