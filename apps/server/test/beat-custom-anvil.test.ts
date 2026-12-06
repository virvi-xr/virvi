import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { Contract, JsonRpcProvider, Network, Wallet, id as keccakText } from 'ethers'
import { and, eq } from 'drizzle-orm'
import { BEAT_CLAIM_GRACE_MS } from '@virvixr/shared'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { beatClaims, beatHoldings, beatPayments, beats } from '../src/db/schema.js'
import { runCustomBeatDispense } from '../src/beats/job.js'
import { indexBeatHoldings, rpcLogReader } from '../src/beats/holdings.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

/**
 * Real end-to-end integration test for customer-owned VirviBrandedBeat contracts on a local Anvil EVM (LIV-247).
 * Covers: deterministic contract-scoped baseUri -> real wallet deploy -> bytecode & ownership registration ->
 * contract-scoped ERC-7572 metadata -> createBeat -> batched mintTo with MintSkipped receiver isolation ->
 * closeBeat -> TransferSingle holdings indexing -> organizer revokeRole detection.
 */

const hasAnvil = spawnSync('anvil', ['--version']).status === 0

// Anvil's public dev accounts 0 (organizer/owner) and 1 (Virvi delegated minter).
const ORGANIZER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const MINTER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
const MINTER_ROLE = keccakText('MINTER_ROLE')

const BRANDED_ABI = [
  'function name() external view returns (string)',
  'function symbol() external view returns (string)',
  'function owner() external view returns (address)',
  'function contractURI() external view returns (string)',
  'function uri(uint256 id) external view returns (string)',
  'function exists(uint256 id) external view returns (bool)',
  'function closed(uint256 id) external view returns (bool)',
  'function balanceOf(address account, uint256 id) external view returns (uint256)',
  'function hasRole(bytes32 role, address account) external view returns (bool)',
  'function revokeRole(bytes32 role, address account) external',
] as const

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => ok(port))
    })
  })
}

