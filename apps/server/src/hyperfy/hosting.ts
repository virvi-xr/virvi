/**
 * Virvi-hosted Hyperfy worlds on Fly: create, destroy, switch scene, rotate key, reveal admin code.
 *
 * A create inserts the `provisioning` row and returns; the rest (world database, Fly app, IPs, machine, health wait)
 * finishes in the background, tracked in an in-process map so a destroy can cancel it and wait for it to unwind.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { HyperfyWorldSummary } from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { hyperfyWorlds, scenes } from '../db/schema.js'
import { getSubscription } from '../integrations/stripe.js'
import { FlyApi } from './fly.js'
import { hostedWorldSlots } from './slots.js'
import { deleteWorldFiles } from './worlds-bucket.js'
import { createWorldDatabase, dropWorldDatabase, WorldDbJobFailed } from './worlds-db.js'
import { createWorldKey, createWorldSecret, worldSummary, type HyperfyWorldRow } from './worlds.js'

type Log = { info(...a: unknown[]): void; warn(...a: unknown[]): void; error(...a: unknown[]): void }

export type HostingDeps = {
  fly: Pick<
    FlyApi,
    | 'createApp' | 'deleteApp' | 'allocatePublicIps' | 'allocatePrivateIp' | 'createMachine' | 'updateMachine' | 'listMachines'
    | 'getMachineEnv' | 'startMachine' | 'stopMachine' | 'deleteMachine'
  >
  createWorldDatabase: (slug: string) => Promise<{ dbUri: string; schema: string }>
  dropWorldDatabase: (slug: string) => Promise<void>
  deleteWorldFiles: (slug: string) => Promise<unknown>
  /** Used for the health wait only. */
  fetch: typeof fetch
  now: () => number
  sleep: (ms: number) => Promise<void>
  log: Log
}

export type HostingErrorCode =
  | 'world_limit_reached' | 'world_not_found' | 'world_not_running' | 'world_update_failed' | 'not_restorable'
  | 'hosted_world_destroy_failed'

export class HostingError extends Error {
  code: HostingErrorCode
  /** Set on `world_limit_reached`. */
  slots?: { used: number; limit: number }
  constructor(code: HostingErrorCode, message: string = code, slots?: { used: number; limit: number }) {
    super(message)
    this.name = 'HostingError'
    this.code = code
    this.slots = slots
  }
}

const SLUG_MAX = 30
const HEALTH_TIMEOUT_MS = 180_000
const HEALTH_POLL_MS = 3_000
const HEALTH_REQUEST_TIMEOUT_MS = 10_000
/** Tiers whose worlds live under the router domain; others (creator) get their own `.fly.dev` address. */
const ROUTER_TIERS = new Set(['pro', 'studio', 'enterprise'])

function defaultDeps(): HostingDeps {
  let fly: FlyApi | undefined
  const lazyFly = () => (fly ??= new FlyApi({ token: config.flyApiToken ?? '', org: config.flyWorldsOrg ?? '' }))
  return {
    fly: {
      createApp: (...a) => lazyFly().createApp(...a),
      deleteApp: (...a) => lazyFly().deleteApp(...a),
      allocatePublicIps: (...a) => lazyFly().allocatePublicIps(...a),
      allocatePrivateIp: (...a) => lazyFly().allocatePrivateIp(...a),
      createMachine: (...a) => lazyFly().createMachine(...a),
      updateMachine: (...a) => lazyFly().updateMachine(...a),
      listMachines: (...a) => lazyFly().listMachines(...a),
      getMachineEnv: (...a) => lazyFly().getMachineEnv(...a),
      startMachine: (...a) => lazyFly().startMachine(...a),
      stopMachine: (...a) => lazyFly().stopMachine(...a),
      deleteMachine: (...a) => lazyFly().deleteMachine(...a),
    },
    createWorldDatabase: (slug) => createWorldDatabase(slug),
    dropWorldDatabase: (slug) => dropWorldDatabase(slug),
    deleteWorldFiles: (slug) => deleteWorldFiles(slug),
    fetch: (...a) => fetch(...a),
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: {
      info: (...a) => console.info('[hyperfy-hosting]', ...a),
      warn: (...a) => console.warn('[hyperfy-hosting]', ...a),
      error: (...a) => console.error('[hyperfy-hosting]', ...a),
    },
  }
}

