#!/usr/bin/env node
// virvi-mint: independent BEAT token issuance during a Virvi outage (LIV-251).
//
// Reads a verified Virvi account export (virvi-export.zip), checks on-chain state directly against
// your own EVM RPC endpoint, previews every transaction and gas fee, prevents duplicate mints,
// signs with your organizer wallet, and writes a crash-safe receipt JSON to reconcile back into
// Virvi once Virvi is back online. Never talks to Virvi's servers.
//
//   node virvi-mint.mjs preview <export.zip> <beat> --rpc <url> --from <0x...> [options]
//   node virvi-mint.mjs mint    <export.zip> <beat> --rpc <url> --execute [options]
//   node virvi-mint.mjs version
//
// Wallet input for `mint --execute` (never pass private keys as CLI arguments):
//   VIRVI_MINT_KEY=0x...         organizer private key via environment variable
//   --key-file <path>            path to a private key file (must not be group/world readable on Unix)
//
// Options:
//   --rpc <url>                  independent EVM JSON-RPC endpoint (or VIRVI_RPC_URL)
//   --from <0x...>               organizer wallet address (for preview / Safe plan export)
//   --receipt <path>             local receipt journal JSON (default: virvi-mint-receipt-<beatId>.json)
//   --out-plan <path>            write transaction preview + Safe-compatible calldata plan JSON
//   --auto-grant-minter          if sender is contract DEFAULT_ADMIN_ROLE without MINTER_ROLE, include grantRole tx
//   --batch-size <n>             recipients per mintTo batch (default: 50, max: 200)
//   --max-fee-gwei <n>           refuse to send if maxFeePerGas exceeds this cap
//   --confirmations <n>          confirmations to wait per tx (default: 1)
//   --contract <0x...>           override contract address (if not in export)
//   --token-id <uint256>         override token ID
//   --signature <sig>            override mint function signature
//   --standard <erc1155|erc721>  override token standard
//   --vault <0x...>              vault wallet address for vault_transfer contracts
//   --chain <name>               override chain (polygon | polygon-amoy | base)
//   --chain-id <n>               override expected chain ID
//   --json                       print structured JSON output
//   --execute                    required to broadcast transactions
//
// Exit codes: 0 ok, 1 verification/preflight/execution failure, 2 wrong arguments.
//
// SPDX-License-Identifier: GPL-3.0-only. Copyright Livication LLC. Source: https://github.com/virvi-xr/virvi

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_UNCOMPRESSED_BYTES,
  RecoverError,
  attendanceOf,
  gapsOf,
  readZip,
  sha256,
  verify,
} from '../virvi-recover/virvi-recover.mjs'

export const TOOL_VERSION = '1.0.0'
export const RECEIPT_FORMAT = 'virvi-independent-mint-receipt'
export const RECEIPT_VERSION = 1

export const CHAIN_DEFAULTS = {
  polygon: { chainId: 137, symbol: 'POL', minTipGwei: 30n, maxFeeGwei: 1000n },
  'polygon-amoy': { chainId: 80002, symbol: 'POL', minTipGwei: 30n, maxFeeGwei: 300n },
  base: { chainId: 8453, symbol: 'ETH', minTipGwei: 1n, maxFeeGwei: 50n },
}

export const SUPPORTED_MINT_SIGNATURES = new Set([
  'mintTo(uint256,address[])',
  'mint(address,uint256,uint256,bytes)',
  'mint(address,uint256,uint256)',
  'safeMint(address)',
  'mint(address)',
])

export const BEAT_ABI = [
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
  'function MINTER_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function grantRole(bytes32 role, address account)',
  'function exists(uint256 id) view returns (bool)',
  'function closed(uint256 id) view returns (bool)',
  'function minted(uint256 id, address account) view returns (bool)',
  'function createBeat(uint256 id, bool isTradeable)',
  'function mintTo(uint256 id, address[] to) returns (uint256)',
  'function mint(address to, uint256 id, uint256 amount, bytes data)',
  'function mint(address to, uint256 id, uint256 amount)',
  'function safeMint(address to)',
  'function mint(address to)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
  'function safeTransferFrom(address from, address to, uint256 tokenId)',
  'function isApprovedForAll(address account, address operator) view returns (bool)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
  'event BeatCreated(uint256 indexed id, bool tradeable)',
  'event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)',
  'event MintSkipped(uint256 indexed id, address indexed to)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
]

const GWEI = 1_000_000_000n
const RECEIVER_GAS = 120_000n
const GUARD_RESERVE = 10_000n
const GAS_PER_RECIPIENT = (RECEIVER_GAS * 64n) / 63n + GUARD_RESERVE
const MAX_BATCH_GAS_LIMIT = 15_000_000n
const MAX_BATCH_LIMIT = 200
const DEFAULT_BATCH_SIZE = 50
const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/
const ZERO_ADDR = '0x0000000000000000000000000000000000000000'
const ELIGIBLE_STATUSES = new Set(['claimed', 'minting', 'failed'])

export class MintError extends Error {
  constructor(message, exitCode = 2) {
    super(message)
    this.exitCode = exitCode
  }
}

let cachedEthers = null

/** Loads ethers v6 from local/standard resolution, or falls back to apps/server/node_modules inside the Virvi repo. */
export async function loadEthers() {
  if (cachedEthers) return cachedEthers
  try {
    cachedEthers = await import('ethers')
    return cachedEthers
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err
  }
  const req = createRequire(import.meta.url)
  const fallback = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/server/node_modules/ethers')
  if (existsSync(fallback)) {
    cachedEthers = req(fallback)
    return cachedEthers
  }
  throw new MintError('Missing "ethers" (v6). Run "npm install ethers" in this directory or run from a Virvi checkout.', 2)
}