describe.skipIf(!hasAnvil)('VirviBrandedBeat end-to-end lifecycle on Anvil (LIV-247)', () => {
  let anvil: ChildProcess
  let rpcUrl: string
  let provider: JsonRpcProvider
  let app: Awaited<ReturnType<typeof testApp>>

  const saved = {
    amoyRpc: config.beats.rpc['polygon-amoy'],
    minterKey: config.beats.minterKey,
    beatsEnabled: config.beats.enabled,
    publicUrl: config.publicUrl,
  }

  beforeAll(async () => {
    const port = await freePort()
    anvil = spawn('anvil', ['--chain-id', '80002', '--port', String(port), '--silent'], { stdio: 'ignore' })
    rpcUrl = `http://127.0.0.1:${port}`
    provider = new JsonRpcProvider(rpcUrl, Network.from(80002), { staticNetwork: true, cacheTimeout: -1 })
    for (let i = 0; ; i++) {
      try {
        await provider.getBlockNumber()
        break
      } catch {
        if (i > 100) throw new Error('anvil did not start')
      }
      await new Promise((r) => setTimeout(r, 100))
    }
  })

  afterAll(() => {
    anvil?.kill()
    provider?.destroy()
  })

  beforeEach(async () => {
    await resetDb()
    config.beats.rpc['polygon-amoy'] = rpcUrl
    config.beats.minterKey = MINTER_KEY
    ;(config.beats as { enabled: boolean }).enabled = true
    ;(config as { publicUrl: string }).publicUrl = 'https://virvi.test'
    app = await testApp()
  })

  afterEach(async () => {
    config.beats.rpc['polygon-amoy'] = saved.amoyRpc
    config.beats.minterKey = saved.minterKey
    ;(config.beats as { enabled: boolean }).enabled = saved.beatsEnabled
    ;(config as { publicUrl: string }).publicUrl = saved.publicUrl
    await app.close()
  })

  it('deploys with contract-scoped baseUri, registers on-chain, batch-mints with MintSkipped isolation, closes, indexes holdings, and detects revocation', async () => {
    const organizerWallet = new Wallet(ORGANIZER_KEY, provider)
    const minterWallet = new Wallet(MINTER_KEY, provider)
    const organizer = await createUser({ displayName: 'Roustan Host' })
    const jwt = tokenFor(organizer)
    const { scene } = await createScene(organizer, 'Live Gallery')

    // 1. Prepare bytecode with organizer's real pending nonce so constructor gets contract-scoped baseUri
    const nonce = await provider.getTransactionCount(organizerWallet.address, 'pending')
    const prepRes = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts/deploy-prepare',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        chain: 'polygon-amoy',
        collectionName: 'Roustan Live Mementos',
        collectionSymbol: 'ROUSTAN',
        adminAddress: organizerWallet.address,
        deployerAddress: organizerWallet.address,
        deployerNonce: nonce,
      },
    })
    expect(prepRes.statusCode).toBe(200)
    const prep = prepRes.json().deployment
    expect(prep.predictedAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(prep.deployerNonce).toBe(nonce)
    expect(prep.baseUri).toBe(`https://virvi.test/api/beats/metadata/polygon-amoy/${prep.predictedAddress.toLowerCase()}/`)

    // 2. Broadcast real deployment transaction from organizer's wallet on Anvil
    const deployTx = await organizerWallet.sendTransaction({ data: prep.deployData })
    const deployReceipt = (await deployTx.wait())!
    expect(deployReceipt.status).toBe(1)
    const contractAddress = deployReceipt.contractAddress!
    expect(contractAddress.toLowerCase()).toBe(prep.predictedAddress.toLowerCase())

    const branded = new Contract(contractAddress, BRANDED_ABI, organizerWallet)
    expect(await branded.name()).toBe('Roustan Live Mementos')
    expect(await branded.symbol()).toBe('ROUSTAN')
    expect((await branded.owner()).toLowerCase()).toBe(organizerWallet.address.toLowerCase())
    expect(await branded.hasRole(MINTER_ROLE, minterWallet.address)).toBe(true)
    expect(await branded.contractURI()).toBe(
      `https://virvi.test/api/beats/metadata/polygon-amoy/${contractAddress.toLowerCase()}/contract.json`,
    )
    expect(await branded.uri(42n)).toBe(
      `https://virvi.test/api/beats/metadata/polygon-amoy/${contractAddress.toLowerCase()}/42.json`,
    )

    // 3. Sign EIP-191 ownership challenge & register deployed contract (live on-chain inspection, no mock!)
    const chalRes = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts/ownership-challenge',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { chain: 'polygon-amoy', address: contractAddress },
    })
    expect(chalRes.statusCode).toBe(200)
    const ownershipSignature = await organizerWallet.signMessage(chalRes.json().message)

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts/register-deployed',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        chain: 'polygon-amoy',
        address: contractAddress,
        name: 'Roustan Live Mementos',
        ownershipSignature,
      },
    })
    expect(regRes.statusCode).toBe(201)
    const registered = regRes.json().contract
    expect(registered.origin).toBe('virvi_branded')
    expect(registered.delegationVerified).toBe(true)

    // 4. Verify contract-scoped ERC-7572 collection metadata serves organizer's brand (not shared "Virvi BEAT")
    const colMetaRes = await app.inject({
      method: 'GET',
      url: `/api/beats/metadata/polygon-amoy/${contractAddress.toLowerCase()}/contract.json`,
    })
    expect(colMetaRes.statusCode).toBe(200)
    expect(colMetaRes.json()).toMatchObject({
      name: 'Roustan Live Mementos',
      symbol: 'ROUSTAN',
    })

    // 5. Deploy a reverting smart-contract receiver (`revert(0, 0)`) to verify MintSkipped isolation in batched mintTo
    const badTx = await organizerWallet.sendTransaction({ data: '0x6460006000fd6000526005601bf3' })
    const badContractAddress = (await badTx.wait())!.contractAddress!

    // 6. Create a paid, live BEAT attached to this branded contract with 3 claims (2 EOAs + 1 reverting contract)
    const now = new Date()
    const [beat] = await db
      .insert(beats)
      .values({
        ownerId: organizer.id,
        sceneId: scene.id,
        customContractId: registered.id,
        contractAddress: contractAddress.toLowerCase(),
        chain: 'polygon-amoy',
        tokenId: 42n,
        name: 'Opening Night',
        description: 'Live bodypaint opening night attendance token.',
        imageUrl: 'https://virvi.test/uploads/opening-night.png',
        supplyCap: 100,
        tradeable: false,
        status: 'live',
        startsAt: new Date(now.getTime() - 60_000),
        endsAt: new Date(now.getTime() + 3_600_000),
      })
      .returning()

    const [payment] = await db
      .insert(beatPayments)
      .values({
        beatId: beat.id,
        kind: 'create',
        capFrom: 0,
        capTo: 100,
        method: 'card',
        amountCents: 1000,
        status: 'paid',
        paidAt: now,
      })
      .returning()

    await db.update(beats).set({ paymentId: payment.id }).where(eq(beats.id, beat.id))

    const attendee1 = Wallet.createRandom().address.toLowerCase()
    const attendee2 = Wallet.createRandom().address.toLowerCase()
    const badWallet = badContractAddress.toLowerCase()

    await db.insert(beatClaims).values([
      { beatId: beat.id, wallet: attendee1, consentVersion: 1, status: 'claimed', claimedAt: now },
      { beatId: beat.id, wallet: attendee2, consentVersion: 1, status: 'claimed', claimedAt: now },
      { beatId: beat.id, wallet: badWallet, consentVersion: 1, status: 'claimed', claimedAt: now },
    ])

    // 7. Run worker pass: creates tokenId 42 on-chain and batch-mints all 3 recipients in ONE mintTo tx
    const tick = { moved: 0, sent: 0, confirmed: 0, failed: 0 }
    await runCustomBeatDispense(now, tick)
    expect(tick.sent).toBe(2) // 1 createBeat tx + 1 batched mintTo tx (NOT 3 separate mint txs!)
    expect(tick.confirmed).toBe(2)
    expect(tick.failed).toBe(1) // badContractAddress cleanly skipped via MintSkipped

    expect(await branded.exists(42n)).toBe(true)
    expect(await branded.balanceOf(attendee1, 42n)).toBe(1n)
    expect(await branded.balanceOf(attendee2, 42n)).toBe(1n)
    expect(await branded.balanceOf(badWallet, 42n)).toBe(0n)

    const updatedClaims = await db.select().from(beatClaims).where(eq(beatClaims.beatId, beat.id))
    const byWallet = new Map(updatedClaims.map((c) => [c.wallet!, c]))
    expect(byWallet.get(attendee1)?.status).toBe('minted')
    expect(byWallet.get(attendee2)?.status).toBe('minted')
    expect(byWallet.get(attendee1)?.mintTx).toBeTruthy()
    // Both EOAs share the exact same batch transaction hash
    expect(byWallet.get(attendee1)?.mintTx).toBe(byWallet.get(attendee2)?.mintTx)
    expect(byWallet.get(badWallet)?.status).toBe('failed')
    expect(byWallet.get(badWallet)?.failReason).toBe('receiver_rejected')

    // 8. Token metadata endpoint resolves contract-scoped token #42
    const tokMetaRes = await app.inject({
      method: 'GET',
      url: `/api/beats/metadata/polygon-amoy/${contractAddress.toLowerCase()}/42.json`,
    })
    expect(tokMetaRes.statusCode).toBe(200)
    expect(tokMetaRes.json().name).toBe('Opening Night')

    // 9. End the BEAT past grace window -> worker calls closeBeat(42) on-chain
    await db
      .update(beats)
      .set({
        status: 'ended',
        endsAt: new Date(now.getTime() - BEAT_CLAIM_GRACE_MS - 60_000),
      })
      .where(eq(beats.id, beat.id))

    const closeTick = { moved: 0, sent: 0, confirmed: 0, failed: 0 }
    await runCustomBeatDispense(now, closeTick)
    expect(closeTick.sent).toBe(1)
    expect(closeTick.confirmed).toBe(1)
    expect(await branded.closed(42n)).toBe(true)
    const [closedBeat] = await db.select().from(beats).where(eq(beats.id, beat.id))
    expect(closedBeat.closedOnChainAt).not.toBeNull()

    // 10. Re-index holdings from on-chain TransferSingle logs after clearing beat_holdings
    // Advance Anvil blocks past polygon-amoy confirmations so indexBeatHoldings sees the mint block
    await provider.send('anvil_mine', ['0x20'])
    await db.delete(beatHoldings)
    const idx = await indexBeatHoldings('polygon-amoy', rpcLogReader(provider))
    expect(idx.contracts).toBeGreaterThanOrEqual(1)
    expect(idx.transfers).toBeGreaterThanOrEqual(2)
    const indexedRows = await db
      .select()
      .from(beatHoldings)
      .where(and(eq(beatHoldings.contract, contractAddress.toLowerCase()), eq(beatHoldings.tokenId, 42n)))
    expect(indexedRows.map((h) => h.wallet).sort()).toEqual([attendee1, attendee2].sort())

    // 11. Organizer revokes MINTER_ROLE on-chain -> verify-delegation detects revocation immediately
    const revokeTx = await branded.revokeRole(MINTER_ROLE, minterWallet.address)
    await revokeTx.wait()
    const verifyRes = await app.inject({
      method: 'POST',
      url: `/api/beats/contracts/${registered.id}/verify-delegation`,
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(verifyRes.statusCode).toBe(200)
    expect(verifyRes.json().contract.delegationVerified).toBe(false)
  }, 60_000)
})
