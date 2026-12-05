import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { db } from '../src/db/connection.js'

/**
 * Virvi Proof (v1 + v2 Post-Quantum) & Virvi Trust schema fallback parity gate.
 * Verifies every Proof & Trust table in entrypoint.sh matches Drizzle's schema.ts
 * column-for-column (name, type, nullability, default) and index-for-index, and is idempotent.
 */
function proofFallbackSql(): string[] {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8')
  const startMarker = '// Virvi Proof (LIV-268) & Virvi Trust Reputation'
  const endMarker = '// Revenue-sharing split & waterfall contracts (LIV-164, LIV-169)'
  const start = sh.indexOf(startMarker)
  const end = sh.indexOf(endMarker, start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return [...sh.slice(start, end).matchAll(/await sql`([^`]*)`/g)].map((m) => m[1])
}

const PROOF_AND_TRUST_TABLES = [
  'identities',
  'identity_credentials',
  'identity_security_events',
  'identity_webauthn_ceremonies',
  'identity_proof_artifacts',
  'identity_challenges',
  'identity_bindings',
  'identity_security_policies',
  'identity_recovery_methods',
  'identity_recovery_requests',
  'identity_delegations',
  'identity_attestations',
  'identity_guardian_sets',
  'identity_guardian_approvals',
  'identity_guardian_objections',
  'identity_org_authorizations',
  'identity_org_audit_events',
  'trust_profiles',
  'trust_ledger_events',
] as const

describe('entrypoint fallback: Virvi Proof (v1 & v2 PQ) & Trust', () => {
  it('creates all Proof & Trust tables, v2 PQ columns, and indexes matching schema.ts and runs idempotently', async () => {
    const S = 'fallback_virvi_proof'
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${S} CASCADE; CREATE SCHEMA ${S}`))
    try {
      const statements = proofFallbackSql()
      expect(statements.length).toBeGreaterThanOrEqual(30)
      // Run twice to verify full idempotency (fresh DB + existing DB upgrade path)
      for (let run = 0; run < 2; run++) {
        for (const q of statements) {
          // Skip ALTER TABLE on beat_reissue_requests which lives in public (not created in S)
          if (q.includes('beat_reissue_requests')) continue
          await db.execute(sql.raw(`SET search_path TO ${S}, public; ${q}`))
        }
      }

      for (const t of PROOF_AND_TRUST_TABLES) {
        const cols = (schema: string) =>
          db.execute(
            sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = ${t} ORDER BY column_name`,
          )
        expect(await cols(S), `columns mismatch on ${t}`).toEqual(await cols('public'))

        const idx = (schema: string) =>
          db.execute(
            sql`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema} AND tablename = ${t} ORDER BY indexname`,
          )
        expect(await idx(S), `indexes mismatch on ${t}`).toEqual(await idx('public'))
      }
    } finally {
      await db.execute(sql.raw(`SET search_path TO public; DROP SCHEMA IF EXISTS ${S} CASCADE`))
    }
  })
})
