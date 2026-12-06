/**
 * Cross-world live event orchestration helpers (IA-4 / LIV-263).
 *
 * Shared by both REST (`routes/command-center.ts`) and Colyseus (`ws/VirviCommandCenterRoom.ts`):
 *  - Real live visitor counts (active analytics sessions + live VirviSceneRoom clients)
 *  - World status enriched with preset & active-preset element pickers
 *  - Real broadcast fan-out into VirviSceneRoom (DCL, Hyperfy, AR) via the venue bus
 *    in addition to Second Life / HTTP platform hooks.
 */
import { and, desc, eq, gte, inArray, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  analyticsSessions,
  eventSceneLinks,
  locationSetups,
  sceneDeployments,
  sceneElements,
  scenePresets,
  scenes,
} from '../db/schema.js'
import { liveScene } from '../scenes/live.js'
import { publishElementChanged, publishVenueEvent } from './bus.js'
import { dispatchPlatformCallbacks } from '../integrations/platform-hooks.js'
import { liveSceneRoomVisitors } from '../ws/VirviSceneRoom.js'

const LIVE_WINDOW_MS = 60_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_BROADCAST_TEXT = 500

export interface WorldPresetOption {
  id: string
  name: string
}

export interface WorldElementOption {
  id: string
  name: string
  type: string
  enabled: boolean
}

export interface EventWorldStatus {
  sceneId: string
  sceneName: string
  sceneThumbnailUrl: string | null
  platform: string | null
  deploymentStatus: string | null
  deploymentType: string | null
  visitorCount: number
  activePreset: string | null
  activePresetName: string | null
  presets: WorldPresetOption[]
  elements: WorldElementOption[]
}

/**
 * Count live visitors per Virvi scene from active analytics sessions (last 60s)
 * combined with in-process non-host VirviSceneRoom sessions.
 */
export async function liveVisitorCountsByScene(sceneIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  const validIds = sceneIds.filter((id) => UUID_RE.test(id))
  if (validIds.length === 0) return counts

  const since = new Date(Date.now() - LIVE_WINDOW_MS)
  const rows = await db
    .select({
      virviSceneId: locationSetups.virviSceneId,
      sessionId: analyticsSessions.id,
    })
    .from(locationSetups)
    .innerJoin(analyticsSessions, eq(analyticsSessions.sceneId, locationSetups.analyticsSceneId))
    .where(and(
      inArray(locationSetups.virviSceneId, validIds),
      isNull(locationSetups.endedAt),
      gte(analyticsSessions.lastSeenAt, since),
    ))

  const byScene = new Map<string, Set<string>>()
  for (const r of rows) {
    let set = byScene.get(r.virviSceneId)
    if (!set) {
      set = new Set<string>()
      byScene.set(r.virviSceneId, set)
    }
    set.add(r.sessionId)
  }

  for (const id of validIds) {
    const analyticsCount = byScene.get(id)?.size ?? 0
    const roomCount = liveSceneRoomVisitors(id)
    counts.set(id, Math.max(analyticsCount, roomCount))
  }
  return counts
}

