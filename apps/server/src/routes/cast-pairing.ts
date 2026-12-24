import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { bindSceneRequest } from '../auth/scene-binding.js'
import { isUuid } from '../auth/scene-from.js'
import { db } from '../db/connection.js'
import { locationSetups, scenes, worldCastRelays as relays } from '../db/schema.js'
import { verifyDclSceneRequest } from '../middleware/dcl-auth.js'
import { readGrant, relayRuntime, storeGrant } from '../streaming/cast-access.js'

// A signed request from the current deployment with the owner's wallet.
// No dashboard cookie, scene pass, guest, co-host or booking can supply keys.
export default async function castPairing(app: FastifyInstance) {
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, value, done) => done(null, value))
  app.route<{ Params: { setupId: string; part: string } }>({
    url: '/api/dcl/cast-relay/:setupId/:part', method: ['GET', 'POST'], bodyLimit: 1024,
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    async handler(request, reply) {
      reply.header('Cache-Control', 'private, no-store')
      const decline = () => reply.code(204).send()
      const { setupId, part } = request.params
      const runtime = relayRuntime()
      if (!runtime || !isUuid(setupId) || !/^[a-z][a-z0-9-]{0,47}$/.test(part)) return decline()
      const raw = request.method === 'POST' ? request.body : null
      if (request.method === 'POST' && (!raw || typeof raw !== 'string')) return decline()
      try {
        const signed = await verifyDclSceneRequest(request.method, request.url.split('?')[0], request.headers, raw as string | null)
        if (!signed.bodySigned || signed.scene.isGuest) return decline()
        const [row] = await db.select({ relay: relays, layout: locationSetups.worldLayout, sceneId: scenes.id })
          .from(relays).innerJoin(locationSetups, eq(relays.setupId, locationSetups.id))
          .innerJoin(scenes, eq(scenes.id, locationSetups.virviSceneId))
          .where(and(eq(relays.setupId, setupId), eq(relays.wallet, signed.wallet), eq(relays.ownerId, scenes.ownerId),
            isNull(locationSetups.endedAt), isNull(scenes.deletedAt)))
        if (!row?.layout || row.layout.world !== signed.scene.realm.serverName.toLowerCase()) return decline()
        const binding = await bindSceneRequest(signed.scene, signed.wallet)
        if (binding.sceneId !== row.sceneId || binding.worldPart?.setupId !== setupId || binding.worldPart.id !== part) return decline()
        const entity = signed.scene.sceneId
        const paired = readGrant(runtime.key, row.relay, part, entity)
        if (paired && row.relay.state !== 'failed' && row.relay.parts[part] !== 'failed') return decline()
        if (typeof raw !== 'string') return reply.send({ pair: true })
        if (!await storeGrant(row.relay, row.layout, part, entity, JSON.parse(raw))) return decline()
        return reply.send({ paired: true })
      } catch {
        // A deserialization or upstream error could contain a credential.
        return decline()
      }
    },
  })
}
