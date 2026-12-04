import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ZeroAddress, getAddress } from 'ethers'
import { buildApp } from '../src/app.js'
import { db } from '../src/db/connection.js'
import { splitContracts, subscriptions, userAuthMethods, users } from '../src/db/schema.js'
import { addCredit, creditBalance } from '../src/studio/credit.js'
import { ensureCustomer, setStripe } from '../src/integrations/stripe.js'
import { ensResolver } from '../src/beats/recipient.js'
import {
  PUSH_SPLIT_FACTORY_V2_2,
  SPLITS_NATIVE_TOKEN,
  pushSplitFactoryInterface,
  pushSplitWalletInterface,
} from '../src/contracts/chains.js'
import {
  buildSplitV2Params,
  computeSplitHash,
  encodeCreateImmutablePushSplit,
  encodePushDistribute,
  formatTokenUnits,
  parsePercentToBps,
  validateSplitRecipients,
} from '../src/contracts/validation.js'
import { resolveSplitRecipientInput, setDclNameResolverForTest } from '../src/contracts/resolver.js'
import { setContractsChainClientForTest, type ContractsChainClient } from '../src/contracts/chain-client.js'
import { eq } from 'drizzle-orm'

const ADDR_A = getAddress('0x1111111111111111111111111111111111111111')
const ADDR_B = getAddress('0x2222222222222222222222222222222222222222')
const ADDR_C = getAddress('0x3333333333333333333333333333333333333333')
const DEPLOYED_SPLIT = getAddress('0x9999999999999999999999999999999999999999')

describe('contracts/validation — 0xSplits v2.2 math & ABI encoding (LIV-164)', () => {
  it('parses percentages to exact basis points up to 2 decimal places', () => {
    expect(parsePercentToBps(50)).toBe(5000)
    expect(parsePercentToBps('33.33')).toBe(3333)
    expect(parsePercentToBps('0.01%')).toBe(1)
    expect(parsePercentToBps('99.99')).toBe(9999)
    expect(() => parsePercentToBps('33.333')).toThrow(/two decimal places/i)
    expect(() => parsePercentToBps(0)).toThrow()
    expect(() => parsePercentToBps(100)).toThrow()
    expect(() => parsePercentToBps(-5)).toThrow()
  })

  it('validates 2..50 recipients summing to exactly 100.00% and rejects duplicates or zero address', () => {
    const ok = validateSplitRecipients([
      { address: ADDR_A, percent: '33.33', inputLabel: 'alice.dcl.eth', resolvedSource: 'dcl' },
      { address: ADDR_B, percent: '33.33' },
      { address: ADDR_C, percent: '33.34' },
    ])
    expect(ok).toHaveLength(3)
    expect(ok.reduce((s, r) => s + r.percentBps, 0)).toBe(10_000)

    // Sum != 100%
    expect(() =>
      validateSplitRecipients([
        { address: ADDR_A, percent: '50' },
        { address: ADDR_B, percent: '49.99' },
      ]),
    ).toThrow(/100\.00%/)

    // Fewer than 2
    expect(() => validateSplitRecipients([{ address: ADDR_A, percent: '100' }])).toThrow(/between 2 and 50/)

    // Duplicate wallet (case-insensitive)
    expect(() =>
      validateSplitRecipients([
        { address: ADDR_A.toLowerCase(), percent: '50' },
        { address: ADDR_A, percent: '50' },
      ]),
    ).toThrow(/more than once/)

    // Zero address rejected
    expect(() =>
      validateSplitRecipients([
        { address: ZeroAddress, percent: '50' },
        { address: ADDR_B, percent: '50' },
      ]),
    ).toThrow(/zero address/i)
  })

  it('encodes immutable PushSplitFactoryV2.2 createSplitDeterministic (owner = ZeroAddress, 0% Virvi cut)', () => {
    const normalized = validateSplitRecipients([
      { address: ADDR_A, percent: '60' },
      { address: ADDR_B, percent: '40' },
    ])
    const split = buildSplitV2Params(normalized, 0)
    expect(split.totalAllocation).toBe(1_000_000n)
    expect(split.allocations).toEqual([600_000n, 400_000n])
    expect(split.distributionIncentive).toBe(0)

    const hash = computeSplitHash(split)
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/)

    const salt = '0x' + 'ab'.repeat(32)
    const calldata = encodeCreateImmutablePushSplit(split, ADDR_C, salt)
    const decoded = pushSplitFactoryInterface.decodeFunctionData('createSplitDeterministic', calldata)
    expect(decoded[1]).toBe(ZeroAddress) // immutable: no owner / no admin key
    expect(decoded[2]).toBe(ADDR_C)
    expect(decoded[3]).toBe(salt)

    const distData = encodePushDistribute(split, SPLITS_NATIVE_TOKEN, ADDR_A)
    const distDecoded = pushSplitWalletInterface.decodeFunctionData('distribute', distData)
    expect(distDecoded[1]).toBe(SPLITS_NATIVE_TOKEN)
    expect(distDecoded[2]).toBe(ADDR_A)
  })

  it('formats token units accurately without floating point drift', () => {
    expect(formatTokenUnits(0n, 18)).toBe('0')
    expect(formatTokenUnits(1_500_000n, 6)).toBe('1.5')
    expect(formatTokenUnits(123_456_789_000_000_000_000n, 18)).toBe('123.456789')
  })
})

