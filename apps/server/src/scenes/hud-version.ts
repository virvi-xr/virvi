import { and, eq, isNull, sql } from 'drizzle-orm'
import { compareHudVersions, DCL_HUD_LATEST, parseHudVersion } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { dclWorldDestinations, notifications, sceneDeployments, scenes } from '../db/schema.js'

/**
 * LIV-33: which Decentraland HUD release each scene runs, from the x-virvi-hud-version its HUD sends with every
 * request. A scene runs the HUD it was deployed with, so an older one means the scene needs a redeploy (LIV-13).
 */

/** At most one write per scene per hour while nothing changes: the HUD calls often, and the dashboard needs no more. */
const WRITE_EVERY_MS = 60 * 60_000
const written = new Map<string, { version: string | null; at: number }>()

/** Remove stale `scene_update` bell notifications for a scene once it is confirmed up to date. */
export async function clearSceneUpdateNotifications(sceneId: string): Promise<void> {
  try {
    await db
      .delete(notifications)
      .where(and(eq(notifications.kind, 'scene_update'), sql`${notifications.data}->>'sceneId' = ${sceneId}`))
  } catch (err) {
    console.error('[hud-version] could not clear scene_update notifications:', err instanceof Error ? err.message : err)
  }
}

/** A Decentraland HUD called for this scene, sending `raw` as its version (absent for HUDs before the header). */
export async function noteDclHud(sceneId: string, raw: unknown, now = Date.now()): Promise<void> {
  const version = parseHudVersion(raw) ? String(raw).trim() : null
  const last = written.get(sceneId)
  if (last && last.version === version && now - last.at < WRITE_EVERY_MS) return
  written.set(sceneId, { version, at: now })
  try {
    // The newest seen wins: during a redeploy an old copy can still be running for a while, and it mustn't flip the
    // scene back to "behind". A scene that only ever sent no version keeps null
    const [row] = await db.select({ v: scenes.dclHudVersion }).from(scenes).where(eq(scenes.id, sceneId))
    if (!row) return
    const keep = row.v && compareHudVersions(row.v, version) > 0 ? row.v : version ?? row.v
    await db.update(scenes).set({ dclHudVersion: keep, dclHudSeenAt: new Date(now) }).where(eq(scenes.id, sceneId))
    if (keep && compareHudVersions(keep, DCL_HUD_LATEST) >= 0) {
      await clearSceneUpdateNotifications(sceneId)
    }
  } catch (err) {
    console.error('[hud-version] not recorded:', err instanceof Error ? err.message : err)
  }
}

/** Tests: forget the throttle. */
export function clearHudVersionThrottle() { written.clear() }

/** The first release that sends its version. A HUD that sends none is older than this one. */
export const FIRST_VERSIONED_HUD = '2.14.0'

/**
 * What the dashboard shows: the scene's HUD release, the latest, whether it is behind, and whether Virvi deploys it
 * (LIV-13: a Redeploy button helps only then; a scene its creator deploys from their own project needs its
 * @virvixr/dcl updated there). Null: no HUD seen yet.
 * A HUD that sent no version is behind only once the latest release sends one: before that, redeploying wouldn't
 * change anything.
 */
export function dclHudStatus(s: { dclHudVersion: string | null; dclHudSeenAt: Date | null }, latest: string = DCL_HUD_LATEST, virviDeploys = true) {
  if (!s.dclHudSeenAt) return null
  const behind = s.dclHudVersion
    ? compareHudVersions(s.dclHudVersion, latest) < 0
    : compareHudVersions(latest, FIRST_VERSIONED_HUD) >= 0
  return { version: s.dclHudVersion, latest, seenAt: s.dclHudSeenAt, behind, virviDeploys }
}

/**
 * When Virvi deploys (or confirms Decentraland already runs) its latest built-in runtime, advance a scene's stored
 * `dclHudVersion` so the dashboard doesn't stay stuck saying the scene is behind until someone opens the HUD in-world,
 * and clear any stale `scene_update` bell notification for the scene.
 * Returns true if the scene's stored HUD version was actually behind and advanced.
 */
export async function syncDclHudOnRuntimeDeploy(sceneId: string, version: string = DCL_HUD_LATEST, now = Date.now()): Promise<boolean> {
  if (!parseHudVersion(version)) return false
  try {
    if (compareHudVersions(version, DCL_HUD_LATEST) >= 0) {
      await clearSceneUpdateNotifications(sceneId)
    }
    const [row] = await db
      .select({ v: scenes.dclHudVersion, seenAt: scenes.dclHudSeenAt })
      .from(scenes)
      .where(eq(scenes.id, sceneId))
    if (!row?.seenAt) return false
    if (row.v && compareHudVersions(row.v, version) >= 0) return false
    written.set(sceneId, { version, at: now })
    await db.update(scenes).set({ dclHudVersion: version }).where(eq(scenes.id, sceneId))
    return true
  } catch (err) {
    console.error('[hud-version] not synced after deploy:', err instanceof Error ? err.message : err)
    return false
  }
}

/**
 * Whether Virvi manages the scene's Decentraland runtime (a non-adopted destination without custom Scene Code), so
 * pressing Redeploy in the dashboard will actually upgrade its HUD. Adopted/imported scenes and custom Scene Code
 * keep the creator's own bundle, so redeploying them from Virvi never replaces `@virvixr/dcl`.
 */
export async function virviDeploysDcl(sceneId: string): Promise<boolean> {
  const [scene] = await db.select({ codeVersion: scenes.codeVersion }).from(scenes).where(eq(scenes.id, sceneId)).limit(1)
  if (scene?.codeVersion != null) return false
  const dests = await db
    .select({ adopted: dclWorldDestinations.adopted })
    .from(dclWorldDestinations)
    .where(eq(dclWorldDestinations.sceneId, sceneId))
  if (dests.length > 0) return dests.some((d) => !d.adopted)
  const [row] = await db.select({ id: sceneDeployments.id }).from(sceneDeployments).where(and(
    eq(sceneDeployments.sceneId, sceneId), eq(sceneDeployments.platform, 'decentraland'),
    eq(sceneDeployments.status, 'deployed'), isNull(sceneDeployments.removedAt),
  )).limit(1)
  return !!row
}
