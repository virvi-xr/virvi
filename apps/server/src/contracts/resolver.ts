import { ZeroAddress, ensNormalize, getAddress } from 'ethers'
import { ensResolver } from '../beats/recipient.js'
import { ContractsError } from './validation.js'

/**
 * Resolves a recipient input for a split contract (LIV-164):
 * - Standard 0x EVM wallet address
 * - Decentraland name (e.g. `alice.dcl.eth` or plain `alice` -> tries `alice.dcl.eth` via Ethereum mainnet ENS)
 * - ENS name (e.g. `alice.eth`)
 *
 * Uses the same CCIP-Read-disabled Ethereum mainnet ENS provider as BEATs (beats/recipient.ts) so lookups
 * cannot be abused for SSRF, and rejects invisible/zero-width spoofing characters.
 */

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const INVISIBLE_RE = /[\u00AD\u200B\u2060\uFEFF]/
const DCL_BARE_NAME_RE = /^[a-zA-Z0-9]{1,15}$/

export interface ResolvedRecipientResult {
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
}

export async function resolveSplitRecipientInput(rawInput: unknown): Promise<ResolvedRecipientResult> {
  if (typeof rawInput !== 'string') {
    throw new ContractsError(400, 'invalid_recipient', 'Enter a 0x wallet address, Decentraland name (.dcl.eth), or ENS name (.eth).')
  }
  const text = rawInput.trim()
  if (!text || INVISIBLE_RE.test(text)) {
    throw new ContractsError(400, 'invalid_recipient', 'Enter a valid 0x wallet address, Decentraland name, or ENS name.')
  }

  // 1. Direct EVM address
  if (ADDRESS_RE.test(text)) {
    let checksummed: string
    try {
      checksummed = getAddress(text)
    } catch {
      throw new ContractsError(400, 'invalid_address', 'That wallet address has an invalid checksum.')
    }
    if (checksummed === ZeroAddress) {
      throw new ContractsError(400, 'zero_address', 'The zero address cannot receive funds.')
    }
    return { address: checksummed, inputLabel: '', resolvedSource: 'address' }
  }

  // 2. Decentraland name (explicit `.dcl.eth` or bare alphanumeric name -> `<name>.dcl.eth`) or `.eth` ENS name
  const lower = text.toLowerCase()
  let lookupName: string
  let source: 'dcl' | 'ens'

  if (lower.endsWith('.dcl.eth')) {
    lookupName = lower
    source = 'dcl'
  } else if (lower.endsWith('.eth')) {
    lookupName = lower
    source = 'ens'
  } else if (DCL_BARE_NAME_RE.test(text)) {
    lookupName = `${lower}.dcl.eth`
    source = 'dcl'
  } else {
    throw new ContractsError(
      400,
      'invalid_recipient',
      'Enter a 0x wallet address, a Decentraland name (e.g. name.dcl.eth), or an ENS name (e.g. name.eth).',
    )
  }

  let normalizedName: string
  try {
    normalizedName = ensNormalize(lookupName)
  } catch {
    throw new ContractsError(400, 'invalid_recipient', `"${text}" is not a valid ENS or Decentraland name.`)
  }

  let resolved: string | null
  try {
    resolved = await ensResolver.resolve(normalizedName)
  } catch {
    throw new ContractsError(503, 'ens_unavailable', 'Could not resolve that name right now. Try again or paste the 0x address directly.')
  }

  if (!resolved || resolved.toLowerCase() === ZeroAddress.toLowerCase()) {
    throw new ContractsError(404, 'name_not_found', `"${normalizedName}" does not resolve to an Ethereum wallet address.`)
  }

  return {
    address: getAddress(resolved),
    inputLabel: normalizedName,
    resolvedSource: source,
  }
}