describe('contracts/resolver — wallet, ENS & Decentraland name resolution (LIV-164)', () => {
  const originalResolve = ensResolver.resolve

  afterAll(() => {
    ensResolver.resolve = originalResolve
  })

  it('resolves direct 0x addresses, .dcl.eth names, bare DCL names, and .eth ENS names', async () => {
    ensResolver.resolve = async (name: string) => {
      if (name === 'alice.dcl.eth') return ADDR_A
      if (name === 'bob.eth') return ADDR_B
      return null
    }

    const r1 = await resolveSplitRecipientInput(ADDR_C.toLowerCase())
    expect(r1).toEqual({ address: ADDR_C, inputLabel: '', resolvedSource: 'address' })

    const r2 = await resolveSplitRecipientInput('Alice.dcl.eth')
    expect(r2).toEqual({ address: ADDR_A, inputLabel: 'alice.dcl.eth', resolvedSource: 'dcl' })

    const r3 = await resolveSplitRecipientInput('alice')
    expect(r3).toEqual({ address: ADDR_A, inputLabel: 'alice.dcl.eth', resolvedSource: 'dcl' })

    const r4 = await resolveSplitRecipientInput('bob.eth')
    expect(r4).toEqual({ address: ADDR_B, inputLabel: 'bob.eth', resolvedSource: 'ens' })

    // Zero-width spoofing character rejected
    await expect(resolveSplitRecipientInput('bob\u200B.eth')).rejects.toThrow(/valid/i)
    // Unresolved name returns 404
    await expect(resolveSplitRecipientInput('nobody.eth')).rejects.toThrow(/does not resolve/i)
  })
})

