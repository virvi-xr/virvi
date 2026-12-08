import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres from 'postgres'
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from '../src/db/migrate.js'
import { declaredColumns } from '../src/db/schema-check.js'

function adminUrlAndDbUrl(dbName: string): { adminUrl: string; targetUrl: string } {
  const base = process.env.DATABASE_URL
  if (!base) throw new Error('DATABASE_URL must be set for migration tests')
  const parsed = new URL(base)
  const admin = new URL(base)
  admin.pathname = '/postgres'
  parsed.pathname = `/${dbName}`
  return { adminUrl: admin.toString(), targetUrl: parsed.toString() }
}

describe('versioned Drizzle migrations (LIV-258)', () => {
  const createdDbs: string[] = []
  const tempDirs: string[] = []

  async function makeScratchDb(): Promise<{ dbName: string; url: string }> {
    const dbName = `virvi_mig_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
    const { adminUrl, targetUrl } = adminUrlAndDbUrl(dbName)
    const admin = postgres(adminUrl, { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`CREATE DATABASE "${dbName}"`)
      createdDbs.push(dbName)
    } finally {
      await admin.end({ timeout: 5 })
    }
    return { dbName, url: targetUrl }
  }

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
    const base = process.env.DATABASE_URL
    if (!base || !createdDbs.length) return
    const admin = new URL(base)
    admin.pathname = '/postgres'
    const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} })
    try {
      for (const dbName of createdDbs.splice(0)) {
        await sql.unsafe(`
          SELECT pg_terminate_backend(pid)
          FROM pg_stat_activity
          WHERE datname = '${dbName}' AND pid <> pg_backend_pid()
        `).catch(() => {})
        await sql.unsafe(`DROP DATABASE IF EXISTS "${dbName}"`)
      }
    } finally {
      await sql.end({ timeout: 5 })
    }
  })

  it('passes drizzle-kit check cleanly with zero journal/snapshot drift', () => {
    const serverDir = join(DEFAULT_MIGRATIONS_FOLDER, '..')
    const out = execFileSync('npx', ['drizzle-kit', 'check'], { cwd: serverDir, encoding: 'utf8' })
    expect(out).toMatch(/Everything's fine/i)
  })

  it('applies 0000_baseline on an empty database, creates every declared column and venue constraint, and is idempotent', async () => {
    const { url } = await makeScratchDb()

    const first = await runMigrations({ databaseUrl: url, quiet: true })
    expect(first.adoptedBaseline).toBe(false)
    expect(first.appliedCount).toBeGreaterThanOrEqual(1)
    expect(first.totalMigrations).toBe(first.appliedCount)

    // Verify every single table.column declared in src/db/schema.ts exists in the freshly migrated DB
    const checkSql = postgres(url, { max: 1, onnotice: () => {} })
    try {
      const rows = await checkSql<Array<{ table_name: string; column_name: string }>>`
        SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
      `
      const have = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`))
      const missing = declaredColumns().map((c) => `${c.table}.${c.column}`).filter((k) => !have.has(k))
      expect(missing).toEqual([])

      // Verify venue exclusion constraint was also ensured
      const constraints = await checkSql<Array<{ conname: string }>>`
        SELECT conname FROM pg_constraint WHERE conname = 'bookings_no_overlap'
      `
      expect(constraints).toHaveLength(1)
    } finally {
      await checkSql.end({ timeout: 5 })
    }

    // Second run is a clean no-op
    const second = await runMigrations({ databaseUrl: url, quiet: true })
    expect(second.adoptedBaseline).toBe(false)
    expect(second.appliedCount).toBe(0)
    expect(second.totalMigrations).toBe(first.totalMigrations)
  })

  it('adopts baseline safely on an existing pre-migration database and applies subsequent migrations', async () => {
    const { url } = await makeScratchDb()

    // Simulate an existing production database created via drizzle-kit push (all tables exist, NO drizzle schema)
    const baselineSql = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0000_baseline.sql'), 'utf8')
    const setup = postgres(url, { max: 1, onnotice: () => {} })
    try {
      for (const stmt of baselineSql.split('--> statement-breakpoint')) {
        const trimmed = stmt.trim()
        if (trimmed) await setup.unsafe(trimmed)
      }
      // Insert a real row to prove adoption preserves existing data
      await setup`INSERT INTO users (display_name, email) VALUES ('Existing Creator', 'existing@virvi.test')`
    } finally {
      await setup.end({ timeout: 5 })
    }

    const baseJournal = JSON.parse(readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'))
    const expectedTotal = baseJournal.entries.length
    const adopted = await runMigrations({ databaseUrl: url, quiet: true })
    expect(adopted.adoptedBaseline).toBe(true)
    expect(adopted.appliedCount).toBe(expectedTotal - 1)
    expect(adopted.totalMigrations).toBe(expectedTotal)

    // Verify existing data survived untouched
    const verify = postgres(url, { max: 1, onnotice: () => {} })
    try {
      const users = await verify<Array<{ email: string }>>`SELECT email FROM users`
      expect(users.map((u) => u.email)).toEqual(['existing@virvi.test'])
    } finally {
      await verify.end({ timeout: 5 })
    }

    // Now add a synthetic follow-up migration in a temporary copy of drizzle/ and verify ONLY the new migration runs
    const copyDir = mkdtempSync(join(tmpdir(), 'virvi-drizzle-'))
    tempDirs.push(copyDir)
    cpSync(DEFAULT_MIGRATIONS_FOLDER, copyDir, { recursive: true })
    const journalPath = join(copyDir, 'meta', '_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    const nextIdx = journal.entries.length
    const nextTag = `${String(nextIdx).padStart(4, '0')}_test_followup`
    const nextWhen = Number(journal.entries[journal.entries.length - 1].when) + 1000
    journal.entries.push({
      idx: nextIdx,
      version: '7',
      when: nextWhen,
      tag: nextTag,
      breakpoints: true,
    })
    writeFileSync(journalPath, JSON.stringify(journal, null, 2))
    writeFileSync(
      join(copyDir, `${nextTag}.sql`),
      'CREATE TABLE IF NOT EXISTS "migration_smoke_check" ("id" serial PRIMARY KEY NOT NULL);\n',
    )

    const followup = await runMigrations({ databaseUrl: url, migrationsFolder: copyDir, quiet: true })
    expect(followup.adoptedBaseline).toBe(false)
    expect(followup.appliedCount).toBe(1)
    expect(followup.totalMigrations).toBe(expectedTotal + 1)

    const verify2 = postgres(url, { max: 1, onnotice: () => {} })
    try {
      const [{ exists }] = await verify2<Array<{ exists: boolean }>>`
        SELECT to_regclass('public.migration_smoke_check') IS NOT NULL AS exists
      `
      expect(exists).toBe(true)
    } finally {
      await verify2.end({ timeout: 5 })
    }
  })

  it('refuses to adopt an incomplete pre-migration database and names the missing columns', async () => {
    const { url } = await makeScratchDb()
    const setup = postgres(url, { max: 1, onnotice: () => {} })
    try {
      await setup`CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid())`
    } finally {
      await setup.end({ timeout: 5 })
    }

    await expect(runMigrations({ databaseUrl: url, quiet: true })).rejects.toThrow(/missing .* schema column/i)
  })

  it('serializes concurrent migration boots safely via Postgres advisory lock', async () => {
    const { url } = await makeScratchDb()
    const [a, b] = await Promise.all([
      runMigrations({ databaseUrl: url, quiet: true }),
      runMigrations({ databaseUrl: url, quiet: true }),
    ])
    expect(a.appliedCount + b.appliedCount).toBe(a.totalMigrations)
    expect(a.totalMigrations).toBe(b.totalMigrations)
  })
})
