import { describe, it, expect, beforeEach } from 'vitest'
import sharp from 'sharp'
import {
  checkDelegationPublishRateLimit,
  publishAgentDelegatedStatement,
  resetDelegationPublishRateLimitForTests,
} from '../src/proof/delegations.js'
import { renderAgentStatementOgCardPng } from '../src/og/cards.js'

describe('Delegated Agent Statement publishing & OG card', () => {
  beforeEach(() => {
    resetDelegationPublishRateLimitForTests()
  })

  it('rejects non-object, wrong-kind, missing-id, and >16KB payloads before touching DB', async () => {
    await expect(publishAgentDelegatedStatement(null)).rejects.toMatchObject({ statusCode: 400, code: 'invalid_statement' })
    await expect(publishAgentDelegatedStatement({ kind: 'virvi_proof_v1' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_kind',
    })
    await expect(
      publishAgentDelegatedStatement({ kind: 'agent_delegated_statement', statementId: '' }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'invalid_statement_id' })

    const huge = {
      kind: 'agent_delegated_statement',
      statementId: 'stmt_big',
      statement: 'x'.repeat(17 * 1024),
      grant: { delegationId: 'del_1' },
    }
    await expect(publishAgentDelegatedStatement(huge)).rejects.toMatchObject({
      statusCode: 413,
      code: 'payload_too_large',
    })
  })

  it('enforces per-delegationId sliding-window rate limit', () => {
    const t0 = 1_700_000_000_000
    for (let i = 0; i < 20; i++) {
      expect(checkDelegationPublishRateLimit('del_rate_test', t0 + i * 1000)).toBe(true)
    }
    expect(checkDelegationPublishRateLimit('del_rate_test', t0 + 21_000)).toBe(false)
    // Different delegationId is independent
    expect(checkDelegationPublishRateLimit('del_other', t0 + 21_000)).toBe(true)
    // Window resets after 5 minutes
    expect(checkDelegationPublishRateLimit('del_rate_test', t0 + 6 * 60_000)).toBe(true)
  })

  it('renders a valid 1200x630 PNG OG card for delegated AI agent statements', async () => {
    const png = await renderAgentStatementOgCardPng({
      delegateLabel: 'Virvi Scene Bot',
      issuerHandle: 'unknower',
      scope: 'agent:statement',
      statementPreview: 'Deploying live stage lighting preset for the Decentraland Art Week opening night.',
    })
    const meta = await sharp(png).metadata()
    expect(meta.format).toBe('png')
    expect(meta.width).toBe(1200)
    expect(meta.height).toBe(630)
  })
})