function readJsonFile(files, path, fallback) {
  const b = files.get(path)
  if (!b) return fallback
  try {
    return JSON.parse(b.toString('utf8'))
  } catch {
    throw new MintError(`${path} inside the export is not valid JSON.`, 1)
  }
}

function normalizeAddress(ethers, raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!ETH_ADDR_RE.test(trimmed)) return null
  const checksummed = ethers.getAddress(trimmed)
  return checksummed === ZERO_ADDR ? null : checksummed
}

/**
 * Loads and cryptographically verifies a Virvi export zip, then extracts verified eligibility
 * records and contract configuration for one BEAT.
 */
export async function loadVerifiedEligibility(exportPath, beatSelector, overrides = {}) {
  const ethers = await loadEthers()
  if (!exportPath) throw new MintError('Name the verified export zip (e.g. virvi-export.zip).', 2)
  if (!beatSelector) throw new MintError('Name the BEAT id or title to issue.', 2)
  if (!existsSync(exportPath)) throw new MintError(`No export file found at ${exportPath}.`, 2)
  const st = statSync(exportPath)
  if (!st.isFile()) throw new MintError(`${exportPath} is not a regular file.`, 2)
  if (st.size > MAX_UNCOMPRESSED_BYTES) throw new MintError(`Export exceeds ${MAX_UNCOMPRESSED_BYTES}-byte limit.`, 1)

  let files
  try {
    files = readZip(readFileSync(exportPath))
  } catch (e) {
    throw new MintError(e instanceof RecoverError ? e.message : `Failed to read zip: ${e?.message ?? e}`, e?.exitCode ?? 1)
  }
  const { problems, manifest } = verify(files)
  if (problems.length) {
    throw new MintError(`Export failed SHA-256 verification (${problems.length} problem${problems.length === 1 ? '' : 's'}): ${problems.join('; ')}`, 1)
  }

  const exportManifestSha256 = sha256(files.get('manifest.json'))
  const allBeats = readJsonFile(files, 'beats.json', [])
  const matches = allBeats.filter(
    (b) => b.id === beatSelector || String(b.name ?? '').toLowerCase() === String(beatSelector).toLowerCase(),
  )
  if (matches.length === 0) throw new MintError(`No BEAT "${beatSelector}" found in this export.`, 1)
  if (matches.length > 1) {
    throw new MintError(`Multiple BEATs match "${beatSelector}". Pass the exact BEAT UUID instead.`, 1)
  }
  const beat = matches[0]
  const allContracts = readJsonFile(files, 'beat-contracts.json', [])
  const linkedContract =
    (beat.customContractId ? allContracts.find((c) => c.id === beat.customContractId) : null) ??
    (beat.contractAddress
      ? allContracts.find((c) => c.chain === beat.chain && String(c.address ?? '').toLowerCase() === String(beat.contractAddress).toLowerCase())
      : null) ??
    null

  const chain = String(overrides.chain || linkedContract?.chain || beat.chain || 'polygon').toLowerCase()
  const chainDefaults = CHAIN_DEFAULTS[chain] ?? { chainId: Number(overrides.chainId || 0), symbol: 'NATIVE', minTipGwei: 1n, maxFeeGwei: 1000n }
  const expectedChainId = overrides.chainId ? Number(overrides.chainId) : chainDefaults.chainId
  if (!Number.isInteger(expectedChainId) || expectedChainId <= 0) {
    throw new MintError(`Unknown chain "${chain}". Pass --chain polygon|polygon-amoy|base or --chain-id <number>.`, 2)
  }

  const rawContract = overrides.contract || linkedContract?.address || beat.contractAddress
  const contractAddress = normalizeAddress(ethers, rawContract)
  if (!contractAddress) {
    throw new MintError(
      'This BEAT has no custom contract address in the export. Pass --contract <0x...> to specify your contract.',
      1,
    )
  }

  const origin = linkedContract?.origin ?? (overrides.signature && overrides.signature !== 'mintTo(uint256,address[])' ? 'external_imported' : 'virvi_branded')
  const standard = String(overrides.standard || linkedContract?.standard || 'erc1155').toLowerCase()
  if (standard !== 'erc1155' && standard !== 'erc721') {
    throw new MintError(`Unsupported standard "${standard}". Expected erc1155 or erc721.`, 2)
  }
  const distributionMode = overrides.vault
    ? 'vault_transfer'
    : (linkedContract?.distributionMode || 'delegated_mint')
  const mintSignature =
    distributionMode === 'vault_transfer'
      ? null
      : (overrides.signature || linkedContract?.mintFunctionSignature || (standard === 'erc1155' ? 'mintTo(uint256,address[])' : 'safeMint(address)'))
  if (distributionMode === 'delegated_mint' && !SUPPORTED_MINT_SIGNATURES.has(mintSignature)) {
    throw new MintError(`Unsupported mint signature "${mintSignature}".`, 2)
  }

  const rawTokenId = overrides.tokenId ?? beat.externalTokenId ?? linkedContract?.defaultTokenId ?? (beat.tokenId !== null && beat.tokenId !== undefined ? String(beat.tokenId) : null)
  const tokenId = rawTokenId !== null && rawTokenId !== undefined && String(rawTokenId).trim() !== '' ? String(rawTokenId).trim() : null
  if (tokenId !== null && !/^\d+$/.test(tokenId)) {
    throw new MintError(`Invalid token ID "${tokenId}". Must be a non-negative integer.`, 2)
  }
  if (standard === 'erc1155' && tokenId === null) {
    throw new MintError('ERC-1155 minting requires a token ID (pass --token-id <uint256>).', 1)
  }

  const vaultWallet = distributionMode === 'vault_transfer'
    ? normalizeAddress(ethers, overrides.vault || linkedContract?.vaultWallet)
    : null
  if (distributionMode === 'vault_transfer' && !vaultWallet) {
    throw new MintError('Vault transfer contracts require a vault wallet address (pass --vault <0x...>).', 1)
  }

  const rows = attendanceOf(files, beat.id)
  const trackingGaps = gapsOf(files, beat.id)

  const eligible = []
  const seenEligible = new Set()
  const alreadyMintedInExport = []
  const ineligible = []

  for (const row of rows) {
    const status = String(row.status ?? '').trim().toLowerCase()
    const mintTx = String(row.mintTx ?? '').trim()
    const wallet = normalizeAddress(ethers, row.wallet)
    if (status === 'minted' || mintTx) {
      if (wallet) alreadyMintedInExport.push({ wallet, status, mintTx: mintTx || null })
      continue
    }
    if (!ELIGIBLE_STATUSES.has(status) || !wallet) {
      ineligible.push({ wallet: row.wallet || null, status, reason: !wallet ? 'missing_or_invalid_wallet' : `status_${status}` })
      continue
    }
    const lower = wallet.toLowerCase()
    if (seenEligible.has(lower)) continue
    seenEligible.add(lower)
    eligible.push({
      wallet,
      displayName: row.displayName || null,
      status,
      source: row.source || null,
      claimedAt: row.claimedAt || null,
      secondsBridged: Number(row.secondsBridged) || 0,
    })
  }

  return {
    exportCreatedAt: manifest.createdAt ?? null,
    exportManifestSha256,
    beat: {
      id: beat.id,
      name: beat.name,
      chain,
      tradeable: Boolean(beat.tradeable),
      status: beat.status ?? null,
      tokenId,
    },
    contract: {
      address: contractAddress,
      chain,
      chainId: expectedChainId,
      nativeSymbol: chainDefaults.symbol,
      minTipGwei: chainDefaults.minTipGwei,
      defaultMaxFeeGwei: chainDefaults.maxFeeGwei,
      origin,
      standard,
      distributionMode,
      mintSignature,
      vaultWallet,
      hasOnChainMintedGuard:
        linkedContract?.capabilities?.hasOnChainMintedGuard ??
        (origin === 'virvi_branded' || mintSignature === 'mintTo(uint256,address[])'),
    },
    eligible,
    alreadyMintedInExport,
    ineligible,
    trackingGaps,
  }
}

