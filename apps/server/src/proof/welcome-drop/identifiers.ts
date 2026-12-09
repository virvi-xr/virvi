import { getAddress } from 'ethers'
import { parse as parseTld } from 'tldts'
import { fetch as undiciFetch } from 'undici'
import { guardedAgent } from '../../net/public-agent.js'

/**
 * External identifier extraction & eligibility rules for the Virvi Proof Welcome Drop (LIV-294).
 *
 * Qualification rules (per design spec):
 * - Verified `ethereum` binding (paid to the account's earliest-verified Ethereum wallet).
 * - At least one qualifying second proof:
 *   - GitHub: account created >= 90 days ago, identified by GitHub's numeric user ID (rename-safe).
 *   - Discord: account >= 90 days old read from the Discord snowflake user ID.
 *   - Domain (`dns` or `website`): ICANN section of the Public Suffix List (PSL) registrable domain;
 *     PSL private/free-hosting suffixes (github.io, vercel.app, netlify.app, etc.) never count.
 *   - Older wallet: checked separately in `older-wallet.ts` via Etherscan V2 multichain API.
 * - X bindings NEVER count as a qualifying second proof, but ARE recorded as used-up identifiers.
 */

export const WELCOME_DROP_MIN_AGE_DAYS = 90
export const WELCOME_DROP_MIN_AGE_MS = WELCOME_DROP_MIN_AGE_DAYS * 24 * 60 * 60 * 1000

const DISCORD_EPOCH_MS = 1420070400000n // 2015-01-01T00:00:00.000Z
const GITHUB_FETCH_TIMEOUT_MS = 10_000
const GITHUB_CACHE_TTL_MS = 6 * 60 * 60 * 1000

const githubAgent = guardedAgent()

export type WelcomeDropIdentifierKind = 'ethereum' | 'github' | 'discord' | 'domain' | 'x'
export type WelcomeDropQualifyingKind = 'github' | 'discord' | 'domain' | 'older_wallet'

export interface WelcomeDropIdentifier {
  kind: WelcomeDropIdentifierKind
  identifier: string
  displayLabel: string
}

export interface GitHubUserLookupSuccess {
  ok: true
  numericId: string
  login: string
  createdAt: Date
}

export interface GitHubUserLookupFailure {
  ok: false
  retryable: boolean
  reason: string
}

export type GitHubUserLookupResult = GitHubUserLookupSuccess | GitHubUserLookupFailure

export interface IdentifiersExternalIo {
  fetchGitHubUser: (username: string) => Promise<GitHubUserLookupResult>
}

interface CachedGitHubUser {
  expiresAt: number
  value: GitHubUserLookupSuccess
}

const githubUserCache = new Map<string, CachedGitHubUser>()

export function clearWelcomeDropIdentifierCaches(): void {
  githubUserCache.clear()
}

/**
 * Extracts the registrable domain under the ICANN section of the Public Suffix List.
 * Returns null for invalid hostnames, IP literals, or PSL private/free-hosting suffixes
 * (such as `github.io`, `vercel.app`, `netlify.app`, `pages.dev`, `blogspot.com`, etc.).
 */
export function parseIcannRegistrableDomain(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.+$/, '')
  if (!cleaned) return null
  const parsed = parseTld(cleaned, { allowPrivateDomains: true })
  if (!parsed.domain || parsed.isIp || !parsed.isIcann || parsed.isPrivate) {
    return null
  }
  return parsed.domain.toLowerCase()
}

/**
 * Extracts creation timestamp from a Discord numeric snowflake ID.
 * Returns null if the input is not a valid Discord snowflake.
 */
export function discordSnowflakeCreatedAt(raw: string, nowMs = Date.now()): Date | null {
  const trimmed = raw.trim()
  if (!/^\d{15,22}$/.test(trimmed)) return null
  try {
    const id = BigInt(trimmed)
    const createdMs = Number((id >> 22n) + DISCORD_EPOCH_MS)
    if (!Number.isFinite(createdMs) || createdMs < Number(DISCORD_EPOCH_MS) || createdMs > nowMs + 86_400_000) {
      return null
    }
    return new Date(createdMs)
  } catch {
    return null
  }
}

export function isAtLeast90DaysOld(createdAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - createdAt.getTime() >= WELCOME_DROP_MIN_AGE_MS
}

