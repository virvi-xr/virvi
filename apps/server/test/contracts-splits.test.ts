import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ZeroAddress, getAddress } from 'ethers'
import { buildApp } from '../src/app.js'
import { db } from '../src/db/connection.js'
import { splitContracts, subscriptions, userAuthMethods, users } from '../src/db/schema.js'
import { addCredit, creditBalance } from '../src/studio/credit.js'
import { STRIPE_SAAS_TAX_CODE, ensureCustomer, setStripe } from '../src/integrations/stripe.js'
import { config } from '../src/config.js'
import { ensResolver } from '../src/beats/recipient.js'
import {
  PUSH_SPLIT_FACTORY_V2_2,
  SPLITS_NATIVE_TOKEN,
  WATERFALL_MODULE_FACTORY,
  pushSplitFactoryInterface,
  pushSplitWalletInterface,
  waterfallFactoryInterface,
  waterfallModuleInterface,
} from '../src/contracts/chains.js'
import {
  buildSplitV2Params,
  computeSplitHash,
  encodeCreateImmutablePushSplit,
  encodeCreateWaterfallModule,
  encodePushDistribute,
  encodeRecoverNonWaterfallFunds,
  encodeWaterfallFunds,
  formatTokenUnits,
  parsePercentToBps,
  parsePositiveTokenAmount,
  validateSplitRecipients,
  validateWaterfallConfig,
} from '../src/contracts/validation.js'
import { resolveSplitRecipientInput, setDclNameResolverForTest } from '../src/contracts/resolver.js'
import { setContractsChainClientForTest, waitForTxReceipt, type ContractsChainClient } from '../src/contracts/chain-client.js'
import { eq } from 'drizzle-orm'