export function loadReceipt(receiptPath) {
  if (!receiptPath || !existsSync(receiptPath)) return null
  const raw = JSON.parse(readFileSync(receiptPath, 'utf8'))
  if (!raw || raw.format !== RECEIPT_FORMAT || raw.version !== RECEIPT_VERSION || !Array.isArray(raw.transactions)) {
    throw new MintError(`Receipt file ${receiptPath} is not a valid ${RECEIPT_FORMAT} v${RECEIPT_VERSION} file.`, 1)
  }
  return raw
}

export function saveReceiptAtomic(receiptPath, receipt) {
  const full = resolve(receiptPath)
  mkdirSync(dirname(full), { recursive: true })
  const tmp = `${full}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmp, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, full)
}

function receiptConfirmedSet(receipt, beatId, contractAddress, tokenId) {
  const out = new Set()
  if (!receipt) return out
  if (receipt.beatId !== beatId) return out
  if (String(receipt.contractAddress ?? '').toLowerCase() !== contractAddress.toLowerCase()) return out
  if ((receipt.tokenId ?? null) !== (tokenId ?? null)) return out
  for (const tx of receipt.transactions ?? []) {
    for (const w of tx.confirmedWallets ?? []) {
      out.add(String(w).toLowerCase())
    }
  }
  return out
}

function encodeMintTx(iface, contractCfg, tokenId, wallets) {
  if (contractCfg.distributionMode === 'vault_transfer') {
    const to = wallets[0]
    if (contractCfg.standard === 'erc1155') {
      return iface.encodeFunctionData('safeTransferFrom(address,address,uint256,uint256,bytes)', [
        contractCfg.vaultWallet,
        to,
        BigInt(tokenId),
        1n,
        '0x',
      ])
    }
    return iface.encodeFunctionData('safeTransferFrom(address,address,uint256)', [
      contractCfg.vaultWallet,
      to,
      BigInt(tokenId),
    ])
  }
  const sig = contractCfg.mintSignature
  if (sig === 'mintTo(uint256,address[])') return iface.encodeFunctionData('mintTo', [BigInt(tokenId), wallets])
  if (sig === 'mint(address,uint256,uint256,bytes)') {
    return iface.encodeFunctionData('mint(address,uint256,uint256,bytes)', [wallets[0], BigInt(tokenId), 1n, '0x'])
  }
  if (sig === 'mint(address,uint256,uint256)') {
    return iface.encodeFunctionData('mint(address,uint256,uint256)', [wallets[0], BigInt(tokenId), 1n])
  }
  if (sig === 'safeMint(address)') return iface.encodeFunctionData('safeMint', [wallets[0]])
  if (sig === 'mint(address)') return iface.encodeFunctionData('mint(address)', [wallets[0]])
  throw new MintError(`Unsupported mint signature: ${sig}`, 2)
}

async function computeFees(provider, contractCfg, maxFeeGweiOverride) {
  const [feeData, latestBlock] = await Promise.all([
    provider.getFeeData(),
    provider.getBlock('latest').catch(() => null),
  ])
  const baseFee = latestBlock?.baseFeePerGas ?? null
  const minTip = contractCfg.minTipGwei * GWEI
  const rawTip = feeData.maxPriorityFeePerGas ?? minTip
  const maxPriorityFeePerGas = rawTip > minTip ? rawTip : minTip
  const floorMax = baseFee !== null ? baseFee * 2n + maxPriorityFeePerGas : (feeData.gasPrice ?? maxPriorityFeePerGas) * 2n + maxPriorityFeePerGas
  const maxFeePerGas = feeData.maxFeePerGas && feeData.maxFeePerGas > floorMax ? feeData.maxFeePerGas : floorMax
  const capGwei = maxFeeGweiOverride !== undefined && maxFeeGweiOverride !== null ? BigInt(maxFeeGweiOverride) : contractCfg.defaultMaxFeeGwei
  const maxFeeCapWei = capGwei * GWEI
  return {
    baseFeePerGas: baseFee,
    maxPriorityFeePerGas,
    maxFeePerGas,
    maxFeeCapWei,
    feeCeilingExceeded: maxFeePerGas > maxFeeCapWei,
  }
}

function fallbackGasLimit(kind, recipientCount) {
  if (kind === 'grant_minter') return 90_000n
  if (kind === 'create_beat') return 120_000n
  if (kind === 'mint_batch') {
    const est = 65_000n + GAS_PER_RECIPIENT * BigInt(recipientCount)
    return est > MAX_BATCH_GAS_LIMIT ? MAX_BATCH_GAS_LIMIT : est
  }
  return 180_000n
}

async function estimateCallGas(provider, { from, to, data, kind, recipientCount, hasPrereq }) {
  try {
    const est = await provider.estimateGas({ from, to, data })
    if (kind === 'mint_batch') {
      const padded = (est * 125n) / 100n
      const withGuard = est + GAS_PER_RECIPIENT * BigInt(recipientCount)
      const best = padded > withGuard ? padded : withGuard
      return { gasLimit: best > MAX_BATCH_GAS_LIMIT ? MAX_BATCH_GAS_LIMIT : best, estimatedBy: 'rpc_estimate' }
    }
    return { gasLimit: (est * 125n) / 100n, estimatedBy: 'rpc_estimate' }
  } catch (err) {
    if (hasPrereq) {
      return { gasLimit: fallbackGasLimit(kind, recipientCount), estimatedBy: 'fallback_pending_prereq' }
    }
    throw err
  }
}

/**
 * Inspects the target contract and organizer wallet on the independent RPC, deduplicates
 * recipients across export + local receipt + live chain state, and builds a full transaction
 * and fee preview plan.
 */
export async function planIndependentMint(opts) {
  const ethers = await loadEthers()
  const {
    exportPath,
    beatSelector,
    rpcUrl,
    fromAddress,
    receiptPath = null,
    autoGrantMinter = false,
    batchSize = DEFAULT_BATCH_SIZE,
    maxFeeGwei = null,
    overrides = {},
  } = opts

  if (!rpcUrl) throw new MintError('Pass an independent EVM RPC URL with --rpc <url> (or set VIRVI_RPC_URL).', 2)
  const sender = normalizeAddress(ethers, fromAddress)
  if (!sender) throw new MintError('Pass the organizer wallet address with --from <0x...> (or provide VIRVI_MINT_KEY / --key-file).', 2)
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_LIMIT) {
    throw new MintError(`--batch-size must be between 1 and ${MAX_BATCH_LIMIT}.`, 2)
  }

  const eligibility = await loadVerifiedEligibility(exportPath, beatSelector, overrides)
  const { beat, contract: cfg } = eligibility
  const existingReceipt = receiptPath ? loadReceipt(receiptPath) : null
  const inReceipt = receiptConfirmedSet(existingReceipt, beat.id, cfg.address, beat.tokenId)

  const provider = new ethers.JsonRpcProvider(rpcUrl, undefined, { staticNetwork: false })
  try {
    const net = await provider.getNetwork()
    const liveChainId = Number(net.chainId)
    const blockers = []
    if (liveChainId !== cfg.chainId) {
      blockers.push(`RPC chainId is ${liveChainId}, expected ${cfg.chainId} (${cfg.chain}). Pass --chain-id ${liveChainId} only if intentional.`)
    }

    const code = await provider.getCode(cfg.address)
    if (!code || code === '0x') {
      blockers.push(`No contract bytecode found at ${cfg.address} on chain ${liveChainId}.`)
    }

    const contract = new ethers.Contract(cfg.address, BEAT_ABI, provider)
    const iface = new ethers.Interface(BEAT_ABI)
    const [senderBalanceWei, startingNonce, fees] = await Promise.all([
      provider.getBalance(sender),
      provider.getTransactionCount(sender, 'pending'),
      computeFees(provider, cfg, maxFeeGwei),
    ])

    let needsGrantMinter = false
    let needsCreateBeat = false
    let beatExistsOnChain = true

    if (blockers.length === 0 && cfg.distributionMode === 'delegated_mint' && cfg.origin === 'virvi_branded') {
      const [minterRole, adminRole] = await Promise.all([
        contract.MINTER_ROLE().catch(() => ethers.id('MINTER_ROLE')),
        contract.DEFAULT_ADMIN_ROLE().catch(() => ethers.ZeroHash),
      ])
      const [hasMinter, hasAdmin] = await Promise.all([
        contract.hasRole(minterRole, sender).catch(() => false),
        contract.hasRole(adminRole, sender).catch(() => false),
      ])
      if (!hasMinter) {
        if (hasAdmin && autoGrantMinter) {
          needsGrantMinter = true
        } else if (hasAdmin) {
          blockers.push(
            `Organizer wallet ${sender} holds DEFAULT_ADMIN_ROLE but not MINTER_ROLE on ${cfg.address}. Re-run with --auto-grant-minter to include grantRole(MINTER_ROLE, ${sender}) before minting.`,
          )
        } else {
          blockers.push(`Wallet ${sender} does not hold MINTER_ROLE or DEFAULT_ADMIN_ROLE on ${cfg.address}.`)
        }
      }
      if (beat.tokenId !== null) {
        beatExistsOnChain = await contract.exists(BigInt(beat.tokenId)).catch(() => false)
        if (!beatExistsOnChain) {
          needsCreateBeat = true
        } else {
          const isClosed = await contract.closed(BigInt(beat.tokenId)).catch(() => false)
          if (isClosed) {
            blockers.push(`BEAT token #${beat.tokenId} is already closed on-chain and cannot mint more copies.`)
          }
        }
      }
    } else if (blockers.length === 0 && cfg.distributionMode === 'vault_transfer') {
      if (cfg.vaultWallet.toLowerCase() !== sender.toLowerCase()) {
        const approved = await contract.isApprovedForAll(cfg.vaultWallet, sender).catch(() => false)
        if (!approved) {
          blockers.push(`Wallet ${sender} is not approved for vault wallet ${cfg.vaultWallet} on ${cfg.address}.`)
        }
      }
    }

    // Deduplicate against local receipt and live on-chain state
    const alreadyMintedInReceipt = []
    const alreadyMintedOnChain = []
    const toMint = []

    for (const item of eligibility.eligible) {
      const lower = item.wallet.toLowerCase()
      if (inReceipt.has(lower)) {
        alreadyMintedInReceipt.push(item.wallet)
        continue
      }
      if (blockers.length === 0) {
        let onChainAlready = false
        if (cfg.hasOnChainMintedGuard && beat.tokenId !== null && beatExistsOnChain) {
          onChainAlready = await contract.minted(BigInt(beat.tokenId), item.wallet).catch(() => false)
        } else if (cfg.standard === 'erc1155' && beat.tokenId !== null) {
          const bal = await contract['balanceOf(address,uint256)'](item.wallet, BigInt(beat.tokenId)).catch(() => 0n)
          onChainAlready = bal > 0n
        } else if (cfg.standard === 'erc721') {
          const bal = await contract['balanceOf(address)'](item.wallet).catch(() => 0n)
          onChainAlready = bal > 0n
        }
        if (onChainAlready) {
          alreadyMintedOnChain.push(item.wallet)
          continue
        }
      }
      toMint.push(item.wallet)
    }

    const transactions = []
    let nonce = startingNonce
    let hasPrereq = false

    if (blockers.length === 0 && toMint.length > 0) {
      if (needsGrantMinter) {
        const minterRole = await contract.MINTER_ROLE().catch(() => ethers.id('MINTER_ROLE'))
        const data = iface.encodeFunctionData('grantRole', [minterRole, sender])
        const { gasLimit, estimatedBy } = await estimateCallGas(provider, {
          from: sender,
          to: cfg.address,
          data,
          kind: 'grant_minter',
          recipientCount: 0,
          hasPrereq: false,
        })
        transactions.push({
          index: transactions.length,
          kind: 'grant_minter',
          description: `Grant MINTER_ROLE to organizer wallet ${sender}`,
          to: cfg.address,
          value: '0',
          data,
          nonce: nonce++,
          wallets: [],
          gasLimit: gasLimit.toString(),
          estimatedBy,
          estimatedMaxCostWei: (gasLimit * fees.maxFeePerGas).toString(),
        })
        hasPrereq = true
      }

      if (needsCreateBeat) {
        const data = iface.encodeFunctionData('createBeat', [BigInt(beat.tokenId), beat.tradeable])
        const { gasLimit, estimatedBy } = await estimateCallGas(provider, {
          from: sender,
          to: cfg.address,
          data,
          kind: 'create_beat',
          recipientCount: 0,
          hasPrereq,
        })
        transactions.push({
          index: transactions.length,
          kind: 'create_beat',
          description: `Create BEAT token #${beat.tokenId} (tradeable: ${beat.tradeable})`,
          to: cfg.address,
          value: '0',
          data,
          nonce: nonce++,
          wallets: [],
          gasLimit: gasLimit.toString(),
          estimatedBy,
          estimatedMaxCostWei: (gasLimit * fees.maxFeePerGas).toString(),
        })
        hasPrereq = true
      }

      const canBatch = cfg.distributionMode === 'delegated_mint' && cfg.mintSignature === 'mintTo(uint256,address[])'
      const step = canBatch ? batchSize : 1
      for (let i = 0; i < toMint.length; i += step) {
        const chunk = toMint.slice(i, i + step)
        const data = encodeMintTx(iface, cfg, beat.tokenId, chunk)
        const kind = canBatch ? 'mint_batch' : 'mint_single'
        let gasLimit
        let estimatedBy
        try {
          const est = await estimateCallGas(provider, {
            from: sender,
            to: cfg.address,
            data,
            kind,
            recipientCount: chunk.length,
            hasPrereq,
          })
          gasLimit = est.gasLimit
          estimatedBy = est.estimatedBy
        } catch (err) {
          blockers.push(`Gas estimation reverted for ${chunk.length} recipient(s) starting at ${chunk[0]}: ${err?.shortMessage ?? err?.message ?? err}`)
          continue
        }
        transactions.push({
          index: transactions.length,
          kind: 'mint',
          callKind: kind,
          description: canBatch
            ? `Mint token #${beat.tokenId} to ${chunk.length} wallet${chunk.length === 1 ? '' : 's'}`
            : `Issue token${beat.tokenId ? ` #${beat.tokenId}` : ''} to ${chunk[0]}`,
          to: cfg.address,
          value: '0',
          data,
          nonce: nonce++,
          wallets: chunk,
          gasLimit: gasLimit.toString(),
          estimatedBy,
          estimatedMaxCostWei: (gasLimit * fees.maxFeePerGas).toString(),
        })
      }
    }

    const totalGasLimit = transactions.reduce((acc, t) => acc + BigInt(t.gasLimit), 0n)
    const totalEstimatedMaxCostWei = transactions.reduce((acc, t) => acc + BigInt(t.estimatedMaxCostWei), 0n)
    const insufficientBalance = totalEstimatedMaxCostWei > senderBalanceWei

    if (fees.feeCeilingExceeded && transactions.length > 0) {
      blockers.push(
        `Current maxFeePerGas (${ethers.formatUnits(fees.maxFeePerGas, 'gwei')} gwei) exceeds cap (${ethers.formatUnits(fees.maxFeeCapWei, 'gwei')} gwei).`,
      )
    }
    if (insufficientBalance && transactions.length > 0) {
      blockers.push(
        `Organizer wallet balance (${ethers.formatEther(senderBalanceWei)} ${cfg.nativeSymbol}) is below estimated worst-case fee (${ethers.formatEther(totalEstimatedMaxCostWei)} ${cfg.nativeSymbol}).`,
      )
    }

    return {
      format: 'virvi-independent-mint-plan',
      version: 1,
      toolVersion: TOOL_VERSION,
      generatedAt: new Date().toISOString(),
      exportManifestSha256: eligibility.exportManifestSha256,
      exportCreatedAt: eligibility.exportCreatedAt,
      beat,
      contract: {
        address: cfg.address,
        chain: cfg.chain,
        chainId: liveChainId,
        expectedChainId: cfg.chainId,
        nativeSymbol: cfg.nativeSymbol,
        origin: cfg.origin,
        standard: cfg.standard,
        distributionMode: cfg.distributionMode,
        mintSignature: cfg.mintSignature,
        vaultWallet: cfg.vaultWallet,
      },
      sender: {
        address: sender,
        balanceWei: senderBalanceWei.toString(),
        balanceFormatted: `${ethers.formatEther(senderBalanceWei)} ${cfg.nativeSymbol}`,
        startingNonce,
      },
      fees: {
        baseFeePerGasWei: fees.baseFeePerGas !== null ? fees.baseFeePerGas.toString() : null,
        maxPriorityFeePerGasWei: fees.maxPriorityFeePerGas.toString(),
        maxFeePerGasWei: fees.maxFeePerGas.toString(),
        maxFeeCapWei: fees.maxFeeCapWei.toString(),
        maxFeeGwei: ethers.formatUnits(fees.maxFeePerGas, 'gwei'),
        feeCeilingExceeded: fees.feeCeilingExceeded,
      },
      summary: {
        eligibleInExport: eligibility.eligible.length,
        alreadyMintedInExport: eligibility.alreadyMintedInExport.length,
        alreadyMintedInReceipt: alreadyMintedInReceipt.length,
        alreadyMintedOnChain: alreadyMintedOnChain.length,
        ineligibleInExport: eligibility.ineligible.length,
        toMintCount: toMint.length,
        transactionCount: transactions.length,
        totalGasLimit: totalGasLimit.toString(),
        totalEstimatedMaxCostWei: totalEstimatedMaxCostWei.toString(),
        totalEstimatedMaxCostFormatted: `${ethers.formatEther(totalEstimatedMaxCostWei)} ${cfg.nativeSymbol}`,
        insufficientBalance,
      },
      trackingGaps: eligibility.trackingGaps,
      alreadyMintedInReceipt,
      alreadyMintedOnChain,
      blockers,
      transactions,
    }
  } finally {
    provider.destroy()
  }
}

