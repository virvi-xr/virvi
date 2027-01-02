/**
 * Decentraland World destination routes: the wizard, the deploy page and the in-world HUD.
 *
 * GET    /api/dcl/names                          — each verified wallet's DCL names and their Worlds
 * GET    /api/dcl/worlds/:world                  — one typed name (ENS or DCL), plus whether the caller owns it
 * POST   /api/dcl/destinations                   — connect a World to a scene (wizard plot, or adopt the live scene)
 * DELETE /api/dcl/destinations/:id               — disconnect a World from its scene (nothing changes in Decentraland)
 * GET    /api/dcl/destinations/:id               — the destination (kind, parcels, who may sign), models waiting to publish, the last deployment
 * PATCH  /api/dcl/destinations/:id               — switch deploy mode
 * PATCH  /api/dcl/destinations/:id/spawn         — save a managed World's spawn for its next deployment
 * GET    /api/dcl/destinations/:id/grant         — the owner's signed requests that let Virvi deploy
 * POST   /api/dcl/destinations/:id/grant         — forward those signatures, confirm, record the grant
 * DELETE /api/dcl/destinations/:id/grant         — the owner's signed request that removes Virvi
 * POST   /api/dcl/destinations/:id/revoke        — forward that signature, clear the grant
 * GET    /api/dcl/destinations/:id/parcel-grant  — Genesis City: whether Virvi may be made an operator, and the transactions
 * POST   /api/dcl/destinations/:id/parcel-grant/check — Genesis City: read the rights fresh; Virvi deploys once it is an operator
 * GET    /api/dcl/destinations/:id/parcel-grant/revoke — Genesis City: the transactions that remove Virvi again
 * POST   /api/dcl/destinations/:id/parcel-grant/revoke/check — Genesis City: back to browser signing once Virvi is gone
 * POST   /api/dcl/destinations/:id/deploy        — deploy now (mode A: Virvi signs; mode B: returns what to sign); { replaceLive: true } overwrites a build that changed outside Virvi
 * POST   /api/deploy/:id/signature               — mode B: the owner's signature for a prepared deploy
 * POST   /api/dcl/destinations/:id/rebase        — "Use the live version": accept the World's (or the parcels') current scene
 * GET    /api/scenes/:sceneId/dcl/destinations — the deploy page: the scene's destinations, and set-up Worlds it can adopt
 * GET    /api/scenes/:sceneId/dcl/publish-status — for the in-world HUD (scene pass)
 *
 * Genesis City parcels destinations (kind 'parcels') use the deploy, signature, rebase and status routes too, with
 * "owner" meaning a verified wallet of the caller that may deploy to every parcel; the World permission routes
 * (grant, revoke) refuse them with 409 not_a_world. Their own option is the on-chain operator grant (parcel-grant.ts):
 * the owner sends the transactions from their wallet, and Virvi only reads the result back from Decentraland. It is
 * never offered on Aetheria land, and PATCH can't switch parcels to mode 'virvi' unless Virvi already holds the rights.
 *
 * Names, the World lookup and 409 world_in_use carry `connectedScene`: the Virvi scene the World is connected to, as
 * the caller may see it (connectedSceneOf). Disconnecting (DELETE) removes only Virvi's link: what is live in the World
 * stays, and so does Virvi's deploy permission there, which only the owner's signature removes (the revoke routes,
 * before disconnecting, or the Creator Hub after). Worlds only: Genesis City parcels get 409 not_a_world.
 *
 * Open to every plan (no feature gate). "Owner" is the World's owner as the Worlds server reports it right
 * now, and it must be one of the caller's verified wallets.
 *
 * Deploy permission, confirmed in worlds-content-server (docs/openapi.yaml and src/controllers/routes.ts,
 * src/logic/permissions, src/adapters/permissions-manager.ts):
 * - `PUT /world/{name}/permissions/deployment/{address}` grants a WORLD-WIDE permission (a permission row
 *   with no parcels is world-wide) and creates the World's record if it has none.
 * - `POST /world/{name}/permissions/deployment/address/{address}/parcels` `{ parcels }` adds parcels to the
 *   address's permission, creating the row if missing; once a row has parcels it covers only those parcels.
 *   It does not create the World's record, and `world_permissions` has a foreign key to it, so on a World
 *   that has never had a scene or permission it fails without the PUT first.
 * - A second PUT does NOT reset an existing row: it is `INSERT … ON CONFLICT DO NOTHING`, so a parcel-scoped
 *   row keeps its parcels (the PUT neither widens it nor clears it), and the POST adds to them: parcels
 *   accumulate across grants.
 * - `DELETE /world/{name}/permissions/deployment/{address}` removes the address's permission, parcels included
 *   (cascade). Deleting an address that has none is not an error, but the handler 404s when the World has no
 *   record, which only exists once something (a deploy or a PUT) created it.
 * So the grant is, in order: a reset DELETE (only when Virvi is already listed, so the World's record exists
 * and old parcels are cleared), the PUT (world-wide, creates the record), the parcels POST (narrows it to the
 * destination's parcels). The owner also signs a rollback DELETE up front: if the PUT or the POST fails, Virvi may
 * be left world-wide, so the rollback is sent at once; if that fails too the owner is told plainly (grant_partial).
 * - `GET /world/{name}/permissions` lists parcel-scoped deployers in `deployment.wallets` too.
 * All three writes are strict signed fetch (current 6.x payload), checked against the World owner.
 * `x-identity-metadata` is not read by these handlers; the only check on it is that `signer` isn't
 * `decentraland-kernel-scene`, and a missing header parses as `{}`. Virvi sends `'{}'` (the Creator Hub
 * sends no metadata on these calls). The parcels POST's JSON body is not covered by the signature.
 * The Worlds server accepts a signed fetch only within 60 s of its timestamp (crypto-middleware's default), so
 * Virvi refuses anything older than 50 s rather than forwarding what Decentraland will reject.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { parseMultiSceneWorld, pinWorldScenes, type MultiSceneWorld, computePlotResize, DCL_PARCEL_M, MAX_PLOT_SIDE, parseParcel, plotParcels, validPlot, type Plot } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { currentLayout, relayRuntime, relayStatus } from '../streaming/cast-access.js'
import { analyticsScenes, dclWorldDestinations, locationSetups, worldCastRelays, sceneDeployments, sceneImports, scenes } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims, type Actor } from '../auth/actor.js'
import { getSceneAccess, hasScope, isFullAccess } from '../auth/permissions.js'
import { fromParam, isUuid } from '../auth/scene-from.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { DirectoryUnavailableError, getDclDirectory } from '../analytics/dcl-directory.js'
import { getActiveSetup, linkLocation, unlinkLocationSetup } from '../setup/setups.js'
import { config } from '../config.js'
import { builtByVirvi, editableSpawn, modelsInScene, pendingModels } from '../services/dcl/assemble.js'
import { chainSigner, signedFetchPayload, verifyChain, virviParcelSigner, virviSigner, type AuthChain } from '../services/dcl/entity.js'
import { getWorldsClient, WorldsError, type LiveEntity, type SignedRequest } from '../services/dcl/worlds-client.js'
import {
  DeployerError, prepareSignedDeploy, sameSet, sceneTriangleWarning, startVirviDeploy, submitSignedDeploy, type Destination,
} from '../services/dcl/world-deployer.js'
import { deploymentForCaller, publicDeployment } from './deploy.js'
import { ImportError } from '../services/import/scene-zip.js'
import { BLOCKING, lockLocation, sameLocation } from '../services/import/imports.js'
import { worldOf } from '../services/dcl/world-of.js'
import { mapOutOfDate } from '../services/dcl/redeploy-sweep.js'
import { DisconnectBusyError, disconnectDestination } from '../services/dcl/disconnect.js'
import { mayManageDeletion } from '../scenes/deleted.js'
import { parcelControl, readParcelRights, type ParcelControl } from '../services/dcl/parcel-control.js'
import { GRANT_COST_NOTE, grantMissing, grantTransactions, heldAsUpdateOperator, isAetheria } from '../services/dcl/parcel-grant.js'
import { CatalystError, contentServerFor } from '../services/dcl/catalyst-client.js'
import { DCL_RUNTIME_VERSION } from '../services/dcl/runtime.js'
import { recordSceneActivity, requestActor } from '../scenes/activity.js'
import { otherPlatformsOf } from '../scenes/other-platforms.js'
import { broadcastLayoutShift, shiftSceneLayout, type LayoutShiftSummary } from '../scenes/shift-layout.js'

/** Signed-fetch metadata Virvi sends on permission calls (see the header comment). */
const PERMISSION_METADATA = '{}'
/** A grant or revoke POST must come within this long of the timestamp chosen at GET: under Decentraland's 60 s. */
const SIGNED_REQUEST_MAX_AGE_MS = 50_000
/** How long Decentraland accepts a signed request after its timestamp. */
const SIGNED_REQUEST_TTL_MS = 60_000
/** Time left before a signed request with this timestamp expires (at least 1 s, so it is still tried). */
const timeLeft = (timestamp: number) => Math.max(1_000, timestamp + SIGNED_REQUEST_TTL_MS - Date.now())
/** Clock skew tolerated for a timestamp in the future. */
const FUTURE_SKEW_MS = 60_000
/** DCL names and ENS names, ASCII only. */
const WORLD_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.eth$/
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export class RouteError extends Error {
  constructor(public status: number, public code: string, public extra: Record<string, unknown> = {}) {
    super(code)
  }
}

/** Runs a route body, mapping known errors to `{ error: code }`. */
async function handle(reply: FastifyReply, fn: () => Promise<unknown>) {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof RouteError) return reply.status(err.status).send({ error: err.code, ...err.extra })
    if (err instanceof DeployerError) return reply.status(err.status).send({ error: err.code, message: err.message })
    // An imported scene's files that don't fit the World (assertImportFits)
    if (err instanceof ImportError) return reply.status(err.status).send({ error: err.code, message: err.message })
    if (err instanceof WorldsError) return reply.status(502).send({ error: 'world_unreachable' })
    if (err instanceof CatalystError) return reply.status(502).send({ error: 'catalyst_unreachable' })
    if (err instanceof DirectoryUnavailableError) return reply.status(502).send({ error: 'directory_unavailable' })
    throw err
  }
}

/** A read from the Worlds server (or the catalyst); any failure (a listed-but-unresolvable entity too) is "unreachable", never "none". */
async function read<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof WorldsError) throw new RouteError(502, 'world_unreachable')
    if (err instanceof CatalystError) throw new RouteError(502, 'catalyst_unreachable')
    throw err
  }
}

const unique = (xs: string[]) => [...new Set(xs)]

/** Parcel union of the World's live scenes, based at the first one; null when it has none. */
function footprint(entities: LiveEntity[]): { base: string; parcels: string[] } | null {
  if (!entities.length) return null
  const first = entities[0]
  return { base: first.metadata?.scene?.base ?? first.pointers[0], parcels: unique(entities.flatMap((e) => e.pointers)) }
}

