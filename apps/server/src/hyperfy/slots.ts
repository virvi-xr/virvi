import { and, count, eq, isNull, notInArray } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { hyperfyWorlds } from '../db/schema.js'
import { config } from '../config.js'
import { entitlements } from '../billing/entitlements.js'

/**
 * A user's hosted-world slots. Hosted worlds that are provisioning or running count; failed worlds (already cleaned
 * up), ended, purged and self-run worlds don't. Pass a transaction to count inside it. `limit` is the effective one:
 * Infinity when every feature is unlocked (self-hosted), else the user's entitlements.
 */
export async function hostedWorldSlots(userId: string, executor: Pick<typeof db, 'select'> = db): Promise<{ used: number; limit: number }> {
  const [{ used }] = await executor
    .select({ used: count() })
    .from(hyperfyWorlds)
    .where(
      and(
        eq(hyperfyWorlds.ownerId, userId),
        eq(hyperfyWorlds.kind, 'hosted'),
        isNull(hyperfyWorlds.purgedAt),
        notInArray(hyperfyWorlds.status, ['ended', 'failed']),
      ),
    )
  const { limits } = await entitlements(userId)
  return { used, limit: config.allFeaturesUnlocked ? Infinity : limits.hyperfyInstances }
}
