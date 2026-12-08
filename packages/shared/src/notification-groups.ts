/**
 * Notification groups & per-channel preferences (LIV-30).
 * Invitations, moderation takedowns/appeals, backup failures, and Virvi Proof security alerts are
 * always delivered and are therefore outside these mutable groups.
 */
export const NOTIFICATION_GROUPS = [
  {
    id: 'studio',
    label: 'Design Studio activity',
    description: 'Prompts and notes on designs you share, finished packages, help requests and ownership changes',
    kinds: ['studio_prompts', 'studio_package_ready', 'studio_owner', 'studio_support_note', 'studio_help'],
    supportsInWorld: false,
  },
  {
    id: 'scene_updates',
    label: 'Scene updates',
    description: 'When a new Virvi release is out for a scene you host',
    kinds: ['scene_update'],
    supportsInWorld: false,
  },
  {
    id: 'rewards',
    label: 'BEATs and giveaways',
    description: 'When a BEAT or a giveaway item reaches your wallet',
    kinds: ['beat_minted', 'giveaway_sent'],
    supportsInWorld: true,
  },
  {
    id: 'linked_events',
    label: 'Events elsewhere',
    description: 'When a listing on another platform that one of your events is linked to moves or is cancelled',
    kinds: ['event_listing_changed'],
    supportsInWorld: false,
  },
  {
    id: 'dcl_streams',
    label: 'Decentraland streams',
    description: "Before Decentraland's 4-hour limit stops your stream, when it does, and before your stream key expires",
    kinds: ['dcl_stream_ending', 'dcl_stream_stopped', 'dcl_stream_key_expiring', 'dcl_stream_key_expired'],
    supportsInWorld: true,
  },
  {
    id: 'contracts',
    label: 'Contract payments',
    description: 'When a split or waterfall contract you receive from gets paid or automatically distributes funds',
    kinds: ['contract_payment', 'contract_distributed'],
    supportsInWorld: false,
  },
] as const

export type NotificationGroupId = (typeof NOTIFICATION_GROUPS)[number]['id']

export type NotificationEmailMode = 'off' | 'instant' | 'daily'

export interface NotificationGroupChannels {
  inApp: boolean
  inWorld: boolean
  email: NotificationEmailMode
}

export type NotificationChannelPrefs = Partial<Record<NotificationGroupId, Partial<NotificationGroupChannels>>>

export interface NotificationGroupPreferenceView {
  id: NotificationGroupId
  label: string
  description: string
  /** Backwards-compatible alias for `inApp`. */
  on: boolean
  inApp: boolean
  inWorld: boolean
  supportsInWorld: boolean
  email: NotificationEmailMode
}

export const DEFAULT_NOTIFICATION_CHANNELS: NotificationGroupChannels = {
  inApp: true,
  inWorld: true,
  email: 'daily',
}

export const isNotificationEmailMode = (v: unknown): v is NotificationEmailMode =>
  v === 'off' || v === 'instant' || v === 'daily'

/** The group a notice kind belongs to, or null for one that is always shown. */
export function notificationGroupOf(kind: string): NotificationGroupId | null {
  return NOTIFICATION_GROUPS.find((g) => (g.kinds as readonly string[]).includes(kind))?.id ?? null
}

export const isNotificationGroup = (v: unknown): v is NotificationGroupId => NOTIFICATION_GROUPS.some((g) => g.id === v)

/** Resolves effective per-channel preferences for one group, honoring legacy `muted` rows. */
export function resolveGroupChannels(
  group: NotificationGroupId,
  muted: readonly string[],
  channels?: NotificationChannelPrefs | null,
): NotificationGroupChannels {
  const override = channels?.[group]
  const legacyMuted = muted.includes(group)
  const inApp = typeof override?.inApp === 'boolean' ? override.inApp : !legacyMuted
  const inWorld = typeof override?.inWorld === 'boolean' ? override.inWorld : !legacyMuted
  const email: NotificationEmailMode = isNotificationEmailMode(override?.email)
    ? override.email
    : legacyMuted
      ? 'off'
      : DEFAULT_NOTIFICATION_CHANNELS.email
  return { inApp, inWorld, email }
}
