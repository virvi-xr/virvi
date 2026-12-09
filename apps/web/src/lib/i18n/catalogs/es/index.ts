import type { ExtendedMessageKey } from '../en'
import { AUTH_ES_MESSAGES } from './auth'
import { NOTIFICATIONS_ES_MESSAGES } from './notifications'
import { PUBLIC_ES_MESSAGES } from './public'

export const EXTENDED_ES_MESSAGES = {
  ...PUBLIC_ES_MESSAGES,
  ...AUTH_ES_MESSAGES,
  ...NOTIFICATIONS_ES_MESSAGES,
} as const satisfies Record<ExtendedMessageKey, string>