async function defaultFetchGitHubUser(username: string): Promise<GitHubUserLookupResult> {
  const clean = username.trim().replace(/^@/, '')
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(clean)) {
    return { ok: false, retryable: false, reason: 'invalid_github_username' }
  }
  const cacheKey = clean.toLowerCase()
  const cached = githubUserCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), GITHUB_FETCH_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'user-agent': 'Virvi-Proof-WelcomeDrop/1.0 (+https://virvi.io/proof)',
      'x-github-api-version': '2022-11-28',
    }
    const token = process.env.GITHUB_API_TOKEN?.trim()
    if (token) headers.authorization = `Bearer ${token}`

    const res = await undiciFetch(`https://api.github.com/users/${encodeURIComponent(clean)}`, {
      method: 'GET',
      redirect: 'manual',
      dispatcher: githubAgent,
      signal: controller.signal,
      headers,
    })
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: false, reason: 'github_user_not_found' }
    }
    if (res.status === 403 || res.status === 429 || res.status >= 500) {
      await res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: true, reason: `github_http_${res.status}` }
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: false, reason: `github_http_${res.status}` }
    }
    const body = (await res.json()) as { id?: unknown; login?: unknown; created_at?: unknown }
    if (
      (typeof body.id !== 'number' && typeof body.id !== 'string') ||
      !/^\d+$/.test(String(body.id)) ||
      typeof body.created_at !== 'string'
    ) {
      return { ok: false, retryable: false, reason: 'github_invalid_payload' }
    }
    const createdAt = new Date(body.created_at)
    if (Number.isNaN(createdAt.getTime())) {
      return { ok: false, retryable: false, reason: 'github_invalid_created_at' }
    }
    const value: GitHubUserLookupSuccess = {
      ok: true,
      numericId: String(body.id),
      login: typeof body.login === 'string' && body.login ? body.login : clean,
      createdAt,
    }
    githubUserCache.set(cacheKey, { expiresAt: Date.now() + GITHUB_CACHE_TTL_MS, value })
    return value
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      reason: err instanceof Error ? err.name : 'github_network_error',
    }
  } finally {
    clearTimeout(timer)
  }
}

export const defaultIdentifiersIo: IdentifiersExternalIo = {
  fetchGitHubUser: defaultFetchGitHubUser,
}

export interface BindingRecord {
  id: string
  identityId: string
  kind: 'ethereum' | 'dns' | 'website' | 'github' | 'discord' | 'x'
  externalId: string
  displayLabel: string
  status: 'active' | 'revoked' | 'compromised' | 'disputed'
  verifiedAt: Date
  createdAt: Date
}

export interface AccountBindingAnalysis {
  earliestWallet: {
    addressLower: string
    addressChecksum: string
    identityId: string
    verifiedAt: Date
  } | null
  activeWallets: string[]
  /** All canonical external identifiers currently verified on the account (including X). */
  usedIdentifiers: WelcomeDropIdentifier[]
  /** Qualifying second proof from GitHub (>=90d), Discord (>=90d), or ICANN PSL domain. */
  qualifyingSecondProof: {
    kind: 'github' | 'discord' | 'domain'
    identifier: string
    displayLabel: string
  } | null
  /** True when a GitHub lookup failed transiently (rate limit / network) and should be retried on sweep. */
  retryableLookupPending: boolean
  /** Detailed per-route progress for UI feedback. */
  progress: {
    hasVerifiedWallet: boolean
    walletAddress: string | null
    github: { linked: boolean; qualified: boolean; tooNew: boolean; retryPending: boolean }
    discord: { linked: boolean; qualified: boolean; tooNew: boolean }
    domain: { linked: boolean; qualified: boolean; privateSuffixRejected: boolean }
  }
}

/**
 * Analyzes an account's active Virvi Proof bindings to extract:
 * - earliest-verified Ethereum wallet
 * - all canonical used-up identifiers (wallets, GitHub numeric id, Discord snowflake, ICANN domains, X handles)
 * - whether GitHub (>=90d), Discord (>=90d), or Domain (ICANN PSL) already satisfies the second-proof rule
 */