export const withDeps = (deps?: Partial<HostingDeps>): HostingDeps => ({ ...defaultDeps(), ...deps })

// ── Admin code encryption (AES-256-GCM, as services/dcl/deployer.ts; keyed by HYPERFY_SECRET_KEY) ──

const ALGORITHM = 'aes-256-gcm'

function secretKey(): Buffer {
  const hex = config.hyperfySecretKey
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error('HYPERFY_SECRET_KEY must be 32 bytes of hex')
  return Buffer.from(hex, 'hex')
}

function encryptAdminCode(code: string): string {
  const iv = randomBytes(16)
  const cipher = createCipheriv(ALGORITHM, secretKey(), iv)
  let encrypted = cipher.update(code, 'utf8', 'hex')
  encrypted += cipher.final('hex')
  // Format: iv:authTag:encryptedData
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted}`
}

function decryptAdminCode(data: string): string {
  const parts = data.split(':')
  if (parts.length !== 3) throw new Error('Invalid encrypted admin code format')
  const [ivHex, authTagHex, encrypted] = parts
  if (!ivHex || !authTagHex || !encrypted) throw new Error('Invalid encrypted admin code format')
  const ivBuf = Buffer.from(ivHex, 'hex')
  const tagBuf = Buffer.from(authTagHex, 'hex')
  if (ivBuf.length !== 16 || tagBuf.length !== 16) throw new Error('Invalid encrypted admin code format')
  const decipher = createDecipheriv(ALGORITHM, secretKey(), ivBuf, { authTagLength: 16 })
  decipher.setAuthTag(tagBuf)
  let decrypted = decipher.update(encrypted, 'hex', 'utf8')
  decrypted += decipher.final('utf8')
  return decrypted
}

// ── Slugs and addresses ────────────────────────────────────────────────────

/** Lowercase [a-z0-9-], 3–30 chars, starting and ending with a letter or digit (the router's rule). */
export function slugFromName(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SLUG_MAX).replace(/-+$/, '')
  if (s.length >= 3) return s
  return s ? `${s}-world` : 'world'
}

function withSuffix(base: string, n: number): string {
  if (n === 1) return base
  const suffix = `-${n}`
  return `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`
}

const flyAppName = (slug: string) => `vlm-w-${slug}`

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function freeSlug(tx: Tx, base: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = withSuffix(base, n)
    const [taken] = await tx
      .select({ id: hyperfyWorlds.id })
      .from(hyperfyWorlds)
      .where(and(eq(hyperfyWorlds.slug, candidate), isNull(hyperfyWorlds.purgedAt)))
      .limit(1)
    if (!taken) return candidate
  }
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } }
  return e?.code === '23505' || e?.cause?.code === '23505'
}

// ── In-flight creates ──────────────────────────────────────────────────────

const inFlight = new Map<string, { promise: Promise<void>; abort: AbortController }>()

/** Resolves once the world's background create (if one is running in this process) has finished. Never rejects. */
export function hostedWorldSettled(worldId: string): Promise<void> {
  return inFlight.get(worldId)?.promise ?? Promise.resolve()
}

/** Throws `world_limit_reached` (with used and limit) unless the owner has a free hosted-world slot. Call inside the owner's lock. */
async function assertFreeSlot(ownerId: string, executor: Parameters<typeof hostedWorldSlots>[1]): Promise<void> {
  const { used, limit } = await hostedWorldSlots(ownerId, executor)
  if (used >= limit) {
    throw new HostingError(
      'world_limit_reached',
      limit === 0 ? "Your plan doesn't include hosted worlds" : `You've used all ${limit} of your hosted worlds`,
      { used, limit },
    )
  }
}

// ── Create ─────────────────────────────────────────────────────────────────

