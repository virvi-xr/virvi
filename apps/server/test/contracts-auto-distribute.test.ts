import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { notificationSettings, notifications, splitContracts, userAuthMethods } from '../src/db/schema.js'
import { setContractsChainClientForTest } from '../src/contracts/chain-client.js'
import {
  notificationDustFloorWeiFor,
  resetAutoDistributeStateForTest,
  runContractAutoDistributeTick,
} from '../src/contracts/auto-distribute.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const OWNER_WALLET = '0x1111111111111111111111111111111111111111'
const BENEFICIARY_WALLET = '0x2222222222222222222222222222222222222222'
const MUTED_WALLET = '0x3333333333333333333333333333333333333333'
const SPLIT_ADDR = '0x9999999999999999999999999999999999999999'
const MANA_ADDR = '0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4'

describe('Contracts Auto-Distribute & Beneficiary Payment Notifications (LIV-275)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    resetAutoDistributeStateForTest()
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    setContractsChainClientForTest(null)
    await app.close()
  })

  it('toggles autoDistribute, enforces dust floor, auto-distributes on payment, and notifies unmuted beneficiaries', async () => {
    const owner = await createUser({ displayName: 'Creator Alice' })
    const beneficiary = await createUser({ displayName: 'Designer Bob' })
    const mutedUser = await createUser({ displayName: 'Muted Cara' })
    const unverifiedSpoofer = await createUser({ displayName: 'Unverified Spoofer' })

    await db.insert(userAuthMethods).values([
      { userId: beneficiary.id, type: 'wallet', identifier: BENEFICIARY_WALLET.toLowerCase(), metadata: { verified: true } },
      { userId: mutedUser.id, type: 'wallet', identifier: MUTED_WALLET.toLowerCase(), metadata: { verified: true } },
      // Unverified visitor wallet row matching BENEFICIARY_WALLET must NEVER receive payout notifications
      { userId: unverifiedSpoofer.id, type: 'wallet', identifier: BENEFICIARY_WALLET.toLowerCase(), metadata: { verified: false } },
    ])
    await db.insert(notificationSettings).values({ userId: mutedUser.id, muted: ['contracts'] })

    const ownerJwt = tokenFor(owner)
    const bobJwt = tokenFor(beneficiary)

    // 1. Create a split contract with autoDistribute = false initially
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: {
        kind: 'split',
        name: 'Wearable Drop Revenue',
        chain: 'polygon',
        autoDistribute: false,
        recipients: [
          { address: OWNER_WALLET, inputLabel: 'alice', resolvedSource: 'address', percentBps: 5000 },
          { address: BENEFICIARY_WALLET, inputLabel: 'bob', resolvedSource: 'address', percentBps: 3000 },
          { address: MUTED_WALLET, inputLabel: 'cara', resolvedSource: 'address', percentBps: 2000 },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const contractId = createRes.json().contract.id
    expect(createRes.json().contract.autoDistribute).toBe(false)

    // Mark deployed for sweeper testing
    await db
      .update(splitContracts)
      .set({ status: 'deployed', contractAddress: SPLIT_ADDR, deployedAt: new Date() })
      .where(eq(splitContracts.id, contractId))

    // Non-owner cannot toggle autoDistribute
    const bobToggle = await app.inject({
      method: 'PATCH',
      url: `/api/contracts/splits/${contractId}/settings`,
      headers: { authorization: `Bearer ${bobJwt}` },
      payload: { autoDistribute: true },
    })
    expect(bobToggle.statusCode).toBe(404)

    // Owner enables autoDistribute
    const ownerToggle = await app.inject({
      method: 'PATCH',
      url: `/api/contracts/splits/${contractId}/settings`,
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: { autoDistribute: true },
    })
    expect(ownerToggle.statusCode).toBe(200)
    expect(ownerToggle.json().contract.autoDistribute).toBe(true)

    // Fake chain client with mutable MANA balance
    let manaBalanceWei = 100_000_000_000_000_000n // 0.1 MANA (below 1 MANA dust floor!)
    const executedCalls: Array<{ to: string; calldata: string }> = []

    setContractsChainClientForTest({
      isDeployerConfigured: () => true,
      deployerAddress: () => OWNER_WALLET,
      deployImmutablePushSplit: async () => {
        throw new Error('unused')
      },
      getSplitBalances: async () => [
        {
          symbol: 'MANA',
          name: 'Decentraland MANA',
          address: MANA_ADDR,
          decimals: 18,
          isNative: false,
          splitBalanceWei: manaBalanceWei.toString(),
          warehouseBalanceWei: '0',
          totalBalanceWei: manaBalanceWei.toString(),
          formattedBalance: manaBalanceWei === 100_000_000_000_000_000n ? '0.1' : '50',
          hasBalance: manaBalanceWei > 0n,
        },
      ],
      getSplitHistory: async () => [],
      executeContractCall: async (_chain, to, calldata) => {
        executedCalls.push({ to, calldata })
        manaBalanceWei = 0n
        return { txHash: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', blockNumber: 12345 }
      },
    })

    // 2. First tick with 0.1 MANA (below dust floor): notifies incoming payment, does NOT auto-distribute
    const tick1 = await runContractAutoDistributeTick(new Date())
    expect(tick1.checked).toBe(1)
    expect(tick1.distributionsSent).toBe(0)
    expect(executedCalls).toHaveLength(0)

    const bobNotifs1 = await db.select().from(notifications).where(eq(notifications.userId, beneficiary.id))
    expect(bobNotifs1).toHaveLength(1)
    expect(bobNotifs1[0].kind).toBe('contract_payment')
    expect((bobNotifs1[0].data as any).tokenSymbol).toBe('MANA')
    expect((bobNotifs1[0].data as any).estimatedShare).toBe('0.03') // 30% of 0.1

    // Muted Cara gets ZERO notifications
    const caraNotifs = await db.select().from(notifications).where(eq(notifications.userId, mutedUser.id))
    expect(caraNotifs).toHaveLength(0)

    // Second tick at same balance does NOT duplicate notifications
    const tick2 = await runContractAutoDistributeTick(new Date())
    expect(tick2.paymentsNotified).toBe(0)
    expect(tick2.distributionsSent).toBe(0)

    // 3. 50 MANA lands -> clears 1 MANA dust floor -> auto-distributes immediately!
    manaBalanceWei = 50_000_000_000_000_000_000n
    const tick3 = await runContractAutoDistributeTick(new Date())
    expect(tick3.distributionsSent).toBe(1)
    expect(executedCalls).toHaveLength(1)
    expect(executedCalls[0].to).toBe(SPLIT_ADDR)

    const [updatedContract] = await db.select().from(splitContracts).where(eq(splitContracts.id, contractId))
    expect(updatedContract.lastAutoDistributeTx).toBe('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    expect(updatedContract.lastAutoDistributeAt).not.toBeNull()
    expect(updatedContract.lastAutoDistributeError).toBeNull()

    const bobNotifsAfter = await db.select().from(notifications).where(eq(notifications.userId, beneficiary.id))
    expect(bobNotifsAfter.some((n) => n.kind === 'contract_distributed')).toBe(true)

    // Unverified spoofer wallet row receives ZERO payment or distribution notifications
    const spooferNotifs = await db.select().from(notifications).where(eq(notifications.userId, unverifiedSpoofer.id))
    expect(spooferNotifs).toHaveLength(0)
  })

  it('ignores 1-wei Splits v2 residual dust and transient RPC read failures without sending "received 0 MANA"', async () => {
    const owner = await createUser({ displayName: 'Creator Alice' })
    const ownerJwt = tokenFor(owner)

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: {
        kind: 'split',
        name: 'Collab Split',
        chain: 'polygon',
        autoDistribute: true,
        recipients: [
          { address: OWNER_WALLET, inputLabel: 'alice', resolvedSource: 'address', percentBps: 5000 },
          { address: BENEFICIARY_WALLET, inputLabel: 'bob', resolvedSource: 'address', percentBps: 5000 },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const contractId = createRes.json().contract.id

    await db
      .update(splitContracts)
      .set({ status: 'deployed', contractAddress: SPLIT_ADDR, deployedAt: new Date() })
      .where(eq(splitContracts.id, contractId))

    let manaWei = 1n // 0xSplits v2 intentionally leaves 1 wei in storage after distribute()
    let readFailed = false

    setContractsChainClientForTest({
      isDeployerConfigured: () => true,
      deployerAddress: () => OWNER_WALLET,
      deployImmutablePushSplit: async () => {
        throw new Error('unused')
      },
      getSplitBalances: async () => [
        {
          symbol: 'MANA',
          name: 'Decentraland MANA',
          address: MANA_ADDR,
          decimals: 18,
          isNative: false,
          splitBalanceWei: readFailed ? '0' : manaWei.toString(),
          warehouseBalanceWei: '0',
          totalBalanceWei: readFailed ? '0' : manaWei.toString(),
          formattedBalance: readFailed || manaWei <= 1n ? '0' : '1',
          hasBalance: !readFailed && manaWei > 1n,
          ...(readFailed ? { readFailed: true } : {}),
        },
      ],
      getSplitHistory: async () => [],
      executeContractCall: async () => {
        manaWei = 1n // realistic 0xSplits v2 post-distribution 1-wei remainder
        return { txHash: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', blockNumber: 999 }
      },
    })

    // Tick 1: 1 wei sitting in contract -> MUST NOT send "received 0 MANA"
    const t1 = await runContractAutoDistributeTick(new Date())
    expect(t1.paymentsNotified).toBe(0)
    expect(t1.distributionsSent).toBe(0)
    expect(await db.select().from(notifications).where(eq(notifications.userId, owner.id))).toHaveLength(0)

    // Tick 2: 0.25 MANA arrives (above notification floor, below 1 MANA auto-distribute floor) -> notifies ONCE
    manaWei = 250_000_000_000_000_000n
    const t2 = await runContractAutoDistributeTick(new Date())
    expect(t2.paymentsNotified).toBe(1)
    const afterT2 = await db.select().from(notifications).where(eq(notifications.userId, owner.id))
    expect(afterT2).toHaveLength(1)
    expect((afterT2[0].data as any).amount).toBe('0.25')

    // Tick 3: Transient Polygon RPC error returns 0 with readFailed=true -> MUST NOT reset lastKnownBalances
    readFailed = true
    const t3 = await runContractAutoDistributeTick(new Date())
    expect(t3.paymentsNotified).toBe(0)
    const [midContract] = await db.select().from(splitContracts).where(eq(splitContracts.id, contractId))
    expect(midContract.lastKnownBalances?.[`sp:${MANA_ADDR.toLowerCase()}`]).toBe('250000000000000000')

    // Tick 4: RPC recovers with same 0.25 MANA -> MUST NOT re-notify
    readFailed = false
    const t4 = await runContractAutoDistributeTick(new Date())
    expect(t4.paymentsNotified).toBe(0)

    // Tick 5: 10 MANA lands -> auto-distributes and leaves 1 wei on-chain
    manaWei = 10_000_000_000_000_000_000n
    const t5 = await runContractAutoDistributeTick(new Date())
    expect(t5.distributionsSent).toBe(1)

    // Tick 6: Next minute sees the 1-wei post-distribution remainder -> MUST NOT emit "received 0 MANA"
    const t6 = await runContractAutoDistributeTick(new Date())
    expect(t6.paymentsNotified).toBe(0)
    const finalNotifs = await db.select().from(notifications).where(eq(notifications.userId, owner.id))
    expect(finalNotifs.every((n) => (n.data as any).amount !== '0')).toBe(true)

    expect(notificationDustFloorWeiFor('MANA', 18)).toBe(1_000_000_000_000_000n)
    expect(notificationDustFloorWeiFor('USDC', 6)).toBe(10_000n)
    expect(notificationDustFloorWeiFor('CUSTOM', 18)).toBe(1_000_000_000_000n)
  })
})
