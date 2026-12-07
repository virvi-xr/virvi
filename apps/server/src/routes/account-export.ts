import type { FastifyInstance } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { buildAccountExport } from '../services/export/account.js'
import { IMPORT_LIMITS, ImportError, importExport, readExport } from '../services/export/import.js'
import { config } from '../config.js'
import { utcStamp, zipFiles } from '../services/dcl/deployed-files.js'

/**
 * LIV-249: GET /api/me/export.zip — everything the signed-in account owns, as JSON and CSV with a SHA-256 manifest.
 * Only a person's own session can take it: not an API key, an in-world scene token or a guest.
 */
export default async function accountExportRoutes(app: FastifyInstance) {
  app.get('/api/me/export.zip', { preHandler: [authenticate], config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (request, reply) => {
    const u = request.user as { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string }
    if (!u.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.via) return reply.status(403).send({ error: 'account_required', message: 'Sign in to the dashboard to export your data.' })
    const files = await buildAccountExport(u.id)
    if (!files) return reply.status(404).send({ error: 'not_found' })
    return reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename="virvi-export-${utcStamp(new Date())}.zip"`)
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(zipFiles(files))
  })

  // POST /api/me/import — a Virvi export, imported as the signed-in account's own. Self-hosted servers only: moving
  // off virvi.io is what it's for, and virvi.io's own scenes come from its own export, not a file.
  app.register(async (scope) => {
    scope.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: IMPORT_LIMITS.zipBytes }, (_req, body, done) => done(null, body))
    scope.post('/api/me/import', { preHandler: [authenticate], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (config.mode === 'cloud') return reply.status(404).send({ error: 'not_found', message: 'Importing an export is for self-hosted Virvi servers.' })
      const u = request.user as { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; trial?: boolean; via?: string }
      if (!u.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.trial || u.via) return reply.status(403).send({ error: 'account_required', message: 'Sign in to the dashboard to import an export.' })
      if (!Buffer.isBuffer(request.body)) return reply.status(415).send({ error: 'zip_required', message: 'Send the export zip as application/zip.' })
      try {
        const result = await importExport(readExport(new Uint8Array(request.body)), u.id)
        return reply.send(result)
      } catch (e) {
        if (e instanceof ImportError) return reply.status(e.code === 'too_big' ? 413 : 400).send({ error: e.code, message: e.message })
        throw e
      }
    })
  })
}
