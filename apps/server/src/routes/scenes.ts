import { checkClickEvent, checkFrame, checkKioskProperties, checkStereoMode, DEFAULT_PRIVACY_BUTTON, FRAMEABLE_TYPES, isCommunityRating, KIOSK_ITEMS_KEY, kioskSettings, normalizePrivacyButtonConfig, validatePrivacyButtonConfig } from '@virvixr/shared'
import { runWidgetRules } from '../rules/rules.js'
import { dclHudStatus, virviDeploysDcl } from '../scenes/hud-version.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq, and, or, isNull, sql, inArray } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  scenes,
  scenePresets,
  sceneElements,
  sceneElementInstances,
  sceneCollaborators,
  sceneRoles,
  users,
  organizations,
  orgMembers,
  venues,
} from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import type { AuthUser } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { recordTrialBlocked } from '../auth/trial-events.js'
import { getSceneAccess, hasScope, isFullAccess, isHostAccess, canWriteElement, diffKeys, outsideAreaReply, tenantMayChangeItem, tenantMayPlace } from '../auth/permissions.js'
import { checkTenantZoneRule } from '../city/buildings.js'
import { hasActiveVenueBookings } from '../venues/service.js'
import { config } from '../config.js'
import { publishElementChanged, publishSceneTouched, publishVenueEvent } from '../realtime/bus.js'
import { activatePreset, canManagePresets, cleanPresetName, createPreset, deletePreset, deleteRefusal, PRESET_NAME_MAX, renamePreset } from '../scenes/presets.js'
import { dispatchPlatformCallbacks } from '../integrations/platform-hooks.js'
import { serializeSingleElement } from '../services/scene-serializer.js'
import { getSubscription } from '../integrations/stripe.js'
import { liveScene } from '../scenes/live.js'
import { mayManageDeletion } from '../scenes/deleted.js'
import { authorizeVideoControl } from '../ws/scene-guard.js'
import { isAdminRequest } from '../auth/admin.js'
import { GiveawayError, linkGiveawayToScene } from '../giveaways/host.js'
import { checkParentInstance } from '../scenes/instance-parent.js'
import { boundScene, fromElement, fromInstance, fromParam, fromPreset, isScenePass } from '../auth/scene-from.js'
import { SceneGone, ThumbnailError, bodyLimitFor, removeSceneThumbnail, setSceneThumbnail } from '../scenes/thumbnail.js'
import { StoreMediaError } from '../media/store.js'
import { SCENE_THUMBNAIL_MAX_BYTES } from '@virvixr/shared'
import { commitRoomSet, deleteOrphanedRoomSets, insertRoomSet, prepareRoomSetForPlacement, RoomSetError, roomSetIdsByElement, sceneOwnedRoomSets, type PreparedRoomSet } from '../room-scan/sets.js'
import { recordSceneActivity, requestActor, type SceneActivityAction } from '../scenes/activity.js'
import { sceneHealth } from '../scenes/health.js'
import { broadcastLayoutShift, shiftSceneLayout } from '../scenes/shift-layout.js'

type ElementChange = Parameters<typeof publishElementChanged>[0]

/** Structural keys left out of platform callback payloads (as the scene room's compact payload does). */
const NON_CONFIG_KEYS = new Set(['sk', 'id', 'pk', 'instances', 'instanceIds', 'services', 'entity'])

/**
 * Push a REST element/instance write to HTTP platform callbacks (Second Life etc.) — the scene room
 * does the same for room-sent updates. Only edits to the scene's active preset are pushed.
 */
async function dispatchElementCallbacks(e: ElementChange): Promise<void> {
  const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, e.sceneId) })
  if (!scene || scene.activePresetId !== e.presetId) return
  if (e.deleted) {
    await dispatchPlatformCallbacks(e.sceneId, { action: 'config_update', elementId: e.elementId, element: e.elementType, deleted: true })
    return
  }
  const element = await db.query.sceneElements.findFirst({ where: eq(sceneElements.id, e.elementId), with: { instances: true } })
  if (!element || element.presetId !== e.presetId) return
  const compact: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(serializeSingleElement(element))) {
    if (value !== undefined && !NON_CONFIG_KEYS.has(key)) compact[key] = value
  }
  await dispatchPlatformCallbacks(e.sceneId, { ...compact, action: 'config_update', elementId: e.elementId, element: element.type })
}

/** After a REST write: broadcast to scene rooms, and push to platform callbacks (fire-and-forget, errors swallowed). */
export async function elementChanged(e: ElementChange, activity?: { user: AuthUser; action: SceneActivityAction; name: string; detail?: Record<string, unknown> }): Promise<void> {
  if (activity) await recordSceneActivity(e.sceneId, requestActor(activity.user), activity.action, { type: e.elementType, id: e.elementId, name: activity.name }, activity.detail)
  await publishElementChanged(e)
  await publishSceneTouched(e.sceneId)
  void dispatchElementCallbacks(e).catch((err) => console.error('[scenes] platform callback dispatch failed:', err))
}

interface CreateSceneBody {
  name: string
  description?: string
}

interface CreateElementBody {
  type: 'image' | 'video' | 'nft' | 'sound' | 'widget' | 'model' | 'custom' | 'ad_space' | 'claim_point'
  name: string
  enabled?: boolean
  customId?: string | null
  customRendering?: boolean
  clickEvent?: unknown
  properties?: unknown
}

interface CreateInstanceBody {
  enabled?: boolean
  customId?: string | null
  customRendering?: boolean
  position?: unknown
  rotation?: unknown
  scale?: unknown
  clickEvent?: unknown
  parentInstanceId?: string
  withCollisions?: boolean
  properties?: unknown
}

interface UpdateInstanceBody {
  enabled?: boolean
  customId?: string | null
  customRendering?: boolean
  position?: unknown
  rotation?: unknown
  scale?: unknown
  clickEvent?: unknown
  parentInstanceId?: string | null
  withCollisions?: boolean
  properties?: unknown
}

/** The 403 body when `userId` is at their plan's scene limit; null when they may create another (always null in self-hosted mode). */
export async function sceneLimitError(userId: string) {
  if (config.allFeaturesUnlocked) return null
  const sub = await getSubscription(userId)
  const limit = sub.limits.scenes
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(scenes)
    .where(and(eq(scenes.ownerId, userId), liveScene()))
  if (count < limit) return null
  return {
    error: 'scene_limit_reached' as const,
    message: `Your ${sub.tier} plan allows up to ${limit} scenes. Please upgrade to create more.`,
    currentUsage: count,
    limit,
    tier: sub.tier as string,
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Same limit as the New Scene Wizard. */
const SCENE_NAME_MAX = 120
const VALID_ELEMENT_TYPES = new Set(['image', 'video', 'nft', 'sound', 'widget', 'model', 'custom', 'ad_space', 'claim_point'])
/** What a tenant (LIV-32) may add in their area: plain media, no ad spaces, kiosks or widgets. */
const TENANT_TYPES = new Set(['model', 'image', 'video', 'sound'])

/** An item's copies, for a tenant's "every copy is inside the area" check. */
const copiesOf = (elementId: string) =>
  db.select({ position: sceneElementInstances.position, parentInstanceId: sceneElementInstances.parentInstanceId })
    .from(sceneElementInstances).where(eq(sceneElementInstances.elementId, elementId))

/** The element types a trial may make; the rest (ad spaces, widgets, NFTs, custom) need an account. */
const TRIAL_ELEMENT_TYPES = new Set(['model', 'image', 'video', 'sound'])

/**
 * Why a trial may not make or change an element like this (an `account_required` action), or null when it may.
 * Any room-set GLB counts as placing a room set: it's the same test `prepareRoomSetForPlacement` starts with.
 */
function trialElementRefusal(type: unknown, properties: unknown): 'element_type' | 'room_set' | null {
  if (typeof type !== 'string' || !TRIAL_ELEMENT_TYPES.has(type)) return 'element_type'
  const src = (properties as { modelSrc?: unknown } | null | undefined)?.modelSrc
  if (typeof src === 'string' && src.includes('/room-sets/')) return 'room_set'
  return null
}

function trialElementChangeRefusal(
  element: { type: string; properties: unknown },
  body: { type?: unknown; properties?: unknown },
): 'element_type' | 'room_set' | null {
  if (body.type !== undefined && body.type !== element.type && trialElementRefusal(body.type, null) === 'element_type') return 'element_type'
  const src = (body.properties as { modelSrc?: unknown } | null | undefined)?.modelSrc
  const before = (element.properties as { modelSrc?: unknown } | null | undefined)?.modelSrc
  if (src !== before && typeof src === 'string' && src.includes('/room-sets/')) return 'room_set'
  return null
}

function refuseTrial(request: FastifyRequest, reply: FastifyReply, action: string) {
  recordTrialBlocked(request.user.id, action)
  return reply.status(403).send({ error: 'account_required', action })
}

/**
 * A click action in the body (LIV-126), checked and tidied in place; false when the reply (400 bad_click) was sent.
 * Absent stays absent.
 */
function tidyClick(body: { clickEvent?: unknown } | null | undefined, reply: FastifyReply): boolean {
  if (!body || body.clickEvent === undefined) return true
  const c = checkClickEvent(body.clickEvent)
  if (!c.ok) {
    reply.status(400).send({ error: 'bad_click', message: c.error })
    return false
  }
  body.clickEvent = c.value
  return true
}

/**
 * The two fields scene code reads (LIV-350). `customId` is the name the code looks an item up by: text of at most 128
 * characters, stored trimmed, and empty or null clears it. `customRendering` hands the item to scene code: true or false.
 */
function tidyCode(body: { customId?: unknown; customRendering?: unknown } | null | undefined, reply: FastifyReply): boolean {
  if (!body) return true
  if (body.customRendering !== undefined && typeof body.customRendering !== 'boolean') {
    reply.status(400).send({ error: 'bad_custom_rendering', message: 'customRendering must be true or false' })
    return false
  }
  if (body.customId !== undefined && body.customId !== null) {
    const id = typeof body.customId === 'string' ? body.customId.replace(/[\u0000-\u001f\u007f]/g, '').trim() : null
    if (id === null || id.length > 128) {
      reply.status(400).send({ error: 'bad_custom_id', message: 'customId must be text of at most 128 characters' })
      return false
    }
    body.customId = id || null
  }
  return true
}

/** JSON with object keys sorted: a stored jsonb value comes back with its keys reordered. */
const canonicalJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x))

