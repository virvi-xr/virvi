import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { sceneCollaborators, sceneRoles, scenes } from '../db/schema.js'
import type { Actor } from '../auth/actor.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { liveScene } from '../scenes/live.js'

export type ListedSceneRole = 'owner' | 'cohost' | 'editor' | 'viewer'

const ROLE_RANK: Record<ListedSceneRole, number> = {
  owner: 4,
  cohost: 3,
  editor: 2,
  viewer: 1,
}

function asListedRole(role: string): ListedSceneRole | null {
  if (role === 'owner' || role === 'cohost' || role === 'editor' || role === 'viewer') return role
  return null
}

/**
 * Lists all live scenes where `actor` is the owner, a collaborator, or holds an active
 * whole-scene `scene_roles` grant (by userId or any verified wallet), returning each scene
 * once with its highest ranked role (`owner > cohost > editor > viewer`).
 *
 * Area-scoped `tenant` grants are intentionally omitted here because whole-scene remote HUD
 * control is not granted to building tenants.
 */
export async function listScenesForActor(
  actor: Actor,
): Promise<Array<{ scene: typeof scenes.$inferSelect; role: ListedSceneRole }>> {
  if (!actor.userId || !actor.verified) return []

  const owned = await db
    .select()
    .from(scenes)
    .where(and(eq(scenes.ownerId, actor.userId), liveScene()))
    .orderBy(desc(scenes.updatedAt))

  const collabs = await db
    .select({ sceneId: sceneCollaborators.sceneId, role: sceneCollaborators.role })
    .from(sceneCollaborators)
    .where(eq(sceneCollaborators.userId, actor.userId))

  const wallets = new Set<string>(await verifiedWalletsOf(actor.userId))
  if (actor.wallet) wallets.add(actor.wallet.toLowerCase())
  const walletList = [...wallets]

  const roleRows = await db
    .select({ sceneId: sceneRoles.sceneId, role: sceneRoles.role })
    .from(sceneRoles)
    .where(
      and(
        isNull(sceneRoles.revokedAt),
        walletList.length > 0
          ? or(eq(sceneRoles.userId, actor.userId), inArray(sceneRoles.walletAddress, walletList))
          : eq(sceneRoles.userId, actor.userId),
      ),
    )

  const best = new Map<string, ListedSceneRole>()
  const consider = (sceneId: string, rawRole: string) => {
    const role = asListedRole(rawRole)
    if (!role) return
    const cur = best.get(sceneId)
    if (!cur || ROLE_RANK[role] > ROLE_RANK[cur]) best.set(sceneId, role)
  }

  for (const c of collabs) consider(c.sceneId, c.role)
  for (const r of roleRows) consider(r.sceneId, r.role)

  const ownedIds = new Set(owned.map((s) => s.id))
  const otherIds = [...best.keys()].filter((id) => !ownedIds.has(id))
  const others = otherIds.length
    ? await db
        .select()
        .from(scenes)
        .where(and(inArray(scenes.id, otherIds), liveScene()))
        .orderBy(desc(scenes.updatedAt))
    : []

  return [
    ...owned.map((scene) => ({ scene, role: 'owner' as const })),
    ...others.map((scene) => ({ scene, role: best.get(scene.id)! })),
  ]
}
