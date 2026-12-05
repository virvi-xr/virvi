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

/**
 * Sends `setApprovalForAll(operator, true)` from the user's connected browser wallet (EIP-1193)
 * for ERC-1155 / ERC-721 Pre-Minted Vault Transfer mode.
 */
export async function sendSetApprovalForAllTx(params: {
  chainId: number
  contractAddress: string
  operatorAddress: string
}): Promise<string> {
  const eth = (window as unknown as {
    ethereum?: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }
  }).ethereum
  if (!eth) {
    throw new Error('No browser wallet detected. Open this page with MetaMask, Rabby, or Coinbase Wallet.')
  }

  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  const from = accounts?.[0]
  if (!from) throw new Error('Connect your wallet first.')

  const targetHex = `0x${params.chainId.toString(16)}`
  const currentHex = (await eth.request({ method: 'eth_chainId' })) as string
  if (currentHex?.toLowerCase() !== targetHex.toLowerCase()) {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: targetHex }] })
  }

  // setApprovalForAll(address,bool) selector = 0xa22cb465
  const opClean = params.operatorAddress.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const boolTrue = '0'.repeat(63) + '1'
  const data = `0xa22cb465${opClean}${boolTrue}`

  const txHash = (await eth.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: params.contractAddress, data }],
  })) as string
  return txHash
}
