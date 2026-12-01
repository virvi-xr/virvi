import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { db } from '../src/db/connection.js'

/** LIV-252: beat_tracking_gaps, beats.tracked_through and beat_claims.seconds_bridged are in entrypoint.sh's fallback, as schema.ts makes them. */
function fallbackSql(): string[] {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8')
  const start = sh.indexOf('node -e "')
  const end = sh.indexOf('" 2>&1 || echo "[virvi-server] SQL fallback had errors"')
  const script = execFileSync('bash', ['-c', `node() { printf '%s' "$2"; }; ${sh.slice(start, end + 1)}`], { encoding: 'utf8' })
  const at = script.indexOf('// BEAT tracking gaps (LIV-252)')
  expect(at).toBeGreaterThan(-1)
  // Its lines sit at the end of the BEAT block, up to the block's log line
  return [...script.slice(at, script.indexOf('BEAT tables ensured', at)).matchAll(/await sql`([^`]*)`/g)].map((m) => m[1])
}

describe('entrypoint fallback: BEAT tracking gaps (LIV-252)', () => {
  it('makes the table and columns as drizzle-kit does, and runs again harmlessly', async () => {
    const S = 'fallback_beat_gaps'
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${S} CASCADE; CREATE SCHEMA ${S}`))
    // beats and beat_claims are older than this block: bare copies stand in, so its columns land in the test schema
    await db.execute(sql.raw(`CREATE TABLE ${S}.beats (id UUID PRIMARY KEY DEFAULT gen_random_uuid()); CREATE TABLE ${S}.beat_claims (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`))
    try {
      for (let i = 0; i < 2; i++) for (const q of fallbackSql()) await db.execute(sql.raw(`SET search_path TO ${S}, public; ${q}`))
      const cols = (schema: string, table: string, only?: string) => db.execute(sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = ${table} ${only ? sql`AND column_name = ${only}` : sql``} ORDER BY column_name`)
      expect((await cols(S, 'beat_tracking_gaps')).length).toBe(5)
      expect(await cols(S, 'beat_tracking_gaps')).toEqual(await cols('public', 'beat_tracking_gaps'))
      expect(await cols(S, 'beats', 'tracked_through')).toEqual(await cols('public', 'beats', 'tracked_through'))
      expect((await cols(S, 'beat_claims', 'seconds_bridged')).length).toBe(1)
      expect(await cols(S, 'beat_claims', 'seconds_bridged')).toEqual(await cols('public', 'beat_claims', 'seconds_bridged'))
      const idx = (schema: string) => db.execute(sql`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema} AND tablename = 'beat_tracking_gaps' ORDER BY indexname`)
      expect(await idx(S)).toEqual(await idx('public'))
    } finally {
      await db.execute(sql.raw(`SET search_path TO public; DROP SCHEMA IF EXISTS ${S} CASCADE`))
    }
  })
})
