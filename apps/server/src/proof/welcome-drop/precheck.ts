import { getAddress } from 'ethers'
import { parse as parseTld } from 'tldts'
import { config } from '../../config.js'
import {
  defaultIdentifiersIo,
  discordSnowflakeCreatedAt,
  isAtLeast90DaysOld,
  parseIcannRegistrableDomain,
  WELCOME_DROP_MIN_AGE_DAYS,
  type IdentifiersExternalIo,
} from './identifiers.js'
import {
  checkOlderWalletEligibility,
  defaultOlderWalletIo,
  type OlderWalletExternalIo,
} from './older-wallet.js'

export type WelcomeDropPrecheckRequest =
  | { kind: 'wallet'; value: string }
  | { kind: 'github'; value: string }
  | { kind: 'domain'; value: string }
  | { kind: 'discord_id'; value: string }

export type WelcomeDropPrecheckResult =
  | {
      kind: 'wallet'
      valid: boolean
      normalized?: string
      olderWalletEnabled: boolean
      qualifiesAsSecondProof: boolean
      route?: 'outgoing_tx_ethereum' | 'outgoing_tx_polygon' | 'dcl_name_ethereum' | 'dcl_wearable_polygon'
      retryable?: boolean
      reason?: string
    }
  | {
      kind: 'github'
      valid: boolean
      normalized?: string
      qualified: boolean
      accountAgeDays?: number
      daysRemaining?: number
      minAgeDays: number
      retryable?: boolean
      reason?: string
    }
  | {
      kind: 'domain'
      valid: boolean
      qualified: boolean
      registrableDomain?: string | null
      reason?: 'private_suffix' | 'invalid_domain'
    }
  | {
      kind: 'discord_id'
      valid: boolean
      qualified: boolean
      accountAgeDays?: number
      daysRemaining?: number
      minAgeDays: number
      reason?: 'invalid_discord_id'
    }

