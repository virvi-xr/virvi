import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  jsonb,
  timestamp,
  primaryKey,
  pgEnum,
  customType,
  index,
  uniqueIndex,
  check,
  bigserial,
  real,
  smallint,
  date,
  doublePrecision,
  bigint,
  numeric,
  pgSequence,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { relations, sql } from 'drizzle-orm'
import type { VenueRules, Vec3, RoomScanLayout, Plot, RaffleMode, RaffleStatus, BeatChain, BeatLocationType, BeatStatus, BeatClaimStatus, BeatClaimSource, BeatArcKind, ArDevicePurpose, EditArea, BeatReissueStatus, BeatReissueLoss, BeatReissueItemState, BeatReissueFileStatus, GiveawayChain, GiveawayClaimStatus, GiveawayPauseReason, GiveawayMintState, SignInMethod, ShowItem, PrivacyButtonConfig } from '@virvixr/shared'
import type { PoolEntry } from '../raffles/draw.js'

// ── Enums ────────────────────────────────────────────────────────────────────

export const userRoleEnum = pgEnum('user_role', ['admin', 'creator', 'viewer'])
export const authMethodTypeEnum = pgEnum('auth_method_type', ['email', 'wallet', 'oauth'])
export const collaboratorRoleEnum = pgEnum('collaborator_role', ['owner', 'editor', 'viewer'])
export const elementTypeEnum = pgEnum('element_type', [
  'image',
  'video',
  'nft',
  'sound',
  'widget',
  'custom',
  'model',
  'ad_space',
  // Giveaway kiosks
  'claim_point',
])

export const orgRoleEnum = pgEnum('org_role', ['owner', 'admin', 'member'])
export const inviteStatusEnum = pgEnum('invite_status', ['pending', 'accepted', 'declined', 'expired'])

// ── Organizations ───────────────────────────────────────────────────────────

export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  billingOwnerId: uuid('billing_owner_id'), // set after users table exists via migration
  logoUrl: text('logo_url'),
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  /**
   * LIV-83: when the organization was deleted. The row stays (so its events, media and streaming servers don't cascade
   * away while its scenes can still be restored) and is hidden everywhere; the purge removes it once none of its scenes
   * is left deleted.
   */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
})

export const organizationsRelations = relations(organizations, ({ one, many }) => ({
  members: many(orgMembers),
  scenes: many(scenes),
  mediaAssets: many(mediaAssets),
  events: many(events),
  giveaways: many(giveaways),
  subscriptions: many(subscriptions),
}))

// ── Organization Members ────────────────────────────────────────────────────

export const orgMembers = pgTable(
  'org_members',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: orgRoleEnum('role').notNull().default('member'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.orgId, table.userId] }),
  }),
)

export const orgMembersRelations = relations(orgMembers, ({ one }) => ({
  org: one(organizations, {
    fields: [orgMembers.orgId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [orgMembers.userId],
    references: [users.id],
  }),
}))

// ── Organization Invites ────────────────────────────────────────────────────

export const orgInvites = pgTable('org_invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  role: orgRoleEnum('role').notNull().default('member'),
  invitedBy: uuid('invited_by')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  status: inviteStatusEnum('status').notNull().default('pending'),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const orgInvitesRelations = relations(orgInvites, ({ one }) => ({
  org: one(organizations, {
    fields: [orgInvites.orgId],
    references: [organizations.id],
  }),
  inviter: one(users, {
    fields: [orgInvites.invitedBy],
    references: [users.id],
  }),
}))

// ── Users ────────────────────────────────────────────────────────────────────

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  displayName: text('display_name').notNull(),
  email: text('email'),
  /** When `email` was confirmed by a link sent to it, or by a provider that verifies it (LIV-161); null when unconfirmed. */
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  role: userRoleEnum('role').notNull().default('creator'),
  activeOrgId: uuid('active_org_id'), // current org context (FK added via migration to avoid circular)
  isTrial: boolean('is_trial').notNull().default(false), // signed-out visitor's Design Studio trial; cleared on conversion
  trialLastActiveAt: timestamp('trial_last_active_at', { withTimezone: true }),
  trialIpHash: text('trial_ip_hash'),
  trialDeviceHash: text('trial_device_hash'),
  /** Scene imports this trial has started, failed ones included (TRIAL_IMPORTS caps it; reserveTrialImport). */
  trialImports: integer('trial_imports').notNull().default(0),
  /** When the account hid the getting-started checklist (LIV-37); null shows it until every step is done. */
  onboardingDismissedAt: timestamp('onboarding_dismissed_at', { withTimezone: true }),
  /** LIV-34: a site admin suspended the account: it can't sign in or use the API, and its listings leave What's on. */
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  suspendedReason: text('suspended_reason'),
  /** Account-wide default visibility & screen position for the in-scene Privacy button (null = built-in default). */
  privacyButtonDefault: jsonb('privacy_button_default').$type<PrivacyButtonConfig | null>(),
  /** Preferred UI & notification language (LIV-28: BCP-47 tag from SUPPORTED_LOCALES; null = follow browser). */
  locale: text('locale'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // the trial sweep's scan: idle trials, oldest first
  trialIdleIdx: index('users_trial_idle_idx').on(t.trialLastActiveAt, t.id).where(sql`${t.isTrial}`),
}))

export const usersRelations = relations(users, ({ one, many }) => ({
  authMethods: many(userAuthMethods),
  scenes: many(scenes),
  collaborations: many(sceneCollaborators),
  mediaAssets: many(mediaAssets),
  orgMemberships: many(orgMembers),
  activeOrg: one(organizations, {
    fields: [users.activeOrgId],
    references: [organizations.id],
  }),
}))

// ── User Auth Methods ────────────────────────────────────────────────────────

