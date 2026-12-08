import { describe, expect, it } from 'vitest'
import { poolKindLabel, poolLedgerLine, poolRefusal } from './studio-pool'

describe('studio-pool helpers (LIV-159 phase 2)', () => {
  it('formats prompt kinds and ledger lines cleanly', () => {
    expect(poolKindLabel('gift')).toBe('Gifted prompts')
    expect(poolKindLabel('credit')).toBe('Bought prompts')

    expect(poolLedgerLine({
      id: '1', contributionId: 'c1', userId: 'u1', displayName: 'Alex', kind: 'gift',
      action: 'add', delta: 5, reason: null, createdAt: '2026-12-08T00:00:00Z',
    })).toBe('Alex added 5 gifted prompts')

    expect(poolLedgerLine({
      id: '2', contributionId: 'c1', userId: 'u2', displayName: 'Sam', kind: 'credit',
      action: 'spend', delta: -1, reason: null, createdAt: '2026-12-08T00:01:00Z',
    })).toBe('Sam used 1 bought prompt')

    expect(poolLedgerLine({
      id: '3', contributionId: 'c1', userId: 'u1', displayName: 'Alex', kind: 'gift',
      action: 'return', delta: -3, reason: 'archive', createdAt: '2026-12-08T00:02:00Z',
    })).toBe('3 gifted prompts returned to Alex (design archived)')

    expect(poolLedgerLine({
      id: '4', contributionId: 'c1', userId: 'u1', displayName: 'Alex', kind: 'credit',
      action: 'give_back', delta: 0, reason: 'job_error:returned_to_contributor', createdAt: '2026-12-08T00:03:00Z',
    })).toBe('1 bought prompt returned to Alex')
  })

  it('maps pool error codes to plain-English refusals', () => {
    expect(poolRefusal({ body: { code: 'insufficient_prompts' } })).toMatch(/not have enough prompts/i)
    expect(poolRefusal({ body: { code: 'archived' } })).toMatch(/archived/i)
    expect(poolRefusal({ body: { code: 'nothing_to_take_back' } })).toMatch(/no unspent prompts/i)
  })
})