export interface WelcomeDropPrecheckDeps {
  now?: () => Date
  etherscanApiKey?: string | null
  identifiersIo?: IdentifiersExternalIo
  olderWalletIo?: OlderWalletExternalIo
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * Privacy-preserving public eligibility pre-check for `/proof/welcome-drop/`.
 *
 * IMPORTANT: Never queries `proof_welcome_drop_entries`, `proof_welcome_drop_identifiers`,
 * or `users` so it cannot be used to enumerate who has linked or claimed the Welcome Drop.
 * It evaluates only the public eligibility rules (wallet format + optional 90d+ on-chain/DCL NFT,
 * GitHub account age >= 90d, Discord snowflake age >= 90d, and ICANN Public Suffix List domain).
 */
export async function runWelcomeDropPrecheck(
  req: WelcomeDropPrecheckRequest,
  deps: WelcomeDropPrecheckDeps = {},
): Promise<WelcomeDropPrecheckResult> {
  const now = deps.now ? deps.now() : new Date()
  const value = typeof req.value === 'string' ? req.value.trim() : ''

  if (req.kind === 'wallet') {
    const apiKey = deps.etherscanApiKey !== undefined ? deps.etherscanApiKey : config.proofDrop.etherscanApiKey
    const olderWalletEnabled = Boolean(apiKey)
    let checksummed: string
    try {
      checksummed = getAddress(value)
    } catch {
      return {
        kind: 'wallet',
        valid: false,
        olderWalletEnabled,
        qualifiesAsSecondProof: false,
        reason: 'invalid_wallet',
      }
    }

    if (!olderWalletEnabled) {
      return {
        kind: 'wallet',
        valid: true,
        normalized: checksummed,
        olderWalletEnabled: false,
        qualifiesAsSecondProof: false,
      }
    }

    const older = await checkOlderWalletEligibility([checksummed.toLowerCase()], {
      apiKey,
      now,
      io: deps.olderWalletIo ?? defaultOlderWalletIo,
    })

    if (older.status === 'qualified') {
      return {
        kind: 'wallet',
        valid: true,
        normalized: checksummed,
        olderWalletEnabled: true,
        qualifiesAsSecondProof: true,
        route: older.route,
      }
    }
    if (older.status === 'retry') {
      return {
        kind: 'wallet',
        valid: true,
        normalized: checksummed,
        olderWalletEnabled: true,
        qualifiesAsSecondProof: false,
        retryable: true,
        reason: older.reason,
      }
    }
    return {
      kind: 'wallet',
      valid: true,
      normalized: checksummed,
      olderWalletEnabled: true,
      qualifiesAsSecondProof: false,
      reason: 'wallet_needs_second_proof',
    }
  }

  if (req.kind === 'github') {
    const clean = value.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '').replace(/^@/, '').replace(/\/.*$/, '')
    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(clean)) {
      return {
        kind: 'github',
        valid: false,
        qualified: false,
        minAgeDays: WELCOME_DROP_MIN_AGE_DAYS,
        reason: 'invalid_github_username',
      }
    }
    const io = deps.identifiersIo ?? defaultIdentifiersIo
    const lookup = await io.fetchGitHubUser(clean)
    if (!lookup.ok) {
      return {
        kind: 'github',
        valid: lookup.reason !== 'invalid_github_username' && lookup.reason !== 'github_user_not_found',
        normalized: clean,
        qualified: false,
        minAgeDays: WELCOME_DROP_MIN_AGE_DAYS,
        retryable: lookup.retryable,
        reason: lookup.reason,
      }
    }
    const ageDays = Math.max(0, Math.floor((now.getTime() - lookup.createdAt.getTime()) / MS_PER_DAY))
    const qualified = isAtLeast90DaysOld(lookup.createdAt, now)
    return {
      kind: 'github',
      valid: true,
      normalized: lookup.login,
      qualified,
      accountAgeDays: ageDays,
      daysRemaining: qualified ? 0 : Math.max(1, WELCOME_DROP_MIN_AGE_DAYS - ageDays),
      minAgeDays: WELCOME_DROP_MIN_AGE_DAYS,
      reason: qualified ? undefined : 'too_new',
    }
  }

  if (req.kind === 'domain') {
    const cleaned = value
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/\.+$/, '')
    if (!cleaned || cleaned.includes(' ') || !cleaned.includes('.')) {
      return {
        kind: 'domain',
        valid: false,
        qualified: false,
        registrableDomain: null,
        reason: 'invalid_domain',
      }
    }
    const registrable = parseIcannRegistrableDomain(cleaned)
    if (registrable) {
      return {
        kind: 'domain',
        valid: true,
        qualified: true,
        registrableDomain: registrable,
      }
    }
    const parsed = parseTld(cleaned, { allowPrivateDomains: true })
    if (parsed.domain && parsed.isPrivate) {
      return {
        kind: 'domain',
        valid: true,
        qualified: false,
        registrableDomain: null,
        reason: 'private_suffix',
      }
    }
    return {
      kind: 'domain',
      valid: false,
      qualified: false,
      registrableDomain: null,
      reason: 'invalid_domain',
    }
  }

  // discord_id
  const createdAt = discordSnowflakeCreatedAt(value, now.getTime())
  if (!createdAt) {
    return {
      kind: 'discord_id',
      valid: false,
      qualified: false,
      minAgeDays: WELCOME_DROP_MIN_AGE_DAYS,
      reason: 'invalid_discord_id',
    }
  }
  const ageDays = Math.max(0, Math.floor((now.getTime() - createdAt.getTime()) / MS_PER_DAY))
  const qualified = isAtLeast90DaysOld(createdAt, now)
  return {
    kind: 'discord_id',
    valid: true,
    qualified,
    accountAgeDays: ageDays,
    daysRemaining: qualified ? 0 : Math.max(1, WELCOME_DROP_MIN_AGE_DAYS - ageDays),
    minAgeDays: WELCOME_DROP_MIN_AGE_DAYS,
  }
}