/**
 * A frame (LIV-129) being added or changed is checked and stored tidied (null removes it); one sent back as it was
 * stored (the HUD and AR apps resend every property) is left alone. Only images and video screens have one.
 */
function tidyFrame(type: unknown, before: unknown, body: { properties?: unknown } | null | undefined, reply: FastifyReply): boolean {
  const props = body?.properties
  if (!props || typeof props !== 'object' || Array.isArray(props) || !('frame' in props)) return true
  const p = props as Record<string, unknown>
  const stored = before && typeof before === 'object' ? (before as Record<string, unknown>).frame : undefined
  if (canonicalJson(p.frame) === canonicalJson(stored)) return true
  const bad = (message: string) => { reply.status(400).send({ error: 'bad_frame', message }); return false }
  if (p.frame !== null && (typeof type !== 'string' || !FRAMEABLE_TYPES.has(type))) return bad('Only images and video screens can have a frame.')
  const c = checkFrame(p.frame)
  if (!c.ok) return bad(c.error)
  if (c.value) p.frame = c.value
  else delete p.frame
  return true
}

/** Stereoscopic 3D video mode ('sbs' | 'tb'): checked and tidied; 'none'/null removes the key. Video screens only. */
function tidyStereoMode(type: unknown, before: unknown, body: { properties?: unknown } | null | undefined, reply: FastifyReply): boolean {
  const props = body?.properties
  if (!props || typeof props !== 'object' || Array.isArray(props) || !('stereoMode' in props)) return true
  const p = props as Record<string, unknown>
  const stored = before && typeof before === 'object' ? (before as Record<string, unknown>).stereoMode : undefined
  if (canonicalJson(p.stereoMode) === canonicalJson(stored)) return true
  const bad = (message: string) => { reply.status(400).send({ error: 'bad_stereo_mode', message }); return false }
  const c = checkStereoMode(p.stereoMode)
  if (!c.ok) return bad(c.error)
  if (c.value && type !== 'video') return bad('Only video screens can use a 3D video format.')
  if (c.value) p.stereoMode = c.value
  else delete p.stereoMode
  return true
}

/** Kiosk-only keys: no other element type keeps them (the server makes `giveawayItems`; see giveaways/kiosk.ts). */
const KIOSK_ONLY_KEYS = ['giveawayId', KIOSK_ITEMS_KEY] as const

const isProps = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * A giveaway kiosk's settings (`claim_point`) are checked and stored tidied. Picking a giveaway (a giveawayId that
 * isn't the one a stored kiosk already has, including on an element whose type changes to claim_point, with or
 * without properties in the body) needs a signed-in account that manages it, by the Drops routes' rules (404 for
 * anyone else's, 403 for a scene the caller can't run events in), and links the giveaway to the scene when it isn't
 * yet. Any other element type never keeps a giveawayId or kiosk items: they are taken out of what is stored.
 * `stored` is the element as it is (null on create). False when the reply (400 bad_kiosk, 403, 404, 409 or 503
 * giveaways_off) was sent.
 */
async function tidyKiosk(
  request: FastifyRequest, reply: FastifyReply, type: unknown, stored: { type: string; properties: unknown } | null, sceneId: string,
): Promise<boolean> {
  const body = (request.body ?? {}) as { properties?: unknown }
  const wasKiosk = stored?.type === 'claim_point'
  // A stored non-kiosk's properties were never checked as a kiosk's: they count as no kiosk at all
  const before = wasKiosk ? stored!.properties : null

  if (type !== 'claim_point') {
    if (isProps(body.properties)) {
      for (const k of KIOSK_ONLY_KEYS) delete body.properties[k]
    } else if (body.properties === undefined && stored && isProps(stored.properties) && KIOSK_ONLY_KEYS.some((k) => k in (stored.properties as object))) {
      const rest = { ...stored.properties }
      for (const k of KIOSK_ONLY_KEYS) delete rest[k]
      body.properties = rest
    }
    return true
  }

  let next: unknown
  if (body.properties !== undefined) {
    const c = checkKioskProperties(body.properties)
    if (!c.ok) return refuse(reply, c.error)
    // In place: the create route has already read `properties` off the body
    if (isProps(body.properties)) {
      const props = body.properties
      for (const k of Object.keys(props)) if (!(k in c.value)) delete props[k]
      Object.assign(props, c.value)
    }
    next = c.value.giveawayId
  } else if (stored && !wasKiosk) {
    // Becoming a kiosk with its old properties: they are checked and stored tidied, and their giveawayId is a pick
    const c = checkKioskProperties(stored.properties)
    if (!c.ok) return refuse(reply, c.error)
    body.properties = c.value
    next = c.value.giveawayId
  } else {
    return true
  }
  if (typeof next !== 'string' || next === kioskSettings(before).giveawayId) return true
  if (!config.giveaways.enabled) {
    reply.status(503).send({ error: 'giveaways_off', message: "Automatic giveaways aren't switched on for this server yet." })
    return false
  }
  if (request.user.kind !== 'account' || request.user.trial) {
    reply.status(403).send({ error: 'forbidden', message: "Pick the kiosk's giveaway in the Virvi dashboard." })
    return false
  }
  try {
    await linkGiveawayToScene({ userId: request.user.id, actor: actorFromClaims(request.user), admin: await isAdminRequest(request) }, next, sceneId)
  } catch (e) {
    if (!(e instanceof GiveawayError)) throw e
    reply.status(e.status).send({ ...e.details, error: e.code, message: e.message })
    return false
  }
  return true
}

function refuse(reply: FastifyReply, message: string): false {
  reply.status(400).send({ error: 'bad_kiosk', message })
  return false
}

