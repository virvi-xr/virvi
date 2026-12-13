import { AUTH_EN_MESSAGES } from './auth'
import { COMMUNITY_PUBLIC_EN_MESSAGES } from './community-public'
import { DASHBOARD_ADMIN_EN_MESSAGES } from './dashboard-admin'
import { DASHBOARD_ADMIN_PAGES_EN_MESSAGES } from './dashboard-admin-pages'
import { DASHBOARD_ANALYTICS_EN_MESSAGES } from './dashboard-analytics'
import { DASHBOARD_ASSISTANT_EN_MESSAGES } from './dashboard-assistant'
import { DASHBOARD_BEATS_EN_MESSAGES } from './dashboard-beats'
import { DASHBOARD_CONTRACTS_EN_MESSAGES } from './dashboard-contracts'
import { DASHBOARD_EVENTS_EN_MESSAGES } from './dashboard-events'
import { DASHBOARD_IDENTITY_EN_MESSAGES } from './dashboard-identity'
import { DASHBOARD_ITEM_HOLDERS_EN_MESSAGES } from './dashboard-item-holders'
import { DASHBOARD_LIBRARY_EN_MESSAGES } from './dashboard-library'
import { DASHBOARD_REWARDS_EN_MESSAGES } from './dashboard-rewards'
import { DASHBOARD_SETTINGS_EN_MESSAGES } from './dashboard-settings'
import { DASHBOARD_SPACES_EN_MESSAGES } from './dashboard-spaces'
import { DASHBOARD_STREAMING_EN_MESSAGES } from './dashboard-streaming'
import { DASHBOARD_STUDIO_EN_MESSAGES } from './dashboard-studio'
import { DASHBOARD_STUDIO_TOOLS_EN_MESSAGES } from './dashboard-studio-tools'
import { DASHBOARD_STUDIO_WORKSPACE_EN_MESSAGES } from './dashboard-studio-workspace'
import { EVENTS_BEATS_CITIES_EN_MESSAGES } from './events-beats-cities'
import { NOTIFICATIONS_EN_MESSAGES } from './notifications'
import { PROOF_PUBLIC_EN_MESSAGES } from './proof-public'
import { PUBLIC_EN_MESSAGES } from './public'
import { SCENE_EDITOR_EN_MESSAGES } from './scene-editor'
import { SCENE_EDITOR_CORE_EN_MESSAGES } from './scene-editor-core'
import { SCENE_EDITOR_PANELS_EN_MESSAGES } from './scene-editor-panels'
import { TRUST_COMMUNITY_EN_MESSAGES } from './trust-community'
import { TRUST_PROOF_PROFILE_EN_MESSAGES } from './trust-proof-profile'

export const EXTENDED_EN_MESSAGES = {
  ...PUBLIC_EN_MESSAGES,
  ...AUTH_EN_MESSAGES,
  ...NOTIFICATIONS_EN_MESSAGES,
  ...TRUST_COMMUNITY_EN_MESSAGES,
  ...PROOF_PUBLIC_EN_MESSAGES,
  ...COMMUNITY_PUBLIC_EN_MESSAGES,
  ...EVENTS_BEATS_CITIES_EN_MESSAGES,
  ...TRUST_PROOF_PROFILE_EN_MESSAGES,
  ...DASHBOARD_STREAMING_EN_MESSAGES,
  ...DASHBOARD_EVENTS_EN_MESSAGES,
  ...DASHBOARD_SPACES_EN_MESSAGES,
  ...SCENE_EDITOR_EN_MESSAGES,
  ...SCENE_EDITOR_PANELS_EN_MESSAGES,
  ...SCENE_EDITOR_CORE_EN_MESSAGES,
  ...DASHBOARD_LIBRARY_EN_MESSAGES,
  ...DASHBOARD_ANALYTICS_EN_MESSAGES,
  ...DASHBOARD_ASSISTANT_EN_MESSAGES,
  ...DASHBOARD_STUDIO_EN_MESSAGES,
  ...DASHBOARD_STUDIO_WORKSPACE_EN_MESSAGES,
  ...DASHBOARD_STUDIO_TOOLS_EN_MESSAGES,
  ...DASHBOARD_REWARDS_EN_MESSAGES,
  ...DASHBOARD_BEATS_EN_MESSAGES,
  ...DASHBOARD_IDENTITY_EN_MESSAGES,
  ...DASHBOARD_ITEM_HOLDERS_EN_MESSAGES,
  ...DASHBOARD_CONTRACTS_EN_MESSAGES,
  ...DASHBOARD_SETTINGS_EN_MESSAGES,
  ...DASHBOARD_ADMIN_EN_MESSAGES,
  ...DASHBOARD_ADMIN_PAGES_EN_MESSAGES,
} as const

export type ExtendedMessageKey = keyof typeof EXTENDED_EN_MESSAGES
