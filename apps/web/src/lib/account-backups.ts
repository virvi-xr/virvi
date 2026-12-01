/** LIV-248: automatic backups to the owner's own storage, as Settings shows them. */
export type BackupStatus =
  | { configured: false }
  | {
    configured: true
    endpoint: string; bucket: string; region: string; prefix: string; accessKeyId: string; enabled: boolean
    lastOkAt: string | null; lastOkKey: string | null; lastOkBytes: number | null
    lastAttemptAt: string | null; lastError: string | null; failures: number; nextAt: string | null
  }

const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`)

/** The status line: the last good backup, and the trouble if there is any. */
export function backupStatusLines(s: BackupStatus, now = Date.now(), locale?: string, timeZone?: string): { ok: string | null; problem: string | null; next: string | null } {
  if (!s.configured) return { ok: null, problem: null, next: null }
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone })
  const ok = s.lastOkAt ? `Last backup ${when(s.lastOkAt)}${s.lastOkBytes ? ` (${size(s.lastOkBytes)})` : ''}, saved as ${s.lastOkKey}` : 'No backup has run yet.'
  const problem = s.failures > 0 && s.lastError ? `The last ${s.failures === 1 ? 'try' : `${s.failures} tries`} failed: ${s.lastError}` : null
  const next = s.nextAt ? (Date.parse(s.nextAt) <= now ? 'Next backup: within 15 minutes.' : `Next backup: ${when(s.nextAt)}.`) : null
  return { ok, problem, next }
}
