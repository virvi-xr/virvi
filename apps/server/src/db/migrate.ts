import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import postgres from 'postgres'
import * as schema from './schema.js'
import { ensureVenueConstraints } from './venue-constraints.js'

/** Session-level Postgres advisory lock key so concurrent boots/deploys serialize cleanly. */
const MIGRATION_LOCK_KEY = 874129301

export const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url))

interface JournalEntry {
  idx: number
  version: string
  when: number
  tag: string
  breakpoints: boolean
}

export interface MigrationRunOptions {
  /** Override DATABASE_URL (used by tests running against an isolated database). */
  databaseUrl?: string
  /** Override migrations folder (defaults to `apps/server/drizzle`). */
  migrationsFolder?: string
  /** Override Drizzle tracking schema (defaults to `drizzle`). */
  migrationsSchema?: string
  /** Override Drizzle tracking table (defaults to `__drizzle_migrations`). */
  migrationsTable?: string
  /** Silence routine progress logs (useful in tests). */
  quiet?: boolean
}

export interface MigrationRunResult {
  adoptedBaseline: boolean
  appliedCount: number
  totalMigrations: number
}

function readJournal(migrationsFolder: string): { entries: JournalEntry[] } {
  const journalPath = `${migrationsFolder}/meta/_journal.json`
  if (!existsSync(journalPath)) {
    throw new Error(`Drizzle migration journal not found at ${journalPath}`)
  }
  return JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: JournalEntry[] }
}

function declaredPublicColumns(): string[] {
  const out: string[] = []
  for (const v of Object.values(schema)) {
    if (!(v instanceof PgTable)) continue
    const t = getTableConfig(v)
    if (t.schema && t.schema !== 'public') continue
    for (const c of t.columns) out.push(`${t.name}.${c.name}`)
  }
  return out
}

/**
 * Runs versioned Drizzle SQL migrations (`apps/server/drizzle/`) under a Postgres
 * advisory lock, then idempotently ensures the venue `btree_gist` exclusion constraint.
 *
 * Pre-migration adoption: if a database already has Virvi's tables (created previously
 * via `drizzle-kit push`) and has zero rows in `drizzle.__drizzle_migrations`:
 * - When every table/column declared in `schema.ts` is already present, `0000_baseline`
 *   is adopted into `drizzle.__drizzle_migrations` without re-running `CREATE TABLE`,
 *   and any subsequent `0001+` migrations are applied normally.
 * - When columns are missing on a pre-migration database, the runner fails clearly
 *   instead of risking silent drift or partial DDL.
 */