/** Load live status, visitor counts, presets, and active-preset elements for every scene linked to an event. */
export async function eventWorldsStatus(eventId: string, allowedSceneIds?: string[]): Promise<{
  worlds: EventWorldStatus[]
  aggregate: { totalVisitors: number; worldCount: number; deployedCount: number }
}> {
  if (!UUID_RE.test(eventId)) {
    return { worlds: [], aggregate: { totalVisitors: 0, worldCount: 0, deployedCount: 0 } }
  }
  const allowedSet = allowedSceneIds ? new Set(allowedSceneIds) : null
  if (allowedSet && allowedSet.size === 0) {
    return { worlds: [], aggregate: { totalVisitors: 0, worldCount: 0, deployedCount: 0 } }
  }
  const allLinks = await db
    .select({
      sceneId: scenes.id,
      sceneName: scenes.name,
      sceneThumbnailUrl: scenes.thumbnailUrl,
      activePreset: scenes.activePresetId,
    })
    .from(eventSceneLinks)
    .innerJoin(scenes, eq(eventSceneLinks.sceneId, scenes.id))
    .where(and(eq(eventSceneLinks.eventId, eventId), liveScene()))

  const links = allowedSet ? allLinks.filter((l) => allowedSet.has(l.sceneId)) : allLinks

  const sceneIds = links.map((l) => l.sceneId)
  if (sceneIds.length === 0) {
    return { worlds: [], aggregate: { totalVisitors: 0, worldCount: 0, deployedCount: 0 } }
  }

  const [visitorCounts, presetRows, deployments] = await Promise.all([
    liveVisitorCountsByScene(sceneIds),
    db
      .select({ id: scenePresets.id, sceneId: scenePresets.sceneId, name: scenePresets.name })
      .from(scenePresets)
      .where(inArray(scenePresets.sceneId, sceneIds)),
    db
      .select({
        sceneId: sceneDeployments.sceneId,
        platform: sceneDeployments.platform,
        status: sceneDeployments.status,
        deploymentType: sceneDeployments.deploymentType,
        createdAt: sceneDeployments.createdAt,
      })
      .from(sceneDeployments)
      .where(inArray(sceneDeployments.sceneId, sceneIds))
      .orderBy(desc(sceneDeployments.createdAt)),
  ])

  const activePresetIds = links.map((l) => l.activePreset).filter((id): id is string => !!id)
  const elementRows = activePresetIds.length
    ? await db
        .select({
          id: sceneElements.id,
          presetId: sceneElements.presetId,
          name: sceneElements.name,
          type: sceneElements.type,
          enabled: sceneElements.enabled,
        })
        .from(sceneElements)
        .where(inArray(sceneElements.presetId, activePresetIds))
    : []

  const latestDeploy = new Map<string, (typeof deployments)[number]>()
  for (const d of deployments) {
    if (!latestDeploy.has(d.sceneId)) latestDeploy.set(d.sceneId, d)
  }

  const presetsByScene = new Map<string, WorldPresetOption[]>()
  for (const p of presetRows) {
    const list = presetsByScene.get(p.sceneId) ?? []
    list.push({ id: p.id, name: p.name })
    presetsByScene.set(p.sceneId, list)
  }

  const elementsByPreset = new Map<string, WorldElementOption[]>()
  for (const el of elementRows) {
    const list = elementsByPreset.get(el.presetId) ?? []
    list.push({ id: el.id, name: el.name, type: el.type, enabled: el.enabled })
    elementsByPreset.set(el.presetId, list)
  }

  const worlds: EventWorldStatus[] = links.map((link) => {
    const deploy = latestDeploy.get(link.sceneId)
    const presets = presetsByScene.get(link.sceneId) ?? []
    const activePresetName = link.activePreset
      ? presets.find((p) => p.id === link.activePreset)?.name ?? null
      : null
    const elements = link.activePreset ? (elementsByPreset.get(link.activePreset) ?? []) : []

    return {
      sceneId: link.sceneId,
      sceneName: link.sceneName,
      sceneThumbnailUrl: link.sceneThumbnailUrl,
      platform: deploy?.platform || null,
      deploymentStatus: deploy?.status || null,
      deploymentType: deploy?.deploymentType || null,
      visitorCount: visitorCounts.get(link.sceneId) ?? 0,
      activePreset: link.activePreset,
      activePresetName,
      presets,
      elements,
    }
  })

  return {
    worlds,
    aggregate: {
      totalVisitors: worlds.reduce((sum, w) => sum + w.visitorCount, 0),
      worldCount: worlds.length,
      deployedCount: worlds.filter((w) => w.deploymentStatus === 'deployed').length,
    },
  }
}

/**
 * Fan out a cross-world live action to every target scene:
 *  1. Updates DB + publishes on the venue bus so live Colyseus VirviSceneRooms
 *     (Decentraland, Hyperfy, Virvi AR, dashboard) apply it immediately.
 *  2. Dispatches HTTP platform callbacks (Second Life / custom webhooks).
 */
