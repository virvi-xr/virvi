import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { hyperfyWorlds, secondLifePairings } from '../db/schema.js'

export type OtherPlatform = 'hyperfy' | 'second_life'

/**
 * The platforms other than Decentraland a scene is linked to, each by an owner's explicit step: a Hyperfy world
 * connected to it (not ended), an approved Second Life pairing (not revoked). The Decentraland "finish setup" guidance
 * (the dashboard card, the MCP `nextSteps`) stays quiet for a scene with either. An AR space doesn't count: a
 * Decentraland scene with an AR space and no destination yet still needs the guidance.
 */
export async function otherPlatformsOf(sceneId: string): Promise<OtherPlatform[]> {
  const [hyperfy, sl] = await Promise.all([
    db.select({ id: hyperfyWorlds.id }).from(hyperfyWorlds).where(and(eq(hyperfyWorlds.sceneId, sceneId), isNull(hyperfyWorlds.endedAt))).limit(1),
    db.select({ id: secondLifePairings.id }).from(secondLifePairings)
      .where(and(eq(secondLifePairings.sceneId, sceneId), isNotNull(secondLifePairings.approvedAt), isNull(secondLifePairings.revokedAt))).limit(1),
  ])
  const out: OtherPlatform[] = []
  if (hyperfy.length) out.push('hyperfy')
  if (sl.length) out.push('second_life')
  return out
}