export default async function sceneRoutes(app: FastifyInstance) {
  // All scene routes require authentication
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const accessFor = (request: { user: AuthUser }, sceneId: string) =>
    getSceneAccess(actorFromClaims(request.user), sceneId)

  // ── GET /api/scenes — list user's scenes ─────────────────────────────────

  app.get('/api/scenes', { config: { scenePass: { sceneFrom: boundScene }, trial: true } }, async (request, reply) => {
    const actor = actorFromClaims(request.user)
    // A trial sees the scenes it owns, never collaborations or roles (its access is owner-only).
    if (actor.trial && actor.userId) {
      const own = await db.query.scenes.findMany({ where: and(eq(scenes.ownerId, actor.userId), liveScene()), orderBy: (scenes, { desc }) => [desc(scenes.updatedAt)] })
      return reply.send({ scenes: own.map((s) => ({ ...s, relationship: 'owner' as const, canDelete: true })) })
    }
    if (!actor.userId || !actor.verified) return reply.send({ scenes: [] })
    const owned = await db.query.scenes.findMany({
      where: and(eq(scenes.ownerId, request.user.id), liveScene()),
      orderBy: (scenes, { desc }) => [desc(scenes.updatedAt)],
    })
    const collabs = await db.query.sceneCollaborators.findMany({
      where: eq(sceneCollaborators.userId, request.user.id),
    })
    const shared = collabs.length
      ? await db.query.scenes.findMany({
          where: and(inArray(scenes.id, collabs.map((c) => c.sceneId)), liveScene()),
          orderBy: (scenes, { desc }) => [desc(scenes.updatedAt)],
        })
      : []
    const actorWallet = actor.wallet
    const roleRows = await db
      .select({ sceneId: sceneRoles.sceneId, role: sceneRoles.role })
      .from(sceneRoles)
      .where(
        and(
          isNull(sceneRoles.revokedAt),
          actorWallet
            ? or(eq(sceneRoles.userId, actor.userId), eq(sceneRoles.walletAddress, actorWallet))
            : eq(sceneRoles.userId, actor.userId),
        ),
      )
    const rank: Record<string, number> = { owner: 4, cohost: 3, editor: 2, viewer: 1 }
    const best = new Map<string, string>()
    const consider = (sceneId: string, role: string) => {
      const cur = best.get(sceneId)
      if (!cur || rank[role] > rank[cur]) best.set(sceneId, role)
    }
    for (const c of collabs) consider(c.sceneId, c.role)
    for (const r of roleRows) consider(r.sceneId, r.role)

    const ownedIds = new Set(owned.map((s) => s.id))
    const sharedIds = new Set(shared.map((s) => s.id))
    const extraIds = roleRows.map((r) => r.sceneId).filter((id) => !ownedIds.has(id) && !sharedIds.has(id))
    const extra = extraIds.length
      ? await db.query.scenes.findMany({
          where: and(inArray(scenes.id, [...new Set(extraIds)]), liveScene()),
          orderBy: (scenes, { desc }) => [desc(scenes.updatedAt)],
        })
      : []
    // LIV-83: an owner or admin of an organization also sees its scenes, to delete them (the narrow org-admin check);
    // opening one still needs access of their own (getSceneAccess isn't widened)
    const adminOrgs = await db
      .select({ id: organizations.id, name: organizations.name })
      .from(orgMembers)
      .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
      .where(and(eq(orgMembers.userId, actor.userId), inArray(orgMembers.role, ['owner', 'admin']), isNull(organizations.deletedAt)))
    const orgName = new Map(adminOrgs.map((o) => [o.id, o.name]))
    const listed = new Set([...ownedIds, ...sharedIds, ...extra.map((s) => s.id)])
    const orgScenes = adminOrgs.length
      ? (await db.query.scenes.findMany({
          where: and(inArray(scenes.orgId, adminOrgs.map((o) => o.id)), liveScene()),
          orderBy: (scenes, { desc }) => [desc(scenes.updatedAt)],
        })).filter((s) => !listed.has(s.id))
      : []
    const canDelete = (s: { ownerId: string; orgId: string | null }) => s.ownerId === actor.userId || actor.role === 'admin' || (!!s.orgId && orgName.has(s.orgId))
    const org = (s: { orgId: string | null }) => (s.orgId && orgName.has(s.orgId) ? { orgName: orgName.get(s.orgId)! } : {})
    const list = [
      ...owned.map((s) => ({ ...s, relationship: 'owner' as const, canDelete: true, ...org(s) })),
      ...[...shared, ...extra].map((s) => ({ ...s, relationship: best.get(s.id)!, canDelete: canDelete(s), ...org(s) })),
      ...orgScenes.map((s) => ({ ...s, relationship: 'org_admin' as const, canDelete: true, ...org(s) })),
    ]
    // A scene pass sees only its own scene (the guard already required a bound sceneId); a scene-limited key, its own (LIV-170)
    const keyScenes = request.user.keyScenes
    const visible = isScenePass(request.user) ? list.filter((s) => s.id === request.user.sceneId) : keyScenes ? list.filter((s) => keyScenes.includes(s.id)) : list
    return reply.send({ scenes: visible })
  })

  // ── POST /api/scenes — create scene ──────────────────────────────────────

  app.post<{ Body: CreateSceneBody }>('/api/scenes', async (request, reply) => {
    const body = (request.body ?? {}) as Partial<CreateSceneBody>
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const description = typeof body.description === 'string' ? body.description : undefined

    if (!name || name.length > SCENE_NAME_MAX) {
      return reply.status(400).send({ error: 'name is required' })
    }

    // Enforce scene limit based on subscription tier (skip in self-hosted mode)
    const limitError = await sceneLimitError(request.user.id)
    if (limitError) return reply.status(403).send(limitError)

    const [scene] = await db
      .insert(scenes)
      .values({
        ownerId: request.user.id,
        name,
        description: description || null,
      })
      .returning()

    // Auto-create a default preset
    const [preset] = await db
      .insert(scenePresets)
      .values({
        sceneId: scene.id,
        name: 'Default',
      })
      .returning()

    // Set the active preset
    await db
      .update(scenes)
      .set({ activePresetId: preset.id })
      .where(eq(scenes.id, scene.id))

    return reply.status(201).send({
      scene: { ...scene, activePresetId: preset.id },
      preset,
    })
  })

  // ── GET /api/scenes/:sceneId — get scene with full nested data ───────────

  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId', { config: { scenePass: { sceneFrom: fromParam('sceneId'), hyperfy: true, ar: true }, trial: true } }, async (request, reply) => {
    const { sceneId } = request.params
    if (!UUID_RE.test(sceneId)) {
      return reply.status(404).send({ error: 'Scene not found' })
    }

    const scene = await db.query.scenes.findFirst({
      where: eq(scenes.id, sceneId),
      with: {
        presets: {
          with: {
            elements: {
              with: {
                instances: true,
              },
            },
          },
        },
        collaborators: true,
      },
    })

    if (!scene) {
      return reply.status(404).send({ error: 'Scene not found' })
    }

    // Check ownership or collaboration
    const access = await accessFor(request, sceneId)
    if (access.level === 'none') return reply.status(403).send({ error: 'Forbidden' })

    // Model elements carry the id of their room set (null when they're an ordinary model), looked up in one query
    const withRoomSets = async <P extends (typeof scene.presets)[number]>(presets: P[]) => {
      const modelIds = presets.flatMap((p) => p.elements.filter((e) => e.type === 'model').map((e) => e.id))
      const ids = await roomSetIdsByElement(modelIds)
      return presets.map((p) => ({
        ...p,
        elements: p.elements.map((e) => (e.type === 'model' ? { ...e, roomSetId: ids.get(e.id) ?? null } : e)),
      }))
    }

    if (access.level === 'grant') {
      // Venue crew see only what's live and their own booking's copy — never the
      // owner's other presets, other renters' bookings, or the collaborator list.
      const visible = new Set([scene.activePresetId, access.booking?.bookingPresetId].filter(Boolean))
      const { collaborators: _hidden, ...rest } = scene
      return reply.send({ scene: { ...rest, presets: await withRoomSets(scene.presets.filter((p) => visible.has(p.id))) } })
    }

    const ownerRow = await db.query.users.findFirst({ where: eq(users.id, scene.ownerId), columns: { privacyButtonDefault: true } })
    const accountPrivacyButtonDefault = ownerRow?.privacyButtonDefault
      ? normalizePrivacyButtonConfig(ownerRow.privacyButtonDefault)
      : { ...DEFAULT_PRIVACY_BUTTON }

    // `dclHud`: the Decentraland HUD release the scene runs, whether it is behind (LIV-33) and whether Virvi deploys it (LIV-13); null until a HUD has called
    return reply.send({ scene: { ...scene, accountPrivacyButtonDefault, presets: await withRoomSets(scene.presets), canDelete: await mayManageDeletion(actorFromClaims(request.user), scene), canManageVenue: isHostAccess(access), editAreas: access.level === 'tenant' ? access.areas ?? [] : null, dclHud: dclHudStatus(scene, undefined, scene.dclHudSeenAt ? await virviDeploysDcl(scene.id) : true) } })
  })

  // ── PUT /api/scenes/:sceneId — update scene ─────────────────────────────

  app.put<{ Params: { sceneId: string }; Body: Partial<CreateSceneBody> & { activePresetId?: string } }>(
    '/api/scenes/:sceneId',
    { config: { scenePass: { sceneFrom: fromParam('sceneId'), hyperfy: true, ar: 'personal' }, trial: true } },
    async (request, reply) => {
      const { sceneId } = request.params
      if (!UUID_RE.test(sceneId)) return reply.status(404).send({ error: 'Scene not found' })
      const body = (request.body ?? {}) as Partial<CreateSceneBody> & { activePresetId?: string; communityMaxRating?: unknown; privacyButton?: unknown }
      const { name, description, activePresetId } = body
      const communityMaxRating = body.communityMaxRating
      const privacyButton = body.privacyButton

      const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
      if (!scene) return reply.status(404).send({ error: 'Scene not found' })
      if (!hasScope(await accessFor(request, sceneId), 'scene.edit')) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      const updates: Record<string, unknown> = { updatedAt: new Date() }
      if (name !== undefined) {
        const trimmed = typeof name === 'string' ? name.trim() : ''
        if (!trimmed || trimmed.length > SCENE_NAME_MAX) {
          return reply.status(400).send({ error: 'bad_name', message: `A scene name is required (up to ${SCENE_NAME_MAX} characters)` })
        }
        updates.name = trimmed
      }
      if (description !== undefined) updates.description = description
      // LIV-163: the highest community stream rating this scene's screens may show
      if (communityMaxRating !== undefined) {
        if (!isCommunityRating(communityMaxRating)) return reply.status(400).send({ error: 'bad_rating', message: 'Choose Everyone, Teen or Mature.' })
        updates.communityMaxRating = communityMaxRating
      }
      // Per-scene override for the in-scene Privacy button (null inherits the owner's account default)
      if (privacyButton !== undefined) {
        if (privacyButton === null) {
          updates.privacyButton = null
        } else {
          const valid = validatePrivacyButtonConfig(privacyButton)
          if (!valid) {
            return reply.status(400).send({
              error: 'bad_privacy_button',
              message: 'Invalid Privacy button configuration. Check visibility, position, unit (px or %), and offset limits.',
            })
          }
          updates.privacyButton = valid
        }
      }
      if (activePresetId !== undefined) {
        // The live preset must be one of this scene's own (rooms and setup load it by id).
        if (activePresetId !== null) {
          const ok =
            typeof activePresetId === 'string' &&
            UUID_RE.test(activePresetId) &&
            (await db.query.scenePresets.findFirst({ where: and(eq(scenePresets.id, activePresetId), eq(scenePresets.sceneId, sceneId)), columns: { id: true } }))
          if (!ok) return reply.status(400).send({ error: 'Preset does not belong to this scene' })
        }
        updates.activePresetId = activePresetId
      }

      const [updated] = await db.update(scenes).set(updates).where(eq(scenes.id, sceneId)).returning()
      const changed = (['name', 'description'] as const).filter((k) => k in updates && updates[k] !== scene[k])
      if (changed.length) await recordSceneActivity(sceneId, requestActor(request.user), 'scene.updated', { type: 'scene', id: sceneId, name: updated.name }, { changed, ...(changed.includes('name') ? { from: scene.name } : {}) })
      if (activePresetId && activePresetId !== scene.activePresetId) {
        const live = await db.query.scenePresets.findFirst({ where: eq(scenePresets.id, activePresetId), columns: { name: true } })
        await recordSceneActivity(sceneId, requestActor(request.user), 'preset.activated', { type: 'preset', id: activePresetId, name: live?.name ?? null })
      }
      if (activePresetId) await publishVenueEvent({ type: 'preset_changed', sceneId, presetId: activePresetId }).catch((err) => console.error('[scenes] preset_changed publish failed:', err))
      else if (activePresetId !== undefined) await publishSceneTouched(sceneId)
      // A new rating limit changes what fallback screens may play: the live preset goes out again
      if ('communityMaxRating' in updates && updates.communityMaxRating !== scene.communityMaxRating && !activePresetId && updated.activePresetId) {
        await publishVenueEvent({ type: 'preset_changed', sceneId, presetId: updated.activePresetId }).catch((err) => console.error('[scenes] preset_changed publish failed:', err))
      }
      return reply.send({ scene: updated })
    },
  )

  // ── PUT/DELETE /api/scenes/:sceneId/thumbnail — the scene's thumbnail (LIV-88) ──
  // Hosts, co-hosts and editors (scene.edit). The body is { fileData: base64 } of the cropped 16:9 image.

  // The body limit is a 2 MB image as base64 plus the JSON around it: Fastify answers 413 before buffering more
  app.put<{ Params: { sceneId: string }; Body: { fileData?: unknown } }>(
    '/api/scenes/:sceneId/thumbnail',
    { bodyLimit: bodyLimitFor(SCENE_THUMBNAIL_MAX_BYTES), config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (request, reply) => {
    const { sceneId } = request.params
    if (!UUID_RE.test(sceneId) || !(await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { id: true } }))) {
      return reply.status(404).send({ error: 'Scene not found' })
    }
    if (!hasScope(await accessFor(request, sceneId), 'scene.edit')) return reply.status(403).send({ error: 'Forbidden' })
    const fileData = request.body?.fileData
    if (typeof fileData !== 'string' || !fileData) return reply.status(400).send({ error: 'missing_file', message: 'Choose an image to upload.' })
    try {
      const scene = await setSceneThumbnail(sceneId, Buffer.from(fileData, 'base64'))
      await recordSceneActivity(sceneId, requestActor(request.user), 'scene.thumbnail_changed', { type: 'scene', id: sceneId, name: scene.name })
      return reply.send({ scene })
    } catch (err) {
      if (err instanceof ThumbnailError) return reply.status(err.status).send({ error: err.code, message: err.message })
      if (err instanceof SceneGone) return reply.status(404).send({ error: 'Scene not found' })
      if (err instanceof StoreMediaError) return reply.status(err.status).send(err.body)
      throw err
    }
  })

  app.delete<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/thumbnail', async (request, reply) => {
    const { sceneId } = request.params
    if (!UUID_RE.test(sceneId) || !(await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { id: true } }))) {
      return reply.status(404).send({ error: 'Scene not found' })
    }
    if (!hasScope(await accessFor(request, sceneId), 'scene.edit')) return reply.status(403).send({ error: 'Forbidden' })
    const scene = await removeSceneThumbnail(sceneId)
    if (!scene) return reply.status(404).send({ error: 'Scene not found' })
    await recordSceneActivity(sceneId, requestActor(request.user), 'scene.thumbnail_changed', { type: 'scene', id: sceneId, name: scene.name }, { removed: true })
    return reply.send({ scene })
  })

  // ── GET /api/scenes/:sceneId/health — triangles, entities and size against Decentraland's limits (LIV-41) ──
  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/health', async (request, reply) => {
    const { sceneId } = request.params
    if (!UUID_RE.test(sceneId) || !(await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { id: true } }))) {
      return reply.status(404).send({ error: 'Scene not found' })
    }
    if (!hasScope(await accessFor(request, sceneId), 'scene.edit')) return reply.status(403).send({ error: 'Forbidden' })
    return reply.send(await sceneHealth(sceneId))
  })

  // DELETE /api/scenes/:sceneId (LIV-83: soft delete, restore, purge) is in routes/scene-delete.ts

  // ── Presets (LIV-84): create (blank or a copy), rename, delete, make live ──
  // Hosts, co-hosts and editors only; booking crew never manage presets (canManagePresets).

  app.post<{ Params: { sceneId: string }; Body: { name?: unknown; fromPresetId?: unknown } }>(
    '/api/scenes/:sceneId/presets',
    { config: { scenePass: { sceneFrom: fromParam('sceneId') }, trial: true } },
    async (request, reply) => {
      const { sceneId } = request.params
      if (!UUID_RE.test(sceneId)) return reply.status(404).send({ error: 'Scene not found' })
      const body = request.body ?? {}

      const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
      if (!scene) return reply.status(404).send({ error: 'Scene not found' })
      if (!canManagePresets(await accessFor(request, sceneId))) return reply.status(403).send({ error: 'Forbidden' })

      const name = cleanPresetName(body.name)
      if (!name) return reply.status(400).send({ error: 'bad_name', message: `A preset name is required (up to ${PRESET_NAME_MAX} characters)` })
      let fromPresetId: string | undefined
      if (body.fromPresetId !== undefined && body.fromPresetId !== null) {
        const from = typeof body.fromPresetId === 'string' && UUID_RE.test(body.fromPresetId)
          && (await db.query.scenePresets.findFirst({ where: and(eq(scenePresets.id, body.fromPresetId), eq(scenePresets.sceneId, sceneId)), columns: { id: true } }))
        if (!from) return reply.status(400).send({ error: 'Preset does not belong to this scene' })
        fromPresetId = from.id
      }

      const preset = await createPreset(sceneId, name, fromPresetId)
      await recordSceneActivity(sceneId, requestActor(request.user), 'preset.created', { type: 'preset', id: preset.id, name: preset.name }, fromPresetId ? { copied: true } : undefined)
      return reply.status(201).send({ preset })
    },
  )

  /** The preset and whether the caller may manage it; replies 404/403 itself and returns null then. */
  async function managedPreset(request: FastifyRequest<{ Params: { presetId: string } }>, reply: FastifyReply) {
    const { presetId } = request.params
    const preset = UUID_RE.test(presetId) ? await db.query.scenePresets.findFirst({ where: eq(scenePresets.id, presetId) }) : undefined
    if (!preset) { reply.status(404).send({ error: 'Preset not found' }); return null }
    if (!canManagePresets(await accessFor(request, preset.sceneId))) { reply.status(403).send({ error: 'Forbidden' }); return null }
    return preset
  }

  app.patch<{ Params: { presetId: string }; Body: { name?: unknown } }>(
    '/api/presets/:presetId',
    { config: { scenePass: { sceneFrom: fromPreset }, trial: true } },
    async (request, reply) => {
      const preset = await managedPreset(request, reply)
      if (!preset) return reply
      const name = cleanPresetName(request.body?.name)
      if (!name) return reply.status(400).send({ error: 'bad_name', message: `A preset name is required (up to ${PRESET_NAME_MAX} characters)` })
      const renamed = await renamePreset(preset, name)
      await recordSceneActivity(preset.sceneId, requestActor(request.user), 'preset.renamed', { type: 'preset', id: preset.id, name }, { from: preset.name })
      return reply.send({ preset: renamed })
    },
  )

  // Web only: deleting stays off the in-world HUD, so it can't happen by accident there (no scene pass).
  app.delete<{ Params: { presetId: string } }>('/api/presets/:presetId', { config: { trial: true } }, async (request, reply) => {
    const preset = await managedPreset(request, reply)
    if (!preset) return reply
    const refusal = await deleteRefusal(preset)
    if (refusal) return reply.status(409).send(refusal)
    // The cascade only unlinks the preset's room sets, so they (and their GLBs, once unused) are removed here
    const roomSetsToDelete = await sceneOwnedRoomSets({ presetId: preset.id })
    await deletePreset(preset)
    await deleteOrphanedRoomSets(roomSetsToDelete)
    await recordSceneActivity(preset.sceneId, requestActor(request.user), 'preset.deleted', { type: 'preset', id: preset.id, name: preset.name })
    return reply.status(204).send()
  })

  app.post<{ Params: { presetId: string } }>(
    '/api/presets/:presetId/activate',
    { config: { scenePass: { sceneFrom: fromPreset }, trial: true } },
    async (request, reply) => {
      const preset = await managedPreset(request, reply)
      if (!preset) return reply
      await activatePreset(preset.sceneId, preset.id)
      await recordSceneActivity(preset.sceneId, requestActor(request.user), 'preset.activated', { type: 'preset', id: preset.id, name: preset.name })
      return reply.send({ activePresetId: preset.id })
    },
  )

  // ── POST /api/presets/:presetId/elements — create element ────────────────

  app.post<{ Params: { presetId: string }; Body: CreateElementBody }>(
    '/api/presets/:presetId/elements',
    { config: { scenePass: { sceneFrom: fromPreset, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { presetId } = request.params
      if (!UUID_RE.test(presetId)) return reply.status(404).send({ error: 'Preset not found' })
      const body = (request.body ?? {}) as Partial<CreateElementBody>
      if (!tidyClick(body, reply)) return reply
      if (!tidyCode(body, reply)) return reply
      const { type, name, enabled, customId, customRendering, clickEvent, properties } = body

      if (!type || !name || typeof type !== 'string' || typeof name !== 'string') {
        return reply.status(400).send({ error: 'type and name are required' })
      }
      if (!VALID_ELEMENT_TYPES.has(type)) {
        return reply.status(400).send({ error: 'Invalid element type' })
      }

      // Verify preset exists and user has access
      const preset = await db.query.scenePresets.findFirst({
        where: eq(scenePresets.id, presetId),
        with: { scene: true },
      })
      if (!preset) return reply.status(404).send({ error: 'Preset not found' })
      const access = await accessFor(request, preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        // A tenant (LIV-32) adds plain media, then places it inside their area; Virvi City buildings add per-zone rules (LIV-19)
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        if (!TENANT_TYPES.has(type)) return reply.status(403).send({ error: 'tenant_type', message: 'In your area you can add images, videos, 3D models and sounds.' })
        const zoneCheck = await checkTenantZoneRule(preset.sceneId, type, null, access)
        if (!zoneCheck.ok) return reply.status(403).send({ error: zoneCheck.code, message: zoneCheck.message })
      }
      const trialRefusal = request.user.trial ? trialElementRefusal(type, properties) : null
      if (trialRefusal) return refuseTrial(request, reply, trialRefusal)
      if (!tidyFrame(type, null, request.body, reply)) return reply
      if (!tidyStereoMode(type, null, request.body, reply)) return reply
      if (!(await tidyKiosk(request, reply, type, null, preset.sceneId))) return reply

      // A room-set asset gets the scene's own copy of its set (generated and uploaded before the transaction)
      let prepared: PreparedRoomSet | null = null
      try {
        if (type === 'model') prepared = await prepareRoomSetForPlacement((properties as { modelSrc?: unknown } | null)?.modelSrc, preset.sceneId, request.user.id)
      } catch (err) {
        if (err instanceof RoomSetError) return reply.status(err.status).send({ error: err.code })
        throw err
      }

      const insertElement = (exec: Pick<typeof db, 'insert'>, props: unknown) =>
        exec
          .insert(sceneElements)
          .values({
            presetId,
            type,
            name,
            enabled: enabled ?? true,
            customId: customId || null,
            customRendering: customRendering ?? false,
            clickEvent: clickEvent ?? null,
            properties: props ?? null,
          })
          .returning()

      const rawProps =
        properties && typeof properties === 'object' && !Array.isArray(properties)
          ? (properties as Record<string, unknown>)
          : {}
      const normalizedProperties =
        type === 'ad_space'
          ? {
              ...rawProps,
              shape: rawProps.shape || '16:9',
              formats: rawProps.formats || 'both',
            }
          : properties

      const room = prepared
      const { element, roomSetId } = room
        ? await commitRoomSet(room, async (tx) => {
            const [el] = await insertElement(tx, { ...(normalizedProperties as Record<string, unknown>), modelSrc: room.glbUrl })
            const set = await insertRoomSet(room, { sceneElementId: el.id }, tx)
            return { element: el, roomSetId: set.id as string | null }
          })
        : { element: (await insertElement(db, normalizedProperties))[0], roomSetId: null }

      await elementChanged({
        sceneId: preset.sceneId,
        presetId,
        elementId: element.id,
        elementType: element.type,
        deleted: false,
      }, { user: request.user, action: 'element.created', name: element.name })
      return reply.status(201).send({ element: type === 'model' ? { ...element, roomSetId } : element })
    },
  )

  // ── POST /api/presets/:presetId/elements/batch — create multiple elements + instances ──

  app.post<{
    Params: { presetId: string }
    Body: { elements?: Array<Partial<CreateElementBody> & { instances?: CreateInstanceBody[] }> }
  }>(
    '/api/presets/:presetId/elements/batch',
    async (request, reply) => {
      const { presetId } = request.params
      if (!UUID_RE.test(presetId)) return reply.status(404).send({ error: 'Preset not found' })
      const items = request.body?.elements
      if (!Array.isArray(items) || items.length === 0) {
        return reply.status(400).send({ error: 'elements must be a non-empty array' })
      }
      if (items.length > 200) {
        return reply.status(400).send({ error: 'Cannot add more than 200 elements at once' })
      }

      const preset = await db.query.scenePresets.findFirst({
        where: eq(scenePresets.id, presetId),
        with: { scene: true },
      })
      if (!preset) return reply.status(404).send({ error: 'Preset not found' })
      const access = await accessFor(request, preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      for (const item of items) {
        if (!item || typeof item !== 'object') {
          return reply.status(400).send({ error: 'Each element must be an object' })
        }
        if (!tidyClick(item, reply)) return reply
        if (!tidyCode(item, reply)) return reply
        if (!item.type || !item.name || typeof item.type !== 'string' || typeof item.name !== 'string') {
          return reply.status(400).send({ error: 'Each element requires type and name' })
        }
        if (!VALID_ELEMENT_TYPES.has(item.type)) {
          return reply.status(400).send({ error: 'Invalid element type' })
        }
        if (item.type === 'claim_point') {
          return reply.status(400).send({ error: 'claim_point elements cannot be created in batch' })
        }
        if (!tidyFrame(item.type, null, item, reply)) return reply
        if (!tidyStereoMode(item.type, null, item, reply)) return reply
      }

      const created: Array<typeof sceneElements.$inferSelect & { instances: Array<typeof sceneElementInstances.$inferSelect>; roomSetId?: string | null }> = []

      for (const item of items) {
        let prepared: PreparedRoomSet | null = null
        try {
          if (item.type === 'model') {
            prepared = await prepareRoomSetForPlacement((item.properties as { modelSrc?: unknown } | null)?.modelSrc, preset.sceneId, request.user.id)
          }
        } catch (err) {
          if (err instanceof RoomSetError) return reply.status(err.status).send({ error: err.code })
          throw err
        }

        const insertAll = async (tx: Pick<typeof db, 'insert'>, props: unknown) => {
          const [element] = await tx
            .insert(sceneElements)
            .values({
              presetId,
              type: item.type!,
              name: item.name!,
              enabled: item.enabled ?? true,
              customId: item.customId || null,
              customRendering: item.customRendering ?? false,
              clickEvent: item.clickEvent ?? null,
              properties: props ?? null,
            })
            .returning()

          const instList = Array.isArray(item.instances) ? item.instances : []
          const insertedInstances: Array<typeof sceneElementInstances.$inferSelect> = []
          for (const inst of instList) {
            const [createdInst] = await tx
              .insert(sceneElementInstances)
              .values({
                elementId: element.id,
                enabled: inst.enabled ?? true,
                customId: inst.customId || null,
                customRendering: inst.customRendering ?? false,
                position: inst.position ?? null,
                rotation: inst.rotation ?? null,
                scale: inst.scale ?? null,
                clickEvent: inst.clickEvent ?? null,
                parentInstanceId: inst.parentInstanceId || null,
                withCollisions: inst.withCollisions ?? false,
                properties: inst.properties ?? null,
              })
              .returning()
            insertedInstances.push(createdInst)
          }
          return { element, instances: insertedInstances }
        }

        const rawProps =
          item.properties && typeof item.properties === 'object' && !Array.isArray(item.properties)
            ? (item.properties as Record<string, unknown>)
            : {}
        const normalizedProps =
          item.type === 'ad_space'
            ? { ...rawProps, shape: rawProps.shape || '16:9', formats: rawProps.formats || 'both' }
            : item.properties

        if (prepared) {
          const room = prepared
          const res = await commitRoomSet(room, async (tx) => {
            const { element, instances } = await insertAll(tx, { ...rawProps, modelSrc: room.glbUrl })
            const set = await insertRoomSet(room, { sceneElementId: element.id }, tx)
            return { ...element, instances, roomSetId: set.id as string | null }
          })
          created.push(res)
        } else {
          const res = await db.transaction(async (tx) => {
            const { element, instances } = await insertAll(tx, normalizedProps)
            return item.type === 'model' ? { ...element, instances, roomSetId: null } : { ...element, instances }
          })
          created.push(res)
        }
      }

      for (const element of created) {
        await elementChanged({
          sceneId: preset.sceneId,
          presetId,
          elementId: element.id,
          elementType: element.type,
          deleted: false,
        }, { user: request.user, action: 'element.created', name: element.name })
      }

      return reply.status(201).send({ elements: created })
    },
  )

  // ── PUT /api/elements/:elementId — update element ────────────────────────

  app.put<{ Params: { elementId: string }; Body: Partial<CreateElementBody> }>(
    '/api/elements/:elementId',
    { config: { scenePass: { sceneFrom: fromElement, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { elementId } = request.params
      if (!UUID_RE.test(elementId)) return reply.status(404).send({ error: 'Element not found' })
      const body = (request.body ?? {}) as Partial<CreateElementBody>
      if (body.type !== undefined && (typeof body.type !== 'string' || !VALID_ELEMENT_TYPES.has(body.type))) {
        return reply.status(400).send({ error: 'Invalid element type' })
      }
      if (!tidyClick(body, reply)) return reply
      if (!tidyCode(body, reply)) return reply

      const element = await db.query.sceneElements.findFirst({
        where: eq(sceneElements.id, elementId),
        with: { preset: { with: { scene: true } } },
      })
      if (!element) return reply.status(404).send({ error: 'Element not found' })
      const access = await accessFor(request, element.preset.sceneId)
      const propertyKeys =
        body.properties !== undefined
          ? diffKeys(element.properties as Record<string, unknown> | null, body.properties as Record<string, unknown>)
          : []
      const fieldKeys = (['type', 'name', 'enabled', 'customId', 'customRendering', 'clickEvent'] as const).filter(
        (k) => body[k] !== undefined && JSON.stringify(body[k]) !== JSON.stringify((element as any)[k]),
      )
      if (access.level === 'tenant') {
        // Only an item whose every copy is inside the area, and it stays the same kind of item
        if (fieldKeys.includes('type')) return reply.status(403).send({ error: 'Forbidden' })
        if (!tenantMayChangeItem(access, await copiesOf(elementId))) return reply.status(403).send(outsideAreaReply(access))
      } else if (!canWriteElement(access, element, { propertyKeys, fieldKeys })) {
        return reply.status(403).send({ error: 'Forbidden' })
      }
      // A trial may keep what an element already is (a locked type, a room set placed before); only a new one is refused (LIV-138)
      const trialRefusal = request.user.trial ? trialElementChangeRefusal(element, body) : null
      if (trialRefusal) return refuseTrial(request, reply, trialRefusal)
      if (!tidyFrame(body.type ?? element.type, element.properties, body, reply)) return reply
      if (!tidyStereoMode(body.type ?? element.type, element.properties, body, reply)) return reply
      if (!(await tidyKiosk(request, reply, body.type ?? element.type, element, element.preset.sceneId))) return reply

      const updates: Record<string, unknown> = { updatedAt: new Date() }
      for (const key of ['type', 'name', 'enabled', 'customId', 'customRendering', 'clickEvent', 'properties'] as const) {
        if (body[key] !== undefined) updates[key] = body[key]
      }

      const [updated] = await db
        .update(sceneElements)
        .set(updates)
        .where(eq(sceneElements.id, elementId))
        .returning()

      await elementChanged({
        sceneId: element.preset.sceneId,
        presetId: element.presetId,
        elementId,
        elementType: updated.type,
        deleted: false,
      }, { user: request.user, action: 'element.updated', name: updated.name, detail: { changed: [...fieldKeys, ...propertyKeys.map((k) => `properties.${k}`)].slice(0, 20) } })
      // A widget's new value sets off its preset's rules (LIV-196); their changes go out like this one
      if (updated.type === 'widget') {
        const prev = (element.properties as Record<string, unknown> | null)?.value
        const next = (updated.properties as Record<string, unknown> | null)?.value
        if (JSON.stringify(prev ?? null) !== JSON.stringify(next ?? null)) {
          await runWidgetRules({
            sceneId: element.preset.sceneId, presetId: element.presetId, widget: updated, prev, next, actor: requestActor(request.user),
            elementChanged: (e, name, rule) => elementChanged(e, { user: request.user, action: 'element.updated', name, detail: { rule } }),
          })
        }
      }
      return reply.send({ element: updated })
    },
  )

  // ── POST /api/elements/:elementId/live — turn a screen's live stream on or off ──

  app.post<{ Params: { elementId: string }; Body: { enabled?: unknown } }>(
    '/api/elements/:elementId/live',
    { config: { scenePass: { sceneFrom: fromElement, hyperfy: true, ar: 'personal' }, trial: true } },
    async (request, reply) => {
      const { elementId } = request.params
      if (!UUID_RE.test(elementId)) return reply.status(404).send({ error: 'Element not found' })
      const enabled = request.body?.enabled
      if (typeof enabled !== 'boolean') return reply.status(400).send({ error: 'enabled must be a boolean' })

      const element = await db.query.sceneElements.findFirst({
        where: eq(sceneElements.id, elementId),
        with: { preset: true },
      })
      if (!element) return reply.status(404).send({ error: 'Element not found' })
      // The same rules as the room's scene_video_update
      const sceneId = element.preset.sceneId
      const auth = await authorizeVideoControl(await accessFor(request, sceneId), sceneId, elementId)
      if (!auth.ok) return reply.status(auth.code === 'not_found' ? 404 : 403).send({ error: auth.code === 'not_found' ? 'Element not found' : 'Forbidden' })
      if (element.type !== 'video') return reply.status(400).send({ error: 'Only video elements have a live stream' })

      const [updated] = await db
        .update(sceneElements)
        .set({ properties: { ...((element.properties as Record<string, unknown> | null) ?? {}), enableLiveStream: enabled }, updatedAt: new Date() })
        .where(eq(sceneElements.id, elementId))
        .returning()

      // Rooms push the element's full state (enableLiveStream included) to connected clients
      await elementChanged({ sceneId, presetId: element.presetId, elementId, elementType: updated.type, deleted: false }, { user: request.user, action: enabled ? 'element.live_on' : 'element.live_off', name: updated.name })
      return reply.send({ element: updated })
    },
  )

  // ── DELETE /api/elements/:elementId — delete element (and its instances) ─

  app.delete<{ Params: { elementId: string } }>(
    '/api/elements/:elementId',
    { config: { scenePass: { sceneFrom: fromElement, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { elementId } = request.params
      if (!UUID_RE.test(elementId)) return reply.status(404).send({ error: 'Element not found' })

      const element = await db.query.sceneElements.findFirst({
        where: eq(sceneElements.id, elementId),
        with: { preset: { with: { scene: true } } },
      })
      if (!element) return reply.status(404).send({ error: 'Element not found' })
      // Deleting is structural (like instance delete and the room's delete guard): editors only, never renters.
      // A tenant (LIV-32) may delete an item whose every copy is inside their area.
      const access = await accessFor(request, element.preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        if (!tenantMayChangeItem(access, await copiesOf(elementId))) return reply.status(403).send(outsideAreaReply(access))
      }

      // LIV-291 safety check: block deleting a renter-changeable venue item while an active/upcoming booking depends on it
      const sceneVenue = await db.query.venues.findFirst({
        where: eq(venues.sceneId, element.preset.sceneId),
        columns: { id: true, rentableElementIds: true },
      })
      if (sceneVenue?.rentableElementIds.includes(elementId)) {
        if (await hasActiveVenueBookings(sceneVenue.id)) {
          return reply.status(409).send({
            error: 'element_in_use_by_booking',
            message: "This item is on the venue's renter-changeable list and can't be deleted while an active or upcoming booking depends on it.",
          })
        }
        await db
          .update(venues)
          .set({
            rentableElementIds: sceneVenue.rentableElementIds.filter((id) => id !== elementId),
            updatedAt: new Date(),
          })
          .where(eq(venues.id, sceneVenue.id))
      }

      const roomSetsToDelete = await sceneOwnedRoomSets({ elementId })
      await db.delete(sceneElements).where(eq(sceneElements.id, elementId))
      await deleteOrphanedRoomSets(roomSetsToDelete)
      await elementChanged({
        sceneId: element.preset.sceneId,
        presetId: element.presetId,
        elementId,
        elementType: element.type,
        deleted: true,
      }, { user: request.user, action: 'element.deleted', name: element.name })
      return reply.status(204).send()
    },
  )

  // ── POST /api/elements/:elementId/duplicate — duplicate element or add a cloned copy ──

  app.post<{
    Params: { elementId: string }
    Body?: {
      mode?: 'element' | 'instance'
      offset?: { x?: number; y?: number; z?: number }
      position?: { x?: number; y?: number; z?: number }
      rotation?: { x?: number; y?: number; z?: number }
      scale?: { x?: number; y?: number; z?: number }
    }
  }>(
    '/api/elements/:elementId/duplicate',
    { config: { scenePass: { sceneFrom: fromElement, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { elementId } = request.params
      if (!UUID_RE.test(elementId)) return reply.status(404).send({ error: 'Element not found' })
      const body = (request.body ?? {}) as {
        mode?: unknown
        offset?: { x?: unknown; y?: unknown; z?: unknown }
        position?: { x?: unknown; y?: unknown; z?: unknown }
        rotation?: { x?: unknown; y?: unknown; z?: unknown }
        scale?: { x?: unknown; y?: unknown; z?: unknown }
      }
      const mode = body.mode === 'instance' ? 'instance' : 'element'

      const element = await db.query.sceneElements.findFirst({
        where: eq(sceneElements.id, elementId),
        with: { preset: { with: { scene: true } }, instances: true },
      })
      if (!element) return reply.status(404).send({ error: 'Element not found' })
      if (element.type === 'claim_point') {
        return reply.status(400).send({ error: 'claim_point elements cannot be duplicated' })
      }

      const access = await accessFor(request, element.preset.sceneId)
      const ox = typeof body.offset?.x === 'number' && Number.isFinite(body.offset.x) ? body.offset.x : 1
      const oy = typeof body.offset?.y === 'number' && Number.isFinite(body.offset.y) ? body.offset.y : 0
      const oz = typeof body.offset?.z === 'number' && Number.isFinite(body.offset.z) ? body.offset.z : 0
      const shiftPos = (p: { x: number; y: number; z: number } | null | undefined) => ({
        x: Math.round(((p?.x ?? 8) + ox) * 1000) / 1000,
        y: Math.round(((p?.y ?? 1) + oy) * 1000) / 1000,
        z: Math.round(((p?.z ?? 8) + oz) * 1000) / 1000,
      })

      if (mode === 'instance') {
        const readVec3 = (v: { x?: unknown; y?: unknown; z?: unknown } | undefined) =>
          v && typeof v.x === 'number' && Number.isFinite(v.x) && typeof v.y === 'number' && Number.isFinite(v.y) && typeof v.z === 'number' && Number.isFinite(v.z)
            ? {
                x: Math.round(v.x * 1000) / 1000,
                y: Math.round(v.y * 1000) / 1000,
                z: Math.round(v.z * 1000) / 1000,
              }
            : null
        const source = element.instances[element.instances.length - 1]
        const explicitPos = readVec3(body.position)
        const nextPos = explicitPos ?? (source ? shiftPos(source.position as any) : { x: 8, y: 1, z: 8 })
        const nextRot = readVec3(body.rotation) ?? (source?.rotation ?? { x: 0, y: 0, z: 0 })
        const defaultScale = element.type === 'image' ? { x: 2, y: 2, z: 1 } : { x: 1, y: 1, z: 1 }
        const nextScale = readVec3(body.scale) ?? (source?.scale ?? defaultScale)
        const parentInstanceId = explicitPos ? null : (source?.parentInstanceId ?? null)
        if (!hasScope(access, 'scene.edit')) {
          if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
          if (!TENANT_TYPES.has(element.type)) return reply.status(403).send({ error: 'tenant_type', message: 'In your area you can add images, videos, 3D models and sounds.' })
          if (!tenantMayPlace(access, nextPos, parentInstanceId)) return reply.status(403).send(outsideAreaReply(access))
          const zoneCheck = await checkTenantZoneRule(element.preset.sceneId, element.type, nextPos, access)
          if (!zoneCheck.ok) return reply.status(403).send({ error: zoneCheck.code, message: zoneCheck.message })
        }

        const [instance] = await db
          .insert(sceneElementInstances)
          .values({
            elementId: element.id,
            enabled: source?.enabled ?? true,
            customId: null,
            customRendering: source?.customRendering ?? false,
            position: nextPos,
            rotation: nextRot,
            scale: nextScale,
            clickEvent: source?.clickEvent ?? null,
            parentInstanceId,
            withCollisions: source?.withCollisions ?? false,
            properties: source?.properties ?? null,
          })
          .returning()

        await elementChanged({
          sceneId: element.preset.sceneId,
          presetId: element.presetId,
          elementId: element.id,
          elementType: element.type,
          deleted: false,
        }, { user: request.user, action: 'instance.added', name: element.name })
        return reply.status(201).send({ instance })
      }

      // mode === 'element': create an independent copy of the element + all its instances
      const trialRefusal = request.user.trial ? trialElementRefusal(element.type, element.properties) : null
      if (trialRefusal) return refuseTrial(request, reply, trialRefusal)
      if (!hasScope(access, 'scene.edit')) {
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        if (!TENANT_TYPES.has(element.type)) return reply.status(403).send({ error: 'tenant_type', message: 'In your area you can add images, videos, 3D models and sounds.' })
        const zoneCheck = await checkTenantZoneRule(element.preset.sceneId, element.type, null, access)
        if (!zoneCheck.ok) return reply.status(403).send({ error: zoneCheck.code, message: zoneCheck.message })
        for (const src of element.instances) {
          const nextPos = shiftPos(src.position as any)
          if (!tenantMayPlace(access, nextPos, src.parentInstanceId)) return reply.status(403).send(outsideAreaReply(access))
        }
      }

      let prepared: PreparedRoomSet | null = null
      try {
        if (element.type === 'model') {
          prepared = await prepareRoomSetForPlacement((element.properties as { modelSrc?: unknown } | null)?.modelSrc, element.preset.sceneId, request.user.id)
        }
      } catch (err) {
        if (err instanceof RoomSetError) return reply.status(err.status).send({ error: err.code })
        throw err
      }

      const copyName = `${element.name} (copy)`
      const insertCopy = async (tx: Pick<typeof db, 'insert'>, props: unknown) => {
        const [createdEl] = await tx
          .insert(sceneElements)
          .values({
            presetId: element.presetId,
            type: element.type,
            name: copyName,
            enabled: element.enabled,
            customId: null,
            customRendering: element.customRendering,
            clickEvent: element.clickEvent ?? null,
            properties: props ?? null,
          })
          .returning()

        const createdInstances: Array<typeof sceneElementInstances.$inferSelect> = []
        for (const src of element.instances) {
          const [inst] = await tx
            .insert(sceneElementInstances)
            .values({
              elementId: createdEl.id,
              enabled: src.enabled,
              customId: null,
              customRendering: src.customRendering,
              position: shiftPos(src.position as any),
              rotation: src.rotation ?? { x: 0, y: 0, z: 0 },
              scale: src.scale ?? { x: 1, y: 1, z: 1 },
              clickEvent: src.clickEvent ?? null,
              parentInstanceId: src.parentInstanceId ?? null,
              withCollisions: src.withCollisions,
              properties: src.properties ?? null,
            })
            .returning()
          createdInstances.push(inst)
        }
        return { element: createdEl, instances: createdInstances }
      }

      const duplicated = prepared
        ? await commitRoomSet(prepared, async (tx) => {
            const rawProps = (element.properties && typeof element.properties === 'object' && !Array.isArray(element.properties))
              ? (element.properties as Record<string, unknown>)
              : {}
            const { element: createdEl, instances } = await insertCopy(tx, { ...rawProps, modelSrc: prepared!.glbUrl })
            const set = await insertRoomSet(prepared!, { sceneElementId: createdEl.id }, tx)
            return { ...createdEl, instances, roomSetId: set.id as string | null }
          })
        : await db.transaction(async (tx) => {
            const { element: createdEl, instances } = await insertCopy(tx, element.properties)
            return element.type === 'model' ? { ...createdEl, instances, roomSetId: null } : { ...createdEl, instances }
          })

      await elementChanged({
        sceneId: element.preset.sceneId,
        presetId: element.presetId,
        elementId: duplicated.id,
        elementType: duplicated.type,
        deleted: false,
      }, { user: request.user, action: 'element.created', name: duplicated.name })
      return reply.status(201).send({ element: duplicated })
    },
  )

  // ── POST /api/elements/:elementId/instances — create instance ────────────

  app.post<{ Params: { elementId: string }; Body: CreateInstanceBody }>(
    '/api/elements/:elementId/instances',
    { config: { scenePass: { sceneFrom: fromElement, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { elementId } = request.params
      if (!UUID_RE.test(elementId)) return reply.status(404).send({ error: 'Element not found' })
      const body = (request.body ?? {}) as CreateInstanceBody
      if (!tidyClick(body, reply)) return reply
      if (!tidyCode(body, reply)) return reply

      const element = await db.query.sceneElements.findFirst({
        where: eq(sceneElements.id, elementId),
        with: { preset: { with: { scene: true } } },
      })
      if (!element) return reply.status(404).send({ error: 'Element not found' })
      const access = await accessFor(request, element.preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        // A tenant (LIV-32) places top-level copies inside their area; Virvi City buildings enforce per-zone rules & item caps (LIV-19)
        if (!tenantMayPlace(access, body.position, body.parentInstanceId)) return reply.status(403).send(outsideAreaReply(access))
        const zoneCheck = await checkTenantZoneRule(element.preset.sceneId, element.type, body.position as any, access)
        if (!zoneCheck.ok) return reply.status(403).send({ error: zoneCheck.code, message: zoneCheck.message })
      }

      const {
        enabled,
        customId,
        customRendering,
        position,
        rotation,
        scale,
        clickEvent,
        parentInstanceId,
        withCollisions,
        properties,
      } = body
      const parent = await checkParentInstance(element.presetId, parentInstanceId)
      if (!parent.ok) return reply.status(400).send({ error: 'bad_parent', message: parent.message })

      const [instance] = await db
        .insert(sceneElementInstances)
        .values({
          elementId,
          enabled: enabled ?? true,
          customId: customId || null,
          customRendering: customRendering ?? false,
          position: position ?? null,
          rotation: rotation ?? null,
          scale: scale ?? null,
          clickEvent: clickEvent ?? null,
          parentInstanceId: parent.parentInstanceId,
          withCollisions: withCollisions ?? false,
          properties: properties ?? null,
        })
        .returning()

      await elementChanged({
        sceneId: element.preset.sceneId,
        presetId: element.presetId,
        elementId,
        elementType: element.type,
        deleted: false,
      }, { user: request.user, action: 'instance.added', name: element.name })
      return reply.status(201).send({ instance })
    },
  )

  // ── POST /api/instances/:instanceId/duplicate — duplicate one placed instance ──

  app.post<{
    Params: { instanceId: string }
    Body?: {
      position?: { x: number; y: number; z: number }
      rotation?: { x: number; y: number; z: number }
      scale?: { x: number; y: number; z: number }
      offset?: { x?: number; y?: number; z?: number }
    }
  }>(
    '/api/instances/:instanceId/duplicate',
    { config: { scenePass: { sceneFrom: fromInstance, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { instanceId } = request.params
      if (!UUID_RE.test(instanceId)) return reply.status(404).send({ error: 'Instance not found' })

      const source = await db.query.sceneElementInstances.findFirst({
        where: eq(sceneElementInstances.id, instanceId),
        with: { element: { with: { preset: { with: { scene: true } } } } },
      })
      if (!source) return reply.status(404).send({ error: 'Instance not found' })

      const body = (request.body ?? {}) as {
        position?: { x: number; y: number; z: number }
        rotation?: { x: number; y: number; z: number }
        scale?: { x: number; y: number; z: number }
        offset?: { x?: unknown; y?: unknown; z?: unknown }
      }
      const ox = typeof body.offset?.x === 'number' && Number.isFinite(body.offset.x) ? body.offset.x : 1
      const oy = typeof body.offset?.y === 'number' && Number.isFinite(body.offset.y) ? body.offset.y : 0
      const oz = typeof body.offset?.z === 'number' && Number.isFinite(body.offset.z) ? body.offset.z : 0
      const basePos = body.position ?? (source.position as { x: number; y: number; z: number } | null) ?? { x: 8, y: 1, z: 8 }
      const nextPos = {
        x: Math.round((basePos.x + ox) * 1000) / 1000,
        y: Math.round((basePos.y + oy) * 1000) / 1000,
        z: Math.round((basePos.z + oz) * 1000) / 1000,
      }

      const access = await accessFor(request, source.element.preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        if (!TENANT_TYPES.has(source.element.type)) return reply.status(403).send({ error: 'tenant_type', message: 'In your area you can add images, videos, 3D models and sounds.' })
        if (!tenantMayPlace(access, nextPos, source.parentInstanceId)) return reply.status(403).send(outsideAreaReply(access))
        const zoneCheck = await checkTenantZoneRule(source.element.preset.sceneId, source.element.type, nextPos, access)
        if (!zoneCheck.ok) return reply.status(403).send({ error: zoneCheck.code, message: zoneCheck.message })
      }

      const [instance] = await db
        .insert(sceneElementInstances)
        .values({
          elementId: source.elementId,
          enabled: source.enabled,
          customId: null,
          customRendering: source.customRendering,
          position: nextPos,
          rotation: body.rotation ?? source.rotation ?? { x: 0, y: 0, z: 0 },
          scale: body.scale ?? source.scale ?? { x: 1, y: 1, z: 1 },
          clickEvent: source.clickEvent ?? null,
          parentInstanceId: source.parentInstanceId ?? null,
          withCollisions: source.withCollisions,
          properties: source.properties ?? null,
        })
        .returning()

      await elementChanged({
        sceneId: source.element.preset.sceneId,
        presetId: source.element.presetId,
        elementId: source.elementId,
        elementType: source.element.type,
        deleted: false,
      }, { user: request.user, action: 'instance.added', name: source.element.name })
      return reply.status(201).send({ instance })
    },
  )

  // ── PUT /api/instances/:instanceId — update instance ─────────────────────

  app.put<{ Params: { instanceId: string }; Body: UpdateInstanceBody }>(
    '/api/instances/:instanceId',
    { config: { scenePass: { sceneFrom: fromInstance, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { instanceId } = request.params
      if (!UUID_RE.test(instanceId)) return reply.status(404).send({ error: 'Instance not found' })
      const body = (request.body ?? {}) as UpdateInstanceBody
      if (!tidyClick(body, reply)) return reply
      if (!tidyCode(body, reply)) return reply

      const instance = await db.query.sceneElementInstances.findFirst({
        where: eq(sceneElementInstances.id, instanceId),
        with: { element: { with: { preset: { with: { scene: true } } } } },
      })
      if (!instance) return reply.status(404).send({ error: 'Instance not found' })
      const access = await accessFor(request, instance.element.preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        // A tenant (LIV-32): a copy inside their area, staying inside it and top-level
        const stays = body.position === undefined || tenantMayPlace(access, body.position, null)
        if (!tenantMayPlace(access, instance.position, instance.parentInstanceId) || !stays || (body.parentInstanceId !== undefined && body.parentInstanceId !== null)) {
          return reply.status(403).send(outsideAreaReply(access))
        }
      }

      const updates: Record<string, unknown> = { updatedAt: new Date() }
      for (const key of [
        'enabled',
        'customId',
        'customRendering',
        'position',
        'rotation',
        'scale',
        'clickEvent',
        'withCollisions',
        'properties',
      ] as const) {
        if (body[key] !== undefined) updates[key] = body[key]
      }
      if (body.parentInstanceId !== undefined) {
        const parent = await checkParentInstance(instance.element.presetId, body.parentInstanceId, instanceId)
        if (!parent.ok) return reply.status(400).send({ error: 'bad_parent', message: parent.message })
        updates.parentInstanceId = parent.parentInstanceId
      }

      const [updated] = await db
        .update(sceneElementInstances)
        .set(updates)
        .where(eq(sceneElementInstances.id, instanceId))
        .returning()

      await elementChanged({
        sceneId: instance.element.preset.sceneId,
        presetId: instance.element.presetId,
        elementId: instance.elementId,
        elementType: instance.element.type,
        deleted: false,
      }, { user: request.user, action: 'instance.updated', name: instance.element.name })
      return reply.send({ instance: updated })
    },
  )

  // ── DELETE /api/instances/:instanceId — delete instance ──────────────────

  app.delete<{ Params: { instanceId: string } }>(
    '/api/instances/:instanceId',
    { config: { scenePass: { sceneFrom: fromInstance }, trial: true } },
    async (request, reply) => {
      const { instanceId } = request.params
      if (!UUID_RE.test(instanceId)) return reply.status(404).send({ error: 'Instance not found' })

      const instance = await db.query.sceneElementInstances.findFirst({
        where: eq(sceneElementInstances.id, instanceId),
        with: { element: { with: { preset: { with: { scene: true } } } } },
      })
      if (!instance) return reply.status(404).send({ error: 'Instance not found' })
      const access = await accessFor(request, instance.element.preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        if (!tenantMayPlace(access, instance.position, instance.parentInstanceId)) return reply.status(403).send(outsideAreaReply(access))
      }

      await db.delete(sceneElementInstances).where(eq(sceneElementInstances.id, instanceId))
      await elementChanged({
        sceneId: instance.element.preset.sceneId,
        presetId: instance.element.presetId,
        elementId: instance.elementId,
        elementType: instance.element.type,
        deleted: false,
      }, { user: request.user, action: 'instance.removed', name: instance.element.name })
      return reply.status(204).send()
    },
  )

  // ── DELETE /api/elements/:elementId/instances — delete all of an element's instances ──

  app.delete<{ Params: { elementId: string } }>(
    '/api/elements/:elementId/instances',
    { config: { scenePass: { sceneFrom: fromElement, hyperfy: true, ar: true }, trial: true } },
    async (request, reply) => {
      const { elementId } = request.params
      if (!UUID_RE.test(elementId)) return reply.status(404).send({ error: 'Element not found' })

      const element = await db.query.sceneElements.findFirst({
        where: eq(sceneElements.id, elementId),
        with: { preset: { with: { scene: true } } },
      })
      if (!element) return reply.status(404).send({ error: 'Element not found' })
      // Same rule as deleting one instance: editors and above, or a tenant when every copy is in their area (LIV-32)
      const access = await accessFor(request, element.preset.sceneId)
      if (!hasScope(access, 'scene.edit')) {
        if (access.level !== 'tenant') return reply.status(403).send({ error: 'Forbidden' })
        if (!tenantMayChangeItem(access, await copiesOf(elementId))) return reply.status(403).send(outsideAreaReply(access))
      }

      // One statement, so every instance goes or none do; the element stays
      const deleted = await db
        .delete(sceneElementInstances)
        .where(eq(sceneElementInstances.elementId, elementId))
        .returning({ id: sceneElementInstances.id })
      if (deleted.length) {
        await elementChanged({
          sceneId: element.preset.sceneId,
          presetId: element.presetId,
          elementId,
          elementType: element.type,
          deleted: false,
        }, { user: request.user, action: 'instances.cleared', name: element.name, detail: { removed: deleted.length } })
      }
      return reply.send({ deleted: deleted.length })
    },
  )

  // ── GET /api/scenes/:sceneId/collaborators — list collaborators ────────

  app.get<{ Params: { sceneId: string } }>(
    '/api/scenes/:sceneId/collaborators',
    async (request, reply) => {
      const { sceneId } = request.params
      if (!UUID_RE.test(sceneId)) return reply.status(404).send({ error: 'Scene not found' })

      const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
      if (!scene) return reply.status(404).send({ error: 'Scene not found' })

      const access = await accessFor(request, sceneId)
      const level = access.level
      if (level === 'none' || level === 'grant') {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      // Fetch collaborators with user info
      const collabs = await db
        .select({
          userId: sceneCollaborators.userId,
          role: sceneCollaborators.role,
          displayName: users.displayName,
          email: users.email,
        })
        .from(sceneCollaborators)
        .innerJoin(users, eq(sceneCollaborators.userId, users.id))
        .where(eq(sceneCollaborators.sceneId, sceneId))

      // Also include the owner
      const owner = await db.query.users.findFirst({ where: eq(users.id, scene.ownerId) })
      const collaborators = [
        ...(owner
          ? [{ userId: owner.id, role: 'owner' as const, displayName: owner.displayName, email: owner.email }]
          : []),
        ...collabs,
      ]

      // Emails only for people who manage the scene; editors/viewers see names and roles.
      if (!isFullAccess(access)) {
        return reply.send({ collaborators: collaborators.map(({ email: _email, ...rest }) => rest) })
      }
      return reply.send({ collaborators })
    },
  )

  // ── POST /api/scenes/:sceneId/collaborators — add collaborator ─────────

  app.post<{ Params: { sceneId: string }; Body: { email?: unknown; role?: unknown } }>(
    '/api/scenes/:sceneId/collaborators',
    { config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const { sceneId } = request.params
      if (!UUID_RE.test(sceneId)) return reply.status(404).send({ error: 'Scene not found' })
      const body = (request.body ?? {}) as { email?: unknown; role?: unknown }
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
      const role = body.role

      if (!email || email.length > 254 || !role) {
        return reply.status(400).send({ error: 'email and role are required' })
      }
      if (role !== 'editor' && role !== 'viewer') {
        return reply.status(400).send({ error: 'role must be editor or viewer' })
      }

      const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
      if (!scene) return reply.status(404).send({ error: 'Scene not found' })

      // Only owner can add collaborators
      if (!hasScope(await accessFor(request, sceneId), 'scene.admin')) {
        return reply.status(403).send({ error: 'Only the scene owner can add collaborators' })
      }

      // Look up user by email
      const targetUser = await db.query.users.findFirst({ where: sql`lower(trim(${users.email})) = ${String(email).trim().toLowerCase()}` })
      if (!targetUser) {
        return reply.status(404).send({ error: 'User not found with that email' })
      }
      // Only a confirmed email is trusted to be that person's (LIV-161): anyone could have typed it into a sign-up
      if (!targetUser.emailVerifiedAt) {
        return reply.status(409).send({ error: 'email_not_verified', message: "That account hasn't confirmed its email yet. Ask them to confirm it from their Settings, then add them again." })
      }

      // Cannot add the owner as a collaborator
      if (targetUser.id === scene.ownerId) {
        return reply.status(409).send({ error: 'That user is already the scene owner' })
      }

      // Check if already a collaborator
      const existing = await db.query.sceneCollaborators.findFirst({
        where: and(
          eq(sceneCollaborators.sceneId, sceneId),
          eq(sceneCollaborators.userId, targetUser.id),
        ),
      })
      if (existing) {
        return reply.status(409).send({ error: 'User is already a collaborator' })
      }

      const [collab] = await db
        .insert(sceneCollaborators)
        .values({
          sceneId,
          userId: targetUser.id,
          role: role as 'editor' | 'viewer',
        })
        .returning()
      await recordSceneActivity(sceneId, requestActor(request.user), 'collaborator.added', { type: 'user', id: targetUser.id, name: targetUser.displayName }, { role: collab.role })

      return reply.status(201).send({
        collaborator: {
          userId: targetUser.id,
          role: collab.role,
          displayName: targetUser.displayName,
          email: targetUser.email,
        },
      })
    },
  )

  // ── PUT /api/scenes/:sceneId/collaborators/:userId — update role ───────

  app.put<{ Params: { sceneId: string; userId: string }; Body: { role?: unknown } }>(
    '/api/scenes/:sceneId/collaborators/:userId',
    async (request, reply) => {
      const { sceneId, userId } = request.params
      if (!UUID_RE.test(sceneId)) return reply.status(404).send({ error: 'Scene not found' })
      const role = (request.body as { role?: unknown } | null)?.role

      if (!role || (role !== 'editor' && role !== 'viewer')) {
        return reply.status(400).send({ error: 'role must be editor or viewer' })
      }
      if (!UUID_RE.test(userId)) return reply.status(404).send({ error: 'Collaborator not found' })

      const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
      if (!scene) return reply.status(404).send({ error: 'Scene not found' })

      // Only owner can change roles
      if (!hasScope(await accessFor(request, sceneId), 'scene.admin')) {
        return reply.status(403).send({ error: 'Only the scene owner can change roles' })
      }

      const existing = await db.query.sceneCollaborators.findFirst({
        where: and(
          eq(sceneCollaborators.sceneId, sceneId),
          eq(sceneCollaborators.userId, userId),
        ),
      })
      if (!existing) {
        return reply.status(404).send({ error: 'Collaborator not found' })
      }

      const [updated] = await db
        .update(sceneCollaborators)
        .set({ role: role as 'editor' | 'viewer' })
        .where(
          and(
            eq(sceneCollaborators.sceneId, sceneId),
            eq(sceneCollaborators.userId, userId),
          ),
        )
        .returning()
      if (existing.role !== updated.role) {
        const who = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { displayName: true } })
        await recordSceneActivity(sceneId, requestActor(request.user), 'collaborator.changed', { type: 'user', id: userId, name: who?.displayName ?? null }, { role: updated.role, from: existing.role })
      }

      return reply.send({ collaborator: updated })
    },
  )

  // ── DELETE /api/scenes/:sceneId/collaborators/:userId — remove ─────────

  app.delete<{ Params: { sceneId: string; userId: string } }>(
    '/api/scenes/:sceneId/collaborators/:userId',
    async (request, reply) => {
      const { sceneId, userId } = request.params
      if (!UUID_RE.test(sceneId)) return reply.status(404).send({ error: 'Scene not found' })
      if (!UUID_RE.test(userId)) return reply.status(404).send({ error: 'Collaborator not found' })

      const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
      if (!scene) return reply.status(404).send({ error: 'Scene not found' })

      const isSelf = userId === request.user.id

      // Admins can remove anyone; collaborators can remove themselves
      if (!isSelf && !hasScope(await accessFor(request, sceneId), 'scene.admin')) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      const existing = await db.query.sceneCollaborators.findFirst({
        where: and(
          eq(sceneCollaborators.sceneId, sceneId),
          eq(sceneCollaborators.userId, userId),
        ),
      })
      if (!existing) {
        return reply.status(404).send({ error: 'Collaborator not found' })
      }

      await db
        .delete(sceneCollaborators)
        .where(
          and(
            eq(sceneCollaborators.sceneId, sceneId),
            eq(sceneCollaborators.userId, userId),
          ),
        )
      const who = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { displayName: true } })
      await recordSceneActivity(sceneId, requestActor(request.user), 'collaborator.removed', { type: 'user', id: userId, name: who?.displayName ?? null }, { role: existing.role, ...(isSelf ? { left: true } : {}) })

      return reply.status(204).send()
    },
  )

  // ── POST /api/scenes/:sceneId/shift-layout — offset all scene elements & buildings ──

  app.post<{ Params: { sceneId: string }; Body: { dx?: unknown; dz?: unknown } }>(
    '/api/scenes/:sceneId/shift-layout',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { sceneId } = request.params
      if (!UUID_RE.test(sceneId)) return reply.status(404).send({ error: 'Scene not found' })
      const access = await accessFor(request, sceneId)
      if (!isFullAccess(access)) return reply.status(403).send({ error: 'Forbidden' })
      const scene = await db.query.scenes.findFirst({ where: and(eq(scenes.id, sceneId), liveScene()), columns: { id: true, name: true } })
      if (!scene) return reply.status(404).send({ error: 'Scene not found' })

      const dx = Number(request.body?.dx ?? 0)
      const dz = Number(request.body?.dz ?? 0)
      if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.abs(dx) > 3200 || Math.abs(dz) > 3200) {
        return reply.status(400).send({ error: 'invalid_offset', message: 'Offset must be between -3200 m and 3200 m.' })
      }
      if (dx === 0 && dz === 0) {
        return reply.status(400).send({ error: 'no_change', message: 'Choose a non-zero offset to shift the build.' })
      }

      const shifted = await db.transaction((tx) => shiftSceneLayout(tx, sceneId, dx, dz))
      await broadcastLayoutShift(sceneId, shifted)
      await recordSceneActivity(sceneId, requestActor(request.user), 'scene.updated', { type: 'scene', id: sceneId, name: scene.name }, { shifted: { x: dx, z: dz } })
      return reply.send({ shifted })
    },
  )
}
