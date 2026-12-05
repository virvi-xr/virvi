import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { db } from '../src/db/connection.js'

/** LIV-164: the revenue-sharing split contract tables in entrypoint.sh match schema.ts column-for-column and index-for-index. */
function fallbackSql(): string[] {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8')
  const marker = '// Revenue-sharing split & waterfall contracts (LIV-164, LIV-169)'
  const at = sh.indexOf(marker)
  expect(at).toBeGreaterThan(-1)
  const blockEnd = sh.indexOf('} catch(e)', at)
  expect(blockEnd).toBeGreaterThan(at)
  return [...sh.slice(at, blockEnd).matchAll(/await sql`([^`]*)`/g)].map((m) => m[1])
}

describe('entrypoint fallback: split contracts (LIV-164)', () => {
  it('makes the split contract tables and indexes as drizzle-kit does, and runs again harmlessly', async () => {
    const S = 'fallback_split_contracts'
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${S} CASCADE; CREATE SCHEMA ${S}`))
    try {
      const statements = fallbackSql()
      expect(statements.length).toBeGreaterThanOrEqual(10)
      for (let i = 0; i < 2; i++) {
        for (const q of statements) {
          await db.execute(sql.raw(`SET search_path TO ${S}, public; ${q}`))
        }
      }
      for (const t of ['split_contracts', 'split_contract_recipients', 'split_contract_payments', 'split_contract_shares', 'project_sponsorships', 'beat_contracts']) {
        const cols = (schema: string) =>
          db.execute(
            sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = ${t} ORDER BY column_name`,
          )
        expect(await cols(S), t).toEqual(await cols('public'))
        const idx = (schema: string) =>
          db.execute(sql`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema} AND tablename = ${t} ORDER BY indexname`)
        expect(await idx(S), t).toEqual(await idx('public'))
      }
    } finally {
      await db.execute(sql.raw(`SET search_path TO public; DROP SCHEMA IF EXISTS ${S} CASCADE`))
    }
  })
})
