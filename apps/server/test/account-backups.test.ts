import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { accountBackups, notifications, users } from '../src/db/schema.js'
import { BackupError, checkTarget, openSecret, setBackupWriter, type BackupTarget } from '../src/backups/store.js'
import { backupKey, sweepBackups } from '../src/backups/run.js'
import { readExport } from '../src/services/export/import.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-248: automatic backups to storage the owner runs. */
describe('account backups', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const cfg = config as { mode: string }
  const savedMode = cfg.mode
  /** What the fake bucket holds, by key, and whether it's refusing writes. */
  let bucket: Map<string, { body: Uint8Array; target: BackupTarget }>
  let refuse: Error | null
  beforeEach(async () => {
    await resetDb()
    cfg.mode = 'cloud'
    bucket = new Map()
    refuse = null
    setBackupWriter(async (target, key, body) => {
      if (refuse) throw refuse
      bucket.set(key, { body, target })
    })
    app = await testApp()
  })
  afterEach(async () => { cfg.mode = savedMode; setBackupWriter(null); await app.close() })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const SETTINGS = { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'my-virvi', region: '', prefix: 'virvi', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'SECRET-VALUE-123' }
  const put = (u: TestUser, body: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/me/backup', headers: as(u), payload: body })

  it('saves settings only once it can write there, seals the secret, and never shows it', async () => {
    const u = await createUser()
    refuse = Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } })
    const no = await put(u, SETTINGS)
    expect(no.statusCode).toBe(400)
    expect(no.json().message).toBe('The key may not write to this bucket. Give it permission to put objects there.')
    expect(await db.select().from(accountBackups)).toHaveLength(0)

    refuse = null
    const ok = await put(u, SETTINGS)
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toMatchObject({ configured: true, bucket: 'my-virvi', region: 'auto', prefix: 'virvi/', accessKeyId: 'AKIDEXAMPLE', lastOkAt: null })
    expect(ok.body).not.toContain('SECRET-VALUE-123')
    expect([...bucket.keys()]).toEqual(['virvi/virvi-backup-check.txt'])
    const [row] = await db.select().from(accountBackups)
    expect(row.secretEnc).not.toContain('SECRET-VALUE-123')
    expect(openSecret(row.secretEnc)).toBe('SECRET-VALUE-123')
    const got = await app.inject({ method: 'GET', url: '/api/me/backup', headers: as(u) })
    expect(got.body).not.toContain('SECRET')

    // Changing only the folder keeps the saved secret; a new key ID or endpoint needs its own
    expect((await put(u, { ...SETTINGS, prefix: 'other', secretAccessKey: undefined })).statusCode).toBe(200)
    expect(bucket.get('other/virvi-backup-check.txt')!.target.secretAccessKey).toBe('SECRET-VALUE-123')
    expect((await put(u, { ...SETTINGS, accessKeyId: 'NEWKEY', secretAccessKey: undefined })).json().error).toBe('bad_secret')
    expect((await put(u, { ...SETTINGS, endpoint: 'https://other.r2.cloudflarestorage.com', secretAccessKey: undefined })).json().error).toBe('bad_secret')
    expect((await put(u, { ...SETTINGS, secretAccessKey: 'bad\r\nsecret' })).json().error).toBe('bad_secret')
  })

  it('backs up now as a dated export that restores, and records it', async () => {
    const u = await createUser({ name: 'Ada' })
    await createScene(u, 'Gallery')
    await put(u, SETTINGS)
    const res = await app.inject({ method: 'POST', url: '/api/me/backup/run', headers: as(u) })
    expect(res.statusCode).toBe(200)
    const v = res.json()
    expect(v.lastOkKey).toMatch(/^virvi\/virvi-export-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.zip$/)
    expect(v).toMatchObject({ lastError: null, failures: 0 })
    // What landed is a whole export: every file matches the manifest (the same check import and virvi-recover make)
    const files = readExport(bucket.get(v.lastOkKey)!.body)
    expect(JSON.parse(files.get('manifest.json') ?? '{}').counts ?? JSON.parse(files.get('account.json')!)).toBeTruthy()
    expect([...files.keys()].some((f) => /^scenes\/.+\/scene\.json$/.test(f))).toBe(true)
    expect(v.lastOkBytes).toBe(bucket.get(v.lastOkKey)!.body.byteLength)
  })

  it('tells the owner once when backups start failing, retries every 3 hours, and runs daily when well', async () => {
    const u = await createUser()
    await put(u, SETTINGS)
    const T = new Date('2026-12-05T00:00:00Z')
    const h = (n: number) => new Date(T.getTime() + n * 3_600_000)
    expect(await sweepBackups(T)).toBe(1) // never run: due at once
    expect(await sweepBackups(h(23))).toBe(0)
    refuse = Object.assign(new Error('x'), { name: 'NoSuchBucket' })
    expect(await sweepBackups(h(24.02))).toBe(1)
    let [row] = await db.select().from(accountBackups)
    expect(row).toMatchObject({ failures: 1, lastError: "The bucket wasn't found. Check its name and the storage address." })
    expect(await sweepBackups(h(26.9))).toBe(0)
    expect(await sweepBackups(h(27.1))).toBe(1) // 3 hours after the failure
    ;[row] = await db.select().from(accountBackups)
    expect(row.failures).toBe(2)
    const bell = await db.select().from(notifications).where(eq(notifications.userId, u.id))
    expect(bell.map((n) => n.kind)).toEqual(['backup_failed']) // once, not per failure
    refuse = null
    expect(await sweepBackups(h(30.2))).toBe(1)
    ;[row] = await db.select().from(accountBackups)
    expect(row).toMatchObject({ failures: 0, lastError: null })
    expect(row.lastOkAt).toEqual(h(30.2))
  })

  it("refuses addresses that aren't on the public internet, on virvi.io", async () => {
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'http://acct.example.com' })).toThrow(/must start with https/)
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'https://10.0.0.5:9000' })).toThrow(/public internet/)
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'https://[::1]' })).toThrow(/public internet/)
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'https://localhost:9000' })).toThrow(/public internet/)
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'https://metadata.google.internal' })).toThrow(/public internet/)
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'https://nas.local' })).toThrow(/public internet/)
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'https://user:pw@acct.example.com' })).toThrow(/no name, password/)
    expect(() => checkTarget({ ...SETTINGS, endpoint: `https://acct.example.com/${'a'.repeat(500)}` })).toThrow(BackupError)
    expect(() => checkTarget({ ...SETTINGS, endpoint: 'https://acct.example.com/\x07bad' })).toThrow(BackupError)
    expect(() => checkTarget({ ...SETTINGS, bucket: 'NO' })).toThrow(BackupError)
    expect(() => checkTarget({ ...SETTINGS, prefix: '../up' })).toThrow(/folder name/)
    expect(() => checkTarget({ ...SETTINGS, prefix: 'a/./b' })).toThrow(/folder name/)
    expect(() => checkTarget({ ...SETTINGS, prefix: 'a//b' })).toThrow(/folder name/)
    expect(() => checkTarget({ ...SETTINGS, accessKeyId: 'AKID\r\nINJECT' })).toThrow(BackupError)
    // A name that resolves to this machine is refused when the real writer connects
    setBackupWriter(null)
    const u = await createUser()
    const res = await put(u, { ...SETTINGS, endpoint: 'https://localhost:9' })
    expect(res.statusCode).toBe(400)
    expect(res.json().message).toBe("That storage address isn't on the public internet.")
    // A self-hosted server may back up to its own network, plain http included
    cfg.mode = 'single'
    expect(checkTarget({ ...SETTINGS, endpoint: 'http://10.0.0.5:9000' }).endpoint).toBe('http://10.0.0.5:9000')
  })

  it("is for a person's own session, and stopping forgets the key", async () => {
    expect((await app.inject({ method: 'GET', url: '/api/me/backup' })).statusCode).toBe(401)
    const u = await createUser()
    const putRes = await put(u, SETTINGS)
    expect(putRes.headers['cache-control']).toBe('private, no-store')
    expect((await app.inject({ method: 'DELETE', url: '/api/me/backup', headers: as(u) })).json()).toEqual({ configured: false })
    expect(await db.select().from(accountBackups)).toHaveLength(0)
    expect((await app.inject({ method: 'POST', url: '/api/me/backup/run', headers: as(u) })).statusCode).toBe(404)
    expect(backupKey('p/', new Date('2026-12-05T01:02:03.456Z'))).toBe('p/virvi-export-2026-12-05T01-02-03Z.zip')
  })

  it('skips suspended accounts during scheduled backup sweeps', async () => {
    const u = await createUser()
    await put(u, SETTINGS)
    bucket.clear()

    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, u.id))
    const T = new Date('2026-12-06T00:00:00Z')
    expect(await sweepBackups(T)).toBe(0)
    expect(bucket.size).toBe(0)

    await db.update(users).set({ suspendedAt: null }).where(eq(users.id, u.id))
    expect(await sweepBackups(T)).toBe(1)
    expect(bucket.size).toBe(1)
  })
})