export async function createHostedWorld(
  input: { ownerId: string; sceneId: string; name: string; endsAt: Date | null },
  deps?: Partial<HostingDeps>,
): Promise<{ world: HyperfyWorldSummary; adminCode: string }> {
  const d = withDeps(deps)
  const { tier } = await getSubscription(input.ownerId)
  const routed = ROUTER_TIERS.has(tier)
  const key = createWorldKey()
  const worldSecret = createWorldSecret()
  const adminCode = randomBytes(12).toString('hex')
  const adminCodeEnc = encryptAdminCode(adminCode)
  const base = slugFromName(input.name)

  let row: HyperfyWorldRow | undefined
  for (let attempt = 1; !row; attempt++) {
    try {
      row = await db.transaction(async (tx) => {
        // One create at a time per owner, so two can't both take the last slot.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hyperfy-hosted:${input.ownerId}`}))`)
        await assertFreeSlot(input.ownerId, tx)
        const slug = await freeSlug(tx, base)
        const [inserted] = await tx
          .insert(hyperfyWorlds)
          .values({
            sceneId: input.sceneId,
            ownerId: input.ownerId,
            name: input.name,
            kind: 'hosted',
            keyHash: key.hash,
            keyPrefix: key.prefix,
            worldSecretHash: worldSecret.hash,
            slug,
            address: routed ? `${slug}.${config.hyperfyRouterDomain}` : `${flyAppName(slug)}.fly.dev`,
            flyApp: flyAppName(slug),
            status: 'provisioning',
            adminCodeEnc,
            endsAt: input.endsAt,
          })
          .returning()
        return inserted
      })
    } catch (err) {
      // Another owner took the same slug between our check and insert; pick again.
      if (attempt < 5 && isUniqueViolation(err)) continue
      throw err
    }
  }

  const world = row
  d.log.info({ worldId: world.id, slug: world.slug, address: world.address }, 'hosted world provisioning')
  const abort = new AbortController()
  const promise = finishCreate(world, { worldKey: key.raw, worldSecret: worldSecret.raw, adminCode }, d, abort.signal)
  inFlight.set(world.id, { promise, abort })
  promise.finally(() => inFlight.delete(world.id))
  return { world: worldSummary(world), adminCode }
}

class Cancelled extends Error {
  constructor() {
    super('cancelled: the world is being destroyed')
  }
}

/** Database, app, IPs, machine, health; then `running`. Any failure cleans up and marks the world `failed`. */
async function finishCreate(
  world: HyperfyWorldRow,
  secrets: { worldKey: string; worldSecret: string; adminCode: string },
  d: HostingDeps,
  signal: AbortSignal,
): Promise<void> {
  const slug = world.slug!
  const app = world.flyApp!
  const address = world.address!
  const ctx = { worldId: world.id, slug }
  const hidden = [secrets.worldKey, secrets.worldSecret, secrets.adminCode]
  const check = () => {
    if (signal.aborted) throw new Cancelled()
  }
  // Cleanup removes only what this create made: never an app that already existed under the name.
  const made = { database: false, app: false, files: false }
  try {
    const { dbUri, schema } = await d.createWorldDatabase(slug).catch((err) => {
      // Only a batch known to have rolled back made nothing (and its role may be another world's); after any other
      // failure the role and schema may exist, and dropping is safe to repeat.
      if (!(err instanceof WorldDbJobFailed)) made.database = true
      throw err
    })
    made.database = true
    hidden.push(dbUri, safeUrlPassword(dbUri))
    check()
    await d.fly.createApp(app)
    made.app = true
    check()
    if (address.endsWith('.fly.dev')) await d.fly.allocatePublicIps(app)
    else await d.fly.allocatePrivateIp(app)
    check()
    const env = worldEnv({ slug, address, dbUri, schema, ...secrets })
    hidden.push(env.JWT_SECRET, env.ASSETS_S3_URI)
    // Once a machine may exist (even if this call fails or times out), it may have written under the prefix.
    made.files = true
    await d.fly.createMachine(app, { image: requireValue(config.hyperfyImage, 'HYPERFY_IMAGE'), env })
    d.log.info(ctx, 'hosted world machine created, waiting for health')
    await waitForHealth(address, d, signal)
    const updated = await db
      .update(hyperfyWorlds)
      .set({ status: 'running', errorMessage: null })
      .where(and(eq(hyperfyWorlds.id, world.id), eq(hyperfyWorlds.status, 'provisioning')))
      .returning({ id: hyperfyWorlds.id })
    if (!updated.length) {
      // Destroyed (or settled) elsewhere while we ran; don't leave a billed app behind.
      d.log.warn(ctx, 'hosted world row gone or no longer provisioning; removing what this create made')
      await cleanUp(world, d, made)
      return
    }
    d.log.info(ctx, 'hosted world running')
  } catch (err) {
    hidden.push(config.hyperfyAssetsS3Uri ?? '', config.flyApiToken ?? '')
    const message = redact(err instanceof Error ? err.message : String(err), hidden).slice(0, 500)
    d.log.error({ ...ctx, error: message }, 'hosted world provisioning failed')
    await cleanUp(world, d, made)
    await db
      .update(hyperfyWorlds)
      .set({ status: 'failed', errorMessage: message })
      .where(eq(hyperfyWorlds.id, world.id))
      .catch((e) => d.log.error({ ...ctx, error: e instanceof Error ? e.message : String(e) }, 'could not mark world failed'))
  }
}