export async function analyzeAccountBindings(
  bindings: readonly BindingRecord[],
  now: Date = new Date(),
  io: IdentifiersExternalIo = defaultIdentifiersIo,
): Promise<AccountBindingAnalysis> {
  const active = bindings
    .filter((b) => b.status === 'active')
    .sort((a, b) => a.verifiedAt.getTime() - b.verifiedAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime())

  const usedMap = new Map<string, WelcomeDropIdentifier>()
  const addUsed = (item: WelcomeDropIdentifier) => {
    const key = `${item.kind}:${item.identifier}`
    if (!usedMap.has(key)) usedMap.set(key, item)
  }

  let earliestWallet: AccountBindingAnalysis['earliestWallet'] = null
  const activeWallets: string[] = []
  let qualifyingSecondProof: AccountBindingAnalysis['qualifyingSecondProof'] = null
  let retryableLookupPending = false

  const progress: AccountBindingAnalysis['progress'] = {
    hasVerifiedWallet: false,
    walletAddress: null,
    github: { linked: false, qualified: false, tooNew: false, retryPending: false },
    discord: { linked: false, qualified: false, tooNew: false },
    domain: { linked: false, qualified: false, privateSuffixRejected: false },
  }

  for (const b of active) {
    if (b.kind === 'ethereum') {
      let checksum: string
      try {
        checksum = getAddress(b.externalId.trim())
      } catch {
        continue
      }
      const lower = checksum.toLowerCase()
      if (!activeWallets.includes(lower)) activeWallets.push(lower)
      if (!earliestWallet) {
        earliestWallet = {
          addressLower: lower,
          addressChecksum: checksum,
          identityId: b.identityId,
          verifiedAt: b.verifiedAt,
        }
        progress.hasVerifiedWallet = true
        progress.walletAddress = checksum
      }
      addUsed({ kind: 'ethereum', identifier: lower, displayLabel: checksum })
      continue
    }

    if (b.kind === 'x') {
      // X NEVER qualifies for the drop, but IS permanently recorded as a used-up identifier.
      const handle = b.externalId.trim().replace(/^@/, '').toLowerCase()
      if (handle) {
        addUsed({ kind: 'x', identifier: handle, displayLabel: b.displayLabel || `@${handle}` })
      }
      continue
    }

    if (b.kind === 'dns' || b.kind === 'website') {
      progress.domain.linked = true
      const registrable = parseIcannRegistrableDomain(b.externalId)
      if (!registrable) {
        progress.domain.privateSuffixRejected = true
        continue
      }
      addUsed({ kind: 'domain', identifier: registrable, displayLabel: registrable })
      progress.domain.qualified = true
      if (!qualifyingSecondProof) {
        qualifyingSecondProof = { kind: 'domain', identifier: registrable, displayLabel: registrable }
      }
      continue
    }

    if (b.kind === 'discord') {
      progress.discord.linked = true
      const snowflake = b.externalId.trim()
      const createdAt = discordSnowflakeCreatedAt(snowflake, now.getTime())
      if (!createdAt) continue
      addUsed({ kind: 'discord', identifier: snowflake, displayLabel: b.displayLabel || snowflake })
      if (isAtLeast90DaysOld(createdAt, now)) {
        progress.discord.qualified = true
        if (!qualifyingSecondProof) {
          qualifyingSecondProof = { kind: 'discord', identifier: snowflake, displayLabel: b.displayLabel || snowflake }
        }
      } else {
        progress.discord.tooNew = true
      }
      continue
    }

    if (b.kind === 'github') {
      progress.github.linked = true
      const lookup = await io.fetchGitHubUser(b.externalId)
      if (!lookup.ok) {
        if (lookup.retryable) {
          retryableLookupPending = true
          progress.github.retryPending = true
        }
        continue
      }
      addUsed({ kind: 'github', identifier: lookup.numericId, displayLabel: lookup.login })
      if (isAtLeast90DaysOld(lookup.createdAt, now)) {
        progress.github.qualified = true
        if (!qualifyingSecondProof) {
          qualifyingSecondProof = { kind: 'github', identifier: lookup.numericId, displayLabel: lookup.login }
        }
      } else {
        progress.github.tooNew = true
      }
    }
  }

  return {
    earliestWallet,
    activeWallets,
    usedIdentifiers: Array.from(usedMap.values()),
    qualifyingSecondProof,
    retryableLookupPending,
    progress,
  }
}