/**
 * Executes a planned independent mint using the organizer's private key against the independent
 * RPC, writing/updating the crash-safe receipt JSON after every single confirmed transaction.
 */
export async function executeIndependentMint(opts) {
  const ethers = await loadEthers()
  const {
    exportPath,
    beatSelector,
    rpcUrl,
    privateKey,
    receiptPath,
    autoGrantMinter = false,
    batchSize = DEFAULT_BATCH_SIZE,
    maxFeeGwei = null,
    confirmations = 1,
    overrides = {},
    onProgress = () => {},
  } = opts

  if (!privateKey || typeof privateKey !== 'string') {
    throw new MintError('Provide the organizer private key via VIRVI_MINT_KEY or --key-file.', 2)
  }
  const signerBase = new ethers.Wallet(privateKey.trim())
  const plan = await planIndependentMint({
    exportPath,
    beatSelector,
    rpcUrl,
    fromAddress: signerBase.address,
    receiptPath,
    autoGrantMinter,
    batchSize,
    maxFeeGwei,
    overrides,
  })

  if (plan.blockers.length > 0) {
    throw new MintError(`Preflight checks failed:\n  - ${plan.blockers.join('\n  - ')}`, 1)
  }

  const outReceiptPath = receiptPath || `virvi-mint-receipt-${plan.beat.id}.json`
  const receipt = loadReceipt(outReceiptPath) ?? {
    format: RECEIPT_FORMAT,
    version: RECEIPT_VERSION,
    toolVersion: TOOL_VERSION,
    beatId: plan.beat.id,
    beatName: plan.beat.name,
    chain: plan.contract.chain,
    chainId: plan.contract.chainId,
    contractAddress: plan.contract.address,
    tokenId: plan.beat.tokenId,
    distributionMode: plan.contract.distributionMode,
    mintSignature: plan.contract.mintSignature,
    minterAddress: signerBase.address,
    exportManifestSha256: plan.exportManifestSha256,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    transactions: [],
  }

  if (plan.transactions.length === 0) {
    return { plan, receipt, receiptPath: resolve(outReceiptPath), sentCount: 0 }
  }

  const provider = new ethers.JsonRpcProvider(rpcUrl, plan.contract.chainId, { staticNetwork: true })
  const signer = new ethers.Wallet(privateKey.trim(), provider)
  const iface = new ethers.Interface(BEAT_ABI)
  const contractLower = plan.contract.address.toLowerCase()
  const maxFeePerGas = BigInt(plan.fees.maxFeePerGasWei)
  const maxPriorityFeePerGas = BigInt(plan.fees.maxPriorityFeePerGasWei)

  let sentCount = 0
  try {
    let nonce = await provider.getTransactionCount(signer.address, 'pending')
    for (const planned of plan.transactions) {
      let gasLimit = BigInt(planned.gasLimit)
      if (planned.estimatedBy === 'fallback_pending_prereq') {
        const live = await estimateCallGas(provider, {
          from: signer.address,
          to: planned.to,
          data: planned.data,
          kind: planned.callKind || planned.kind,
          recipientCount: planned.wallets.length,
          hasPrereq: false,
        })
        gasLimit = live.gasLimit
      }

      onProgress(`Sending tx ${planned.index + 1}/${plan.transactions.length}: ${planned.description} (nonce ${nonce})...`)
      const txResp = await signer.sendTransaction({
        to: planned.to,
        data: planned.data,
        nonce,
        gasLimit,
        maxFeePerGas,
        maxPriorityFeePerGas,
      })
      nonce++
      sentCount++

      const txReceipt = await txResp.wait(confirmations)
      if (!txReceipt || txReceipt.status !== 1) {
        throw new MintError(`Transaction ${txResp.hash} reverted on-chain.`, 1)
      }

      const confirmedWallets = []
      const skippedWallets = []
      if (planned.kind === 'mint') {
        const confirmedSet = new Set()
        const skippedSet = new Set()
        for (const log of txReceipt.logs ?? []) {
          if (String(log.address ?? '').toLowerCase() !== contractLower) continue
          try {
            const parsed = iface.parseLog({ topics: [...log.topics], data: log.data })
            if (!parsed) continue
            if (parsed.name === 'TransferSingle') {
              const idMatch = plan.beat.tokenId === null || BigInt(parsed.args.id) === BigInt(plan.beat.tokenId)
              if (idMatch) confirmedSet.add(ethers.getAddress(String(parsed.args.to)))
            } else if (parsed.name === 'Transfer' && log.topics.length === 4) {
              confirmedSet.add(ethers.getAddress(String(parsed.args.to)))
            } else if (parsed.name === 'MintSkipped') {
              const idMatch = plan.beat.tokenId === null || BigInt(parsed.args.id) === BigInt(plan.beat.tokenId)
              if (idMatch) skippedSet.add(ethers.getAddress(String(parsed.args.to)))
            }
          } catch {
            // ignore unrelated logs
          }
        }
        for (const w of planned.wallets) {
          const cs = ethers.getAddress(w)
          if (confirmedSet.has(cs)) confirmedWallets.push(cs)
          else if (skippedSet.has(cs)) skippedWallets.push(cs)
        }
      }

      const gasUsed = txReceipt.gasUsed ?? 0n
      const effectiveGasPrice = txReceipt.gasPrice ?? maxFeePerGas
      receipt.transactions.push({
        kind: planned.kind,
        txHash: txReceipt.hash,
        blockNumber: Number(txReceipt.blockNumber),
        nonce: txResp.nonce,
        wallets: planned.wallets,
        confirmedWallets,
        skippedWallets,
        gasUsed: gasUsed.toString(),
        effectiveGasPriceWei: effectiveGasPrice.toString(),
        feePaidWei: (gasUsed * effectiveGasPrice).toString(),
        confirmedAt: new Date().toISOString(),
      })
      receipt.updatedAt = new Date().toISOString()
      saveReceiptAtomic(outReceiptPath, receipt)
      onProgress(`Confirmed ${txReceipt.hash} in block ${txReceipt.blockNumber} (${confirmedWallets.length} confirmed, ${skippedWallets.length} skipped).`)
    }
  } finally {
    provider.destroy()
  }

  return { plan, receipt, receiptPath: resolve(outReceiptPath), sentCount }
}

