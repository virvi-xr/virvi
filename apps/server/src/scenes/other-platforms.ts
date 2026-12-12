import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { arSpaces, hyperfyWorlds, secondLifePairings } from '../db/schema.js'

export type OtherPlatform = 'hyperfy' | 'second_life' | 'ar'

/**
 * The platforms other than Decentraland a scene is linked to, each by an owner's explicit step: a Hyperfy world
 * connected to it (not ended), an approved Second Life pairing (not revoked), an AR space. The Decentraland
 * "finish setup" guidance (the dashboard card, the MCP `nextSteps`) stays quiet for a scene with any of these.
 */
export async function otherPlatformsOf(sceneId: string): Promise<OtherPlatform[]> {
  const [hyperfy, sl, ar] = await Promise.all([
    db.select({ id: hyperfyWorlds.id }).from(hyperfyWorlds).where(and(eq(hyperfyWorlds.sceneId, sceneId), isNull(hyperfyWorlds.endedAt))).limit(1),
    db.select({ id: secondLifePairings.id }).from(secondLifePairings)
      .where(and(eq(secondLifePairings.sceneId, sceneId), isNotNull(secondLifePairings.approvedAt), isNull(secondLifePairings.revokedAt))).limit(1),
    db.select({ id: arSpaces.id }).from(arSpaces).where(eq(arSpaces.sceneId, sceneId)).limit(1),
  ])
  const out: OtherPlatform[] = []
  if (hyperfy.length) out.push('hyperfy')
  if (sl.length) out.push('second_life')
  if (ar.length) out.push('ar')
  return out
}
