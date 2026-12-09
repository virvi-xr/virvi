import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { ZeroAddress } from 'ethers'
import { db } from '../src/db/connection.js'
import { users } from '../src/db/schema.js'
import {
  setContractsChainClientForTest,
  type ContractsChainClient,
} from '../src/contracts/chain-client.js'
import { computeSplitHash } from '../src/contracts/validation.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const W_OWNER = '0x1111111111111111111111111111111111111111'
const W_SPONSOR = '0x2222222222222222222222222222222222222222'
const W_BUILDER = '0x3333333333333333333333333333333333333333'
const W_PROMO = '0x4444444444444444444444444444444444444444'
const W_SAFE = '0x5555555555555555555555555555555555555555'
const W_DEPLOYED_SPLIT = '0xAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAaA'
const W_DEPLOYED_WF = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB'
const MANA_ADDR = '0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4'

describe('Contracts Wave 1: Multi-Tranche Waterfalls, Mutable Studio Splits & Revocable Public Share Links', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let capturedDeployOwner: string | undefined
  let capturedTranches: ReadonlyArray<{ recipient: string; cumulativeThresholdWei: bigint }> | undefined
  let mockOnChainSplitHash = ''
  let mockDistributedFundsWei = '0'

  const fakeClient: ContractsChainClient = {
    isDeployerConfigured: () => true,
    deployerAddress: () => W_OWNER,
    async deployImmutablePushSplit(_chain, splitParams, _salt, ownerAddress) {
      capturedDeployOwner = ownerAddress
      mockOnChainSplitHash = computeSplitHash(splitParams)
      return {
        contractAddress: W_DEPLOYED_SPLIT,
        txHash: '0x' + '11'.repeat(32),
        blockNumber: 55_000_000,
        splitHash: mockOnChainSplitHash,
      }
    },
    async deployWaterfallModule(_chain, params) {
      capturedTranches = params.tranches
      return {
        waterfallAddress: W_DEPLOYED_WF,
        txHash: '0x' + '22'.repeat(32),
        blockNumber: 55_000_001,
      }
    },
    async getSplitBalances() {
      return [
        {
          symbol: 'MANA',
          name: 'Decentraland MANA',
          address: MANA_ADDR,
          decimals: 18,
          isNative: false,
          splitBalanceWei: (25n * 10n ** 18n).toString(),
          warehouseBalanceWei: '0',
          totalBalanceWei: (25n * 10n ** 18n).toString(),
          formattedBalance: '25',
          hasBalance: true,
        },
      ]
    },
    async getSplitHistory() {
      return []
    },
    async getWaterfallState(_chain, params) {
      const dist = BigInt(mockDistributedFundsWei)
      const total = params.thresholdWei
      const paid = dist >= total ? total : dist
      const rem = total > paid ? total - paid : 0n
      return {
        waterfallAddress: params.waterfallAddress,
        paybackTokenAddress: params.paybackTokenAddress,
        paybackTokenSymbol: params.paybackTokenSymbol,
        paybackTokenDecimals: params.paybackTokenDecimals,
        thresholdWei: total.toString(),
        formattedThreshold: '2250',
        distributedFundsWei: dist.toString(),
        paidBackWei: paid.toString(),
        formattedPaidBack: (paid / 10n ** 18n).toString(),
        remainingPaybackWei: rem.toString(),
        formattedRemainingPayback: (rem / 10n ** 18n).toString(),
        progressPercent: total > 0n ? Number((paid * 10_000n) / total) / 100 : 100,
        paybackComplete: dist >= total,
        waitingPaybackWei: (100n * 10n ** 18n).toString(),
        formattedWaitingPayback: '100',
        hasWaitingPayback: true,
        nonPaybackBalances: [],
      }
    },
    async getWaterfallHistory() {
      return []
    },
    async readOnChainSplitHash() {
      return {
        splitHash: mockOnChainSplitHash,
        owner: capturedDeployOwner ?? ZeroAddress,
      }
    },
  }

  beforeAll(async () => {
    app = await testApp()
  })

  afterAll(async () => {
    setContractsChainClientForTest(null)
    await app.close()
  })

  beforeEach(async () => {
    await resetDb()
    capturedDeployOwner = undefined
    capturedTranches = undefined
    mockOnChainSplitHash = ''
    mockDistributedFundsWei = '0'
    setContractsChainClientForTest(fakeClient)
  })

  afterEach(() => {
    setContractsChainClientForTest(null)
  })

  it('deploys a 3-tranche waterfall, computes per-tranche progress, and serves revocable public share links', async () => {
    const admin = await createUser({ role: 'admin', displayName: 'Owner Admin' })
    const headers = { authorization: `Bearer ${tokenFor(admin)}` }

    // 1. Create a 3-tranche waterfall (500 + 1500 + 250 = 2250 MANA total before 60/40 residual split)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers,
      payload: {
        kind: 'waterfall',
        name: 'Festival Multi-Tranche Waterfall',
        chain: 'polygon',
        autoDistribute: true,
        waterfall: {
          paybackToken: 'MANA',
          tranches: [
            { recipient: W_SPONSOR, inputLabel: 'Sponsor', amount: '500' },
            { recipient: W_BUILDER, inputLabel: 'Scene Builder', amount: '1500' },
            { recipient: W_PROMO, inputLabel: 'Promo Team', amount: '250' },
          ],
        },
        recipients: [
          { address: W_OWNER, inputLabel: 'Lead', percent: '60' },
          { address: W_BUILDER, inputLabel: 'Builder', percent: '40' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const created = createRes.json().contract
    expect(created.waterfall.tranches).toHaveLength(3)
    expect(created.waterfall.paybackAmountDisplay).toBe('2250')
    expect(created.waterfall.tranches.map((t: any) => t.cumulativeThresholdDisplay)).toEqual(['500', '2000', '2250'])

    // 2. Deploy via admin free checkout
    const deployRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/checkout`,
      headers,
      payload: { method: 'admin', confirmImmutable: true },
    })
    expect(deployRes.statusCode).toBe(200)
    expect(capturedDeployOwner).toBeUndefined()
    expect(capturedTranches).toHaveLength(3)
    expect(capturedTranches!.map((t) => t.cumulativeThresholdWei)).toEqual([
      500n * 10n ** 18n,
      2000n * 10n ** 18n,
      2250n * 10n ** 18n,
    ])

    // 3. Simulate 1100 MANA distributed on-chain -> Tranche 1 paid (100%), Tranche 2 in_progress (40% = 600/1500), Tranche 3 waiting (0%)
    mockDistributedFundsWei = (1100n * 10n ** 18n).toString()
    const chainRes = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${created.id}/chain`,
      headers,
    })
    expect(chainRes.statusCode).toBe(200)
    const tp = chainRes.json().waterfall.trancheProgress
    expect(tp).toHaveLength(3)
    expect(tp[0]).toMatchObject({ status: 'paid', progressPercent: 100, formattedPaid: '500', formattedRemaining: '0' })
    expect(tp[1]).toMatchObject({ status: 'in_progress', progressPercent: 40, formattedPaid: '600', formattedRemaining: '900' })
    expect(tp[2]).toMatchObject({ status: 'waiting', progressPercent: 0, formattedPaid: '0', formattedRemaining: '250' })

    // 4. Enable revocable public share link (viewer mode)
    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/share-link`,
      headers,
      payload: { role: 'viewer' },
    })
    expect(linkRes.statusCode).toBe(200)
    const token1: string = linkRes.json().shareLink.token
    expect(token1.length).toBeGreaterThanOrEqual(24)

    // Unauthenticated public read succeeds, hides shareLink.token, and strips distributeCalldata in viewer mode
    const pubView = await app.inject({ method: 'GET', url: `/api/contracts/public/share/${token1}` })
    expect(pubView.statusCode).toBe(200)
    expect(pubView.json().shareRole).toBe('viewer')
    expect(pubView.json().contract.shareLink.token).toBeNull()
    expect(pubView.json().chainState.balances[0].distributeCalldata).toBe('')
    expect(pubView.json().chainState.waterfall.distributeCalldata).toBe('')
    expect(pubView.json().chainState.waterfall.trancheProgress).toHaveLength(3)

    // Upgrade public share link to distributor + rotate token
    const rotRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/share-link`,
      headers,
      payload: { role: 'distributor', rotate: true },
    })
    expect(rotRes.statusCode).toBe(200)
    const token2: string = rotRes.json().shareLink.token
    expect(token2).not.toBe(token1)

    // Old token immediately returns 404
    const oldPub = await app.inject({ method: 'GET', url: `/api/contracts/public/share/${token1}` })
    expect(oldPub.statusCode).toBe(404)

    // New distributor token includes distribute calldata
    const newPub = await app.inject({ method: 'GET', url: `/api/contracts/public/share/${token2}` })
    expect(newPub.statusCode).toBe(200)
    expect(newPub.json().shareRole).toBe('distributor')
    expect(newPub.json().chainState.balances[0].distributeCalldata.startsWith('0x')).toBe(true)
    expect(newPub.json().chainState.waterfall.distributeCalldata.startsWith('0x')).toBe(true)

    // Suspending the owner hides the public share link immediately (404), and unsuspending restores it
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, admin.id))
    const suspendedPub = await app.inject({ method: 'GET', url: `/api/contracts/public/share/${token2}` })
    expect(suspendedPub.statusCode).toBe(404)
    expect(suspendedPub.json().error).toBe('share_link_not_found')
    await db.update(users).set({ suspendedAt: null }).where(eq(users.id, admin.id))
    const restoredPub = await app.inject({ method: 'GET', url: `/api/contracts/public/share/${token2}` })
    expect(restoredPub.statusCode).toBe(200)

    // Revoke share link -> returns 404
    const revRes = await app.inject({
      method: 'DELETE',
      url: `/api/contracts/splits/${created.id}/share-link`,
      headers,
    })
    expect(revRes.statusCode).toBe(204)
    const afterRev = await app.inject({ method: 'GET', url: `/api/contracts/public/share/${token2}` })
    expect(afterRev.statusCode).toBe(404)
  })

  it('deploys a Mutable Studio Split with Safe controller, prepares updateSplit calldata, and verifies on-chain splitHash before syncing', async () => {
    const admin = await createUser({ role: 'admin', displayName: 'Studio Lead' })
    const headers = { authorization: `Bearer ${tokenFor(admin)}` }

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers,
      payload: {
        kind: 'split',
        name: 'Collective Studio Split',
        chain: 'polygon',
        isMutable: true,
        controller: {
          address: W_SAFE,
          inputLabel: 'Collective Safe Multisig',
          resolvedSource: 'address',
        },
        recipients: [
          { address: W_OWNER, inputLabel: 'Lead', percent: '50' },
          { address: W_BUILDER, inputLabel: 'Builder', percent: '50' },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const created = createRes.json().contract
    expect(created.isMutable).toBe(true)
    expect(created.controllerAddress).toBe(W_SAFE)

    const deployRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/checkout`,
      headers,
      payload: { method: 'admin', confirmImmutable: true },
    })
    expect(deployRes.statusCode).toBe(200)
    expect(capturedDeployOwner).toBe(W_SAFE)

    const updatedRecipients = [
      { address: W_OWNER, inputLabel: 'Lead', percent: '70' },
      { address: W_BUILDER, inputLabel: 'Builder', percent: '20' },
      { address: W_PROMO, inputLabel: 'DJ Resident', percent: '10' },
    ]

    // Prepare updateSplit calldata
    const prepRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/update-split/prepare`,
      headers,
      payload: { recipients: updatedRecipients },
    })
    expect(prepRes.statusCode).toBe(200)
    const prepared = prepRes.json()
    expect(prepared.to).toBe(W_DEPLOYED_SPLIT)
    expect(prepared.controllerAddress).toBe(W_SAFE)
    expect(prepared.calldata.startsWith('0x')).toBe(true)

    // Sync BEFORE on-chain hash changes -> rejected with 409 onchain_hash_mismatch
    const earlySync = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/update-split/sync`,
      headers,
      payload: { recipients: updatedRecipients },
    })
    expect(earlySync.statusCode).toBe(409)
    expect(earlySync.json().error).toBe('onchain_hash_mismatch')

    // Simulate Safe executing updateSplit on-chain
    mockOnChainSplitHash = prepared.splitHash
    const okSync = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${created.id}/update-split/sync`,
      headers,
      payload: { recipients: updatedRecipients },
    })
    expect(okSync.statusCode).toBe(200)
    const synced = okSync.json().contract
    expect(synced.splitHash).toBe(prepared.splitHash)
    expect(synced.recipients).toHaveLength(3)
    expect(synced.recipients.map((r: any) => r.percentDisplay)).toEqual(['70.00', '20.00', '10.00'])
  })
})