// ── CLI helpers ──────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const pos = []
  const flags = {}
  const boolFlags = new Set(['execute', 'json', 'auto-grant-minter', 'help', 'h', 'version'])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--') && a !== '-h') {
      pos.push(a)
      continue
    }
    const key = a.replace(/^-+/, '')
    if (boolFlags.has(key)) {
      flags[key] = true
    } else {
      const val = argv[++i]
      if (val === undefined) throw new MintError(`Flag --${key} requires a value.`, 2)
      flags[key] = val
    }
  }
  return { pos, flags }
}

function readPrivateKey(flags) {
  if (flags['key-file']) {
    const p = resolve(flags['key-file'])
    if (!existsSync(p)) throw new MintError(`Key file not found: ${p}`, 2)
    if (process.platform !== 'win32') {
      const mode = statSync(p).mode & 0o077
      if (mode !== 0) {
        throw new MintError(`Refusing key file ${p}: permissions are too open (run chmod 600 ${p}).`, 2)
      }
    }
    const key = readFileSync(p, 'utf8').trim()
    if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new MintError('Key file must contain a 0x-prefixed 32-byte hex private key.', 2)
    return key
  }
  const envKey = process.env.VIRVI_MINT_KEY?.trim()
  if (envKey) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(envKey)) throw new MintError('VIRVI_MINT_KEY must be a 0x-prefixed 32-byte hex private key.', 2)
    return envKey
  }
  return null
}

