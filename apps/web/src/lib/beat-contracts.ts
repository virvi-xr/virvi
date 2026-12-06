export type CustomBeatChain = 'polygon' | 'polygon-amoy' | 'base'
export type CustomBeatStandard = 'erc1155' | 'erc721'
export type CustomBeatDistributionMode = 'delegated_mint' | 'vault_transfer'
export type CustomBeatOrigin = 'virvi_branded' | 'external_imported'

export interface BeatContractCapabilities {
  canCreateTokenOnChain: boolean
  canBatchMint: boolean
  hasOnChainMintedGuard: boolean
  hasReceiverGasGuard: boolean
  supportsSoulbound: boolean
  canCloseOnChain: boolean
  supportsReissue: boolean
  supportsAccessControl: boolean
  metadataHostedBy: 'virvi' | 'external'
}

export interface BeatContractMetadataOverrides {
  fallbackName?: string
  fallbackDescription?: string
  fallbackImageUrl?: string
  externalUrl?: string
}

export interface ExternalTokenMetadataPreview {
  rawUri: string | null
  resolvedUrl: string | null
  name: string | null
  description: string | null
  image: string | null
  attributesCount: number
  missingTraits: Array<'name' | 'description' | 'image'>
}

export interface ContractInspectionResult {
  chain: CustomBeatChain
  chainId: number
  address: string
  explorerUrl: string
  virviMinterAddress: string | null
  hasCode: boolean
  origin: CustomBeatOrigin
  standard: CustomBeatStandard
  name: string
  symbol: string
  ownerAddress: string | null
  recommendedDistributionMode: CustomBeatDistributionMode
  recommendedMintSignature: string | null
  capabilities: BeatContractCapabilities
  compensations: string[]
  delegation: {
    minterRoleGranted: boolean | null
    vaultApproved: boolean | null
    vaultTokenBalance: string | null
  }
  tokenPreview: ExternalTokenMetadataPreview | null
}

export interface BeatContractView {
  id: string
  chain: CustomBeatChain
  chainId: number
  address: string
  explorerUrl: string
  name: string
  symbol: string
  origin: CustomBeatOrigin
  standard: CustomBeatStandard
  distributionMode: CustomBeatDistributionMode
  mintFunctionSignature: string | null
  vaultWallet: string | null
  defaultTokenId: string | null
  capabilities: BeatContractCapabilities
  compensations: string[]
  metadataOverrides: BeatContractMetadataOverrides
  delegationVerified: boolean
  delegationCheckedAt: string | null
  lastError: string | null
  linkedBeatsCount: number
  createdAt: string
  updatedAt: string
}

export interface SupportedMintSignatureOption {
  value: string
  label: string
  standard: CustomBeatStandard
}

export interface CustomBeatContractsListResponse {
  virviMinterAddress: string | null
  supportedMintSignatures: SupportedMintSignatureOption[]
  contracts: BeatContractView[]
}

export const CUSTOM_BEAT_CHAIN_IDS: Record<CustomBeatChain, number> = {
  polygon: 137,
  base: 8453,
  'polygon-amoy': 80002,
}

export interface BrandedBeatDeployPrep {
  chain: CustomBeatChain
  chainId: number
  collectionName: string
  collectionSymbol: string
  adminAddress: string
  minterAddress: string
  baseUri: string
  predictedAddress: string | null
  deployerNonce: number | null
  deployData: string
  compiler: string
  sourceUrl: string
}

type Eip1193Provider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
}

function getBrowserEthereum(): Eip1193Provider {
  const eth = (window as unknown as { ethereum?: Eip1193Provider }).ethereum
  if (!eth) {
    throw new Error('No browser wallet detected. Open this page with MetaMask, Rabby, or Coinbase Wallet.')
  }
  return eth
}

async function ensureWalletChain(eth: Eip1193Provider, chainId: number): Promise<string> {
  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  const from = accounts?.[0]
  if (!from) throw new Error('Connect your wallet first.')

  const targetHex = `0x${chainId.toString(16)}`
  const currentHex = (await eth.request({ method: 'eth_chainId' })) as string
  if (currentHex?.toLowerCase() !== targetHex.toLowerCase()) {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: targetHex }] })
  }
  return from
}

/** Signs a Virvi contract ownership challenge with the connected browser wallet (EIP-191 personal_sign). */
export async function signOwnershipMessageInWallet(message: string): Promise<string> {
  const eth = getBrowserEthereum()
  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  const from = accounts?.[0]
  if (!from) throw new Error('Connect your wallet to sign the ownership proof.')
  return (await eth.request({ method: 'personal_sign', params: [message, from] })) as string
}

/** Connects the user's browser wallet and returns the active 0x address. */
export async function connectBrowserWalletAddress(): Promise<string> {
  const eth = getBrowserEthereum()
  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  const from = accounts?.[0]
  if (!from) throw new Error('No wallet account was selected.')
  return from
}

/**
 * Connects the browser wallet, switches to `chainId`, and reads the deployer's current pending nonce so the
 * server can derive the deterministic CREATE address and set a contract-scoped `baseUri` in the constructor.
 */
