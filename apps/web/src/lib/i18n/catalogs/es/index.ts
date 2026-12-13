import type { ExtendedMessageKey } from '../en'
import { AUTH_ES_MESSAGES } from './auth'
import { COMMUNITY_PUBLIC_ES_MESSAGES } from './community-public'
import { DASHBOARD_ADMIN_ES_MESSAGES } from './dashboard-admin'
import { DASHBOARD_ADMIN_PAGES_ES_MESSAGES } from './dashboard-admin-pages'
import { DASHBOARD_ANALYTICS_ES_MESSAGES } from './dashboard-analytics'
import { DASHBOARD_ASSISTANT_ES_MESSAGES } from './dashboard-assistant'
import { DASHBOARD_BEATS_ES_MESSAGES } from './dashboard-beats'
import { DASHBOARD_CONTRACTS_ES_MESSAGES } from './dashboard-contracts'
import { DASHBOARD_EVENTS_ES_MESSAGES } from './dashboard-events'
import { DASHBOARD_IDENTITY_ES_MESSAGES } from './dashboard-identity'
import { DASHBOARD_ITEM_HOLDERS_ES_MESSAGES } from './dashboard-item-holders'
import { DASHBOARD_LIBRARY_ES_MESSAGES } from './dashboard-library'
import { DASHBOARD_REWARDS_ES_MESSAGES } from './dashboard-rewards'
import { DASHBOARD_SETTINGS_ES_MESSAGES } from './dashboard-settings'
import { DASHBOARD_SPACES_ES_MESSAGES } from './dashboard-spaces'
import { DASHBOARD_STREAMING_ES_MESSAGES } from './dashboard-streaming'
import { DASHBOARD_STUDIO_ES_MESSAGES } from './dashboard-studio'
import { DASHBOARD_STUDIO_TOOLS_ES_MESSAGES } from './dashboard-studio-tools'
import { DASHBOARD_STUDIO_WORKSPACE_ES_MESSAGES } from './dashboard-studio-workspace'
import { EVENTS_BEATS_CITIES_ES_MESSAGES } from './events-beats-cities'
import { NOTIFICATIONS_ES_MESSAGES } from './notifications'
import { PROOF_PUBLIC_ES_MESSAGES } from './proof-public'
import { PUBLIC_ES_MESSAGES } from './public'
import { SCENE_EDITOR_ES_MESSAGES } from './scene-editor'
import { SCENE_EDITOR_CORE_ES_MESSAGES } from './scene-editor-core'
import { SCENE_EDITOR_PANELS_ES_MESSAGES } from './scene-editor-panels'
import { TRUST_COMMUNITY_ES_MESSAGES } from './trust-community'
import { TRUST_PROOF_PROFILE_ES_MESSAGES } from './trust-proof-profile'

export const EXTENDED_ES_MESSAGES = {
  ...PUBLIC_ES_MESSAGES,
  ...AUTH_ES_MESSAGES,
  ...NOTIFICATIONS_ES_MESSAGES,
  ...TRUST_COMMUNITY_ES_MESSAGES,
  ...PROOF_PUBLIC_ES_MESSAGES,
  ...COMMUNITY_PUBLIC_ES_MESSAGES,
  ...EVENTS_BEATS_CITIES_ES_MESSAGES,
  ...TRUST_PROOF_PROFILE_ES_MESSAGES,
  ...DASHBOARD_STREAMING_ES_MESSAGES,
  ...DASHBOARD_EVENTS_ES_MESSAGES,
  ...DASHBOARD_SPACES_ES_MESSAGES,
  ...SCENE_EDITOR_ES_MESSAGES,
  ...SCENE_EDITOR_PANELS_ES_MESSAGES,
  ...SCENE_EDITOR_CORE_ES_MESSAGES,
  ...DASHBOARD_LIBRARY_ES_MESSAGES,
  ...DASHBOARD_ANALYTICS_ES_MESSAGES,
  ...DASHBOARD_ASSISTANT_ES_MESSAGES,
  ...DASHBOARD_STUDIO_ES_MESSAGES,
  ...DASHBOARD_STUDIO_WORKSPACE_ES_MESSAGES,
  ...DASHBOARD_STUDIO_TOOLS_ES_MESSAGES,
  ...DASHBOARD_REWARDS_ES_MESSAGES,
  ...DASHBOARD_BEATS_ES_MESSAGES,
  ...DASHBOARD_IDENTITY_ES_MESSAGES,
  ...DASHBOARD_ITEM_HOLDERS_ES_MESSAGES,
  ...DASHBOARD_CONTRACTS_ES_MESSAGES,
  ...DASHBOARD_SETTINGS_ES_MESSAGES,
  ...DASHBOARD_ADMIN_ES_MESSAGES,
  ...DASHBOARD_ADMIN_PAGES_ES_MESSAGES,
} as const satisfies Record<ExtendedMessageKey, string>