function printPlan(plan, out) {
  out(`Independent BEAT Issuance Preview — ${plan.beat.name} (${plan.beat.id})`)
  out(`  Contract: ${plan.contract.address} (${plan.contract.chain}, chainId ${plan.contract.chainId}, ${plan.contract.standard})`)
  if (plan.beat.tokenId !== null) out(`  Token ID: ${plan.beat.tokenId} (${plan.beat.tradeable ? 'tradeable' : 'soulbound'})`)
  out(`  Method:   ${plan.contract.distributionMode === 'vault_transfer' ? `vault_transfer from ${plan.contract.vaultWallet}` : plan.contract.mintSignature}`)
  out(`  Wallet:   ${plan.sender.address} (balance ${plan.sender.balanceFormatted}, nonce ${plan.sender.startingNonce})`)
  out(`  Fees:     maxFeePerGas ${Number(plan.fees.maxFeeGwei).toFixed(2)} gwei`)
  out(`  Records:  ${plan.summary.eligibleInExport} eligible in export, ${plan.summary.alreadyMintedInExport} already minted in export, ${plan.summary.alreadyMintedInReceipt} in receipt, ${plan.summary.alreadyMintedOnChain} already minted on-chain, ${plan.summary.ineligibleInExport} ineligible`)
  out(`  To mint:  ${plan.summary.toMintCount} wallet${plan.summary.toMintCount === 1 ? '' : 's'} across ${plan.summary.transactionCount} transaction${plan.summary.transactionCount === 1 ? '' : 's'} (worst-case fee ${plan.summary.totalEstimatedMaxCostFormatted})`)
  if (plan.trackingGaps.length > 0) {
    out(`  WARNING:  Attendance tracking was interrupted ${plan.trackingGaps.length} time(s); some attendees may have shorter recorded time.`)
  }
  for (const tx of plan.transactions) {
    out(`    #${tx.index + 1} [nonce ${tx.nonce}] ${tx.description} — gasLimit ${tx.gasLimit} (${tx.estimatedBy})`)
  }
  if (plan.blockers.length > 0) {
    out(`  Blockers (${plan.blockers.length}):`)
    for (const b of plan.blockers) out(`    - ${b}`)
  } else if (plan.transactions.length === 0) {
    out('  Nothing left to mint: every eligible wallet is already minted.')
  }
}

