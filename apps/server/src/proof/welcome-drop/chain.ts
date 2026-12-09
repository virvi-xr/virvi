import { createHmac } from 'node:crypto'
import { Interface, JsonRpcProvider, Network, Wallet, getAddress, keccak256, type BaseWallet } from 'ethers'
import { config, type ProofDropChain } from '../../config.js'
import { GIVEAWAY_MIN_PRIORITY_FEE_WEI, type GiveawayFees } from '../../giveaways/chain.js'

/**
 * Chain client & EIP-712 claim signer for VirviProofWelcomeDrop (LIV-294).
 *
 * Mirrors the giveaway chain client's safety conventions:
 * - Minimum priority fee floor (`GIVEAWAY_MIN_PRIORITY_FEE_WEI`, 30 gwei on Polygon / Amoy)
 * - Payload-free errors (`WelcomeDropRpcError`) so wallet addresses & calldata aren't leaked in logs
 * - Separation of keys: `PROOF_DROP_SIGNER_KEY` signs EIP-712 authorizations; `GIVEAWAY_GAS_KEY`
 *   (the existing Polygon giveaway gas tank) submits the on-chain `claim` transaction.
 */

export const VIRVI_PROOF_WELCOME_DROP_ABI = [
  'function claim(address wallet, bytes32 accountRef, uint256 deadline, bytes signature) external',
  'function claimsPaid() view returns (uint256)',
  'function claimsLeft() view returns (uint256)',
  'function maxClaims() view returns (uint256)',
  'function amountPerClaim() view returns (uint256)',
  'function paused() view returns (bool)',
  'function signer() view returns (address)',
  'function claimedWallet(address) view returns (bool)',
  'function claimedAccount(bytes32) view returns (bool)',
  'event Claimed(address indexed wallet, bytes32 indexed accountRef, uint256 amount)',
] as const

export const welcomeDropInterface = new Interface(VIRVI_PROOF_WELCOME_DROP_ABI)

export const WELCOME_DROP_CHAIN_ID: Record<ProofDropChain, number> = {
  polygon: 137,
  'polygon-amoy': 80002,
}

export const WELCOME_DROP_EIP712_NAME = 'VirviProofWelcomeDrop'
export const WELCOME_DROP_EIP712_VERSION = '1'

