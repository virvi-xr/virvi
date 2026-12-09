/**
 * Extended English UI strings for the notification bell and all 24 in-app notification types (LIV-299).
 */
export const NOTIFICATIONS_EN_MESSAGES = {
  // Bell UI
  'notif.bell.title': 'Notifications',
  'notif.bell.ariaUnread': 'Notifications, {count} unread',
  'notif.bell.markAllRead': 'Mark all read',
  'notif.bell.loadFailed': 'Couldn’t load your notifications.',
  'notif.bell.empty': 'Nothing new.',
  'notif.bell.unreadDot': 'Unread',
  'notif.bell.asRole': 'As {role}',
  'notif.bell.accept': 'Accept',
  'notif.bell.decline': 'Decline',
  'notif.bell.more': 'More',
  'notif.bell.role.owner': 'Owner',
  'notif.bell.role.editor': 'Editor',
  'notif.bell.role.viewer': 'Viewer',

  // Sender list helpers
  'notif.sender.someone': 'Someone',
  'notif.sender.pair': '{a} and {b}',
  'notif.sender.manyOne': '{a}, {b} and 1 other',
  'notif.sender.many': '{a}, {b} and {rest} others',

  // Notification templates
  'notif.sceneUpdate.redeploy': '{scene} can update to Virvi {latest}. Redeploy it to update.',
  'notif.sceneUpdate.sdk': '{scene} can update to Virvi {latest}. Update @virvixr/dcl in its project and deploy it.',
  'notif.sceneUpdate.defaultScene': 'Your scene',
  'notif.sceneUpdate.defaultLatest': 'the latest release',
  'notif.modelTakenDown': 'Virvi took down your model {asset}: {reason}. You can appeal.',
  'notif.modelTakenDown.defaultAsset': 'a model',
  'notif.modelTakenDown.defaultReason': 'see the model for why',
  'notif.modelAppeal.restored': 'Your appeal was accepted: {asset} can be shared again',
  'notif.modelAppeal.rejected': 'Your appeal for {asset} was turned down',
  'notif.modelAppeal.rejectedWithNote': 'Your appeal for {asset} was turned down: {note}',
  'notif.modelAppeal.defaultAsset': 'your model',
  'notif.eventListing.defaultEvent': 'Your event',
  'notif.eventListing.defaultTitle': 'The listing',
  'notif.eventListing.otherPlatform': 'another platform',
  'notif.eventListing.cancelled': "{title} was cancelled on {where}. {event} hasn't changed.",
  'notif.eventListing.moved': "{title} moved on {where}. Check {event}'s times.",
  'notif.streamingMeter.warning':
    "You've used 80% of your streaming allowance this billing period ({remaining} minutes left). Add streaming hours in Settings to avoid interruptions.",
  'notif.streamingMeter.exhausted':
    "You've used 100% of your streaming allowance for this billing period. Add a streaming pack or upgrade your plan in Settings to keep going live.",
  'notif.streamingMeter.liveGrace':
    "Your live stream reached 100% of your streaming allowance for this billing period. You have a {grace}-minute grace period to wrap up or add hours in Settings.",
  'notif.studioPromptMeter.warning':
    "You've used 80% of your Design Studio prompts ({remaining} left). Add a prompt pack anytime to keep building.",
  'notif.studioPromptMeter.exhausted':
    "You've used 100% of your included Design Studio prompts. Grab a prompt pack to keep creating right away.",
  'notif.communityStream.defaultName': 'Your stream',
  'notif.communityStream.editApproved': 'Your edit to {name} is approved and live',
  'notif.communityStream.editRejected': "Your edit to {name} wasn't approved; the approved version stays live{note}",
  'notif.communityStream.approved': 'Your community stream {name} is approved: venues can now show it',
  'notif.communityStream.changes': 'Your community stream {name} needs changes before it can be approved{note}',
  'notif.communityStream.suspended': 'Your community stream {name} was suspended: venues no longer show it{note}',
  'notif.communityStream.rejected': "Your community stream {name} wasn't approved{note}",
  'notif.accountWarning': 'A warning from Virvi about your account: {reason}. If it happens again, your account may be suspended.',
  'notif.accountWarning.defaultReason': 'please follow the Terms',
  'notif.listingHidden':
    "{event} was taken off What's on: {reason}. It's still yours, and still runs. Contact support if you think this is wrong.",
  'notif.listingHidden.defaultReason': 'it broke the rules',
  'notif.backupFailed': "Your automatic backup didn't work: {error} Virvi tries again every 3 hours.",
  'notif.backupFailed.defaultError': 'the storage refused it',
  'notif.proofSecurity.defaultHeadline': 'Virvi Proof security update',
  'notif.contract.defaultName': 'Your split contract',
  'notif.contract.defaultAmount': 'Funds',
  'notif.contract.estShare': ' (your est. share: {share} {sym})',
  'notif.contract.onChain': ' on {chain}',
  'notif.contract.payment': '{name} received {amount}{chain}{share}',
  'notif.contract.distributed': '{name} auto-distributed {amount}{chain} to beneficiaries',
  'notif.proofWelcomeDropPaid': 'Your {amount} MANA Virvi Proof Welcome Drop reached {wallet} on Polygon — view on Polygonscan',
  'notif.fallback': 'New notification',

  // Studio notifications
  'notif.studio.defaultDesign': 'a design',
  'notif.studio.gone': '{design} is no longer shared with you',
  'notif.studio.invite': '{inviter} invited you to {design}',
  'notif.studio.promptsOne': '{senders} sent a prompt on {design}',
  'notif.studio.promptsMany': '{senders} sent {count} prompts on {design}',
  'notif.studio.packageReady': 'The {piece} package for {design} is ready to download',
  'notif.studio.owner': "You're now the owner of {design}",
  'notif.studio.supportOne': 'Virvi support sent you a message on {design}',
  'notif.studio.supportMany': 'Virvi support sent you {count} messages on {design}',
  'notif.studio.help': '{requester} asked for help on {design}',
} as const

export type NotificationMessageKey = keyof typeof NOTIFICATIONS_EN_MESSAGES