function worldEnv(w: { slug: string; address: string; dbUri: string; schema: string; worldKey: string; worldSecret: string; adminCode: string }): Record<string, string> {
  const assetsUri = requireValue(config.hyperfyAssetsS3Uri, 'HYPERFY_ASSETS_S3_URI').replace(/\/+$/, '')
  const assetsBase = requireValue(config.hyperfyAssetsBaseUrl, 'HYPERFY_ASSETS_BASE_URL').replace(/\/+$/, '')
  return {
    PORT: '3000',
    WORLD: 'world',
    PUBLIC_WS_URL: `wss://${w.address}/ws`,
    PUBLIC_API_URL: `https://${w.address}/api`,
    ASSETS: 's3',
    // No trailing slash: Hyperfy's AssetsS3 appends one, so `<slug>/` would key files under `<slug>//`.
    ASSETS_S3_URI: `${assetsUri}/${w.slug}`,
    ASSETS_BASE_URL: `${assetsBase}/${w.slug}`,
    DB_URI: w.dbUri,
    DB_SCHEMA: w.schema,
    JWT_SECRET: randomBytes(32).toString('hex'),
    ADMIN_CODE: w.adminCode,
    SAVE_INTERVAL: '60',
    CLEAN: 'true',
    // For a later WebSocket feed: this server's origin, https → wss, http → ws.
    PUBLIC_SCRIPT_WEBSOCKET_ORIGINS: new URL(config.publicUrl).origin.replace(/^http/, 'ws'),
    PUBLIC_MAX_UPLOAD_SIZE: '12', // MB; Hyperfy refuses to boot without it
    VIRVI_FEED_URL: config.publicUrl,
    VIRVI_WEB_URL: config.webAppUrl,
    VIRVI_WORLD_SLUG: w.slug,
    VIRVI_WORLD_KEY: w.worldKey,
    // Lets the world's server vouch for its players (POST /api/hyperfy/pairings/vouch) and verify Virvi sign-in (LIV-306). Not rotated with the key.
    VIRVI_WORLD_SECRET: w.worldSecret,
  }
}

async function waitForHealth(address: string, d: HostingDeps, signal: AbortSignal): Promise<void> {
  const url = `https://${address}/`
  const start = d.now()
  for (;;) {
    if (signal.aborted) throw new Cancelled()
    try {
      const res = await d.fetch(url, { signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS) })
      await res.body?.cancel().catch(() => {})
      if (res.status === 200) return
    } catch {
      /* not up yet */
    }
    if (d.now() - start >= HEALTH_TIMEOUT_MS) throw new Error(`the world didn't answer at ${url} within ${HEALTH_TIMEOUT_MS / 1000} s`)
    await d.sleep(HEALTH_POLL_MS)
  }
}

/** Removes what a create made on Fly, in the worlds database and in the bucket. Each step is safe to repeat. */
export async function cleanUp(world: HyperfyWorldRow, d: HostingDeps, made: { database: boolean; app: boolean; files: boolean }): Promise<void> {
  const slug = world.slug!
  const steps: [string, () => Promise<unknown>][] = []
  if (made.app) steps.push(['delete fly app', () => d.fly.deleteApp(world.flyApp ?? flyAppName(slug))])
  if (made.database) steps.push(['drop world database', () => d.dropWorldDatabase(slug)])
  if (made.files) steps.push(['delete world files', () => d.deleteWorldFiles(slug)])
  for (const [what, step] of steps) {
    await step().catch((e) => d.log.error({ worldId: world.id, slug, error: e instanceof Error ? e.message : String(e) }, `cleanup: could not ${what}`))
  }
}

