import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { db } from '../src/db/connection.js'

/** LIV-90: the event aggregation tables are in entrypoint.sh's schema fallback, the same as schema.ts makes them. */
function fallbackSql(): string[] {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8')
  const start = sh.indexOf('node -e "')
  const end = sh.indexOf('" 2>&1 || echo "[virvi-server] SQL fallback had errors"')
  const script = execFileSync('bash', ['-c', `node() { printf '%s' "$2"; }; ${sh.slice(start, end + 1)}`], { encoding: 'utf8' })
  const at = script.indexOf('// Event aggregation (LIV-90)')
  expect(at).toBeGreaterThan(-1)
  return [...script.slice(at, script.indexOf('} catch(e)', at)).matchAll(/await sql`([^`]*)`/g)].map((m) => m[1])
}

describe('entrypoint fallback: event_feeds, external_events (LIV-90)', () => {
  it('makes the tables and indexes as drizzle-kit does, and runs again harmlessly', async () => {
    const S = 'fallback_external_events'
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${S} CASCADE; CREATE SCHEMA ${S}`))
    try {
      // events is older than this block: a bare copy stands in for it, so the block's columns land in the test schema
      await db.execute(sql.raw(`CREATE TABLE ${S}.events (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`))
      for (let i = 0; i < 2; i++) for (const q of fallbackSql()) await db.execute(sql.raw(`SET search_path TO ${S}, public; ${q}`))
      // What's on listings (LIV-244): the block adds the events columns as schema.ts has them
      const cols = (schema: string) => db.execute(sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = 'events' AND column_name IN ('listed_public', 'go_url') ORDER BY column_name`)
      expect((await cols(S)).length).toBe(2)
      expect(await cols(S)).toEqual(await cols('public'))
      for (const table of ['event_feeds', 'external_events', 'event_external_links']) {
        const q = (schema: string) => db.execute(sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = ${table} ORDER BY column_name`)
        expect(await q(S)).toEqual(await q('public'))
        const idx = (schema: string) => db.execute(sql`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema} AND tablename = ${table} ORDER BY indexname`)
        expect(await idx(S)).toEqual(await idx('public'))
      }
    } finally {
      await db.execute(sql.raw(`SET search_path TO public; DROP SCHEMA IF EXISTS ${S} CASCADE`))
    }
  })
})
