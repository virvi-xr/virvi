import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { analyticsScenes } from '../db/schema.js'
import type { SceneRequestContext } from '../middleware/dcl-auth.js'
import { currentDeployment, getActiveSetup, releaseIfRedeployed, teamWallets, type LocationSetupRow } from '../setup/setups.js'
import { getWorldsClient, WorldsError } from '../services/dcl/worlds-client.js'
import { getDclDirectory, TtlCache, DirectoryUnavailableError } from '../analytics/dcl-directory.js'
import { isOfficialRealm, isWorldRealm } from './official-realms.js'
import { isSceneDeleted } from '../scenes/live.js'
import type { EditingOffReason } from '@virvixr/shared'

export interface SceneBinding { locationId: string | null; sceneId: string | null; worldPart?: import('@virvixr/shared').WorldPartBinding }

// A World has one linked location but several simultaneously valid scene CIDs.
// Never replace a single location's last deployment on every border crossing.
// Cache immutable CID -> base lookups, not access decisions.
const bases = new TtlCache<string>(300_000, 2048)
async function matchWorldPart(setup: LocationSetupRow, world: string, entityId: string) {
  const layout = setup.worldLayout
  if (!entityId || !layout || layout.world !== world.toLowerCase()) return
  const directory = getDclDirectory()
  const active = await directory.getWorldScene(layout.world)
  if (!active?.sceneUrns.some(urn => urn.split('?')[0] === 'urn:decentraland:entity:' + entityId)) return
  const [owner, deployers, team] = await Promise.all([
    directory.getWorldOwner(layout.world), directory.getWorldDeployers(layout.world), teamWallets(setup.virviSceneId),
  ])
  if (![owner, ...deployers].some(wallet => wallet && team.includes(wallet.toLowerCase()))) return
  const key = layout.world + '/' + entityId
  if (!bases.get(key)) {
    const content = await getWorldsClient().getWorldEntities(layout.world)
    for (const e of content) {
      const base = e.metadata.scene?.base
      if (base && e.pointers.includes(base)) bases.set(layout.world + '/' + e.id, base)
    }
  }
  const row = layout.scenes.find(p => p.base === bases.get(key)?.value)
  return row && { setupId: setup.id, id: row.id, source: layout.source }
}
const VISITOR: SceneBinding = { locationId: null, sceneId: null }

const isWorld = isWorldRealm

/** Same keys as @virvixr/shared locationKeyFor, built only from the signed context. */
export function locationKeyForContext(ctx: SceneRequestContext, wallet: string, preview: boolean): string {
  const place = isWorld(ctx) ? ctx.realm.serverName.toLowerCase() : ctx.parcel
  if (preview) return `preview:${wallet.toLowerCase()}:${place}`
  return isWorld(ctx) ? `world:${place}` : `gc:${place}`
}

/** The location a signed request is at: its key, else (Genesis City, not a preview) any parcels location covering the parcel. */
async function locationFor(ctx: SceneRequestContext, wallet: string, preview: boolean) {
  const key = locationKeyForContext(ctx, wallet, preview)
  let loc = await db.query.analyticsScenes.findFirst({ where: eq(analyticsScenes.locationKey, key) })
  if (!loc && !isWorld(ctx) && !preview) {
    loc = await db.query.analyticsScenes.findFirst({
      where: and(eq(analyticsScenes.kind, 'parcels'), sql`${analyticsScenes.parcels} @> ARRAY[${ctx.parcel}]::text[]`),
    })
  }
  return loc ?? null
}

/**
 * The Virvi scene a signed scene request may act on: the active setup at its location. Anything uncertain → visitor.
 * Outside local preview, only official Decentraland realms bind (the realm controls serverName, parcel and code),
 * and the signed scene entity must be the deployment the setup recorded (when none is recorded, the live one, if the team deployed it).
 */
export async function bindSceneRequest(ctx: SceneRequestContext, wallet: string, opts: { preview?: boolean } = {}): Promise<SceneBinding> {
  if (!opts.preview && !(await isOfficialRealm(ctx))) return VISITOR
  const loc = await locationFor(ctx, wallet, !!opts.preview)
  if (!loc) return VISITOR
  let setup = await getActiveSetup(loc.id)
  if (!setup) return { locationId: loc.id, sceneId: null }
  if (!opts.preview && setup.worldLayout && loc.kind === 'world') {
    const denied = { locationId: loc.id, sceneId: null }
    try {
      const worldPart = await matchWorldPart(setup, loc.worldName ?? '', ctx.sceneId)
      if (!worldPart || await isSceneDeleted(setup.virviSceneId)) return denied
      return { locationId: loc.id, sceneId: setup.virviSceneId, worldPart }
    } catch (err) {
      if (err instanceof DirectoryUnavailableError || err instanceof WorldsError) return denied
      throw err
    }
  }
  if (!opts.preview && setup.deploymentEntityId !== ctx.sceneId) {
    // Not the recorded deployment, or none recorded: the redeploy check records the live one when the team
    // deployed it, and releases the setup when an outsider did.
    try {
      setup = await releaseIfRedeployed(setup, loc)
    } catch (err) {
      if (err instanceof DirectoryUnavailableError) return { locationId: loc.id, sceneId: null }
      throw err
    }
    if (!setup) return { locationId: loc.id, sceneId: null }
    // Still not the recorded deployment (unchanged, unknown deployer, nothing live, or another entity than the live one) → visitor.
    if (!setup.deploymentEntityId || setup.deploymentEntityId !== ctx.sceneId) return { locationId: loc.id, sceneId: null }
  }
  // A deleted scene (LIV-83) binds nothing: a deployment left up gets no scene pass, ads or HUD
  if (await isSceneDeleted(setup.virviSceneId)) return { locationId: loc.id, sceneId: null }
  return { locationId: loc.id, sceneId: setup.virviSceneId }
}

/**
 * Why a signed request is not bound to `wantedSceneId` (the scene its HUD named), for the sign-in's `editing` answer;
 * null when nothing stands in the way. Read-only: it asks the directory what is live but records nothing, so call it
 * after `bindSceneRequest`, which has already recorded or released what it found.
 * Order: unofficial realm, no location or setup, another scene's setup, a deleted scene, then the deployment.
 */
export async function explainBinding(
  ctx: SceneRequestContext,
  wallet: string,
  wantedSceneId: string,
  opts: { preview?: boolean } = {},
): Promise<EditingOffReason | null> {
  try {
    if (!opts.preview && !(await isOfficialRealm(ctx))) return 'deployment_unrecognised'
    const loc = await locationFor(ctx, wallet, !!opts.preview)
    if (!loc) return 'not_linked'
    const setup = await getActiveSetup(loc.id)
    if (!setup) return 'not_linked'
    if (setup.virviSceneId !== wantedSceneId) return 'linked_elsewhere'
    if (await isSceneDeleted(setup.virviSceneId)) return 'scene_deleted'
    if (!opts.preview && setup.worldLayout && loc.kind === 'world') {
      return await matchWorldPart(setup, loc.worldName ?? '', ctx.sceneId) ? null : 'deployment_unrecognised'
    }
    if (!opts.preview && setup.deploymentEntityId !== ctx.sceneId) {
      // The directory decides between "not the recorded deployment" and "can't tell right now".
      await currentDeployment(loc)
      return 'deployment_unrecognised'
    }
    return null
  } catch (err) {
    if (err instanceof DirectoryUnavailableError || err instanceof WorldsError) return 'directory_down'
    throw err
  }
}
