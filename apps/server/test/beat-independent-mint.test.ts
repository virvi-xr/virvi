import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest'
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'
import { Contract, ContractFactory, Interface, JsonRpcProvider, Network, NonceManager, Wallet, id as keccakText, parseEther } from 'ethers'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { beatClaims, beatContracts, beats } from '../src/db/schema.js'
import { setBeatCustomProviderForTest } from '../src/beats/custom-contracts.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'
// @ts-expect-error standalone .mjs tool
import { BEAT_ABI, loadVerifiedEligibility, planIndependentMint } from '../../../tools/virvi-mint/virvi-mint.mjs'

/**
 * LIV-251: Independent BEAT token issuance during Virvi outages.
 * Tests both the standalone offline CLI (`tools/virvi-mint/virvi-mint.mjs`) and
 * server-side on-chain recovery reconciliation (`POST /api/beats/:beatId/reconcile-independent`).
 */

const TOOL = fileURLToPath(new URL('../../../tools/virvi-mint/virvi-mint.mjs', import.meta.url))
const BRANDED_ARTIFACT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../contracts/out/VirviBrandedBeat.sol/VirviBrandedBeat.json')
const hasAnvil = spawnSync('anvil', ['--version']).status === 0
const hasBrandedAnvil = hasAnvil && existsSync(BRANDED_ARTIFACT)

// Anvil well-known dev keys (account 0 = organizer/admin, account 1 = Virvi relayer minter)
const ORGANIZER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const RELAYER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
const ORGANIZER_ADDR = new Wallet(ORGANIZER_KEY).address

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createNetServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => ok(port))
    })
  })
}