/** Parcels of the live scenes that share any parcel with `parcels` (deploying there replaces them). */
function overlapping(entities: LiveEntity[], parcels: string[]): string[] {
  const mine = new Set(parcels)
  return unique(entities.filter((e) => e.pointers.some((p) => mine.has(p))).flatMap((e) => e.pointers))
}

function worldParam(raw: unknown): string {
  const world = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (world.length > 255 || !WORLD_NAME.test(world)) throw new RouteError(400, 'invalid_world')
  return world
}

/**
 * The Virvi scene a World is connected to, as `actor` may see it: its id and name only with some access to that scene
 * (otherwise just that another Virvi account uses it), and `canDisconnect` with the destination's id only with full
 * access. Null when the World isn't connected.
 */
export type ConnectedScene =
  | { sceneId: string; name: string; canDisconnect: true; destinationId: string }
  | { sceneId: string; name: string; canDisconnect: false }
  | { name: null; canDisconnect: false }

async function connectedSceneOf(actor: Actor, dest: { id: string; sceneId: string } | null | undefined): Promise<ConnectedScene | null> {
  if (!dest) return null
  const access = await getSceneAccess(actor, dest.sceneId)
  if (access.level === 'none') {
    // A deleted scene still holds its World until it's restored or purged (LIV-83): its own people see which one
    const deleted = await db.query.scenes.findFirst({ where: eq(scenes.id, dest.sceneId), columns: { name: true, deletedAt: true, ownerId: true, orgId: true, restorerIds: true } })
    if (deleted?.deletedAt && (await mayManageDeletion(actor, deleted))) {
      return { sceneId: dest.sceneId, name: `${deleted.name} (deleted)`, canDisconnect: false }
    }
    return { name: null, canDisconnect: false }
  }
  const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, dest.sceneId), columns: { name: true } })
  if (!scene) return { name: null, canDisconnect: false }
  return isFullAccess(access)
    ? { sceneId: dest.sceneId, name: scene.name, canDisconnect: true, destinationId: dest.id }
    : { sceneId: dest.sceneId, name: scene.name, canDisconnect: false }
}

/** connectedSceneOf for each World, by name. */
async function connectedScenesOf(actor: Actor, worlds: string[]): Promise<Map<string, ConnectedScene | null>> {
  const dests = worlds.length
    ? await db.query.dclWorldDestinations.findMany({ where: inArray(dclWorldDestinations.worldName, worlds), columns: { id: true, sceneId: true, worldName: true } })
    : []
  const out = new Map<string, ConnectedScene | null>()
  for (const w of worlds) out.set(w, await connectedSceneOf(actor, dests.find((d) => d.worldName === w)))
  return out
}

async function describeWorld(world: string, storage: { maxAllowedBytes: number; usedBytes: number } | null, connectedScene: ConnectedScene | null) {
  const entities = await read(() => getWorldsClient().getWorldEntities(world))
  return { world, hasScene: entities.length > 0, footprint: footprint(entities), storage, connectedScene }
}

/** The live scene a location setup is about: the one it was set up from, else the one on its base parcel, else the first. */
function setupEntity(entities: LiveEntity[], entityId: string | null, baseParcel: string | null): LiveEntity | undefined {
  return entities.find((e) => e.id === entityId) ?? entities.find((e) => !!baseParcel && e.pointers.includes(baseParcel)) ?? entities[0]
}

/**
 * Whether the World's set-up scene is one Virvi built (its own runtime), so a setup pointing at a Virvi scene is left
 * over from Virvi's deploys (a World disconnected from it), not a Creator Hub `@virvixr/dcl` scene to adopt. Null when
 * Decentraland can't say, or the World has no scene.
 */
export async function setupBuiltByVirvi(world: string, entityId: string | null, baseParcel: string | null): Promise<boolean | null> {
  let entities: LiveEntity[]
  try {
    entities = await getWorldsClient().getWorldEntities(world)
  } catch (err) {
    if (err instanceof WorldsError) return null
    throw err
  }
  const live = setupEntity(entities, entityId, baseParcel)
  return live ? builtByVirvi(live.metadata) : null
}

const GRANT_KEPT = (world: string) =>
  `Virvi can still deploy to ${world} until you remove its permission. Remove Virvi under ${world}'s permissions in the Creator Hub.`

/** The World's owner when it is one of the caller's verified wallets; 403 not_world_owner otherwise. */
export async function ownerFor(userId: string, world: string): Promise<string> {
  const [{ owner }, wallets] = await Promise.all([read(() => getWorldsClient().getDeployers(world)), verifiedWalletsOf(userId)])
  if (!owner || !wallets.includes(owner)) throw new RouteError(403, 'not_world_owner')
  return owner
}

/** Caller's verified wallet that owns or has deploy permission on a World (for self-deployed SDK linking). */
async function worldControllerFor(userId: string, world: string): Promise<string> {
  const [{ owner, deployers }, wallets] = await Promise.all([read(() => getWorldsClient().getDeployers(world)), verifiedWalletsOf(userId)])
  if (owner && wallets.includes(owner)) return owner
  const deployer = deployers.find((d) => wallets.includes(d))
  if (deployer) return deployer
  throw new RouteError(403, 'not_world_owner', {
    message: `None of your linked wallets owns or has deploy permission on ${world}.`,
  })
}

/** Scene metadata for an active location setup (without a destinationId), shaped like ConnectedScene. */
async function connectedSceneForLocation(actor: Actor, otherSceneId: string): Promise<{ connectedScene: ConnectedScene; canReplace: boolean }> {
  const access = await getSceneAccess(actor, otherSceneId)
  if (access.level === 'none') {
    const deleted = await db.query.scenes.findFirst({ where: eq(scenes.id, otherSceneId), columns: { name: true, deletedAt: true, ownerId: true, orgId: true, restorerIds: true } })
    if (deleted?.deletedAt && (await mayManageDeletion(actor, deleted))) {
      return { connectedScene: { sceneId: otherSceneId, name: `${deleted.name} (deleted)`, canDisconnect: false }, canReplace: false }
    }
    return { connectedScene: { name: null, canDisconnect: false }, canReplace: false }
  }
  const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, otherSceneId), columns: { name: true } })
  if (!scene) return { connectedScene: { name: null, canDisconnect: false }, canReplace: false }
  const full = isFullAccess(access)
  return { connectedScene: { sceneId: otherSceneId, name: scene.name, canDisconnect: false }, canReplace: full }
}

/**
 * The caller's wallet that controls the destination, kept up to date on it: a World's owner (the NAME may have moved
 * between their wallets; 403 not_world_owner), or for Genesis City parcels a verified wallet that may deploy to every
 * parcel right now (403 not_parcel_controller).
 */