function requireValue(v: string | undefined, name: string): string {
  if (!v) throw new Error(`${name} is not set`)
  return v
}

function safeUrlPassword(uri: string): string {
  try {
    return decodeURIComponent(new URL(uri).password)
  } catch {
    return ''
  }
}

function redact(text: string, secrets: string[]): string {
  let out = text
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('[redacted]')
  return out
}

// ── Destroy, switch, rotate, reveal ────────────────────────────────────────

async function hostedWorld(worldId: string): Promise<HyperfyWorldRow> {
  const [w] = await db
    .select()
    .from(hyperfyWorlds)
    .where(and(eq(hyperfyWorlds.id, worldId), eq(hyperfyWorlds.kind, 'hosted')))
  if (!w) throw new HostingError('world_not_found')
  return w
}

/** Cancels and waits for an in-flight create, then deletes the Fly app, database, files and finally the row. */
export async function destroyHostedWorld(worldId: string, deps?: Partial<HostingDeps>): Promise<void> {
  const d = withDeps(deps)
  const w = await hostedWorld(worldId)
  const running = inFlight.get(worldId)
  if (running) {
    running.abort.abort()
    await running.promise
  }
  const slug = w.slug!
  await d.fly.deleteApp(w.flyApp ?? flyAppName(slug))
  await d.dropWorldDatabase(slug)
  await d.deleteWorldFiles(slug)
  await db.delete(hyperfyWorlds).where(eq(hyperfyWorlds.id, worldId))
  d.log.info({ worldId, slug }, 'hosted world destroyed')
}

/** What a delete would cascade hosted-world rows away with. */
export type HostedWorldScope = { sceneId: string } | { userId: string } | { orgId: string }

/**
 * Destroys every hosted world that deleting the scene, user or organization would cascade away: the rows would go,
 * but the Fly app, database and files would keep running untracked. Tries them all, then throws
 * `hosted_world_destroy_failed` if any failed, so the caller refuses the delete and it can be retried.
 */
export async function destroyHostedWorldsFor(scope: HostedWorldScope, deps?: Partial<HostingDeps>): Promise<void> {
  const d = withDeps(deps)
  const scenesWhere = (cond: SQL) => inArray(hyperfyWorlds.sceneId, db.select({ id: scenes.id }).from(scenes).where(cond))
  const covered =
    'sceneId' in scope ? eq(hyperfyWorlds.sceneId, scope.sceneId)
    : 'userId' in scope ? or(eq(hyperfyWorlds.ownerId, scope.userId), scenesWhere(eq(scenes.ownerId, scope.userId)))!
    : scenesWhere(eq(scenes.orgId, scope.orgId))
  const worlds = await db
    .select({ id: hyperfyWorlds.id, slug: hyperfyWorlds.slug })
    .from(hyperfyWorlds)
    .where(and(eq(hyperfyWorlds.kind, 'hosted'), isNull(hyperfyWorlds.purgedAt), covered))
  let failed = 0
  for (const w of worlds) {
    try {
      await destroyHostedWorld(w.id, d)
    } catch (err) {
      if (err instanceof HostingError && err.code === 'world_not_found') continue // destroyed meanwhile
      failed++
      d.log.error({ worldId: w.id, slug: w.slug, error: err instanceof Error ? err.message : String(err) }, 'hosted world destroy before delete failed')
    }
  }
  if (failed) {
    throw new HostingError(
      'hosted_world_destroy_failed',
      `${failed} hosted world${failed === 1 ? '' : 's'} couldn't be shut down, so nothing was deleted; try again`,
    )
  }
}

/** For the routes that delete a scene, user or org: null once its hosted worlds are destroyed, else the 409 body. */
export async function hostedWorldsBlockingDelete(
  scope: HostedWorldScope,
  deps?: Partial<HostingDeps>,
): Promise<{ error: string; message: string } | null> {
  try {
    await destroyHostedWorldsFor(scope, deps)
    return null
  } catch (err) {
    if (err instanceof HostingError) return { error: err.code, message: err.message }
    throw err
  }
}

/** The feed follows the world key's scene, so the machine needs no change. */
export async function switchHostedWorldScene(worldId: string, sceneId: string): Promise<void> {
  const updated = await db
    .update(hyperfyWorlds)
    .set({ sceneId })
    .where(and(eq(hyperfyWorlds.id, worldId), eq(hyperfyWorlds.kind, 'hosted')))
    .returning({ id: hyperfyWorlds.id })
  if (!updated.length) throw new HostingError('world_not_found')
}