function runCli(args: string[], env: Record<string, string> = {}) {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [TOOL, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...env },
      }),
    }
  } catch (e: any) {
    return { code: (e.status ?? 1) as number, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

describe('independent BEAT issuance (mock RPC & server reconciliation)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let dir: string
  let rpcServer: HttpServer | null = null
  let rpcUrl = ''
  const prevBeatsEnabled = config.beats.enabled

  const CONTRACT_ADDR = '0x1111111111111111111111111111111111111111'
  const W_ELIGIBLE_1 = '0x2222222222222222222222222222222222222222'
  const W_ELIGIBLE_2 = '0x3333333333333333333333333333333333333333'
  const W_ALREADY_ONCHAIN = '0x4444444444444444444444444444444444444444'
  const W_REMOVED = '0x5555555555555555555555555555555555555555'
  const TX_CREATE = '0x' + 'a'.repeat(64)
  const TX_MINT = '0x' + 'b'.repeat(64)
  const TX_REVERTED = '0x' + 'c'.repeat(64)
  const iface = new Interface(BEAT_ABI)

  let mockState = {
    chainId: 80002,
    hasMinterRole: false,
    hasAdminRole: true,
    beatExists: false,
    beatClosed: false,
    onChainMinted: new Set<string>([W_ALREADY_ONCHAIN.toLowerCase()]),
    balanceWei: parseEther('5'),
  }

  beforeEach(async () => {
    await resetDb()
    config.beats.enabled = true
    app = await testApp()
    dir = mkdtempSync(join(tmpdir(), 'virvi-mint-'))
    mockState = {
      chainId: 80002,
      hasMinterRole: false,
      hasAdminRole: true,
      beatExists: false,
      beatClosed: false,
      onChainMinted: new Set<string>([W_ALREADY_ONCHAIN.toLowerCase()]),
      balanceWei: parseEther('5'),
    }

    const port = await freePort()
    rpcUrl = `http://127.0.0.1:${port}`
    rpcServer = createHttpServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}')
        const list = Array.isArray(parsed) ? parsed : [parsed]
        const handleOne = (rpc: any) => {
          const { id, method, params = [] } = rpc
          if (method === 'eth_chainId') return { jsonrpc: '2.0', id, result: '0x' + mockState.chainId.toString(16) }
          if (method === 'eth_getCode') return { jsonrpc: '2.0', id, result: '0x60806040' }
          if (method === 'eth_getBalance') return { jsonrpc: '2.0', id, result: '0x' + mockState.balanceWei.toString(16) }
          if (method === 'eth_getTransactionCount') return { jsonrpc: '2.0', id, result: '0x3' }
          if (method === 'eth_gasPrice') return { jsonrpc: '2.0', id, result: '0x6fc23ac00' } // 30 gwei
          if (method === 'eth_maxPriorityFeePerGas') return { jsonrpc: '2.0', id, result: '0x6fc23ac00' }
          if (method === 'eth_getBlockByNumber') {
            return {
              jsonrpc: '2.0',
              id,
              result: {
                number: '0x64',
                hash: '0x' + '1'.repeat(64),
                parentHash: '0x' + '0'.repeat(64),
                timestamp: '0x' + Math.floor(Date.UTC(2026, 11, 7, 20, 0, 0) / 1000).toString(16),
                baseFeePerGas: '0x3b9aca00', // 1 gwei
                gasLimit: '0x1c9c380',
                gasUsed: '0x5208',
                miner: '0x' + '0'.repeat(40),
                difficulty: '0x0',
                extraData: '0x',
                nonce: '0x0000000000000000',
                transactions: [],
              },
            }
          }
          if (method === 'eth_estimateGas') {
            return { jsonrpc: '2.0', id, result: '0x30d40' } // 200_000
          }
          if (method === 'eth_call') {
            const data: string = params[0]?.data || '0x'
            const fn = iface.parseTransaction({ data })
            if (fn?.name === 'MINTER_ROLE') {
              return { jsonrpc: '2.0', id, result: iface.encodeFunctionResult('MINTER_ROLE', [keccakText('MINTER_ROLE')]) }
            }
            if (fn?.name === 'DEFAULT_ADMIN_ROLE') {
              return { jsonrpc: '2.0', id, result: iface.encodeFunctionResult('DEFAULT_ADMIN_ROLE', ['0x' + '0'.repeat(64)]) }
            }
            if (fn?.name === 'hasRole') {
              const role = String(fn.args[0]).toLowerCase()
              const isMinter = role === keccakText('MINTER_ROLE').toLowerCase()
              const has = isMinter ? mockState.hasMinterRole : mockState.hasAdminRole
              return { jsonrpc: '2.0', id, result: iface.encodeFunctionResult('hasRole', [has]) }
            }
            if (fn?.name === 'exists') {
              return { jsonrpc: '2.0', id, result: iface.encodeFunctionResult('exists', [mockState.beatExists]) }
            }
            if (fn?.name === 'closed') {
              return { jsonrpc: '2.0', id, result: iface.encodeFunctionResult('closed', [mockState.beatClosed]) }
            }
            if (fn?.name === 'minted') {
              const addr = String(fn.args[1]).toLowerCase()
              return { jsonrpc: '2.0', id, result: iface.encodeFunctionResult('minted', [mockState.onChainMinted.has(addr)]) }
            }
          }
          if (method === 'eth_getTransactionReceipt') {
            const hash = String(params[0]).toLowerCase()
            if (hash === TX_CREATE) {
              const log = iface.encodeEventLog(iface.getEvent('BeatCreated')!, [42n, false])
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  transactionHash: TX_CREATE,
                  transactionIndex: '0x0',
                  blockHash: '0x' + '1'.repeat(64),
                  blockNumber: '0x64',
                  from: ORGANIZER_ADDR,
                  to: CONTRACT_ADDR,
                  cumulativeGasUsed: '0x10000',
                  gasUsed: '0x10000',
                  effectiveGasPrice: '0x6fc23ac00',
                  type: '0x2',
                  status: '0x1',
                  logsBloom: '0x' + '0'.repeat(512),
                  logs: [{
                    address: CONTRACT_ADDR,
                    topics: log.topics,
                    data: log.data,
                    blockNumber: '0x64',
                    transactionHash: TX_CREATE,
                    transactionIndex: '0x0',
                    blockHash: '0x' + '1'.repeat(64),
                    logIndex: '0x0',
                    removed: false,
                  }],
                },
              }
            }
            if (hash === TX_MINT) {
              const log1 = iface.encodeEventLog(iface.getEvent('TransferSingle')!, [ORGANIZER_ADDR, '0x' + '0'.repeat(40), W_ELIGIBLE_1, 42n, 1n])
              const log2 = iface.encodeEventLog(iface.getEvent('TransferSingle')!, [ORGANIZER_ADDR, '0x' + '0'.repeat(40), W_ELIGIBLE_2, 42n, 1n])
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  transactionHash: TX_MINT,
                  transactionIndex: '0x1',
                  blockHash: '0x' + '1'.repeat(64),
                  blockNumber: '0x64',
                  from: ORGANIZER_ADDR,
                  to: CONTRACT_ADDR,
                  cumulativeGasUsed: '0x20000',
                  gasUsed: '0x20000',
                  effectiveGasPrice: '0x6fc23ac00',
                  type: '0x2',
                  status: '0x1',
                  logsBloom: '0x' + '0'.repeat(512),
                  logs: [
                    {
                      address: CONTRACT_ADDR,
                      topics: log1.topics,
                      data: log1.data,
                      blockNumber: '0x64',
                      transactionHash: TX_MINT,
                      transactionIndex: '0x1',
                      blockHash: '0x' + '1'.repeat(64),
                      logIndex: '0x0',
                      removed: false,
                    },
                    {
                      address: CONTRACT_ADDR,
                      topics: log2.topics,
                      data: log2.data,
                      blockNumber: '0x64',
                      transactionHash: TX_MINT,
                      transactionIndex: '0x1',
                      blockHash: '0x' + '1'.repeat(64),
                      logIndex: '0x1',
                      removed: false,
                    },
                  ],
                },
              }
            }
            if (hash === TX_REVERTED) {
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  transactionHash: TX_REVERTED,
                  transactionIndex: '0x0',
                  blockHash: '0x' + '1'.repeat(64),
                  blockNumber: '0x64',
                  from: ORGANIZER_ADDR,
                  to: CONTRACT_ADDR,
                  cumulativeGasUsed: '0x10000',
                  gasUsed: '0x10000',
                  effectiveGasPrice: '0x6fc23ac00',
                  type: '0x2',
                  status: '0x0',
                  logsBloom: '0x' + '0'.repeat(512),
                  logs: [],
                },
              }
            }
            return { jsonrpc: '2.0', id, result: null }
          }
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported method ${method}` } }
        }
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(Array.isArray(parsed) ? list.map(handleOne) : handleOne(list[0])))
      })
    })
    await new Promise<void>((ok) => rpcServer!.listen(port, '127.0.0.1', () => ok()))
    setBeatCustomProviderForTest(() => new JsonRpcProvider(rpcUrl, Network.from(80002), { staticNetwork: true }))
  })

  afterEach(async () => {
    setBeatCustomProviderForTest(null)
    config.beats.enabled = prevBeatsEnabled
    await app.close()
    await new Promise<void>((ok) => rpcServer?.close(() => ok()))
    rmSync(dir, { recursive: true, force: true })
  })

  async function seedBeatWithExport() {
    const owner = await createUser({ name: 'Organizer', wallet: ORGANIZER_ADDR })
    const [cc] = await db.insert(beatContracts).values({
      ownerUserId: owner.id,
      chain: 'polygon-amoy',
      address: CONTRACT_ADDR,
      addressLower: CONTRACT_ADDR.toLowerCase(),
      name: 'Organizer Pass',
      symbol: 'ORGP',
      origin: 'virvi_branded',
      standard: 'erc1155',
      distributionMode: 'delegated_mint',
      mintFunctionSignature: 'mintTo(uint256,address[])',
      capabilities: {
        hasOnChainMintedGuard: true,
        hasReceiverGasGuard: true,
        canBatchMint: true,
        canCloseOnChain: true,
        supportsReissue: true,
        metadataHostedBy: 'virvi',
      },
      delegationVerified: true,
    }).returning()

    const T0 = new Date('2026-12-07T18:00:00Z')
    const [beat] = await db.insert(beats).values({
      chain: 'polygon-amoy',
      tokenId: 42,
      ownerUserId: owner.id,
      name: 'Outage Recovery Summit',
      description: 'Test BEAT',
      startsAt: T0,
      endsAt: new Date(T0.getTime() + 3600_000),
      status: 'live',
      contractAddress: CONTRACT_ADDR,
      customContractId: cc.id,
    }).returning()

    await db.insert(beatClaims).values([
      { beatId: beat.id, wallet: W_ELIGIBLE_1, displayName: 'Alice', consentVersion: 3, status: 'claimed', claimedAt: T0 },
      { beatId: beat.id, wallet: W_ELIGIBLE_2, displayName: 'Bob', consentVersion: 3, status: 'failed', claimedAt: T0, failReason: 'rpc_down' },
      { beatId: beat.id, wallet: W_ALREADY_ONCHAIN, displayName: 'Cara', consentVersion: 3, status: 'claimed', claimedAt: T0 },
      { beatId: beat.id, wallet: W_REMOVED, displayName: 'Mallory', consentVersion: 3, status: 'removed', claimedAt: T0 },
    ])

    const expRes = await app.inject({ method: 'GET', url: '/api/me/export.zip', headers: { authorization: `Bearer ${tokenFor(owner)}` } })
    expect(expRes.statusCode).toBe(200)
    const zipPath = join(dir, 'virvi-export.zip')
    writeFileSync(zipPath, expRes.rawPayload)
    return { owner, beat, cc, zipPath }
  }

  it('imports verified eligibility from export zip, rejects tampered zips, previews fees, and checks duplicates on-chain', async () => {
    const { beat, zipPath } = await seedBeatWithExport()

    // 1. Export includes beat-contracts.json and verified eligibility skips removed claims
    const elig = await loadVerifiedEligibility(zipPath, beat.id)
    expect(elig.contract.address).toBe(CONTRACT_ADDR)
    expect(elig.contract.mintSignature).toBe('mintTo(uint256,address[])')
    expect(elig.beat.tokenId).toBe('42')
    expect(elig.eligible.map((e: any) => e.wallet).sort()).toEqual([W_ELIGIBLE_1, W_ELIGIBLE_2, W_ALREADY_ONCHAIN].sort())

    // 2. Tampered zip is refused immediately
    const unpacked = unzipSync(new Uint8Array(readFileSync(zipPath)))
    const attKey = `beats/${beat.id}/attendance.csv`
    unpacked[attKey] = new TextEncoder().encode(new TextDecoder().decode(unpacked[attKey]) + '0x9999999999999999999999999999999999999999,Evil,claimed,decentraland,,,,,\r\n')
    const tampered = join(dir, 'tampered.zip')
    writeFileSync(tampered, zipSync(unpacked))
    await expect(loadVerifiedEligibility(tampered, beat.id)).rejects.toThrow(/SHA-256 verification/)

    // 3. Preview without --auto-grant-minter surfaces clear admin-role blocker
    const blocked = await planIndependentMint({
      exportPath: zipPath,
      beatSelector: beat.id,
      rpcUrl,
      fromAddress: ORGANIZER_ADDR,
      autoGrantMinter: false,
    })
    expect(blocked.blockers.some((b: string) => b.includes('--auto-grant-minter'))).toBe(true)

    // 4. Preview with --auto-grant-minter and existing BEAT checks on-chain minted(), skips Cara, plans grantRole + mintTo
    mockState.beatExists = true
    const plan = await planIndependentMint({
      exportPath: zipPath,
      beatSelector: beat.id,
      rpcUrl,
      fromAddress: ORGANIZER_ADDR,
      autoGrantMinter: true,
    })
    expect(plan.blockers).toEqual([])
    expect(plan.summary.alreadyMintedOnChain).toBe(1)
    expect(plan.alreadyMintedOnChain).toEqual([W_ALREADY_ONCHAIN])
    expect(plan.summary.toMintCount).toBe(2)
    expect(plan.transactions.map((t: any) => t.kind)).toEqual(['grant_minter', 'mint'])
    expect(plan.transactions[1].wallets.slice().sort()).toEqual([W_ELIGIBLE_1, W_ELIGIBLE_2].sort())
    expect(BigInt(plan.summary.totalEstimatedMaxCostWei)).toBeGreaterThan(0n)

    // 5. CLI refuses `mint` without --execute and refuses world-readable key files
    expect(runCli(['mint', zipPath, beat.id, '--rpc', rpcUrl]).code).toBe(2)
    const badKey = join(dir, 'open.key')
    writeFileSync(badKey, ORGANIZER_KEY)
    chmodSync(badKey, 0o644)
    const keyRes = runCli(['mint', zipPath, beat.id, '--rpc', rpcUrl, '--key-file', badKey, '--execute'])
    expect(keyRes.code).toBe(2)
    expect(keyRes.out).toMatch(/permissions are too open/i)
  })

  it('reconciles independent mint receipts on-chain on recovery and enforces host auth', async () => {
    const { owner, beat } = await seedBeatWithExport()
    const stranger = await createUser({ name: 'Stranger' })

    // Auth checks
    expect((await app.inject({ method: 'POST', url: `/api/beats/${beat.id}/reconcile-independent`, payload: {} })).statusCode).toBe(401)
    expect((await app.inject({
      method: 'POST',
      url: `/api/beats/${beat.id}/reconcile-independent`,
      headers: { authorization: `Bearer ${tokenFor(stranger)}` },
      payload: {},
    })).statusCode).toBe(403)

    // Mismatched receipt beatId rejected
    expect((await app.inject({
      method: 'POST',
      url: `/api/beats/${beat.id}/reconcile-independent`,
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
      payload: { receipt: { beatId: '00000000-0000-4000-8000-000000000000', transactions: [] } },
    })).statusCode).toBe(400)

    // Reconcile receipt containing createBeat, mintTo (Alice + Bob), a reverted tx, plus live on-chain check (Cara)
    const res = await app.inject({
      method: 'POST',
      url: `/api/beats/${beat.id}/reconcile-independent`,
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
      payload: {
        receipt: {
          format: 'virvi-independent-mint-receipt',
          version: 1,
          beatId: beat.id,
          transactions: [
            { kind: 'create_beat', txHash: TX_CREATE },
            { kind: 'mint', txHash: TX_MINT },
            { kind: 'mint', txHash: TX_REVERTED },
          ],
        },
        checkOnChain: true,
      },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toMatchObject({
      beatId: beat.id,
      reconciled: 3,
      alreadyMinted: 0,
      stillPending: 0,
      createdOnChain: true,
    })
    expect(body.verifiedTxHashes).toEqual([TX_CREATE, TX_MINT])
    expect(body.unmatchedTxHashes).toEqual([{ txHash: TX_REVERTED, reason: 'reverted' }])

    // Verify DB state: Alice & Bob have TX_MINT, Cara marked minted via on-chain scan, Mallory stays removed
    const rows = await db.select().from(beatClaims)
    const byWallet = Object.fromEntries(rows.map((r) => [r.wallet!.toLowerCase(), r]))
    expect(byWallet[W_ELIGIBLE_1.toLowerCase()].status).toBe('minted')
    expect(byWallet[W_ELIGIBLE_1.toLowerCase()].mintTx).toBe(TX_MINT)
    expect(byWallet[W_ELIGIBLE_2.toLowerCase()].status).toBe('minted')
    expect(byWallet[W_ELIGIBLE_2.toLowerCase()].mintTx).toBe(TX_MINT)
    expect(byWallet[W_ELIGIBLE_2.toLowerCase()].failReason).toBeNull()
    expect(byWallet[W_ALREADY_ONCHAIN.toLowerCase()].status).toBe('minted')
    expect(byWallet[W_REMOVED.toLowerCase()].status).toBe('removed')

    const updatedBeat = await db.query.beats.findFirst({ where: (b, { eq }) => eq(b.id, beat.id) })
    expect(updatedBeat?.createdOnChainTx).toBe(TX_CREATE)
    expect(updatedBeat?.createdOnChainAt).not.toBeNull()

    // Re-running reconciliation is completely idempotent
    const second = await app.inject({
      method: 'POST',
      url: `/api/beats/${beat.id}/reconcile-independent`,
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
      payload: { txHashes: [TX_MINT], checkOnChain: true },
    })
    expect(second.statusCode).toBe(200)
    expect(second.json()).toMatchObject({ reconciled: 0, alreadyMinted: 3, stillPending: 0 })
  })
})

describe.skipIf(!hasBrandedAnvil)('independent BEAT issuance end-to-end with Virvi OFFLINE on Anvil', () => {
  let anvil: ChildProcess
  let rpcUrl = ''
  let provider: JsonRpcProvider
  let contractAddr = ''
  let dir = ''
  const prevBeatsEnabled = config.beats.enabled

  beforeAll(async () => {
    const port = await freePort()
    anvil = spawn('anvil', ['--chain-id', '80002', '--port', String(port), '--silent'], { stdio: 'ignore' })
    rpcUrl = `http://127.0.0.1:${port}`
    provider = new JsonRpcProvider(rpcUrl, Network.from(80002), { staticNetwork: true })
    for (let i = 0; ; i++) {
      try { await provider.getBlockNumber(); break } catch { if (i > 100) throw new Error('anvil did not start') }
      await new Promise((r) => setTimeout(r, 100))
    }

    const artifact = JSON.parse(readFileSync(BRANDED_ARTIFACT, 'utf8'))
    const admin = new NonceManager(new Wallet(ORGANIZER_KEY, provider))
    const relayer = new Wallet(RELAYER_KEY)
    const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, admin)
    const deployed = await factory.deploy('Offline Test BEAT', 'OTB', ORGANIZER_ADDR, relayer.address, 'https://example.test/beats/')
    await deployed.waitForDeployment()
    contractAddr = await deployed.getAddress()
  })

  afterAll(() => {
    setBeatCustomProviderForTest(null)
    config.beats.enabled = prevBeatsEnabled
    anvil?.kill()
    provider?.destroy()
  })

  beforeEach(async () => {
    await resetDb()
    config.beats.enabled = true
    dir = mkdtempSync(join(tmpdir(), 'virvi-mint-anvil-'))
    setBeatCustomProviderForTest(() => new JsonRpcProvider(rpcUrl, Network.from(80002), { staticNetwork: true }))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('mints to attendees from organizer wallet while Virvi is completely shut down, prevents duplicates, and reconciles on recovery', async () => {
    let app = await testApp()
    const owner = await createUser({ name: 'Host', wallet: ORGANIZER_ADDR })
    const [cc] = await db.insert(beatContracts).values({
      ownerUserId: owner.id,
      chain: 'polygon-amoy',
      address: contractAddr,
      addressLower: contractAddr.toLowerCase(),
      name: 'Offline Test BEAT',
      symbol: 'OTB',
      origin: 'virvi_branded',
      standard: 'erc1155',
      distributionMode: 'delegated_mint',
      mintFunctionSignature: 'mintTo(uint256,address[])',
      capabilities: {
        hasOnChainMintedGuard: true,
        hasReceiverGasGuard: true,
        canBatchMint: true,
        canCloseOnChain: true,
        supportsReissue: true,
        metadataHostedBy: 'virvi',
      },
      delegationVerified: true,
    }).returning()

    const T0 = new Date('2026-12-07T18:00:00Z')
    const [beat] = await db.insert(beats).values({
      chain: 'polygon-amoy',
      tokenId: 7,
      ownerUserId: owner.id,
      name: 'Offline Live Demo',
      description: 'Minted with Virvi offline',
      startsAt: T0,
      endsAt: new Date(T0.getTime() + 3600_000),
      status: 'live',
      contractAddress: contractAddr,
      customContractId: cc.id,
    }).returning()

    const attendeeA = Wallet.createRandom().address
    const attendeeB = Wallet.createRandom().address
    const removedWallet = Wallet.createRandom().address

    await db.insert(beatClaims).values([
      { beatId: beat.id, wallet: attendeeA, displayName: 'Attendee A', consentVersion: 3, status: 'claimed', claimedAt: T0 },
      { beatId: beat.id, wallet: attendeeB, displayName: 'Attendee B', consentVersion: 3, status: 'claimed', claimedAt: T0 },
      { beatId: beat.id, wallet: removedWallet, displayName: 'Removed', consentVersion: 3, status: 'removed', claimedAt: T0 },
    ])

    // Organizer downloads their verified export before the outage
    const expRes = await app.inject({ method: 'GET', url: '/api/me/export.zip', headers: { authorization: `Bearer ${tokenFor(owner)}` } })
    expect(expRes.statusCode).toBe(200)
    const zipPath = join(dir, 'virvi-export.zip')
    writeFileSync(zipPath, expRes.rawPayload)

    // SIMULATE FULL VIRVI OUTAGE: shut down the Virvi server completely!
    await app.close()

    const planFile = join(dir, 'plan.json')
    const receiptFile = join(dir, 'receipt.json')

    // 1. Preview transactions & fees offline against independent Anvil RPC
    const previewRes = runCli([
      'preview', zipPath, 'Offline Live Demo',
      '--rpc', rpcUrl,
      '--from', ORGANIZER_ADDR,
      '--auto-grant-minter',
      '--out-plan', planFile,
      '--json',
    ])
    expect(previewRes.code).toBe(0)
    const preview = JSON.parse(previewRes.out)
    expect(preview.summary.toMintCount).toBe(2)
    expect(preview.transactions.map((t: any) => t.kind)).toEqual(['grant_minter', 'create_beat', 'mint'])
    expect(existsSync(planFile)).toBe(true)

    // 2. Execute independent mint using organizer wallet while Virvi is offline
    const mintRes = runCli(
      [
        'mint', zipPath, beat.id,
        '--rpc', rpcUrl,
        '--receipt', receiptFile,
        '--auto-grant-minter',
        '--execute',
        '--json',
      ],
      { VIRVI_MINT_KEY: ORGANIZER_KEY },
    )
    expect(mintRes.code).toBe(0)
    const mintOut = JSON.parse(mintRes.out)
    expect(mintOut.sentCount).toBe(3)
    expect(mintOut.receipt.transactions).toHaveLength(3)
    const mintTx = mintOut.receipt.transactions.find((t: any) => t.kind === 'mint')
    expect(mintTx.confirmedWallets.sort()).toEqual([attendeeA, attendeeB].sort())

    // 3. Verify tokens actually arrived on-chain on VirviBrandedBeat
    const reader = new Contract(contractAddr, BEAT_ABI, provider)
    expect(await reader.exists(7n)).toBe(true)
    expect(await reader['balanceOf(address,uint256)'](attendeeA, 7n)).toBe(1n)
    expect(await reader['balanceOf(address,uint256)'](attendeeB, 7n)).toBe(1n)
    expect(await reader['balanceOf(address,uint256)'](removedWallet, 7n)).toBe(0n)

    // 4. Duplicate prevention: re-running WITH receipt AND WITHOUT receipt sends 0 transactions!
    const retryWithReceipt = runCli(
      ['mint', zipPath, beat.id, '--rpc', rpcUrl, '--receipt', receiptFile, '--execute', '--json'],
      { VIRVI_MINT_KEY: ORGANIZER_KEY },
    )
    expect(retryWithReceipt.code).toBe(0)
    expect(JSON.parse(retryWithReceipt.out).sentCount).toBe(0)

    const retryOnChainOnly = runCli(
      ['mint', zipPath, beat.id, '--rpc', rpcUrl, '--receipt', join(dir, 'fresh-receipt.json'), '--execute', '--json'],
      { VIRVI_MINT_KEY: ORGANIZER_KEY },
    )
    expect(retryOnChainOnly.code).toBe(0)
    expect(JSON.parse(retryOnChainOnly.out).sentCount).toBe(0)

    // 5. VIRVI RECOVERS: boot Virvi back up and reconcile the independent mint receipt!
    app = await testApp()
    try {
      const receiptPayload = JSON.parse(readFileSync(receiptFile, 'utf8'))
      const recRes = await app.inject({
        method: 'POST',
        url: `/api/beats/${beat.id}/reconcile-independent`,
        headers: { authorization: `Bearer ${tokenFor(owner)}` },
        payload: { receipt: receiptPayload },
      })
      expect(recRes.statusCode).toBe(200)
      expect(recRes.json()).toMatchObject({
        reconciled: 2,
        alreadyMinted: 0,
        stillPending: 0,
        createdOnChain: true,
      })

      const claims = await db.select().from(beatClaims)
      const byWallet = Object.fromEntries(claims.map((c) => [c.wallet!.toLowerCase(), c]))
      expect(byWallet[attendeeA.toLowerCase()].status).toBe('minted')
      expect(byWallet[attendeeA.toLowerCase()].mintTx).toBe(mintTx.txHash)
      expect(byWallet[attendeeB.toLowerCase()].status).toBe('minted')
      expect(byWallet[attendeeB.toLowerCase()].mintTx).toBe(mintTx.txHash)
      expect(byWallet[removedWallet.toLowerCase()].status).toBe('removed')
    } finally {
      await app.close()
    }
  })
})