export async function run(argv, out = console.log) {
  const { pos, flags } = parseArgs(argv)
  const [cmd, exportPath, beatSelector] = pos

  if (!cmd || cmd === 'help' || flags.help || flags.h) {
    out(
      readFileSync(new URL(import.meta.url), 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('//'))
        .slice(0, 35)
        .map((l) => l.replace(/^\/\/ ?/, ''))
        .join('\n'),
    )
    return 0
  }
  if (cmd === 'version' || flags.version) {
    out(`virvi-mint ${TOOL_VERSION} (receipt format v${RECEIPT_VERSION})`)
    return 0
  }

  const rpcUrl = flags.rpc || process.env.VIRVI_RPC_URL
  const overrides = {
    contract: flags.contract,
    tokenId: flags['token-id'],
    signature: flags.signature,
    standard: flags.standard,
    vault: flags.vault,
    chain: flags.chain,
    chainId: flags['chain-id'],
  }
  const batchSize = flags['batch-size'] ? Number(flags['batch-size']) : DEFAULT_BATCH_SIZE
  const maxFeeGwei = flags['max-fee-gwei'] ? Number(flags['max-fee-gwei']) : null
  const confirmations = flags.confirmations ? Number(flags.confirmations) : 1

  if (cmd === 'preview' || cmd === 'plan') {
    const privateKey = readPrivateKey(flags)
    let from = flags.from
    if (!from && privateKey) {
      const ethers = await loadEthers()
      from = new ethers.Wallet(privateKey).address
    }
    const plan = await planIndependentMint({
      exportPath,
      beatSelector,
      rpcUrl,
      fromAddress: from,
      receiptPath: flags.receipt || null,
      autoGrantMinter: Boolean(flags['auto-grant-minter']),
      batchSize,
      maxFeeGwei,
      overrides,
    })
    if (flags['out-plan']) {
      saveReceiptAtomic(flags['out-plan'], plan)
    }
    if (flags.json) out(JSON.stringify(plan, null, 2))
    else printPlan(plan, out)
    return plan.blockers.length > 0 ? 1 : 0
  }

  if (cmd === 'mint') {
    if (!flags.execute) {
      throw new MintError('Refusing to broadcast without --execute. Run "preview" first, then pass --execute to mint.', 2)
    }
    const privateKey = readPrivateKey(flags)
    const res = await executeIndependentMint({
      exportPath,
      beatSelector,
      rpcUrl,
      privateKey,
      receiptPath: flags.receipt || null,
      autoGrantMinter: Boolean(flags['auto-grant-minter']),
      batchSize,
      maxFeeGwei,
      confirmations,
      overrides,
      onProgress: flags.json ? () => {} : out,
    })
    if (flags.json) {
      out(JSON.stringify({ receiptPath: res.receiptPath, sentCount: res.sentCount, receipt: res.receipt }, null, 2))
    } else {
      out(`Done: sent ${res.sentCount} transaction(s). Receipt saved to ${res.receiptPath}`)
      out('When Virvi is back online, upload this receipt on the BEAT page (or POST /api/beats/:beatId/reconcile-independent) to reconcile records.')
    }
    return 0
  }

  throw new MintError(`Unknown command "${cmd}". Try: preview, mint, version, help.`, 2)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((e) => {
      console.error(e instanceof MintError || e instanceof RecoverError ? e.message : `Unexpected error: ${e?.message ?? e}`)
      process.exitCode = e instanceof MintError || e instanceof RecoverError ? e.exitCode : 2
    })
}
