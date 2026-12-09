import { inWorldNoticeText, type VirviLocale } from '@virvixr/shared'
import { walletPageHref } from './beats'
import { translate } from './i18n/messages'
import { categoryLabel, pieceLabel } from './studio'

/** A finished package's piece in a sentence: a scene piece by its own name ("round table"), never its folder. */
const packageWord = (category: string) => (category === 'building' || category.startsWith('furniture_') ? pieceLabel(category).toLowerCase() : categoryLabel(category))

/**
 * The bell (LIV-159): the server's notification shapes (apps/server/src/notifications/notifications.ts) and their copy.
 * A notification carries names and design titles only.
 */
export type NotificationItem = {
  id: string
  kind: 'studio_invite' | 'studio_prompts' | 'studio_package_ready' | 'studio_owner' | 'studio_support_note' | 'studio_help' | 'scene_update' | 'model_taken_down' | 'model_appeal' | 'beat_minted' | 'giveaway_sent' | 'community_stream' | 'event_listing_changed' | 'proof_security_alert' | 'proof_welcome_drop_paid' | 'contract_payment' | 'contract_distributed' | string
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
export function senderNames(senders: string[], locale: VirviLocale = 'en'): string {
  const names = senders.filter((s) => s.trim())
  if (names.length === 0) return translate(locale, 'notif.sender.someone')
  if (names.length === 1) return names[0]
  if (names.length === 2) return translate(locale, 'notif.sender.pair', { a: names[0], b: names[1] })
  const rest = names.length - 2
  if (rest === 1) return translate(locale, 'notif.sender.manyOne', { a: names[0], b: names[1] })
  return translate(locale, 'notif.sender.many', { a: names[0], b: names[1], rest })
}

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v : fallback)

/** Accept and Decline show only while the invite is still open. */
export function inviteActionable(item: Pick<NotificationItem, 'kind' | 'gone' | 'open'>): boolean {
  return item.kind === 'studio_invite' && !item.gone && item.open
}