describe('contracts routes — split creation, checkout, deploy, refund & recipient visibility (LIV-164)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let ownerId: string
  let ownerToken: string
  let recipientId: string
  let recipientToken: string
  let outsiderId: string
  let outsiderToken: string

  let shouldFailDeploy = false

  const fakeChain: ContractsChainClient = {
    isDeployerConfigured: () => true,
    deployerAddress: () => ADDR_C,
    async deployImmutablePushSplit(_chain, splitParams, _salt) {
      if (shouldFailDeploy) {
        throw new Error('simulated_rpc_failure')
      }
      return {
        contractAddress: DEPLOYED_SPLIT,
        txHash: '0x' + 'cd'.repeat(32),
        blockNumber: 123456,
        splitHash: computeSplitHash(splitParams),
      }
    },
    async getSplitBalances(_chain, _addr) {
      return [
        {
          symbol: 'POL',
          name: 'Polygon (Native)',
          address: SPLITS_NATIVE_TOKEN,
          decimals: 18,
          isNative: true,
          splitBalanceWei: '2500000000000000000',
          warehouseBalanceWei: '0',
          totalBalanceWei: '2500000000000000000',
          formattedBalance: '2.5',
          hasBalance: true,
        },
      ]
    },
    async getSplitHistory(_chain, _addr, recipients) {
      return [
        {
          kind: 'distribution',
          txHash: '0x' + 'ef'.repeat(32),
          blockNumber: 123460,
          timestamp: '2026-12-04T12:00:00.000Z',
          tokenAddress: SPLITS_NATIVE_TOKEN,
          tokenSymbol: 'POL',
          tokenDecimals: 18,
          amountWei: '10000000000000000000',
          formattedAmount: '10',
          distributorAddress: ADDR_A,
          payouts: recipients.map((r) => ({
            address: r.address,
            inputLabel: r.inputLabel,
            percentBps: r.percentBps,
            amountWei: ((10_000_000_000_000_000_000n * BigInt(r.percentBps)) / 10_000n).toString(),
            formattedAmount: formatTokenUnits((10_000_000_000_000_000_000n * BigInt(r.percentBps)) / 10_000n, 18),
          })),
        },
      ]
    },
  }

  beforeAll(async () => {
    app = await buildApp()
    setContractsChainClientForTest(fakeChain)

    const suffix = Date.now().toString(36)
    const [uOwner] = await db
      .insert(users)
      .values({ email: `contracts-owner-${suffix}@virvi.test`, displayName: 'Split Owner' })
      .returning()
    const [uRec] = await db
      .insert(users)
      .values({ email: `contracts-rec-${suffix}@virvi.test`, displayName: 'Split Recipient' })
      .returning()
    const [uOut] = await db
      .insert(users)
      .values({ email: `contracts-out-${suffix}@virvi.test`, displayName: 'Outsider' })
      .returning()

    await db.insert(userAuthMethods).values([
      { userId: uOwner.id, type: 'wallet', identifier: ADDR_A.toLowerCase() },
      { userId: uRec.id, type: 'wallet', identifier: ADDR_B.toLowerCase() },
      { userId: uOut.id, type: 'wallet', identifier: ADDR_C.toLowerCase() },
    ])

    ownerId = uOwner.id
    recipientId = uRec.id
    outsiderId = uOut.id
    ownerToken = app.jwt.sign({ id: ownerId, email: uOwner.email, role: 'user', kind: 'account' })
    recipientToken = app.jwt.sign({ id: recipientId, email: uRec.email, role: 'user', kind: 'account' })
    outsiderToken = app.jwt.sign({ id: outsiderId, email: uOut.email, role: 'user', kind: 'account' })
  })

  beforeEach(() => {
    shouldFailDeploy = false
  })

  afterAll(async () => {
    setContractsChainClientForTest(null)
    await db.delete(splitContracts).where(eq(splitContracts.ownerId, ownerId))
    await db.delete(users).where(eq(users.id, ownerId))
    await db.delete(users).where(eq(users.id, recipientId))
    await db.delete(users).where(eq(users.id, outsiderId))
    await app.close()
  })

  it('creates draft split, enforces immutable confirmation, deploys with credit, shows to recipient, and isolates outsiders', async () => {
    // 1. Seed $20 Virvi credit for owner
    await addCredit(db, ownerId, 2000, 'merge', 'test-seed', new Date())

    // 2. Create draft split (60% / 40% on Polygon)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Cyber Jacket Collab',
        description: 'Wearable beneficiary split',
        chain: 'polygon',
        recipients: [
          { address: ADDR_A, percent: '60', inputLabel: 'owner.dcl.eth', resolvedSource: 'dcl' },
          { address: ADDR_B, percent: '40', inputLabel: 'partner.dcl.eth', resolvedSource: 'dcl' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const created = createRes.json().contract
    expect(created.status).toBe('draft')
    expect(created.factoryAddress).toBe(PUSH_SPLIT_FACTORY_V2_2)
    expect(created.recipients).toHaveLength(2)

    // 3. Checkout without confirmImmutable fails with 400
    const badConfirm = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'credit', confirmImmutable: false },
    })
    expect(badConfirm.statusCode).toBe(400)

    // 4. Deploy with credit & confirmImmutable: true
    const deployRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'credit', confirmImmutable: true },
    })
    expect(deployRes.statusCode).toBe(200)
    const deployed = deployRes.json()
    expect(deployed.kind).toBe('deployed')
    expect(deployed.contractAddress).toBe(DEPLOYED_SPLIT)
    expect(await creditBalance(ownerId)).toBe(1100) // $20 - $9 = $11

    // 5. Recipient sees the deployed split on their own Contracts page with their 40.00% share!
    const recList = await app.inject({
      method: 'GET',
      url: '/api/contracts',
      headers: { authorization: `Bearer ${recipientToken}` },
    })
    expect(recList.statusCode).toBe(200)
    const receiving = recList.json().receiving
    expect(receiving.some((c: any) => c.id === created.id && c.mySharePercent === '40.00')).toBe(true)

    // 6. Recipient can inspect detail & live chain balances/history + distribute calldata
    const chainRes = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${created.id}/chain`,
      headers: { authorization: `Bearer ${recipientToken}` },
    })
    expect(chainRes.statusCode).toBe(200)
    expect(chainRes.json().balances[0].formattedBalance).toBe('2.5')
    expect(chainRes.json().balances[0].distributeCalldata).toMatch(/^0x/)
    expect(chainRes.json().history[0].payouts[1].formattedAmount).toBe('4')

    // 7. Outsider gets 404 (never leaks contract metadata)
    const outRes = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${created.id}`,
      headers: { authorization: `Bearer ${outsiderToken}` },
    })
    expect(outRes.statusCode).toBe(404)

    // 8. Deployed immutable contract cannot be deleted
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/contracts/splits/${created.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    })
    expect(delRes.statusCode).toBe(409)
  })

  it('automatically refunds Virvi credit when immediate on-chain deploy fails, and allows deleting unpaid drafts', async () => {
    const beforeBal = await creditBalance(ownerId)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Refund Test Split',
        chain: 'base',
        recipients: [
          { address: ADDR_A, percent: '50' },
          { address: ADDR_B, percent: '50' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const id = createRes.json().contract.id

    shouldFailDeploy = true
    const failRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'credit', confirmImmutable: true },
    })
    expect(failRes.statusCode).toBe(500)
    // Credit was automatically refunded!
    expect(await creditBalance(ownerId)).toBe(beforeBal)

    // Since payment was refunded, the failed draft can be cleanly deleted
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/contracts/splits/${id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    })
    expect(delRes.statusCode).toBe(204)
  })

  it('resolves Decentraland .dcl.eth and bare names via on-chain DCLRegistrar fallback when ENS returns null', async () => {
    const origResolve = ensResolver.resolve
    ensResolver.resolve = async () => null
    setDclNameResolverForTest(async (sub) => (sub === 'unknower' ? ADDR_A : null))
    try {
      const bare = await resolveSplitRecipientInput('Unknower')
      expect(bare).toEqual({ address: ADDR_A, inputLabel: 'unknower.dcl.eth', resolvedSource: 'dcl' })
      const full = await resolveSplitRecipientInput('unknower.dcl.eth')
      expect(full).toEqual({ address: ADDR_A, inputLabel: 'unknower.dcl.eth', resolvedSource: 'dcl' })
      await expect(resolveSplitRecipientInput('unknownname.dcl.eth')).rejects.toThrow(/does not resolve/i)
    } finally {
      ensResolver.resolve = origResolve
      setDclNameResolverForTest(null)
    }
  })

  it('ensureCustomer self-heals a stale or deleted Stripe customer ID (e.g. test->live switch)', async () => {
    await db.insert(subscriptions).values({
      userId: outsiderId,
      stripeCustomerId: 'cus_stale_test_id',
      tier: 'studio',
      status: 'active',
    })
    let createdCount = 0
    setStripe({
      customers: {
        retrieve: async (id: string) => {
          if (id === 'cus_stale_test_id') {
            const err: any = new Error(`No such customer: '${id}'`)
            err.code = 'resource_missing'
            throw err
          }
          return { id, deleted: false }
        },
        create: async () => {
          createdCount += 1
          return { id: 'cus_fresh_live_123' }
        },
      },
    })
    try {
      const custId = await ensureCustomer(outsiderId, 'outsider@virvi.test')
      expect(custId).toBe('cus_fresh_live_123')
      expect(createdCount).toBe(1)
      const [row] = await db.select().from(subscriptions).where(eq(subscriptions.userId, outsiderId)).limit(1)
      expect(row?.stripeCustomerId).toBe('cus_fresh_live_123')
      // Second call reuses the verified live customer without recreating
      const second = await ensureCustomer(outsiderId, 'outsider@virvi.test')
      expect(second).toBe('cus_fresh_live_123')
      expect(createdCount).toBe(1)
    } finally {
      setStripe(null)
    }
  })
})
