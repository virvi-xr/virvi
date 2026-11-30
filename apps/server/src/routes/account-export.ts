import type { FastifyInstance } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { buildAccountExport } from '../services/export/account.js'
import { utcStamp, zipFiles } from '../services/dcl/deployed-files.js'

/**
 * LIV-249: GET /api/me/export.zip — everything the signed-in account owns, as JSON and CSV with a SHA-256 manifest.
 * Only a person's own session can take it: not an API key, an in-world scene token or a guest.
 */
export default async function accountExportRoutes(app: FastifyInstance) {
  app.get('/api/me/export.zip', { preHandler: [authenticate], config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (request, reply) => {
    const u = request.user as { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean }
    if (!u.id || u.guest || u.kind === 'scene' || u.viaApiKey) return reply.status(403).send({ error: 'account_required', message: 'Sign in to the dashboard to export your data.' })
    const files = await buildAccountExport(u.id)
    if (!files) return reply.status(404).send({ error: 'not_found' })
    return reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename="virvi-export-${utcStamp(new Date())}.zip"`)
      .header('Cache-Control', 'private, no-store')
      .send(zipFiles(files))
  })
}