export const userAuthMethods = pgTable('user_auth_methods', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  type: authMethodTypeEnum('type').notNull(),
  identifier: text('identifier').notNull(),
  credentialHash: text('credential_hash'),
  metadata: jsonb('metadata'),
  // When and by which session this method was linked to the account (LIV-11 reissue provenance). linked_at null means
  // created_at (a row from before this was recorded, or a first sign-in); linked_by is `{ method: 'unknown' }` for those
  linkedAt: timestamp('linked_at', { withTimezone: true }),
  linkedBy: jsonb('linked_by').$type<LinkedBy>().notNull().default(sql`'{"method":"unknown"}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** How a wallet came onto an account: the sign-in method of the session that did it, with its wallet or email. */
export type LinkedBy = {
  method: SignInMethod
  /** sign_up: the account was made by signing in with it; link: an account session linked it; visitor: moved from an
   * in-world visitor account; trial: a trial converted with it. */
  how?: 'sign_up' | 'link' | 'visitor' | 'trial'
  wallet?: string | null
  email?: string | null
}

export const userAuthMethodsRelations = relations(userAuthMethods, ({ one }) => ({
  user: one(users, {
    fields: [userAuthMethods.userId],
    references: [users.id],
  }),
}))

// ── Scenes ───────────────────────────────────────────────────────────────────

export const scenes = pgTable('scenes', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  thumbnailUrl: text('thumbnail_url'),
  /** The stored thumbnail (LIV-88), `scenes/<id>/thumbnail-<hash>.<ext>`; null when none. */
  thumbnailKey: text('thumbnail_key'),
  /** Its size, counted towards the owner's storage quota. */
  thumbnailBytes: integer('thumbnail_bytes'),
  /**
   * Where the thumbnail came from (LIV-89): 'upload' (set in Virvi; deployed as display.navmapThumbnail) or 'import'
   * (the imported scene's own navmapThumbnail; never deployed by Virvi, replaced by a re-import). Null when there is
   * none, and on LIV-88's thumbnails from before it was recorded, which are uploads (entrypoint.sh backfills them).
   */
  thumbnailSource: text('thumbnail_source').$type<'upload' | 'import'>(),
  activePresetId: uuid('active_preset_id'),
  /** LIV-256: the scene code version that deploys to Decentraland (its bundle replaces the runtime's bin/index.js); null: none. */
  codeVersion: integer('code_version'),
  /**
   * LIV-33: the newest Decentraland HUD release seen calling for this scene (x-virvi-hud-version), and when a
   * Decentraland HUD last called. Seen with no version: a HUD released before the header existed, so it is behind
   */
  /** LIV-158: who may write the scene's state (scene_state): 'staff' (editors) or 'everyone' (any visitor's scene code). */
  stateWrites: text('state_writes').$type<'staff' | 'everyone'>().notNull().default('staff'),
  /** LIV-163: the highest content rating of community stream its screens may show. */
  communityMaxRating: text('community_max_rating').$type<'all' | 'teen' | 'mature'>().notNull().default('all'),
  /** Per-scene override for the in-scene Privacy button visibility & screen position (null = inherit account default). */
  privacyButton: jsonb('privacy_button').$type<PrivacyButtonConfig | null>(),
  dclHudVersion: text('dcl_hud_version'),
  dclHudSeenAt: timestamp('dcl_hud_seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  /**
   * LIV-83: when the scene was deleted; null while it is live. A deleted scene is hidden everywhere (scenes/deleted.ts)
   * and restorable for 30 days, then the purge sweep removes it for good.
   */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
  /**
   * Set when the scene was deleted with its organization (the org row is kept, marked deleted, until the purge; org_id
   * is cleared): the org it belonged to, and the users who may restore it besides its owner, the org's owners and
   * admins at the time. A restore makes the scene the restorer's own personal scene.
   */
  deletedOrgId: uuid('deleted_org_id'),
  restorerIds: uuid('restorer_ids').array(),
  /** Set while a purge is destroying the scene's hosted worlds (LIV-83): a restore is refused meanwhile. */
  purgingAt: timestamp('purging_at', { withTimezone: true }),
}, (t) => ({
  deletedIdx: index('scenes_deleted_at_idx').on(t.deletedAt).where(sql`deleted_at IS NOT NULL`),
}))

export const scenesRelations = relations(scenes, ({ one, many }) => ({
  org: one(organizations, {
    fields: [scenes.orgId],
    references: [organizations.id],
  }),
  owner: one(users, {
    fields: [scenes.ownerId],
    references: [users.id],
  }),
  presets: many(scenePresets),
  collaborators: many(sceneCollaborators),
}))

// ── Scene Presets ────────────────────────────────────────────────────────────

export const scenePresets = pgTable('scene_presets', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  locale: text('locale'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const scenePresetsRelations = relations(scenePresets, ({ one, many }) => ({
  scene: one(scenes, {
    fields: [scenePresets.sceneId],
    references: [scenes.id],
  }),
  elements: many(sceneElements),
}))

// ── Scene Elements ───────────────────────────────────────────────────────────

export const sceneElements = pgTable('scene_elements', {
  id: uuid('id').primaryKey().defaultRandom(),
  presetId: uuid('preset_id')
    .notNull()
    .references(() => scenePresets.id, { onDelete: 'cascade' }),
  type: elementTypeEnum('type').notNull(),
  name: text('name').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  customId: text('custom_id'),
  customRendering: boolean('custom_rendering').notNull().default(false),
  clickEvent: jsonb('click_event'),
  properties: jsonb('properties'),
  clonedFromId: uuid('cloned_from_id'), // set when copied into a booking preset
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const sceneElementsRelations = relations(sceneElements, ({ one, many }) => ({
  preset: one(scenePresets, {
    fields: [sceneElements.presetId],
    references: [scenePresets.id],
  }),
  instances: many(sceneElementInstances),
}))

// ── Scene Element Instances ──────────────────────────────────────────────────

export const sceneElementInstances = pgTable('scene_element_instances', {
  id: uuid('id').primaryKey().defaultRandom(),
  elementId: uuid('element_id')
    .notNull()
    .references(() => sceneElements.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  customId: text('custom_id'),
  customRendering: boolean('custom_rendering').notNull().default(false),
  position: jsonb('position'),
  rotation: jsonb('rotation'),
  scale: jsonb('scale'),
  clickEvent: jsonb('click_event'),
  parentInstanceId: uuid('parent_instance_id'),
  withCollisions: boolean('with_collisions').notNull().default(false),
  properties: jsonb('properties'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const sceneElementInstancesRelations = relations(sceneElementInstances, ({ one }) => ({
  element: one(sceneElements, {
    fields: [sceneElementInstances.elementId],
    references: [sceneElements.id],
  }),
  parentInstance: one(sceneElementInstances, {
    fields: [sceneElementInstances.parentInstanceId],
    references: [sceneElementInstances.id],
  }),
}))

// ── Scene Collaborators ──────────────────────────────────────────────────────

export const sceneCollaborators = pgTable(
  'scene_collaborators',
  {
    sceneId: uuid('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: collaboratorRoleEnum('role').notNull().default('viewer'),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sceneId, table.userId] }),
  }),
)

export const sceneCollaboratorsRelations = relations(sceneCollaborators, ({ one }) => ({
  scene: one(scenes, {
    fields: [sceneCollaborators.sceneId],
    references: [scenes.id],
  }),
  user: one(users, {
    fields: [sceneCollaborators.userId],
    references: [users.id],
  }),
}))

// ── Analytics ────────────────────────────────────────────────────────────────

export const analyticsSceneKindEnum = pgEnum('analytics_scene_kind', ['parcels', 'world', 'preview', 'hyperfy', 'ar'])
export const analyticsClaimStatusEnum = pgEnum('analytics_claim_status', ['active', 'lapsed'])

export const analyticsScenes = pgTable('analytics_scenes', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: analyticsSceneKindEnum('kind').notNull(),
  locationKey: text('location_key').notNull().unique(),
  realm: text('realm').notNull(),
  baseParcel: text('base_parcel'),
  parcels: text('parcels').array().notNull().default(sql`'{}'::text[]`),
  worldName: text('world_name'),
  activeEntityId: text('active_entity_id'),
  title: text('title'),
  salt: text('salt').notNull(), // 64 hex chars; never sent to clients
  claimedByUserId: uuid('claimed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  claimStatus: analyticsClaimStatusEnum('claim_status'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  lapsedAt: timestamp('lapsed_at', { withTimezone: true }),
  virviSceneId: uuid('virvi_scene_id').references(() => scenes.id, { onDelete: 'set null' }),
  walletVisibility: boolean('wallet_visibility').notNull().default(false),
  isPreview: boolean('is_preview').notNull().default(false),
  verifiedSessionShare: real('verified_session_share').notNull().default(0),
  lastEntityCheckAt: timestamp('last_entity_check_at', { withTimezone: true }),
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  virviSceneIdx: index('analytics_scenes_virvi_scene_idx').on(t.virviSceneId),
  claimerIdx: index('analytics_scenes_claimer_idx').on(t.claimedByUserId),
  lastActivityIdx: index('analytics_scenes_last_activity_idx').on(t.lastActivityAt),
}))

export const analyticsSessions = pgTable('analytics_sessions', {
  id: uuid('id').primaryKey(), // client-generated session id
  sceneId: uuid('scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  visitorHash: text('visitor_hash').notNull(),
  wallet: text('wallet'),
  displayName: text('display_name'),
  isGuest: boolean('is_guest').notNull().default(false),
  verified: boolean('verified').notNull().default(false),
  platform: text('platform'),
  device: text('device'),
  realm: text('realm'),
  country: text('country'),
  cameraMode: text('camera_mode'),
  isReturning: boolean('is_returning').notNull().default(false),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  durationSec: integer('duration_sec').notNull().default(0),
  eventCount: integer('event_count').notNull().default(0),
}, (t) => ({
  sceneStartIdx: index('analytics_sessions_scene_started_idx').on(t.sceneId, t.startedAt),
  sceneSeenIdx: index('analytics_sessions_scene_seen_idx').on(t.sceneId, t.lastSeenAt),
  sceneVisitorIdx: index('analytics_sessions_scene_visitor_idx').on(t.sceneId, t.visitorHash),
  // Session-close sweep: open sessions by last_seen_at.
  openSeenIdx: index('analytics_sessions_open_seen_idx').on(t.lastSeenAt).where(sql`ended_at is null`),
}))

export const analyticsEvents = pgTable('analytics_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  sceneId: uuid('scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  sessionId: uuid('session_id').notNull(),
  seq: integer('seq').notNull(),
  visitorHash: text('visitor_hash').notNull(),
  type: text('type').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  verified: boolean('verified').notNull().default(false),
  data: jsonb('data'),
}, (t) => ({
  sessionSeqUq: uniqueIndex('analytics_events_session_seq_uq').on(t.sessionId, t.seq),
  sceneTimeIdx: index('analytics_events_scene_time_idx').on(t.sceneId, t.occurredAt),
}))

export const analyticsPositions = pgTable('analytics_positions', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  sceneId: uuid('scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  sessionId: uuid('session_id').notNull(),
  seq: integer('seq').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  x: real('x').notNull(),
  y: real('y').notNull(),
  z: real('z').notNull(),
  heading: smallint('heading').notNull().default(0),
  moving: boolean('moving').notNull().default(false),
}, (t) => ({
  sessionSeqUq: uniqueIndex('analytics_positions_session_seq_uq').on(t.sessionId, t.seq),
  sceneTimeIdx: index('analytics_positions_scene_time_idx').on(t.sceneId, t.occurredAt),
}))

export const analyticsDirtyHours = pgTable('analytics_dirty_hours', {
  sceneId: uuid('scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  hour: timestamp('hour', { withTimezone: true }).notNull(),
}, (t) => ({ pk: primaryKey({ columns: [t.sceneId, t.hour] }) }))

export const analyticsJobRuns = pgTable('analytics_job_runs', {
  name: text('name').primaryKey(),
  lastRunDay: date('last_run_day').notNull(),
})

export const analyticsRollupHourly = pgTable('analytics_rollup_hourly', {
  sceneId: uuid('scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  hour: timestamp('hour', { withTimezone: true }).notNull(),
  sessions: integer('sessions').notNull().default(0),
  uniqueVisitors: integer('unique_visitors').notNull().default(0),
  newVisitors: integer('new_visitors').notNull().default(0),
  returningVisitors: integer('returning_visitors').notNull().default(0),
  verifiedSessions: integer('verified_sessions').notNull().default(0),
  peakConcurrency: integer('peak_concurrency').notNull().default(0),
  dwellAvgSec: integer('dwell_avg_sec').notNull().default(0),
  dwellP50Sec: integer('dwell_p50_sec').notNull().default(0),
  dwellP90Sec: integer('dwell_p90_sec').notNull().default(0),
  interactions: jsonb('interactions').notNull().default({}),
  video: jsonb('video').notNull().default({}),
  /** Plays started per sound, by its name (LIV-38; @virvixr/dcl 2.23.0+) */
  sound: jsonb('sound').notNull().default({}),
  emotes: jsonb('emotes').notNull().default({}),
  countries: jsonb('countries').notNull().default({}),
  platforms: jsonb('platforms').notNull().default({}),
  cameraModes: jsonb('camera_modes').notNull().default({}),
}, (t) => ({ pk: primaryKey({ columns: [t.sceneId, t.hour] }) }))

export const analyticsHeatmapDaily = pgTable('analytics_heatmap_daily', {
  sceneId: uuid('scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  cellX: smallint('cell_x').notNull(),
  cellZ: smallint('cell_z').notNull(),
  /**
   * The floor band (LIV-85, `heightBand` in @virvixr/shared: 2 m bands of feet height, 0 = ground floor).
   * Null for days rolled up before heights were recorded: drawn at ground level, labelled "height not recorded".
   */
  cellY: smallint('cell_y'),
  dwellSec: integer('dwell_sec').notNull().default(0),
  visits: integer('visits').notNull().default(0),
}, (t) => ({
  // Was the primary key (scene_id, day, cell_x, cell_z); cell_y is nullable, so a unique index instead. Only days rolled up
  // before LIV-85 have null heights, and nothing writes those again, so the usual NULLS DISTINCT is enough (drizzle-kit
  // 0.31 can't read NULLS NOT DISTINCT back and would re-add it on every push). scripts/pre-push-upgrade.mjs swaps the
  // keys before push (and entrypoint.sh's fallback repeats it).
  cellUq: uniqueIndex('analytics_heatmap_daily_cell_uq').on(t.sceneId, t.day, t.cellX, t.cellZ, t.cellY),
}))

export const analyticsCopresenceDaily = pgTable('analytics_copresence_daily', {
  sceneId: uuid('scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  visitorA: text('visitor_a').notNull(),
  visitorB: text('visitor_b').notNull(),
  overlapSec: integer('overlap_sec').notNull(),
}, (t) => ({ pk: primaryKey({ columns: [t.sceneId, t.day, t.visitorA, t.visitorB] }) }))

// ── Events ───────────────────────────────────────────────────────────────────

/**
 * LIV-90: an iCal (.ics) feed of events on another platform (a VRChat group, Second Life, a community calendar). A feed
 * is its adder's own; a site admin can make one public, so everyone's Discover tab shows it.
 */
export const eventFeeds = pgTable('event_feeds', {
  id: uuid('id').primaryKey().defaultRandom(),
  url: text('url').notNull(),
  name: text('name').notNull(),
  platform: text('platform').notNull().default('other'),
  addedBy: uuid('added_by').references(() => users.id, { onDelete: 'cascade' }),
  public: boolean('public').notNull().default(false),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * LIV-90: an event on another platform, kept in step by the 15-minute sync. `sourceKey` is 'decentraland' or 'feed:<id>';
 * an event gone from its source is marked cancelled, not deleted, so links to it hold. A recurring event keeps its next
 * occurrence.
 */
export const externalEvents = pgTable('external_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  sourceKey: text('source_key').notNull(),
  platform: text('platform').notNull(), // 'decentraland', 'vrchat', 'secondlife', 'other'
  feedId: uuid('feed_id').references(() => eventFeeds.id, { onDelete: 'cascade' }),
  externalId: text('external_id').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  imageUrl: text('image_url'),
  location: text('location'), // "-22,104", a world name, an address
  url: text('url'), // where "Go there" opens
  organiser: text('organiser'),
  categories: text('categories').array().notNull().default(sql`'{}'::text[]`),
  attendees: integer('attendees'),
  /** 'pending': published from Virvi and waiting for the platform's approval (the sync makes it active once listed). */
  status: text('status').$type<'active' | 'cancelled' | 'pending'>().notNull().default('active'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sourceIdx: uniqueIndex('external_events_source_uq').on(t.sourceKey, t.externalId),
  startIdx: index('external_events_starts_idx').on(t.startsAt),
}))

export type MetaversePlatformCategory =
  | 'virvi'
  | 'web3'
  | 'webxr'
  | 'vr'
  | 'gaming'
  | 'spatial'
  | 'stream'
  | 'physical'
  | 'custom'

export interface EventLocationMetadata {
  kind?: 'parcels' | 'world' | 'slurl' | 'url' | 'physical'
  x?: number
  y?: number
  worldName?: string
  address?: string
  city?: string
}

export const metaversePlatforms = pgTable('metaverse_platforms', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  category: text('category').$type<MetaversePlatformCategory>().notNull().default('custom'),
  homepageUrl: text('homepage_url'),
  iconUrl: text('icon_url'),
  accentColor: text('accent_color'),
  joinUrlTemplate: text('join_url_template'),
  joinHint: text('join_hint'),
  verified: boolean('verified').notNull().default(false),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  verifiedIdx: index('metaverse_platforms_verified_idx').on(t.verified),
  creatorIdx: index('metaverse_platforms_creator_idx').on(t.createdByUserId),
}))

export const events = pgTable('events', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  startTime: timestamp('start_time', { withTimezone: true }),
  endTime: timestamp('end_time', { withTimezone: true }),
  timezone: text('timezone').default('UTC'),
  /** Listed on the public What's on board (LIV-244): off until the owner turns it on. */
  listedPublic: boolean('listed_public').notNull().default(false),
  /** Where visitors go, when Virvi can't tell from the event's scenes (a self-run Hyperfy world, a stream page). https only. */
  goUrl: text('go_url'),
  /** Event cover image (LIV-289): 2:1 landscape (1340x670 recommended, Decentraland-compatible). */
  imageUrl: text('image_url'),
  imageKey: text('image_key'),
  imageWidth: integer('image_width'),
  imageHeight: integer('image_height'),
  /** Optional vertical/portrait cover image variant for mobile cards. */
  imageVerticalUrl: text('image_vertical_url'),
  /** Auto-derived scene location keys hidden by the organizer (e.g. "dcl:<id>", "hyperfy:<id>", "ar:<id>"). */
  hiddenDerivedLocations: text('hidden_derived_locations').array().notNull().default(sql`'{}'::text[]`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const eventLocations = pgTable('event_locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  platformId: uuid('platform_id').references(() => metaversePlatforms.id, { onDelete: 'set null' }),
  platformSlug: text('platform_slug').notNull(),
  customPlatformName: text('custom_platform_name'),
  label: text('label'),
  joinUrl: text('join_url'),
  metadata: jsonb('metadata').$type<EventLocationMetadata>(),
  sortOrder: integer('sort_order').notNull().default(0),
  isPrimary: boolean('is_primary').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  eventIdx: index('event_locations_event_idx').on(t.eventId),
}))

export const eventLocationsRelations = relations(eventLocations, ({ one }) => ({
  event: one(events, {
    fields: [eventLocations.eventId],
    references: [events.id],
  }),
  platform: one(metaversePlatforms, {
    fields: [eventLocations.platformId],
    references: [metaversePlatforms.id],
  }),
}))

/**
 * LIV-90: a Virvi event linked to a listing elsewhere (`mirrors`: the same event; `related`; `published`: Virvi made it).
 * `seen*` is the listing as the owner last saw it: when the listing moves or is cancelled, the event page offers
 * Update to match, and the owner hears about it once (`notifiedFor`). Virvi never changes the event by itself.
 */
export const eventExternalLinks = pgTable('event_external_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  externalEventId: uuid('external_event_id').notNull().references(() => externalEvents.id, { onDelete: 'cascade' }),
  relation: text('relation').$type<'mirrors' | 'related' | 'published'>().notNull().default('mirrors'),
  seenStartsAt: timestamp('seen_starts_at', { withTimezone: true }).notNull(),
  seenEndsAt: timestamp('seen_ends_at', { withTimezone: true }),
  seenStatus: text('seen_status').notNull().default('active'),
  notifiedFor: text('notified_for'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pairUq: uniqueIndex('event_external_links_pair_uq').on(t.eventId, t.externalEventId),
}))

export const eventsRelations = relations(events, ({ one, many }) => ({
  owner: one(users, {
    fields: [events.ownerId],
    references: [users.id],
  }),
  sceneLinks: many(eventSceneLinks),
  giveawayLinks: many(eventGiveawayLinks),
  locations: many(eventLocations),
}))

export const eventSceneLinks = pgTable('event_scene_links', {
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
}, (table) => ({
  pk: primaryKey({ columns: [table.eventId, table.sceneId] }),
}))

export const eventSceneLinksRelations = relations(eventSceneLinks, ({ one }) => ({
  event: one(events, {
    fields: [eventSceneLinks.eventId],
    references: [events.id],
  }),
  scene: one(scenes, {
    fields: [eventSceneLinks.sceneId],
    references: [scenes.id],
  }),
}))

// ── Giveaways ────────────────────────────────────────────────────────────────

export const giveaways = pgTable('giveaways', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  // Automatic wearable giveaways (LIV-194). The wallet holds the host's float and mints; its key is sealed (walletKeyEnc)
  chain: text('chain').$type<GiveawayChain>().notNull().default('polygon'),
  walletAddress: text('wallet_address'),
  walletKeyEnc: text('wallet_key_enc'),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  claimCap: integer('claim_cap'),
  minPresentSeconds: integer('min_present_seconds').notNull().default(0),
  pausedReason: text('paused_reason').$type<GiveawayPauseReason>(),
  pausedAt: timestamp('paused_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deleteState: text('delete_state').$type<'returning'>(), // null | 'returning' (the job is returning the float)
  /** Optional Item Holders snapshot allowlist restricting who can claim this giveaway (LIV-332). */
  allowlistSnapshotId: uuid('allowlist_snapshot_id').references(() => dclItemHolderSnapshots.id, { onDelete: 'set null' }),
  // When it was last switched off (null while on): an off giveaway idle 7 days returns Virvi's float (giveaways/job.ts)
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const giveawaysRelations = relations(giveaways, ({ one, many }) => ({
  owner: one(users, {
    fields: [giveaways.ownerId],
    references: [users.id],
  }),
  items: many(giveawayItems),
  claims: many(giveawayClaims),
  scenes: many(giveawayScenes),
  txs: many(giveawayTxs),
  eventLinks: many(eventGiveawayLinks),
}))

export const giveawayItems = pgTable('giveaway_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  giveawayId: uuid('giveaway_id').notNull().references(() => giveaways.id, { onDelete: 'cascade' }),
  name: text('name'),
  imageUrl: text('image_url'),
  contractAddress: text('contract_address'), // checksummed
  tokenId: text('token_id'), // unused
  metadata: jsonb('metadata'), // unused
  itemId: text('item_id'),
  rarity: text('rarity'),
  // The last mintCheck's result, written every time it runs
  mintState: text('mint_state').$type<GiveawayMintState>(),
  remaining: integer('remaining'),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
})

export const giveawayItemsRelations = relations(giveawayItems, ({ one }) => ({
  giveaway: one(giveaways, {
    fields: [giveawayItems.giveawayId],
    references: [giveaways.id],
  }),
}))

export const giveawayScenes = pgTable('giveaway_scenes', {
  giveawayId: uuid('giveaway_id').notNull().references(() => giveaways.id, { onDelete: 'cascade' }),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
}, (t) => ({
  pk: primaryKey({ columns: [t.giveawayId, t.sceneId] }),
  sceneIdx: index('giveaway_scenes_scene_idx').on(t.sceneId),
}))

export const giveawayScenesRelations = relations(giveawayScenes, ({ one }) => ({
  giveaway: one(giveaways, { fields: [giveawayScenes.giveawayId], references: [giveaways.id] }),
}))

export const giveawayClaims = pgTable('giveaway_claims', {
  id: uuid('id').primaryKey().defaultRandom(),
  giveawayId: uuid('giveaway_id').notNull().references(() => giveaways.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  wallet: text('wallet').notNull(),
  consentVersion: integer('consent_version').notNull(),
  consentedAt: timestamp('consented_at', { withTimezone: true }).notNull().defaultNow(),
  secondsPresent: integer('seconds_present').default(0),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  status: text('status').$type<GiveawayClaimStatus>().default('present'),
  failReason: text('fail_reason'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  walletUq: uniqueIndex('giveaway_claims_giveaway_wallet_uq').on(t.giveawayId, t.wallet),
  userUq: uniqueIndex('giveaway_claims_giveaway_user_uq').on(t.giveawayId, t.userId).where(sql`user_id is not null`),
}))

export const giveawayClaimsRelations = relations(giveawayClaims, ({ one, many }) => ({
  giveaway: one(giveaways, {
    fields: [giveawayClaims.giveawayId],
    references: [giveaways.id],
  }),
  mints: many(giveawayClaimMints),
}))

// One row per claim per item contract: what each mint tx is doing for the claim
export const giveawayClaimMints = pgTable('giveaway_claim_mints', {
  claimId: uuid('claim_id').notNull().references(() => giveawayClaims.id, { onDelete: 'cascade' }),
  contractAddress: text('contract_address').notNull(),
  status: text('status').$type<'waiting' | 'minting' | 'sent' | 'failed'>().notNull().default('waiting'),
  txId: uuid('tx_id').references((): AnyPgColumn => giveawayTxs.id, { onDelete: 'set null' }),
  tokenIds: text('token_ids').array(),
}, (t) => ({
  pk: primaryKey({ columns: [t.claimId, t.contractAddress] }),
}))

export const giveawayClaimMintsRelations = relations(giveawayClaimMints, ({ one }) => ({
  claim: one(giveawayClaims, { fields: [giveawayClaimMints.claimId], references: [giveawayClaims.id] }),
  tx: one(giveawayTxs, { fields: [giveawayClaimMints.txId], references: [giveawayTxs.id] }),
}))

// The giveaway ledger: every transaction a giveaway wallet sends or is topped up by. A `sending` row with a null rawTx
// is waiting to be signed; nonce and rawTx are filled in when the job signs it.
export const giveawayTxs = pgTable('giveaway_txs', {
  id: uuid('id').primaryKey().defaultRandom(),
  giveawayId: uuid('giveaway_id').references(() => giveaways.id, { onDelete: 'set null' }),
  chain: text('chain').$type<GiveawayChain>().notNull(),
  kind: text('kind').$type<'mint' | 'topup' | 'withdraw' | 'return'>().notNull(),
  fromAddress: text('from_address').notNull(),
  toAddress: text('to_address').notNull(),
  contractAddress: text('contract_address'), // mint only
  nonce: bigint('nonce', { mode: 'number' }),
  rawTx: text('raw_tx'),
  txHash: text('tx_hash'),
  txHashes: text('tx_hashes').array().default(sql`'{}'::text[]`),
  // 'replaced': its nonce was used with no receipt of ours found; the job keeps looking for one (see giveaways/job.ts)
  status: text('status').$type<'sending' | 'sent' | 'confirmed' | 'failed' | 'replaced'>().notNull().default('sending'),
  valueWei: numeric('value_wei', { precision: 78, scale: 0 }).notNull().default('0'),
  feeWei: numeric('fee_wei', { precision: 78, scale: 0 }), // from the receipt
  covered: boolean('covered').notNull().default(false),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  // The block at which the job first saw this tx's nonce used with no receipt for any of its hashes (a lagging RPC, or a
  // real replacement); cleared when that no longer holds
  replacedSeenBlock: bigint('replaced_seen_block', { mode: 'number' }),
  // When the job marked it 'replaced'; it keeps reading the row's receipts for 7 days from then
  replacedAt: timestamp('replaced_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  fromStatusIdx: index('giveaway_txs_from_status_idx').on(t.fromAddress, t.status),
}))

export const giveawayTxsRelations = relations(giveawayTxs, ({ one }) => ({
  giveaway: one(giveaways, { fields: [giveawayTxs.giveawayId], references: [giveaways.id] }),
}))

export const eventGiveawayLinks = pgTable('event_giveaway_links', {
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  giveawayId: uuid('giveaway_id').notNull().references(() => giveaways.id, { onDelete: 'cascade' }),
}, (table) => ({
  pk: primaryKey({ columns: [table.eventId, table.giveawayId] }),
}))

export const eventGiveawayLinksRelations = relations(eventGiveawayLinks, ({ one }) => ({
  event: one(events, {
    fields: [eventGiveawayLinks.eventId],
    references: [events.id],
  }),
  giveaway: one(giveaways, {
    fields: [eventGiveawayLinks.giveawayId],
    references: [giveaways.id],
  }),
}))

// ── Platform Callbacks (HTTP push for non-WebSocket platforms) ──────────────

export const platformCallbacks = pgTable('platform_callbacks', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  elementId: text('element_id'), // customId or SK — null for controller/scene-level
  elementType: text('element_type'), // 'video' | 'image' | 'controller' — null for scene-level
  platform: text('platform').notNull(), // 'secondlife', etc.
  mode: text('mode').notNull().default('element'), // 'element' | 'controller'
  callbackUrl: text('callback_url').notNull(),
  region: text('region'), // platform-specific location for debugging
  metadata: jsonb('metadata'),
  failureCount: integer('failure_count').notNull().default(0),
  lastRegistered: timestamp('last_registered', { withTimezone: true }).notNull().defaultNow(),
})

export const platformCallbacksRelations = relations(platformCallbacks, ({ one }) => ({
  scene: one(scenes, {
    fields: [platformCallbacks.sceneId],
    references: [scenes.id],
  }),
}))

// ── Media Assets ────────────────────────────────────────────────────────────

export const libraryFolders = pgTable('library_folders', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id').references((): AnyPgColumn => libraryFolders.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  ownerParentIdx: index('library_folders_owner_parent_idx').on(t.ownerId, t.parentId),
}))

export const mediaAssets = pgTable('media_assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  storageKey: text('storage_key'), // path in storage provider; null until an in-flight upload is stored
  publicUrl: text('public_url'),
  folder: text('folder').default('/'),
  folderId: uuid('folder_id').references(() => libraryFolders.id, { onDelete: 'set null' }),
  metadata: jsonb('metadata'), // dimensions, duration, etc.
  // 'uploading' | 'processing' | 'ready' | 'failed' (two-step companion uploads; everything else is stored ready)
  status: text('status').notNull().default('ready'),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  folderIdx: index('media_assets_folder_idx').on(t.folderId),
}))

/** Captions for a video in the media library (LIV-42): one WebVTT file per language, served from storage. */
export const mediaCaptions = pgTable('media_captions', {
  id: uuid('id').primaryKey().defaultRandom(),
  mediaId: uuid('media_id').notNull().references(() => mediaAssets.id, { onDelete: 'cascade' }),
  lang: text('lang').notNull(), // a BCP 47 tag
  label: text('label').notNull(),
  storageKey: text('storage_key').notNull(),
  url: text('url').notNull(),
  cueCount: integer('cue_count').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  mediaLangIdx: uniqueIndex('media_captions_media_lang_idx').on(t.mediaId, t.lang),
}))

export const mediaAssetsRelations = relations(mediaAssets, ({ one }) => ({
  owner: one(users, {
    fields: [mediaAssets.ownerId],
    references: [users.id],
  }),
}))

// ── 3D Asset Library ───────────────────────────────────────────────────────

/** A switchable group of open-source catalog models (one source × artist or collection). */
export const catalogPacks = pgTable('catalog_packs', {
  id: text('id').primaryKey(), // slug, e.g. 'last-slice-kirzoz'
  name: text('name').notNull(),
  source: text('source').notNull(), // 'dhingia' | 'last-slice' | 'decentraland'
  license: text('license').notNull(), // 'mit' | 'cc-by-nc-3.0' | 'unstated'
  attribution: text('attribution').notNull(),
  sourceUrl: text('source_url').notNull(),
  // Off: hidden from browsing and new scene-library links; already-linked models keep working
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const assetLibraryItems = pgTable('asset_library_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description'),
  category: text('category'), // 'architecture', 'nature', 'furniture', 'effects', etc.
  tags: text('tags').array(), // ['modern', 'outdoor', 'low-poly']
  storageKey: text('storage_key').notNull(),
  cdnUrl: text('cdn_url'),
  thumbnailUrl: text('thumbnail_url'),
  fileSizeBytes: integer('file_size_bytes').notNull().default(0),
  triangleCount: integer('triangle_count'),
  textureCount: integer('texture_count'),
  materialCount: integer('material_count'),
  dimensions: jsonb('dimensions'), // { width, height, depth }
  license: text('license'), // 'cc0', 'cc-by', 'proprietary', etc.
  author: text('author'),
  // Private unless set: a row that forgets to say is never shared by accident (LIV-132). Catalog packs set it true
  isPublic: boolean('is_public').notNull().default(false),
  // Deleting an account deletes its private models first (library/user-models.ts); its public ones stay, ownerless
  uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  folderId: uuid('folder_id').references(() => libraryFolders.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Catalog models (non-null packId): public, no uploader, never counted toward storage
  packId: text('pack_id').references(() => catalogPacks.id, { onDelete: 'restrict' }),
  style: text('style'),
  venueTags: text('venue_tags').array(),
  sourceRef: text('source_ref'), // the item's id or path in its source; re-imports upsert on (pack_id, source_ref)
  contentHash: text('content_hash'), // sha256 of the GLB
  // A Design Studio scene piece's dcl-sittables seats (FurnitureModel), kept for seating in Virvi later
  sittables: jsonb('sittables'),
  // 'uploading' | 'processing' | 'ready' | 'failed': in-world (two-step) uploads; everything else is stored ready.
  // An unfinished item has no cdnUrl yet (its storageKey is where the file will go).
  status: text('status').notNull().default('ready'),
  error: text('error'),
  uploadCode: text('upload_code'), // the companion upload code that reserved it (its data post must match)
  // Sharing (LIV-20): when the owner last confirmed they have the rights and shared it (license holds a SHARE_LICENSES id)
  sharedAt: timestamp('shared_at', { withTimezone: true }),
  // The marketplace's price (LIV-21), in US cents; null is free. Nothing sets it yet
  priceCents: integer('price_cents'),
  // Taken down by Virvi (a report, a copyright claim): no longer public, and its owner can't share it again
  takenDownAt: timestamp('taken_down_at', { withTimezone: true }),
  takedownReason: text('takedown_reason'),
}, (t) => ({
  packRefUq: uniqueIndex('asset_library_items_pack_ref').on(t.packId, t.sourceRef),
  contentHashIdx: index('asset_library_items_content_hash_idx').on(t.contentHash),
  folderIdx: index('asset_library_items_folder_idx').on(t.folderId),
}))

/** A signed-in person's report of a shared model (LIV-20): one open report per person per model. */
export const assetReports = pgTable('asset_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetItemId: uuid('asset_item_id').notNull().references(() => assetLibraryItems.id, { onDelete: 'cascade' }),
  reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
  reason: text('reason').notNull(), // copyright | offensive | private_info | broken | spam | other
  details: text('details'),
  status: text('status').notNull().default('open'), // open | taken_down | dismissed
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
}, (t) => ({
  openUq: uniqueIndex('asset_reports_open_uq').on(t.assetItemId, t.reporterId).where(sql`${t.status} = 'open'`),
  statusIdx: index('asset_reports_status_idx').on(t.status, t.createdAt),
}))

/**
 * LIV-34: someone reporting a listing on What's on (/whats-on/<id>): an event synced from another platform, or a
 * Virvi event its owner listed. Anyone can report, signed in or not; `reporter_hash` is a keyed hash of their network,
 * for one open report per listing per network, and is never shown. Titles are kept as they were when reported.
 */
export const listingReports = pgTable('listing_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  listingId: uuid('listing_id').notNull(),
  title: text('title').notNull(),
  reason: text('reason').notNull(), // offensive | spam | misleading | private_info | copyright | other
  details: text('details'),
  reporterHash: text('reporter_hash').notNull(),
  status: text('status').notNull().default('open'), // open | hidden | dismissed
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
}, (t) => ({
  openUq: uniqueIndex('listing_reports_open_uq').on(t.listingId, t.reporterHash).where(sql`${t.status} = 'open'`),
  statusIdx: index('listing_reports_status_idx').on(t.status, t.createdAt),
}))

/** LIV-34: listings a site admin hid from What's on, whichever kind they are, and why. Removing the row shows it again. */
export const whatsOnHidden = pgTable('whats_on_hidden', {
  listingId: uuid('listing_id').primaryKey(),
  title: text('title').notNull(),
  reason: text('reason').notNull(),
  hiddenBy: uuid('hidden_by').references(() => users.id, { onDelete: 'set null' }),
  hiddenAt: timestamp('hidden_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Every moderation decision a site admin makes (LIV-34): what was acted on, what was done, why, by whom, and whose
 * content it was. Read on the admin Moderation log; never shown to the public.
 */
export const moderationActions = pgTable('moderation_actions', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** asset (a shared 3D model), asset_report, ar_report or appeal */
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  /** taken_down, dismissed, restored, appeal_rejected, resolved, reopened */
  action: text('action').notNull(),
  reason: text('reason'),
  actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
  /** Whose content it was, when it is someone's */
  ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byCreated: index('moderation_actions_created_idx').on(t.createdAt),
  byTarget: index('moderation_actions_target_idx').on(t.targetType, t.targetId),
}))

/** An owner asking Virvi to look again at a model it took down (LIV-34). One open appeal per model. */
export const moderationAppeals = pgTable('moderation_appeals', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetItemId: uuid('asset_item_id').notNull().references(() => assetLibraryItems.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  message: text('message').notNull(),
  /** open, restored or rejected */
  status: text('status').notNull().default('open'),
  response: text('response'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
}, (t) => ({
  openUq: uniqueIndex('moderation_appeals_open_uq').on(t.assetItemId).where(sql`${t.status} = 'open'`),
  statusIdx: index('moderation_appeals_status_idx').on(t.status, t.createdAt),
}))

/**
 * DMCA / IP takedown notices (LIV-35, 17 U.S.C. § 512(c)(3)). Reviewed in the admin moderation queue;
 * upheld notices linked to an account count as active strikes toward Virvi's repeat-infringer policy.
 */
export const dmcaNotices = pgTable('dmca_notices', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseNumber: text('case_number').notNull().unique(),
  /** open | upheld | dismissed | counter_noticed | restored */
  status: text('status').notNull().default('open'),
  claimantName: text('claimant_name').notNull(),
  claimantOrganization: text('claimant_organization'),
  claimantEmail: text('claimant_email').notNull(),
  claimantPhone: text('claimant_phone'),
  claimantAddress: text('claimant_address').notNull(),
  workDescription: text('work_description').notNull(),
  workUrl: text('work_url'),
  infringingUrls: jsonb('infringing_urls').$type<string[]>().notNull(),
  goodFaithConfirmed: boolean('good_faith_confirmed').notNull(),
  perjuryConfirmed: boolean('perjury_confirmed').notNull(),
  signature: text('signature').notNull(),
  /** asset | event | scene | media | other */
  targetType: text('target_type'),
  targetId: text('target_id'),
  targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'set null' }),
  /** Counts toward the repeat-infringer strike threshold while true (cleared on restore/dismiss). */
  strikeActive: boolean('strike_active').notNull().default(false),
  adminNotes: text('admin_notes'),
  reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  /** Statutory 10–14 business day restoration date once a counter-notice is forwarded to the claimant. */
  restoreEligibleAt: timestamp('restore_eligible_at', { withTimezone: true }),
  reporterHash: text('reporter_hash'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  statusIdx: index('dmca_notices_status_idx').on(t.status, t.createdAt),
  targetStrikeIdx: index('dmca_notices_target_strike_idx').on(t.targetUserId, t.strikeActive),
}))

/**
 * DMCA counter-notices (LIV-35, 17 U.S.C. § 512(g)(3)) submitted by users whose content was removed.
 */
export const dmcaCounterNotices = pgTable('dmca_counter_notices', {
  id: uuid('id').primaryKey().defaultRandom(),
  noticeId: uuid('notice_id').notNull().references(() => dmcaNotices.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  respondentName: text('respondent_name').notNull(),
  respondentEmail: text('respondent_email').notNull(),
  respondentPhone: text('respondent_phone'),
  respondentAddress: text('respondent_address').notNull(),
  removedMaterialDescription: text('removed_material_description').notNull(),
  goodFaithStatement: text('good_faith_statement').notNull(),
  perjuryConfirmed: boolean('perjury_confirmed').notNull(),
  jurisdictionConsent: boolean('jurisdiction_consent').notNull(),
  signature: text('signature').notNull(),
  /** pending | forwarded | restored | rejected */
  status: text('status').notNull().default('pending'),
  adminNotes: text('admin_notes'),
  reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  forwardedAt: timestamp('forwarded_at', { withTimezone: true }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  noticeIdx: index('dmca_counter_notices_notice_idx').on(t.noticeId),
  statusIdx: index('dmca_counter_notices_status_idx').on(t.status, t.createdAt),
}))

export const assetLibraryItemsRelations = relations(assetLibraryItems, ({ one }) => ({
  uploader: one(users, {
    fields: [assetLibraryItems.uploadedBy],
    references: [users.id],
  }),
}))

// ── Scene Deployments ──────────────────────────────────────────────────────

export const deploymentStatusEnum = pgEnum('deployment_status', [
  'pending',
  'building',
  'deploying',
  'deployed',
  'failed',
  'awaiting_signature',
])

export const sceneDeployments = pgTable('scene_deployments', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(), // 'decentraland' | 'hyperfy'
  status: deploymentStatusEnum('status').notNull().default('pending'),
  deploymentType: text('deployment_type').notNull(), // 'parcel' | 'world' | 'instance'
  target: jsonb('target').notNull(), // DCL: { parcels, contentServer } / Hyperfy: { instanceUrl, region }
  assetBundle: jsonb('asset_bundle'), // list of asset IDs + config included in deploy
  // Kept as the scene's history when the account that deployed is deleted
  deployedBy: uuid('deployed_by').references(() => users.id, { onDelete: 'set null' }),
  errorMessage: text('error_message'),
  catalystEntityId: text('catalyst_entity_id'), // DCL catalyst entity hash
  infrastructureId: text('infrastructure_id'), // Hyperfy: Docker container ID, Fly machine ID
  destinationId: uuid('destination_id').references(() => dclWorldDestinations.id, { onDelete: 'set null' }),
  deployedAt: timestamp('deployed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** LIV-83: when deleting the scene removed this deployment from its platform (null: still up, or never removed). */
  removedAt: timestamp('removed_at', { withTimezone: true }),
  /** What the removal did: 'undeployed' (a World's scene), 'emptied' (an empty scene over the parcels). */
  removalOutcome: text('removal_outcome'),
})

export const sceneDeploymentsRelations = relations(sceneDeployments, ({ one }) => ({
  scene: one(scenes, {
    fields: [sceneDeployments.sceneId],
    references: [scenes.id],
  }),
  deployer: one(users, {
    fields: [sceneDeployments.deployedBy],
    references: [users.id],
  }),
  destination: one(dclWorldDestinations, {
    fields: [sceneDeployments.destinationId],
    references: [dclWorldDestinations.id],
  }),
}))

export const dclDestinationModeEnum = pgEnum('dcl_destination_mode', ['virvi', 'sign'])
export const dclDestinationKindEnum = pgEnum('dcl_destination_kind', ['world', 'parcels'])
export const dclDestinationStatusEnum = pgEnum('dcl_destination_status', ['ok', 'needs_review', 'over_budget', 'unreachable'])

/** pending: waiting for abgen; ready: published; none: not published within the check window; unknown: never checked. */
export type MapStatus = 'pending' | 'ready' | 'none' | 'unknown'

/** A Decentraland World a scene deploys to. Virvi never holds the owner's key. */
export const dclWorldDestinations = pgTable('dcl_world_destinations', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  ownerUserId: uuid('owner_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  ownerWallet: text('owner_wallet').notNull(), // lowercased
  kind: dclDestinationKindEnum('kind').notNull().default('world'),
  worldName: text('world_name').unique(), // lowercased; null for a Genesis City parcels destination
  base: text('base').notNull(), // "x,y"
  parcels: text('parcels').array().notNull(),
  mode: dclDestinationModeEnum('mode').notNull(),
  grantedAt: timestamp('granted_at', { withTimezone: true }), // null until mode A permission is confirmed
  status: dclDestinationStatusEnum('status').notNull().default('ok'),
  statusDetail: text('status_detail'),
  lastEntityId: text('last_entity_id'),
  deployedFiles: text('deployed_files').array().notNull().default(sql`'{}'::text[]`), // lowercased paths
  pendingSince: timestamp('pending_since', { withTimezone: true }),
  adopted: boolean('adopted').notNull().default(false), // true = the owner's own scene code, never touched
  // Plot-relative metres. A dashboard edit targets one specific live entity; wizard defaults never override a redeploy.
  spawn: jsonb('spawn').$type<{ x: number; y: number; z: number; editedFor?: string }>(),
  pendingImportId: uuid('pending_import_id').references((): AnyPgColumn => sceneImports.id, { onDelete: 'set null' }), // an uploaded scene waiting on this World
  // LIV-135: whether Decentraland's abgen published an Initial Scene State (the map/LOD snapshot) for mapEntityId, the
  // entity Virvi last deployed. 'unknown' = never checked (deployed before this, or not by Virvi); see services/dcl/map-status.ts
  mapStatus: text('map_status').$type<MapStatus>().notNull().default('unknown'),
  mapEntityId: text('map_entity_id'),
  mapAssets: integer('map_assets'), // models in the snapshot; null when not ready (or too big to count)
  mapSince: timestamp('map_since', { withTimezone: true }), // when mapEntityId went live: the check schedule counts from here
  mapCheckAt: timestamp('map_check_at', { withTimezone: true }), // next check due; null once ready or given up
  mapCheckedAt: timestamp('map_checked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneIdx: index('dcl_world_destinations_scene_idx').on(t.sceneId),
  mapDueIdx: index('dcl_destinations_map_due').on(t.mapCheckAt).where(sql`map_status = 'pending'`),
  parcelsBaseUq: uniqueIndex('dcl_destinations_parcels_base').on(t.base).where(sql`kind = 'parcels'`),
}))

export const dclWorldDestinationsRelations = relations(dclWorldDestinations, ({ one }) => ({
  scene: one(scenes, {
    fields: [dclWorldDestinations.sceneId],
    references: [scenes.id],
  }),
  owner: one(users, {
    fields: [dclWorldDestinations.ownerUserId],
    references: [users.id],
  }),
}))

export const sceneImportStatusEnum = pgEnum('scene_import_status', [
  'uploaded', 'building', 'built', 'deploying', 'awaiting_signature', 'deployed', 'failed',
])

/** A scene someone built elsewhere (Creator Hub or SDK7), uploaded as a zip, built and deployed to a World. */
export const sceneImports = pgTable('scene_imports', {
  id: uuid('id').primaryKey().defaultRandom(),
  // An account's imports go with it, like its other rows (files under imports/<id>/ stay in the bucket)
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  worldName: text('world_name'), // lowercased; null for a Genesis City parcels import
  locationKind: dclDestinationKindEnum('location_kind').notNull().default('world'),
  base: text('base'), // "x,y" of a parcels import
  parcels: text('parcels').array().notNull().default(sql`'{}'::text[]`),
  kind: text('kind').notNull(), // 'creator-hub' | 'sdk7'
  status: sceneImportStatusEnum('status').notNull().default('uploaded'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  sourceKey: text('source_key').notNull(), // private store
  /** imports/<id>/original.zip: the creator's files as the import read them, before Virvi was installed (null: none kept). */
  originalKey: text('original_key'),
  builtKeyPrefix: text('built_key_prefix'),
  logKey: text('log_key'),
  buildTokenHash: text('build_token_hash'),
  machineId: text('machine_id'),
  destinationId: uuid('destination_id').references(() => dclWorldDestinations.id, { onDelete: 'set null' }),
  deploymentId: uuid('deployment_id').references(() => sceneDeployments.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  builtAt: timestamp('built_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  /** When the retention sweep deleted its files under imports/<id>/ (Ruling R27); the row stays. */
  filesDeletedAt: timestamp('files_deleted_at', { withTimezone: true }),
  /** The upload already started Virvi itself, so installVirvi added no code (only the dependency range and the icon). */
  virviAlreadyPresent: boolean('virvi_already_present').notNull().default(false),
  /** What the upload did with its scene.json's navmapThumbnail (LIV-89): 'imported' | 'kept' | 'skipped' | 'removed'; null: nothing. */
  thumbnailOutcome: text('thumbnail_outcome').$type<'imported' | 'kept' | 'skipped' | 'removed'>(),
  /** Why a skipped thumbnail couldn't be used, as the import page shows it. */
  thumbnailNote: text('thumbnail_note'),
  /**
   * The built scene.json's display.navmapThumbnail when it names a file in the scene (its path, lowercased), recorded
   * when the import is deployed; null for none or a link (LIV-133). The newest deployed import's is the scene's own
   * thumbnail file at its destination, which Virvi never removes, even under Virvi's own thumbnail name.
   */
  navmapThumbnail: text('navmap_thumbnail'),
  /**
   * A trial's (guest's) import (LIV-91): it never locks, blocks or supersedes its place, is never its place's latest
   * import and never deploys on its own. An account clears it when it deploys the import (claimSandboxImport).
   */
  sandbox: boolean('sandbox').notNull().default(false),
}, (t) => ({
  worldStatusIdx: index('scene_imports_world_status_idx').on(t.worldName, t.status),
  userCreatedIdx: index('scene_imports_user_created_idx').on(t.userId, t.createdAt),
}))

// ── Streaming Servers ──────────────────────────────────────────────────────

export const streamingServerTypeEnum = pgEnum('streaming_server_type', ['shared', 'dedicated'])
export const streamingServerStatusEnum = pgEnum('streaming_server_status', [
  'provisioning',
  'ready',
  'live',
  'offline',
  'error',
  'terminated',
])

export const streamingServers = pgTable('streaming_servers', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: streamingServerTypeEnum('type').notNull().default('shared'),
  status: streamingServerStatusEnum('status').notNull().default('provisioning'),
  rtmpUrl: text('rtmp_url'), // e.g. rtmp://ingest.virvi.io/live
  streamKey: text('stream_key'), // unique key for this stream — secret: only the owner and the media server see it
  playbackId: text('playback_id'), // public id (128-bit random) in the playback URL and HLS folder — never the stream key
  hlsPlaylistUrl: text('hls_playlist_url'), // e.g. https://cdn.virvi.io/streams/{id}/playlist.m3u8
  region: text('region').default('us-east-1'),
  infrastructureId: text('infrastructure_id'), // ECS task ARN, Fly machine ID, etc.
  sceneId: uuid('scene_id').references(() => scenes.id, { onDelete: 'set null' }), // optional: auto-link to a scene's video; deleting the scene unlinks it
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Community streams (LIV-163): a creator shares a stream (one of their Virvi streams, or an outside HLS link) for other
 * venues to show when their own screen is off air. Support reviews each one, and each later edit (`pending_changes`,
 * while the approved version stays in place), before venues can pick it.
 */
export const communityStreams = pgTable('community_streams', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'virvi' | 'outside'>().notNull(),
  streamingServerId: uuid('streaming_server_id').references(() => streamingServers.id, { onDelete: 'set null' }),
  url: text('url'), // outside streams only: the HLS playlist
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  thumbnailUrl: text('thumbnail_url'),
  rating: text('rating').$type<'all' | 'teen' | 'mature'>().notNull(),
  schedule: text('schedule').notNull().default(''),
  status: text('status').$type<'pending' | 'approved' | 'rejected' | 'changes_requested' | 'suspended' | 'withdrawn'>().notNull().default('pending'),
  consentVersion: integer('consent_version').notNull(),
  consentedAt: timestamp('consented_at', { withTimezone: true }).notNull(),
  /** An approved stream's edit waiting for review: the fields it changes. */
  pendingChanges: jsonb('pending_changes').$type<Record<string, unknown>>(),
  reviewNote: text('review_note'),
  reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  // Outside streams' liveness (LIV-163), checked every minute: live while the playlist keeps getting new segments
  outsideLive: boolean('outside_live').notNull().default(false),
  outsideLiveSince: timestamp('outside_live_since', { withTimezone: true }),
  outsideDownSince: timestamp('outside_down_since', { withTimezone: true }),
  outsideCheckedAt: timestamp('outside_checked_at', { withTimezone: true }),
  outsideLastOkAt: timestamp('outside_last_ok_at', { withTimezone: true }),
  outsideSeq: text('outside_seq'),
  /** Support was told it has been unreachable for 30 days; cleared when it answers again. */
  unreachableReportedAt: timestamp('unreachable_reported_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  statusIdx: index('community_streams_status_idx').on(t.status),
  ownerIdx: index('community_streams_owner_idx').on(t.ownerId),
}))

export const streamingServersRelations = relations(streamingServers, ({ one, many }) => ({
  owner: one(users, {
    fields: [streamingServers.ownerId],
    references: [users.id],
  }),
  scene: one(scenes, {
    fields: [streamingServers.sceneId],
    references: [scenes.id],
  }),
  sessions: many(streamingSessions),
}))

// ── Streaming Sessions ─────────────────────────────────────────────────────

export const streamingSessions = pgTable('streaming_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  serverId: uuid('server_id')
    .notNull()
    .references(() => streamingServers.id, { onDelete: 'cascade' }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  durationSeconds: integer('duration_seconds'),
  peakBitrate: integer('peak_bitrate'), // kbps
  peakViewers: integer('peak_viewers'),
  recorded: boolean('recorded').notNull().default(false),
  vodStorageKey: text('vod_storage_key'), // S3 key for recorded VOD
  vodUrl: text('vod_url'), // public URL after processing
})

export const streamingSessionsRelations = relations(streamingSessions, ({ one }) => ({
  server: one(streamingServers, {
    fields: [streamingSessions.serverId],
    references: [streamingServers.id],
  }),
}))

/** Purchased one-off stream-hour pack balance (in minutes), carried across billing periods (LIV-176). */
export const streamHourCredits = pgTable('stream_hour_credits', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  balanceMinutes: integer('balance_minutes').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// ── Subscriptions (Stripe Billing) ─────────────────────────────────────────

export const subscriptionTierEnum = pgEnum('subscription_tier', [
  'free',
  'creator',
  'pro',
  'studio',
  'enterprise',
])

export const subscriptionStatusEnum = pgEnum('subscription_status', [
  'active',
  'past_due',
  'canceled',
  'trialing',
  'unpaid',
  'incomplete',
])

export const subscriptions = pgTable('subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  stripeCustomerId: text('stripe_customer_id'),
  stripeSubscriptionId: text('stripe_subscription_id').unique(),
  stripePriceId: text('stripe_price_id'),
  tier: subscriptionTierEnum('tier').notNull().default('free'),
  status: subscriptionStatusEnum('status').notNull().default('active'),
  currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
  currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const subscriptionsRelations = relations(subscriptions, ({ one, many }) => ({
  user: one(users, {
    fields: [subscriptions.userId],
    references: [users.id],
  }),
  items: many(subscriptionItems),
}))

/** Individual modular line items on a Stripe subscription (base plan + add-ons, LIV-175). */
export const subscriptionItems = pgTable(
  'subscription_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    stripeItemId: text('stripe_item_id'),
    stripePriceId: text('stripe_price_id').notNull(),
    catalogueKey: text('catalogue_key').notNull(),
    quantity: integer('quantity').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('subscription_items_subscription_id_idx').on(t.subscriptionId)],
)

export const subscriptionItemsRelations = relations(subscriptionItems, ({ one }) => ({
  subscription: one(subscriptions, {
    fields: [subscriptionItems.subscriptionId],
    references: [subscriptions.id],
  }),
}))

// ── API Keys ────────────────────────────────────────────────────────────────

export const apiKeys = pgTable('api_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull(), // SHA-256 hash of the key
  keyPrefix: text('key_prefix').notNull(), // first 8 chars for identification (e.g., "virvi_k1")
  scopes: text('scopes').array(), // ['read'] read-only, 'scene:<id>' limits (LIV-170); null acts as the account
  /** The connected app this key was issued to through OAuth (LIV-170); null for keys made in Settings. */
  oauthClientId: text('oauth_client_id'),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Webhooks (LIV-39): an account's endpoints for Virvi events, signed with a secret derived from the row's id and salt
 * (never stored; shown once at creation).
 */
export const webhooks = pgTable('webhooks', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  events: text('events').array().notNull(),
  salt: text('salt').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('webhooks_user_idx').on(t.userId),
}))

/** Each event sent to a webhook, with its retries; kept 30 days. dedupeKey stops a sweep sending the same event twice. */
export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  webhookId: uuid('webhook_id').notNull().references(() => webhooks.id, { onDelete: 'cascade' }),
  event: text('event').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  dedupeKey: text('dedupe_key'),
  status: text('status').notNull().default('pending'), // pending | delivered | failed
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  responseStatus: integer('response_status'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
}, (t) => ({
  hookCreatedIdx: index('webhook_deliveries_hook_created_idx').on(t.webhookId, t.createdAt.desc()),
  dueIdx: index('webhook_deliveries_due_idx').on(t.nextAttemptAt).where(sql`status = 'pending'`),
  dedupeUq: uniqueIndex('webhook_deliveries_dedupe_uq').on(t.webhookId, t.dedupeKey),
}))

/** Apps that registered themselves to connect through OAuth (LIV-170, RFC 7591): public clients, PKCE only. */
export const oauthClients = pgTable('oauth_clients', {
  id: text('id').primaryKey(), // 'vc_' + random
  ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'cascade' }), // null for RFC 7591 dynamic public clients
  name: text('name').notNull(),
  description: text('description'),
  homepageUrl: text('homepage_url'),
  logoUrl: text('logo_url'),
  clientType: text('client_type').$type<'public' | 'confidential'>().notNull().default('public'),
  clientSecretHash: text('client_secret_hash'), // SHA-256 of opaque vcs_ secret for confidential clients
  clientSecretPrefix: text('client_secret_prefix'), // first 12 chars for display
  redirectUris: text('redirect_uris').array().notNull(),
  allowedScopes: text('allowed_scopes').array().notNull().default(sql`ARRAY['openid','profile','email','proof','wallets']::text[]`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  ownerIdx: index('oauth_clients_owner_idx').on(t.ownerId),
}))

/** One-time authorization codes (10 minutes for MCP, 2 minutes for OIDC), kept by hash, with what the person allowed. */
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull().references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull().default(''),
  access: text('access').notNull(), // 'read' | 'full' | 'oidc'
  scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
  nonce: text('nonce'),
  authTime: timestamp('auth_time', { withTimezone: true }),
  sceneIds: text('scene_ids').array().notNull().default(sql`'{}'::text[]`),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
})

/** Rotatable ES256 signing keys for "Sign in with Virvi" OIDC ID tokens & /.well-known/jwks.json (LIV-307). */
export const oidcSigningKeys = pgTable('oidc_signing_keys', {
  kid: text('kid').primaryKey(),
  alg: text('alg').notNull().default('ES256'),
  publicJwk: jsonb('public_jwk').$type<Record<string, unknown>>().notNull(),
  privateKeyEnc: text('private_key_enc').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp('retired_at', { withTimezone: true }),
})

/**
 * OIDC identity access tokens (`virvi_oidc_...`, LIV-307).
 * Strictly isolated from `api_keys` — accepted ONLY by `/oauth/userinfo` and `/oauth/revoke`, never by Virvi API routes.
 */
export const oauthIdentityTokens = pgTable('oauth_identity_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  clientId: text('client_id').notNull().references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  scopes: text('scopes').array().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('oauth_identity_tokens_user_idx').on(t.userId, t.revokedAt),
  clientIdx: index('oauth_identity_tokens_client_idx').on(t.clientId),
}))

/**
 * Every MCP tool call made with an API key (LIV-170): the tool, the scene it named, and whether it worked. The key's
 * owner reads them in Settings; kept 90 days, and they go with the key.
 */
export const mcpCalls = pgTable('mcp_calls', {
  id: uuid('id').primaryKey().defaultRandom(),
  apiKeyId: uuid('api_key_id').notNull().references(() => apiKeys.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tool: text('tool').notNull(),
  sceneId: uuid('scene_id'),
  ok: boolean('ok').notNull(),
  error: text('error'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  keyAtIdx: index('mcp_calls_key_at_idx').on(t.apiKeyId, t.at.desc()),
  atIdx: index('mcp_calls_at_idx').on(t.at),
}))

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  user: one(users, {
    fields: [apiKeys.userId],
    references: [users.id],
  }),
  org: one(organizations, {
    fields: [apiKeys.orgId],
    references: [organizations.id],
  }),
}))

/**
 * LIV-245: Decentraland's own stream for a scene, as its visitors' scenes see it. `live` and `liveSince` from any
 * visitor (whether the stream's track is in the scene's room); the key's times from Virvi staff who are the scene's
 * Decentraland owner or admins. `notifiedFor` / `keyNotifiedFor`: the last warning sent, so each is sent once.
 */
export const dclStreamStates = pgTable('dcl_stream_states', {
  sceneId: uuid('scene_id').primaryKey().references(() => scenes.id, { onDelete: 'cascade' }),
  live: boolean('live').notNull().default(false),
  liveSince: timestamp('live_since', { withTimezone: true }),
  lastReportAt: timestamp('last_report_at', { withTimezone: true }).notNull().defaultNow(),
  keyCreatedAt: timestamp('key_created_at', { withTimezone: true }),
  keyEndsAt: timestamp('key_ends_at', { withTimezone: true }),
  notifiedFor: text('notified_for'),
  keyNotifiedFor: text('key_notified_for'),
})

/**
 * LIV-256: a scene's own code, one row per saved version. `files` is { 'scene.ts': source, ... }. The build runs after
 * saving: `buildStatus` pending → ok or failed (with `buildProblems`), or unavailable where this server can't build;
 * an ok build's bundle is in the private store at `bundleKey`. `authorKind` says whether a person or the Assistant
 * wrote it.
 */
export const sceneCodeVersions = pgTable('scene_code_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  files: jsonb('files').$type<Record<string, string>>().notNull(),
  message: text('message').notNull().default(''),
  authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
  authorKind: text('author_kind').$type<'person' | 'assistant'>().notNull().default('person'),
  buildStatus: text('build_status').$type<'pending' | 'ok' | 'failed' | 'unavailable'>().notNull().default('pending'),
  buildProblems: jsonb('build_problems').$type<Array<{ file: string | null; line: number | null; column: number | null; message: string }>>().notNull().default([]),
  bundleKey: text('bundle_key'),
  bundleBytes: integer('bundle_bytes'),
  builtAt: timestamp('built_at', { withTimezone: true }),
  /** A build in the scene-builder box: the SHA-256 of its one-build token (cleared when it reports), its machine, and when it started. */
  buildTokenHash: text('build_token_hash'),
  buildMachineId: text('build_machine_id'),
  buildStartedAt: timestamp('build_started_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneVersionUq: uniqueIndex('scene_code_versions_scene_version_uq').on(t.sceneId, t.version),
}))

/**
 * LIV-256: a preview of one scene code version: its own Fly app (`vlm-p-…`) serving the built files with Decentraland's
 * preview server, until it expires or is ended. `tokenHash`: the one-preview token the machine fetches the files with,
 * cleared once used.
 */
export const sceneCodePreviews = pgTable('scene_code_previews', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  status: text('status').$type<'starting' | 'ready' | 'failed' | 'ended'>().notNull().default('starting'),
  appName: text('app_name').notNull(),
  url: text('url').notNull(),
  tokenHash: text('token_hash'),
  error: text('error'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
})

// ── Hyperfy Worlds (self-run, connected with a world key) ───────────────────

export const hyperfyWorlds = pgTable('hyperfy_worlds', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('self'),
  keyHash: text('key_hash').notNull().unique(), // SHA-256 hash of the world key
  keyPrefix: text('key_prefix').notNull(), // first 12 chars, for display
  // SHA-256 of VIRVI_WORLD_SECRET (hosted worlds only): proves a vouch comes from the world's own server. Never rotated with the key.
  worldSecretHash: text('world_secret_hash'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  // The newest Virvi app release its feed polls sent (LIV-33); null for apps from before releases were numbered
  appVersion: text('app_version'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Hosted (Fly) worlds only; self-run rows leave these null and stay 'running'
  slug: text('slug'),
  address: text('address'),
  flyApp: text('fly_app'),
  status: text('status').notNull().default('running'), // provisioning | running | failed | ended
  authPolicy: text('auth_policy').notNull().default('open'), // open | virvi_required
  errorMessage: text('error_message'),
  adminCodeEnc: text('admin_code_enc'),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  purgeAfter: timestamp('purge_after', { withTimezone: true }),
  // Reserved: never set. A purge deletes the row; the slug index and slot checks still treat a set value as purged
  purgedAt: timestamp('purged_at', { withTimezone: true }),
  // Set when a sweep starts destroying an ended world; the row (and its slug) stays until the destroy finishes
  purgeClaimedAt: timestamp('purge_claimed_at', { withTimezone: true }),
  // Set once an ended world's machines are confirmed stopped with autostart off; cleared on restore
  quiescedAt: timestamp('quiesced_at', { withTimezone: true }),
}, (t) => ({
  sceneIdx: index('hyperfy_worlds_scene_idx').on(t.sceneId),
  slugUq: uniqueIndex('hyperfy_worlds_slug_uq').on(t.slug).where(sql`${t.purgedAt} IS NULL`),
}))

// ── Hyperfy HUD pairings (a Hyperfy player is paired to a Virvi user, who approves on virvi.io) ──

export const hyperfyPairings = pgTable('hyperfy_pairings', {
  id: uuid('id').primaryKey().defaultRandom(),
  worldId: uuid('world_id').notNull().references(() => hyperfyWorlds.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }), // null until approval
  codeHash: text('code_hash').unique(), // SHA-256 of the pairing code; null once claimed
  secretHash: text('secret_hash'), // SHA-256 of the browser's claim secret; null for hosted (vouched) pairings
  hyperfyPlayerId: text('hyperfy_player_id'), // hosted worlds only
  playerName: text('player_name'),
  status: text('status').notNull().default('pending'), // pending | approved | refused | claimed | revoked
  codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }), // null for hosted pairings (idle-expiry instead)
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('hyperfy_pairings_user_idx').on(t.userId),
  worldIdx: index('hyperfy_pairings_world_idx').on(t.worldId),
  // Self pairings have a browser secret; hosted ones have a vouched player id. Exactly one.
  kindCheck: check('hyperfy_pairings_kind_check', sql`(${t.secretHash} IS NOT NULL) <> (${t.hyperfyPlayerId} IS NOT NULL)`),
}))

// ── Hyperfy World Virvi Auth (LIV-306: short-lived single-use PKCE authorization codes) ──

export const hyperfyAuthCodes = pgTable('hyperfy_auth_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  worldId: uuid('world_id').notNull().references(() => hyperfyWorlds.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: text('code_hash').notNull().unique(), // SHA-256 of opaque authorization code
  codeChallenge: text('code_challenge').notNull(), // PKCE S256 base64url challenge
  redirectOrigin: text('redirect_origin').notNull(), // strictly bound to world's origin
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  worldIdx: index('hyperfy_auth_codes_world_idx').on(t.worldId),
  userIdx: index('hyperfy_auth_codes_user_idx').on(t.userId),
  expiresIdx: index('hyperfy_auth_codes_expires_idx').on(t.expiresAt),
}))

// ── AR spaces ───────────────────────────────────────────────────────────────

export const arSpaces = pgTable('ar_spaces', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  place: text('place'), // address or description
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  published: boolean('published').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneIdx: index('ar_spaces_scene_idx').on(t.sceneId),
}))

export const arFloors = pgTable('ar_floors', {
  id: uuid('id').primaryKey().defaultRandom(),
  spaceId: uuid('space_id').notNull().references(() => arSpaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  heightM: real('height_m').notNull().default(0),
  sortOrder: integer('sort_order').notNull().default(0),
}, (t) => ({
  spaceIdx: index('ar_floors_space_idx').on(t.spaceId),
}))

export const arMarkers = pgTable('ar_markers', {
  id: uuid('id').primaryKey().defaultRandom(),
  floorId: uuid('floor_id').notNull().references(() => arFloors.id, { onDelete: 'cascade' }),
  ringId: bigint('ring_id', { mode: 'number' }).notNull().unique(),
  code: text('code').notNull().unique(),
  diameterMm: real('diameter_mm').notNull().default(140),
  whereText: text('where_text'), // where the ring is, shown to visitors before they arrive
  poseX: real('pose_x'),
  poseY: real('pose_y'),
  poseZ: real('pose_z'),
  headingDeg: real('heading_deg'),
  poseRecordedAt: timestamp('pose_recorded_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  floorIdx: index('ar_markers_floor_idx').on(t.floorId),
}))

// A per-space tweak to one scene instance ("Just this place"): the AR feed applies it; the scene itself is untouched.
export const arAdjustments = pgTable('ar_adjustments', {
  id: uuid('id').primaryKey().defaultRandom(),
  spaceId: uuid('space_id').notNull().references(() => arSpaces.id, { onDelete: 'cascade' }),
  instanceId: uuid('instance_id').notNull().references(() => sceneElementInstances.id, { onDelete: 'cascade' }),
  dPosition: jsonb('d_position').$type<Vec3>().notNull(), // metres
  dRotation: jsonb('d_rotation').$type<Vec3>().notNull(), // degrees, per Euler component
  scaleFactor: jsonb('scale_factor').$type<Vec3>().notNull(), // multipliers
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  spaceInstanceUnique: uniqueIndex('ar_adjustments_space_instance_unique').on(t.spaceId, t.instanceId),
}))

// A headset paired to a Virvi user. The headset holds a secret (only its sha256 is stored) and shows a code; the user
// approves the code on the website as personal or shared. Codes and secrets are credentials: never logged.
export const arDevices = pgTable('ar_devices', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }), // the approver; null until approval
  codeHash: text('code_hash').unique(), // SHA-256 of the pairing code; null once claimed
  secretHash: text('secret_hash').notNull(), // SHA-256 of the headset's secret, sent at start
  deviceName: text('device_name'),
  kind: text('kind'), // personal | shared, set on approval
  purpose: text('purpose').$type<ArDevicePurpose>().notNull().default('builder'), // builder | visitor
  status: text('status').notNull().default('pending'), // pending | approved | refused | claimed | revoked
  codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }), // set on claim; slides forward on each pass for a personal headset
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('ar_devices_user_idx').on(t.userId),
}))

// A visitor's report of a published space (Virvi Spaces menu → Report this space). Stores no identity: no IP, no device.
export const arReports = pgTable('ar_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  spaceId: uuid('space_id').notNull().references(() => arSpaces.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(), // offensive | unsafe | spam | other
  platform: text('platform').notNull(), // ar-quest
  status: text('status').notNull().default('open'), // open | resolved
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  statusIdx: index('ar_reports_status_idx').on(t.status, t.createdAt),
}))

// ── Email verification (LIV-161) ────────────────────────────────────────────

/** A link sent to confirm an email address. Only the token's SHA-256 is stored; single use, 24 hours. */
export const emailVerificationTokens = pgTable('email_verification_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** The address the link was sent to: it verifies only while it is still the account's email. */
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byUser: index('email_verification_tokens_user_idx').on(t.userId, t.createdAt) }))

// ── Terms of Service agreements ─────────────────────────────────────────────

/** One row per account per Terms version it agreed to (TERMS_VERSION in @virvixr/shared); older rows are its history. */
export const termsAcceptances = pgTable('terms_acceptances', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  version: text('version').notNull(),
  /** 'sign-up' (the box on the sign-up form) | 'prompt' (the agree screen) */
  via: text('via').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ oneEach: uniqueIndex('terms_acceptances_user_version_idx').on(t.userId, t.version) }))

// ── Privacy decisions (GDPR notice) ─────────────────────────────────────────

/**
 * Scene visitors' decisions on the analytics notice (ANALYTICS_CONSENT_VERSION), append-only: a new decision is a new
 * row, never an update. The current decision is the latest row for the current version. `subject_hash` is the
 * cross-scene key (analytics/consent.ts): an HMAC of the verified wallet or the guest id, never the raw value.
 */
export const analyticsConsents = pgTable('analytics_consents', {
  id: uuid('id').primaryKey().defaultRandom(),
  subjectHash: text('subject_hash').notNull(),
  /** 'accept' | 'decline' */
  decision: text('decision').notNull(),
  version: integer('version').notNull(),
  /** The analytics location the decision was made in, when Virvi knows it. */
  sceneId: uuid('scene_id').references(() => analyticsScenes.id, { onDelete: 'set null' }),
  platform: text('platform').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ bySubject: index('analytics_consents_subject_idx').on(t.subjectHash, t.version, t.createdAt) }))

/** Accounts' decisions on the dashboard privacy notice (PRIVACY_NOTICE_VERSION), append-only; they go with the account. */
export const privacyDecisions = pgTable('privacy_decisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** 'accept' | 'decline' */
  decision: text('decision').notNull(),
  version: integer('version').notNull(),
  /** 'prompt' (the dashboard notice) | 'settings' (the Settings row) */
  via: text('via').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byUser: index('privacy_decisions_user_idx').on(t.userId, t.version, t.createdAt) }))

// ── Password Reset Tokens ───────────────────────────────────────────────────

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const passwordResetTokensRelations = relations(passwordResetTokens, ({ one }) => ({
  user: one(users, {
    fields: [passwordResetTokens.userId],
    references: [users.id],
  }),
}))

// ── Upload Tokens (Companion Upload Flow) ──────────────────────────────────

export const uploadTokens = pgTable('upload_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(), // short alphanumeric code (e.g. "abc123")
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  sceneId: uuid('scene_id').references(() => scenes.id, { onDelete: 'cascade' }),
  maxUploads: integer('max_uploads').notNull().default(10),
  uploadCount: integer('upload_count').notNull().default(0),
  kinds: text('kinds').array(), // allowed upload kinds ('image' | 'model' | 'video'); null = any
  // The minter's identity at mint time, so uploads re-check their scene access as them
  minterWallet: text('minter_wallet'),
  minterVerified: boolean('minter_verified').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const uploadTokensRelations = relations(uploadTokens, ({ one }) => ({
  user: one(users, {
    fields: [uploadTokens.userId],
    references: [users.id],
  }),
  scene: one(scenes, {
    fields: [uploadTokens.sceneId],
    references: [scenes.id],
  }),
}))

// ── Venues, Bookings & Access Grants ─────────────────────────────────────────

const tstzrange = customType<{ data: string }>({
  dataType() {
    return 'tstzrange'
  },
})

export const venueKindEnum = pgEnum('venue_kind', ['permanent', 'popup'])
export const bookingStatusEnum = pgEnum('booking_status', ['pending', 'confirmed', 'live', 'ended', 'canceled'])
// Must match VENUE_SCOPES / VENUE_ROLES in @virvixr/shared (asserted in test/schema-venues.test.ts)
export const venueScopeEnum = pgEnum('venue_scope', [
  'screens',
  'playlist',
  'lights.cue',
  'lights.faders',
  'schedule',
  'presets',
  'audio',
  'moderation',
  'crew',
])
export const venueRoleEnum = pgEnum('venue_role', ['host', 'cohost', 'sound', 'vj', 'lighting', 'performer', 'door'])

export const venues = pgTable('venues', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id')
    .notNull()
    .unique()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  description: text('description'),
  kind: venueKindEnum('kind').notNull().default('permanent'),
  defaultPresetId: uuid('default_preset_id')
    .notNull()
    .references(() => scenePresets.id),
  timezone: text('timezone').notNull().default('UTC'),
  rules: jsonb('rules').$type<VenueRules>().notNull(),
  rentableElementIds: uuid('rentable_element_ids').array().notNull().default(sql`'{}'::uuid[]`),
  isListed: boolean('is_listed').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const bookings = pgTable(
  'bookings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    venueId: uuid('venue_id')
      .notNull()
      .references(() => venues.id, { onDelete: 'cascade' }),
    renterUserId: uuid('renter_user_id').references(() => users.id, { onDelete: 'set null' }),
    renterWallet: text('renter_wallet'),
    title: text('title').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    status: bookingStatusEnum('status').notNull().default('pending'),
    bookingPresetId: uuid('booking_preset_id').references(() => scenePresets.id, { onDelete: 'set null' }),
    holdExpiresAt: timestamp('hold_expires_at', { withTimezone: true }),
    paymentRef: jsonb('payment_ref'),
    blockedRange: tstzrange('blocked_range').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    venueIdx: index('bookings_venue_idx').on(t.venueId),
    statusIdx: index('bookings_status_idx').on(t.status),
    renterPresent: check('bookings_renter_present', sql`${t.renterUserId} IS NOT NULL OR ${t.renterWallet} IS NOT NULL`),
  }),
)

export const accessGrants = pgTable(
  'access_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    sceneId: uuid('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    walletAddress: text('wallet_address'), // lowercased
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    role: venueRoleEnum('role').notNull(),
    scopes: venueScopeEnum('scopes').array().notNull(),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
    validUntil: timestamp('valid_until', { withTimezone: true }).notNull(),
    grantedByUserId: uuid('granted_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bookingWallet: uniqueIndex('access_grants_booking_wallet_uq').on(t.bookingId, t.walletAddress),
    bookingUser: uniqueIndex('access_grants_booking_user_uq').on(t.bookingId, t.userId),
    sceneWallet: index('access_grants_scene_wallet_idx').on(t.sceneId, t.walletAddress),
    sceneUser: index('access_grants_scene_user_idx').on(t.sceneId, t.userId),
    subjectPresent: check('access_grants_subject_present', sql`${t.walletAddress} IS NOT NULL OR ${t.userId} IS NOT NULL`),
  }),
)

export const sceneRoleEnum = pgEnum('scene_role', ['cohost', 'editor', 'viewer'])
export const setupEndReasonEnum = pgEnum('setup_end_reason', ['redeployed', 'deleted', 'replaced'])

/** Permanent per-scene roles, addressed to a wallet (attached to a user once that wallet signs in). The host is scenes.ownerId, never a row here. */
export const sceneRoles = pgTable(
  'scene_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    walletAddress: text('wallet_address').notNull(), // lowercased
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    role: sceneRoleEnum('role').notNull(),
    grantedByUserId: uuid('granted_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    // An editor limited to part of the scene (LIV-32, a tenant): x and z bounds in metres; null edits everywhere
    area: jsonb('area').$type<EditArea>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => ({
    activeWallet: uniqueIndex('scene_roles_active_wallet_uq').on(t.sceneId, t.walletAddress).where(sql`${t.revokedAt} IS NULL`),
    byWallet: index('scene_roles_wallet_idx').on(t.walletAddress),
    byUser: index('scene_roles_user_idx').on(t.userId),
  }),
)

/**
 * What a Virvi-hosted model costs to draw (LIV-41), measured from its GLB once and kept by URL (a model URL's file never
 * changes). Filled in the background by scenes/model-stats.ts; `error` when the file couldn't be read.
 */
export const modelStats = pgTable('model_stats', {
  url: text('url').primaryKey(),
  triangles: integer('triangles'),
  textureCount: integer('texture_count'),
  /** Estimated GPU memory of its textures, mipmaps included */
  textureBytes: bigint('texture_bytes', { mode: 'number' }),
  /** Longest side of its largest texture, in pixels */
  maxTexturePx: integer('max_texture_px'),
  error: text('error'),
  measuredAt: timestamp('measured_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Who changed what in a scene, and when (LIV-32). One row per change; repeat edits of the same thing by the same person
 * within a minute are folded into one row (`count`), so dragging a model around doesn't fill the log. Written by
 * recordSceneActivity (scenes/activity.ts), never in the way of the change itself.
 */
/**
 * Scene rules (LIV-196, rules/rules.ts): "when this widget does this, do that", per preset. `trigger` is
 * { type: 'widget', widgetId, when } or { type: 'time', widgetId, timezone } (a Date and time widget's value arriving), `actions` a list of { type: 'show' | 'hide' | 'toggle', elementId } or
 * { type: 'preset', presetId }. The server runs them when a widget's value changes.
 */
export const sceneRules = pgTable(
  'scene_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    presetId: uuid('preset_id').notNull().references(() => scenePresets.id, { onDelete: 'cascade' }),
    name: text('name').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    trigger: jsonb('trigger').notNull(),
    actions: jsonb('actions').notNull(),
    /** A timed rule: the widget value it last ran (or skipped) for, so each date and time runs once. */
    firedFor: text('fired_for'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byPreset: index('scene_rules_preset_idx').on(t.presetId),
  }),
)

/** Scene state (LIV-158, scenes/state.ts): a small key-value store per scene for scene code; up to 100 keys of 4 KB. */
export const sceneState = pgTable(
  'scene_state',
  {
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.sceneId, t.key] }),
  }),
)

export const sceneActivity = pgTable(
  'scene_activity',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorWallet: text('actor_wallet'), // lowercased, when the change came from a wallet session
    /** Where the change was made: 'dashboard' (the web app or the REST API) or 'in_world' (a scene's HUD) */
    via: text('via').notNull(),
    action: text('action').notNull(), // e.g. element.created, role.granted (SCENE_ACTIVITY_ACTIONS)
    subjectType: text('subject_type'), // element type, 'preset', 'wallet', 'user', 'destination'…
    subjectId: text('subject_id'),
    subjectName: text('subject_name'),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    count: integer('count').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastAt: timestamp('last_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bySceneTime: index('scene_activity_scene_time_idx').on(t.sceneId, t.lastAt),
  }),
)

/**
 * The public status page (LIV-40): one row per component per minute the server checked it. A minute with no row for
 * `api` is a minute the server wasn't running, so gaps count as downtime. Kept for 90 days (purgeStatus).
 */
export const statusChecks = pgTable(
  'status_checks',
  {
    component: text('component').notNull(),
    minute: timestamp('minute', { withTimezone: true }).notNull(),
    /** 'up', 'degraded' or 'down' */
    state: text('state').notNull(),
    detail: text('detail'),
  },
  (t) => ({ pk: primaryKey({ columns: [t.component, t.minute] }) }),
)

/** An incident posted to the status page by a site admin (LIV-40), with its timeline in statusIncidentUpdates. */
export const statusIncidents = pgTable(
  'status_incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    /** investigating, identified, monitoring or resolved: the latest update's */
    status: text('status').notNull(),
    /** maintenance (planned) or incident */
    kind: text('kind').notNull().default('incident'),
    components: jsonb('components').$type<string[]>().notNull().default([]),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => ({ byCreated: index('status_incidents_created_idx').on(t.createdAt) }),
)

export const statusIncidentUpdates = pgTable(
  'status_incident_updates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => statusIncidents.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    body: text('body').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ byIncident: index('status_incident_updates_incident_idx').on(t.incidentId, t.createdAt) }),
)

/** One tenure of a location being set up in Virvi. At most one active (ended_at IS NULL) per location. */
export const locationSetups = pgTable(
  'location_setups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    analyticsSceneId: uuid('analytics_scene_id').notNull().references(() => analyticsScenes.id, { onDelete: 'cascade' }),
    virviSceneId: uuid('virvi_scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    hostUserId: uuid('host_user_id').references(() => users.id, { onDelete: 'set null' }),
    deploymentEntityId: text('deployment_entity_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: setupEndReasonEnum('end_reason'),
    // Saved per active SDK link. Never copy a layout when ownership changes.
    worldLayout: jsonb('world_layout').$type<import('@virvixr/shared').MultiSceneWorld>(),
  },
  (t) => ({
    oneActive: uniqueIndex('location_setups_one_active_uq').on(t.analyticsSceneId).where(sql`${t.endedAt} IS NULL`),
    byScene: index('location_setups_virvi_scene_idx').on(t.virviSceneId),
  }),
)

/** Last HUD panel a user had open per scene, so the smart wearable hand-off reopens it (LIV-192). */
export const remotePanelPrefs = pgTable(
  'remote_panel_prefs',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    panel: text('panel').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.sceneId] }) }),
)

export const venuesRelations = relations(venues, ({ one, many }) => ({
  scene: one(scenes, { fields: [venues.sceneId], references: [scenes.id] }),
  bookings: many(bookings),
}))

export const bookingsRelations = relations(bookings, ({ one, many }) => ({
  venue: one(venues, { fields: [bookings.venueId], references: [venues.id] }),
  grants: many(accessGrants),
}))

export const accessGrantsRelations = relations(accessGrants, ({ one }) => ({
  booking: one(bookings, { fields: [accessGrants.bookingId], references: [bookings.id] }),
}))

export const walletChallenges = pgTable('wallet_challenges', {
  nonce: text('nonce').primaryKey(),
  address: text('address').notNull(),
  message: text('message').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})

/** Single-use in-world sign-in hand-off codes (60 s). Only sha256(code) is stored, never the code. */
export const authHandoffCodes = pgTable('auth_handoff_codes', {
  codeHash: text('code_hash').primaryKey(), // sha256(code) hex; the code itself is never stored
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  wallet: text('wallet'), // lowercased verified wallet from the HUD's token; null only on an 'app' code (an account needn't have a wallet)
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  kind: text('kind').notNull().default('account'), // 'account' | 'scene' | 'app' | 'oauth' — what the exchange issues
  signInMethod: text('sign_in_method').$type<SignInMethod>(), // 'app' codes: the asking session's sign-in method, kept by the issued session
  sceneId: uuid('scene_id').references(() => scenes.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').references(() => analyticsScenes.id, { onDelete: 'cascade' }),
  passExpiresAt: timestamp('pass_expires_at', { withTimezone: true }), // scene codes: the minting pass's expiry, kept by the exchanged pass
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// ── Scene Library ────────────────────────────────────────────────────────────
// One shared library per scene: images and video (media_assets) and 3D models (asset_library_items) stay in their owner's account and are linked here.

export const sceneLibrary = pgTable(
  'scene_library',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    mediaAssetId: uuid('media_asset_id').references(() => mediaAssets.id, { onDelete: 'cascade' }),
    assetItemId: uuid('asset_item_id').references(() => assetLibraryItems.id, { onDelete: 'cascade' }),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    bookingId: uuid('booking_id').references(() => bookings.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    oneItem: check('scene_library_one_item', sql`(${t.mediaAssetId} IS NULL) <> (${t.assetItemId} IS NULL)`),
    mediaUq: uniqueIndex('scene_library_media_uq').on(t.sceneId, t.mediaAssetId).where(sql`${t.mediaAssetId} IS NOT NULL`),
    assetUq: uniqueIndex('scene_library_asset_uq').on(t.sceneId, t.assetItemId).where(sql`${t.assetItemId} IS NOT NULL`),
    byScene: index('scene_library_scene_idx').on(t.sceneId),
  }),
)

export const sceneLibraryRelations = relations(sceneLibrary, ({ one }) => ({
  scene: one(scenes, { fields: [sceneLibrary.sceneId], references: [scenes.id] }),
  mediaAsset: one(mediaAssets, { fields: [sceneLibrary.mediaAssetId], references: [mediaAssets.id] }),
  assetItem: one(assetLibraryItems, { fields: [sceneLibrary.assetItemId], references: [assetLibraryItems.id] }),
}))

// ── System Flags ─────────────────────────────────────────────────────────────
// Marker rows for one-time startup jobs (claimed atomically so replicas don't both run them).

/**
 * LIV-248: an account's automatic backups to storage its owner runs (backups/). The secret key is sealed (store.ts);
 * Virvi only puts objects in the bucket. Each run writes a new, dated export zip there.
 */
export const accountBackups = pgTable('account_backups', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull(),
  bucket: text('bucket').notNull(),
  region: text('region').notNull().default('auto'),
  prefix: text('prefix').notNull().default(''),
  accessKeyId: text('access_key_id').notNull(),
  secretEnc: text('secret_enc').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
  lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
  lastOkKey: text('last_ok_key'),
  lastOkBytes: integer('last_ok_bytes'),
  lastError: text('last_error'),
  failures: integer('failures').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const systemFlags = pgTable('system_flags', {
  key: text('key').primaryKey(),
  setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
})

// ── Ads ──────────────────────────────────────────────────────────────────────
// Ad spaces are scene elements (type 'ad_space'); ads are placed on them and measured by adEvents.

export const ads = pgTable('ads', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  kind: text('kind').$type<'house' | 'partner'>().notNull(),
  clickUrl: text('click_url').notNull(),
  status: text('status').$type<'active' | 'paused'>().notNull().default('active'),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  reviewStatus: text('review_status').$type<'pending' | 'approved' | 'rejected'>().notNull().default('pending'),
  audience: text('audience').$type<'family' | 'mature'>(),
  rejectReason: text('reject_reason'),
  reviewerKind: text('reviewer_kind').$type<'human' | 'ai'>(),
  reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  /** Locked-in buyer CPM (USD cents per 1,000 verified on-screen views) at campaign purchase (LIV-63). */
  cpmCents: integer('cpm_cents'),
})

export const adCreatives = pgTable('ad_creatives', {
  id: uuid('id').primaryKey().defaultRandom(),
  adId: uuid('ad_id').notNull().references(() => ads.id, { onDelete: 'cascade' }),
  shape: text('shape').notNull(), // '16:9' | '1:1' | '9:16' | '2:5'
  kind: text('kind').$type<'image' | 'video'>().notNull(),
  mediaAssetId: uuid('media_asset_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
  url: text('url').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const adPlacements = pgTable(
  'ad_placements',
  {
    adId: uuid('ad_id').notNull().references(() => ads.id, { onDelete: 'cascade' }),
    elementId: uuid('element_id').notNull().references(() => sceneElements.id, { onDelete: 'cascade' }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.adId, t.elementId] }),
  }),
)

export const adEvents = pgTable(
  'ad_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    adId: uuid('ad_id').notNull().references(() => ads.id, { onDelete: 'cascade' }),
    elementId: uuid('element_id').notNull(),
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    level: text('level').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    viewerKey: text('viewer_key').notNull(), // 'h:<keyed hash of scene and wallet>' (ads/viewer.ts), 'u:<sessionId>', or 'w:<wallet>' from before LIV-167
    verified: boolean('verified').notNull(),
    house: boolean('house').notNull(),
    dwellMs: integer('dwell_ms'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    onePerViewer: uniqueIndex('ad_events_unique_space_view').on(t.adId, t.elementId, t.level, t.day, t.viewerKey),
    byAdDay: index('ad_events_ad_day_idx').on(t.adId, t.day),
  }),
)

/**
 * Daily summaries of ad_events (LIV-190), kept forever: anonymous counts, no viewer keys. ads/summaries.ts writes each
 * closed day once; ads/report.ts reads them for summarized days, so the raw rows of those days may be deleted.
 * Per space: the rows that day (what "By space" counts) and the paid look times behind the average.
 */
export const adDailySpace = pgTable(
  'ad_daily_space',
  {
    adId: uuid('ad_id').notNull().references(() => ads.id, { onDelete: 'cascade' }),
    elementId: uuid('element_id').notNull(),
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    level: text('level').notNull(),
    verified: boolean('verified').notNull(),
    views: integer('views').notNull(),
    lookMsSum: bigint('look_ms_sum', { mode: 'number' }).notNull().default(0),
    lookCount: integer('look_count').notNull().default(0),
  },
  (t) => ({ pk: primaryKey({ columns: [t.adId, t.elementId, t.day, t.level, t.verified] }) }),
)

/** Per ad per day: unique viewers across all its spaces (what the totals and "By day" count). */
export const adDailyViewers = pgTable(
  'ad_daily_viewers',
  {
    adId: uuid('ad_id').notNull().references(() => ads.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    level: text('level').notNull(),
    verified: boolean('verified').notNull(),
    viewers: integer('viewers').notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.adId, t.day, t.level, t.verified] }) }),
)

/** Append-only log of review decisions; `ads` holds the current state. */
export const adReviews = pgTable(
  'ad_reviews',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    adId: uuid('ad_id').notNull().references(() => ads.id, { onDelete: 'cascade' }),
    decision: text('decision').$type<'approved' | 'rejected' | 'reset'>().notNull(),
    audience: text('audience').$type<'family' | 'mature'>(),
    reason: text('reason'),
    reviewerKind: text('reviewer_kind').$type<'human' | 'ai' | 'system'>().notNull(),
    reviewerId: uuid('reviewer_id'),
    reviewerLabel: text('reviewer_label'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byAd: index('ad_reviews_ad_idx').on(t.adId, t.createdAt),
  }),
)

/** Owner content setting per ad space ('family' | 'all' | 'approve') & house-ad opt-in; no row means defaults. */
export const adSpaceSettings = pgTable('ad_space_settings', {
  elementId: uuid('element_id').primaryKey().references(() => sceneElements.id, { onDelete: 'cascade' }),
  content: text('content').$type<'family' | 'all' | 'approve'>().notNull(),
  allowHouseAds: boolean('allow_house_ads').notNull().default(true),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** Per-owner, per-space daily accrued house-ad earnings ledger (LIV-62). */
export const adHouseEarnings = pgTable(
  'ad_house_earnings',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    day: date('day', { mode: 'string' }).notNull(),
    sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
    elementId: uuid('element_id').notNull(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
    verifiedOnScreenViews: integer('verified_on_screen_views').notNull().default(0),
    distinctWallets: integer('distinct_wallets').notNull().default(0),
    /** Rate snapshot in effect on `day` (USD cents per 1,000 verified on-screen views); never recalculated retroactively. */
    rateCpmCents: integer('rate_cpm_cents').notNull(),
    rateSource: text('rate_source').$type<'network_average' | 'interim_floor'>().notNull(),
    earnedCents: integer('earned_cents').notNull().default(0),
    status: text('status').$type<'accrued' | 'held_review' | 'budget_exhausted' | 'paid'>().notNull().default('accrued'),
    flagReason: text('flag_reason'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    onePerDaySpace: uniqueIndex('ad_house_earnings_day_element_idx').on(t.day, t.elementId),
    byOwnerDay: index('ad_house_earnings_owner_day_idx').on(t.ownerUserId, t.day),
    bySceneDay: index('ad_house_earnings_scene_day_idx').on(t.sceneId, t.day),
  }),
)

/** Singleton ad pricing configuration & admin overrides (LIV-63). */
export const adPricingSettings = pgTable('ad_pricing_settings', {
  id: text('id').primaryKey().default('default'),
  config: jsonb('config').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** Append-only audit trail of computed ad prices and inputs (LIV-63). */
export const adPricingSnapshots = pgTable(
  'ad_pricing_snapshots',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
    reason: text('reason'),
    config: jsonb('config').notNull(),
    networkAverage: jsonb('network_average').notNull(),
    spaceQuotes: jsonb('space_quotes').notNull(),
    spaceCount: integer('space_count').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => ({
    byComputedAt: index('ad_pricing_snapshots_computed_at_idx').on(t.computedAt),
  }),
)

/** An ad space owner's decision on a specific ad. */
export const adSpaceApprovals = pgTable(
  'ad_space_approvals',
  {
    adId: uuid('ad_id').notNull().references(() => ads.id, { onDelete: 'cascade' }),
    elementId: uuid('element_id').notNull().references(() => sceneElements.id, { onDelete: 'cascade' }),
    decision: text('decision').$type<'approved' | 'declined'>().notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.adId, t.elementId] }),
  }),
)

/** Advertisers who asked for early access from the landing page. One row per email (lowercased); a resubmit updates it. */
export const advertiserLeads = pgTable('advertiser_leads', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name'),
  company: text('company'),
  website: text('website'),
  message: text('message'),
  consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** Self-serve advertiser campaign purchases backed by Stripe Checkout (LIV-25 Step 3). */
export const adCampaigns = pgTable(
  'ad_campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    buyerUserId: uuid('buyer_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    adId: uuid('ad_id').notNull().unique().references(() => ads.id, { onDelete: 'cascade' }),
    buyKind: text('buy_kind').$type<'network' | 'specific_spaces' | 'weekly_rental'>().notNull(),
    venueTypes: text('venue_types').array().notNull().default(sql`'{}'::text[]`),
    targetElementIds: uuid('target_element_ids').array().notNull().default(sql`'{}'::uuid[]`),
    audience: text('audience').$type<'family' | 'mature'>().notNull().default('family'),
    budgetCents: integer('budget_cents').notNull(),
    cpmCents: integer('cpm_cents').notNull(),
    estimatedViews: integer('estimated_views').notNull().default(0),
    rentalWeeks: integer('rental_weeks'),
    status: text('status').$type<'pending_payment' | 'pending_review' | 'active' | 'paused' | 'completed' | 'refunded'>().notNull().default('pending_payment'),
    stripeSessionId: text('stripe_session_id').unique(),
    stripePaymentIntentId: text('stripe_payment_intent_id').unique(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byBuyer: index('ad_campaigns_buyer_idx').on(t.buyerUserId, t.createdAt),
    byStatus: index('ad_campaigns_status_idx').on(t.status),
  }),
)

// ── Virvi Summit ─────────────────────────────────────────────────────────────
/** Sign-ups from virvi.io/summit: one row per lowercased email, a resubmit updates it. Admin-readable only; deleted by 31 August 2027. */
export const summitSignups = pgTable('summit_signups', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  joinAs: text('join_as').notNull(), // online | in_person | watch_party
  partySize: integer('party_size'), // in_person only, 1–4
  city: text('city'), // watch_party only
  expectedGuests: integer('expected_guests'), // watch_party only, 1–500
  interests: text('interests').array().notNull().default(sql`'{}'::text[]`),
  source: text('source'), // the ?ref= they came from
  inPersonStatus: text('in_person_status'), // requested | confirmed | declined; null unless join_as is in_person
  consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('summit_signups_created_idx').on(t.createdAt)])

/** Sign-ups for news of the Virvi AR apps' launch, from virvi.io/downloads: one row per lowercased email, a resubmit replaces its apps. Admin-readable only; deleted 90 days after the last chosen app launches, or on request. */
export const appLaunchSignups = pgTable('app_launch_signups', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  apps: text('apps').array().notNull(), // quest | iphone | vision_pro
  consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('app_launch_signups_created_idx').on(t.createdAt)])

// ── Room Scan ────────────────────────────────────────────────────────────────
/** A room scan a personal headset uploaded: the normalised layout only (metres, Y up), never images or raw device output. Owner-readable only. */
export const roomScans = pgTable('room_scans', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id'),
  name: text('name').notNull(),
  source: text('source').notNull(), // the first room's anchor.source
  layout: jsonb('layout').$type<RoomScanLayout>().notNull(),
  plot: jsonb('plot').$type<Plot>(), // computed once at upload; null for older rows and homes too big for any plot
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('room_scans_user_idx').on(t.userId),
}))

/** A generated 3D set built from a scan. Deleting the scan keeps the set (scan_id goes null). */
export const roomSets = pgTable('room_sets', {
  id: uuid('id').primaryKey().defaultRandom(),
  scanId: uuid('scan_id').references(() => roomScans.id, { onDelete: 'set null' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  options: jsonb('options').notNull(),
  nudges: jsonb('nudges').notNull().default({}),
  storageKey: text('storage_key').notNull(),
  glbUrl: text('glb_url').notNull(),
  triangles: integer('triangles').notNull(),
  plot: jsonb('plot').notNull(),
  offset: jsonb('offset').notNull(),
  sceneElementId: uuid('scene_element_id').references(() => sceneElements.id, { onDelete: 'set null' }),
  assetItemId: uuid('asset_item_id').references(() => assetLibraryItems.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  scanIdx: index('room_sets_scan_idx').on(t.scanId),
  elementIdx: index('room_sets_scene_element_idx').on(t.sceneElementId),
}))

// ── Design Studio ────────────────────────────────────────────────────────────
// A design is one conversation that builds wearable pieces (or one emote) through an agent on a Fly worker machine.
// Files never live here: they are in the private studio bucket under designs/<id>/ (src/studio/store.ts).

export const studioDesigns = pgTable('studio_designs', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind').notNull(), // wearable | emote | scene (buildings and furniture)
  agent: text('agent').notNull(), // claude | codex | grok
  // For a scene design: what the person chose at creation (building | decor). Only used until the design has pieces;
  // after that its pieces say (studio/designs.ts sceneShapeOf). Null for other kinds and for older scenes.
  sceneShape: text('scene_shape'),
  status: text('status').notNull().default('idle'), // idle | building
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  lastJobAt: timestamp('last_job_at', { withTimezone: true }),
  machineId: text('machine_id'),
  // Set while one server creates the design's machine, so concurrent prompts create it once (stale after 2 min)
  machineClaimedAt: timestamp('machine_claimed_at', { withTimezone: true }),
  // SHA-256 of the machine's STUDIO_WORKER_TOKEN; the token itself is never stored
  workerTokenHash: text('worker_token_hash').unique(),
  // When the machine was last started ahead of a prompt (POST /designs/:id/warm): at most once per 5 minutes, and the
  // sweep counts it as activity, so it doesn't destroy a machine just warmed
  warmedAt: timestamp('warmed_at', { withTimezone: true }),
  // Set by the first paid finalize. The design stops counting as open once every piece is finalized (LIV-81), even
  // while it is revised; a partly finalized one still counts (designs.ts openDesignCount)
  finalizedAt: timestamp('finalized_at', { withTimezone: true }),
  // The wall of fame: the owner opted a finalized design in (shown), an admin took it down (hidden), and the owner's
  // link to the design's Marketplace page
  wallShownAt: timestamp('wall_shown_at', { withTimezone: true }),
  wallHiddenAt: timestamp('wall_hidden_at', { withTimezone: true }),
  wallMarketplaceUrl: text('wall_marketplace_url'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  ownerIdx: index('studio_designs_owner_idx').on(t.ownerId),
}))

export const studioPieces = pgTable('studio_pieces', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  category: text('category').notNull(),
  name: text('name').notNull(),
  latestRevisionId: uuid('latest_revision_id'), // no FK: revisions reference pieces
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  categoryUq: uniqueIndex('studio_pieces_design_category_uq').on(t.designId, t.category),
}))

export const studioRevisions = pgTable('studio_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  pieceId: uuid('piece_id').notNull().references(() => studioPieces.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  // The job that made it; the revision log reads the prompt, agent, model, skills SHA and cost from there
  jobId: uuid('job_id').notNull(),
  changeKind: text('change_kind').notNull(),
  meta: jsonb('meta').notNull(),
  checker: jsonb('checker'), // { pass, failures, warnings }
  files: jsonb('files').$type<string[]>().notNull(), // contract paths, under designs/<d>/jobs/<jobId>/
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  numberUq: uniqueIndex('studio_revisions_piece_number_uq').on(t.pieceId, t.number),
}))

/**
 * How a prompt job's machine was got (`machine`: made for it, started from stopped, already running, or run by hand),
 * the seconds from the job's createdAt to each step, and the worker's own boot (`boot` seconds, and whether it
 * restored a workspace). A step the job never reached, or an older worker never reported, is absent.
 */
export type JobTimings = {
  machine?: 'created' | 'started' | 'running' | 'external'
  taken?: number
  screening?: number
  building?: number
  firstProgress?: number
  done?: number
  boot?: number
  restored?: boolean
}

export const studioJobs = pgTable('studio_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  type: text('type').notNull(), // prompt | render
  status: text('status').notNull().default('queued'), // queued | taken | done | failed
  payload: jsonb('payload').notNull(), // the contract's Job, without jobId
  result: jsonb('result'),
  // What the worker last reported, kept so a client that polls (the scene) sees it: the phase, and the last 5 progress lines
  phase: text('phase'),
  progress: jsonb('progress').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  // Whether the prompt used the owner's allowance, and on which UTC day (refunds and cost go to that day)
  counted: boolean('counted').notNull().default(false),
  countedDay: date('counted_day', { mode: 'string' }),
  countedFrom: text('counted_from'), // allowance | pool_gift | pool_credit | gift | credit: where a counted prompt is given back to
  // When countedFrom is pool_gift or pool_credit: which pool contribution paid for this prompt (LIV-159 phase 2)
  countedPoolContributionId: uuid('counted_pool_contribution_id').references((): AnyPgColumn => studioDesignPoolContributions.id, { onDelete: 'set null' }),
  // A prompt a Virvi admin sent on the owner's design (Virvi support): never counted, its cost on nobody's allowance
  byAdminId: uuid('by_admin_id'),
  // Who sent a prompt job; null means the owner (every row from before collaboration)
  userId: uuid('user_id'),
  // A render nobody is waiting on (the rest of an Inspect sphere): jobs/next hands these out after the others
  background: boolean('background').notNull().default(false),
  // The owner's free "Try again with this feedback" (LIV-142): the prompt job of the 👎'd revision it retries. At
  // most one per revision, held by the database
  feedbackFor: uuid('feedback_for'),
  // A prompt job's wait, filled in as it goes (studio/timings.ts): how its machine was got, and seconds from createdAt
  // to each step. Null for other jobs and for prompts from before it
  timings: jsonb('timings').$type<JobTimings>(),
  takenAt: timestamp('taken_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  designStatusIdx: index('studio_jobs_design_status_idx').on(t.designId, t.status, t.createdAt),
  // One prompt at a time per design, held by the database
  oneOpenPromptUq: uniqueIndex('studio_jobs_one_open_prompt_uq')
    .on(t.designId)
    .where(sql`${t.type} = 'prompt' AND ${t.status} IN ('queued', 'taken')`),
  feedbackForUq: uniqueIndex('studio_jobs_feedback_for_uq').on(t.feedbackFor).where(sql`${t.feedbackFor} IS NOT NULL`),
}))

export const studioMessages = pgTable('studio_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  role: text('role').notNull(), // user | agent | system
  agent: text('agent'),
  text: text('text').notNull(),
  jobId: uuid('job_id'),
  proposal: jsonb('proposal'),
  // The collaborator who sent a user message; null means the owner (every row from before collaboration)
  userId: uuid('user_id'),
  // A user message a Virvi admin wrote (shown as Virvi support, never as the owner's words)
  byAdminId: uuid('by_admin_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  designIdx: index('studio_messages_design_idx').on(t.designId, t.createdAt),
}))

// ── Design Studio help requests ─────────────────────────────────────────────────────────────────────────────────
// Someone on a design pressed Help: Virvi support is asked to step in. One open request per design, held by the
// database; support's reply (a note or a prompt) resolves it, or support marks it resolved.
export const studioHelpRequests = pgTable('studio_help_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: uuid('resolved_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  oneOpenUq: uniqueIndex('studio_help_requests_one_open_uq').on(t.designId).where(sql`${t.resolvedAt} IS NULL`),
  userIdx: index('studio_help_requests_user_idx').on(t.userId, t.createdAt),
}))

// ── Design Studio ratings and what Virvi learns from them (LIV-142) ──────────────────────────────────────────────
// A revision is a prompt job that changed pieces: its owner rates it 👍 or 👎 (one rating per user per revision; clearing
// deletes the row). The revision's kind, agent, model, prompt and cost are copied in, so the queue and the digest read
// them without the job.
export const studioRatings = pgTable('studio_ratings', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id').notNull().references(() => studioJobs.id, { onDelete: 'cascade' }),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  rating: text('rating').notNull(), // up | down
  tags: jsonb('tags').$type<string[]>().notNull().default([]), // a 👎's tags (studio/ratings.ts RATING_TAGS)
  note: text('note'),
  kind: text('kind').notNull(),
  agent: text('agent'),
  model: text('model'),
  prompt: text('prompt'),
  costUsd: doublePrecision('cost_usd'),
  // The admin queue: a 👎 someone looked at, and one that could be caught by an automatic check
  handledAt: timestamp('handled_at', { withTimezone: true }),
  handledBy: uuid('handled_by'),
  autoCheck: boolean('auto_check').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  jobUserUq: uniqueIndex('studio_ratings_job_user_uq').on(t.jobId, t.userId),
  ratingIdx: index('studio_ratings_rating_idx').on(t.rating, t.createdAt),
  designIdx: index('studio_ratings_design_idx').on(t.designId),
}))

// Lessons for the agent, per design kind: drafted (by an admin, or by Claude from a batch of 👎s), then approved by an
// admin. Approved and on, they go with every new prompt of their kind (designs.ts queuePrompt, the job's `lessons`).
export const studioLessons = pgTable('studio_lessons', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').notNull(), // wearable | emote | scene
  text: text('text').notNull(),
  status: text('status').notNull().default('draft'), // draft | approved
  enabled: boolean('enabled').notNull().default(true),
  sourceRatingIds: jsonb('source_rating_ids').$type<string[]>().notNull().default([]),
  drafted: text('drafted').notNull().default('admin'), // admin | claude
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
  approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  kindIdx: index('studio_lessons_kind_idx').on(t.kind, t.createdAt),
}))

// The weekly ratings digest: one row per week (its Monday, UTC) once a server claims it, so the email goes once across
// restarts and servers. `sentAt` is set once mailed; a week with no ratings is never mailed. A claim an hour old with
// nothing sent (the server died mid-send) is claimed again.
export const studioDigestWeeks = pgTable('studio_digest_weeks', {
  weekStart: date('week_start', { mode: 'string' }).primaryKey(),
  ratings: integer('ratings').notNull().default(0),
  claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// The agent a new design of each kind starts on, set by an admin; a kind with no row keeps the page's own default
export const studioKindDefaults = pgTable('studio_kind_defaults', {
  kind: text('kind').primaryKey(),
  agent: text('agent').notNull(),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Example prompts someone sent as a design's first prompt (src/studio/prompt-ideas.ts): one row per idea, so it is never
// offered again to anyone. Who and which design are kept for the record; deleting either keeps the idea retired.
export const studioIdeaUses = pgTable('studio_idea_uses', {
  ideaId: text('idea_id').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  designId: uuid('design_id').references(() => studioDesigns.id, { onDelete: 'set null' }),
  usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
})

// People on someone else's design (collaboration, LIV-159). A row is kept after the member leaves (leftAt set), so
// "Finalized while you were on it" can still find the design. One open membership per user and design.
export const studioDesignMembers = pgTable('studio_design_members', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').notNull(), // collaborator | viewer
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  leftAt: timestamp('left_at', { withTimezone: true }),
}, (t) => ({
  openUq: uniqueIndex('studio_design_members_open_uq').on(t.designId, t.userId).where(sql`${t.leftAt} IS NULL`),
  userIdx: index('studio_design_members_user_idx').on(t.userId),
}))

// Shared prompt pool contributions for a design (LIV-159 phase 2).
// Gifted prompts skip the sender's daily cost ceiling; bought prompts (credit) remain subject to it.
// Oldest open contribution is spent first; unspent prompts return to their giver on take-back, leave, remove, archive, or delete.
export const studioDesignPoolContributions = pgTable('studio_design_pool_contributions', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  kind: text('kind').$type<'gift' | 'credit'>().notNull(),
  amount: integer('amount').notNull(),
  remaining: integer('remaining').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, (t) => ({
  designOrderIdx: index('studio_design_pool_contrib_design_idx').on(t.designId, t.createdAt),
  designUserIdx: index('studio_design_pool_contrib_user_idx').on(t.designId, t.userId),
}))

// Append-only ledger of every pool movement (add, spend, give_back, take_back, return) so pool counts are always explainable.
export const studioDesignPoolLedger = pgTable('studio_design_pool_ledger', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  contributionId: uuid('contribution_id').references(() => studioDesignPoolContributions.id, { onDelete: 'set null' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  kind: text('kind').$type<'gift' | 'credit'>().notNull(),
  action: text('action').$type<'add' | 'spend' | 'give_back' | 'take_back' | 'return'>().notNull(),
  delta: integer('delta').notNull(),
  reason: text('reason'),
  jobId: uuid('job_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  designIdx: index('studio_design_pool_ledger_design_idx').on(t.designId, t.createdAt),
}))

// An invite to a design by email. The token is stored plainly, like orgInvites.token. userId is the account the email
// matched when it was sent, if any.
export const studioDesignInvites = pgTable('studio_design_invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  // Exactly one of the two: an email (trimmed, lower-cased) or a wallet (lower-cased 0x address)
  email: text('email'),
  wallet: text('wallet'),
  role: text('role').notNull(), // collaborator | viewer
  token: text('token').notNull().unique(), // 32 random bytes, base64url
  invitedBy: uuid('invited_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  declinedAt: timestamp('declined_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  // The email: sent on create and each resend (at most one resend an hour, 3 in all)
  resendCount: integer('resend_count').notNull().default(0),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
}, (t) => ({
  openUq: uniqueIndex('studio_design_invites_open_uq').on(t.designId, t.email)
    .where(sql`${t.acceptedAt} IS NULL AND ${t.declinedAt} IS NULL AND ${t.cancelledAt} IS NULL`),
  openWalletUq: uniqueIndex('studio_design_invites_open_wallet_uq').on(t.designId, t.wallet)
    .where(sql`${t.acceptedAt} IS NULL AND ${t.declinedAt} IS NULL AND ${t.cancelledAt} IS NULL`),
  // The sign-in claim (claimWalletInvites): wallet invites still waiting for an account
  walletWaitIdx: index('studio_design_invites_wallet_wait_idx').on(t.wallet)
    .where(sql`${t.wallet} IS NOT NULL AND ${t.userId} IS NULL`),
  oneTarget: check('studio_design_invites_one_target', sql`(${t.email} IS NULL) <> (${t.wallet} IS NULL)`),
}))

// In-app notifications. data carries names and design titles only, never prompt or chat text. An unread row with a
// groupKey is updated in place instead of adding another.
export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  data: jsonb('data').notNull(),
  groupKey: text('group_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
  /** Timestamp when this notification was delivered via instant email or daily digest (LIV-30). */
  emailedAt: timestamp('emailed_at', { withTimezone: true }),
}, (t) => ({
  userCreatedIdx: index('notifications_user_created_idx').on(t.userId, t.createdAt.desc()),
  unreadGroupUq: uniqueIndex('notifications_unread_group_uq').on(t.userId, t.groupKey)
    .where(sql`${t.readAt} IS NULL AND ${t.groupKey} IS NOT NULL`),
}))

// Per-user notification preferences across in-app, in-world, and email channels (LIV-30).
// Legacy `muted` is kept in sync with `channels[group].inApp === false` for full backwards compatibility.
export const notificationSettings = pgTable('notification_settings', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  muted: text('muted').array().notNull().default(sql`'{}'::text[]`),
  channels: jsonb('channels').$type<Record<string, { inApp?: boolean; inWorld?: boolean; email?: 'off' | 'instant' | 'daily' }>>().notNull().default({}),
  emailDigestEnabled: boolean('email_digest_enabled').notNull().default(true),
  lastEmailSentAt: timestamp('last_email_sent_at', { withTimezone: true }),
  lastDigestSentAt: timestamp('last_digest_sent_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Files the owner gives the agent: images (references, textures, logos) and GLBs. Kept at uploadKey(designId, id).
export const studioUploads = pgTable('studio_uploads', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), // cleaned, unique within the design; the agent sees it as uploads/<name>
  kind: text('kind').notNull(), // image | model | audio
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  designIdx: index('studio_uploads_design_idx').on(t.designId, t.createdAt),
  nameUq: uniqueIndex('studio_uploads_design_name_uq').on(t.designId, t.name),
}))

// Prompts turned down as off-topic, by the scope check or by the agent (src/studio/scope.ts)
export const studioScopeEvents = pgTable('studio_scope_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  designId: uuid('design_id').references(() => studioDesigns.id, { onDelete: 'set null' }),
  jobId: uuid('job_id'),
  by: text('by').notNull(), // check | agent
  category: text('category').notNull(), // coding | writing | research | chat | other
  note: text('note').notNull(), // the model's own words: for the owner, never shown to the user
  message: text('message').notNull(), // the user's message, first 2,000 characters
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('studio_scope_events_user_idx').on(t.userId, t.createdAt),
}))

// An account flagged to the owner for repeated turn-downs; at most one open at a time
export const studioFlags = pgTable('studio_flags', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('open'), // open | dismissed
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by'),
}, (t) => ({
  openUq: uniqueIndex('studio_flags_open_uq').on(t.userId).where(sql`status = 'open'`),
}))

// An account whose studio access the owner paused: no prompts, designs, renders, uploads or top-ups
export const studioPauses = pgTable('studio_pauses', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  pausedAt: timestamp('paused_at', { withTimezone: true }).notNull().defaultNow(),
  pausedBy: uuid('paused_by'),
})

export const studioRenders = pgTable('studio_renders', {
  id: uuid('id').primaryKey().defaultRandom(),
  revisionId: uuid('revision_id').notNull().references(() => studioRevisions.id, { onDelete: 'cascade' }),
  viewKey: text('view_key').notNull(), // <mode>-<bodyShape>-<outfit>[-<emote>], as the contract names render folders
  jobId: uuid('job_id').notNull(), // frames are stored under this job's files
  frames: integer('frames').notNull().default(0),
  // The rate the frames play at, for a view that has its own (an emote's On avatar); null plays at the page's 12
  fps: doublePrecision('fps'),
  status: text('status').notNull(), // queued | ready | failed
  // An Inspect view showing its ring while the full sphere renders: the job whose frames will replace it
  pendingJobId: uuid('pending_job_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  viewUq: uniqueIndex('studio_renders_revision_view_uq').on(t.revisionId, t.viewKey),
}))

/** Leak-trace audit log for untextured clay preview mesh fetches in the Design Studio hybrid editor (LIV-179). */
export const studioPreviewMeshFetches = pgTable('studio_preview_mesh_fetches', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  revisionId: uuid('revision_id').notNull().references(() => studioRevisions.id, { onDelete: 'cascade' }),
  category: text('category').notNull(),
  bodyShape: text('body_shape').notNull(), // male | female
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  ipAddress: text('ip_address'),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  designFetchedIdx: index('studio_preview_mesh_fetches_design_idx').on(t.designId, t.fetchedAt),
  userFetchedIdx: index('studio_preview_mesh_fetches_user_idx').on(t.userId, t.fetchedAt),
}))

// An emote view with every piece of the design worn: tied to the set of piece revisions it was rendered from
// (`revisions`, their ids sorted and comma-joined), so a change to any piece leaves it behind
export const studioSetRenders = pgTable('studio_set_renders', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  revisions: text('revisions').notNull(),
  viewKey: text('view_key').notNull(), // walk-<bodyShape>-<outfit>-<emote|own>
  jobId: uuid('job_id').notNull(), // frames are stored under this job's files, at renders/set/<viewKey>/
  frames: integer('frames').notNull().default(0),
  fps: doublePrecision('fps'),
  status: text('status').notNull(), // queued | ready | failed
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  viewUq: uniqueIndex('studio_set_renders_view_uq').on(t.designId, t.revisions, t.viewKey),
}))

// What the owner said about an emote on a body shape, for one set of piece revisions
export const studioEmoteChecks = pgTable('studio_emote_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  revisions: text('revisions').notNull(),
  emote: text('emote').notNull(), // a base emote, or own for an emote design
  bodyShape: text('body_shape').notNull(),
  state: text('state').notNull(), // fine | clipping
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  checkUq: uniqueIndex('studio_emote_checks_uq').on(t.designId, t.revisions, t.emote, t.bodyShape),
}))

export const studioUsageDays = pgTable('studio_usage_days', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  day: date('day', { mode: 'string' }).notNull(), // UTC
  prompts: integer('prompts').notNull().default(0),
  costUsd: doublePrecision('cost_usd').notNull().default(0),
  promptHelps: integer('prompt_helps').notNull().default(0), // "Improve my prompt" uses (src/studio/prompt-help.ts), not prompts
}, (t) => ({
  pk: primaryKey({ columns: [t.userId, t.day] }),
}))

/** What all signed-out trials together have cost on a UTC day (the global trial budget). */
export const studioTrialSpendDays = pgTable('studio_trial_spend_days', {
  day: date('day', { mode: 'string' }).primaryKey(),
  costUsd: doublePrecision('cost_usd').notNull().default(0),
})

/** The signed-out trial funnel. `user_id` is not a foreign key: rows outlive the trial (it is deleted on expiry or merge). */
export const trialEvents = pgTable('trial_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id'),
  kind: text('kind').notNull(), // started | prompt | blocked | signed_up | expired
  action: text('action'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userKindIdx: index('trial_events_user_kind_idx').on(t.userId, t.kind),
  // at most one `blocked` row per trial (recordTrialBlocked relies on it)
  blockedUq: uniqueIndex('trial_events_blocked_uq').on(t.userId).where(sql`${t.kind} = 'blocked'`),
}))

/** One line of a studio checkout: a piece's revision and what it costs (src/studio/pricing.ts). */
export type PaymentLine = {
  category: string
  revisionId: string
  revisionNumber: number
  pieceName: string
  priceKind: 'first' | 'first_extra' | 'revision' | 'revision_extra'
  amountCents: number
  waived: boolean
  gift?: boolean // a first-finalize line paid by a free-finalize credit
  admin?: boolean // free: the customer is a Virvi admin
  selfHosted?: boolean // LIV-157: free because this is a self-hosted server's Studio
  creditCents?: number // how much of the line's charged cents credit paid
  // Of a MANA payment reopened late in its grace: what neither the credit nor the free finalize it held again, nor its
  // MANA, paid of the line (ruling R9). The owner absorbs it; it is never refunded or credited back.
  absorbedCents?: number
  giftCents?: number // how much of it the credit covers (at most the gift cap); missing on older lines: all of it
  footprint?: string // a scene building's footprint, which sets its price
  held?: boolean // a mistake report past the instant limit: charged, and its report waits for the owner
  reportText?: string // a waived or held line's mistake report, stored as a report at grant time
}

// A one-time Stripe Checkout: finalizing pieces, or a prompt top-up. Nothing is charged when every line is waived.
export const studioPayments = pgTable('studio_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Null once the payer's account is deleted: the payment stays, because entitlements reference it
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  designId: uuid('design_id').references(() => studioDesigns.id, { onDelete: 'cascade' }), // null for a top-up
  kind: text('kind').notNull(), // finalize | topup
  status: text('status').notNull().default('pending'), // pending | paid | expired
  amountCents: integer('amount_cents').notNull(),
  lines: jsonb('lines').$type<PaymentLine[]>().notNull().default([]),
  prompts: integer('prompts').notNull().default(0), // a top-up's prompts
  giftsHeld: integer('gifts_held').notNull().default(0), // free-finalize credits held for this checkout's gift lines
  method: text('method').notNull().default('card'), // card | mana | credit
  creditHeldCents: integer('credit_held_cents').notNull().default(0), // credit held for this checkout until it settles
  manaAmountWei: text('mana_amount_wei'), // the quoted MANA amount, unique among open quotes
  manaUsdRate: text('mana_usd_rate'),
  manaTxHash: text('mana_tx_hash').unique(),
  stripeSessionId: text('stripe_session_id').unique(),
  stripeSessionUrl: text('stripe_session_url'),
  stripePaymentIntent: text('stripe_payment_intent'),
  refundedCents: integer('refunded_cents').notNull().default(0),
  // Owed back (a duplicate, or an overcharge found at grant time) until Stripe confirms it; the sweep retries
  refundDueCents: integer('refund_due_cents').notNull().default(0),
  refundAttempts: integer('refund_attempts').notNull().default(0),
  // A finalize a Virvi admin granted on the owner's behalf, free (the payment is the owner's; this is who granted it)
  byAdminId: uuid('by_admin_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  paidAt: timestamp('paid_at', { withTimezone: true }),
}, (t) => ({
  userIdx: index('studio_payments_user_idx').on(t.userId, t.createdAt),
  manaOpenIdx: uniqueIndex('studio_payments_mana_open_idx').on(t.manaAmountWei).where(sql`${t.status} = 'pending'`),
}))

// A paid revision: its files can be downloaded as the package the finalize job builds
export const studioEntitlements = pgTable('studio_entitlements', {
  id: uuid('id').primaryKey().defaultRandom(),
  revisionId: uuid('revision_id').notNull().unique().references(() => studioRevisions.id, { onDelete: 'cascade' }),
  paymentId: uuid('payment_id').notNull().references(() => studioPayments.id),
  userId: uuid('user_id').notNull(),
  designId: uuid('design_id').notNull().references(() => studioDesigns.id, { onDelete: 'cascade' }),
  category: text('category').notNull(),
  kind: text('kind').notNull(), // first | revision
  amountCents: integer('amount_cents').notNull(), // 0 when waived
  method: text('method').notNull().default('card'), // card | mana | credit
  creditCents: integer('credit_cents').notNull().default(0), // the part of amountCents that credit paid
  status: text('status').notNull(), // packaging | ready | failed
  jobId: uuid('job_id'), // the finalize job
  packageKey: text('package_key'),
  checks: jsonb('checks'), // the finalize job's check summary
  // A scene piece's rows in its owner's asset library, once added (null until then: the sweep retries)
  assetItemIds: jsonb('asset_item_ids').$type<string[]>(),
  // Why the piece can never go in (a GLB missing or unreadable): the sweep stops retrying it
  libraryError: text('library_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  designIdx: index('studio_entitlements_design_idx').on(t.designId),
}))

// The customer said a paid revision fixed the agent's mistake: refunded (or waived at checkout), never argued
export const studioMistakeReports = pgTable('studio_mistake_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  entitlementId: uuid('entitlement_id').notNull().unique().references(() => studioEntitlements.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull(),
  text: text('text').notNull(),
  refundCents: integer('refund_cents').notNull(),
  creditedCents: integer('credited_cents').notNull().default(0), // refunded as credit
  manaCents: integer('mana_cents').notNull().default(0), // the part that may go back as MANA
  status: text('status').notNull(), // pending (refund in flight) | refunded | waived | in_review (waits for the owner) | approving (the owner's refund in flight) | declined
  stripeRefundId: text('stripe_refund_id'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewedBy: uuid('reviewed_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// Account credit in USD cents, spent before card or MANA; every change has a ledger row
export const studioCredits = pgTable('studio_credits', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  balanceCents: integer('balance_cents').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const studioCreditLedger = pgTable('studio_credit_ledger', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  deltaCents: integer('delta_cents').notNull(),
  reason: text('reason').notNull(), // hold | release | spend | refund | merge | mana_refund_request | mana_refund_declined | beat
  refId: text('ref_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('studio_credit_ledger_user_idx').on(t.userId, t.createdAt),
}))

// Every MANA transfer to the studio wallet that the scanner saw; a hash settles at most one payment, ever
export const studioManaTransfers = pgTable('studio_mana_transfers', {
  txHash: text('tx_hash').notNull(),
  logIndex: integer('log_index').notNull(),
  fromAddress: text('from_address').notNull(),
  amountWei: text('amount_wei').notNull(),
  blockNumber: bigint('block_number', { mode: 'number' }).notNull(),
  // A financial record: it outlives the payment (an account deleted with its payments leaves it unlinked)
  paymentId: uuid('payment_id').references(() => studioPayments.id, { onDelete: 'set null' }),
  status: text('status').notNull(), // matched | unmatched | settled_by_hand | returned
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.txHash, t.logIndex] }),
}))

// Where the MANA scanner resumes: one row, id 'polygon'
export const studioManaScan = pgTable('studio_mana_scan', {
  id: text('id').primaryKey(),
  lastBlock: bigint('last_block', { mode: 'number' }).notNull(),
})

// A customer's request to have MANA-paid money back as MANA, sent by hand by the owner
export const studioManaRefunds = pgTable('studio_mana_refunds', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  reportId: uuid('report_id').references(() => studioMistakeReports.id, { onDelete: 'set null' }),
  usdCents: integer('usd_cents').notNull(),
  toAddress: text('to_address').notNull(),
  status: text('status').notNull(), // requested | sent | declined
  manaAmountWei: text('mana_amount_wei'),
  txHash: text('tx_hash').unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedBy: uuid('decided_by'),
})

// Bought prompts: used after the day's allowance, never expiring
export const studioPromptCredits = pgTable('studio_prompt_credits', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  balance: integer('balance').notNull().default(0),
  gifted: integer('gifted').notNull().default(0), // prompts from gift codes, spent before purchased ones
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Free first-finalizes from gift codes
export const studioFinalizeCredits = pgTable('studio_finalize_credits', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  balance: integer('balance').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// An admin-made code that gives a user gifted prompts and free first-finalizes; stored hashed
export const studioGiftCodes = pgTable('studio_gift_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  codeHash: text('code_hash').notNull().unique(),
  codeHint: text('code_hint').notNull(), // last 4 characters of the normalized code
  note: text('note'),
  prompts: integer('prompts').notNull(),
  finalizes: integer('finalizes').notNull(),
  maxUses: integer('max_uses').notNull(),
  uses: integer('uses').notNull().default(0),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const studioGiftRedemptions = pgTable('studio_gift_redemptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  codeId: uuid('code_id').notNull().references(() => studioGiftCodes.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  codeUserUnique: uniqueIndex('studio_gift_redemptions_code_user_idx').on(t.codeId, t.userId),
}))

/** A self-hosted install's own name, logo and favicon (LIV-80). One row, id 'default'; cloud mode ignores it. */
export const instanceBranding = pgTable('instance_branding', {
  id: text('id').primaryKey(),
  name: text('name'),
  logoKey: text('logo_key'),
  logoUrl: text('logo_url'),
  faviconKey: text('favicon_key'),
  faviconUrl: text('favicon_url'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// ── Scheduled presets (LIV-86) ───────────────────────────────────────────────
// A wall-clock schedule ("Concert, Fridays 20:00 for 3 hours, Europe/London"); its instants are worked out per
// occurrence in src/scenes/schedule-time.ts. Each occurrence the sweep acts on is a run, unique per start.

export const scenePresetSchedules = pgTable('scene_preset_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  presetId: uuid('preset_id').notNull().references(() => scenePresets.id, { onDelete: 'cascade' }),
  recurrence: text('recurrence').$type<'once' | 'daily' | 'weekly'>().notNull(),
  startDate: text('start_date').notNull(), // YYYY-MM-DD, local
  startTime: text('start_time').notNull(), // HH:MM, local
  weekdays: integer('weekdays').array().notNull().default(sql`'{}'::integer[]`), // weekly: 0 = Sunday
  durationMinutes: integer('duration_minutes'), // null: live until the next schedule or a manual switch
  timezone: text('timezone').notNull(),
  /** Where the scene goes when a run ends; null = the preset that was live before it started. */
  returnToPresetId: uuid('return_to_preset_id').references(() => scenePresets.id, { onDelete: 'set null' }),
  enabled: boolean('enabled').notNull().default(true),
  /** Set: the schedule follows this event's start and end (and goes when the event is unlinked from the scene). */
  eventId: uuid('event_id').references(() => events.id, { onDelete: 'cascade' }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneIdx: index('scene_preset_schedules_scene_idx').on(t.sceneId),
  eventIdx: index('scene_preset_schedules_event_idx').on(t.eventId),
}))

export const scenePresetScheduleRuns = pgTable('scene_preset_schedule_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  scheduleId: uuid('schedule_id').notNull().references(() => scenePresetSchedules.id, { onDelete: 'cascade' }),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  occurrenceStart: timestamp('occurrence_start', { withTimezone: true }).notNull(),
  occurrenceEnd: timestamp('occurrence_end', { withTimezone: true }),
  /**
   * active: its preset is live. held: a venue booking is live, so it waits. ended: finished (outcome says how).
   * overridden: someone switched the preset by hand. skipped: the window passed while nothing could apply it.
   */
  status: text('status').$type<'active' | 'held' | 'ended' | 'overridden' | 'skipped'>().notNull(),
  previousPresetId: uuid('previous_preset_id').references(() => scenePresets.id, { onDelete: 'set null' }),
  outcome: text('outcome'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  oncePerOccurrence: uniqueIndex('scene_preset_schedule_runs_once_uq').on(t.scheduleId, t.occurrenceStart),
  sceneStatusIdx: index('scene_preset_schedule_runs_scene_status_idx').on(t.sceneId, t.status),
}))

// ── Scheduled showings on video screens (LIV-87) ─────────────────────────────
// A programme of videos at a wall-clock time ("Fridays 19:00, America/New_York"), on a video element in Schedule
// mode. Players work out the same moment of it from the start instants (src/scenes/showings.ts, @virvixr/shared).

export const screenShowings = pgTable('screen_showings', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  elementId: uuid('element_id').notNull().references(() => sceneElements.id, { onDelete: 'cascade' }),
  title: text('title'),
  description: text('description'),
  posterUrl: text('poster_url'),
  /** [{ url, duration (seconds), kind: 'video' | 'ad' }], played in order; ads only before the last video. */
  items: jsonb('items').$type<Array<{ url: string; duration: number; kind: 'video' | 'ad' }>>().notNull(),
  recurrence: text('recurrence').$type<'once' | 'daily' | 'weekly'>().notNull(),
  startDate: text('start_date').notNull(), // YYYY-MM-DD, local
  startTime: text('start_time').notNull(), // HH:MM, local
  weekdays: integer('weekdays').array().notNull().default(sql`'{}'::integer[]`), // weekly: 0 = Sunday
  timezone: text('timezone').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  /** Hosts' delays, early ends and plays of single shows (ShowingAdjustment in scenes/showings.ts); old ones pruned on write. */
  adjustments: jsonb('adjustments').$type<import('../scenes/showings.js').ShowingAdjustment[]>().notNull().default(sql`'[]'::jsonb`),
  /**
   * Set: the showing plays once at this event's start (in its timezone) and moves with it. Unlinking the scene from the
   * event, or deleting the event, pauses the showing and clears this; its programme stays.
   */
  eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  elementIdx: index('screen_showings_element_idx').on(t.elementId),
  sceneIdx: index('screen_showings_scene_idx').on(t.sceneId),
  eventIdx: index('screen_showings_event_idx').on(t.eventId),
}))

// ── Scene removals (LIV-83): what deleting a scene shut down or removed, with each outcome ──

/**
 * One thing a scene's delete was asked to shut down or remove: a Virvi-hosted Hyperfy world ('hosted_world'), a
 * self-run Hyperfy world Virvi stops serving ('hyperfy_world'), or a Decentraland World or Genesis City parcels
 * destination ('dcl_world', 'dcl_parcels'). `target` keeps what's needed after the row it names is gone (the World's
 * name, the parcels, the owner's wallet). Failed ones can be retried from the Recently deleted list; the rows go
 * with the scene when it is purged.
 */
export const sceneRemovals = pgTable('scene_removals', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull().$type<'hosted_world' | 'hyperfy_world' | 'dcl_world' | 'dcl_parcels'>(),
  /** The hyperfy_worlds or dcl_world_destinations row it removes (no FK: the row goes once removed). */
  targetId: uuid('target_id').notNull(),
  label: text('label').notNull(),
  target: jsonb('target').$type<Record<string, unknown>>().notNull().default({}),
  /** pending | awaiting_signature | done | failed | needs_review (the live content changed: Virvi left it alone) */
  status: text('status').notNull().$type<'pending' | 'awaiting_signature' | 'done' | 'failed' | 'needs_review'>().default('pending'),
  errorMessage: text('error_message'),
  /** A prepared Genesis City empty-scene deploy waiting for the owner's signature: entity id and timestamp. */
  pending: jsonb('pending').$type<{ entityId: string; timestamp: number } | null>(),
  requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => ({
  sceneIdx: index('scene_removals_scene_idx').on(t.sceneId),
  targetUq: uniqueIndex('scene_removals_scene_target_uq').on(t.sceneId, t.targetId),
}))

// ── Error reporting (LIV-66) ────────────────────────────────────────────────
// Errors from the web app and the server, grouped by signature (@virvixr/shared errorSignature). Raw events are kept 30
// days, per-signature hourly counts 400 days (src/errors/retention.ts). Users are counted by a salted hash only.

export const errorSignatures = pgTable('error_signatures', {
  id: uuid('id').primaryKey().defaultRandom(),
  hash: text('hash').notNull(), // sha256 of `signature`, 32 hex digits
  signature: text('signature').notNull(),
  source: text('source').notNull(), // web | server
  kind: text('kind').notNull(), // api | crash | exception | rejection | console | server_5xx | server_exception | job
  status: integer('status'),
  route: text('route'),
  errorType: text('error_type'),
  message: text('message'),
  expected: text('expected'), // an EXPECTED_4XX reason: charted, never filed
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  firstRelease: text('first_release'),
  lastRelease: text('last_release'),
  totalCount: bigint('total_count', { mode: 'number' }).notNull().default(0),
  // Marked fixed on the Errors page (the stand-in for "its Linear issue is Done"); an event after it is a regression
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: uuid('resolved_by'),
  regressedAt: timestamp('regressed_at', { withTimezone: true }),
  userReports: integer('user_reports').notNull().default(0),
  // Full events stored today (limits.ts storedPerSignatureDay)
  storedDay: date('stored_day'),
  storedToday: integer('stored_today').notNull().default(0),
  // A signed-in user (not only anonymous addresses) has hit it; anonymous-only, never-filed ones go after 30 quiet days
  seenUsers: boolean('seen_users').notNull().default(false),
  // Auto-filing (src/errors/filing.ts): one Linear issue per signature
  linearIssueId: text('linear_issue_id'),
  linearIssueKey: text('linear_issue_key'),
  linearIssueUrl: text('linear_issue_url'),
  linearFiledAt: timestamp('linear_filed_at', { withTimezone: true }),
  linearFiledReason: text('linear_filed_reason'),
  linearCommentedAt: timestamp('linear_commented_at', { withTimezone: true }),
  linearQuietAt: timestamp('linear_quiet_at', { withTimezone: true }),
  linearRegressionAt: timestamp('linear_regression_at', { withTimezone: true }),
  // Set just before an issue is made and cleared once it is saved: a pass never makes a second issue for it (phase 2)
  linearFilingAt: timestamp('linear_filing_at', { withTimezone: true }),
  // When its Linear issue was completed, as last read from Linear (that marks it fixed, like the Errors page's Mark fixed)
  linearDoneAt: timestamp('linear_done_at', { withTimezone: true }),
  // Its issue was closed without a fix (Canceled, Won't fix): no new issue and no comments until an admin re-opens it
  linearClosedAt: timestamp('linear_closed_at', { withTimezone: true }),
  linearClosedState: text('linear_closed_state'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  hashUq: uniqueIndex('error_signatures_hash_uq').on(t.hash),
  lastSeenIdx: index('error_signatures_last_seen_idx').on(t.lastSeenAt),
  firstSeenIdx: index('error_signatures_first_seen_idx').on(t.firstSeenAt),
}))

export const errorEvents = pgTable('error_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  signatureId: uuid('signature_id').notNull().references(() => errorSignatures.id, { onDelete: 'cascade' }),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  source: text('source').notNull(),
  kind: text('kind').notNull(),
  release: text('release'),
  route: text('route'), // the page (web) or route template (server)
  method: text('method'),
  path: text('path'),
  status: integer('status'),
  requestId: text('request_id'),
  browser: text('browser'),
  os: text('os'),
  userHash: text('user_hash'),
  orgId: uuid('org_id'),
  sceneId: uuid('scene_id'),
  count: integer('count').notNull().default(1),
  userFacing: boolean('user_facing').notNull().default(false),
  errorType: text('error_type'),
  message: text('message'),
  stack: text('stack'),
  errorBody: jsonb('error_body'),
  breadcrumbs: jsonb('breadcrumbs'),
}, (t) => ({
  signatureIdx: index('error_events_signature_idx').on(t.signatureId, t.occurredAt),
  requestIdx: index('error_events_request_idx').on(t.requestId),
  receivedIdx: index('error_events_received_idx').on(t.receivedAt),
}))

export const errorHourly = pgTable('error_hourly', {
  signatureId: uuid('signature_id').notNull().references(() => errorSignatures.id, { onDelete: 'cascade' }),
  hour: timestamp('hour', { withTimezone: true }).notNull(),
  count: bigint('count', { mode: 'number' }).notNull().default(0),
  users: bigint('users', { mode: 'number' }).notNull().default(0), // distinct user hashes that hour
  ips: bigint('ips', { mode: 'number' }).notNull().default(0), // distinct addresses that hour (day-salted 'ip:' hashes)
}, (t) => ({
  pk: primaryKey({ columns: [t.signatureId, t.hour] }),
  hourIdx: index('error_hourly_hour_idx').on(t.hour),
}))

// Breakdowns per hour: dim is release | route | browser | os | org
export const errorHourlyDims = pgTable('error_hourly_dims', {
  signatureId: uuid('signature_id').notNull().references(() => errorSignatures.id, { onDelete: 'cascade' }),
  hour: timestamp('hour', { withTimezone: true }).notNull(),
  dim: text('dim').notNull(),
  value: text('value').notNull(),
  count: bigint('count', { mode: 'number' }).notNull().default(0),
}, (t) => ({
  pk: primaryKey({ columns: [t.signatureId, t.hour, t.dim, t.value] }),
  hourIdx: index('error_hourly_dims_hour_idx').on(t.hour),
}))

// Which user hashes, and day-salted address hashes ('ip:…'), hit a signature in an hour (affected-user and distinct-address counts); kept 30 days
export const errorHourlyUsers = pgTable('error_hourly_users', {
  signatureId: uuid('signature_id').notNull().references(() => errorSignatures.id, { onDelete: 'cascade' }),
  hour: timestamp('hour', { withTimezone: true }).notNull(),
  userHash: text('user_hash').notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.signatureId, t.hour, t.userHash] }),
  hourIdx: index('error_hourly_users_hour_idx').on(t.hour),
}))

// What a user said they were doing, sent from a Report form (crash screen, prompt or help menu), with their account if
// signed in: they chose to send it
export const errorReports = pgTable('error_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  signatureId: uuid('signature_id').notNull().references(() => errorSignatures.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  description: text('description').notNull(),
  payload: jsonb('payload').notNull(),
  release: text('release'),
  // The optional screenshot, re-encoded without metadata, in the private store (errors/reports.ts); kept 30 days
  screenshotKey: text('screenshot_key'),
  screenshotType: text('screenshot_type'),
  screenshotBytes: integer('screenshot_bytes'),
  // Added to the signature's Linear issue as a comment (filing on)
  linearPostedAt: timestamp('linear_posted_at', { withTimezone: true }),
  // Never to be posted, and why: no_error (a help-menu report), account_issue_budget, linear_refused
  linearSkipped: text('linear_skipped'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  signatureIdx: index('error_reports_signature_idx').on(t.signatureId, t.createdAt),
  postedIdx: index('error_reports_posted_idx').on(t.linearPostedAt),
}))

// The account's "Ask me about errors" setting (§4): a preference only, nothing about any error. Guests and trials
// keep theirs in the browser.
export const errorPromptState = pgTable('error_prompt_state', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  optedOut: boolean('opted_out').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// When an account (by its error user hash, never its id) was last asked about an error; kept 30 days
export const errorPromptAsked = pgTable('error_prompt_asked', {
  userHash: text('user_hash').primaryKey(),
  askedAt: timestamp('asked_at', { withTimezone: true }).notNull(),
}, (t) => ({
  askedIdx: index('error_prompt_asked_asked_idx').on(t.askedAt),
}))

// "We know about this" was shown to this account (by its error user hash) for this signature: once each
export const errorPromptKnown = pgTable('error_prompt_known', {
  signatureId: uuid('signature_id').notNull().references(() => errorSignatures.id, { onDelete: 'cascade' }),
  userHash: text('user_hash').notNull(),
  shownAt: timestamp('shown_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.signatureId, t.userHash] }),
  shownIdx: index('error_prompt_known_shown_idx').on(t.shownAt),
}))

// Filing thresholds tuned on the Errors page (one row, id 'default'); unset keys use src/errors/settings.ts defaults
export const errorSettings = pgTable('error_settings', {
  id: text('id').primaryKey(),
  thresholds: jsonb('thresholds').notNull().default({}),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Daily row budgets shared by every instance (src/errors/limits.ts DayBudget): global keys and per-address keys
// ('sh:<day-salted address hash>'). Kept 2 days.
export const errorBudget = pgTable('error_budget', {
  day: date('day').notNull(),
  key: text('key').notNull(),
  n: bigint('n', { mode: 'number' }).notNull().default(0),
}, (t) => ({
  pk: primaryKey({ columns: [t.day, t.key] }),
}))

// Releases the server has run (registered at boot and daily): a browser's release counts only if it is one of these
export const errorReleases = pgTable('error_releases', {
  release: text('release').primaryKey(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
})

// The random key of each day's address hashes ('ip:…'); deleted after 2 days, which makes those hashes unlinkable
export const errorIpKeys = pgTable('error_ip_keys', {
  day: date('day').primaryKey(),
  key: text('key').notNull(),
})

// ── Raffles (LIV-55) ─────────────────────────────────────────────────────────
// A host runs a raffle in a scene; visitors opt in, attendance is counted by check-ins, snapshots freeze who was
// present, and each draw keeps its pool and seed so it replays to the same winners.

export const raffles = pgTable('raffles', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  prize: text('prize').notNull(),
  rules: text('rules'),
  winnersCount: integer('winners_count').notNull(),
  mode: text('mode').$type<RaffleMode>(),
  minPresentSeconds: integer('min_present_seconds').notNull().default(300),
  autoSnapshotMinutes: integer('auto_snapshot_minutes'),
  status: text('status').$type<RaffleStatus>().notNull().default('draft'),
  hostTermsAcceptedAt: timestamp('host_terms_accepted_at', { withTimezone: true }),
  openedAt: timestamp('opened_at', { withTimezone: true }),
  firstDrawnAt: timestamp('first_drawn_at', { withTimezone: true }),
  lastDrawnAt: timestamp('last_drawn_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  nextAutoSnapshotAt: timestamp('next_auto_snapshot_at', { withTimezone: true }),
  /** A draft opens by itself at this time (the raffle sweep); null when not scheduled. */
  opensAt: timestamp('opens_at', { withTimezone: true }),
  /** Why the scheduled opening didn't happen, for the host; cleared when they reschedule or open it. */
  openError: text('open_error'),
  /** When that opening was tried; set and cleared with `openError`. */
  openErrorAt: timestamp('open_error_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  oneActivePerScene: uniqueIndex('raffles_one_active_per_scene').on(t.sceneId).where(sql`status in ('open','drawn')`),
  autoSnapshotIdx: index('raffles_status_next_auto_snapshot_idx').on(t.status, t.nextAutoSnapshotAt),
  // The sweep's due drafts (raffles/sweeps.ts)
  opensDueIdx: index('raffles_opens_at_due_idx').on(t.opensAt).where(sql`status = 'draft' AND opens_at IS NOT NULL`),
}))

// wallet and displayName are nullable so the retention scrub can clear them
export const raffleEntries = pgTable('raffle_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  raffleId: uuid('raffle_id').notNull().references(() => raffles.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  wallet: text('wallet'),
  displayName: text('display_name'),
  consentVersion: integer('consent_version').notNull(),
  consentedAt: timestamp('consented_at', { withTimezone: true }).notNull().defaultNow(),
  secondsPresent: integer('seconds_present').notNull().default(0),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  walletUq: uniqueIndex('raffle_entries_raffle_wallet_uq').on(t.raffleId, t.wallet),
  userUq: uniqueIndex('raffle_entries_raffle_user_uq').on(t.raffleId, t.userId),
}))

export const raffleSnapshots = pgTable('raffle_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  raffleId: uuid('raffle_id').notNull().references(() => raffles.id, { onDelete: 'cascade' }),
  takenAt: timestamp('taken_at', { withTimezone: true }).notNull().defaultNow(),
  trigger: text('trigger').$type<'manual' | 'auto'>().notNull(),
  entryIds: uuid('entry_ids').array().notNull().default(sql`'{}'::uuid[]`),
}, (t) => ({
  raffleIdx: index('raffle_snapshots_raffle_idx').on(t.raffleId),
}))

export const raffleDraws = pgTable('raffle_draws', {
  id: uuid('id').primaryKey().defaultRandom(),
  raffleId: uuid('raffle_id').notNull().references(() => raffles.id, { onDelete: 'cascade' }),
  snapshotIds: uuid('snapshot_ids').array().notNull().default(sql`'{}'::uuid[]`),
  mode: text('mode').$type<RaffleMode>().notNull(),
  algorithm: text('algorithm').notNull().default('v1'),
  pool: jsonb('pool').$type<PoolEntry[]>().notNull(),
  seed: text('seed').notNull(),
  winnerEntryIds: uuid('winner_entry_ids').array().notNull().default(sql`'{}'::uuid[]`),
  drawnBy: uuid('drawn_by').references(() => users.id, { onDelete: 'set null' }),
  drawnAt: timestamp('drawn_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  raffleIdx: index('raffle_draws_raffle_idx').on(t.raffleId),
}))

// ── BEATs (LIV-11) ───────────────────────────────────────────────────────────
// A BEAT is a free ERC-1155 attendance token: a host creates one for scenes and a window, visitors opt in and are
// counted by check-ins, then claim it and the minter sends it to their wallet. Token ids come from one sequence per chain.

export const beatTokenIdPolygonAmoySeq = pgSequence('beat_token_id_polygon_amoy_seq', { startWith: 1 })
export const beatTokenIdPolygonSeq = pgSequence('beat_token_id_polygon_seq', { startWith: 1 })

export const beats = pgTable('beats', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Null until paid, when the next id of the chain's sequence is taken
  tokenId: bigint('token_id', { mode: 'number' }),
  chain: text('chain').$type<BeatChain>().notNull(),
  ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  description: text('description').notNull(),
  imageMediaId: uuid('image_media_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
  imageUrl: text('image_url'), // the frozen copy's public URL, once paid
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  minPresentSeconds: integer('min_present_seconds').notNull().default(300),
  /** LIV-252: the last time a Virvi server watched this BEAT's attendance while it was on (tracking.ts). */
  trackedThrough: timestamp('tracked_through', { withTimezone: true }),
  supplyCap: integer('supply_cap').notNull().default(100),
  tradeable: boolean('tradeable').notNull().default(false),
  /** LIV-198: a claim needs a wallet (no "Waiting for a wallet" claims from the app). New BEATs default to `tradeable`. */
  walletRequired: boolean('wallet_required').notNull().default(false),
  /** LIV-181: where it can be claimed (BeatClaimWay); null for anywhere. Fixed once the BEAT starts. */
  allowedClaims: text('allowed_claims').array(),
  status: text('status').$type<BeatStatus>().notNull().default('draft'),
  frozenAt: timestamp('frozen_at', { withTimezone: true }),
  createdOnChainTx: text('created_on_chain_tx'),
  createdOnChainAt: timestamp('created_on_chain_at', { withTimezone: true }),
  closedOnChainAt: timestamp('closed_on_chain_at', { withTimezone: true }),
  // The contract the BEAT is (or will be) created on: set when its create is planned, from the chain's configured
  // contract. Once the chain's contract changes, a BEAT on another contract is retired: shown, never acted on
  contractAddress: text('contract_address'),
  paymentId: uuid('payment_id').references((): AnyPgColumn => beatPayments.id, { onDelete: 'set null' }),
  // Host review: nothing is minted until the host sends (mints_released_at) or the claim grace after ends_at runs out
  holdMints: boolean('hold_mints').notNull().default(false),
  // Auto-claim (LIV-180): a visitor who agreed to tracking (consent v3+) is claimed for as soon as they meet the rules
  autoClaim: boolean('auto_claim').notNull().default(true),
  mintsReleasedAt: timestamp('mints_released_at', { withTimezone: true }),
  // The most wallets the job puts in this BEAT's next mint (halved after a revert, grows back); null is BEAT_MAX_BATCH
  maxBatch: integer('max_batch'),
  // The end the host scheduled, kept when they end it early (ends_at then becomes the actual end)
  scheduledEndsAt: timestamp('scheduled_ends_at', { withTimezone: true }),
  // A random per-BEAT salt for the claim networks' hashes (beat_network_claims); nulled with them once claims are over
  networkSalt: text('network_salt'),
  // The frozen art copy: when it failed for good (no image, or one that can't be made into art; the host picks
  // another), and the retries of a copy that failed for a passing reason (backoff)
  artFailedAt: timestamp('art_failed_at', { withTimezone: true }),
  artAttempts: integer('art_attempts').notNull().default(0),
  artNextAttemptAt: timestamp('art_next_attempt_at', { withTimezone: true }),
  // Where the event is (it locks at go-live with the rest of the metadata): 'scene' (the default; the label is made
  // from the BEAT's scenes when it is saved), 'online' (a platform and its URL) or 'in_person' (a venue, city or region,
  // country, and optionally a street address and a map URL). location_label is the short label the token shows.
  locationType: text('location_type').$type<BeatLocationType>().notNull().default('scene'),
  locationLabel: text('location_label'),
  locationPlatform: text('location_platform'),
  locationUrl: text('location_url'),
  locationVenue: text('location_venue'),
  locationCity: text('location_city'),
  locationCountry: text('location_country'),
  locationAddress: text('location_address'),
  locationMapUrl: text('location_map_url'),
  // The venue pin of an in-person BEAT: where the app's location check is made (never stored, only pass/fail), and how far from it counts as there
  pinLat: doublePrecision('pin_lat'),
  pinLng: doublePrecision('pin_lng'),
  pinRadiusM: integer('pin_radius_m'),
  /** LIV-247: optional customer-owned or imported external attendance token contract (null = Virvi shared BEAT contract). */
  customContractId: uuid('custom_contract_id').references((): AnyPgColumn => beatContracts.id, { onDelete: 'set null' }),
  /** LIV-247: external ERC-1155 token ID string (supports arbitrary uint256) when using an imported contract. */
  externalTokenId: text('external_token_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  chainTokenUq: uniqueIndex('beats_chain_token_id_uq').on(t.chain, t.tokenId),
  statusStartsIdx: index('beats_status_starts_at_idx').on(t.status, t.startsAt),
}))

export const beatScenes = pgTable('beat_scenes', {
  beatId: uuid('beat_id').notNull().references(() => beats.id, { onDelete: 'cascade' }),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
}, (t) => ({
  pk: primaryKey({ columns: [t.beatId, t.sceneId] }),
  sceneIdx: index('beat_scenes_scene_idx').on(t.sceneId),
}))

// Claims per network per BEAT (the anti-sybil limit, BEAT_CLAIMS_PER_IP): a salted hash of the network (an IPv4 address
// or an IPv6 /64, never the address) and how many claims came from it. Not linked to any claim or person, so deleting a
// claim's data or a host's removal never hands the network its claims back. Deleted once the BEAT's claims are over.
export const beatNetworkClaims = pgTable('beat_network_claims', {
  beatId: uuid('beat_id').notNull().references(() => beats.id, { onDelete: 'cascade' }),
  netHash: text('net_hash').notNull(),
  claims: integer('claims').notNull().default(0),
}, (t) => ({
  pk: primaryKey({ columns: [t.beatId, t.netHash] }),
}))

// A card or credit payment for a BEAT's supply: the first purchase ('create') or a later cap raise ('topup')
export const beatPayments = pgTable('beat_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  beatId: uuid('beat_id').notNull().references(() => beats.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  kind: text('kind').$type<'create' | 'topup'>().notNull(),
  capFrom: integer('cap_from').notNull(),
  capTo: integer('cap_to').notNull(),
  method: text('method').$type<'card' | 'credit' | 'test' | 'admin'>().notNull(),
  amountCents: integer('amount_cents').notNull(),
  creditCents: integer('credit_cents').notNull().default(0),
  status: text('status').$type<'pending' | 'paid' | 'expired' | 'refunded'>().notNull().default('pending'),
  stripeSessionId: text('stripe_session_id').unique(),
  stripePaymentIntent: text('stripe_payment_intent'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  refundedAt: timestamp('refunded_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// Every transaction the minter sends, so it can be reconciled after a crash. wallets is nullable so the 30-day scrub can clear it.
export const beatMintBatches = pgTable('beat_mint_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  chain: text('chain').$type<BeatChain>().notNull(),
  kind: text('kind').$type<'create' | 'mint' | 'close'>().notNull(),
  beatId: uuid('beat_id').references(() => beats.id, { onDelete: 'set null' }),
  tokenId: bigint('token_id', { mode: 'number' }).notNull(),
  wallets: text('wallets').array(),
  nonce: bigint('nonce', { mode: 'number' }).notNull(),
  txHash: text('tx_hash'),
  rawTx: text('raw_tx'),
  txHashes: text('tx_hashes').array().notNull().default(sql`'{}'::text[]`), // every hash signed for this nonce, newest last
  status: text('status').$type<'sending' | 'sent' | 'confirmed' | 'failed'>().notNull().default('sending'),
  // A mint's wallets that had code when it was planned (a revert with more now is explained by them)
  codeCount: integer('code_count'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  chainNonceUq: uniqueIndex('beat_mint_batches_chain_nonce_uq').on(t.chain, t.nonce),
  chainStatusIdx: index('beat_mint_batches_chain_status_idx').on(t.chain, t.status),
}))

// Only visitors who opted in have a row. userId and displayName are nullable: delete-my-data on a minted row
// (its wallet is public on chain) drops the link to the account and keeps the row.
export const beatClaims = pgTable('beat_claims', {
  id: uuid('id').primaryKey().defaultRandom(),
  beatId: uuid('beat_id').notNull().references(() => beats.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  // Null for an app claim made before a wallet is linked (status 'waiting')
  wallet: text('wallet'),
  displayName: text('display_name'),
  consentVersion: integer('consent_version').notNull(),
  // consented_at, seconds_present, last_seen_at and claimed_at are nulled when a minted claim is unlinked (privacy M1)
  consentedAt: timestamp('consented_at', { withTimezone: true }).defaultNow(),
  secondsPresent: integer('seconds_present').default(0),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  status: text('status').$type<BeatClaimStatus>().notNull().default('present'),
  source: text('source').$type<BeatClaimSource>().notNull().default('decentraland'),
  // The App Attest key of the phone that started an app claim: one claim per key per BEAT
  installKeyId: text('install_key_id'),
  // A claim started elsewhere (Decentraland, an AR space) that scanned the BEAT's event ARC: when, and the seconds it had
  // then. From the scan its time also counts by the wall clock, as an event claim's does (beats/app.ts eventSeconds)
  eventCheckedInAt: timestamp('event_checked_in_at', { withTimezone: true }),
  secondsAtEventScan: integer('seconds_at_event_scan'),
  /** LIV-252: of seconds_present, the time carried across Virvi outages (beat_tracking_gaps), for the host to see. */
  secondsBridged: integer('seconds_bridged').notNull().default(0),
  // The Virvi app's consent (BEAT_APP_CONSENT_VERSION), kept apart from the in-world one above, whose versions are
  // another text's: set by the app's Track, on a claim started anywhere
  appConsentVersion: integer('app_consent_version'),
  appConsentedAt: timestamp('app_consented_at', { withTimezone: true }),
  deleteRequested: boolean('delete_requested').notNull().default(false),
  // A scanned claim (LIV-181): who scanned the attendee's wallet at the door
  scannedBy: uuid('scanned_by').references(() => users.id, { onDelete: 'set null' }),
  batchId: uuid('batch_id').references(() => beatMintBatches.id, { onDelete: 'set null' }),
  mintTx: text('mint_tx'),
  failReason: text('fail_reason'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  mintedAt: timestamp('minted_at', { withTimezone: true }),
  // A reissue (beat_reissue_requests): `wallet` is then the new wallet and replaced_wallet the old one (nulled with the
  // other personal fields when the claim is unlinked); reissue_tx and reissued_at stay, as on chain
  replacedWallet: text('replaced_wallet'),
  reissueTx: text('reissue_tx'),
  reissuedAt: timestamp('reissued_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  walletUq: uniqueIndex('beat_claims_beat_wallet_uq').on(t.beatId, t.wallet),
  userUq: uniqueIndex('beat_claims_beat_user_uq').on(t.beatId, t.userId).where(sql`${t.userId} is not null`),
  installKeyUq: uniqueIndex('beat_claims_beat_install_key_uq').on(t.beatId, t.installKeyId).where(sql`${t.installKeyId} is not null`),
  statusIdx: index('beat_claims_beat_status_idx').on(t.beatId, t.status),
  walletOrStatus: check('beat_claims_wallet_or_status_chk', sql`${t.wallet} is not null or ${t.status} in ('present', 'waiting', 'removed')`),
}))

// The ARC of an event BEAT: visitors scan it with the app to start tracking. One per BEAT; ring_id and code are as in ar_markers.
/**
 * LIV-252: a stretch of a BEAT's window when no Virvi server was watching its attendance (an outage, a deploy that
 * took too long): check-ins couldn't land, so attendees' time may be short. Shown to the host; never hidden.
 */
export const beatTrackingGaps = pgTable('beat_tracking_gaps', {
  id: uuid('id').primaryKey().defaultRandom(),
  beatId: uuid('beat_id').notNull().references(() => beats.id, { onDelete: 'cascade' }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  beatStartedUq: uniqueIndex('beat_tracking_gaps_beat_started_uq').on(t.beatId, t.startedAt),
}))

export const beatArcs = pgTable('beat_arcs', {
  id: uuid('id').primaryKey().defaultRandom(),
  beatId: uuid('beat_id').notNull().unique().references(() => beats.id, { onDelete: 'cascade' }),
  ringId: bigint('ring_id', { mode: 'number' }).notNull().unique(),
  code: text('code').notNull().unique(),
  kind: text('kind').$type<BeatArcKind>().notNull().default('printed'), // printed | rotating
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// Apple App Attest keys of the Virvi app: the public key and the last assertion counter. Linked to the account once
// someone signs in on that install.
export const appAttestKeys = pgTable('app_attest_keys', {
  keyId: text('key_id').primaryKey(),
  publicKey: text('public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull().default(0),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// Single-use App Attest challenges (5 minutes), bound to the signed-in account that asked for one
export const appAttestChallenges = pgTable('app_attest_challenges', {
  challenge: text('challenge').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})

// Who holds each BEAT, built from the contract's ERC-1155 transfer logs (LIV-185). Wallet and contract are lower case;
// a balance of 0 is not stored.
export const beatHoldings = pgTable('beat_holdings', {
  chain: text('chain').$type<BeatChain>().notNull(),
  contract: text('contract').notNull(),
  tokenId: bigint('token_id', { mode: 'bigint' }).notNull(),
  wallet: text('wallet').notNull(),
  balance: numeric('balance').notNull(),
  // Set when this wallet's BEAT was reissued to another wallet (the contract keeps the old balance): the new wallet, lower case
  replacedBy: text('replaced_by'),
  updatedBlock: bigint('updated_block', { mode: 'number' }).notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chain, t.contract, t.tokenId, t.wallet] }),
  walletIdx: index('beat_holdings_chain_wallet_idx').on(t.chain, t.wallet),
}))

// The last block of a contract whose transfers are in beat_holdings
export const beatIndexCursors = pgTable('beat_index_cursors', {
  chain: text('chain').$type<BeatChain>().notNull(),
  contract: text('contract').notNull(),
  lastBlock: bigint('last_block', { mode: 'number' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chain, t.contract] }),
}))

// A person's request to have their BEATs reissued from a compromised wallet to a new one (LIV-11). An admin reviews it
// (approve or reject), then prepares a Safe Transaction Builder batch for the contract's admin-only `reissue`; the
// minting job's tick watches the chain and marks it done. One open request (pending, approved, proposed) per account.
export const beatReissueRequests = pgTable('beat_reissue_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Null once the person deleted their data while it was approved or proposed: only the wallets, ids and state stay,
  // until it settles or is withdrawn, then it is deleted
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  oldWallet: text('old_wallet').notNull(), // lower-case
  newWallet: text('new_wallet').notNull(), // lower-case
  // lost or stolen, as the person said; null on requests from before it was asked
  loss: text('loss').$type<BeatReissueLoss>(),
  reason: text('reason'),
  status: text('status').$type<BeatReissueStatus>().notNull().default('pending'),
  // The sessions that filed and cancelled it: { method, wallet, email }
  filedVia: jsonb('filed_via').$type<LinkedBy>(),
  cancelledVia: jsonb('cancelled_via').$type<LinkedBy>(),
  reviewerUserId: uuid('reviewer_user_id').references(() => users.id, { onDelete: 'set null' }),
  reviewNote: text('review_note'),
  // Admin actions and system notes, oldest first: { at, by, action, note? }
  audit: jsonb('audit').$type<ReissueAudit[]>().notNull().default(sql`'[]'::jsonb`),
  /** Optional Virvi Proof signed compromised-wallet report attached as cryptographic continuity evidence (LIV-271). */
  proofEvidence: jsonb('proof_evidence').$type<Record<string, unknown>>(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  proposedAt: timestamp('proposed_at', { withTimezone: true }),
  doneAt: timestamp('done_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  dataDeletedAt: timestamp('data_deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  openUq: uniqueIndex('beat_reissue_requests_open_uq').on(t.userId).where(sql`${t.status} in ('pending', 'approved', 'proposed')`),
  statusIdx: index('beat_reissue_requests_status_idx').on(t.status, t.createdAt),
}))

export type ReissueAudit = { at: string; by: string | null; action: string; note?: string }

// One Safe Transaction Builder file of a request: one Safe transaction, one `reissue` call (all the non-tradeable ids,
// up to MAX_BATCH, or one tradeable id), so one failing call can't take the others with it. `file` is the exact JSON.
export const beatReissueFiles = pgTable('beat_reissue_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: uuid('request_id').notNull().references(() => beatReissueRequests.id, { onDelete: 'cascade' }),
  chain: text('chain').$type<BeatChain>().notNull(),
  callIndex: integer('call_index').notNull(),
  kind: text('kind').$type<'plain' | 'tradeable'>().notNull(),
  tokenIds: text('token_ids').array().notNull(),
  status: text('status').$type<BeatReissueFileStatus>().notNull().default('proposed'),
  file: jsonb('file').notNull(),
  checksum: text('checksum').notNull(),
  proposedAt: timestamp('proposed_at', { withTimezone: true }).notNull(),
  proposedBlock: bigint('proposed_block', { mode: 'number' }),
  doneAt: timestamp('done_at', { withTimezone: true }),
  voidedAt: timestamp('voided_at', { withTimezone: true }),
}, (t) => ({
  requestIdx: index('beat_reissue_files_request_idx').on(t.requestId, t.chain),
}))

// One BEAT of a reissue request, written when an admin proposes its chain: `proposed` (in file `file_id`), `skipped`
// (left out, with its blockers), `reissued` (seen on chain at the confirmation depth), `clash` or `withdrawn`.
export const beatReissueItems = pgTable('beat_reissue_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: uuid('request_id').notNull().references(() => beatReissueRequests.id, { onDelete: 'cascade' }),
  fileId: uuid('file_id').references(() => beatReissueFiles.id, { onDelete: 'set null' }),
  claimId: uuid('claim_id').references(() => beatClaims.id, { onDelete: 'set null' }),
  beatId: uuid('beat_id').references(() => beats.id, { onDelete: 'set null' }),
  chain: text('chain').$type<BeatChain>().notNull(),
  tokenId: bigint('token_id', { mode: 'number' }).notNull(),
  tradeable: boolean('tradeable').notNull(),
  state: text('state').$type<BeatReissueItemState>().notNull(),
  blockers: text('blockers').array().notNull().default(sql`'{}'::text[]`),
  callIndex: integer('call_index'),
  proposedAt: timestamp('proposed_at', { withTimezone: true }),
  // The chain's latest block when the file was proposed: the Reissued log is looked for after it
  proposedBlock: bigint('proposed_block', { mode: 'number' }),
  txHash: text('tx_hash'),
  reissuedAt: timestamp('reissued_at', { withTimezone: true }),
}, (t) => ({
  requestTokenUq: uniqueIndex('beat_reissue_items_request_token_uq').on(t.requestId, t.chain, t.tokenId),
  stateIdx: index('beat_reissue_items_chain_state_idx').on(t.chain, t.state),
}))

// Wallets that may not sign in to Virvi, be linked, or keep a session (LIV-11): a reissue's old wallet from approval
// (kept after it is done; lifted on rejection or withdrawal), or a wallet an admin unlinked from an account.
export const walletBlocks = pgTable('wallet_blocks', {
  wallet: text('wallet').primaryKey(), // lower-case
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  requestId: uuid('request_id').references(() => beatReissueRequests.id, { onDelete: 'set null' }),
  reason: text('reason').$type<'reissue' | 'unlinked_by_admin'>().notNull(),
  byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// A wallet's history on an account beyond its current link (user_auth_methods): unlinked, blocked, unblocked, with the
// link it had. Shown to admins reviewing a reissue.
export const accountWalletEvents = pgTable('account_wallet_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  wallet: text('wallet').notNull(),
  event: text('event').$type<'unlinked' | 'blocked' | 'unblocked'>().notNull(),
  linkedAt: timestamp('linked_at', { withTimezone: true }),
  linkedBy: jsonb('linked_by').$type<LinkedBy>(),
  byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
  requestId: uuid('request_id').references(() => beatReissueRequests.id, { onDelete: 'set null' }),
  note: text('note'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('account_wallet_events_user_idx').on(t.userId, t.at),
}))

// ── Virvi Assistant (LIV-155) ────────────────────────────────────────────────

export const assistantConversations = pgTable('assistant_conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id'),
  title: text('title').notNull(),
  // Other people's wallets the user typed, lowercased, append-only: `[wallet N]` in the conversation is walletRefs[N - 1]
  walletRefs: jsonb('wallet_refs').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('assistant_conversations_user_idx').on(t.userId, t.updatedAt),
}))

// `content` is Anthropic content blocks. The model's blocks are stored verbatim (thinking signatures cover them) and redacted when shown
export const assistantMessages = pgTable('assistant_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id').notNull().references(() => assistantConversations.id, { onDelete: 'cascade' }),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  content: jsonb('content').notNull(),
  tokensIn: integer('tokens_in').notNull().default(0),
  tokensOut: integer('tokens_out').notNull().default(0),
  model: text('model'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  conversationIdx: index('assistant_messages_conversation_idx').on(t.conversationId, t.createdAt),
}))

// The action log: it outlives a deleted conversation (set null)
export const assistantActions = pgTable('assistant_actions', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id').references(() => assistantConversations.id, { onDelete: 'set null' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id'),
  planId: uuid('plan_id'),
  step: integer('step'),
  tool: text('tool').notNull(),
  effect: text('effect').$type<'read' | 'write' | 'paid' | 'public'>().notNull(),
  argsRedacted: jsonb('args_redacted').notNull(),
  // The exact args a write ran (or a plan step will run) with: never shown to anyone, only re-run by the server
  args: jsonb('args'),
  argsHash: text('args_hash').notNull(),
  label: text('label').notNull(),
  // A paid card's cost line ("Uses 1 of your 5 prompts left today."); null for reads and plan steps
  detail: text('detail'),
  orgName: text('org_name'),
  status: text('status').$type<'planned' | 'awaiting_confirmation' | 'running' | 'done' | 'failed' | 'undone' | 'cancelled'>().notNull(),
  resultSummary: text('result_summary'),
  error: text('error'),
  undo: jsonb('undo'),
  after: jsonb('after'),
  confirmationTokenHash: text('confirmation_token_hash'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => ({
  userIdx: index('assistant_actions_user_idx').on(t.userId, t.createdAt),
  planIdx: index('assistant_actions_plan_idx').on(t.planId),
}))

// A show (phase 2b): one user's checklist for an event. `items` holds each item's kind, label and what it points at;
// item states are computed from those rows on every read (assistant/shows.ts), never stored.
export const assistantShows = pgTable('assistant_shows', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id'),
  conversationId: uuid('conversation_id').references(() => assistantConversations.id, { onDelete: 'set null' }),
  eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  // The start the user gave before the event exists: the curation warning reads it until the event is attached
  startTime: timestamp('start_time', { withTimezone: true }),
  items: jsonb('items').$type<ShowItem[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, (t) => ({
  userIdx: index('assistant_shows_user_idx').on(t.userId, t.updatedAt),
  eventIdx: index('assistant_shows_event_idx').on(t.eventId),
}))

// One row per user per UTC day; the monthly budget sums these
export const assistantUsage = pgTable('assistant_usage', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  day: text('day').notNull(), // UTC YYYY-MM-DD
  messages: integer('messages').notNull().default(0),
  tokensIn: integer('tokens_in').notNull().default(0),
  tokensOut: integer('tokens_out').notNull().default(0),
  costUsd: doublePrecision('cost_usd').notNull().default(0),
}, (t) => ({
  pk: primaryKey({ columns: [t.userId, t.day] }),
}))

// ── Welcome Back / Former Client Apology & VIP Invites ────────────────────
// Personalized single-use codes offering complimentary multi-year Scale access
// plus a confirmed VIP invite & travel reimbursement for the Virvi Launch Summit.
export const welcomeBackInvites = pgTable('welcome_back_invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(), // stored uppercase, e.g. 'WB-ALEX-7K9P' or 'VIP-ALEX-7K9P'
  inviteKind: text('invite_kind').$type<'welcome_back' | 'vip_invite'>().notNull().default('welcome_back'),
  recipientName: text('recipient_name').notNull(),
  recipientOrg: text('recipient_org'),
  recipientEmail: text('recipient_email'),
  personalNote: text('personal_note'),
  tier: subscriptionTierEnum('tier').notNull().default('studio'), // 'studio' = Scale
  durationMonths: integer('duration_months').notNull().default(24),
  summitVip: boolean('summit_vip').notNull().default(true),
  travelReimbursementUsd: integer('travel_reimbursement_usd').notNull().default(500),
  cardStyle: text('card_style').notNull().default('vip_pass'), // 'vip_pass' | 'note_card'
  redeemedByUserId: uuid('redeemed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
  summitRsvpStatus: text('summit_rsvp_status'), // null | 'in_person' | 'online' | 'declined'
  summitPartySize: integer('summit_party_size'),
  summitRsvpAt: timestamp('summit_rsvp_at', { withTimezone: true }),
  travelReimbursementRequested: boolean('travel_reimbursement_requested').notNull().default(false),
  rsvpContactEmail: text('rsvp_contact_email'),
  summitSignupId: uuid('summit_signup_id').references(() => summitSignups.id, { onDelete: 'set null' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  redeemedIdx: index('welcome_back_invites_redeemed_idx').on(t.redeemedByUserId),
  createdIdx: index('welcome_back_invites_created_idx').on(t.createdAt),
}))

// ── Virvi Proof: Persistent Cryptographic Identities & Continuity (LIV-268) ──
// Separates persistent digital identity from replaceable signing credentials,
// external account bindings, and Virvi login sessions. Uses SHA-384 hash chains
// and unbounded text/jsonb key/assertion columns for post-quantum crypto-agility.

export const identities = pgTable('identities', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Immutable persistent identifier: `urn:virvi:identity:<uuid>`. */
  urn: text('urn').notNull().unique(),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Strict lowercase ASCII handle (`^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$`). */
  handle: text('handle').notNull().unique(),
  displayName: text('display_name').notNull(),
  avatarUrl: text('avatar_url'),
  bannerUrl: text('banner_url'),
  bio: text('bio').notNull().default(''),
  /** SHA-384 hex digest over canonical genesis record (urn + genesis public key + createdAt). */
  genesisFingerprint: text('genesis_fingerprint').notNull(),
  status: text('status').$type<'active' | 'locked' | 'retired'>().notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  ownerIdx: index('identities_owner_idx').on(t.ownerUserId),
}))

export interface PqEncryptedSeedVault {
  version: 1
  kdf: 'webauthn-prf-hkdf-sha384' | 'pbkdf2-sha384'
  cipher: 'aes-256-gcm'
  /** Base64url salt used for WebAuthn PRF input or PBKDF2 derivation (16-64 bytes). */
  salt: string
  /** Base64url 12-byte AES-256-GCM IV. */
  iv: string
  /** Base64url AES-256-GCM ciphertext + auth tag of the 32-byte ML-DSA seed (never plaintext). */
  ciphertext: string
  /** Optional WebAuthn credential ID (base64url) whose PRF output unwraps this vault. */
  wrappingCredentialId?: string
  /** PBKDF2 iteration count (required and >= 310000 when kdf === 'pbkdf2-sha384'). */
  iterations?: number
}

export const identityCredentials = pgTable('identity_credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  /** Base64url WebAuthn credential ID or PQ credential ID (`pq_<uuid>`). */
  credentialId: text('credential_id').notNull().unique(),
  label: text('label').notNull(),
  kind: text('kind').$type<'webauthn' | 'pq_mldsa' | 'ed25519' | 'ml_dsa_87' | 'hybrid_ed25519_mldsa87'>().notNull().default('webauthn'),
  algorithm: text('algorithm').notNull(),
  /** Unbounded base64url public key material (COSE for WebAuthn; empty for standalone PQ keys). */
  publicKeyCose: text('public_key_cose').notNull(),
  /** Standard JWK representation for WebAuthn credentials in public key manifests. */
  publicKeyJwk: jsonb('public_key_jwk').$type<Record<string, unknown>>(),
  /** Base64url-encoded raw FIPS 204 ML-DSA public key bytes (1952B for ML-DSA-65, 2592B for ML-DSA-87). */
  publicKeyRaw: text('public_key_raw'),
  /** Opaque client-side encrypted seed backup (WebAuthn PRF or passphrase AES-256-GCM). NEVER exposed publicly. */
  encryptedSeedVault: jsonb('encrypted_seed_vault').$type<PqEncryptedSeedVault | null>(),
  /** SHA-384 hex digest of `publicKeyCose` (WebAuthn) or canonical PQ key envelope (ML-DSA). */
  keyFingerprint: text('key_fingerprint').notNull(),
  aaguid: text('aaguid').notNull().default('00000000-0000-0000-0000-000000000000'),
  backupEligible: boolean('backup_eligible').notNull().default(false),
  backupState: boolean('backup_state').notNull().default(false),
  /** Derived strictly from authenticator BE/BS flags, never from user self-reporting. */
  storageClass: text('storage_class').$type<'device_bound' | 'synced' | 'unknown'>().notNull().default('unknown'),
  attestationType: text('attestation_type').$type<'none' | 'self' | 'basic' | 'attca' | 'hardware_verified' | 'unknown'>().notNull().default('none'),
  transports: text('transports').array().notNull().default(sql`'{}'::text[]`),
  signCount: integer('sign_count').notNull().default(0),
  status: text('status').$type<'active' | 'revoked'>().notNull().default('active'),
  isGenesis: boolean('is_genesis').notNull().default(false),
  authorizedByCredentialId: uuid('authorized_by_credential_id'),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  revokeCategory: text('revoke_category').$type<'device_upgrade' | 'device_lost' | 'compromised' | 'other'>(),
  revokedByCredentialId: uuid('revoked_by_credential_id'),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_credentials_identity_idx').on(t.identityId),
  identityStatusIdx: index('identity_credentials_identity_status_idx').on(t.identityId, t.status),
}))

export const identitySecurityEvents = pgTable('identity_security_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  eventType: text('event_type').$type<
    | 'identity_created'
    | 'credential_enrolled'
    | 'credential_revoked'
    | 'profile_updated'
    | 'incident_notice'
    | 'binding_added'
    | 'binding_revoked'
    | 'binding_compromised'
    | 'binding_disputed'
    | 'policy_updated'
    | 'recovery_method_added'
    | 'recovery_method_revoked'
    | 'recovery_initiated'
    | 'recovery_objected'
    | 'recovery_completed'
    | 'delegation_created'
    | 'delegation_revoked'
    | 'attestation_issued'
    | 'attestation_revoked'
    | 'guardian_set_updated'
    | 'guardian_recovery_approved'
    | 'guardian_recovery_objected'
    | 'org_member_authorized'
    | 'org_member_revoked'
  >().notNull(),
  actorCredentialId: uuid('actor_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  targetCredentialId: uuid('target_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  /** Preserved WebAuthn or PQ/hybrid cryptographic assertion authorizing this event. */
  assertion: jsonb('assertion').$type<Record<string, unknown>>(),
  /** Optional FIPS 204 ML-DSA signature over the canonical continuity log event (manifest v2). */
  pqSignature: jsonb('pq_signature').$type<{
    credentialId: string
    algorithm: 'ML-DSA-65' | 'ML-DSA-87'
    keyFingerprint: string
    signature: string
  } | null>(),
  /** SHA-384 hex digest of the preceding event (`null` for `seq = 1`). */
  prevEventHash: text('prev_event_hash'),
  /** SHA-384 hex digest over canonical event envelope + `prevEventHash`. */
  eventHash: text('event_hash').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identitySeqUq: uniqueIndex('identity_security_events_identity_seq_uq').on(t.identityId, t.seq),
  identityIdx: index('identity_security_events_identity_idx').on(t.identityId, t.occurredAt),
}))

export const identityWebauthnCeremonies = pgTable('identity_webauthn_ceremonies', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  identityId: uuid('identity_id').references(() => identities.id, { onDelete: 'cascade' }),
  purpose: text('purpose').$type<
    | 'identity_create'
    | 'step_up'
    | 'credential_enroll'
    | 'pq_credential_enroll'
    | 'quick_proof'
    | 'live_challenge'
    | 'binding_verify'
    | 'recovery_enroll_kit'
    | 'recovery_challenge'
    | 'recovery_complete'
  >().notNull(),
  challengeHash: text('challenge_hash').notNull().unique(),
  challenge: text('challenge').notNull(),
  actionContext: jsonb('action_context').$type<Record<string, unknown>>().notNull().default({}),
  /** Set on verified `step_up` ceremonies; atomically consumed by the bound sensitive action. */
  stepUpTokenHash: text('step_up_token_hash').unique(),
  stepUpCredentialId: uuid('step_up_credential_id'),
  stepUpAssertion: jsonb('step_up_assertion').$type<Record<string, unknown>>(),
  stepUpConsumedAt: timestamp('step_up_consumed_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userIdx: index('identity_webauthn_ceremonies_user_idx').on(t.userId, t.expiresAt),
}))

/**
 * Opt-in high-entropy short-link references to full signed Virvi Proof v1 JSON artifacts (LIV-269).
 * The short code is ONLY a reference to fetch the signed artifact; verification always runs
 * mathematically against the full artifact + trusted public key manifest.
 */
export const identityProofArtifacts = pgTable('identity_proof_artifacts', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** High-entropy (>=132-bit) URL-safe reference code. */
  shortCode: text('short_code').notNull().unique(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  proofId: text('proof_id').notNull(),
  mode: text('mode').$type<'quick' | 'live' | 'agent_statement'>().notNull(),
  /** Full Virvi Proof v1 JSON artifact (unbounded jsonb for PQ/hybrid co-signatures). */
  artifact: jsonb('artifact').$type<Record<string, unknown>>().notNull(),
  proofExpiresAt: timestamp('proof_expires_at', { withTimezone: true }).notNull(),
  /** Short link retention expiry (24h after proof expiry so expired proofs can still be inspected). */
  retainUntil: timestamp('retain_until', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_proof_artifacts_identity_idx').on(t.identityId, t.createdAt),
  retainIdx: index('identity_proof_artifacts_retain_idx').on(t.retainUntil),
}))

/**
 * Live Challenge-Response requests for Virvi Proof (LIV-270).
 * Recipients require no Virvi account to create or inspect a challenge.
 * Challenges are single-use, atomically consumed, scoped to one identity & purpose,
 * and carry >=256 bits of CSPRNG nonce bound into the signed proof artifact.
 */
export const identityChallenges = pgTable('identity_challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** High-entropy (>=136-bit) URL-safe challenge reference code (redacted in HTTP logs). */
  challengeCode: text('challenge_code').notNull().unique(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  purpose: text('purpose').notNull().default('identity-verification'),
  /** >=256-bit CSPRNG nonce bound into VirviProofV1.challenge. */
  nonce: text('nonce').notNull(),
  context: jsonb('context').$type<{ platform?: string; recipient?: string; description?: string; url?: string }>().notNull().default({}),
  /** When true, responding to this live challenge requires a Virvi Proof v2 post-quantum or hybrid proof. */
  requirePostQuantum: boolean('require_post_quantum').notNull().default(false),
  status: text('status').$type<'pending' | 'fulfilled' | 'expired'>().notNull().default('pending'),
  proofArtifact: jsonb('proof_artifact').$type<Record<string, unknown>>(),
  proofShortCode: text('proof_short_code'),
  fulfilledByCredentialId: uuid('fulfilled_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  retainUntil: timestamp('retain_until', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_challenges_identity_idx').on(t.identityId, t.createdAt),
  retainIdx: index('identity_challenges_retain_idx').on(t.retainUntil),
}))

/**
 * Private Duress Proof / Silent Alarm configuration for a Virvi Proof identity.
 * NEVER exposed in public manifests or proof artifacts — a duress proof looks 100% identical
 * to a normal proof on the sender's screen and to any unauthenticated/untrusted verifier.
 */
export const identityDuressConfigs = pgTable('identity_duress_configs', {
  identityId: uuid('identity_id').primaryKey().references(() => identities.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  /** Optional designated WebAuthn credential whose use silently triggers duress. */
  duressCredentialId: uuid('duress_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  /** AES-256-GCM encrypted safe-word phrase matched case-insensitively against signed context/description. */
  secretPhraseEnc: text('secret_phrase_enc'),
  /** Up to 5 trusted emergency contacts notified out-of-band & shown the recipient-only verify alert. */
  emergencyContacts: jsonb('emergency_contacts')
    .$type<Array<{ email: string; label?: string }>>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  /** Also notify active Virvi Proof Guardians and let them see the recipient-only verify alert. */
  notifyGuardians: boolean('notify_guardians').notNull().default(true),
  /** Optional Discord or custom HTTPS webhook URL for instant out-of-band alerts. */
  webhookUrl: text('webhook_url'),
  /** Private instructions shown only to trusted emergency contacts/guardians when triggered. */
  customInstructions: text('custom_instructions'),
  /** Include silent server IP city/region and pre-authorized GPS (never triggers a browser prompt). */
  includeLocation: boolean('include_location').notNull().default(true),
  /** Silently pause destructive identity mutations while a duress event is active. */
  softLockOnTrigger: boolean('soft_lock_on_trigger').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Private log of triggered Duress Proof / Silent Alarm incidents.
 * Links to the issued proof (`proofShortCode` / `challengeCode`) so signed-in trusted recipients
 * (never the owner or public callers) see the silent alert when verifying that proof link.
 */
export const identityDuressEvents = pgTable('identity_duress_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  status: text('status').$type<'active' | 'resolved'>().notNull().default('active'),
  triggerType: text('trigger_type').$type<'duress_passkey' | 'secret_phrase' | 'both'>().notNull(),
  credentialId: uuid('credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  proofId: text('proof_id'),
  proofShortCode: text('proof_short_code'),
  challengeCode: text('challenge_code'),
  proofSummary: jsonb('proof_summary')
    .$type<{ mode?: string; purpose?: string; recipient?: string; platform?: string; description?: string }>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  locationData: jsonb('location_data').$type<{
    ipCity?: string | null
    ipRegion?: string | null
    ipCountry?: string | null
    ipLat?: number | null
    ipLon?: number | null
    gpsLat?: number | null
    gpsLon?: number | null
    gpsAccuracyM?: number | null
    capturedAt?: string | null
  } | null>(),
  alertsSent: jsonb('alerts_sent')
    .$type<{ emailsSent: number; webhookSent: boolean; guardiansNotified: number }>()
    .notNull()
    .default(sql`'{"emailsSent":0,"webhookSent":false,"guardiansNotified":0}'::jsonb`),
  triggeredAt: timestamp('triggered_at', { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedByCredentialId: uuid('resolved_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
}, (t) => ({
  identityStatusIdx: index('identity_duress_events_identity_status_idx').on(t.identityId, t.status),
  shortCodeIdx: index('identity_duress_events_short_code_idx').on(t.proofShortCode),
  challengeCodeIdx: index('identity_duress_events_challenge_code_idx').on(t.challengeCode),
}))

/**
 * External account & domain bindings for Virvi Proof identities (LIV-271).
 *
 * A wallet or external account is NEVER an identity or signing credential:
 * - Creating/revoking/reporting a binding requires fresh WebAuthn UV from the identity.
 * - Historical rows are preserved (never silently deleted).
 * - Claiming an external account already bound or reported compromised by another
 *   identity enters an explicit `disputed` state rather than silently reassigning ownership.
 */
export const identityBindings = pgTable('identity_bindings', {
  id: uuid('id').primaryKey().defaultRandom(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'ethereum' | 'dns' | 'website' | 'github' | 'discord' | 'x'>().notNull(),
  /** Canonical normalized identifier (lowercase 0x wallet, lowercase domain, or lowercase handle/ID). */
  externalId: text('external_id').notNull(),
  /** Checksummed wallet address, domain, or display handle. */
  displayLabel: text('display_label').notNull(),
  status: text('status').$type<'active' | 'revoked' | 'compromised' | 'disputed'>().notNull().default('active'),
  verificationMethod: text('verification_method').$type<'siwe_eip4361' | 'dns_txt' | 'well_known_json' | 'github_gist' | 'discord_oauth' | 'x_post'>().notNull(),
  proofEvidence: jsonb('proof_evidence').$type<Record<string, unknown>>().notNull().default({}),
  /** True when DNS TXT or /.well-known/virvi-proof.json also anchors the identity's SHA-384 Genesis Fingerprint out-of-band. */
  anchorsGenesisFingerprint: boolean('anchors_genesis_fingerprint').notNull().default(false),
  disputeReason: text('dispute_reason'),
  disputedAgainstBindingId: uuid('disputed_against_binding_id'),
  authorizedByCredentialId: uuid('authorized_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  compromisedAt: timestamp('compromised_at', { withTimezone: true }),
  compromiseNote: text('compromise_note'),
  revokedByCredentialId: uuid('revoked_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_bindings_identity_idx').on(t.identityId, t.createdAt),
  kindExternalIdx: index('identity_bindings_kind_external_idx').on(t.kind, t.externalId),
}))

/**
 * Per-identity cryptographic authorization & recovery security policy (LIV-272).
 * Enforces strict factor independence (two synced passkeys sharing an AAGUID are NOT independent)
 * and configurable time-delayed recovery holds (default 48 hours).
 */
export const identitySecurityPolicies = pgTable('identity_security_policies', {
  identityId: uuid('identity_id').primaryKey().references(() => identities.id, { onDelete: 'cascade' }),
  requireMultiFactorForPolicyChanges: boolean('require_multi_factor_for_policy_changes').notNull().default(false),
  requireMultiFactorForHighAssurance: boolean('require_multi_factor_for_high_assurance').notNull().default(false),
  /** Minimum hold period in hours before an offline recovery request can enroll a new key (24..168, default 48). */
  recoveryHoldHours: integer('recovery_hold_hours').notNull().default(48),
  notifyOnSecurityEvents: boolean('notify_on_security_events').notNull().default(true),
  /** When true, new Quick Proofs and Live Challenge responses require Virvi Proof v2 post-quantum hybrid/PQ signing. */
  requirePostQuantumProofs: boolean('require_post_quantum_proofs').notNull().default(false),
  updatedByCredentialId: uuid('updated_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Domain-independent Offline Recovery Root Keys registered on an identity (LIV-272).
 * Generated locally in-browser; Virvi ONLY stores the public key & SHA-384 fingerprint,
 * never the private key. Includes an optional PQ slot (`pqAlgorithm`, `pqPublicKey`) for CNSA 2.0 ML-DSA-87 agility.
 */
export const identityRecoveryMethods = pgTable('identity_recovery_methods', {
  id: uuid('id').primaryKey().defaultRandom(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'offline_root_key'>().notNull().default('offline_root_key'),
  label: text('label').notNull(),
  algorithm: text('algorithm').$type<'Ed25519' | 'ES384' | 'ES256'>().notNull(),
  publicKeyJwk: jsonb('public_key_jwk').$type<Record<string, unknown>>().notNull(),
  /** SHA-384 hex digest of canonical public key JWK (+ optional PQ public key). */
  keyFingerprint: text('key_fingerprint').notNull(),
  /** Optional CNSA 2.0 post-quantum companion key metadata (e.g. ML-DSA-87). */
  pqAlgorithm: text('pq_algorithm'),
  pqPublicKey: text('pq_public_key'),
  status: text('status').$type<'active' | 'revoked'>().notNull().default('active'),
  authorizedByCredentialId: uuid('authorized_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  revokedByCredentialId: uuid('revoked_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_recovery_methods_identity_idx').on(t.identityId, t.status),
  fingerprintUq: uniqueIndex('identity_recovery_methods_identity_fp_uq').on(t.identityId, t.keyFingerprint),
}))

/**
 * Time-delayed recovery requests authenticated by a registered Offline Recovery Root Key (LIV-272).
 * Ordinary email password resets, wallet signatures, or support requests can NEVER create or complete a row here.
 * Any existing authorized credential can freeze/object immediately during the hold window.
 */
export const identityRecoveryRequests = pgTable('identity_recovery_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  recoveryMethodId: uuid('recovery_method_id').notNull().references(() => identityRecoveryMethods.id, { onDelete: 'cascade' }),
  initiatedByUserId: uuid('initiated_by_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  initiatedChannel: text('initiated_channel').$type<'authenticated' | 'public_lockout' | 'guardian_quorum'>().notNull().default('authenticated'),
  status: text('status').$type<'pending_hold' | 'frozen_objected' | 'completed' | 'cancelled' | 'expired'>().notNull().default('pending_hold'),
  reason: text('reason').notNull(),
  challengeNonce: text('challenge_nonce').notNull(),
  recoverySignature: jsonb('recovery_signature').$type<Record<string, unknown>>().notNull(),
  holdHours: integer('hold_hours').notNull().default(48),
  executableAt: timestamp('executable_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  objectedAt: timestamp('objected_at', { withTimezone: true }),
  objectedByCredentialId: uuid('objected_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  objectionReason: text('objection_reason'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  enrolledCredentialId: uuid('enrolled_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_recovery_requests_identity_idx').on(t.identityId, t.status, t.createdAt),
}))

/**
 * Virvi Proof Phase 2 — Cryptographically Scoped AI Agent Delegations (LIV-274).
 * Stores verified AgentDelegationGrant artifacts and live revocation status.
 * Delegated agents never hold primary user keys and cannot escalate to human proofs or credential management.
 */
export const identityDelegations = pgTable('identity_delegations', {
  id: uuid('id').primaryKey().defaultRandom(),
  delegationId: text('delegation_id').notNull().unique(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  issuerCredentialId: uuid('issuer_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  delegateLabel: text('delegate_label').notNull(),
  delegateAlgorithm: text('delegate_algorithm').notNull(),
  delegatePublicKey: text('delegate_public_key').notNull(),
  delegateKeyFingerprint: text('delegate_key_fingerprint').notNull(),
  scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
  audience: text('audience').notNull(),
  grantArtifact: jsonb('grant_artifact').$type<Record<string, unknown>>().notNull(),
  grantHash: text('grant_hash').notNull(),
  status: text('status').$type<'active' | 'revoked'>().notNull().default('active'),
  showPublicly: boolean('show_publicly').notNull().default(false),
  notBefore: timestamp('not_before', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  revokedByCredentialId: uuid('revoked_by_credential_id').references(() => identityCredentials.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_delegations_identity_idx').on(t.identityId, t.status, t.createdAt),
}))

/**
 * Virvi Proof Phase 2 — Community Peer Attestations (LIV-274).
 * Specific, signed, revocable, optionally expiring peer vouches bound to the
 * subject's immutable SHA-384 genesis fingerprint (never a numeric reputation score).
 */
export const identityAttestations = pgTable('identity_attestations', {
  id: uuid('id').primaryKey().defaultRandom(),
  attestationId: text('attestation_id').notNull().unique(),
  attesterIdentityId: uuid('attester_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  subjectIdentityId: uuid('subject_identity_id').references(() => identities.id, { onDelete: 'set null' }),
  subjectIdentityUrn: text('subject_identity_urn').notNull(),
  subjectGenesisFingerprint: text('subject_genesis_fingerprint').notNull(),
  category: text('category').notNull(),
  statement: text('statement').notNull(),
  context: text('context'),
  contentSha256: text('content_sha256'),
  attestationArtifact: jsonb('attestation_artifact').$type<Record<string, unknown>>().notNull(),
  attestationHash: text('attestation_hash').notNull(),
  status: text('status').$type<'active' | 'revoked'>().notNull().default('active'),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  attesterIdx: index('identity_attestations_attester_idx').on(t.attesterIdentityId, t.status, t.createdAt),
  subjectUrnIdx: index('identity_attestations_subject_urn_idx').on(t.subjectIdentityUrn, t.status, t.createdAt),
}))

/**
 * Virvi Proof Phase 2 — M-of-N Guardian Recovery Sets (LIV-274).
 * Monotonic policyVersion commitment signed by the protected subject identity.
 */
export const identityGuardianSets = pgTable('identity_guardian_sets', {
  id: uuid('id').primaryKey().defaultRandom(),
  setId: text('set_id').notNull().unique(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  policyVersion: integer('policy_version').notNull(),
  threshold: integer('threshold').notNull(),
  minHoldHours: integer('min_hold_hours').notNull().default(48),
  guardianSetHash: text('guardian_set_hash').notNull(),
  commitmentArtifact: jsonb('commitment_artifact').$type<Record<string, unknown>>().notNull(),
  status: text('status').$type<'active' | 'superseded' | 'revoked'>().notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identityIdx: index('identity_guardian_sets_identity_idx').on(t.identityId, t.status, t.policyVersion),
}))

/** Individual designated-guardian approvals targeting one specific recovery request & proposed credential. */
export const identityGuardianApprovals = pgTable('identity_guardian_approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  approvalId: text('approval_id').notNull().unique(),
  guardianSetId: uuid('guardian_set_id').notNull().references(() => identityGuardianSets.id, { onDelete: 'cascade' }),
  subjectIdentityId: uuid('subject_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  recoveryRequestId: text('recovery_request_id').notNull(),
  guardianIdentityUrn: text('guardian_identity_urn').notNull(),
  guardianGenesisFingerprint: text('guardian_genesis_fingerprint').notNull(),
  proposedCredentialFingerprint: text('proposed_credential_fingerprint').notNull(),
  challengeNonce: text('challenge_nonce').notNull(),
  approvalArtifact: jsonb('approval_artifact').$type<Record<string, unknown>>().notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  reqIdx: index('identity_guardian_approvals_req_idx').on(t.subjectIdentityId, t.recoveryRequestId, t.createdAt),
}))

/** Owner objections signed by an active credential of the subject; a single valid objection vetoes recovery. */
export const identityGuardianObjections = pgTable('identity_guardian_objections', {
  id: uuid('id').primaryKey().defaultRandom(),
  objectionId: text('objection_id').notNull().unique(),
  subjectIdentityId: uuid('subject_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  recoveryRequestId: text('recovery_request_id').notNull(),
  reason: text('reason').notNull(),
  objectionArtifact: jsonb('objection_artifact').$type<Record<string, unknown>>().notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  reqIdx: index('identity_guardian_objections_req_idx').on(t.subjectIdentityId, t.recoveryRequestId, t.createdAt),
}))

/**
 * Virvi Proof Phase 2 — Organizational Identity Member Authorizations (LIV-274).
 * Independently revocable, role-scoped member authorizations without shared org private keys.
 */
export const identityOrgAuthorizations = pgTable('identity_org_authorizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  authorizationId: text('authorization_id').notNull().unique(),
  orgIdentityId: uuid('org_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  memberIdentityId: uuid('member_identity_id').references(() => identities.id, { onDelete: 'set null' }),
  memberIdentityUrn: text('member_identity_urn').notNull(),
  memberGenesisFingerprint: text('member_genesis_fingerprint').notNull(),
  policyVersion: integer('policy_version').notNull(),
  role: text('role').notNull(),
  scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
  audience: text('audience').notNull(),
  authorizationArtifact: jsonb('authorization_artifact').$type<Record<string, unknown>>().notNull(),
  authorizationHash: text('authorization_hash').notNull(),
  status: text('status').$type<'active' | 'revoked'>().notNull().default('active'),
  notBefore: timestamp('not_before', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgIdx: index('identity_org_authorizations_org_idx').on(t.orgIdentityId, t.status, t.createdAt),
  memberUrnIdx: index('identity_org_authorizations_member_urn_idx').on(t.memberIdentityUrn, t.status, t.createdAt),
}))

/** Hash-chained, PQ-signed organizational governance audit trail (LIV-274). */
export const identityOrgAuditEvents = pgTable('identity_org_audit_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgIdentityId: uuid('org_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  eventType: text('event_type').notNull(),
  actorIdentityUrn: text('actor_identity_urn').notNull(),
  prevEventHash: text('prev_event_hash'),
  eventHash: text('event_hash').notNull(),
  eventArtifact: jsonb('event_artifact').$type<Record<string, unknown>>().notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgSeqUq: uniqueIndex('identity_org_audit_events_org_seq_uq').on(t.orgIdentityId, t.seq),
}))

// ── Virvi Trust Reputation (Dharma & Karma) ──────────────────────────────────

/**
 * Per-identity virtual reputation state (inspired by Decentraland Trust, expanded cross-metaverse & AR).
 * Uses lazy deterministic accrual/decay relative to `lastCalculatedAt` so balances never drift and require no 1-min cron.
 */
export const trustProfiles = pgTable('trust_profiles', {
  identityId: uuid('identity_id').primaryKey().references(() => identities.id, { onDelete: 'cascade' }),
  /** Giving budget (cannot be spent on self; accrues lazily + via Proof-of-Contribution awards, capped at tier maxDharma). */
  dharmaBalance: doublePrecision('dharma_balance').notNull().default(0),
  /** Earned community reputation (gained from peer Dharma gifts; decays slowly, recycling 50% back into Dharma). */
  karmaBalance: doublePrecision('karma_balance').notNull().default(0),
  lifetimeKarmaEarned: doublePrecision('lifetime_karma_earned').notNull().default(0),
  lifetimeDharmaGifted: doublePrecision('lifetime_dharma_gifted').notNull().default(0),
  lifetimeDharmaAwarded: doublePrecision('lifetime_dharma_awarded').notNull().default(0),
  giftsReceivedCount: integer('gifts_received_count').notNull().default(0),
  giftsSentCount: integer('gifts_sent_count').notNull().default(0),
  uniqueEndorsersCount: integer('unique_endorsers_count').notNull().default(0),
  lastCalculatedAt: timestamp('last_calculated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  karmaIdx: index('trust_profiles_karma_idx').on(t.karmaBalance),
}))

/**
 * Append-only audit log of Karma gifts (peer Dharma -> Karma) and Proof-of-Contribution Dharma awards
 * (confirmed deployed Spaces, hosted Events in deployed Spaces, BEAT attendance, Virvi Proof security/bindings).
 */
export const trustLedgerEvents = pgTable('trust_ledger_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<'karma_gift' | 'contribution_award'>().notNull(),
  fromIdentityId: uuid('from_identity_id').references(() => identities.id, { onDelete: 'set null' }),
  toIdentityId: uuid('to_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  dharmaAmount: doublePrecision('dharma_amount').notNull(),
  karmaAmount: doublePrecision('karma_amount').notNull().default(0),
  effectiveness: doublePrecision('effectiveness').notNull().default(1),
  category: text('category').notNull().default('general'),
  reason: text('reason').notNull().default(''),
  /** Idempotency key for Proof-of-Contribution awards (e.g. hosted_event:<id>, deployed_space:dcl:<id>). */
  sourceKey: text('source_key'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  toIdx: index('trust_ledger_to_idx').on(t.toIdentityId, t.createdAt),
  fromIdx: index('trust_ledger_from_idx').on(t.fromIdentityId, t.createdAt),
  pairIdx: index('trust_ledger_pair_idx').on(t.fromIdentityId, t.toIdentityId, t.createdAt),
  sourceKeyUq: uniqueIndex('trust_ledger_source_key_uq').on(t.sourceKey).where(sql`${t.sourceKey} IS NOT NULL`),
}))

// ── Revenue-Sharing Split & Waterfall Contracts (LIV-164, LIV-169) ───────────

/**
 * Immutable 0xSplits v2.2 PushSplit (and optional 0xSplits WaterfallModule) contracts deployed by Virvi on Polygon, Base, or Base Sepolia.
 * No custom Solidity holds user funds; owner is ZeroAddress so neither Virvi nor the creator can alter or freeze splits or waterfalls.
 */
export const splitContracts = pgTable('split_contracts', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'split' | 'waterfall'>().notNull().default('split'),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  chain: text('chain').$type<'polygon' | 'base' | 'base-sepolia'>().notNull().default('polygon'),
  protocol: text('protocol').notNull().default('0xsplits-v2.2-push'),
  factoryAddress: text('factory_address').notNull(),
  contractAddress: text('contract_address'),
  splitHash: text('split_hash'),
  salt: text('salt').notNull(),
  status: text('status').$type<'draft' | 'payment_pending' | 'deploying' | 'deployed' | 'failed'>().notNull().default('draft'),
  distributionIncentive: integer('distribution_incentive').notNull().default(0),
  deployTxHash: text('deploy_tx_hash'),
  deployBlockNumber: integer('deploy_block_number'),
  deployError: text('deploy_error'),
  deployedAt: timestamp('deployed_at', { withTimezone: true }),
  // Pay-Back-Then-Split Waterfall fields (LIV-169; null/default for plain split contracts)
  waterfallFactoryAddress: text('waterfall_factory_address'),
  waterfallAddress: text('waterfall_address'),
  waterfallTxHash: text('waterfall_tx_hash'),
  waterfallBlockNumber: integer('waterfall_block_number'),
  paybackRecipient: text('payback_recipient'),
  paybackRecipientLower: text('payback_recipient_lower'),
  paybackInputLabel: text('payback_input_label').notNull().default(''),
  paybackResolvedSource: text('payback_resolved_source').$type<'address' | 'dcl' | 'ens'>().notNull().default('address'),
  paybackTokenAddress: text('payback_token_address'),
  paybackTokenSymbol: text('payback_token_symbol'),
  paybackTokenDecimals: integer('payback_token_decimals'),
  paybackAmountWei: text('payback_amount_wei'),
  paybackAmountDisplay: text('payback_amount_display'),
  // Multi-tranche waterfall schedule (ordered 1..10 payback tranches before residual split)
  waterfallTranches: jsonb('waterfall_tranches')
    .$type<Array<{
      position: number
      address: string
      addressLower: string
      inputLabel: string
      resolvedSource: 'address' | 'dcl' | 'ens'
      amountWei: string
      amountDisplay: string
      cumulativeThresholdWei: string
      cumulativeThresholdDisplay: string
    }>>()
    .notNull()
    .default([]),
  // Mutable / Multisig Studio Split controller (when false, deployed with owner = ZeroAddress forever)
  isMutable: boolean('is_mutable').notNull().default(false),
  controllerAddress: text('controller_address'),
  controllerAddressLower: text('controller_address_lower'),
  controllerInputLabel: text('controller_input_label').notNull().default(''),
  controllerResolvedSource: text('controller_resolved_source').$type<'address' | 'dcl' | 'ens'>().notNull().default('address'),
  // Revocable public share link (/contracts/share?t=<token>)
  shareToken: text('share_token'),
  shareRole: text('share_role').$type<'viewer' | 'distributor'>(),
  shareEnabledAt: timestamp('share_enabled_at', { withTimezone: true }),
  // Auto-Distribute & Incoming Payment Watcher (LIV-275)
  autoDistribute: boolean('auto_distribute').notNull().default(false),
  lastAutoDistributeAt: timestamp('last_auto_distribute_at', { withTimezone: true }),
  lastAutoDistributeTx: text('last_auto_distribute_tx'),
  lastAutoDistributeError: text('last_auto_distribute_error'),
  lastKnownBalances: jsonb('last_known_balances').$type<Record<string, string>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  ownerIdx: index('split_contracts_owner_idx').on(t.ownerId, t.createdAt),
  chainAddrIdx: index('split_contracts_chain_addr_idx').on(t.chain, t.contractAddress),
  paybackLowerIdx: index('split_contracts_payback_lower_idx').on(t.paybackRecipientLower),
  controllerLowerIdx: index('split_contracts_controller_lower_idx').on(t.controllerAddressLower),
  shareTokenUq: uniqueIndex('split_contracts_share_token_uq').on(t.shareToken),
}))

/** Recipients and exact basis-point shares (sum === 10_000 = 100.00%) of a split contract. */
export const splitContractRecipients = pgTable('split_contract_recipients', {
  id: uuid('id').primaryKey().defaultRandom(),
  contractId: uuid('contract_id').notNull().references(() => splitContracts.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  address: text('address').notNull(),
  addressLower: text('address_lower').notNull(),
  inputLabel: text('input_label').notNull().default(''),
  resolvedSource: text('resolved_source').$type<'address' | 'dcl' | 'ens'>().notNull().default('address'),
  /** 1..10000 where 10000 = 100.00% (multiplied by 100 to get SplitV2Lib 1e6 allocation). */
  percentBps: integer('percent_bps').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  contractPosIdx: index('split_contract_recipients_contract_idx').on(t.contractId, t.position),
  addressLowerIdx: index('split_contract_recipients_addr_lower_idx').on(t.addressLower),
  contractAddrUq: uniqueIndex('split_contract_recipients_contract_addr_uq').on(t.contractId, t.addressLower),
}))

/** One-off deployment payments (Stripe card checkout, Virvi credit, or free Base Sepolia test deploy). */
export const splitContractPayments = pgTable('split_contract_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  contractId: uuid('contract_id').notNull().references(() => splitContracts.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  method: text('method').$type<'card' | 'credit' | 'test' | 'admin'>().notNull(),
  amountCents: integer('amount_cents').notNull(),
  status: text('status').$type<'pending' | 'paid' | 'refunded' | 'expired'>().notNull().default('pending'),
  stripeSessionId: text('stripe_session_id').unique(),
  stripePaymentIntentId: text('stripe_payment_intent_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  refundedAt: timestamp('refunded_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  contractIdx: index('split_contract_payments_contract_idx').on(t.contractId, t.createdAt),
  userIdx: index('split_contract_payments_user_idx').on(t.userId, t.createdAt),
}))

/** Explicit collaborator access to a split/waterfall contract's details & distribution controls. */
export const splitContractShares = pgTable('split_contract_shares', {
  id: uuid('id').primaryKey().defaultRandom(),
  contractId: uuid('contract_id').notNull().references(() => splitContracts.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').$type<'viewer' | 'distributor'>().notNull().default('distributor'),
  grantedByUserId: uuid('granted_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  matchedWallet: text('matched_wallet'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  contractIdx: index('split_contract_shares_contract_idx').on(t.contractId, t.createdAt),
  userIdx: index('split_contract_shares_user_idx').on(t.userId, t.createdAt),
  contractUserUq: uniqueIndex('split_contract_shares_contract_user_uq').on(t.contractId, t.userId),
}))

/**
 * Creator smart-contract vaults (Vesting & Streaming Retainers, Auto-Swap Receivers,
 * Pre-Funded Event Prize Pools, and Milestone Escrows).
 * Deployed directly from non-custodial Foundry-verified Solidity bytecode with zero Virvi admin keys.
 */
export const creatorVaults = pgTable('creator_vaults', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'vesting' | 'auto_swap' | 'prize_pool' | 'milestone_escrow'>().notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  chain: text('chain').$type<'polygon' | 'base' | 'base-sepolia'>().notNull().default('polygon'),
  status: text('status').$type<'draft' | 'deployed'>().notNull().default('draft'),
  contractAddress: text('contract_address'),
  deployTxHash: text('deploy_tx_hash'),
  deployBlockNumber: integer('deploy_block_number'),
  deployedAt: timestamp('deployed_at', { withTimezone: true }),
  tokenAddress: text('token_address').notNull(),
  tokenSymbol: text('token_symbol').notNull(),
  tokenDecimals: integer('token_decimals').notNull().default(18),
  config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
  participantWallets: jsonb('participant_wallets').$type<string[]>().notNull().default([]),
  linkedEventId: uuid('linked_event_id'),
  shareToken: text('share_token'),
  autoDistribute: boolean('auto_distribute').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  ownerIdx: index('creator_vaults_owner_idx').on(t.ownerId, t.createdAt),
  chainAddrIdx: index('creator_vaults_chain_addr_idx').on(t.chain, t.contractAddress),
  eventIdx: index('creator_vaults_event_idx').on(t.linkedEventId),
  shareTokenUq: uniqueIndex('creator_vaults_share_token_uq').on(t.shareToken),
}))

// ── Creator Project Sponsorships (LIV-168) ──────────────────────────────────

/**
 * Creator project sponsorship applications & fulfillment records (Virvi today, verified philanthropists next).
 * Covers Design Studio prompts/finalizations and direct on-chain Decentraland submission fee coverage (never loose MANA handouts).
 */
export const projectSponsorships = pgTable('project_sponsorships', {
  id: uuid('id').primaryKey().defaultRandom(),
  applicantUserId: uuid('applicant_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  projectType: text('project_type').$type<'wearable' | 'emote' | 'scene' | 'event' | 'other'>().notNull().default('wearable'),
  platform: text('platform').$type<'decentraland' | 'hyperfy' | 'ar' | 'multi'>().notNull().default('decentraland'),
  title: text('title').notNull(),
  concept: text('concept').notNull(),
  referenceUrls: jsonb('reference_urls').$type<string[]>().notNull().default([]),
  studioDesignId: uuid('studio_design_id').references(() => studioDesigns.id, { onDelete: 'set null' }),
  payoutWallet: text('payout_wallet').notNull(),
  payoutWalletLower: text('payout_wallet_lower').notNull(),
  payoutInputLabel: text('payout_input_label').notNull().default(''),
  payoutResolvedSource: text('payout_resolved_source').$type<'address' | 'dcl' | 'ens'>().notNull().default('address'),
  requestedStudioSupport: boolean('requested_studio_support').notNull().default(true),
  requestedSubmissionFee: boolean('requested_submission_fee').notNull().default(true),
  publicPitch: boolean('public_pitch').notNull().default(false),
  status: text('status').$type<'submitted' | 'in_review' | 'approved' | 'ready_to_publish' | 'published' | 'declined' | 'withdrawn'>().notNull().default('submitted'),
  sponsorUserId: uuid('sponsor_user_id').references(() => users.id, { onDelete: 'set null' }),
  sponsorName: text('sponsor_name'),
  termsModel: text('terms_model').$type<'grant' | 'recoup_then_keep' | 'recoup_then_split'>(),
  /** Creator's share in basis points after recoupment (10000 = 100.00% for grant / recoup_then_keep). */
  creatorShareBps: integer('creator_share_bps').notNull().default(10000),
  approvedPrompts: integer('approved_prompts').notNull().default(0),
  approvedFinalizations: integer('approved_finalizations').notNull().default(0),
  coverSubmissionFee: boolean('cover_submission_fee').notNull().default(false),
  estimatedSubmissionFeeUsdCents: integer('estimated_submission_fee_usd_cents').notNull().default(0),
  /** Recoupment multiplier percentage (100 = 100% of cost, 110 = 110% of cost). */
  recoupMultiplierPct: integer('recoup_multiplier_pct').notNull().default(100),
  creditsGrantedAt: timestamp('credits_granted_at', { withTimezone: true }),
  termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
  reviewerNote: text('reviewer_note').notNull().default(''),
  creatorSubmissionNote: text('creator_submission_note').notNull().default(''),
  splitContractId: uuid('split_contract_id').references(() => splitContracts.id, { onDelete: 'set null' }),
  publishedCollectionAddress: text('published_collection_address'),
  publishedMarketplaceUrl: text('published_marketplace_url'),
  publishTxHash: text('publish_tx_hash'),
  creatorshipTransferredTxHash: text('creatorship_transferred_tx_hash'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  applicantIdx: index('project_sponsorships_applicant_idx').on(t.applicantUserId, t.createdAt),
  statusIdx: index('project_sponsorships_status_idx').on(t.status, t.createdAt),
  publicIdx: index('project_sponsorships_public_idx').on(t.publicPitch, t.status, t.createdAt),
}))

// ── Custom & Imported Attendance Token Contracts (LIV-247) ──────────────────

export interface BeatContractCapabilities {
  canCreateTokenOnChain: boolean
  canBatchMint: boolean
  hasOnChainMintedGuard: boolean
  hasReceiverGasGuard: boolean
  supportsSoulbound: boolean
  canCloseOnChain: boolean
  supportsReissue: boolean
  supportsAccessControl: boolean
  metadataHostedBy: 'virvi' | 'external'
}

export interface BeatContractMetadataOverrides {
  fallbackName?: string
  fallbackDescription?: string
  fallbackImageUrl?: string
  externalUrl?: string
}

/**
 * Customer-owned branded BEAT contracts or imported third-party ERC-1155 / ERC-721 attendance contracts
 * (e.g. festival badges, event passes) with auto-probed capability profiles so Virvi compensates
 * automatically for missing BEAT traits.
 */
export const beatContracts = pgTable('beat_contracts', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  chain: text('chain').$type<'polygon' | 'polygon-amoy' | 'base'>().notNull().default('polygon'),
  address: text('address').notNull(),
  addressLower: text('address_lower').notNull(),
  name: text('name').notNull(),
  symbol: text('symbol').notNull().default(''),
  origin: text('origin').$type<'virvi_branded' | 'external_imported'>().notNull().default('external_imported'),
  standard: text('standard').$type<'erc1155' | 'erc721'>().notNull(),
  distributionMode: text('distribution_mode').$type<'delegated_mint' | 'vault_transfer'>().notNull().default('delegated_mint'),
  mintFunctionSignature: text('mint_function_signature'),
  vaultWallet: text('vault_wallet'),
  defaultTokenId: text('default_token_id'),
  capabilities: jsonb('capabilities').$type<BeatContractCapabilities>().notNull(),
  metadataOverrides: jsonb('metadata_overrides').$type<BeatContractMetadataOverrides>().notNull().default({}),
  delegationVerified: boolean('delegation_verified').notNull().default(false),
  delegationCheckedAt: timestamp('delegation_checked_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  ownerIdx: index('beat_contracts_owner_idx').on(t.ownerUserId, t.createdAt),
  chainAddrIdx: index('beat_contracts_chain_addr_idx').on(t.chain, t.addressLower),
  ownerChainAddrUq: uniqueIndex('beat_contracts_owner_chain_addr_uq').on(t.ownerUserId, t.chain, t.addressLower),
}))

export type AdminCostCategory =
  | 'infrastructure'
  | 'ai'
  | 'storage_email'
  | 'blockchain'
  | 'domains_licenses'
  | 'payment_fees'
  | 'contractors'
  | 'marketing'
  | 'other'

export type AdminCostCadence = 'monthly' | 'annual' | 'one_time'

/**
 * Admin monthly cost ledger for tracking fixed, recurring, annual (amortized / 12),
 * and one-off Virvi project expenses alongside DB-tracked AI spend and revenue.
 */
export const adminCostEntries = pgTable('admin_cost_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  vendor: text('vendor').notNull().default(''),
  category: text('category').$type<AdminCostCategory>().notNull().default('infrastructure'),
  cadence: text('cadence').$type<AdminCostCadence>().notNull().default('monthly'),
  /** Full USD cents per billing period (monthly = per month, annual = full year amortized / 12, one_time = single month). */
  amountCents: integer('amount_cents').notNull(),
  /** Inclusive start month in YYYY-MM (UTC). */
  startMonth: text('start_month').notNull(),
  /** Optional inclusive end month in YYYY-MM (null = ongoing for monthly/annual). */
  endMonth: text('end_month'),
  notes: text('notes').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  categoryIdx: index('admin_cost_entries_category_idx').on(t.category),
  activeStartIdx: index('admin_cost_entries_active_start_idx').on(t.active, t.startMonth),
}))

// ── Open Mic for Venues & Scenes (LIV-288) ─────────────────────────────────

export const openMicSeries = pgTable('open_mic_series', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  venueId: uuid('venue_id').references(() => venues.id, { onDelete: 'set null' }),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  timezone: text('timezone').notNull().default('UTC'),
  /** once | weekly | biweekly | monthly */
  frequency: text('frequency').notNull().default('weekly'),
  /** 0 = Sunday .. 6 = Saturday */
  dayOfWeek: integer('day_of_week'),
  /** Local start time in HH:MM */
  startTimeLocal: text('start_time_local').notNull().default('20:00'),
  durationMinutes: integer('duration_minutes').notNull().default(120),
  /** How many hours before start sign-ups open (0 = open immediately). */
  signupOpensHoursBefore: integer('signup_opens_hours_before').notNull().default(24),
  signupClosesAtStart: boolean('signup_closes_at_start').notNull().default(false),
  maxSetMinutes: integer('max_set_minutes').notNull().default(15),
  minSetMinutes: integer('min_set_minutes').notNull().default(3),
  defaultSetMinutes: integer('default_set_minutes').notNull().default(10),
  bufferMinutes: integer('buffer_minutes').notNull().default(2),
  maxSlots: integer('max_slots').notNull().default(20),
  requireApproval: boolean('require_approval').notNull().default(false),
  /** host_marshalled | self_service (LIV-305) */
  controlMode: text('control_mode').$type<'host_marshalled' | 'self_service'>().notNull().default('host_marshalled'),
  /** Seconds past liveEndsAt before an overrun live slot auto-completes in self_service mode (0 = disabled). */
  autoAdvanceGraceSeconds: integer('auto_advance_grace_seconds').notNull().default(60),
  targetElementId: uuid('target_element_id'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneIdx: index('open_mic_series_scene_idx').on(t.sceneId, t.createdAt),
  ownerIdx: index('open_mic_series_owner_idx').on(t.ownerId),
}))

export const openMicSessions = pgTable('open_mic_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  seriesId: uuid('series_id').references(() => openMicSeries.id, { onDelete: 'set null' }),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  venueId: uuid('venue_id').references(() => venues.id, { onDelete: 'set null' }),
  eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  timezone: text('timezone').notNull().default('UTC'),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  signupOpensAt: timestamp('signup_opens_at', { withTimezone: true }).notNull(),
  signupClosesAtStart: boolean('signup_closes_at_start').notNull().default(false),
  maxSetMinutes: integer('max_set_minutes').notNull().default(15),
  minSetMinutes: integer('min_set_minutes').notNull().default(3),
  defaultSetMinutes: integer('default_set_minutes').notNull().default(10),
  bufferMinutes: integer('buffer_minutes').notNull().default(2),
  maxSlots: integer('max_slots').notNull().default(20),
  requireApproval: boolean('require_approval').notNull().default(false),
  /** host_marshalled | self_service (LIV-305) */
  controlMode: text('control_mode').$type<'host_marshalled' | 'self_service'>().notNull().default('host_marshalled'),
  /** Seconds past liveEndsAt before an overrun live slot auto-completes in self_service mode (0 = disabled). */
  autoAdvanceGraceSeconds: integer('auto_advance_grace_seconds').notNull().default(60),
  targetElementId: uuid('target_element_id'),
  /** scheduled | soundcheck | live | ended | cancelled */
  status: text('status').notNull().default('scheduled'),
  activeSlotId: uuid('active_slot_id'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneStartsIdx: index('open_mic_sessions_scene_starts_idx').on(t.sceneId, t.startsAt),
  seriesStartsIdx: index('open_mic_sessions_series_starts_idx').on(t.seriesId, t.startsAt),
  statusIdx: index('open_mic_sessions_status_idx').on(t.status, t.startsAt),
}))

export const openMicSlots = pgTable('open_mic_slots', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => openMicSessions.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  walletAddress: text('wallet_address'),
  stageName: text('stage_name').notNull(),
  setTitle: text('set_title'),
  requestedMinutes: integer('requested_minutes').notNull().default(10),
  position: integer('position').notNull().default(0),
  /** queued | waitlist | on_deck | live | completed | skipped | cancelled */
  status: text('status').notNull().default('queued'),
  approved: boolean('approved').notNull().default(true),
  /** Dedicated per-performer RTMP stream key (never exposed in public endpoints). */
  streamKey: text('stream_key').unique(),
  /** Isolated playback ID for private soundcheck preview and stage routing. */
  playbackId: text('playback_id').unique(),
  /** offline | testing | live */
  ingestStatus: text('ingest_status').notNull().default('offline'),
  soundcheckPassed: boolean('soundcheck_passed').notNull().default(false),
  liveStartedAt: timestamp('live_started_at', { withTimezone: true }),
  liveEndsAt: timestamp('live_ends_at', { withTimezone: true }),
  liveEndedAt: timestamp('live_ended_at', { withTimezone: true }),
  /** Non-null while host/crew paused the performer's live countdown timer. */
  pausedRemainingSeconds: integer('paused_remaining_seconds'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sessionPosIdx: index('open_mic_slots_session_pos_idx').on(t.sessionId, t.position),
  sessionUserIdx: index('open_mic_slots_session_user_idx').on(t.sessionId, t.userId),
  statusIdx: index('open_mic_slots_status_idx').on(t.sessionId, t.status),
}))

export const openMicMessages = pgTable('open_mic_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => openMicSessions.id, { onDelete: 'cascade' }),
  /** Null = broadcast to backstage; set = direct thread with that performer's slot. */
  slotId: uuid('slot_id').references(() => openMicSlots.id, { onDelete: 'set null' }),
  senderUserId: uuid('sender_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  senderName: text('sender_name').notNull(),
  /** host | cohost | sound | vj | lighting | performer */
  senderRole: text('sender_role').notNull(),
  /** chat | cue */
  kind: text('kind').notNull().default('chat'),
  cueCode: text('cue_code'),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sessionCreatedIdx: index('open_mic_messages_session_created_idx').on(t.sessionId, t.createdAt),
  slotCreatedIdx: index('open_mic_messages_slot_created_idx').on(t.slotId, t.createdAt),
}))

/** Unified user & automated content moderation reports for scenes, ads, and flagged media uploads (LIV-34). */
export const contentReports = pgTable('content_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  targetType: text('target_type').$type<'scene' | 'ad' | 'media'>().notNull(),
  targetId: text('target_id').notNull(),
  targetName: text('target_name').notNull().default(''),
  ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
  reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
  reporterKey: text('reporter_key').notNull(),
  source: text('source').$type<'user' | 'automated'>().notNull().default('user'),
  reason: text('reason').notNull(),
  details: text('details'),
  status: text('status').$type<'open' | 'dismissed' | 'hidden' | 'removed' | 'warned'>().notNull().default('open'),
  resolutionNote: text('resolution_note'),
  resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  openTargetIdx: index('content_reports_status_created_idx').on(t.status, t.createdAt.desc()),
  openUniqueReporterUq: uniqueIndex('content_reports_open_target_reporter_uq')
    .on(t.targetType, t.targetId, t.reporterKey)
    .where(sql`${t.status} = 'open'`),
}))

/** Second Life HUD pairings: LSL HUD pairs via code approved on virvi.io/pair/sl/<code>, then claims & renews a scene pass (LIV-199). */
export const secondLifePairings = pgTable('second_life_pairings', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  avatarKey: text('avatar_key').notNull(),
  avatarName: text('avatar_name').notNull(),
  codeHash: text('code_hash').notNull(),
  secretHash: text('secret_hash').notNull(),
  role: text('role').$type<'host' | 'cohost' | 'editor'>(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  codeHashUq: uniqueIndex('second_life_pairings_code_hash_uq').on(t.codeHash),
  userIdx: index('second_life_pairings_user_idx').on(t.userId, t.revokedAt),
  sceneIdx: index('second_life_pairings_scene_idx').on(t.sceneId),
}))

/**
 * A local preview asking to edit one scene (and, once approved on the dashboard, allowed to for 24 hours). Keyed by
 * the preview's wallet and signed scene id (`previewKey`). Only the sha256 of the pairing code is stored, and it is
 * cleared on approval; `userId`, `role` and `expiresAt` stay null until a dashboard user approves.
 */
export const previewApprovals = pgTable('preview_approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  wallet: text('wallet').notNull(),
  previewKey: text('preview_key').notNull(),
  label: text('label').notNull(),
  role: text('role').$type<'host' | 'cohost' | 'editor'>(),
  codeHash: text('code_hash'),
  codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  codeHashUq: uniqueIndex('preview_approvals_code_hash_uq').on(t.codeHash),
  keyIdx: index('preview_approvals_key_idx').on(t.previewKey, t.sceneId),
  sceneIdx: index('preview_approvals_scene_idx').on(t.sceneId),
}))

/** Connected Resonite worlds: ProtoFlux objects poll scene state and rotating BEAT claim codes with a world key (LIV-210). */
export const resoniteWorlds = pgTable('resonite_worlds', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  keyPrefix: text('key_prefix').notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  appVersion: text('app_version'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneIdx: index('resonite_worlds_scene_idx').on(t.sceneId),
}))

/** Account WebAuthn passkeys for passkey-first login and signup (LIV-293). */
export const userPasskeys = pgTable('user_passkeys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  credentialId: text('credential_id').notNull(),
  publicKey: text('public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull().default(0),
  transports: jsonb('transports').$type<string[]>().notNull().default([]),
  deviceType: text('device_type').$type<'singleDevice' | 'multiDevice'>().notNull().default('multiDevice'),
  backedUp: boolean('backed_up').notNull().default(false),
  label: text('label').notNull().default('Passkey'),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  credentialUq: uniqueIndex('user_passkeys_credential_id_uq').on(t.credentialId),
  userIdx: index('user_passkeys_user_idx').on(t.userId, t.revokedAt),
}))

/** Short-lived single-use WebAuthn challenges for account passkey signup, login, and enrollment (LIV-293). */
export const passkeyAuthChallenges = pgTable('passkey_auth_challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<'register' | 'login' | 'add'>().notNull(),
  challenge: text('challenge').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  pendingEmail: text('pending_email'),
  pendingDisplayName: text('pending_display_name'),
  pendingLocale: text('pending_locale'),
  pendingTermsVersion: text('pending_terms_version'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  challengeUq: uniqueIndex('passkey_auth_challenges_challenge_uq').on(t.challenge),
  expiresIdx: index('passkey_auth_challenges_expires_idx').on(t.expiresAt),
}))

/**
 * Virvi Proof Welcome Drop entries (LIV-294): one row per qualifying account per (chain, contract).
 * Blocked entries remain permanently recorded so neither the account nor its identifiers can ever
 * re-qualify, while their slot returns to the 50-claim pool.
 */
export const proofWelcomeDropEntries = pgTable('proof_welcome_drop_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  chain: text('chain').$type<'polygon' | 'polygon-amoy'>().notNull(),
  /** Lowercase 0x contract address so rehearsals on Amoy never consume Polygon slots. */
  contractAddress: text('contract_address').notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  identityId: uuid('identity_id').references(() => identities.id, { onDelete: 'set null' }),
  /** Lowercase 0x Ethereum wallet address (the account's earliest-verified ethereum binding). */
  walletAddress: text('wallet_address').notNull(),
  /** Keyed HMAC-SHA256 bytes32 (`0x` + 64 hex) passed on-chain so userId is never revealed. */
  accountRef: text('account_ref').notNull(),
  qualifyingKind: text('qualifying_kind').$type<'github' | 'discord' | 'domain' | 'older_wallet'>().notNull(),
  qualifyingIdentifier: text('qualifying_identifier').notNull(),
  status: text('status').$type<'queued' | 'sent' | 'paid' | 'failed' | 'blocked'>().notNull().default('queued'),
  txHash: text('tx_hash'),
  txNonce: integer('tx_nonce'),
  rawTx: text('raw_tx'),
  claimDeadline: bigint('claim_deadline', { mode: 'number' }),
  attempts: integer('attempts').notNull().default(0),
  nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
  lastError: text('last_error'),
  blockedAt: timestamp('blocked_at', { withTimezone: true }),
  blockedByUserId: uuid('blocked_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  blockedReason: text('blocked_reason'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  accountUq: uniqueIndex('proof_welcome_drop_entries_account_uq').on(t.chain, t.contractAddress, t.userId),
  walletUq: uniqueIndex('proof_welcome_drop_entries_wallet_uq').on(t.chain, t.contractAddress, t.walletAddress),
  refUq: uniqueIndex('proof_welcome_drop_entries_ref_uq').on(t.chain, t.contractAddress, t.accountRef),
  statusIdx: index('proof_welcome_drop_entries_status_idx').on(t.chain, t.contractAddress, t.status, t.createdAt),
}))

/**
 * Permanently used-up external identifiers for Virvi Proof Welcome Drop (LIV-294).
 * Unique across (chain, contractAddress, kind, identifier) so each wallet, GitHub numeric id,
 * Discord snowflake, ICANN registrable domain, or X handle can qualify at most one account, ever.
 */
export const proofWelcomeDropIdentifiers = pgTable('proof_welcome_drop_identifiers', {
  id: uuid('id').primaryKey().defaultRandom(),
  chain: text('chain').$type<'polygon' | 'polygon-amoy'>().notNull(),
  contractAddress: text('contract_address').notNull(),
  entryId: uuid('entry_id').notNull().references(() => proofWelcomeDropEntries.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'ethereum' | 'github' | 'discord' | 'domain' | 'x'>().notNull(),
  identifier: text('identifier').notNull(),
  displayLabel: text('display_label'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  identUq: uniqueIndex('proof_welcome_drop_identifiers_uq').on(t.chain, t.contractAddress, t.kind, t.identifier),
  entryIdx: index('proof_welcome_drop_identifiers_entry_idx').on(t.entryId),
}))

/**
 * AI Media Studio generation audit log & quota ledger (LIV-187).
 * Tracks every image/video generation request per account for daily/trial caps, credit reconciliation,
 * moderation auditing, and provenance traceability to saved `media_assets` rows.
 */
export const aiMediaGenerations = pgTable('ai_media_generations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'image' | 'video'>().notNull().default('image'),
  preset: text('preset').notNull().default('screen'),
  prompt: text('prompt').notNull(),
  style: text('style'),
  referenceAssetId: uuid('reference_asset_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  variantCount: integer('variant_count').notNull().default(1),
  costCents: integer('cost_cents').notNull().default(0),
  chargedCents: integer('charged_cents').notNull().default(0),
  refundedCents: integer('refunded_cents').notNull().default(0),
  status: text('status').$type<'pending' | 'succeeded' | 'failed' | 'moderated'>().notNull().default('pending'),
  error: text('error'),
  savedAssetIds: jsonb('saved_asset_ids').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (t) => ({
  userCreatedIdx: index('ai_media_generations_user_created_idx').on(t.userId, t.createdAt),
}))

// ── Unified Creator Payouts, Ledger & Stripe Connect (LIV-31) ───────────────

/**
 * Creator/landowner payout account (shared across Ad Platform & Asset Marketplace, LIV-31).
 * Uses Stripe Connect Express so KYC and W-9/W-8 tax collection are handled directly by Stripe.
 */
export const creatorPayoutAccounts = pgTable('creator_payout_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'stripe_connect'>().notNull().default('stripe_connect'),
  stripeAccountId: text('stripe_account_id').unique(),
  country: text('country').notNull().default('US'),
  currency: text('currency').notNull().default('usd'),
  onboardingStatus: text('onboarding_status')
    .$type<'not_started' | 'pending' | 'complete' | 'restricted'>()
    .notNull()
    .default('not_started'),
  chargesEnabled: boolean('charges_enabled').notNull().default(false),
  payoutsEnabled: boolean('payouts_enabled').notNull().default(false),
  detailsSubmitted: boolean('details_submitted').notNull().default(false),
  taxFormStatus: text('tax_form_status')
    .$type<'unsubmitted' | 'pending' | 'verified'>()
    .notNull()
    .default('unsubmitted'),
  requirementsDue: jsonb('requirements_due').$type<string[]>().notNull().default([]),
  payoutHold: boolean('payout_hold').notNull().default(false),
  payoutHoldReason: text('payout_hold_reason'),
  payoutHoldSetBy: uuid('payout_hold_set_by').references(() => users.id, { onDelete: 'set null' }),
  payoutHoldSetAt: timestamp('payout_hold_set_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  onboardingIdx: index('creator_payout_accounts_status_idx').on(t.onboardingStatus, t.payoutHold),
}))

/**
 * Immutable earnings, split, payout, refund & dispute ledger (LIV-31).
 * Every transaction receives a unique receipt number (`VRV-...`) and stores the exact gross amount,
 * Virvi platform fee split, and signed creator net cents so historical balances are never retroactively altered.
 */
export const creatorLedgerEntries = pgTable('creator_ledger_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  source: text('source')
    .$type<'ad_revenue' | 'house_ad' | 'marketplace_sale' | 'city_lease' | 'payout' | 'refund' | 'dispute' | 'adjustment'>()
    .notNull(),
  referenceType: text('reference_type').notNull(),
  referenceId: text('reference_id'),
  grossCents: integer('gross_cents').notNull().default(0),
  platformFeeBps: integer('platform_fee_bps').notNull().default(1000),
  platformFeeCents: integer('platform_fee_cents').notNull().default(0),
  /** Signed delta to creator balance: positive for earnings/credits, negative for payouts/refunds/disputes. */
  netCents: integer('net_cents').notNull(),
  currency: text('currency').notNull().default('usd'),
  status: text('status')
    .$type<'pending' | 'available' | 'paid' | 'reversed'>()
    .notNull()
    .default('available'),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  receiptNumber: text('receipt_number').notNull().unique(),
  description: text('description').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userCreatedIdx: index('creator_ledger_entries_user_created_idx').on(t.userId, t.createdAt),
  userStatusIdx: index('creator_ledger_entries_user_status_idx').on(t.userId, t.status),
  refIdempotentUq: uniqueIndex('creator_ledger_entries_ref_uq').on(t.source, t.referenceType, t.referenceId),
}))

/**
 * Creator payout requests and Stripe Connect transfers (LIV-31).
 */
export const creatorPayouts = pgTable('creator_payouts', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  payoutAccountId: uuid('payout_account_id').references(() => creatorPayoutAccounts.id, { onDelete: 'set null' }),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency').notNull().default('usd'),
  status: text('status')
    .$type<'requested' | 'processing' | 'paid' | 'failed' | 'cancelled'>()
    .notNull()
    .default('requested'),
  stripeTransferId: text('stripe_transfer_id').unique(),
  failureReason: text('failure_reason'),
  receiptNumber: text('receipt_number').notNull().unique(),
  ledgerEntryId: uuid('ledger_entry_id').references(() => creatorLedgerEntries.id, { onDelete: 'set null' }),
  processedBy: uuid('processed_by').references(() => users.id, { onDelete: 'set null' }),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userCreatedIdx: index('creator_payouts_user_created_idx').on(t.userId, t.createdAt),
  statusIdx: index('creator_payouts_status_idx').on(t.status, t.requestedAt),
}))

/**
 * Asset Marketplace purchases & buyer licenses (LIV-21 + LIV-31).
 * A completed purchase grants the buyer permanent access to use the paid 3D asset in their scenes
 * and credits the seller's unified creator payouts ledger (90/10 split by default).
 */
export const assetPurchases = pgTable('asset_purchases', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetItemId: uuid('asset_item_id').notNull().references(() => assetLibraryItems.id, { onDelete: 'cascade' }),
  buyerId: uuid('buyer_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sellerId: uuid('seller_id').references(() => users.id, { onDelete: 'set null' }),
  priceCents: integer('price_cents').notNull(),
  platformFeeBps: integer('platform_fee_bps').notNull().default(1000),
  platformFeeCents: integer('platform_fee_cents').notNull().default(0),
  sellerNetCents: integer('seller_net_cents').notNull().default(0),
  currency: text('currency').notNull().default('usd'),
  stripeSessionId: text('stripe_session_id').unique(),
  stripePaymentIntentId: text('stripe_payment_intent_id').unique(),
  status: text('status').$type<'pending' | 'completed' | 'refunded'>().notNull().default('pending'),
  receiptNumber: text('receipt_number').unique(),
  ledgerEntryId: uuid('ledger_entry_id').references(() => creatorLedgerEntries.id, { onDelete: 'set null' }),
  purchasedAt: timestamp('purchased_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  completedBuyerAssetUq: uniqueIndex('asset_purchases_completed_buyer_asset_uq')
    .on(t.assetItemId, t.buyerId)
    .where(sql`${t.status} = 'completed'`),
  buyerCreatedIdx: index('asset_purchases_buyer_created_idx').on(t.buyerId, t.createdAt),
  sellerCreatedIdx: index('asset_purchases_seller_created_idx').on(t.sellerId, t.createdAt),
}))

/**
 * Asset Marketplace ratings & reviews (LIV-21): one 1–5 star review per account per public asset.
 * Paid assets require a completed purchase (`verifiedPurchase = true`); creators cannot review their own models.
 */
export const assetReviews = pgTable('asset_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetItemId: uuid('asset_item_id').notNull().references(() => assetLibraryItems.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  rating: integer('rating').notNull(),
  comment: text('comment'),
  verifiedPurchase: boolean('verified_purchase').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userAssetUq: uniqueIndex('asset_reviews_user_asset_uq').on(t.assetItemId, t.userId),
  assetCreatedIdx: index('asset_reviews_asset_created_idx').on(t.assetItemId, t.createdAt),
}))

/**
 * Virvi City zoned buildings, tenant leases & non-destructive item archives (LIV-19).
 * Each building belongs to a city scene (e.g. VirviCity.dcl.eth), carries a server-enforced 3D EditArea
 * boundary and per-zone rules (such as audio disallowed in storefronts), and grants active tenants a
 * scoped `scene_roles` tenant area. When a lease ends or is released, placed items are archived for the
 * tenant rather than deleted.
 */
export const cityBuildings = pgTable('city_buildings', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  description: text('description'),
  zone: text('zone').$type<'storefront' | 'music_venue' | 'club' | 'gallery' | 'studio' | 'office'>().notNull(),
  /** Server-enforced floor footprint in scene metres: `{ minX, maxX, minZ, maxZ }`. */
  area: jsonb('area').$type<{ minX: number; maxX: number; minZ: number; maxZ: number }>().notNull(),
  /** Per-zone element rules enforced on REST & WebSocket writes. */
  zoneRules: jsonb('zone_rules')
    .$type<{ allowAudio: boolean; allowVideo: boolean; allowModels: boolean; allowImages: boolean; maxItems: number }>()
    .notNull(),
  /** Null for free community claims; otherwise USD cents per lease term ($1.00–$10,000.00). */
  monthlyPriceCents: integer('monthly_price_cents'),
  leaseTermDays: integer('lease_term_days').notNull().default(30),
  status: text('status').$type<'available' | 'leased' | 'maintenance'>().notNull().default('available'),
  isListed: boolean('is_listed').notNull().default(true),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sceneSlugUq: uniqueIndex('city_buildings_scene_slug_uq').on(t.sceneId, t.slug),
  sceneZoneIdx: index('city_buildings_scene_zone_idx').on(t.sceneId, t.zone),
  statusListedIdx: index('city_buildings_status_listed_idx').on(t.status, t.isListed),
}))

export const cityBuildingLeases = pgTable('city_building_leases', {
  id: uuid('id').primaryKey().defaultRandom(),
  buildingId: uuid('building_id').notNull().references(() => cityBuildings.id, { onDelete: 'cascade' }),
  sceneId: uuid('scene_id').notNull().references(() => scenes.id, { onDelete: 'cascade' }),
  tenantUserId: uuid('tenant_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tenantWallet: text('tenant_wallet'),
  sceneRoleId: uuid('scene_role_id').references(() => sceneRoles.id, { onDelete: 'set null' }),
  status: text('status').$type<'pending_payment' | 'active' | 'expired' | 'released' | 'cancelled'>().notNull().default('active'),
  priceCents: integer('price_cents').notNull().default(0),
  currency: text('currency').notNull().default('usd'),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  stripeSessionId: text('stripe_session_id').unique(),
  stripePaymentIntentId: text('stripe_payment_intent_id').unique(),
  renewedCount: integer('renewed_count').notNull().default(0),
  releasedAt: timestamp('released_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  activeBuildingUq: uniqueIndex('city_building_leases_active_building_uq')
    .on(t.buildingId)
    .where(sql`${t.status} = 'active'`),
  tenantIdx: index('city_building_leases_tenant_idx').on(t.tenantUserId, t.status),
  endsAtIdx: index('city_building_leases_ends_at_idx').on(t.status, t.endsAt),
}))

export const cityTenantArchives = pgTable('city_tenant_archives', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantUserId: uuid('tenant_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  leaseId: uuid('lease_id').references(() => cityBuildingLeases.id, { onDelete: 'set null' }),
  buildingId: uuid('building_id').references(() => cityBuildings.id, { onDelete: 'set null' }),
  sceneId: uuid('scene_id').references(() => scenes.id, { onDelete: 'set null' }),
  buildingName: text('building_name').notNull(),
  zone: text('zone').notNull(),
  sourceArea: jsonb('source_area').$type<{ minX: number; maxX: number; minZ: number; maxZ: number }>().notNull(),
  items: jsonb('items').$type<Array<{
    type: string
    name: string
    enabled: boolean
    customId: string | null
    customRendering: boolean
    clickEvent: unknown
    properties: unknown
    instances: Array<{
      enabled: boolean
      customId: string | null
      customRendering: boolean
      position: { x: number; y: number; z: number } | null
      rotation: { x: number; y: number; z: number } | null
      scale: { x: number; y: number; z: number } | null
      clickEvent: unknown
      withCollisions: boolean
      properties: unknown
    }>
  }>>().notNull().default(sql`'[]'::jsonb`),
  itemCount: integer('item_count').notNull().default(0),
  restoredAt: timestamp('restored_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantCreatedIdx: index('city_tenant_archives_tenant_created_idx').on(t.tenantUserId, t.createdAt),
}))

// ── Decentraland Item Holders Lookup (LIV-324 / LIV-326) ─────────────────────

export const dclItemHolderSyncs = pgTable('dcl_item_holder_syncs', {
  id: uuid('id').primaryKey().defaultRandom(),
  network: text('network').notNull().default('MATIC'),
  contractAddress: text('contract_address').notNull(),
  itemId: text('item_id').notNull(),
  collectionName: text('collection_name'),
  itemName: text('item_name'),
  category: text('category'),
  rarity: text('rarity'),
  thumbnail: text('thumbnail'),
  creator: text('creator'),
  managers: jsonb('managers').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  maxSupply: integer('max_supply'),
  totalMinted: integer('total_minted').notNull().default(0),
  burnedCount: integer('burned_count').notNull().default(0),
  status: text('status').notNull().default('idle'),
  profilesUnavailable: boolean('profiles_unavailable').notNull().default(false),
  salesUnavailable: boolean('sales_unavailable').notNull().default(false),
  lastIssuedId: integer('last_issued_id').notNull().default(0),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  lastRefreshRequestedAt: timestamp('last_refresh_requested_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  itemUq: uniqueIndex('dcl_item_holder_syncs_item_uq').on(t.network, t.contractAddress, t.itemId),
  creatorIdx: index('dcl_item_holder_syncs_creator_idx').on(t.creator),
}))

export const dclItemTokens = pgTable('dcl_item_tokens', {
  syncId: uuid('sync_id').notNull().references(() => dclItemHolderSyncs.id, { onDelete: 'cascade' }),
  /** 256-bit ERC721 tokenId (or `<tokenId>:<owner>` for ERC-1155) stored as exact text. */
  tokenId: text('token_id').notNull(),
  issuedId: integer('issued_id').notNull(),
  /** Number of copies represented by this row (always 1 for ERC-721 / DCL v2; exact balance for ERC-1155). */
  quantity: integer('quantity').notNull().default(1),
  currentOwner: text('current_owner').notNull(),
  isBurned: boolean('is_burned').notNull().default(false),
  mintedAt: timestamp('minted_at', { withTimezone: true }),
  transferredAt: timestamp('transferred_at', { withTimezone: true }),
  soldAt: timestamp('sold_at', { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ columns: [t.syncId, t.tokenId] }),
  ownerIdx: index('dcl_item_tokens_sync_owner_idx').on(t.syncId, t.currentOwner),
  issuedIdx: index('dcl_item_tokens_sync_issued_idx').on(t.syncId, t.issuedId),
}))

export const dclItemEvents = pgTable('dcl_item_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  syncId: uuid('sync_id').notNull().references(() => dclItemHolderSyncs.id, { onDelete: 'cascade' }),
  /** Deterministic key per sync (`mint:<tokenId>` or `sale:<saleId>`) for idempotent upserts. */
  eventKey: text('event_key').notNull(),
  tokenId: text('token_id').notNull(),
  issuedId: integer('issued_id').notNull(),
  /** 'primary_sale' | 'creator_mint' | 'airdrop_mint' | 'secondary_sale' */
  eventType: text('event_type').notNull(),
  buyerOrRecipient: text('buyer_or_recipient').notNull(),
  sellerOrMinter: text('seller_or_minter'),
  /** Exact wei MANA decimal string; null for free mints. */
  priceWeiMana: text('price_wei_mana'),
  txHash: text('tx_hash'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  /** 'marketplace_api' | 'subgraph' */
  source: text('source').notNull(),
}, (t) => ({
  eventUq: uniqueIndex('dcl_item_events_sync_key_uq').on(t.syncId, t.eventKey),
  chronologicalIdx: index('dcl_item_events_sync_occurred_idx').on(t.syncId, t.occurredAt, t.issuedId),
  buyerIdx: index('dcl_item_events_sync_buyer_idx').on(t.syncId, t.buyerOrRecipient),
}))

export const dclProfileCache = pgTable('dcl_profile_cache', {
  wallet: text('wallet').primaryKey(),
  dclName: text('dcl_name'),
  hasClaimedName: boolean('has_claimed_name').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Point-in-time snapshots of filtered Decentraland Item Holders / Buyers lists (LIV-332).
 * Used both as immutable Giveaway/Reward allowlists and for opt-in shareable eligibility pages.
 */
export const dclItemHolderSnapshots = pgTable('dcl_item_holder_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  creatorUserId: uuid('creator_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** High-entropy URL-safe slug for `/holders/:slug` (only accessible when `isPublic = true` and `revokedAt IS NULL`). */
  slug: text('slug').notNull().unique(),
  title: text('title').notNull(),
  network: text('network').notNull().default('MATIC'),
  contractAddress: text('contract_address').notNull(),
  itemId: text('item_id').notNull(),
  itemName: text('item_name'),
  collectionName: text('collection_name'),
  thumbnail: text('thumbnail'),
  /** 'holders' | 'history' */
  view: text('view').notNull(),
  filterSummary: jsonb('filter_summary').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  walletCount: integer('wallet_count').notNull().default(0),
  /** Off by default; creator toggles shareable eligibility page on/off at any time. */
  isPublic: boolean('is_public').notNull().default(false),
  /** 'checker' (privacy-preserving wallet lookup only) | 'list' (opt-in public qualifying table, no prices). */
  publicMode: text('public_mode').$type<'checker' | 'list'>().notNull().default('checker'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  creatorItemIdx: index('dcl_item_holder_snapshots_creator_item_idx').on(t.creatorUserId, t.contractAddress, t.itemId),
}))

export const dclItemHolderSnapshotEntries = pgTable('dcl_item_holder_snapshot_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  snapshotId: uuid('snapshot_id').notNull().references(() => dclItemHolderSnapshots.id, { onDelete: 'cascade' }),
  wallet: text('wallet').notNull(),
  rank: integer('rank'),
  quantity: integer('quantity'),
  dclName: text('dcl_name'),
  hasClaimedName: boolean('has_claimed_name').notNull().default(false),
  proofHandle: text('proof_handle'),
  stillHolding: boolean('still_holding'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }),
}, (t) => ({
  snapshotWalletUq: uniqueIndex('dcl_item_holder_snapshot_entries_uq').on(t.snapshotId, t.wallet),
  snapshotRankIdx: index('dcl_item_holder_snapshot_entries_rank_idx').on(t.snapshotId, t.rank),
}))

/**
 * Operator Continuity Check-in ("dead man's switch").
 * Single-row table (`id = 'singleton'`) tracking the last fresh admin sign-in or explicit
 * admin check-in, weekly reminder cadence, and 30-day public continuity warning state.
 */
export const operatorContinuityState = pgTable('operator_continuity_state', {
  id: text('id').primaryKey(),
  enabled: boolean('enabled').notNull().default(true),
  lastCheckInAt: timestamp('last_check_in_at', { withTimezone: true }).notNull().defaultNow(),
  lastCheckInBy: uuid('last_check_in_by').references(() => users.id, { onDelete: 'set null' }),
  lastCheckInMethod: text('last_check_in_method').notNull().default('bootstrap'),
  lastCheckInNote: text('last_check_in_note'),
  reminderDays: integer('reminder_days').notNull().default(7),
  warningDays: integer('warning_days').notNull().default(30),
  lastAdminReminderAt: timestamp('last_admin_reminder_at', { withTimezone: true }),
  reminderCount: integer('reminder_count').notNull().default(0),
  warningTriggeredAt: timestamp('warning_triggered_at', { withTimezone: true }),
  userWarningEmailsSentAt: timestamp('user_warning_emails_sent_at', { withTimezone: true }),
  discordAlertSentAt: timestamp('discord_alert_sent_at', { withTimezone: true }),
  hudAlertSentAt: timestamp('hud_alert_sent_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Separate from location_setups, which is also returned by the SDK and dashboard.
// Only encrypted, short-lived grants and public deployment IDs are kept here.
export const worldCastRelays = pgTable('world_cast_relays', {
  setupId: uuid('setup_id').primaryKey().references(() => locationSetups.id, { onDelete: 'cascade' }),
  generation: uuid('generation').notNull().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  wallet: text('wallet').notNull(),
  grants: jsonb('grants').$type<Record<string, { entity: string; expiresAt: number; box: string }>>().notNull().default({}),
  state: text('state').notNull().default('pairing'),
  parts: jsonb('parts').$type<Record<string, string>>().notNull().default({}),
  lease: uuid('lease'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  bookingId: uuid('booking_id'),
  waitClear: boolean('wait_clear').notNull().default(false),
})

// ── Virvi Proof End-to-End Encrypted Chat (LIV-358) ────────────────────────
// Zero-knowledge storage: the server stores only public signed prekey bundles,
// opaque client-encrypted key vaults, and opaque Double Ratchet message envelopes.
// Plaintext message bodies and private ratchet/KEM keys NEVER touch the database.

export type ProofChatContactPolicy = 'requests' | 'anyone' | 'attested_only'

export const proofChatSettings = pgTable('proof_chat_settings', {
  identityId: uuid('identity_id').primaryKey().references(() => identities.id, { onDelete: 'cascade' }),
  contactPolicy: text('contact_policy').$type<ProofChatContactPolicy>().notNull().default('requests'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const proofChatDevices = pgTable('proof_chat_devices', {
  id: uuid('id').primaryKey(),
  identityId: uuid('identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  x25519IdentityKey: text('x25519_identity_key').notNull(),
  x25519SignedPrekey: text('x25519_signed_prekey').notNull(),
  x25519SignedPrekeyId: integer('x25519_signed_prekey_id').notNull().default(1),
  mlKem768PublicKey: text('ml_kem768_public_key').notNull(),
  mlKem768PrekeyId: integer('ml_kem768_prekey_id').notNull().default(1),
  /** Canonical `ChatDevicePrekeyBundle` JSON signed by the owner's Virvi Proof key. */
  bundleJson: jsonb('bundle_json').$type<Record<string, unknown>>().notNull(),
  /** Offline-verifiable `VirviProofArtifact` whose `context.contentSha256` binds `bundleJson`. */
  bundleProofJson: jsonb('bundle_proof_json').$type<Record<string, unknown>>().notNull(),
  /** Optional opaque AES-256-GCM encrypted backup of the device's private chat keys (PRF or passphrase). */
  encryptedKeyVault: jsonb('encrypted_key_vault').$type<Record<string, unknown> | null>(),
  status: text('status').$type<'active' | 'revoked'>().notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => ({
  identityStatusIdx: index('proof_chat_devices_identity_status_idx').on(t.identityId, t.status),
}))

export const proofChatOneTimePrekeys = pgTable('proof_chat_one_time_prekeys', {
  id: uuid('id').primaryKey().defaultRandom(),
  deviceId: uuid('device_id').notNull().references(() => proofChatDevices.id, { onDelete: 'cascade' }),
  keyId: integer('key_id').notNull(),
  publicKey: text('public_key').notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  deviceKeyUq: uniqueIndex('proof_chat_otpk_device_key_uq').on(t.deviceId, t.keyId),
  deviceAvailIdx: index('proof_chat_otpk_device_avail_idx').on(t.deviceId, t.consumedAt),
}))

export type ProofChatConversationStatus = 'pending' | 'accepted' | 'declined' | 'blocked'

export const proofChatConversations = pgTable('proof_chat_conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Sorted pair (`identityAId < identityBId` lexicographically) guarantees one 1:1 thread per identity pair. */
  identityAId: uuid('identity_a_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  identityBId: uuid('identity_b_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  initiatedByIdentityId: uuid('initiated_by_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  status: text('status').$type<ProofChatConversationStatus>().notNull().default('pending'),
  blockedByIdentityId: uuid('blocked_by_identity_id').references(() => identities.id, { onDelete: 'set null' }),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pairUq: uniqueIndex('proof_chat_conversations_pair_uq').on(t.identityAId, t.identityBId),
  identityAIdx: index('proof_chat_conversations_a_idx').on(t.identityAId, t.lastMessageAt),
  identityBIdx: index('proof_chat_conversations_b_idx').on(t.identityBId, t.lastMessageAt),
}))

export type ProofChatMessageKind = 'message' | 'proof_challenge' | 'proof_response'

export const proofChatMessages = pgTable('proof_chat_messages', {
  id: uuid('id').primaryKey(),
  conversationId: uuid('conversation_id').notNull().references(() => proofChatConversations.id, { onDelete: 'cascade' }),
  senderIdentityId: uuid('sender_identity_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  senderDeviceId: uuid('sender_device_id').notNull().references(() => proofChatDevices.id, { onDelete: 'cascade' }),
  recipientDeviceId: uuid('recipient_device_id').notNull().references(() => proofChatDevices.id, { onDelete: 'cascade' }),
  messageKind: text('message_kind').$type<ProofChatMessageKind>().notNull().default('message'),
  /** Non-authoritative UI badge hint; real cryptographic verification always runs client-side on the decrypted payload. */
  hasProofSignature: boolean('has_proof_signature').notNull().default(false),
  /** Opaque Hybrid PQ PQXDH + Double Ratchet AES-256-GCM ciphertext envelope. */
  envelopeJson: jsonb('envelope_json').$type<Record<string, unknown>>().notNull(),
  /** Opaque sender-encrypted self-copy under the sender's local historyKey so sender can reload sent history. */
  senderCopyJson: jsonb('sender_copy_json').$type<Record<string, unknown>>(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  convCreatedIdx: index('proof_chat_messages_conv_created_idx').on(t.conversationId, t.createdAt),
}))