export async function dispatchCrossWorldAction(
  eventId: string,
  sceneIds: string[],
  action: Record<string, unknown>,
): Promise<{ appliedScenes: string[] }> {
  const applied = new Set<string>()
  const type = typeof action.type === 'string' ? action.type : ''
  const validSceneIds = sceneIds.filter((id) => UUID_RE.test(id))

  if (!UUID_RE.test(eventId) || validSceneIds.length === 0) return { appliedScenes: [] }

  // Only target live (non-deleted) scenes
  const liveRows = await db
    .select({ id: scenes.id, activePresetId: scenes.activePresetId })
    .from(scenes)
    .where(and(inArray(scenes.id, validSceneIds), liveScene()))
  const liveIds = liveRows.map((r) => r.id)
  if (liveIds.length === 0) return { appliedScenes: [] }

  // 1. Preset switch (by presetId or by presetName across linked scenes)
  if (type === 'switch_preset' || type === 'scene_change_preset' || (type === '' && typeof action.presetId === 'string')) {
    const presetId = typeof action.presetId === 'string' && UUID_RE.test(action.presetId) ? action.presetId : null
    const presetName = typeof action.presetName === 'string' ? action.presetName.trim().toLowerCase() : null

    if (presetId || presetName) {
      const candidates = await db
        .select({ id: scenePresets.id, sceneId: scenePresets.sceneId, name: scenePresets.name })
        .from(scenePresets)
        .where(inArray(scenePresets.sceneId, liveIds))

      for (const sceneId of liveIds) {
        const match =
          (presetId ? candidates.find((p) => p.sceneId === sceneId && p.id === presetId) : undefined) ??
          (presetName ? candidates.find((p) => p.sceneId === sceneId && p.name.trim().toLowerCase() === presetName) : undefined)
        if (!match) continue

        await db
          .update(scenes)
          .set({ activePresetId: match.id, updatedAt: new Date() })
          .where(and(eq(scenes.id, sceneId), liveScene()))
        await publishVenueEvent({ type: 'preset_changed', sceneId, presetId: match.id })
        applied.add(sceneId)
      }
    }
  }

  // 2. Toggle element on active preset (by elementId or by elementName across linked scenes)
  if (type === 'toggle_element') {
    const elementId = typeof action.elementId === 'string' && UUID_RE.test(action.elementId) ? action.elementId : null
    const elementName = typeof action.elementName === 'string' ? action.elementName.trim().toLowerCase() : null
    const enabled = typeof action.enabled === 'boolean' ? action.enabled : true

    if (elementId || elementName) {
      const activePresets = liveRows.map((s) => s.activePresetId).filter((id): id is string => !!id)
      if (activePresets.length > 0) {
        const candidates = await db
          .select({
            id: sceneElements.id,
            presetId: sceneElements.presetId,
            name: sceneElements.name,
            type: sceneElements.type,
          })
          .from(sceneElements)
          .where(inArray(sceneElements.presetId, activePresets))

        for (const s of liveRows) {
          if (!s.activePresetId) continue
          const match =
            (elementId ? candidates.find((el) => el.presetId === s.activePresetId && el.id === elementId) : undefined) ??
            (elementName ? candidates.find((el) => el.presetId === s.activePresetId && el.name.trim().toLowerCase() === elementName) : undefined)
          if (!match) continue

          await db
            .update(sceneElements)
            .set({ enabled, updatedAt: new Date() })
            .where(eq(sceneElements.id, match.id))
          await publishElementChanged({
            sceneId: s.id,
            presetId: s.activePresetId,
            elementId: match.id,
            elementType: match.type,
            deleted: false,
          })
          applied.add(s.id)
        }
      }
    }
  }

  // 3. In-world announcement / moderator notice
  if (type === 'show_message' || type === 'scene_moderator_message') {
    const rawText = typeof action.text === 'string' ? action.text : typeof action.message === 'string' ? action.message : ''
    const text = rawText.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, MAX_BROADCAST_TEXT)
    if (text) {
      const color = typeof action.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(action.color) ? action.color : undefined
      const rawFont = typeof action.fontSize === 'number' ? action.fontSize : Number(action.fontSize)
      const fontSize = Number.isFinite(rawFont) && rawFont >= 8 && rawFont <= 128 ? Math.round(rawFont) : undefined

      await Promise.allSettled(
        liveIds.map(async (sceneId) => {
          await publishVenueEvent({ type: 'broadcast_message', sceneId, text, color, fontSize })
          applied.add(sceneId)
        }),
      )
    }
  }

  // 4. Non-WS platforms (Second Life / custom HTTP webhooks); spread user action first so action/eventId cannot be spoofed
  await Promise.allSettled(
    liveIds.map((sceneId) =>
      dispatchPlatformCallbacks(sceneId, {
        ...action,
        action: 'cross_world_update',
        eventId,
      }),
    ),
  )

  return { appliedScenes: [...applied] }
}
