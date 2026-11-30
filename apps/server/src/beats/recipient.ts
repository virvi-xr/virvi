import { JsonRpcProvider, ensNormalize } from 'ethers'
import { config } from '../config.js'
import { BeatError } from './errors.js'

/** Who a host is sending a BEAT to: the lowercase wallet, plus the normalised .eth name when one was given. */
export interface Recipient {
  wallet: string
  name: string | null
}

export type NameResolver = (name: string) => Promise<string | null>

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const INVISIBLE = /[\u00AD\u200B\u2060\uFEFF]/
const ENS_TIMEOUT_MS = 10_000
/** The contract silently skips a mint to the zero address, so a copy sent there would be used up and shown as minted. */
const ZERO = '0x0000000000000000000000000000000000000000'

let provider: JsonRpcProvider | null = null

/**
 * The mainnet provider for name lookups. A fixed network: a down RPC fails the lookup instead of retrying network
 * detection forever. Off-chain lookups (CCIP-Read) are off: they fetch whatever URL the name's owner sets, which would
 * let anyone who can scan make this server call addresses of their choosing. Off-chain names don't resolve.
 */
export function ensProvider(): JsonRpcProvider {
  if (!provider) {
    provider = new JsonRpcProvider(config.beats.ethRpcUrl, 'mainnet', { staticNetwork: true })
    provider.disableCcipRead = true
  }
  return provider
}

/** Looks a name up on Ethereum mainnet. Tests replace `resolve`. */
export const ensResolver: { resolve: NameResolver } = {
  async resolve(name) {
    const provider = ensProvider()
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('ENS lookup timed out')), ENS_TIMEOUT_MS)
    })
    try {
      return await Promise.race([provider.resolveName(name), timeout])
    } finally {
      clearTimeout(timer)
    }
  },
}

const badAddress = () => new BeatError(400, 'bad_address', 'That is not a wallet address or a .eth name.')

/** Turns what the host typed or scanned (a 0x address or a .eth name) into a lowercase wallet. */
export async function resolveRecipient(to: unknown): Promise<Recipient> {
  if (typeof to !== 'string') throw badAddress()
  const text = to.trim()
  if (ADDRESS.test(text)) {
    if (text.toLowerCase() === ZERO) throw badAddress()
    return { wallet: text.toLowerCase(), name: null }
  }
  if (!text.toLowerCase().endsWith('.eth')) throw badAddress()

  // ensNormalize silently drops invisible characters, so a look-alike of a real name would resolve to it
  if (INVISIBLE.test(text)) throw badAddress()
  let name: string
  try {
    name = ensNormalize(text)
  } catch {
    throw badAddress()
  }

  let address: string | null
  try {
    address = await ensResolver.resolve(name)
  } catch {
    throw new BeatError(503, 'ens_unavailable', 'Could not look up that .eth name right now. Try again in a moment.')
  }
  if (!address || address.toLowerCase() === ZERO) throw new BeatError(404, 'name_not_found', `${name} does not point to a wallet.`)
  return { wallet: address.toLowerCase(), name }
}
