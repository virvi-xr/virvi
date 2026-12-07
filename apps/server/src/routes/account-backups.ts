import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { accountBackups } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { BackupError, checkTarget, openSecret, plainS3Error, sealSecret, writeBackupObject } from '../backups/store.js'
import { BACKUP_EVERY_MS, RETRY_AFTER_FAILURE_MS, runBackup } from '../backups/run.js'

/**
 * LIV-248: automatic backups to the owner's own storage.
 * GET /api/me/backup, PUT /api/me/backup (checks it can write there first), DELETE /api/me/backup (stops them),
 * POST /api/me/backup/run (one now). A person's own session only: not an API key, scene token, guest or trial.
 */
type Row = typeof accountBackups.$inferSelect

export function backupView(row: Row | undefined) {
  if (!row) return { configured: false as const }
  const next = row.lastAttemptAt ? new Date(row.lastAttemptAt.getTime() + (row.failures ? RETRY_AFTER_FAILURE_MS : BACKUP_EVERY_MS)) : null
  return {
    configured: true as const,
    endpoint: row.endpoint, bucket: row.bucket, region: row.region, prefix: row.prefix, accessKeyId: row.accessKeyId,
    enabled: row.enabled,
    lastOkAt: row.lastOkAt?.toISOString() ?? null, lastOkKey: row.lastOkKey, lastOkBytes: row.lastOkBytes,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null, lastError: row.lastError, failures: row.failures,
    nextAt: row.enabled ? next?.toISOString() ?? null : null,
  }
}

export default async function accountBackupRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const me = (request: FastifyRequest, reply: FastifyReply): string | null => {
    const u = request.user as { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; trial?: boolean; via?: string }
    if (!u.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.trial || u.via) {
      void reply.status(403).send({ error: 'account_required', message: 'Sign in to the dashboard to set up backups.' })
      return null
    }
    return u.id
  }
  const rowOf = (userId: string) => db.query.accountBackups.findFirst({ where: eq(accountBackups.userId, userId) })

  app.get('/api/me/backup', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = me(request, reply)
    if (!userId) return
    return backupView(await rowOf(userId))
  })

  app.put<{ Body: Record<string, unknown> }>('/api/me/backup', { preHandler: [authenticate], config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (request, reply) => {
    const userId = me(request, reply)
    if (!userId) return
    const body = request.body ?? {}
    try {
      const t = checkTarget(body)
      const existing = await rowOf(userId)
      // A new secret, or the saved one when only non-credential settings changed (endpoint and key ID stayed the same)
      const typed = typeof body.secretAccessKey === 'string' ? body.secretAccessKey.trim() : ''
      const kept = !typed && existing && existing.accessKeyId === t.accessKeyId && existing.endpoint === t.endpoint
        ? openSecret(existing.secretEnc)
        : null
      const secret = typed || kept
      if (!secret) throw new BackupError('bad_secret', 'Enter the secret access key.')
      if (secret.length > 500 || /[\x00-\x1f\x7f]/.test(secret)) throw new BackupError('bad_secret', 'Enter a valid secret access key.')
      // Proven before it's saved: a small note, overwritten each time
      try {
        await writeBackupObject({ ...t, secretAccessKey: secret }, `${t.prefix}virvi-backup-check.txt`, new TextEncoder().encode('Virvi can write backups here.\n'), 'text/plain')
      } catch (e) {
        throw new BackupError('write_failed', plainS3Error(e))
      }
      const now = new Date()
      const values = { ...t, secretEnc: sealSecret(secret), enabled: true, lastError: null, failures: 0, updatedAt: now }
      const [row] = await db.insert(accountBackups).values({ userId, ...values })
        .onConflictDoUpdate({ target: accountBackups.userId, set: values }).returning()
      return backupView(row)
    } catch (e) {
      if (e instanceof BackupError) return reply.status(400).send({ error: e.code, message: e.message })
      throw e
    }
  })

  app.delete('/api/me/backup', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = me(request, reply)
    if (!userId) return
    // Forgets the settings and the sealed key; backups already in the bucket are the owner's and stay
    await db.delete(accountBackups).where(eq(accountBackups.userId, userId))
    return { configured: false }
  })

  app.post('/api/me/backup/run', { preHandler: [authenticate], config: { rateLimit: { max: 6, timeWindow: '1 hour' } } }, async (request, reply) => {
    const userId = me(request, reply)
    if (!userId) return
    const row = await runBackup(userId)
    if (!row) return reply.status(404).send({ error: 'not_configured', message: 'Set up backups first.' })
    return backupView(row)
  })
}