export async function runMigrations(opts: MigrationRunOptions = {}): Promise<MigrationRunResult> {
  const databaseUrl = opts.databaseUrl ?? process.env.DATABASE_URL
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run database migrations')
  }
  const migrationsFolder = opts.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER
  const migrationsSchema = opts.migrationsSchema ?? 'drizzle'
  const migrationsTable = opts.migrationsTable ?? '__drizzle_migrations'
  const IDENT = /^[a-z_][a-z0-9_]*$/i
  if (!IDENT.test(migrationsSchema) || !IDENT.test(migrationsTable)) {
    throw new Error('Invalid migrationsSchema or migrationsTable identifier')
  }
  const log = opts.quiet ? () => {} : (msg: string) => console.log(msg)

  const journal = readJournal(migrationsFolder)
  if (!journal.entries.length) {
    throw new Error(`Drizzle migration journal at ${migrationsFolder} has no entries`)
  }

  // Dedicated single connection so pg_advisory_lock / pg_advisory_unlock stay on the same session.
  const client = postgres(databaseUrl, { max: 1, connect_timeout: 15, onnotice: () => {} })
  let locked = false
  try {
    await client`SELECT 1`
    log('[virvi-server] Database connection verified')

    await client`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`
    locked = true

    // Ensure tracking schema/table match Drizzle's exact dialect.migrate() layout.
    await client.unsafe(`CREATE SCHEMA IF NOT EXISTS "${migrationsSchema}"`)
    await client.unsafe(`
      CREATE TABLE IF NOT EXISTS "${migrationsSchema}"."${migrationsTable}" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `)

    const beforeRows = await client.unsafe<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM "${migrationsSchema}"."${migrationsTable}"`,
    )
    let beforeCount = Number(beforeRows[0]?.count ?? 0)
    let adoptedBaseline = false

    // Existing pre-migration database detection (migrating from drizzle-kit push -> versioned migrations).
    if (beforeCount === 0) {
      const [{ hasUsers }] = await client<Array<{ hasUsers: boolean }>>`
        SELECT to_regclass('public.users') IS NOT NULL AS "hasUsers"
      `
      if (hasUsers) {
        const baseline = journal.entries[0]
        const snapshotPath = `${migrationsFolder}/meta/${String(baseline.idx).padStart(4, '0')}_snapshot.json`
        let requiredCols: string[]
        if (existsSync(snapshotPath)) {
          const snap = JSON.parse(readFileSync(snapshotPath, 'utf8')) as {
            tables?: Record<string, { name?: string; schema?: string; columns?: Record<string, { name?: string }> }>
          }
          requiredCols = []
          for (const tbl of Object.values(snap.tables ?? {})) {
            if (tbl.schema && tbl.schema !== 'public') continue
            if (!tbl.name) continue
            for (const col of Object.values(tbl.columns ?? {})) {
              if (col.name) requiredCols.push(`${tbl.name}.${col.name}`)
            }
          }
        } else {
          requiredCols = declaredPublicColumns()
        }
        const existingRows = await client<Array<{ table_name: string; column_name: string }>>`
          SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
        `
        const have = new Set(existingRows.map((r) => `${r.table_name}.${r.column_name}`))
        const missing = requiredCols.filter((c) => !have.has(c))
        if (missing.length > 0) {
          const sample = missing.slice(0, 10).join(', ')
          const more = missing.length > 10 ? ` and ${missing.length - 10} more` : ''
          throw new Error(
            `Existing pre-migration database is missing ${missing.length} schema column(s) (${sample}${more}). ` +
              `Run one-time legacy sync (node apps/server/scripts/pre-push-upgrade.mjs && npx drizzle-kit push) before adopting versioned migrations.`,
          )
        }
        const baselineSql = readFileSync(`${migrationsFolder}/${baseline.tag}.sql`, 'utf8')
        const baselineHash = createHash('sha256').update(baselineSql).digest('hex')
        await client.unsafe(
          `INSERT INTO "${migrationsSchema}"."${migrationsTable}" ("hash", "created_at") VALUES ($1, $2)`,
          [baselineHash, baseline.when],
        )
        adoptedBaseline = true
        beforeCount = 1
        log(`[virvi-server] Adopted baseline migration ${baseline.tag} on existing database`)
      }
    }

    const migrationDb = drizzle(client)
    await migrate(migrationDb, {
      migrationsFolder,
      migrationsSchema,
      migrationsTable,
    })

    const afterRows = await client.unsafe<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM "${migrationsSchema}"."${migrationsTable}"`,
    )
    const afterCount = Number(afterRows[0]?.count ?? 0)
    const appliedCount = Math.max(0, afterCount - beforeCount)
    if (appliedCount > 0) {
      log(`[virvi-server] Applied ${appliedCount} versioned migration(s) (${afterCount} total)`)
    } else {
      log(`[virvi-server] Schema up to date (${afterCount} migration(s) recorded)`)
    }

    try {
      await ensureVenueConstraints(async (q) => {
        await client.unsafe(q)
      })
      log('[virvi-server] Venue constraints ensured')
    } catch (err) {
      // Log loudly without aborting boot (matches prior contract when btree_gist isn't permitted).
      console.error(
        `[virvi-server] Venue constraints could not be ensured — double-booking protection is OFF: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    return { adoptedBaseline, appliedCount, totalMigrations: afterCount }
  } finally {
    if (locked) {
      await client`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.catch(() => {})
    }
    await client.end({ timeout: 5 }).catch(() => {})
  }
}

// Allow running as a standalone CLI (`node dist/db/migrate.js` or `tsx src/db/migrate.ts`)
const isMainModule = process.argv[1]?.endsWith('migrate.ts') || process.argv[1]?.endsWith('migrate.js')
if (isMainModule) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[virvi-server] Migration failed:', err)
      process.exit(1)
    })
}