/** Pre-rename world settings and their Virvi names. */
const LEGACY_ENV: Record<string, string> = {
  VLM_FEED_URL: 'VIRVI_FEED_URL', // virvi-rename: keep
  VLM_WORLD_KEY: 'VIRVI_WORLD_KEY', // virvi-rename: keep
  VLM_WORLD_SECRET: 'VIRVI_WORLD_SECRET', // virvi-rename: keep
}
const LEGACY_HOST = /(^|[/@.])((?:[a-z0-9-]+\.)*)vlm\.gg(?=$|[/:?#])/gi // virvi-rename: keep

/**
 * A world machine's env made before the rename, moved onto Virvi: legacy setting names renamed (values kept, so the
 * stored secret hash still matches) and pre-rename hosts in any value pointed at virvi.io. A current env is unchanged.
 */
export function migrateWorldEnv(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    const name = LEGACY_ENV[k] ?? k
    if (name !== k && env[name] !== undefined) continue // the Virvi name is already set: it wins
    out[name] = v.replace(LEGACY_HOST, '$1$2virvi.io')
  }
  return out
}

/**
 * New key: stores its hash and swaps only VIRVI_WORLD_KEY in the machine's env (the update restarts the machine). The
 * update runs under the owner's hosted-world lock with the world re-read as `running`, so a world the sweep ended
 * meanwhile never gets autostart turned back on by it.
 */
export async function rotateHostedWorldKey(worldId: string, deps?: Partial<HostingDeps>): Promise<{ key: string }> {
  const d = withDeps(deps)
  const w = await hostedWorld(worldId)
  if (w.status !== 'running' || !w.flyApp) throw new HostingError('world_not_running')
  const app = w.flyApp
  const [machine] = await d.fly.listMachines(app)
  if (!machine) throw new HostingError('world_not_running', 'the world has no machine')
  // A machine made before the rename moves onto Virvi's settings and hosts with its new key.
  const env = migrateWorldEnv(await d.fly.getMachineEnv(app, machine.id))
  const key = createWorldKey()
  // A world made before secrets existed gets one now (ruling R7); one that has a hash keeps its env value untouched.
  let newSecret = null as { raw: string; hash: string } | null
  const updateError = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hyperfy-hosted:${w.ownerId}`}))`)
    const [cur] = await tx.select({ status: hyperfyWorlds.status, worldSecretHash: hyperfyWorlds.worldSecretHash }).from(hyperfyWorlds).where(eq(hyperfyWorlds.id, worldId))
    if (cur?.status !== 'running') throw new HostingError('world_not_running')
    if (!cur.worldSecretHash) newSecret = createWorldSecret()
    // Stored before the update: a machine update that fails may still have applied.
    await tx.update(hyperfyWorlds).set({ keyHash: key.hash, keyPrefix: key.prefix, ...(newSecret ? { worldSecretHash: newSecret.hash } : {}) }).where(eq(hyperfyWorlds.id, worldId))
    try {
      await d.fly.updateMachine(app, machine.id, { image: requireValue(config.hyperfyImage, 'HYPERFY_IMAGE'), env: { ...env, VIRVI_WORLD_KEY: key.raw, ...(newSecret ? { VIRVI_WORLD_SECRET: newSecret.raw } : {}) } })
      return null
    } catch (err) {
      // The env may or may not have the new secret; a hash with no matching env would stick forever, so drop it (the next rotate makes another).
      if (newSecret) await tx.update(hyperfyWorlds).set({ worldSecretHash: null }).where(eq(hyperfyWorlds.id, worldId))
      return err
    }
  })
  if (updateError) {
    const hidden = [key.raw, newSecret?.raw ?? '', ...secretEnvValues(env), config.hyperfyAssetsS3Uri ?? '', config.flyApiToken ?? '']
    const message = redact(updateError instanceof Error ? updateError.message : String(updateError), hidden).slice(0, 500)
    d.log.error({ worldId, slug: w.slug, error: message }, 'hosted world key rotation: machine update failed')
    throw new HostingError(
      'world_update_failed',
      "The world key was changed but the world couldn't be updated with it; rotate the key again",
    )
  }
  d.log.info({ worldId, slug: w.slug }, 'hosted world key rotated')
  return { key: key.raw }
}

