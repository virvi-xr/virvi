import type { FastifyContextConfig, FastifyRequest } from 'fastify'
import { asc, eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { analyticsScenes, beatScenes, openMicSeries, openMicSessions, raffles, sceneElementInstances, sceneElements, scenePresets, scenePresetSchedules, screenShowings } from '../db/schema.js'

/**
 * Resolves the scene a request targets, so `authenticate` can hold a scene pass to its own scene.
 * Returning null (unknown id, malformed id, missing body field) refuses the pass.
 */
export type SceneFrom = (request: FastifyRequest) => Promise<string | null> | string | null
declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * `hyperfy: true` also lets a Hyperfy HUD pass (via 'hyperfy') in. Default refused: such a pass is tied to a
     * revocable pairing, so only the HUD's own routes opt in, never ones that grant access or mint credentials.
     * `ar: true` does the same for an AR headset pass (via 'ar'), tied to a revocable headset: only the routes the
     * headset uses to read and build opt in. `ar: 'personal'` opts in a personal headset's pass only (a shared one
     * gets 403 `personal_only`): the builder's routes, the same rule as room scans.
     * `studio: true` lets the Decentraland studio scene's pass (via 'studio') in, without a scene check: it is the only
     * thing that pass opens (403 `studio_pass_not_allowed` elsewhere). Other scene passes still need `sceneFrom` to match.
     */
    /** `true` lets a signed-out visitor's trial token (kind 'trial') in. Default closed: every other route answers 403 `account_required`. */
    trial?: true
    scenePass?: { sceneFrom: SceneFrom; hyperfy?: true; ar?: true | 'personal'; studio?: true }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
const uuidOrNull = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null)
const param = (r: FastifyRequest, n: string) => uuidOrNull((r.params as Record<string, unknown> | undefined)?.[n])

export const isScenePass = (u: { kind?: string } | undefined) => u?.kind === 'scene'
/** The studio scene's pass (via 'studio'): a scene pass for no scene that opens the studio routes only. */
export const isStudioPass = (u: { kind?: string; via?: string } | undefined) => u?.kind === 'scene' && u.via === 'studio'
/**
 * The route config every studio customer route uses: the studio pass may call it, and no other scene pass can
 * (`() => null` never matches a scene).
 */
export const STUDIO_ROUTE_SCENE_PASS: NonNullable<FastifyContextConfig['scenePass']> = { sceneFrom: () => null, studio: true }
export const fromParam = (name: string): SceneFrom => (r) => param(r, name)
export const fromBody = (name: string): SceneFrom => (r) => {
  const body = r.body
  return body && typeof body === 'object' ? uuidOrNull((body as Record<string, unknown>)[name]) : null
}
export const boundScene: SceneFrom = (r) => r.user?.sceneId ?? null
export const fromPreset: SceneFrom = async (r) => {
  const id = param(r, 'presetId')
  if (!id) return null
  const p = await db.query.scenePresets.findFirst({ where: eq(scenePresets.id, id), columns: { sceneId: true } })
  return p?.sceneId ?? null
}
export const fromPresetSchedule: SceneFrom = async (r) => {
  const id = param(r, 'scheduleId')
  if (!id) return null
  const s = await db.query.scenePresetSchedules.findFirst({ where: eq(scenePresetSchedules.id, id), columns: { sceneId: true } })
  return s?.sceneId ?? null
}
export const fromRaffle: SceneFrom = async (r) => {
  const id = param(r, 'raffleId')
  if (!id) return null
  const row = await db.query.raffles.findFirst({ where: eq(raffles.id, id), columns: { sceneId: true } })
  return row?.sceneId ?? null
}
export const fromElement: SceneFrom = async (r) => {
  const id = param(r, 'elementId')
  if (!id) return null
  const e = await db.query.sceneElements.findFirst({ where: eq(sceneElements.id, id), columns: { id: true }, with: { preset: { columns: { sceneId: true } } } })
  return e?.preset?.sceneId ?? null
}
export const fromShowing: SceneFrom = async (r) => {
  const id = param(r, 'showingId')
  if (!id) return null
  const s = await db.query.screenShowings.findFirst({ where: eq(screenShowings.id, id), columns: { sceneId: true } })
  return s?.sceneId ?? null
}
export const fromInstance: SceneFrom = async (r) => {
  const id = param(r, 'instanceId')
  if (!id) return null
  const i = await db.query.sceneElementInstances.findFirst({
    where: eq(sceneElementInstances.id, id),
    columns: { id: true },
    with: { element: { columns: { id: true }, with: { preset: { columns: { sceneId: true } } } } },
  })
  return i?.element?.preset?.sceneId ?? null
}
export const fromAnalyticsLocation: SceneFrom = async (r) => {
  const id = param(r, 'id')
  if (!id) return null
  const l = await db.query.analyticsScenes.findFirst({ where: eq(analyticsScenes.id, id), columns: { virviSceneId: true } })
  return l?.virviSceneId ?? null
}
/** A BEAT's first scene (by id). Multi-scene BEATs are authorized in the service, which checks every scene. */
export const fromBeat: SceneFrom = async (r) => {
  const id = param(r, 'beatId')
  if (!id) return null
  const row = await db.query.beatScenes.findFirst({ where: eq(beatScenes.beatId, id), columns: { sceneId: true }, orderBy: asc(beatScenes.sceneId) })
  return row?.sceneId ?? null
}
export const fromOpenMicSession: SceneFrom = async (r) => {
  const id = param(r, 'sessionId')
  if (!id) return null
  const row = await db.query.openMicSessions.findFirst({ where: eq(openMicSessions.id, id), columns: { sceneId: true } })
  return row?.sceneId ?? null
}
export const fromOpenMicSeries: SceneFrom = async (r) => {
  const id = param(r, 'seriesId')
  if (!id) return null
  const row = await db.query.openMicSeries.findFirst({ where: eq(openMicSeries.id, id), columns: { sceneId: true } })
  return row?.sceneId ?? null
}
