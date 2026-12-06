import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../src/db/connection.js'
import { events } from '../src/db/schema.js'
import {
  matchesRuntimeBytecode,
  setVaultChainClientForTest,
  type VaultChainClient,
  type VaultOnChainState,
} from '../src/contracts/vaults.js'
import { VAULT_ARTIFACTS } from '../src/contracts/vault-artifacts.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const W_PAYER = '0x1111111111111111111111111111111111111111'
const W_BENEF = '0x2222222222222222222222222222222222222222'
const W_ARBITER = '0x3333333333333333333333333333333333333333'
const W_WINNER = '0x4444444444444444444444444444444444444444'
const W_VAULT_1 = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const W_VAULT_2 = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const W_VAULT_3 = '0xcccccccccccccccccccccccccccccccccccccccc'
const W_VAULT_4 = '0xdddddddddddddddddddddddddddddddddddddddd'
const MANA_ADDR = '0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4'
const EVENT_UUID = '11111111-2222-4333-8444-555555555555'

describe('Creator Smart-Contract Vaults (Vesting/Retainer, Auto-Swap USDC, Event Prize Pool, Milestone Escrow)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let verifyResult = true

  const fakeVaultClient: VaultChainClient = {
    async verifyContractCode() {
      return verifyResult
    },
    async readVaultState(row): Promise<VaultOnChainState> {
      const base = {
        kind: row.kind,
        contractAddress: row.contractAddress!,
        chain: row.chain,
        chainId: 137,
        tokenSymbol: row.tokenSymbol,
        tokenDecimals: row.tokenDecimals,
        tokenAddress: row.tokenAddress,
      }
      if (row.kind === 'vesting') {
        return {
          ...base,
          vesting: {
            totalDepositedWei: '1200000000',
            formattedTotalDeposited: '1200',
            totalWithdrawnWei: '0',
            formattedTotalWithdrawn: '0',
            vestedWei: '600000000',
            formattedVested: '600',
            withdrawableWei: '600000000',
            formattedWithdrawable: '600',
            progressPercent: 50,
            canceled: false,
            canceledAt: 0,
            withdrawCalldata: '0x3ccfd60b',
            cancelCalldata: '0xea8a1af0',
          },
        }
      }
      if (row.kind === 'auto_swap') {
        return {
          ...base,
          autoSwap: {
            balances: [
              {
                symbol: 'MANA',
                name: 'Decentraland MANA',
                address: MANA_ADDR,
                isNative: false,
                decimals: 18,
                balanceWei: (500n * 10n ** 18n).toString(),
                formattedBalance: '500',
                isTarget: false,
                rescueCalldata: '0x1234',
              },
            ],
          },
        }
      }
      if (row.kind === 'prize_pool') {
        return {
          ...base,
          prizePool: {
            prizeBalanceWei: '1000000000',
            formattedPrizeBalance: '1000',
            totalAwardedWei: '0',
            formattedTotalAwarded: '0',
            refundAfter: Math.floor(Date.now() / 1000) + 14 * 86400,
            refundUnlocked: false,
            refunded: false,
            refundCalldata: '0x5678',
          },
        }
      }
      return {
        ...base,
        milestoneEscrow: {
          escrowBalanceWei: '1000000000',
          formattedEscrowBalance: '1000',
          totalBudgetWei: '1000000000',
          formattedTotalBudget: '1000',
          totalReleasedWei: '0',
          formattedTotalReleased: '0',
          disputed: false,
          resolved: false,
          milestones: [
            { index: 0, title: 'Concept', amountWei: '250000000', amountDisplay: '250', released: false, releaseCalldata: '0xaa' },
            { index: 1, title: 'Build', amountWei: '750000000', amountDisplay: '750', released: false, releaseCalldata: '0xbb' },
          ],
          refundCalldata: '0xcc',
          raiseDisputeCalldata: '0xdd',
        },
      }
    },
  }

  beforeAll(async () => {
    app = await testApp()
  })

  afterAll(async () => {
    setVaultChainClientForTest(null)
    await app.close()
  })

  beforeEach(async () => {
    await resetDb()
    verifyResult = true
    setVaultChainClientForTest(fakeVaultClient)
  })

  afterEach(() => {
    setVaultChainClientForTest(null)
  })

  it('creates, confirms deployment, encodes actions, and verifies all 4 creator vault types', async () => {
    const owner = await createUser({ displayName: 'Creator Lead' })
    const headers = { authorization: `Bearer ${tokenFor(owner)}` }

    // 1. Vesting / Cancelable Retainer
    const vestRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers,
      payload: {
        kind: 'vesting',
        name: 'Resident DJ Retainer',
        chain: 'polygon',
        token: 'USDC',
        config: {
          payer: W_PAYER,
          beneficiary: W_BENEF,
          beneficiaryLabel: 'dj.dcl.eth',
          durationDays: 90,
          cliffDays: 0,
          cancelable: true,
          targetAmount: '1200',
        },
      },
    })
    expect(vestRes.statusCode).toBe(201)
    const vest = vestRes.json().vault
    expect(vest.deployTx.contractName).toBe('VirviStreamRetainer')
    expect(vest.deployTx.data.startsWith('0x')).toBe(true)

    // Rejects confirm-deploy if no bytecode exists yet
    verifyResult = false
    const badConfirm = await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${vest.id}/confirm-deploy`,
      headers,
      payload: { contractAddress: W_VAULT_1 },
    })
    expect(badConfirm.statusCode).toBe(409)

    // Confirms once bytecode is live on-chain
    verifyResult = true
    const okConfirm = await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${vest.id}/confirm-deploy`,
      headers,
      payload: { contractAddress: W_VAULT_1, txHash: '0x' + '11'.repeat(32) },
    })
    expect(okConfirm.statusCode).toBe(200)
    expect(okConfirm.json().vault.status).toBe('deployed')

    // Encode ERC-20 fund action (returns approveTx + fund calldata)
    const fundAct = await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${vest.id}/encode-action`,
      headers,
      payload: { action: 'fund', amount: '1200' },
    })
    expect(fundAct.statusCode).toBe(200)
    expect(fundAct.json().approveTx.to).toBe(vest.tokenAddress)
    expect(fundAct.json().data.startsWith('0x')).toBe(true)

    // 2. Auto-Swap Receiver ("Receive in USDC")
    const swapRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers,
      payload: {
        kind: 'auto_swap',
        name: 'Wearable Sales -> USDC',
        chain: 'polygon',
        token: 'USDC',
        config: {
          recipient: W_BENEF,
          recipientLabel: 'Studio Split',
          defaultPoolFee: 3000,
        },
      },
    })
    expect(swapRes.statusCode).toBe(201)
    const swap = swapRes.json().vault
    expect(swap.deployTx.contractName).toBe('VirviAutoSwapReceiver')
    await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${swap.id}/confirm-deploy`,
      headers,
      payload: { contractAddress: W_VAULT_2 },
    })
    const swapAct = await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${swap.id}/encode-action`,
      headers,
      payload: { action: 'swapAndForward', inputToken: MANA_ADDR, poolFee: 3000, minAmountOut: '240' },
    })
    expect(swapAct.statusCode).toBe(200)
    expect(swapAct.json().to.toLowerCase()).toBe(W_VAULT_2)

    // 3. Pre-Funded Event Prize Pool + Public Attendee Verification (requires owning the linked event)
    const outsider = await createUser({ displayName: 'Outsider' })
    const outsiderHeaders = { authorization: `Bearer ${tokenFor(outsider)}` }
    const [ownedEvent] = await db
      .insert(events)
      .values({ id: EVENT_UUID, ownerId: owner.id, name: 'DCL Build Jam' })
      .returning()

    // Outsider cannot attach a spoofed Prize Pool to someone else's event
    const hijackPrize = await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers: outsiderHeaders,
      payload: {
        kind: 'prize_pool',
        name: 'Fake Prize Pool',
        chain: 'polygon',
        token: 'USDC',
        linkedEventId: ownedEvent.id,
        config: { organizer: W_PAYER, funder: W_PAYER, lockDays: 14 },
      },
    })
    expect(hijackPrize.statusCode).toBe(403)

    const prizeRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers,
      payload: {
        kind: 'prize_pool',
        name: 'DCL Build Jam Prize Pool',
        chain: 'polygon',
        token: 'USDC',
        linkedEventId: ownedEvent.id,
        config: {
          organizer: W_PAYER,
          funder: W_PAYER,
          lockDays: 14,
          eventTitle: 'DCL Build Jam',
          targetTotal: '1000',
          prizeTiers: [
            { label: '1st Place', amount: '600' },
            { label: '2nd Place', amount: '400' },
          ],
        },
      },
    })
    expect(prizeRes.statusCode).toBe(201)
    const prize = prizeRes.json().vault
    expect(prize.shareToken).toBeTruthy()
    await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${prize.id}/confirm-deploy`,
      headers,
      payload: { contractAddress: W_VAULT_3 },
    })

    // Cannot re-confirm an already deployed vault to swap its contractAddress
    const reconfirm = await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${prize.id}/confirm-deploy`,
      headers,
      payload: { contractAddress: W_VAULT_1 },
    })
    expect(reconfirm.statusCode).toBe(409)

    // Runtime bytecode verifier matches compiled bytecode even when immutable slots differ, and rejects tampered code
    const sample = VAULT_ARTIFACTS.VirviPrizePool
    expect(matchesRuntimeBytecode(sample.deployedBytecode, sample.deployedBytecode, sample.immutableRanges)).toBe(true)
    expect(matchesRuntimeBytecode('0x60806040', sample.deployedBytecode, sample.immutableRanges)).toBe(false)

    // Unauthenticated attendee verification by share token & by event ID
    const pubPrize = await app.inject({ method: 'GET', url: `/api/contracts/vaults/public/${prize.shareToken}` })
    expect(pubPrize.statusCode).toBe(200)
    expect(pubPrize.json().chainState.prizePool.formattedPrizeBalance).toBe('1000')

    const byEvent = await app.inject({ method: 'GET', url: `/api/contracts/vaults/by-event/${EVENT_UUID}` })
    expect(byEvent.statusCode).toBe(200)
    expect(byEvent.json().pools).toHaveLength(1)

    const awardAct = await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${prize.id}/encode-action`,
      headers,
      payload: { action: 'awardWinners', winners: [{ address: W_WINNER, amount: '600' }] },
    })
    expect(awardAct.statusCode).toBe(200)
    expect(awardAct.json().data.startsWith('0x')).toBe(true)

    // 4. Milestone Escrow / Commission
    const escRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers,
      payload: {
        kind: 'milestone_escrow',
        name: 'Custom Venue Build Commission',
        chain: 'polygon',
        token: 'USDC',
        config: {
          client: W_PAYER,
          provider: W_BENEF,
          arbiter: W_ARBITER,
          milestones: [
            { title: 'Concept', amount: '250' },
            { title: 'Build & Deploy', amount: '750' },
          ],
        },
      },
    })
    expect(escRes.statusCode).toBe(201)
    const esc = escRes.json().vault
    expect(esc.deployTx.contractName).toBe('VirviMilestoneEscrow')
    expect(esc.config.totalBudgetDisplay).toBe('1000')
    await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${esc.id}/confirm-deploy`,
      headers,
      payload: { contractAddress: W_VAULT_4 },
    })
    const escState = await app.inject({
      method: 'GET',
      url: `/api/contracts/vaults/${esc.id}/chain`,
      headers,
    })
    expect(escState.statusCode).toBe(200)
    expect(escState.json().milestoneEscrow.milestones).toHaveLength(2)

    const dispAct = await app.inject({
      method: 'POST',
      url: `/api/contracts/vaults/${esc.id}/encode-action`,
      headers,
      payload: { action: 'resolveDispute', providerAmount: '500', clientAmount: '500' },
    })
    expect(dispAct.statusCode).toBe(200)
    expect(dispAct.json().data.startsWith('0x')).toBe(true)
  })

  it('rejects control chars in vault names, serializes concurrent deploy confirmation on the same address, and guards non-UUIDs', async () => {
    const { confirmCreatorVaultDeploy, deleteDraftCreatorVault, getCreatorVaultForUser } = await import('../src/contracts/vaults.js')
    const owner = await createUser()
    const headers = { authorization: `Bearer ${tokenFor(owner)}` }

    // Control characters in name rejected
    const badName = await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers,
      payload: {
        kind: 'auto_swap',
        name: 'Bad\r\nName',
        chain: 'polygon',
        token: 'USDC',
        config: { recipient: W_BENEF },
      },
    })
    expect(badName.statusCode).toBe(400)

    // Two drafts racing to confirm the same on-chain address: exactly one wins
    const d1 = (await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers,
      payload: { kind: 'auto_swap', name: 'Race A', chain: 'polygon', token: 'USDC', config: { recipient: W_BENEF } },
    })).json().vault
    const d2 = (await app.inject({
      method: 'POST',
      url: '/api/contracts/vaults',
      headers,
      payload: { kind: 'auto_swap', name: 'Race B', chain: 'polygon', token: 'USDC', config: { recipient: W_BENEF } },
    })).json().vault

    const raceAddr = '0x0000000000000000000000000000000000009999'
    const [r1, r2] = await Promise.all([
      app.inject({ method: 'POST', url: `/api/contracts/vaults/${d1.id}/confirm-deploy`, headers, payload: { contractAddress: raceAddr } }),
      app.inject({ method: 'POST', url: `/api/contracts/vaults/${d2.id}/confirm-deploy`, headers, payload: { contractAddress: raceAddr } }),
    ])
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409])

    // Non-UUID service calls return clean 404 ContractsError
    await expect(getCreatorVaultForUser('not-a-uuid', owner.id)).rejects.toMatchObject({ status: 404, code: 'vault_not_found' })
    await expect(confirmCreatorVaultDeploy('not-a-uuid', owner.id, { contractAddress: raceAddr })).rejects.toMatchObject({ status: 404, code: 'vault_not_found' })
    await expect(deleteDraftCreatorVault('not-a-uuid', owner.id)).rejects.toMatchObject({ status: 404, code: 'vault_not_found' })
  })
})