export async function getBrowserWalletDeployContext(chainId: number): Promise<{ from: string; nonce: number }> {
  const eth = getBrowserEthereum()
  const from = await ensureWalletChain(eth, chainId)
  const rawNonce = (await eth.request({
    method: 'eth_getTransactionCount',
    params: [from, 'pending'],
  })) as string
  const nonce = Number.parseInt(rawNonce, 16)
  if (!Number.isSafeInteger(nonce) || nonce < 0) {
    throw new Error('Unable to read wallet transaction nonce.')
  }
  return { from, nonce }
}

/** Encodes `setBaseURI(string)` (`0x55f804b3`) calldata without external ABI dependencies. */
export function encodeSetBaseUriCalldata(baseUri: string): string {
  const bytes = new TextEncoder().encode(baseUri)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  const paddedLen = Math.ceil(bytes.length / 32) * 64
  const offsetWord = (32).toString(16).padStart(64, '0')
  const lenWord = bytes.length.toString(16).padStart(64, '0')
  return `0x55f804b3${offsetWord}${lenWord}${hex.padEnd(paddedLen, '0')}`
}

/** Sends `setBaseURI(string)` from the owner's connected wallet to update a VirviBrandedBeat metadata URL. */
export async function sendSetBaseUriTx(params: {
  chainId: number
  contractAddress: string
  baseUri: string
}): Promise<string> {
  const eth = getBrowserEthereum()
  const from = await ensureWalletChain(eth, params.chainId)
  const data = encodeSetBaseUriCalldata(params.baseUri)
  return (await eth.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: params.contractAddress, data }],
  })) as string
}

/**
 * Sends `setApprovalForAll(operator, approved)` from the user's connected browser wallet (EIP-1193)
 * for ERC-1155 / ERC-721 Pre-Minted Vault Transfer mode.
 */
export async function sendSetApprovalForAllTx(params: {
  chainId: number
  contractAddress: string
  operatorAddress: string
  approved?: boolean
}): Promise<string> {
  const eth = getBrowserEthereum()
  const from = await ensureWalletChain(eth, params.chainId)

  // setApprovalForAll(address,bool) selector = 0xa22cb465
  const opClean = params.operatorAddress.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const boolWord = '0'.repeat(63) + (params.approved === false ? '0' : '1')
  const data = `0xa22cb465${opClean}${boolWord}`

  const txHash = (await eth.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: params.contractAddress, data }],
  })) as string
  return txHash
}

// keccak256("MINTER_ROLE")
const MINTER_ROLE_HASH = '9f2df0fed2c77648de5860a4cc508cd0818c85b8b8a1ab4ceeef8d981c8956a6'

/**
 * Revokes Virvi's delegated access directly from the organizer's connected wallet:
 * - `delegated_mint`: calls `revokeRole(MINTER_ROLE, operator)` (`0xd547741f`)
 * - `vault_transfer`: calls `setApprovalForAll(operator, false)` (`0xa22cb465`)
 */
export async function sendRevokeVirviAccessTx(params: {
  chainId: number
  contractAddress: string
  operatorAddress: string
  mode: CustomBeatDistributionMode
}): Promise<string> {
  if (params.mode === 'vault_transfer') {
    return sendSetApprovalForAllTx({ ...params, approved: false })
  }
  const eth = getBrowserEthereum()
  const from = await ensureWalletChain(eth, params.chainId)
  const opClean = params.operatorAddress.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  // revokeRole(bytes32,address) selector = 0xd547741f
  const data = `0xd547741f${MINTER_ROLE_HASH}${opClean}`
  const txHash = (await eth.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: params.contractAddress, data }],
  })) as string
  return txHash
}

/**
 * Deploys a customer-owned `VirviBrandedBeat` contract straight from the organizer's connected browser wallet
 * so Virvi NEVER holds deployer or admin keys, then waits for the transaction receipt to return the new contract address.
 */
export async function sendDeployBrandedBeatTx(params: {
  chainId: number
  deployData: string
}): Promise<{ txHash: string; contractAddress: string }> {
  const eth = getBrowserEthereum()
  const from = await ensureWalletChain(eth, params.chainId)

  const txHash = (await eth.request({
    method: 'eth_sendTransaction',
    params: [{ from, data: params.deployData }],
  })) as string

  // Poll eth_getTransactionReceipt via the wallet provider (up to ~90s)
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    try {
      const receipt = (await eth.request({
        method: 'eth_getTransactionReceipt',
        params: [txHash],
      })) as { status?: string; contractAddress?: string | null } | null
      if (receipt) {
        if (receipt.status === '0x0') {
          throw new Error('Deployment transaction reverted on-chain.')
        }
        if (receipt.contractAddress) {
          return { txHash, contractAddress: receipt.contractAddress }
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('reverted')) throw err
    }
    await new Promise((r) => setTimeout(r, 2500))
  }
  throw new Error(`Deployment submitted (${txHash.slice(0, 10)}…) but confirmation timed out. Once mined, import the deployed address from your block explorer.`)
}
