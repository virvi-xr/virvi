import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { db } from '../src/db/connection.js'

/** LIV-34: listing_reports and whats_on_hidden are in entrypoint.sh's schema fallback, as schema.ts makes them. */
function fallbackSql(): string[] {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8')
  const start = sh.indexOf('node -e "')
  const end = sh.indexOf('" 2>&1 || echo "[virvi-server] SQL fallback had errors"')
  const script = execFileSync('bash', ['-c', `node() { printf '%s' "$2"; }; ${sh.slice(start, end + 1)}`], { encoding: 'utf8' })
  const at = script.indexOf("// What's on reports (LIV-34)")
  expect(at).toBeGreaterThan(-1)
  return [...script.slice(at, script.indexOf('} catch(e)', at)).matchAll(/await sql`([^`]*)`/g)].map((m) => m[1])
}

describe("entrypoint fallback: What's on reports (LIV-34)", () => {
  it('makes the tables and indexes as drizzle-kit does, and runs again harmlessly', async () => {
    const S = 'fallback_listing_reports'
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${S} CASCADE; CREATE SCHEMA ${S}`))
    await db.execute(sql.raw(`CREATE TABLE ${S}.users (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`))
    try {
      for (let i = 0; i < 2; i++) for (const q of fallbackSql()) await db.execute(sql.raw(`SET search_path TO ${S}, public; ${q}`))
      for (const table of ['listing_reports', 'whats_on_hidden']) {
        const cols = (schema: string) => db.execute(sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = ${table} ORDER BY column_name`)
        expect((await cols(S)).length).toBe(table === 'listing_reports' ? 9 : 5)
        expect(await cols(S)).toEqual(await cols('public'))
        const idx = (schema: string) => db.execute(sql`SELECT indexname, regexp_replace(indexdef, ' ON [a-z_]+\\.', ' ON ') AS def FROM pg_indexes WHERE schemaname = ${schema} AND tablename = ${table} ORDER BY indexname`)
        expect(await idx(S)).toEqual(await idx('public'))
      }
    } finally {
      await db.execute(sql.raw(`SET search_path TO public; DROP SCHEMA IF EXISTS ${S} CASCADE`))
    }
  })
})
