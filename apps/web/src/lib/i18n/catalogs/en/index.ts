import { AUTH_EN_MESSAGES } from './auth'
import { NOTIFICATIONS_EN_MESSAGES } from './notifications'
import { PUBLIC_EN_MESSAGES } from './public'
import { TRUST_COMMUNITY_EN_MESSAGES } from './trust-community'

export const EXTENDED_EN_MESSAGES = {
  ...PUBLIC_EN_MESSAGES,
  ...AUTH_EN_MESSAGES,
  ...NOTIFICATIONS_EN_MESSAGES,
  ...TRUST_COMMUNITY_EN_MESSAGES,
} as const

export type ExtendedMessageKey = keyof typeof EXTENDED_EN_MESSAGES