const ADDR_A = getAddress('0x1111111111111111111111111111111111111111')
const ADDR_B = getAddress('0x2222222222222222222222222222222222222222')
const ADDR_C = getAddress('0x3333333333333333333333333333333333333333')
const DEPLOYED_SPLIT = getAddress('0x9999999999999999999999999999999999999999')
const DEPLOYED_WATERFALL = getAddress('0x8888888888888888888888888888888888888888')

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
  let shouldFailWaterfallDeploy = false
  let splitDeployCalls = 0
  let waterfallDeployCalls = 0

  const fakeChain: ContractsChainClient = {
    isDeployerConfigured: () => true,
    deployerAddress: () => ADDR_C,
    async deployImmutablePushSplit(_chain, splitParams, _salt) {
      splitDeployCalls += 1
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
    async deployWaterfallModule() {
      waterfallDeployCalls += 1
      if (shouldFailWaterfallDeploy) {
        throw new Error('simulated_waterfall_rpc_failure')
      }
      return {
        waterfallAddress: DEPLOYED_WATERFALL,
        txHash: '0x' + 'de'.repeat(32),
        blockNumber: 123457,
      }
    },
    async getWaterfallState(_chain, params) {
      const paidBack = 400_000_000_000_000_000_000n // 400 MANA
      const remaining = params.thresholdWei > paidBack ? params.thresholdWei - paidBack : 0n
      const progressPercent = Number((paidBack * 10_000n) / params.thresholdWei) / 100
      return {
        waterfallAddress: params.waterfallAddress,
        paybackTokenAddress: params.paybackTokenAddress,
        paybackTokenSymbol: params.paybackTokenSymbol,
        paybackTokenDecimals: params.paybackTokenDecimals,
        thresholdWei: params.thresholdWei.toString(),
        formattedThreshold: formatTokenUnits(params.thresholdWei, params.paybackTokenDecimals),
        distributedFundsWei: paidBack.toString(),
        paidBackWei: paidBack.toString(),
        formattedPaidBack: formatTokenUnits(paidBack, params.paybackTokenDecimals),
        remainingPaybackWei: remaining.toString(),
        formattedRemainingPayback: formatTokenUnits(remaining, params.paybackTokenDecimals),
        progressPercent,
        paybackComplete: false,
        waitingPaybackWei: '150000000000000000000',
        formattedWaitingPayback: '150',
        hasWaitingPayback: true,
        nonPaybackBalances: [
          {
            symbol: 'USDC',
            name: 'USD Coin',
            address: getAddress('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'),
            waterfallTokenArg: getAddress('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'),
            decimals: 6,
            isNative: false,
            balanceWei: '25000000',
            formattedBalance: '25',
          },
        ],
      }
    },
    async getWaterfallHistory(_chain, params) {
      return [
        {
          kind: 'waterfall',
          txHash: '0x' + 'de'.repeat(32),
          blockNumber: 123465,
          timestamp: '2026-12-04T12:05:00.000Z',
          tokenAddress: params.paybackTokenAddress,
          tokenSymbol: params.paybackTokenSymbol,
          tokenDecimals: params.paybackTokenDecimals,
          amountWei: '400000000000000000000',
          formattedAmount: '400',
          payouts: [
            {
              address: params.paybackRecipient,
              inputLabel: params.paybackInputLabel || 'Pay-Back Recipient',
              percentBps: 10_000,
              amountWei: '400000000000000000000',
              formattedAmount: '400',
            },
          ],
        },
      ]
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
      { userId: uOwner.id, type: 'wallet', identifier: ADDR_A.toLowerCase(), metadata: { verified: true } },
      { userId: uRec.id, type: 'wallet', identifier: ADDR_B.toLowerCase(), metadata: { verified: true } },
      { userId: uOut.id, type: 'wallet', identifier: ADDR_C.toLowerCase(), metadata: { verified: true } },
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
    shouldFailWaterfallDeploy = false
    splitDeployCalls = 0
    waterfallDeployCalls = 0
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

  it('validates waterfall token amounts and encodes immutable WaterfallModule calldata (LIV-169)', () => {
    const mana = validateWaterfallConfig('polygon', {
      paybackRecipient: ADDR_C,
      paybackInputLabel: 'sponsor.dcl.eth',
      paybackResolvedSource: 'dcl',
      paybackToken: 'MANA',
      paybackAmount: '1100',
    })
    expect(mana.paybackTokenSymbol).toBe('MANA')
    expect(mana.paybackTokenDecimals).toBe(18)
    expect(mana.paybackAmountWei).toBe(1100n * 10n ** 18n)
    expect(mana.paybackTokenAddress).toBe(getAddress('0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4'))

    const nativePol = validateWaterfallConfig('polygon', {
      paybackRecipient: ADDR_C,
      paybackToken: 'POL',
      paybackAmount: '250.5',
    })
    expect(nativePol.paybackTokenAddress).toBe(ZeroAddress)
    expect(nativePol.paybackAmountWei).toBe(250_500_000_000_000_000_000n)

    expect(() => parsePositiveTokenAmount('0', 6, 'USDC')).toThrow(/greater than 0/i)
    expect(() => parsePositiveTokenAmount('1.1234567', 6, 'USDC')).toThrow(/at most 6/i)
    expect(() =>
      validateWaterfallConfig('base', {
        paybackRecipient: ADDR_C,
        paybackToken: 'MANA',
        paybackAmount: '100',
      }),
    ).toThrow(/unsupported pay-back token/i)

    const createData = encodeCreateWaterfallModule({
      tokenAddress: mana.paybackTokenAddress,
      splitAddress: DEPLOYED_SPLIT,
      paybackRecipient: ADDR_C,
      thresholdWei: mana.paybackAmountWei,
    })
    const decodedCreate = waterfallFactoryInterface.decodeFunctionData('createWaterfallModule', createData)
    expect(decodedCreate[0]).toBe(mana.paybackTokenAddress)
    expect(decodedCreate[1]).toBe(DEPLOYED_SPLIT) // nonWaterfallRecipient routes other tokens straight to split
    expect([...decodedCreate[2]]).toEqual([ADDR_C, DEPLOYED_SPLIT])
    expect([...decodedCreate[3]]).toEqual([1100n * 10n ** 18n])

    expect(encodeWaterfallFunds()).toBe('0x5fb3a113')
    const recoverData = encodeRecoverNonWaterfallFunds(
      getAddress('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'),
      DEPLOYED_SPLIT,
    )
    const decodedRec = waterfallModuleInterface.decodeFunctionData('recoverNonWaterfallFunds', recoverData)
    expect(decodedRec[1]).toBe(DEPLOYED_SPLIT)
  })

  it('deploys a pay-back-then-split waterfall, exposes live progress & recovery calldata, and grants visibility to the payback recipient (LIV-169)', async () => {
    await addCredit(db, ownerId, 2000, 'merge', 'wf-seed', new Date())

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        kind: 'waterfall',
        name: 'Sponsored Wearable Waterfall',
        description: 'Pay back 1100 MANA first, then split 80/20',
        chain: 'polygon',
        waterfall: {
          paybackRecipient: ADDR_C,
          paybackInputLabel: 'virvi.dcl.eth',
          paybackResolvedSource: 'dcl',
          paybackToken: 'MANA',
          paybackAmount: '1100',
        },
        recipients: [
          { address: ADDR_A, percent: '80', inputLabel: 'creator.dcl.eth', resolvedSource: 'dcl' },
          { address: ADDR_B, percent: '20', inputLabel: 'partner.dcl.eth', resolvedSource: 'dcl' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const draft = createRes.json().contract
    expect(draft.kind).toBe('waterfall')
    expect(draft.waterfall.factoryAddress).toBe(WATERFALL_MODULE_FACTORY)
    expect(draft.waterfall.paybackTokenSymbol).toBe('MANA')
    expect(draft.waterfall.paybackAmountDisplay).toBe('1100')

    const deployRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${draft.id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'credit', confirmImmutable: true },
    })
    expect(deployRes.statusCode).toBe(200)
    const deployed = deployRes.json()
    expect(deployed.kind).toBe('deployed')
    expect(deployed.contractAddress).toBe(DEPLOYED_SPLIT)
    expect(deployed.waterfallAddress).toBe(DEPLOYED_WATERFALL)
    expect(deployed.primaryAddress).toBe(DEPLOYED_WATERFALL)

    // Pay-back-only recipient (ADDR_C = outsiderToken, NOT in downstream split) automatically sees the waterfall!
    const pbList = await app.inject({
      method: 'GET',
      url: '/api/contracts',
      headers: { authorization: `Bearer ${outsiderToken}` },
    })
    expect(pbList.statusCode).toBe(200)
    const recWf = pbList.json().receiving.find((c: any) => c.id === draft.id)
    expect(recWf).toBeTruthy()
    expect(recWf.kind).toBe('waterfall')
    expect(recWf.isPaybackRecipient).toBe(true)
    expect(recWf.primaryAddress).toBe(DEPLOYED_WATERFALL)

    // Chain state returns live payback progress, waterfallFunds calldata, non-payback recover calldata, and combined history
    const chainRes = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${draft.id}/chain`,
      headers: { authorization: `Bearer ${outsiderToken}` },
    })
    expect(chainRes.statusCode).toBe(200)
    const chain = chainRes.json()
    expect(chain.kind).toBe('waterfall')
    expect(chain.primaryAddress).toBe(DEPLOYED_WATERFALL)
    expect(chain.waterfall.formattedPaidBack).toBe('400')
    expect(chain.waterfall.formattedRemainingPayback).toBe('700')
    expect(chain.waterfall.distributeCalldata).toBe('0x5fb3a113')
    expect(chain.waterfall.nonPaybackBalances).toHaveLength(1)
    expect(chain.waterfall.nonPaybackBalances[0].symbol).toBe('USDC')
    expect(chain.waterfall.nonPaybackBalances[0].recoverCalldata.startsWith('0x52b6eaa0')).toBe(true)
    expect(chain.history.some((e: any) => e.kind === 'waterfall')).toBe(true)
    expect(chain.history.some((e: any) => e.kind === 'distribution')).toBe(true)
  })

  it('recovers idempotently when Step 2 (WaterfallModule) fails after Step 1 (PushSplit) succeeded (LIV-169)', async () => {
    await addCredit(db, ownerId, 2000, 'merge', 'wf-retry-seed', new Date())
    const beforeBal = await creditBalance(ownerId)

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        kind: 'waterfall',
        name: 'Retryable Waterfall',
        chain: 'polygon',
        waterfall: {
          paybackRecipient: ADDR_C,
          paybackToken: 'USDC',
          paybackAmount: '500',
        },
        recipients: [
          { address: ADDR_A, percent: '50' },
          { address: ADDR_B, percent: '50' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const id = createRes.json().contract.id

    // Step 1 (PushSplit) succeeds, Step 2 (WaterfallModule) fails transiently
    shouldFailWaterfallDeploy = true
    const failRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'credit', confirmImmutable: true },
    })
    expect(failRes.statusCode).toBe(500)
    expect(splitDeployCalls).toBe(1)
    expect(waterfallDeployCalls).toBe(1)
    // Credit remains paid (Step 1 already landed on-chain) so Retry completes Step 2 without charging again
    expect(await creditBalance(ownerId)).toBe(beforeBal - 900)

    const detailFailed = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    })
    expect(detailFailed.statusCode).toBe(200)
    expect(detailFailed.json().contract.canRetryDeploy).toBe(true)
    expect(detailFailed.json().contract.contractAddress).toBe(DEPLOYED_SPLIT)

    // Retry completes Step 2 ONLY (does NOT re-deploy PushSplit!)
    shouldFailWaterfallDeploy = false
    const retryRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${id}/retry-deploy`,
      headers: { authorization: `Bearer ${ownerToken}` },
    })
    expect(retryRes.statusCode).toBe(200)
    expect(splitDeployCalls).toBe(1)
    expect(waterfallDeployCalls).toBe(2)
    expect(retryRes.json().waterfallAddress).toBe(DEPLOYED_WATERFALL)
    expect(await creditBalance(ownerId)).toBe(beforeBal - 900)
  })

  it('passes product_data.tax_code required by Stripe Managed Payments on card checkout', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Card Tax Code Split',
        chain: 'polygon',
        recipients: [
          { address: ADDR_A, percent: '50' },
          { address: ADDR_B, percent: '50' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const id = createRes.json().contract.id

    const capturedSessions: any[] = []
    const prevBilling = config.billingEnabled
    const prevKey = config.stripeSecretKey
    ;(config as any).billingEnabled = true
    ;(config as any).stripeSecretKey = 'sk_test_fake'
    setStripe({
      customers: {
        retrieve: async (cid: string) => ({ id: cid, deleted: false }),
        create: async () => ({ id: 'cus_card_tax_test' }),
      },
      checkout: {
        sessions: {
          create: async (params: any) => {
            capturedSessions.push(params)
            return { id: 'cs_test_tax_ok', url: 'https://checkout.stripe.com/c/pay/cs_test_tax_ok' }
          },
        },
      },
    })
    try {
      const res = await app.inject({
        method: 'POST',
        url: `/api/contracts/splits/${id}/checkout`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { method: 'card', confirmImmutable: true },
      })
      expect(res.statusCode).toBe(200)
      expect(res.json().kind).toBe('stripe_redirect')
      expect(capturedSessions).toHaveLength(1)
      expect(capturedSessions[0].line_items[0].price_data.product_data.tax_code).toBe(STRIPE_SAAS_TAX_CODE)
      expect(capturedSessions[0].success_url).toContain(`/contracts/?id=${id}`)
    } finally {
      setStripe(null)
      ;(config as any).billingEnabled = prevBilling
      ;(config as any).stripeSecretKey = prevKey
    }
  })

  it('allows Virvi admins to deploy mainnet contracts for free (method: admin) and rejects non-admins with 403', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Admin Free Split',
        chain: 'polygon',
        recipients: [
          { address: ADDR_A, percent: '50' },
          { address: ADDR_B, percent: '50' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const id = createRes.json().contract.id

    // Non-admin rejected with 403
    const denied = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'admin', confirmImmutable: true },
    })
    expect(denied.statusCode).toBe(403)

    // Admin deploys free without touching credit balance (role is verified from DB by authenticate)
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, ownerId))
    try {
      const adminToken = app.jwt.sign({ id: ownerId, email: 'admin@virvi.test', role: 'admin', kind: 'account' })
      const beforeBal = await creditBalance(ownerId)
      const cfgRes = await app.inject({
        method: 'GET',
        url: '/api/contracts/config',
        headers: { authorization: `Bearer ${adminToken}` },
      })
      expect(cfgRes.statusCode).toBe(200)
      expect(cfgRes.json().isAdmin).toBe(true)

      const ok = await app.inject({
        method: 'POST',
        url: `/api/contracts/splits/${id}/checkout`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { method: 'admin', confirmImmutable: true },
      })
      expect(ok.statusCode).toBe(200)
      expect(ok.json().kind).toBe('deployed')
      expect(ok.json().contractAddress).toBe(DEPLOYED_SPLIT)
      expect(await creditBalance(ownerId)).toBe(beforeBal)
    } finally {
      await db.update(users).set({ role: 'creator' }).where(eq(users.id, ownerId))
    }
  })

  it('waitForTxReceipt polls eth_getTransactionReceipt directly without triggering archive-node replacement scans', async () => {
    let calls = 0
    const fakeReceipt = { hash: '0xabc', status: 1, blockNumber: 98484730, logs: [] } as any
    const fakeProvider = {
      async getTransactionReceipt(_hash: string) {
        calls++
        if (calls === 1) return null
        if (calls === 2) throw new Error('403 Forbidden: Archive requests require a personal token')
        return fakeReceipt
      },
    }
    const receipt = await waitForTxReceipt(fakeProvider, '0xabc', 2_000, 10)
    expect(receipt).toBe(fakeReceipt)
    expect(calls).toBe(3)
  })

  it('rejects control chars in split names, invalid distributor checksums, extreme formatTokenUnits decimals, and syncs renounced ownership to immutable', async () => {
    const { formatTokenUnits, computeSplitHash, buildSplitV2Params } = await import('../src/contracts/validation.js')
    const { MAX_AUTO_DISTRIBUTE_GAS, setContractsChainClientForTest } = await import('../src/contracts/chain-client.js')
    const { ZeroAddress } = await import('ethers')

    // 1. Auto-distribute gas cap constant is bounded
    expect(MAX_AUTO_DISTRIBUTE_GAS).toBeLessThanOrEqual(2_000_000n)

    // 2. formatTokenUnits never hangs/throws on malicious decimals (e.g. from untrusted custom ERC-20)
    expect(formatTokenUnits(10n ** 18n, 1_000_000)).toBe('1')
    expect(formatTokenUnits(10n ** 18n, -5)).toBe('1')
    expect(formatTokenUnits(1_500_000n, 6, 6)).toBe('1.5')

    // 3. Control chars in split name rejected
    const badName = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Bad\r\nSplit',
        chain: 'polygon',
        recipients: [
          { address: ADDR_A, percent: '50' },
          { address: ADDR_B, percent: '50' },
        ],
      },
    })
    expect(badName.statusCode).toBe(400)

    // 4. Create & deploy a mutable split, then verify invalid distributor checksum returns 400 (not 500)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Mutable Check Split',
        chain: 'polygon',
        isMutable: true,
        controller: { address: ADDR_A },
        recipients: [
          { address: ADDR_A, percent: '60' },
          { address: ADDR_B, percent: '40' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const id = createRes.json().contract.id

    await addCredit(db, ownerId, 2000, 'topup', 'hardening-test-credit')
    const deployRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'credit', confirmImmutable: true },
    })
    expect(deployRes.statusCode).toBe(200)

    // Bad mixed-case checksum in distributor query param returns 400
    const badChecksum = '0xAbCdEf0123456789abcdef0123456789AbCdEf01'
    const badDist = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${id}/chain?distributor=${badChecksum}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    })
    expect(badDist.statusCode).toBe(400)

    // 5. Syncing mutable split when on-chain owner is ZeroAddress marks split immutable
    const nextRecipients = [
      { address: ADDR_A, percentBps: 7000 },
      { address: ADDR_B, percentBps: 3000 },
    ]
    const nextHash = computeSplitHash(buildSplitV2Params(nextRecipients, 0))
    setContractsChainClientForTest({
      isDeployerConfigured: () => true,
      deployerAddress: () => ADDR_A,
      deployImmutablePushSplit: async () => ({ contractAddress: DEPLOYED_SPLIT, txHash: '0x1', blockNumber: 1, splitHash: nextHash }),
      getSplitBalances: async () => [],
      getSplitHistory: async () => [],
      readOnChainSplitHash: async () => ({ splitHash: nextHash, owner: ZeroAddress }),
    })
    const syncRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${id}/update-split/sync`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        recipients: [
          { address: ADDR_A, percent: '70' },
          { address: ADDR_B, percent: '30' },
        ],
      },
    })
    expect(syncRes.statusCode).toBe(200)
    expect(syncRes.json().contract.isMutable).toBe(false)
    expect(syncRes.json().contract.controllerAddress).toBeNull()
  })

  it('blocks API keys on /api/contracts, sets private no-store, and rejects invalid checkout payment methods', async () => {
    const apiKeyToken = app.jwt.sign({
      id: ownerId,
      email: 'owner@virvi.test',
      role: 'creator',
      kind: 'account',
      viaApiKey: true,
    })
    const readOnlyToken = app.jwt.sign({
      id: ownerId,
      email: 'owner@virvi.test',
      role: 'creator',
      kind: 'account',
      readOnlyKey: true,
    })

    for (const tok of [apiKeyToken, readOnlyToken]) {
      const blocked = await app.inject({
        method: 'GET',
        url: '/api/contracts',
        headers: { authorization: `Bearer ${tok}` },
      })
      expect(blocked.statusCode).toBe(403)
      expect(blocked.json().error).toBe('account_required')
    }

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/contracts',
      headers: { authorization: `Bearer ${ownerToken}` },
    })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.headers['cache-control']).toBe('private, no-store')

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Strict Method Check',
        chain: 'polygon',
        recipients: [
          { address: ADDR_A, percent: '50' },
          { address: ADDR_B, percent: '50' },
        ],
      },
    })
    expect(draftRes.statusCode).toBe(201)
    const id = draftRes.json().contract.id

    // Unknown payment method must NOT silently fall through to spending account credit
    const badMethod = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${id}/checkout`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { method: 'stripe', confirmImmutable: true },
    })
    expect(badMethod.statusCode).toBe(400)
    expect(badMethod.json().error).toBe('invalid_payment_method')
  })
})
