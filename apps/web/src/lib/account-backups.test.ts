import { describe, it, expect } from 'vitest'
import { backupStatusLines, type BackupStatus } from './account-backups'

const base = { configured: true as const, endpoint: 'https://x', bucket: 'b', region: 'auto', prefix: '', accessKeyId: 'K', enabled: true, lastAttemptAt: null, lastError: null, failures: 0 }

describe('backup status (LIV-248)', () => {
  it('shows the last good backup, any trouble, and when the next one is', () => {
    const s: BackupStatus = { ...base, lastOkAt: '2026-12-05T09:00:00Z', lastOkKey: 'virvi-export-2026-12-05T09-00-00Z.zip', lastOkBytes: 2_400_000, nextAt: '2026-12-06T09:00:00Z' }
    expect(backupStatusLines(s, Date.parse('2026-12-05T10:00:00Z'), 'en-US', 'UTC')).toEqual({
      ok: 'Last backup Dec 5, 2026, 9:00 AM (2.3 MB), saved as virvi-export-2026-12-05T09-00-00Z.zip',
      problem: null,
      next: 'Next backup: Dec 6, 2026, 9:00 AM.',
    })
    const failing: BackupStatus = { ...base, lastOkAt: null, lastOkKey: null, lastOkBytes: null, failures: 2, lastError: 'The storage refused the key.', nextAt: '2026-12-05T09:00:00Z' }
    expect(backupStatusLines(failing, Date.parse('2026-12-05T10:00:00Z'))).toMatchObject({ ok: 'No backup has run yet.', problem: 'The last 2 tries failed: The storage refused the key.', next: 'Next backup: within 15 minutes.' })
    expect(backupStatusLines({ configured: false })).toEqual({ ok: null, problem: null, next: null })
  })
})