/** A notification's line and where clicking it goes (null when there is nowhere to go). */
export function notificationText(
  item: Pick<NotificationItem, 'kind' | 'data' | 'gone' | 'open'>,
  locale: VirviLocale = 'en',
): { text: string; href: string | null } {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(locale, key, vars)
  const d = item.data
  // LIV-30: scene updates and moderation point at a scene or a model, not a design
  switch (item.kind) {
    case 'scene_update': {
      const scene = str(d.sceneName, t('notif.sceneUpdate.defaultScene'))
      const latest = str(d.latest, t('notif.sceneUpdate.defaultLatest'))
      const sceneId = typeof d.sceneId === 'string' && d.sceneId ? d.sceneId : null
      return {
        text: t(d.virviDeploys ? 'notif.sceneUpdate.redeploy' : 'notif.sceneUpdate.sdk', { scene, latest }),
        href: sceneId ? `/scenes/${sceneId}` : '/scenes',
      }
    }
    case 'model_taken_down':
      return {
        text: t('notif.modelTakenDown', {
          asset: str(d.assetName, t('notif.modelTakenDown.defaultAsset')),
          reason: str(d.reason, t('notif.modelTakenDown.defaultReason')),
        }),
        href: '/assets/',
      }
    case 'model_appeal': {
      const asset = str(d.assetName, t('notif.modelAppeal.defaultAsset'))
      if (d.decision === 'restored') {
        return { text: t('notif.modelAppeal.restored', { asset }), href: '/assets/' }
      }
      const note = typeof d.response === 'string' && d.response ? d.response : ''
      return {
        text: note ? t('notif.modelAppeal.rejectedWithNote', { asset, note }) : t('notif.modelAppeal.rejected', { asset }),
        href: '/assets/',
      }
    }
    case 'beat_minted': {
      const wallet = typeof d.wallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(d.wallet) ? d.wallet : null
      return { text: inWorldNoticeText('beat_minted', d, locale) ?? '', href: wallet ? walletPageHref(wallet) : null }
    }
    case 'event_listing_changed': {
      const event = str(d.eventName, t('notif.eventListing.defaultEvent'))
      const title = str(d.listingTitle, t('notif.eventListing.defaultTitle'))
      const where =
        typeof d.platform === 'string'
          ? ({ decentraland: 'Decentraland', vrchat: 'VRChat', secondlife: 'Second Life' } as Record<string, string>)[d.platform] ??
            t('notif.eventListing.otherPlatform')
          : t('notif.eventListing.otherPlatform')
      const href = typeof d.eventId === 'string' && d.eventId ? `/events?id=${d.eventId}` : '/events'
      return {
        text: t(d.cancelled ? 'notif.eventListing.cancelled' : 'notif.eventListing.moved', { title, where, event }),
        href,
      }
    }
    // Decentraland's own stream (LIV-245): the shared in-world wording (LIV-30)
    case 'dcl_stream_ending':
    case 'dcl_stream_stopped':
    case 'dcl_stream_key_expiring':
    case 'dcl_stream_key_expired':
      return { text: inWorldNoticeText(item.kind, d, locale) ?? '', href: typeof d.sceneId === 'string' && d.sceneId ? `/scenes/${d.sceneId}` : '/scenes' }
    case 'streaming_meter_warning': {
      const remaining = typeof d.remainingMinutes === 'number' ? d.remainingMinutes : 0
      return {
        text: t('notif.streamingMeter.warning', { remaining }),
        href: '/settings',
      }
    }
    case 'streaming_meter_exhausted': {
      const grace = typeof d.liveGraceMinutes === 'number' && d.liveGraceMinutes > 0 ? d.liveGraceMinutes : 0
      return {
        text: grace > 0 ? t('notif.streamingMeter.liveGrace', { grace }) : t('notif.streamingMeter.exhausted'),
        href: '/settings',
      }
    }
    case 'studio_prompt_meter_warning': {
      const remaining = typeof d.remaining === 'number' ? d.remaining : 0
      return {
        text: t('notif.studioPromptMeter.warning', { remaining }),
        href: '/studio/checkout/?topup=1',
      }
    }
    case 'studio_prompt_meter_exhausted':
      return {
        text: t('notif.studioPromptMeter.exhausted'),
        href: '/studio/checkout/?topup=1',
      }
    case 'community_stream': {
      const name = str(d.streamName, t('notif.communityStream.defaultName'))
      const note = typeof d.note === 'string' && d.note ? `: ${d.note}` : ''
      if (d.edit) {
        return d.action === 'approve'
          ? { text: t('notif.communityStream.editApproved', { name }), href: '/streaming/' }
          : { text: t('notif.communityStream.editRejected', { name, note }), href: '/streaming/' }
      }
      if (d.action === 'approve') return { text: t('notif.communityStream.approved', { name }), href: '/streaming/' }
      if (d.action === 'changes') return { text: t('notif.communityStream.changes', { name, note }), href: '/streaming/' }
      if (d.action === 'suspend') return { text: t('notif.communityStream.suspended', { name, note }), href: '/streaming/' }
      return { text: t('notif.communityStream.rejected', { name, note }), href: '/streaming/' }
    }
    case 'giveaway_sent':
      return { text: inWorldNoticeText('giveaway_sent', d, locale) ?? '', href: '/collection' }
    // LIV-34: a site admin warned the account holder
    case 'account_warning':
      return {
        text: t('notif.accountWarning', { reason: str(d.reason, t('notif.accountWarning.defaultReason')) }),
        href: '/terms/',
      }
    // LIV-34: a site admin hid the owner's event from What's on
    case 'listing_hidden':
      return {
        text: t('notif.listingHidden', {
          event: str(d.eventName, t('notif.eventListing.defaultEvent')),
          reason: str(d.reason, t('notif.listingHidden.defaultReason')),
        }),
        href: typeof d.eventId === 'string' && d.eventId ? `/events?id=${d.eventId}` : '/events',
      }
    // LIV-248: automatic backups to the owner's storage stopped working
    case 'backup_failed':
      return {
        text: t('notif.backupFailed', { error: str(d.error, t('notif.backupFailed.defaultError')) }),
        href: '/settings#backups',
      }
    // LIV-272: Virvi Proof security alerts (recovery holds, methods, policy changes)
    case 'proof_security_alert': {
      const headline = str(d.headline, t('notif.proofSecurity.defaultHeadline'))
      const handle = typeof d.handle === 'string' && d.handle.trim() ? ` (@${d.handle.trim()})` : ''
      const detail = typeof d.detail === 'string' && d.detail.trim() ? `: ${d.detail.trim()}` : ''
      return {
        text: `${headline}${handle}${detail}`,
        href: '/identity',
      }
    }
    // LIV-294: Virvi Proof Welcome Drop 100 MANA payout confirmed on Polygon
    case 'proof_welcome_drop_paid': {
      const amount = typeof d.amountMana === 'number' && Number.isFinite(d.amountMana) ? d.amountMana : 100
      const rawWallet = str(d.walletAddress, '')
      const wallet = rawWallet.length >= 12 ? `${rawWallet.slice(0, 6)}…${rawWallet.slice(-4)}` : rawWallet || 'your wallet'
      const rawUrl = typeof d.explorerUrl === 'string' ? d.explorerUrl.trim() : ''
      const safeExplorerUrl = /^https:\/\/(?:amoy\.)?polygonscan\.com\/tx\/0x[a-fA-F0-9]{64}$/.test(rawUrl) ? rawUrl : null
      return {
        text: t('notif.proofWelcomeDropPaid', { amount, wallet }),
        href: safeExplorerUrl ?? '/identity',
      }
    }
    // LIV-275: revenue-sharing contract received incoming funds or auto-distributed
    case 'contract_payment': {
      const name = str(d.contractName, t('notif.contract.defaultName'))
      const rawAmount = str(d.amount, t('notif.contract.defaultAmount'))
      const sym = str(d.tokenSymbol, '')
      const amount = sym ? `${rawAmount} ${sym}` : rawAmount
      const chainVal = str(d.chainLabel, '')
      const chain = chainVal ? t('notif.contract.onChain', { chain: chainVal }) : ''
      const share =
        typeof d.estimatedShare === 'string' && d.estimatedShare
          ? t('notif.contract.estShare', { share: d.estimatedShare, sym })
          : ''
      const contractId = typeof d.contractId === 'string' && d.contractId ? d.contractId : null
      return {
        text: t('notif.contract.payment', { name, amount, chain, share }),
        href: contractId ? `/contracts?id=${contractId}` : '/contracts',
      }
    }
    case 'contract_distributed': {
      const name = str(d.contractName, t('notif.contract.defaultName'))
      const rawAmount = str(d.amount, t('notif.contract.defaultAmount'))
      const sym = str(d.tokenSymbol, '')
      const amount = sym ? `${rawAmount} ${sym}` : rawAmount
      const chainVal = str(d.chainLabel, '')
      const chain = chainVal ? t('notif.contract.onChain', { chain: chainVal }) : ''
      const contractId = typeof d.contractId === 'string' && d.contractId ? d.contractId : null
      return {
        text: t('notif.contract.distributed', { name, amount, chain }),
        href: contractId ? `/contracts?id=${contractId}` : '/contracts',
      }
    }
  }
  if (!item.kind.startsWith('studio_')) {
    const fallback = str(d.headline, str(d.message, str(d.title, t('notif.fallback'))))
    return { text: fallback, href: null }
  }
  const design = str(d.designName, t('notif.studio.defaultDesign'))
  const designId = typeof d.designId === 'string' && d.designId ? d.designId : null
  if (item.gone) return { text: t('notif.studio.gone', { design }), href: null }
  const href = designId ? `/studio/${designId}` : null
  // An open invite is answered on the Studio page (or right in the list); once answered and I'm on it, it opens the design
  if (item.kind === 'studio_invite') {
    return {
      text: t('notif.studio.invite', { inviter: str(d.inviterName, t('notif.sender.someone')), design }),
      href: item.open ? '/studio' : href,
    }
  }
  switch (item.kind) {
    case 'studio_prompts': {
      const senders = Array.isArray(d.senders) ? d.senders.filter((s): s is string => typeof s === 'string') : []
      const count = Number(d.count) || 1
      if (count > 1) {
        return { text: t('notif.studio.promptsMany', { senders: senderNames(senders, locale), count, design }), href }
      }
      return { text: t('notif.studio.promptsOne', { senders: senderNames(senders.slice(0, 1), locale), design }), href }
    }
    case 'studio_package_ready':
      return { text: t('notif.studio.packageReady', { piece: packageWord(str(d.category, 'piece')), design }), href }
    case 'studio_owner':
      return { text: t('notif.studio.owner', { design }), href }
    case 'studio_support_note': {
      const count = Number(d.count) || 1
      return {
        text: count > 1 ? t('notif.studio.supportMany', { count, design }) : t('notif.studio.supportOne', { design }),
        href,
      }
    }
    case 'studio_help':
      return { text: t('notif.studio.help', { requester: str(d.requesterName, t('notif.sender.someone')), design }), href }
    default:
      return { text: design, href }
  }
}