export const WELCOME_DROP_EIP712_TYPES = {
  Claim: [
    { name: 'wallet', type: 'address' },
    { name: 'accountRef', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
}

export function welcomeDropExplorerBaseUrl(chain: ProofDropChain): string {
  return chain === 'polygon' ? 'https://polygonscan.com' : 'https://amoy.polygonscan.com'
}

export function welcomeDropExplorerTxUrl(chain: ProofDropChain, txHash: string): string {
  return `${welcomeDropExplorerBaseUrl(chain)}/tx/${txHash}`
}

/**
 * Derives the on-chain `bytes32 accountRef` from a Virvi userId using keyed HMAC-SHA256.
 * Keeps `userId` opaque on-chain while staying unique per (chain, contract, user).
 */
export function deriveWelcomeDropAccountRef(params: {
  userId: string
  chain: ProofDropChain
  contractAddress: string
  secret: string
}): string {
  const mac = createHmac('sha256', params.secret)
    .update(`virvi-proof-welcome-drop:v1:${params.chain}:${params.contractAddress.toLowerCase()}:${params.userId}`)
    .digest('hex')
  return `0x${mac}`
}

/**
 * Signs an EIP-712 `Claim(address wallet, bytes32 accountRef, uint256 deadline)` authorization
 * matching `contracts/src/VirviProofWelcomeDrop.sol`.
 */
export async function signWelcomeDropClaim(params: {
  signerKey: string
  chain: ProofDropChain
  contractAddress: string
  wallet: string
  accountRef: string
  deadline: number
}): Promise<string> {
  const signer = new Wallet(params.signerKey)
  const domain = {
    name: WELCOME_DROP_EIP712_NAME,
    version: WELCOME_DROP_EIP712_VERSION,
    chainId: WELCOME_DROP_CHAIN_ID[params.chain],
    verifyingContract: getAddress(params.contractAddress),
  }
  const value = {
    wallet: getAddress(params.wallet),
    accountRef: params.accountRef,
    deadline: BigInt(params.deadline),
  }
  return signer.signTypedData(domain, WELCOME_DROP_EIP712_TYPES, value)
}

export interface WelcomeDropContractState {
  claimsPaid: number
  claimsLeft: number
  maxClaims: number
  amountPerClaimWei: bigint
  paused: boolean
  signer: string
}

export interface WelcomeDropReceipt {
  ok: boolean
  blockNumber: number
}

export class WelcomeDropRpcError extends Error {
  constructor(
    readonly op: string,
    readonly code: string,
  ) {
    super(`Welcome drop RPC ${op} failed (${code})`)
    this.name = 'WelcomeDropRpcError'
  }
}

export interface WelcomeDropChainClient {
  readonly chain: ProofDropChain
  readContractState(contractAddress: string): Promise<WelcomeDropContractState>
  hasClaimed(contractAddress: string, wallet: string, accountRef: string): Promise<{ walletClaimed: boolean; accountClaimed: boolean }>
  balanceWei(address: string): Promise<bigint>
  nonce(address: string, tag: 'latest' | 'pending'): Promise<number>
  latestBlock(): Promise<number>
  signClaimTx(params: {
    gasSigner: BaseWallet
    contractAddress: string
    wallet: string
    accountRef: string
    deadline: number
    signature: string
    nonce: number
  }): Promise<{ raw: string; hash: string; gasLimit: bigint; fees: GiveawayFees }>
  broadcast(raw: string): Promise<void>
  receipt(hash: string): Promise<WelcomeDropReceipt | null>
}

const codeOf = (err: unknown): string =>
  typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : 'UNKNOWN_ERROR'

function rpcMessage(err: unknown): string {
  const e = err as { info?: { error?: { message?: string } }; error?: { message?: string }; shortMessage?: string }
  return [e?.info?.error?.message, e?.error?.message, e?.shortMessage].filter((s): s is string => typeof s === 'string').join(' | ')
}

class RpcWelcomeDropChain implements WelcomeDropChainClient {
  readonly #provider: JsonRpcProvider

  constructor(
    readonly chain: ProofDropChain,
    provider: JsonRpcProvider,
  ) {
    this.#provider = provider
  }

  async #rpc<T>(op: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof WelcomeDropRpcError) throw err
      throw new WelcomeDropRpcError(op, codeOf(err))
    }
  }

  async #view(contractAddress: string, fn: string, args: unknown[]): Promise<readonly unknown[]> {
    const to = getAddress(contractAddress)
    const data = welcomeDropInterface.encodeFunctionData(fn, args)
    const raw = await this.#rpc(fn, () => this.#provider.call({ to, data }))
    return welcomeDropInterface.decodeFunctionResult(fn, raw)
  }

  async readContractState(contractAddress: string): Promise<WelcomeDropContractState> {
    const [paid, left, max, amt, paused, signer] = await Promise.all([
      this.#view(contractAddress, 'claimsPaid', []),
      this.#view(contractAddress, 'claimsLeft', []),
      this.#view(contractAddress, 'maxClaims', []),
      this.#view(contractAddress, 'amountPerClaim', []),
      this.#view(contractAddress, 'paused', []),
      this.#view(contractAddress, 'signer', []),
    ])
    return {
      claimsPaid: Number(paid[0]),
      claimsLeft: Number(left[0]),
      maxClaims: Number(max[0]),
      amountPerClaimWei: BigInt(amt[0] as bigint),
      paused: Boolean(paused[0]),
      signer: getAddress(String(signer[0])),
    }
  }

  async hasClaimed(
    contractAddress: string,
    wallet: string,
    accountRef: string,
  ): Promise<{ walletClaimed: boolean; accountClaimed: boolean }> {
    const [w, a] = await Promise.all([
      this.#view(contractAddress, 'claimedWallet', [getAddress(wallet)]),
      this.#view(contractAddress, 'claimedAccount', [accountRef]),
    ])
    return { walletClaimed: Boolean(w[0]), accountClaimed: Boolean(a[0]) }
  }

  balanceWei(address: string): Promise<bigint> {
    return this.#rpc('balance', () => this.#provider.getBalance(getAddress(address)))
  }

  nonce(address: string, tag: 'latest' | 'pending'): Promise<number> {
    return this.#rpc('nonce', () => this.#provider.getTransactionCount(getAddress(address), tag))
  }

  latestBlock(): Promise<number> {
    return this.#rpc('block', () => this.#provider.getBlockNumber())
  }

  async #fees(): Promise<GiveawayFees> {
    const [d, block] = await this.#rpc('fees', () => Promise.all([this.#provider.getFeeData(), this.#provider.getBlock('latest')]))
    const nodeTip = d.maxPriorityFeePerGas ?? d.gasPrice ?? 0n
    const tip = nodeTip > GIVEAWAY_MIN_PRIORITY_FEE_WEI ? nodeTip : GIVEAWAY_MIN_PRIORITY_FEE_WEI
    const base = block?.baseFeePerGas
    const floor = base != null ? 2n * base + tip : tip
    const nodeMax = d.maxFeePerGas ?? d.gasPrice ?? 0n
    if (base == null && nodeMax === 0n && nodeTip === 0n) {
      throw new WelcomeDropRpcError('fees', 'MISSING_FEE_DATA')
    }
    return { maxFeePerGas: nodeMax > floor ? nodeMax : floor, maxPriorityFeePerGas: tip }
  }

  async signClaimTx(params: {
    gasSigner: BaseWallet
    contractAddress: string
    wallet: string
    accountRef: string
    deadline: number
    signature: string
    nonce: number
  }): Promise<{ raw: string; hash: string; gasLimit: bigint; fees: GiveawayFees }> {
    const to = getAddress(params.contractAddress)
    const data = welcomeDropInterface.encodeFunctionData('claim', [
      getAddress(params.wallet),
      params.accountRef,
      BigInt(params.deadline),
      params.signature,
    ])
    const fees = await this.#fees()
    const estimated = await this.#rpc('estimateGas', () =>
      this.#provider.estimateGas({ from: params.gasSigner.address, to, data }),
    )
    const gasLimit = (estimated * 12n) / 10n
    const raw = await this.#rpc('signTransaction', () =>
      params.gasSigner.signTransaction({
        type: 2,
        chainId: BigInt(WELCOME_DROP_CHAIN_ID[this.chain]),
        to,
        data,
        value: 0n,
        gasLimit,
        nonce: params.nonce,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      }),
    )
    return { raw, hash: keccak256(raw), gasLimit, fees }
  }

  async broadcast(raw: string): Promise<void> {
    try {
      await this.#provider.broadcastTransaction(raw)
    } catch (err) {
      const msg = rpcMessage(err)
      if (/already known|known transaction|already imported/i.test(msg)) return
      const code = codeOf(err)
      if (code === 'NONCE_EXPIRED') {
        const hash = keccak256(raw)
        const existing = await this.#provider.getTransaction(hash).catch(() => null)
        if (existing) return
      }
      throw new WelcomeDropRpcError('broadcast', code)
    }
  }

  async receipt(hash: string): Promise<WelcomeDropReceipt | null> {
    const r = await this.#rpc('receipt', () => this.#provider.getTransactionReceipt(hash))
    if (!r) return null
    return { ok: r.status === 1, blockNumber: r.blockNumber }
  }
}

const clients = new Map<ProofDropChain, WelcomeDropChainClient>()

export function welcomeDropChainClient(chain: ProofDropChain): WelcomeDropChainClient {
  let c = clients.get(chain)
  if (!c) {
    const chainId = WELCOME_DROP_CHAIN_ID[chain]
    const provider = new JsonRpcProvider(config.proofDrop.rpc[chain], Network.from(chainId), { staticNetwork: true })
    c = new RpcWelcomeDropChain(chain, provider)
    clients.set(chain, c)
  }
  return c
}