async function requireOwner(userId: string, dest: Destination): Promise<string> {
  const owner = dest.kind === 'parcels' ? await parcelOwnerFor(userId, dest.parcels) : await ownerFor(userId, worldOf(dest))
  if (owner !== dest.ownerWallet || userId !== dest.ownerUserId) {
    await db.update(dclWorldDestinations).set({ ownerWallet: owner, ownerUserId: userId, updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
  }
  return owner
}

async function parcelOwnerFor(userId: string, parcels: string[]): Promise<string> {
  const { wallet } = await parcelControl(await verifiedWalletsOf(userId), parcels)
  if (!wallet) throw new RouteError(403, 'not_parcel_controller')
  return wallet
}

/**
 * For the Genesis City operator routes: the destination is parcels (409 not_parcels) and a verified wallet of the caller
 * may deploy to every parcel right now (403 not_parcel_controller); the owner fields are kept up to date as in
 * requireOwner. Returns the fresh parcel control.
 */
async function requireParcelController(userId: string, dest: Destination): Promise<ParcelControl> {
  if (dest.kind !== 'parcels') throw new RouteError(409, 'not_parcels', { message: 'Worlds use their own permission option.' })
  const control = await parcelControl(await verifiedWalletsOf(userId), dest.parcels)
  if (!control.wallet) throw new RouteError(403, 'not_parcel_controller')
  if (control.wallet !== dest.ownerWallet || userId !== dest.ownerUserId) {
    await db.update(dclWorldDestinations).set({ ownerWallet: control.wallet, ownerUserId: userId, updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
  }
  return control
}

/** Virvi's Genesis City wallet address; 503 when VIRVI_DCL_PARCEL_DEPLOY_KEY is unset. */
function virviParcelAddress(): string {
  const signer = virviParcelSigner()
  if (!signer) throw new RouteError(503, 'virvi_deploys_unavailable')
  return signer.address
}

const AETHERIA_MANAGED = 'Aetheria land is managed by Aetheria, so Virvi is never made an operator there.'
const OTHER_PERMISSION =
  "Virvi can still deploy to these parcels through a permission these transactions can't remove (an update manager or " +
  "an approval for all your land). Remove Virvi's address there in Decentraland's Builder, under your land's permissions."

/**
 * The one way a parcels destination switches to mode 'virvi' (the check route and PATCH): never on Aetheria land
 * (409 aetheria_managed, by owner or estate), and only when Virvi's Genesis City wallet holds a deploy right on every
 * parcel in `control`'s fresh read (503 when that key is unset). Returns the first parcel it lacks, or null once set.
 */
async function confirmParcelGrant(dest: Destination, control: ParcelControl): Promise<{ missing: string | null }> {
  if (isAetheria(control, await getDclDirectory().getParcelEstates(dest.parcels))) throw new RouteError(409, 'aetheria_managed', { message: AETHERIA_MANAGED })
  const missing = grantMissing(virviParcelAddress(), dest.parcels, control.rightsOf)
  if (missing) return { missing }
  await db.update(dclWorldDestinations).set({ mode: 'virvi', grantedAt: new Date(), updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
  return { missing: null }
}

/** The World permission routes are for Worlds: Genesis City parcels get 409 not_a_world. */
function requireWorld(dest: Destination): void {
  if (dest.kind !== 'world') throw new RouteError(409, 'not_a_world', { message: 'Genesis City parcels use their own operator option.' })
}

/** The destination when the caller has `need` on its scene; 404 otherwise (never says whether it exists). */
async function destinationFor(request: FastifyRequest, id: string, need: 'edit' | 'full'): Promise<Destination> {
  if (!isUuid(id)) throw new RouteError(404, 'not_found')
  const dest = await db.query.dclWorldDestinations.findFirst({ where: eq(dclWorldDestinations.id, id) })
  if (!dest) throw new RouteError(404, 'not_found')
  const access = await getSceneAccess(actorFromClaims(request.user), dest.sceneId)
  if (!(need === 'full' ? isFullAccess(access) : hasScope(access, 'scene.edit'))) throw new RouteError(404, 'not_found')
  return dest
}

/**
 * Wallets that may sign the destination's deploys: a World's owner; for Genesis City parcels, the caller's verified
 * wallets that can deploy to every parcel (any of them may sign); null when Decentraland can't say. For the page
 * only, so the rights may be cached: the signature itself is checked against a fresh read (assertSigner).
 */
async function signersOf(userId: string, dest: Destination): Promise<string[] | null> {
  if (dest.kind !== 'parcels') return [dest.ownerWallet]
  try {
    return (await parcelControl(await verifiedWalletsOf(userId), dest.parcels, undefined, { fresh: false })).wallets
  } catch (err) {
    if (err instanceof DirectoryUnavailableError) return null // can't tell right now; the rest of the page still loads
    throw err
  }
}

const reload = async (id: string) => (await db.query.dclWorldDestinations.findFirst({ where: eq(dclWorldDestinations.id, id) }))!

function virviAddress(): string {
  const signer = virviSigner()
  if (!signer) throw new RouteError(503, 'virvi_deploys_unavailable')
  return signer.address
}

type Signable = SignedRequest & { payload: string }
const signable = (r: SignedRequest): Signable => ({ ...r, payload: signedFetchPayload(r.method, r.path, r.timestamp, r.metadata) })

type GrantStep = SignedRequest & { purpose: 'reset' | 'grant' | 'scope' | 'rollback' }

/**
 * The grant (see the header): [reset DELETE when Virvi is already listed], world-wide PUT, the parcels POST
 * narrowing it to the destination's parcels plus any live scene it replaces (R3), and the rollback DELETE.
 */
async function grantRequests(dest: Destination, virvi: string, timestamp: number): Promise<GrantStep[]> {
  const [entities, { deployers }] = await Promise.all([
    read(() => getWorldsClient().getWorldEntities(worldOf(dest))),
    read(() => getWorldsClient().getDeployers(worldOf(dest))),
  ])
  const parcels = unique([...dest.parcels, ...overlapping(entities, dest.parcels)])
  const w = encodeURIComponent(worldOf(dest))
  const remove = { method: 'DELETE', path: `/world/${w}/permissions/deployment/${virvi}`, metadata: PERMISSION_METADATA, timestamp } as const
  return [
    ...(deployers.includes(virvi) ? [{ ...remove, purpose: 'reset' } as const] : []),
    { method: 'PUT', path: `/world/${w}/permissions/deployment/${virvi}`, metadata: PERMISSION_METADATA, timestamp, purpose: 'grant' },
    { method: 'POST', path: `/world/${w}/permissions/deployment/address/${virvi}/parcels`, metadata: PERMISSION_METADATA, timestamp, body: { parcels }, purpose: 'scope' },
    { ...remove, purpose: 'rollback' },
  ]
}

function revokeRequests(dest: Destination, virvi: string, timestamp: number): SignedRequest[] {
  return [{ method: 'DELETE', path: `/world/${encodeURIComponent(worldOf(dest))}/permissions/deployment/${virvi}`, metadata: PERMISSION_METADATA, timestamp }]
}

function signedTimestamp(raw: unknown): number {
  if (!Number.isInteger(raw)) throw new RouteError(400, 'invalid_timestamp')
  const ts = raw as number
  const now = Date.now()
  if (ts > now + FUTURE_SKEW_MS) throw new RouteError(400, 'invalid_timestamp')
  if (now - ts > SIGNED_REQUEST_MAX_AGE_MS) {
    throw new RouteError(400, 'expired', { message: 'The signatures took too long to reach Decentraland. Please try again and sign straight away.' })
  }
  return ts
}

/** Checks each chain against the payload the server derives for its request, with the owner as signer. */
async function verifyChains(requests: SignedRequest[], chains: unknown, owner: string): Promise<AuthChain[]> {
  if (!Array.isArray(chains) || chains.length !== requests.length || !chains.every(Array.isArray)) {
    throw new RouteError(400, 'invalid_chains')
  }
  const signed = chains as AuthChain[]
  for (const [i, req] of requests.entries()) {
    if (chainSigner(signed[i]) !== owner) throw new RouteError(403, 'not_world_owner')
    if (!(await verifyChain(signed[i], signable(req).payload, owner))) throw new RouteError(400, 'invalid_signature')
  }
  return signed
}

const refusal = (err: WorldsError) =>
  err.status === 0 ? "Decentraland didn't answer in time" : `Decentraland refused it: ${err.body.slice(0, 300) || `HTTP ${err.status}`}`

/** Verifies every chain, then forwards the requests in order. Nothing is sent unless every chain verifies. */
async function forwardSigned(requests: SignedRequest[], chains: unknown, owner: string, failCode: string) {
  const signed = await verifyChains(requests, chains, owner)
  for (const [i, req] of requests.entries()) {
    try {
      await getWorldsClient().sendSigned(req, signed[i], timeLeft(req.timestamp))
    } catch (err) {
      if (err instanceof WorldsError) throw new RouteError(502, failCode, { message: refusal(err) })
      throw err
    }
  }
}

const PARTIAL_GRANT =
  "Virvi can currently deploy anywhere in your World, not just this scene's parcels, and removing that failed. " +
  "Remove Virvi's permission from this page, or in the Creator Hub under your World's permissions."

/**
 * Sends a verified grant. If the PUT or the parcels POST fails, Virvi may hold a world-wide permission (a PUT that
 * timed out or got a 5xx may have landed), so the pre-signed rollback goes out at once; a 404 from it means there was
 * nothing to remove. If the rollback fails too, 502 grant_partial, unless the failure was the PUT with a plain 4xx
 * (nothing was granted). Each step but the rollback gets half the time the signatures have left, so a slow step
 * can't use up the rollback's. grantedAt is cleared whenever Virvi's permission was touched.
 */
async function sendGrant(dest: Destination, steps: GrantStep[], chains: AuthChain[]) {
  const send = (i: number, timeoutMs: number) => getWorldsClient().sendSigned(steps[i], chains[i], timeoutMs)
  const rollback = steps.findIndex((s) => s.purpose === 'rollback')
  let touched = false
  let reset = false
  for (const [i, step] of steps.entries()) {
    if (step.purpose === 'rollback') continue
    try {
      await send(i, Math.max(1_000, Math.floor(timeLeft(step.timestamp) / 2)))
    } catch (err) {
      if (!(err instanceof WorldsError)) throw err
      if (touched || step.purpose === 'grant') {
        await db.update(dclWorldDestinations).set({ grantedAt: null, updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
      }
      const earlier = reset ? " Virvi's earlier permission on this World was removed, so it can't deploy there until you grant it again." : ''
      if (step.purpose === 'grant' || step.purpose === 'scope') {
        // A PUT refused with a plain 4xx granted nothing; anything else may have.
        const mayHold = step.purpose === 'scope' || err.status === 0 || err.status >= 500
        try {
          await send(rollback, timeLeft(steps[rollback].timestamp))
        } catch (again) {
          if (!(again instanceof WorldsError)) throw again
          if (again.status !== 404 && mayHold) throw new RouteError(502, 'grant_partial', { message: PARTIAL_GRANT })
        }
        const undone = step.purpose === 'scope' ? " Virvi's permission was removed again, so nothing changed." : ''
        throw new RouteError(502, 'grant_rejected', { message: `${refusal(err)}.${undone}${earlier}` })
      }
      throw new RouteError(502, 'grant_rejected', { message: refusal(err) })
    }
    touched = true
    if (step.purpose === 'reset') reset = true
  }
}

interface CreateBody {
  sceneId?: unknown
  kind?: unknown
  world?: unknown
  parcels?: unknown
  base?: unknown
  mode?: unknown
  plot?: unknown
  spawn?: unknown
}

const MAX_PARCELS = MAX_PLOT_SIDE * MAX_PLOT_SIDE
const PARCEL_COORD_LIMIT = 150

/** Validates a Genesis City parcels list (1..100 unique `"x,y"` parcels within [-150, 150]) and optional base parcel. */
function parseParcelsInput(rawParcels: unknown, rawBase?: unknown): { base: string; parcels: string[] } {
  if (!Array.isArray(rawParcels) || rawParcels.length === 0 || rawParcels.length > MAX_PARCELS) {
    throw new RouteError(400, 'invalid_parcels', { message: `Choose between 1 and ${MAX_PARCELS} parcels.` })
  }
  const seen = new Set<string>()
  const parcels: string[] = []
  for (const item of rawParcels) {
    if (typeof item !== 'string') throw new RouteError(400, 'invalid_parcels', { message: 'Every parcel must be formatted as "x,y".' })
    const trimmed = item.trim()
    const pt = parseParcel(trimmed)
    if (!pt || Math.abs(pt.x) > PARCEL_COORD_LIMIT || Math.abs(pt.y) > PARCEL_COORD_LIMIT) {
      throw new RouteError(400, 'invalid_parcels', { message: `"${trimmed}" is not a valid Genesis City parcel coordinate.` })
    }
    const norm = `${pt.x},${pt.y}`
    if (!seen.has(norm)) {
      seen.add(norm)
      parcels.push(norm)
    }
  }
  let base = parcels[0]
  if (rawBase !== undefined && rawBase !== null && rawBase !== '') {
    if (typeof rawBase !== 'string') throw new RouteError(400, 'invalid_parcels', { message: 'Base parcel must be formatted as "x,y".' })
    const pt = parseParcel(rawBase.trim())
    const norm = pt ? `${pt.x},${pt.y}` : ''
    if (!norm || !seen.has(norm)) throw new RouteError(400, 'invalid_parcels', { message: 'Base parcel must be one of the selected parcels.' })
    base = norm
  }
  return { base, parcels }
}

async function overlappingParcelDest(actor: Actor, parcels: string[], excludeId?: string) {
  const overlap = sql`ARRAY[${sql.join(parcels.map((p) => sql`${p}`), sql`, `)}]::text[]`
  const other = await db.query.dclWorldDestinations.findFirst({
    where: and(
      eq(dclWorldDestinations.kind, 'parcels'),
      sql`${dclWorldDestinations.parcels} && ${overlap}`,
      ...(excludeId ? [ne(dclWorldDestinations.id, excludeId)] : []),
    ),
    columns: { id: true, sceneId: true },
  })
  if (!other) return null
  return { sceneId: other.sceneId, connectedScene: await connectedSceneOf(actor, other) }
}

async function requireDashboardSession(request: FastifyRequest, reply: FastifyReply) {
  const user = request.user
  if (!user || user.viaApiKey || user.readOnlyKey || user.guest || Boolean(user.via) || user.kind === 'scene') {
    return reply.status(403).send({
      error: 'api_key_not_allowed',
      message: 'Decentraland destination management requires a signed-in dashboard session',
    })
  }
}

export default async function dclDestinationRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  app.get('/api/dcl/names', { preHandler: [requireDashboardSession], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => handle(reply, async () => {
    const wallets = await verifiedWalletsOf(request.user.id)
    const out = await Promise.all(wallets.map(async (address) => {
      const [names, storage] = await Promise.all([
        getDclDirectory().getOwnedNames(address),
        read(() => getWorldsClient().getWalletStats(address)),
      ])
      const worlds = unique(names.map((n) => n.toLowerCase()))
      const connected = await connectedScenesOf(actorFromClaims(request.user), worlds)
      return { address, names: await Promise.all(worlds.map((w) => describeWorld(w, storage, connected.get(w) ?? null))) }
    }))
    return reply.send({ wallets: out })
  }))

  app.get<{ Params: { world: string } }>('/api/dcl/worlds/:world', { preHandler: [requireDashboardSession], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => handle(reply, async () => {
    const world = worldParam(request.params.world)
    const [{ owner, deployers }, wallets] = await Promise.all([read(() => getWorldsClient().getDeployers(world)), verifiedWalletsOf(request.user.id)])
    const storage = owner ? await read(() => getWorldsClient().getWalletStats(owner)) : null
    const connected = (await connectedScenesOf(actorFromClaims(request.user), [world])).get(world) ?? null
    const isOwner = !!owner && wallets.includes(owner)
    const canDeploy = isOwner || deployers.some((d) => wallets.includes(d))
    return reply.send({ ...(await describeWorld(world, storage, connected)), owner: isOwner, canDeploy })
  }))

  app.get<{ Querystring: { parcels?: string; base?: string } }>('/api/dcl/parcels', { preHandler: [requireDashboardSession], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => handle(reply, async () => {
    const raw = typeof request.query?.parcels === 'string'
      ? request.query.parcels.split(/[;\s]+/).map((s) => s.trim()).filter(Boolean)
      : []
    const { base, parcels } = parseParcelsInput(raw, request.query?.base)
    const [wallets, taken, entities] = await Promise.all([
      verifiedWalletsOf(request.user.id),
      overlappingParcelDest(actorFromClaims(request.user), parcels),
      read(() => contentServerFor({ kind: 'parcels', worldName: null, parcels }).liveEntities({ kind: 'parcels', worldName: null, parcels })),
    ])
    const control = await parcelControl(wallets, parcels, undefined, { fresh: false })
    return reply.send({
      base,
      parcels,
      controlled: !!control.wallet,
      wallet: control.wallet,
      missing: control.missing,
      hasScene: entities.length > 0,
      footprint: footprint(entities),
      connectedScene: taken?.connectedScene ?? null,
    })
  }))

  app.post<{ Body: CreateBody }>('/api/dcl/destinations', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const { sceneId, kind, mode, plot, spawn } = request.body ?? {}
    if (!isUuid(sceneId)) throw new RouteError(400, 'invalid_scene')
    if (kind !== undefined && kind !== 'world' && kind !== 'parcels') throw new RouteError(400, 'invalid_kind')
    const s = spawn as { x?: unknown; z?: unknown } | undefined
    if (spawn !== undefined && !(s && typeof s === 'object' && isNum(s.x) && isNum(s.z))) throw new RouteError(400, 'invalid_spawn')

    if (kind === 'parcels') {
      if (mode !== 'sign') {
        throw new RouteError(400, 'invalid_mode', { message: 'Genesis City parcels start in sign-each-deploy mode. You can make Virvi an operator after connecting.' })
      }
      let base: string
      let parcels: string[]
      if (request.body?.parcels !== undefined) {
        ;({ base, parcels } = parseParcelsInput(request.body.parcels, request.body.base))
      } else if (plot !== undefined) {
        if (!validPlot(plot)) throw new RouteError(400, 'invalid_plot')
        parcels = plotParcels(plot)
        base = parcels[0]
      } else {
        throw new RouteError(400, 'invalid_parcels', { message: 'Specify at least one parcel.' })
      }

      if (!isFullAccess(await getSceneAccess(actorFromClaims(request.user), sceneId))) throw new RouteError(403, 'forbidden')
      const control = await parcelControl(await verifiedWalletsOf(request.user.id), parcels)
      if (!control.wallet) {
        throw new RouteError(403, 'not_parcel_controller', {
          missing: control.missing,
          message: control.missing
            ? `None of your linked wallets can deploy to parcel ${control.missing}. Link the wallet that owns or operates these parcels first.`
            : 'None of your linked wallets can deploy to these parcels.',
        })
      }
      const inUse = async () => {
        const hit = await overlappingParcelDest(actorFromClaims(request.user), parcels)
        return hit ? new RouteError(409, 'parcels_in_use', hit) : null
      }
      const taken = await inUse()
      if (taken) throw taken

      const entities = await read(() => contentServerFor({ kind: 'parcels', worldName: null, parcels }).liveEntities({ kind: 'parcels', worldName: null, parcels }))
      const replaces = entities.length ? { parcels: overlapping(entities, parcels) } : undefined

      let destination: Destination
      try {
        ;[destination] = await db.insert(dclWorldDestinations).values({
          sceneId,
          ownerUserId: request.user.id,
          ownerWallet: control.wallet,
          kind: 'parcels',
          worldName: null,
          base,
          parcels,
          mode: 'sign',
          spawn: s ? { x: s.x as number, y: 0, z: s.z as number } : null,
        }).returning()
      } catch (err) {
        if ((err as { code?: string })?.code === '23505' || (err as { cause?: { code?: string } })?.cause?.code === '23505') throw (await inUse()) ?? err
        throw err
      }
      return reply.status(201).send({ destination, ...(replaces ? { replaces } : {}) })
    }

    const world = worldParam(request.body?.world)
    if (mode !== 'virvi' && mode !== 'sign') throw new RouteError(400, 'invalid_mode')
    if (plot !== undefined && !validPlot(plot)) throw new RouteError(400, 'invalid_plot')

    if (!isFullAccess(await getSceneAccess(actorFromClaims(request.user), sceneId))) throw new RouteError(403, 'forbidden')
    const owner = await ownerFor(request.user.id, world)
    const inUse = async () => {
      const other = await db.query.dclWorldDestinations.findFirst({ where: eq(dclWorldDestinations.worldName, world), columns: { id: true, sceneId: true } })
      return other
        ? new RouteError(409, 'world_in_use', { sceneId: other.sceneId, connectedScene: await connectedSceneOf(actorFromClaims(request.user), other) })
        : null
    }
    const taken = await inUse()
    if (taken) throw taken
    // A single-destination publish could overwrite several linked projects.
    // Explicitly remove the layout first, including on the new-plot path.
    const registered = await db.query.analyticsScenes.findFirst({ where: eq(analyticsScenes.locationKey, `world:${world}`), columns: { id: true } })
    if (registered && (await getActiveSetup(registered.id))?.worldLayout) throw new RouteError(409, 'multi_scene_world')
    const entities = await read(() => getWorldsClient().getWorldEntities(world))

    let fields: Pick<Destination, 'base' | 'parcels'> & Partial<Pick<Destination, 'lastEntityId' | 'deployedFiles' | 'adopted'>>
    let replaces: { parcels: string[] } | undefined
    if (plot !== undefined) {
      // Deploying over the live scene's base replaces it (the Decentraland rule), so the plot moves there.
      const live = footprint(entities)
      let p = plot as Plot
      if (live) {
        const [x, y] = live.base.split(',').map(Number)
        p = { ...p, base: { x, y } }
      }
      const parcels = plotParcels(p)
      fields = { base: parcels[0], parcels }
      if (live) replaces = { parcels: overlapping(entities, parcels) }
    } else {
      if (!entities.length) throw new RouteError(400, 'no_live_scene')
      const loc = await db.query.analyticsScenes.findFirst({ where: eq(analyticsScenes.locationKey, `world:${world}`) })
      const setup = loc ? await getActiveSetup(loc.id) : null
      if (!loc || setup?.virviSceneId !== sceneId) throw new RouteError(400, 'not_connected')
      if (setup.worldLayout) throw new RouteError(409, 'multi_scene_world')
      const live = setupEntity(entities, setup.deploymentEntityId, loc.baseParcel)!
      fields = {
        base: live.metadata?.scene?.base ?? live.pointers[0],
        parcels: live.metadata?.scene?.parcels ?? live.pointers,
        lastEntityId: live.id,
        deployedFiles: live.content.map((c) => c.file.toLowerCase()),
        adopted: !builtByVirvi(live.metadata),
      }
    }

    let destination: Destination
    try {
      ;[destination] = await db.insert(dclWorldDestinations).values({
        sceneId, ownerUserId: request.user.id, ownerWallet: owner, worldName: world, mode, ...fields,
        spawn: s ? { x: s.x as number, y: 0, z: s.z as number } : null,
      }).returning()
    } catch (err) {
      // Lost a race with another create for this World (world_name is unique)
      if ((err as { code?: string })?.code === '23505' || (err as { cause?: { code?: string } })?.cause?.code === '23505') throw (await inUse()) ?? err
      throw err
    }
    return reply.status(201).send({ destination, ...(replaces ? { replaces } : {}) })
  }))

  // Disconnect: the World can then be connected to another scene. Full access to the scene (403; 404 without any access);
  // Worlds only. Refused (409 deploy_in_progress) while a deploy or an upload is going out to it; a deploy still waiting
  // for its signature is cancelled, so that signature can't land on a World no scene is connected to. Its deploy history
  // stays with the scene (destination_id is set null), uploads that named it stay as they are, and nothing is sent to
  // Decentraland: what is live stays live, and Virvi's deploy permission stays until the owner removes it (`grantKept`).
  app.delete<{ Params: { id: string } }>('/api/dcl/destinations/:id', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const { id } = request.params
    if (!isUuid(id)) throw new RouteError(404, 'not_found')
    const dest = await db.query.dclWorldDestinations.findFirst({ where: eq(dclWorldDestinations.id, id) })
    if (!dest) throw new RouteError(404, 'not_found')
    const access = await getSceneAccess(actorFromClaims(request.user), dest.sceneId)
    if (access.level === 'none') throw new RouteError(404, 'not_found')
    if (!isFullAccess(access)) throw new RouteError(403, 'forbidden')
    requireWorld(dest)
    const gone = await disconnectDestination(dest).catch((err) => {
      if (err instanceof DisconnectBusyError) throw new RouteError(409, err.code, { message: err.message })
      throw err
    })
    if (!gone) throw new RouteError(404, 'not_found')
    const world = worldOf(gone)
    const grantKept = gone.mode === 'virvi' && !!gone.grantedAt
    return reply.send({ world, sceneId: gone.sceneId, grantKept, ...(grantKept ? { message: GRANT_KEPT(world) } : {}) })
  }))

interface DclLiveStatus {
  reachable: boolean
  entityId: string | null
  codeSource: 'virvi_runtime' | 'custom_code' | 'creator_hub' | 'empty' | 'unknown'
  liveRuntime: number | null
  latestRuntime: number
  runtimeBehind: boolean
  customCodeVersion: number | null
  matchesRecordedEntity: boolean | null
  liveParcels: string[] | null
  plotOutOfDate: boolean
  managedSpawn?: { x: number; y: number; z: number } | null
}

/**
 * Reads what is currently live on Decentraland at `dest.base` so the dashboard can show the exact code source and
 * runtime version. Never fails the destination detail route when Decentraland is unreachable. When the live entity is
 * the one Virvi tracks (`live.id === dest.lastEntityId`), also heals a stale `adopted` flag in place.
 */
async function inspectLiveStatus(dest: Destination): Promise<DclLiveStatus> {
  let entities: LiveEntity[]
  try {
    entities = await contentServerFor(dest).liveEntities(dest)
  } catch {
    return {
      reachable: false, entityId: null, codeSource: 'unknown', liveRuntime: null,
      latestRuntime: DCL_RUNTIME_VERSION, runtimeBehind: false, customCodeVersion: null, matchesRecordedEntity: null,
      liveParcels: null, plotOutOfDate: false,
    }
  }
  const live =
    entities.find((e) => e.pointers.includes(dest.base))
    ?? (dest.lastEntityId ? entities.find((e) => e.id === dest.lastEntityId) : undefined)
    ?? entities.find((e) => e.pointers.some((p) => dest.parcels.includes(p)))
    ?? null
  if (!live) {
    return {
      reachable: true, entityId: null, codeSource: 'empty', liveRuntime: null,
      latestRuntime: DCL_RUNTIME_VERSION, runtimeBehind: false, customCodeVersion: null,
      matchesRecordedEntity: dest.lastEntityId ? false : null,
      liveParcels: null, plotOutOfDate: false,
    }
  }
  const virviBuilt = builtByVirvi(live.metadata)
  if (!dest.pendingImportId && dest.lastEntityId && live.id === dest.lastEntityId && dest.adopted !== !virviBuilt) {
    const nextAdopted = !virviBuilt
    dest.adopted = nextAdopted
    await db.update(dclWorldDestinations).set({ adopted: nextAdopted, updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
  }
  const liveRuntime = virviBuilt && typeof live.metadata?.virvi?.runtime === 'number' ? live.metadata.virvi.runtime : null
  const customCodeVersion = virviBuilt && typeof live.metadata?.virvi?.code === 'number' ? live.metadata.virvi.code : null
  const codeSource: DclLiveStatus['codeSource'] = !virviBuilt
    ? 'creator_hub'
    : customCodeVersion !== null
      ? 'custom_code'
      : 'virvi_runtime'
  const liveParcels = live.metadata?.scene?.parcels ?? live.pointers
  const liveBase = live.metadata?.scene?.base ?? live.pointers[0]
  const plotOutOfDate =
    !dest.adopted &&
    virviBuilt &&
    (liveBase !== dest.base || !sameSet(liveParcels, dest.parcels) || !sameSet(live.pointers, dest.parcels))
  return {
    reachable: true,
    entityId: live.id,
    codeSource,
    liveRuntime,
    latestRuntime: DCL_RUNTIME_VERSION,
    runtimeBehind: codeSource === 'virvi_runtime' && liveRuntime !== null && liveRuntime < DCL_RUNTIME_VERSION,
    customCodeVersion,
    matchesRecordedEntity: dest.lastEntityId ? live.id === dest.lastEntityId : null,
    liveParcels,
    plotOutOfDate,
    managedSpawn: dest.kind === 'world' && virviBuilt ? editableSpawn(live.metadata) : null,
  }
}

  app.get<{ Params: { id: string } }>('/api/dcl/destinations/:id', async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'edit')
    const [last, liveStatus] = await Promise.all([
      db.query.sceneDeployments.findFirst({
        where: eq(sceneDeployments.destinationId, dest.id),
        orderBy: [desc(sceneDeployments.createdAt)],
      }),
      inspectLiveStatus(dest),
    ])
    const refused = (last?.assetBundle as { refused?: unknown } | null)?.refused ?? []
    return reply.send({
      destination: dest, kind: dest.kind, parcels: dest.parcels, signers: await signersOf(request.user.id, dest),
      pending: await pendingModels(dest), refused, lastDeployment: last ? publicDeployment(last) : null,
      warning: sceneTriangleWarning(dest, await modelsInScene(dest.sceneId)),
      mapOutOfDate: await mapOutOfDate(dest),
      liveStatus,
    })
  }))

  app.patch<{ Params: { id: string }; Body: { mode?: unknown } }>('/api/dcl/destinations/:id', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const mode = request.body?.mode
    if (mode !== 'virvi' && mode !== 'sign') throw new RouteError(400, 'invalid_mode')
    const dest = await destinationFor(request, request.params.id, 'full')
    if (dest.kind === 'parcels' && mode === 'virvi') {
      // Parcels: Virvi deploys only once it is an operator on-chain, so this is the parcel-grant check
      const { missing } = await confirmParcelGrant(dest, await requireParcelController(request.user.id, dest))
      if (missing) throw new RouteError(409, 'not_granted', { message: 'Virvi is not an operator on these parcels yet. Set it up from the deploy page first.', missing })
    } else {
      await db
        .update(dclWorldDestinations)
        .set({ mode, ...(mode === 'sign' ? { grantedAt: null } : {}), updatedAt: new Date() })
        .where(eq(dclWorldDestinations.id, dest.id))
    }
    const message = mode !== 'sign'
      ? undefined
      : dest.kind === 'parcels'
        ? "Virvi won't deploy on its own any more. It stays an operator on your parcels until you remove it here."
        : "Virvi won't deploy on its own any more. Its permission stays on your World until you remove it in the Creator Hub or here."
    return reply.send({ destination: await reload(dest.id), ...(message ? { message } : {}) })
  }))

  app.patch<{ Params: { id: string }; Body: { x?: unknown; z?: unknown } }>(
    '/api/dcl/destinations/:id/spawn',
    { preHandler: [requireDashboardSession], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => handle(reply, async () => {
      const dest = await destinationFor(request, request.params.id, 'full')
      requireWorld(dest)
      if (dest.ownerUserId !== request.user.id) throw new RouteError(403, 'not_world_owner')
      if (dest.adopted || dest.pendingImportId) throw new RouteError(409, 'adopted_scene')
      if (!dest.lastEntityId) throw new RouteError(409, 'no_live_scene')
      const { x, z } = request.body ?? {}
      if (!isNum(x) || !isNum(z)) throw new RouteError(400, 'invalid_spawn')
      const base = parseParcel(dest.base)
      if (!base || !dest.parcels.includes(`${base.x + Math.floor(x / DCL_PARCEL_M)},${base.y + Math.floor(z / DCL_PARCEL_M)}`)) {
        throw new RouteError(400, 'spawn_out_of_bounds', { message: 'Choose a point inside a parcel belonging to this scene.' })
      }

      // Verify the exact live scene before staging an edit. Never silently adopt a different scene or owner.
      const entities = await read(() => contentServerFor(dest).liveEntities(dest))
      const live = entities.find((e) => e.pointers.includes(dest.base))
      if (!live || live.id !== dest.lastEntityId || live.metadata?.worldConfiguration?.name !== dest.worldName ||
          live.metadata.scene?.base !== dest.base || !sameSet(live.metadata.scene.parcels, dest.parcels) || !sameSet(live.pointers, dest.parcels)) {
        throw new RouteError(409, 'needs_review', { message: 'The live World or its plot has changed. Refresh before editing the spawn.' })
      }
      const current = builtByVirvi(live.metadata) && editableSpawn(live.metadata)
      if (!current) throw new RouteError(409, 'unsupported_spawn', { message: 'Only a World with one standard Virvi spawn can be edited here.' })
      const owner = await ownerFor(request.user.id, worldOf(dest))
      if (owner !== dest.ownerWallet) throw new RouteError(403, 'not_world_owner')

      // Bind this change to the version we inspected. Returning to its original position cancels a staged edit.
      const changed = x !== current.x || z !== current.z || current.y !== 0
      const spawn = { x, y: 0, z, ...(changed ? { editedFor: live.id } : {}) }
      const destination = await db.transaction(async (tx) => {
        const location = { kind: 'world' as const, world: worldOf(dest) }
        await lockLocation(tx, location)
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${dest.id}))`)
        const importing = await tx.query.sceneImports.findFirst({
          where: and(sameLocation(location), inArray(sceneImports.status, [...BLOCKING])),
          columns: { id: true },
        })
        if (importing) throw new RouteError(409, 'import_in_progress', { message: 'Finish the import before moving the spawn.' })
        const busy = await tx.query.sceneDeployments.findFirst({
          where: and(eq(sceneDeployments.destinationId, dest.id), inArray(sceneDeployments.status, ['pending', 'building', 'deploying', 'awaiting_signature'])),
          columns: { id: true },
        })
        if (busy) throw new RouteError(409, 'deploy_in_progress', { message: 'Finish the current deployment before moving the spawn.' })
        const [updated] = await tx.update(dclWorldDestinations).set({ spawn, updatedAt: new Date() }).where(and(
          eq(dclWorldDestinations.id, dest.id), eq(dclWorldDestinations.sceneId, dest.sceneId),
          eq(dclWorldDestinations.ownerUserId, request.user.id), eq(dclWorldDestinations.ownerWallet, owner),
          eq(dclWorldDestinations.worldName, worldOf(dest)), eq(dclWorldDestinations.lastEntityId, live.id),
          eq(dclWorldDestinations.adopted, false), isNull(dclWorldDestinations.pendingImportId),
          eq(dclWorldDestinations.base, dest.base), eq(dclWorldDestinations.parcels, dest.parcels),
          dest.spawn ? eq(dclWorldDestinations.spawn, dest.spawn) : isNull(dclWorldDestinations.spawn),
        )).returning()
        if (!updated) throw new RouteError(409, 'destination_changed', { message: 'The destination changed. Refresh and try again.' })
        return updated
      })
      await recordSceneActivity(dest.sceneId, requestActor(request.user), 'scene.updated',
        { type: 'destination', id: dest.id, name: worldOf(dest) }, { spawn: { x, y: 0, z } })
      return reply.send({ destination })
    }),
  )

  // Directional resize (North / South / East / West whole-parcel deltas) for a Virvi-managed World or Genesis City
  // parcels destination, optionally shifting all scene elements, Virvi City zoned buildings, tenant edit areas, and
  // spawn so existing content stays aligned (e.g. centered when expanding equally on opposite edges).
  app.post<{
    Params: { id: string }
    Body: { north?: unknown; south?: unknown; east?: unknown; west?: unknown; shiftContent?: unknown }
  }>('/api/dcl/destinations/:id/resize', { preHandler: [requireDashboardSession], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    if (dest.adopted) {
      throw new RouteError(409, 'adopted_scene', {
        message: 'This scene runs your own Creator Hub or imported code. Update its parcels in scene.json and redeploy from Creator Hub, or use Shift Build Layout in Scene Settings to offset Virvi items.',
      })
    }
    const busy = await db.query.sceneDeployments.findFirst({
      where: and(eq(sceneDeployments.destinationId, dest.id), inArray(sceneDeployments.status, ['building', 'deploying'])),
      columns: { id: true },
    })
    if (busy) {
      throw new RouteError(409, 'deploy_in_progress', { message: 'Wait for the running deploy to finish before resizing.' })
    }

    const body = request.body ?? {}
    const numOrZero = (v: unknown) => (v === undefined || v === null ? 0 : Number(v))
    const delta = {
      north: numOrZero(body.north),
      south: numOrZero(body.south),
      east: numOrZero(body.east),
      west: numOrZero(body.west),
    }
    const res = computePlotResize(dest.parcels, dest.base, delta, { kind: dest.kind })
    if (!res.ok) throw new RouteError(400, res.code, { message: res.message })
    const { plan } = res
    const shiftContent = body.shiftContent !== false

    if (dest.kind === 'parcels') {
      const control = await parcelControl(await verifiedWalletsOf(request.user.id), plan.parcels)
      if (!control.wallet) {
        throw new RouteError(403, 'not_parcel_controller', {
          missing: control.missing,
          message: control.missing
            ? `None of your linked wallets can deploy to parcel ${control.missing}. Link the wallet that owns or operates these parcels first.`
            : 'None of your linked wallets can deploy to the resized parcels.',
        })
      }
      const conflict = await overlappingParcelDest(actorFromClaims(request.user), plan.parcels, dest.id)
      if (conflict) throw new RouteError(409, 'parcels_in_use', conflict)
    }

    // Check whether adding new parcels invalidates Virvi's parcel-scoped deploy permission.
    let needsRegrant = false
    let nextMode = dest.mode
    let nextGrantedAt = dest.grantedAt
    if (plan.addedParcels.length > 0 && dest.mode === 'virvi' && dest.grantedAt) {
      if (dest.kind === 'world') {
        // Worlds deploy permissions are scoped to the old parcel list: owner must approve the expanded parcel list once.
        nextGrantedAt = null
        needsRegrant = true
      } else {
        const signer = virviParcelSigner()
        let covered = false
        if (signer) {
          try {
            covered = grantMissing(signer.address, plan.parcels, await readParcelRights(plan.parcels)) === null
          } catch {
            covered = false
          }
        }
        if (!covered) {
          nextMode = 'sign'
          nextGrantedAt = null
          needsRegrant = true
        }
      }
    }

    const nextSpawn = dest.spawn
      ? {
          x: Math.round((dest.spawn.x + (shiftContent ? plan.shiftM.x : 0)) * 1000) / 1000,
          y: dest.spawn.y,
          z: Math.round((dest.spawn.z + (shiftContent ? plan.shiftM.z : 0)) * 1000) / 1000,
        }
      : null

    let shifted: LayoutShiftSummary = { dx: 0, dz: 0, instancesShifted: 0, buildingsShifted: 0, roleAreasShifted: 0 }
    const now = new Date()
    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(dclWorldDestinations)
        .set({
          base: plan.base,
          parcels: plan.parcels,
          spawn: nextSpawn,
          mode: nextMode,
          grantedAt: nextGrantedAt,
          ...(dest.status === 'over_budget' ? { status: 'ok' as const, statusDetail: null } : {}),
          updatedAt: now,
        })
        .where(and(eq(dclWorldDestinations.id, dest.id), dest.spawn ? eq(dclWorldDestinations.spawn, dest.spawn) : isNull(dclWorldDestinations.spawn)))
        .returning()
      if (!rows.length) throw new RouteError(409, 'destination_changed', { message: 'The spawn changed. Refresh before resizing.' })
      if (shiftContent && (plan.shiftM.x !== 0 || plan.shiftM.z !== 0)) {
        shifted = await shiftSceneLayout(tx, dest.sceneId, plan.shiftM.x, plan.shiftM.z)
      }
      return rows
    })

    await broadcastLayoutShift(dest.sceneId, shifted)
    await recordSceneActivity(
      dest.sceneId,
      requestActor(request.user),
      'scene.updated',
      { type: 'destination', id: dest.id, name: dest.worldName ?? `parcel ${plan.base}` },
      {
        resized: true,
        from: `${plan.before.width}x${plan.before.depth}`,
        to: `${plan.after.width}x${plan.after.depth}`,
        delta: plan.delta,
        shifted: shiftContent ? plan.shiftM : { x: 0, z: 0 },
      },
    )

    return reply.send({ destination: updated, plan, shifted, needsRegrant })
  }))

  app.get<{ Params: { id: string } }>('/api/dcl/destinations/:id/grant', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    requireWorld(dest)
    await requireOwner(request.user.id, dest)
    const virvi = virviAddress()
    const requests = await grantRequests(dest, virvi, Date.now())
    return reply.send({ virviAddress: virvi, requests: requests.map(signable) })
  }))

  app.post<{ Params: { id: string }; Body: { chains?: unknown; timestamp?: unknown } }>('/api/dcl/destinations/:id/grant', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    requireWorld(dest)
    const owner = await requireOwner(request.user.id, dest)
    const virvi = virviAddress()
    const timestamp = signedTimestamp(request.body?.timestamp)
    const steps = await grantRequests(dest, virvi, timestamp)
    await sendGrant(dest, steps, await verifyChains(steps, request.body?.chains, owner))
    const { deployers } = await read(() => getWorldsClient().getDeployers(worldOf(dest)))
    if (!deployers.includes(virvi)) {
      await db.update(dclWorldDestinations).set({ grantedAt: null, updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
      throw new RouteError(502, 'grant_not_visible')
    }
    await db.update(dclWorldDestinations).set({ mode: 'virvi', grantedAt: new Date(), updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
    return reply.send({ destination: await reload(dest.id) })
  }))

  app.delete<{ Params: { id: string } }>('/api/dcl/destinations/:id/grant', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    requireWorld(dest)
    await requireOwner(request.user.id, dest)
    return reply.send({ requests: revokeRequests(dest, virviAddress(), Date.now()).map(signable) })
  }))

  app.post<{ Params: { id: string }; Body: { chains?: unknown; timestamp?: unknown } }>('/api/dcl/destinations/:id/revoke', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    requireWorld(dest)
    const owner = await requireOwner(request.user.id, dest)
    const timestamp = signedTimestamp(request.body?.timestamp)
    await forwardSigned(revokeRequests(dest, virviAddress(), timestamp), request.body?.chains, owner, 'revoke_rejected')
    await db.update(dclWorldDestinations).set({ mode: 'sign', grantedAt: null, updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
    return reply.send({ destination: await reload(dest.id) })
  }))

  // `granted`: Virvi holds the rights on-chain; `active`: Virvi deploys (confirmed with check); `from`: the caller's
  // wallet to send the transactions from. `aetheria` is null when the land subgraph can't say (nothing is offered).
  app.get<{ Params: { id: string } }>('/api/dcl/destinations/:id/parcel-grant', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    const operator = virviParcelSigner()?.address ?? null
    const active = dest.mode === 'virvi' && !!dest.grantedAt
    const estatesOrNull = async () => {
      try {
        return await getDclDirectory().getParcelEstates(dest.parcels)
      } catch (err) {
        if (err instanceof DirectoryUnavailableError) return null
        throw err
      }
    }
    if (!operator) {
      // Nothing to offer: say so from cached rights, never failing the card on Decentraland
      if (dest.kind !== 'parcels') throw new RouteError(409, 'not_parcels', { message: 'Worlds use their own permission option.' })
      let control: ParcelControl | null = null
      try {
        control = await parcelControl(await verifiedWalletsOf(request.user.id), dest.parcels, undefined, { fresh: false })
      } catch (err) {
        if (!(err instanceof DirectoryUnavailableError)) throw err
      }
      const estates = control ? await estatesOrNull() : null
      return reply.send({
        available: false, aetheria: control && estates ? isAetheria(control, estates) : null, canGrant: control?.canGrant ?? false,
        granted: false, active, operator: null, from: control?.granter ?? null, costNote: GRANT_COST_NOTE,
      })
    }
    const control = await requireParcelController(request.user.id, dest)
    const estates = await estatesOrNull()
    const aetheria = estates ? isAetheria(control, estates) : null
    return reply.send({
      available: true, aetheria, canGrant: control.canGrant,
      granted: grantMissing(operator, dest.parcels, control.rightsOf) === null,
      active, operator, from: control.granter,
      ...(estates && control.canGrant && !aetheria ? { transactions: grantTransactions(dest.parcels, estates, operator) } : {}),
      costNote: GRANT_COST_NOTE,
    })
  }))

  app.post<{ Params: { id: string } }>('/api/dcl/destinations/:id/parcel-grant/check', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    const { missing } = await confirmParcelGrant(dest, await requireParcelController(request.user.id, dest))
    if (missing) return reply.send({ granted: false, missing })
    return reply.send({ granted: true, destination: await reload(dest.id) })
  }))

  app.get<{ Params: { id: string } }>('/api/dcl/destinations/:id/parcel-grant/revoke', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    const control = await requireParcelController(request.user.id, dest)
    const virvi = virviParcelAddress()
    // Only the parcels where Virvi is the update operator: zeroing the others would remove someone else's
    const held = heldAsUpdateOperator(virvi, dest.parcels, control.rightsOf)
    const transactions = control.canGrant && held.length ? grantTransactions(held, await getDclDirectory().getParcelEstates(held), null) : []
    // A right Virvi holds some other way (update manager, approved for all) only the owner can remove, in the Builder
    const other = dest.parcels.some((p) => !held.includes(p) && grantMissing(virvi, [p], control.rightsOf) === null)
    return reply.send({ canGrant: control.canGrant, transactions, costNote: GRANT_COST_NOTE, ...(other ? { message: OTHER_PERMISSION } : {}) })
  }))

  app.post<{ Params: { id: string } }>('/api/dcl/destinations/:id/parcel-grant/revoke/check', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    const control = await requireParcelController(request.user.id, dest)
    const virvi = virviParcelAddress()
    const still = dest.parcels.find((p) => grantMissing(virvi, [p], control.rightsOf) === null)
    if (still) return reply.send({ revoked: false, still })
    await db.update(dclWorldDestinations).set({ mode: 'sign', grantedAt: null, updatedAt: new Date() }).where(eq(dclWorldDestinations.id, dest.id))
    return reply.send({ revoked: true, destination: await reload(dest.id) })
  }))

  app.post<{ Params: { id: string }; Body: { replaceLive?: unknown; force?: unknown } | null }>('/api/dcl/destinations/:id/deploy', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    await requireOwner(request.user.id, dest)
    // On Genesis City parcels a moved, added or removed model is worth a deploy by itself: it updates the map and the
    // distant view (LIV-135). A World has neither, so there it isn't. `replaceLive`: the owner chose to overwrite what
    // changed outside Virvi with Virvi's scene. `force`: re-upload Virvi's runtime/code even when already up to date.
    const opts = {
      placementsDrift: dest.kind === 'parcels',
      replaceLive: request.body?.replaceLive === true,
      force: request.body?.force === true,
    }
    const noteDeploy = (deploymentId: string) => dest.sceneId
      ? recordSceneActivity(dest.sceneId, requestActor(request.user), 'deploy.started', { type: 'destination', id: dest.id, name: dest.worldName ?? `parcel ${dest.base}` }, { deploymentId, signed: dest.mode !== 'virvi' })
      : Promise.resolve()
    if (dest.mode === 'virvi') {
      const deployment = await startVirviDeploy(dest.id, request.user.id, opts)
      await noteDeploy(deployment.id)
      return reply.status(202).send({ deployment: publicDeployment(deployment) })
    }
    const { deployment, payload, expiresAt } = await prepareSignedDeploy(dest.id, request.user.id, opts)
    await noteDeploy(deployment.id)
    return reply.send({ deployment: publicDeployment(deployment), payload, expiresAt })
  }))

  app.post<{ Params: { id: string }; Body: { chain?: unknown } }>('/api/deploy/:id/signature', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const chain = request.body?.chain
    if (!Array.isArray(chain)) throw new RouteError(400, 'invalid_chain')
    const dep = await deploymentForCaller(request, request.params.id, 'manage')
    if (!dep) throw new RouteError(404, 'not_found')
    return reply.send({ deployment: publicDeployment(await submitSignedDeploy(dep.id, chain as AuthChain)) })
  }))

  app.post<{ Params: { id: string } }>('/api/dcl/destinations/:id/rebase', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const dest = await destinationFor(request, request.params.id, 'full')
    const entities = await read(() => contentServerFor(dest).liveEntities(dest))
    const live =
      entities.find((e) => e.pointers.includes(dest.base))
      ?? (dest.lastEntityId ? entities.find((e) => e.id === dest.lastEntityId) : undefined)
      ?? entities.find((e) => e.pointers.some((p) => dest.parcels.includes(p)))
    if (!live) throw new RouteError(409, 'no_live_scene')
    await db
      .update(dclWorldDestinations)
      // A scene not running Virvi's runtime is the owner's own code (rebuilt in the Creator Hub, say): adopted, never touched
      .set({
        lastEntityId: live.id, deployedFiles: live.content.map((c) => c.file.toLowerCase()), adopted: !builtByVirvi(live.metadata),
        status: 'ok', statusDetail: null, updatedAt: new Date(),
      })
      .where(eq(dclWorldDestinations.id, dest.id))
    return reply.send({ destination: await reload(dest.id) })
  }))

  // `adoptable`: Worlds whose active location setup is this scene (a Creator Hub / SDK `@virvixr/dcl` scene) and that no
  // destination uses yet. Adopting one is POST /api/dcl/destinations without a plot.
  // `linkedLocations`: active self-deployed location setups (Worlds and Genesis City parcels) not covered by a
  // Virvi-managed destination, excluding Worlds whose live scene was built by Virvi and then disconnected.
  // `otherPlatforms`: the other platforms the scene is linked to (scenes/other-platforms.ts), for the setup guidance.
  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/dcl/destinations', async (request, reply) => handle(reply, async () => {
    const { sceneId } = request.params
    if (!isUuid(sceneId) || !hasScope(await getSceneAccess(actorFromClaims(request.user), sceneId), 'scene.edit')) {
      throw new RouteError(404, 'not_found')
    }
    const destinations = await db.query.dclWorldDestinations.findMany({
      where: eq(dclWorldDestinations.sceneId, sceneId),
      orderBy: [dclWorldDestinations.createdAt],
    })
    const setUp = await db
      .select({
        id: locationSetups.id,
        kind: analyticsScenes.kind,
        locationKey: analyticsScenes.locationKey,
        world: analyticsScenes.worldName,
        entityId: locationSetups.deploymentEntityId,
        baseParcel: analyticsScenes.baseParcel,
        parcels: analyticsScenes.parcels,
        startedAt: locationSetups.startedAt,
        worldLayout: locationSetups.worldLayout,
      })
      .from(locationSetups)
      .innerJoin(analyticsScenes, eq(analyticsScenes.id, locationSetups.analyticsSceneId))
      .where(and(eq(locationSetups.virviSceneId, sceneId), isNull(locationSetups.endedAt)))
      .orderBy(locationSetups.startedAt)

    const destWorlds = new Set(destinations.map((d) => d.worldName?.toLowerCase()).filter((w): w is string => !!w))
    const destParcelSet = new Set(destinations.filter((d) => d.kind === 'parcels').flatMap((d) => [d.base, ...d.parcels]))
    const worlds = unique(setUp.filter((r) => r.kind === 'world').map((r) => r.world?.toLowerCase()).filter((w): w is string => !!w))
    const takenWorlds = worlds.length
      ? new Set((await db.query.dclWorldDestinations.findMany({ where: inArray(dclWorldDestinations.worldName, worlds), columns: { worldName: true } })).map((d) => d.worldName?.toLowerCase()))
      : new Set<string>()

    const adoptable: Array<{ world: string }> = []
    const linkedLocations: Array<{
      id: string
      kind: 'world' | 'parcels'
      locationKey: string
      worldName: string | null
      base: string | null
      parcels: string[]
      deploymentEntityId: string | null
      startedAt: string
      adoptable: boolean
      worldLayout?: MultiSceneWorld | null
    }> = []

    for (const row of setUp) {
      if (row.kind === 'world') {
        const world = row.world?.toLowerCase() ?? null
        if (!world || destWorlds.has(world) || takenWorlds.has(world)) continue
        const built = await setupBuiltByVirvi(world, row.entityId, row.baseParcel)
        // A Virvi-built scene still set up here is a World disconnected from this scene (don't resurrect it).
        if (built === true) continue
        const canAdopt = built === false && !row.worldLayout
        if (canAdopt) adoptable.push({ world })
        linkedLocations.push({
          id: row.id,
          kind: 'world',
          locationKey: row.locationKey,
          worldName: world,
          base: row.baseParcel,
          parcels: row.parcels ?? [],
          deploymentEntityId: row.entityId,
          startedAt: row.startedAt.toISOString(),
          adoptable: canAdopt,
          worldLayout: row.worldLayout,
        })
      } else if (row.kind === 'parcels') {
        const parcels = row.parcels?.length ? row.parcels : (row.baseParcel ? [row.baseParcel] : [])
        if (row.baseParcel && destParcelSet.has(row.baseParcel)) continue
        if (parcels.some((p) => destParcelSet.has(p))) continue
        linkedLocations.push({
          id: row.id,
          kind: 'parcels',
          locationKey: row.locationKey,
          worldName: null,
          base: row.baseParcel,
          parcels,
          deploymentEntityId: row.entityId,
          startedAt: row.startedAt.toISOString(),
          adoptable: false,
        })
      }
    }
    return reply.send({ destinations, linkedLocations, adoptable, otherPlatforms: await otherPlatformsOf(sceneId) })
  }))

  // Link a self-deployed Decentraland World or Genesis City LAND parcels to an existing Virvi scene without deploying
  // anything from Virvi. The user keeps deploying with the Decentraland SDK / Creator Hub and calls `createVirvi()`.
  app.post<{
    Params: { sceneId: string }
    Body: { kind?: unknown; world?: unknown; parcels?: unknown; base?: unknown; plot?: unknown; replace?: unknown }
  }>('/api/scenes/:sceneId/dcl/linked-locations', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const { sceneId } = request.params
    const actor = actorFromClaims(request.user)
    if (!isUuid(sceneId) || !isFullAccess(await getSceneAccess(actor, sceneId))) throw new RouteError(403, 'forbidden')
    const scene = await db.query.scenes.findFirst({
      where: and(eq(scenes.id, sceneId), isNull(scenes.deletedAt)),
      columns: { id: true, name: true, ownerId: true },
    })
    if (!scene) throw new RouteError(404, 'not_found')

    const kind = request.body?.kind === 'parcels' ? 'parcels' : 'world'
    const replace = request.body?.replace === true

    if (kind === 'parcels') {
      let base: string
      let parcels: string[]
      if (request.body?.parcels !== undefined) {
        ;({ base, parcels } = parseParcelsInput(request.body.parcels, request.body.base))
      } else if (request.body?.plot !== undefined) {
        if (!validPlot(request.body.plot)) throw new RouteError(400, 'invalid_plot')
        parcels = plotParcels(request.body.plot as Plot)
        base = parcels[0]
      } else {
        throw new RouteError(400, 'invalid_parcels', { message: 'Specify at least one parcel.' })
      }

      const control = await parcelControl(await verifiedWalletsOf(request.user.id), parcels)
      if (!control.wallet) {
        throw new RouteError(403, 'not_parcel_controller', {
          missing: control.missing,
          message: control.missing
            ? `None of your linked wallets can deploy to parcel ${control.missing}. Link the wallet that owns or operates these parcels first.`
            : 'None of your linked wallets can deploy to these parcels.',
        })
      }

      const destHit = await overlappingParcelDest(actor, parcels)
      if (destHit) {
        if (destHit.sceneId === sceneId) {
          throw new RouteError(409, 'already_managed_by_virvi', { message: 'These parcels are already connected as a Virvi-managed destination on this scene.' })
        }
        throw new RouteError(409, 'parcels_in_use', destHit)
      }

      const overlap = sql`ARRAY[${sql.join(parcels.map((p) => sql`${p}`), sql`, `)}]::text[]`
      const otherSetups = await db
        .select({ virviSceneId: locationSetups.virviSceneId })
        .from(locationSetups)
        .innerJoin(analyticsScenes, eq(analyticsScenes.id, locationSetups.analyticsSceneId))
        .where(and(
          eq(analyticsScenes.kind, 'parcels'),
          isNull(locationSetups.endedAt),
          sql`(${analyticsScenes.parcels} && ${overlap} OR ${analyticsScenes.baseParcel} = ANY(${overlap}))`,
        ))
      const conflict = otherSetups.find((r) => r.virviSceneId !== sceneId)
      if (conflict) {
        const info = await connectedSceneForLocation(actor, conflict.virviSceneId)
        if (!info.canReplace || !replace) {
          throw new RouteError(409, 'parcels_in_use', { sceneId: conflict.virviSceneId, connectedScene: info.connectedScene, canReplace: info.canReplace })
        }
      }

      let live: LiveEntity | null = null
      try {
        const entities = await contentServerFor({ kind: 'parcels', worldName: null, parcels }).liveEntities({ kind: 'parcels', worldName: null, parcels })
        live = entities.find((e) => e.pointers.includes(base)) ?? entities[0] ?? null
      } catch (err) {
        if (!(err instanceof CatalystError)) throw err
      }

      const setup = await linkLocation({
        location: { kind: 'parcels', base, parcels },
        virviSceneId: scene.id,
        hostUserId: scene.ownerId,
        entityId: live?.id ?? null,
        title: scene.name,
        base,
        parcels,
      })
      await recordSceneActivity(scene.id, requestActor(request.user), 'scene.updated', { type: 'dcl_location', name: base }, { linked: true, kind: 'parcels', base, parcels })
      return reply.status(201).send({
        linkedLocation: {
          id: setup.id,
          kind: 'parcels' as const,
          locationKey: `gc:${base}`,
          worldName: null,
          base,
          parcels,
          deploymentEntityId: setup.deploymentEntityId,
          startedAt: setup.startedAt.toISOString(),
          adoptable: false,
        },
      })
    }

    const world = worldParam(request.body?.world)
    await worldControllerFor(request.user.id, world)

    const existingDest = await db.query.dclWorldDestinations.findFirst({
      where: eq(dclWorldDestinations.worldName, world),
      columns: { id: true, sceneId: true },
    })
    if (existingDest) {
      if (existingDest.sceneId === sceneId) {
        throw new RouteError(409, 'already_managed_by_virvi', { message: `${world} is already connected as a Virvi-managed destination on this scene.` })
      }
      throw new RouteError(409, 'world_in_use', {
        sceneId: existingDest.sceneId,
        connectedScene: await connectedSceneOf(actor, existingDest),
      })
    }

    const existingLoc = await db.query.analyticsScenes.findFirst({ where: eq(analyticsScenes.locationKey, `world:${world}`) })
    const existingSetup = existingLoc ? await getActiveSetup(existingLoc.id) : null
    if (existingSetup && existingSetup.virviSceneId !== sceneId) {
      const info = await connectedSceneForLocation(actor, existingSetup.virviSceneId)
      if (!info.canReplace || !replace) {
        throw new RouteError(409, 'world_in_use', {
          sceneId: existingSetup.virviSceneId,
          connectedScene: info.connectedScene,
          canReplace: info.canReplace,
        })
      }
    }

    let live: LiveEntity | null = null
    try {
      const entities = await getWorldsClient().getWorldEntities(world)
      live = entities[0] ?? null
    } catch (err) {
      if (!(err instanceof WorldsError)) throw err
    }

    const base = live?.metadata?.scene?.base ?? live?.pointers[0]
    const parcels = live?.metadata?.scene?.parcels ?? live?.pointers
    const setup = await linkLocation({
      location: { kind: 'world', world },
      virviSceneId: scene.id,
      hostUserId: scene.ownerId,
      entityId: live?.id ?? null,
      title: scene.name,
      base,
      parcels,
    })
    const canAdopt = !setup.worldLayout && !!live && !builtByVirvi(live.metadata)
    await recordSceneActivity(scene.id, requestActor(request.user), 'scene.updated', { type: 'dcl_location', name: world }, { linked: true, kind: 'world', world })
    return reply.status(201).send({
      linkedLocation: {
        id: setup.id,
        kind: 'world' as const,
        locationKey: `world:${world}`,
        worldName: world,
        base: base ?? null,
        parcels: parcels ?? [],
        deploymentEntityId: setup.deploymentEntityId,
        worldLayout: setup.worldLayout,
        startedAt: setup.startedAt.toISOString(),
        adoptable: canAdopt,
      },
    })
  }))

  // World layout belongs to the active SDK link, independent of bookings and presets.
  // GET resolves live IDs. PUT stores stable base parcels only, so republishing
  // does not leave an operator pointing at a retired LiveKit room.
  const worldPath = '/api/scenes/:sceneId/dcl/linked-locations/:setupId/multi-scene'
  type WorldParams = { sceneId: string; setupId: string }
  async function worldLink({ sceneId, setupId }: WorldParams, actor: Actor) {
    if (!isUuid(sceneId) || !isUuid(setupId)) throw new RouteError(404, 'not_found')
    const access = await getSceneAccess(actor, sceneId)
    if (access.level === 'none') throw new RouteError(404, 'not_found')
    if (!isFullAccess(access)) throw new RouteError(403, 'forbidden')
    const where = and(eq(locationSetups.id, setupId), eq(locationSetups.virviSceneId, sceneId), isNull(locationSetups.endedAt))
    const [row] = await db.select({ world: analyticsScenes.worldName, layout: locationSetups.worldLayout, owner: scenes.ownerId })
      .from(locationSetups).innerJoin(scenes, eq(scenes.id, locationSetups.virviSceneId)).innerJoin(analyticsScenes, eq(analyticsScenes.id, locationSetups.analyticsSceneId))
      .where(and(where, eq(analyticsScenes.kind, 'world')))
    if (!row?.world) throw new RouteError(404, 'not_found')
    const world = row.world.toLowerCase()
    if (await db.query.dclWorldDestinations.findFirst({ where: eq(dclWorldDestinations.worldName, world), columns: { id: true } }))
      throw new RouteError(409, 'already_managed_by_virvi')
    return { world, where, layout: row.layout, canManage: actor.verified && row.owner === actor.userId }
  }
  app.get<{ Params: WorldParams }>(worldPath, { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const { world, layout } = await worldLink(request.params, actorFromClaims(request.user))
    const entities = await read(() => getWorldsClient().getWorldEntities(world))
    const live = entities.map(e => ({
      base: e.metadata.scene?.base ?? e.pointers[0], sceneId: e.id,
      name: typeof e.metadata.display?.title === 'string' ? e.metadata.display.title.slice(0,64) : '',
    }))
    return reply.send({ live, layout, verified: layout ? pinWorldScenes(layout, live) : null })
  }))
  app.put<{ Params: WorldParams; Body: { layout: unknown } }>(worldPath, { preHandler: [requireDashboardSession], bodyLimit: 16384 }, async (request, reply) => handle(reply, async () => {
    const { world, where, canManage } = await worldLink(request.params, actorFromClaims(request.user))
    const raw = request.body?.layout
    const layout = parseMultiSceneWorld(raw, world)
    if (!layout && raw !== null) throw new RouteError(400, 'invalid_world_layout')
    if (layout) layout.scenes = layout.scenes.map(({ id, name, base }) => ({ id, name, base }))
    await db.transaction(async tx => {
      const [existing] = await tx.select({ id: locationSetups.id }).from(locationSetups).where(where).for('update')
      if (!existing) throw new RouteError(409, 'link_changed')
      const filter = eq(worldCastRelays.setupId, existing.id)
      if (!canManage && await tx.query.worldCastRelays.findFirst({ where: filter })) throw new RouteError(403, 'owner_required')
      await tx.delete(worldCastRelays).where(filter)
      await tx.update(locationSetups).set({ worldLayout: layout }).where(where)
    })
    await recordSceneActivity(request.params.sceneId, requestActor(request.user), 'scene.updated',
      { type: 'dcl_location', name: world }, { world, scenes: layout?.scenes.length ?? 0, source: layout?.source ?? null })
    return reply.send({ layout })
  }))

  app.get<{ Params: WorldParams }>(worldPath + '/relay', { preHandler: [requireDashboardSession] }, async (request, reply) => handle(reply, async () => {
    const { layout, canManage } = await worldLink(request.params, actorFromClaims(request.user))
    return reply.send(await relayStatus(request.params.setupId, layout, canManage))
  }))
  app.put<{ Params: WorldParams; Body: { enabled: boolean } }>(worldPath + '/relay',
    { preHandler: [requireDashboardSession], bodyLimit: 128 }, async (request, reply) => handle(reply, async () => {
      const { setupId, sceneId } = request.params
      const actor = actorFromClaims(request.user)
      const { layout, world, where, canManage } = await worldLink(request.params, actor)
      if (!canManage || !actor.userId) throw new RouteError(403, 'owner_required')
      const enabled = request.body?.enabled
      if (typeof enabled !== 'boolean' || Object.keys(request.body).length !== 1) throw new RouteError(400, 'invalid_relay_setting')
      if (enabled) {
        if (!relayRuntime()) throw new RouteError(503, 'relay_unavailable')
        const ownerId = actor.userId
        const wallet = await ownerFor(ownerId, world)
        if (!layout || !await read(() => currentLayout(layout))) throw new RouteError(409, 'deploy_all_scenes')
        await db.transaction(async tx => {
          const [current] = await tx.select().from(locationSetups).where(where).for('update')
          if (!current || JSON.stringify(current.worldLayout) !== JSON.stringify(layout)) throw new RouteError(409, 'link_changed')
          await tx.insert(worldCastRelays).values({ setupId, ownerId, wallet }).onConflictDoNothing()
        })
      } else {
        await db.delete(worldCastRelays).where(eq(worldCastRelays.setupId, setupId))
      }
      await recordSceneActivity(sceneId, requestActor(request.user), 'scene.updated',
        { type: 'dcl_location', name: world }, { world, castRelay: enabled })
      return reply.send(await relayStatus(setupId, layout, true))
    }))

  app.delete<{ Params: { sceneId: string; setupId: string } }>(
    '/api/scenes/:sceneId/dcl/linked-locations/:setupId',
    { preHandler: [requireDashboardSession] },
    async (request, reply) => handle(reply, async () => {
      const { sceneId, setupId } = request.params
      if (!isUuid(sceneId) || !isUuid(setupId)) throw new RouteError(404, 'not_found')
      const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
      if (access.level === 'none') throw new RouteError(404, 'not_found')
      if (!isFullAccess(access)) throw new RouteError(403, 'forbidden')
      const ended = await unlinkLocationSetup(setupId, sceneId)
      if (!ended) throw new RouteError(404, 'not_found')
      await db.delete(worldCastRelays).where(eq(worldCastRelays.setupId, setupId))
      await recordSceneActivity(sceneId, requestActor(request.user), 'scene.updated', { type: 'dcl_location', name: ended.worldName ?? ended.baseParcel ?? ended.locationKey }, {
        unlinked: true,
        locationKey: ended.locationKey,
        world: ended.worldName,
        base: ended.baseParcel,
      })
      return reply.send({ ok: true, ...ended })
    }),
  )

  app.get<{ Params: { sceneId: string } }>(
    '/api/scenes/:sceneId/dcl/publish-status',
    { config: { scenePass: { sceneFrom: fromParam('sceneId'), ar: 'personal' } } },
    async (request, reply) => handle(reply, async () => {
      const { sceneId } = request.params
      if (!isUuid(sceneId) || !hasScope(await getSceneAccess(actorFromClaims(request.user), sceneId), 'scene.edit')) {
        throw new RouteError(404, 'not_found')
      }
      const dest = await db.query.dclWorldDestinations.findFirst({
        where: eq(dclWorldDestinations.sceneId, sceneId),
        orderBy: [dclWorldDestinations.createdAt],
      })
      if (!dest) return reply.send({ destination: null })
      return reply.send({
        destination: {
          // Genesis City parcels: their location key (gc:<base>) where a World's name goes
          id: dest.id, world: dest.worldName ?? `gc:${dest.base}`, mode: dest.mode, status: dest.status,
          granted: dest.mode === 'virvi' && !!dest.grantedAt,
          pending: (await pendingModels(dest)).length,
          publishUrl: `${config.webAppUrl}/publish/?d=${dest.id}`,
        },
      })
    }),
  )
}
