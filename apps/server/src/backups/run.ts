/**
 * LIV-248: running an account's backup. Each run builds the account's export (services/export/account.ts) and puts it in
 * the owner's bucket as `<prefix>virvi-export-<UTC time>.zip`, a new object every time, so older ones are kept until
 * the owner's own storage rules remove them. Due once a day; after a failure, again every 3 hours. The first failure in
 * a row puts a notice in the owner's bell; Settings always shows the last good backup and the last error.
 */
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { zipSync } from 'fflate'
import { db } from '../db/connection.js'
import { accountBackups, users } from '../db/schema.js'
import { buildAccountExport } from '../services/export/account.js'
import { notify } from '../notifications/notifications.js'
import { BackupError, openSecret, plainS3Error, writeBackupObject, type BackupTarget } from './store.js'

export const BACKUP_EVERY_MS = 24 * 3_600_000
export const RETRY_AFTER_FAILURE_MS = 3 * 3_600_000
export const BACKUP_SWEEP_MS = 15 * 60_000

const stamp = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-')
export const backupKey = (prefix: string, at: Date) => `${prefix}virvi-export-${stamp(at)}.zip`

type Row = typeof accountBackups.$inferSelect

export function targetOf(row: Row): BackupTarget {
  const secret = openSecret(row.secretEnc)
  if (secret === null) throw new BackupError('secret_unreadable', 'Virvi can no longer read the saved secret key. Enter it again in Settings.')
  return { endpoint: row.endpoint, bucket: row.bucket, region: row.region, prefix: row.prefix, accessKeyId: row.accessKeyId, secretAccessKey: secret }
}

/** Runs one account's backup now. Returns the row as it ends up. Never throws for a storage failure: it's recorded. */
export async function runBackup(userId: string, now = new Date()): Promise<Row | null> {
  const row = await db.query.accountBackups.findFirst({ where: eq(accountBackups.userId, userId) })
  if (!row) return null
  await db.update(accountBackups).set({ lastAttemptAt: now }).where(eq(accountBackups.userId, userId))
  try {
    const target = targetOf(row)
    const files = await buildAccountExport(userId, now)
    if (!files) throw new BackupError('no_account', 'The account is gone.')
    const zip = zipSync(Object.fromEntries(files), { level: 6, mtime: now })
    const key = backupKey(row.prefix, now)
    await writeBackupObject(target, key, zip, 'application/zip')
    const [done] = await db.update(accountBackups).set({ lastOkAt: now, lastOkKey: key, lastOkBytes: zip.byteLength, lastError: null, failures: 0, updatedAt: now })
      .where(eq(accountBackups.userId, userId)).returning()
    return done
  } catch (e) {
    const message = plainS3Error(e)
    const [failed] = await db.update(accountBackups).set({ lastError: message, failures: sql`${accountBackups.failures} + 1`, updatedAt: now })
      .where(eq(accountBackups.userId, userId)).returning()
    // The first failure in a row tells the owner; the ones after it don't repeat it
    if (failed?.failures === 1) await notify(userId, 'backup_failed', { error: message }).catch(() => {})
    return failed ?? null
  }
}

/** Claims due backups for active (non-suspended) accounts (one server each) and runs them. Returns how many ran. */
export async function sweepBackups(now = new Date()): Promise<number> {
  const dayAgo = new Date(now.getTime() - BACKUP_EVERY_MS)
  const retryAgo = new Date(now.getTime() - RETRY_AFTER_FAILURE_MS)
  const activeUsers = db.select({ id: users.id }).from(users).where(isNull(users.suspendedAt))
  const due = await db.update(accountBackups).set({ lastAttemptAt: now })
    .where(and(
      eq(accountBackups.enabled, true),
      inArray(accountBackups.userId, activeUsers),
      or(
        isNull(accountBackups.lastAttemptAt),
        and(eq(accountBackups.failures, 0), lt(accountBackups.lastAttemptAt, dayAgo)),
        and(sql`${accountBackups.failures} > 0`, lt(accountBackups.lastAttemptAt, retryAgo)),
      ),
    ))
    .returning({ userId: accountBackups.userId })
  for (const { userId } of due) await runBackup(userId, now)
  return due.length
}

export function startBackupSweep(): () => void {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try { await sweepBackups(new Date()) } catch (err) { console.error('[backups] sweep failed:', (err as Error)?.message) } finally { running = false }
  }
  const every = setInterval(run, BACKUP_SWEEP_MS)
  every.unref()
  return () => clearInterval(every)
}