/** The secrets in a world machine's env, for redact(); includes the pre-rename names a machine may still carry. */
function secretEnvValues(env: Record<string, string>): string[] {
  const names = ['VIRVI_WORLD_KEY', 'VIRVI_WORLD_SECRET', 'ADMIN_CODE', 'JWT_SECRET', 'DB_URI', 'ASSETS_S3_URI', ...Object.keys(LEGACY_ENV)]
  const values = names.map((k) => env[k] ?? '')
  return [...values, safeUrlPassword(env.DB_URI ?? '')]
}

export async function revealAdminCode(worldId: string): Promise<string> {
  const w = await hostedWorld(worldId)
  if (!w.adminCodeEnc) throw new HostingError('world_not_found', 'the world has no admin code')
  return decryptAdminCode(w.adminCodeEnc)
}

/**
 * Brings an ended world back within its retention window, if its owner has a free slot: claims the slot (status
 * `running`, end dates cleared), then starts the machines. If they won't start the world goes back to `ended`.
 */
export async function restoreHostedWorld(worldId: string, deps?: Partial<HostingDeps>): Promise<HyperfyWorldRow> {
  const d = withDeps(deps)
  const w = await hostedWorld(worldId)
  const restored = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hyperfy-hosted:${w.ownerId}`}))`)
    const [cur] = await tx.select().from(hyperfyWorlds).where(eq(hyperfyWorlds.id, worldId))
    if (!cur || cur.purgedAt || cur.purgeClaimedAt || cur.status !== 'ended' || !cur.flyApp || !cur.purgeAfter || cur.purgeAfter.getTime() <= Date.now()) {
      throw new HostingError('not_restorable', "This world can't be restored")
    }
    await assertFreeSlot(w.ownerId, tx)
    const [updated] = await tx
      .update(hyperfyWorlds)
      .set({ status: 'running', endsAt: null, endedAt: null, purgeAfter: null, quiescedAt: null })
      .where(and(eq(hyperfyWorlds.id, worldId), eq(hyperfyWorlds.status, 'ended'), isNull(hyperfyWorlds.purgeClaimedAt)))
      .returning()
    if (!updated) throw new HostingError('not_restorable', "This world can't be restored")
    return { before: cur, after: updated }
  })
  // A world made before secrets existed gets one now (ruling R7); only the writer that finds the hash empty adds it.
  let newSecret: { raw: string; hash: string } | null = null
  if (!restored.after.worldSecretHash) {
    const made = createWorldSecret()
    const [set] = await db.update(hyperfyWorlds).set({ worldSecretHash: made.hash }).where(and(eq(hyperfyWorlds.id, worldId), isNull(hyperfyWorlds.worldSecretHash))).returning({ id: hyperfyWorlds.id })
    if (set) newSecret = made
  }
  try {
    const app = restored.after.flyApp!
    for (const m of await d.fly.listMachines(app)) {
      // Ending turned autostart off; turn it back on before the machine can serve again.
      const env = migrateWorldEnv(await d.fly.getMachineEnv(app, m.id))
      if (newSecret) env.VIRVI_WORLD_SECRET = newSecret.raw
      await d.fly.updateMachine(app, m.id, { image: requireValue(config.hyperfyImage, 'HYPERFY_IMAGE'), env, autostart: true })
      await d.fly.startMachine(app, m.id)
    }
  } catch (err) {
    d.log.error({ worldId, slug: w.slug, error: err instanceof Error ? err.message : String(err) }, 'hosted world restore: machine start failed')
    const { endsAt, endedAt, purgeAfter } = restored.before
    // Autostart may be on again, so the sweep must quiesce the world afresh.
    await db.update(hyperfyWorlds).set({ status: 'ended', endsAt, endedAt, purgeAfter, quiescedAt: null, ...(newSecret ? { worldSecretHash: null } : {}) }).where(eq(hyperfyWorlds.id, worldId))
    throw new HostingError('world_update_failed', "The world couldn't be started; try restoring it again")
  }
  d.log.info({ worldId, slug: w.slug }, 'hosted world restored')
  return restored.after
}
