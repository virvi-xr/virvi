/**
 * Server configuration — driven by VIRVI_MODE with per-variable overrides.
 *
 * Modes:
 *   single   — Self-hosted, one server, in-memory Colyseus presence
 *   scalable — Self-hosted, multiple servers + Redis presence
 *   cloud    — Hosted virvi.io SaaS, billing enabled
 */

import { createHmac } from 'node:crypto'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { getAddress, parseEther } from 'ethers'
import { BEAT_CHAINS, BEAT_CLAIMS_PER_NETWORK_DEFAULT, GIVEAWAY_JOB_EVERY_MS_DEFAULT, type BeatChain, type GiveawayChain } from '@virvixr/shared'
import { resolveStorageProvider } from './storage/index.js'

export type VirviMode = 'single' | 'scalable' | 'cloud'

function env(key: string): string | undefined {
  return process.env[key]
}

/**
 * Colyseus's publicAddress: host[:port][/path], no protocol (the client keeps its own ws/wss). COLYSEUS_PUBLIC_ADDRESS
 * as given, else PUBLIC_URL's host plus ROOM_SERVER_PATH (such as /n1, which the proxy routes to this server).
 */
export function colyseusPublicAddress(explicit?: string, path?: string, publicUrl?: string): string | undefined {
  if (explicit?.trim()) return explicit.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '')
  const p = path?.trim().replace(/^\/*/, '').replace(/\/+$/, '')
  if (!p) return undefined
  let host: string
  try { host = new URL(publicUrl || 'http://localhost:3010').host } catch { throw new Error(`ROOM_SERVER_PATH needs a valid PUBLIC_URL (got ${publicUrl})`) }
  if (!/^[A-Za-z0-9._~-]+$/.test(p)) throw new Error(`ROOM_SERVER_PATH must be one path segment, such as /n1 (got ${path})`)
  return `${host}/${p}`
}

function numEnv(key: string, fallback: number): number {
  const n = parseFloat(env(key) ?? '')
  return Number.isFinite(n) && n >= 0 ? n : fallback
}
const intEnv = (key: string, fallback: number) => Math.floor(numEnv(key, fallback))

const mode: VirviMode = (env('VIRVI_MODE') as VirviMode) || 'single'

/**
 * True when Colyseus runs on Redis presence and driver, so a scene's rooms can live in other processes. Process-local
 * state shared with the rooms (the draft-holds registry) is only whole when this is false.
 */
export function roomsDistributed(c: { useRedisPresence: boolean; redisUrl?: string } = config): boolean {
  return c.useRedisPresence && !!c.redisUrl
}

/** A whole-number setting; a bad value refuses to start rather than silently changing a limit. */
function positiveInt(raw: string | undefined, def: number, zeroOk = false): number {
  if (raw === undefined || raw === '') return def
  const n = Number(raw)
  if (!Number.isInteger(n) || n < (zeroOk ? 0 : 1)) throw new Error(`invalid setting: ${raw}`)
  return n
}

/**
 * TRIALS_ENABLED: signed-out Design Studio trials. Unset, they are on in cloud mode and off in single/scalable mode
 * (the Design Studio only runs in cloud mode, and a self-hosted install has no bot check for them); `true` or `false`
 * overrides. Another value refuses to start rather than guess.
 */
export function trialsEnabledFrom(raw: string | undefined, m: VirviMode): boolean {
  if (raw === undefined || raw === '') return m === 'cloud'
  if (raw === 'true' || raw === 'false') return raw === 'true'
  throw new Error(`TRIALS_ENABLED must be true or false, not ${raw}`)
}

/** ASSISTANT_ENABLED: strict true/false, on when unset. Another value refuses to start rather than guess. */
export function assistantEnabledFrom(raw: string | undefined): boolean {
  if (raw === undefined || raw === '') return true
  if (raw === 'true' || raw === 'false') return raw === 'true'
  throw new Error(`ASSISTANT_ENABLED must be true or false, not ${raw}`)
}

export type AssistantAudience = 'admins' | 'paid'

/** ASSISTANT_AUDIENCE: `admins` (default) or `paid`; a value other than the two refuses to start. */
export function assistantAudienceFrom(raw: string | undefined): AssistantAudience {
  if (raw === undefined || raw === '') return 'admins'
  if (raw === 'admins' || raw === 'paid') return raw
  throw new Error(`ASSISTANT_AUDIENCE must be admins or paid, not ${raw}`)
}

export type SceneBuildRunner = 'fly' | 'local' | 'off'

/** SCENE_BUILD_RUNNER; a value other than the three refuses to start rather than silently turning builds off. */
export function sceneBuildRunnerFrom(raw: string | undefined, m: VirviMode): SceneBuildRunner {
  if (raw === undefined || raw === '') return m === 'cloud' ? 'fly' : 'off'
  if (raw === 'fly' || raw === 'local' || raw === 'off') return raw
  throw new Error(`SCENE_BUILD_RUNNER must be fly, local or off, not ${raw}`)
}

/**
 * Paying for studio work in MANA on Polygon PoS. Off (recipient null) until STUDIO_MANA_RECIPIENT is set; a recipient
 * or STUDIO_MANA_TOKEN that is not a valid, correctly checksummed address refuses to start. The token default must be confirmed on Polygonscan
 * before MANA is turned on. A wrong token makes verification fail closed, so nothing is settled by mistake.
 */
export function manaSettingsFrom(e: Record<string, string | undefined>) {
  const rawRecipient = e.STUDIO_MANA_RECIPIENT
  let recipient: string | null = null
  if (rawRecipient !== undefined && rawRecipient !== '') {
    try {
      recipient = getAddress(rawRecipient)
    } catch {
      throw new Error('STUDIO_MANA_RECIPIENT must be a valid, correctly checksummed Polygon address')
    }
  }
  // The page sends its transfer to this contract, so a bad value refuses to start too
  let token: string
  try {
    token = getAddress(e.STUDIO_MANA_TOKEN || '0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4')
  } catch {
    throw new Error('STUDIO_MANA_TOKEN must be a valid, correctly checksummed Polygon address')
  }
  return {
    recipient,
    rpcUrl: e.POLYGON_RPC_URL || 'https://polygon-bor-rpc.publicnode.com',
    token,
    chainId: 137 as const,
    quoteTtlMs: 600000 as const, // a quote holds for 10 minutes
    graceMs: 900000 as const, // a late transaction still settles within 15 minutes after that
    confirmations: 30 as const,
  }
}

/** Design Studio prices in US cents, each a setting (see src/studio/README.md). A bad value refuses to start. */
export function studioPricesFrom(e: Record<string, string | undefined>) {
  const cents = (name: string, def: number) => {
    const raw = e[name]
    if (raw === undefined || raw === '') return def
    if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number of cents`)
    return Number(raw)
  }
  return {
    wearable: cents('STUDIO_PRICE_WEARABLE_CENTS', 2900),
    extraPiece: cents('STUDIO_PRICE_EXTRA_PIECE_CENTS', 1900),
    emote: cents('STUDIO_PRICE_EMOTE_CENTS', 3900),
    revisionWearable: cents('STUDIO_REVISION_WEARABLE_CENTS', 1500),
    revisionExtraPiece: cents('STUDIO_REVISION_EXTRA_PIECE_CENTS', 1000),
    revisionEmote: cents('STUDIO_REVISION_EMOTE_CENTS', 2000),
    // Scene designs: furniture, and buildings by footprint (small 0.5x0.5 and 1x1, medium 1x2 and 2x2, large 4x4)
    furniture: cents('STUDIO_PRICE_FURNITURE_CENTS', 900),
    furnitureExtra: cents('STUDIO_PRICE_FURNITURE_EXTRA_CENTS', 500),
    revisionFurniture: cents('STUDIO_REVISION_FURNITURE_CENTS', 500),
    buildingSmall: cents('STUDIO_PRICE_BUILDING_SMALL_CENTS', 2900),
    buildingMedium: cents('STUDIO_PRICE_BUILDING_MEDIUM_CENTS', 4900),
    buildingLarge: cents('STUDIO_PRICE_BUILDING_LARGE_CENTS', 7900),
    revisionBuildingSmall: cents('STUDIO_REVISION_BUILDING_SMALL_CENTS', 1500),
    revisionBuildingMedium: cents('STUDIO_REVISION_BUILDING_MEDIUM_CENTS', 2500),
    revisionBuildingLarge: cents('STUDIO_REVISION_BUILDING_LARGE_CENTS', 4000),
    // The most a free-finalize credit covers on one line: a bigger line is charged the rest
    giftCapCents: cents('STUDIO_GIFT_CAP_CENTS', 2900),
    topupCents: cents('STUDIO_TOPUP_CENTS', 500),
    topupPrompts: cents('STUDIO_TOPUP_PROMPTS', 10),
  }
}

/** Refuse to start scalable mode without Redis: in-memory rooms would split players across servers without a word. */
/**
 * LIV-157: whether the Design Studio runs. virvi.io (cloud) runs it on Fly; a self-hosted server runs it too, once it
 * has a worker image, Studio storage, and workers in Docker on its own machine (or run by hand).
 */
export function studioOn(mode: string, image?: string, storage?: string, machines?: string): boolean {
  if (!image || !storage) return false
  return mode === 'cloud' || machines === 'docker' || machines === 'external'
}

/** LIV-157: a self-hosted Studio (Docker or hand-run workers, never virvi.io) is free: every finalize is granted at once. */
export function studioFreeFor(mode: string, machines?: string): boolean {
  return mode !== 'cloud' && (machines === 'docker' || machines === 'external')
}

export function assertScalableRedis(c: { mode: VirviMode; redisUrl?: string }): void {
  if (c.mode === 'scalable' && !c.redisUrl?.trim()) {
    throw new Error('REDIS_URL must be set in scalable mode (use VIRVI_MODE=single for one server)')
  }
}

/** Refuse to start a production-like server on the well-known development JWT secret. */
export function assertProductionSecrets(c: { mode: VirviMode; nodeEnv?: string; jwtSecret: string }): void {
  const production = c.mode === 'cloud' || c.mode === 'scalable' || c.nodeEnv === 'production'
  if (production && (!c.jwtSecret || c.jwtSecret === 'dev-secret-change-me')) {
    throw new Error('JWT_SECRET must be set in production')
  }
}

/**
 * Normalise comma-separated SHA-256 certificate fingerprints to Google's assetlinks format (`AA:BB:...`): accepts any
 * case, with or without colons or spaces. Entries that aren't 64 hex digits are dropped, warned by index only.
 */
export function normalizeCertFingerprints(raw: string): string[] {
  const out: string[] = []
  raw.split(',').forEach((entry, i) => {
    const hex = entry.replace(/[\s:]/g, '').toUpperCase()
    if (!hex) return
    if (!/^[0-9A-F]{64}$/.test(hex)) {
      console.warn(`[virvi-config] ANDROID_CERT_SHA256 entry ${i} is not a SHA-256 fingerprint, ignoring it`)
      return
    }
    out.push(hex.match(/../g)!.join(':'))
  })
  return out
}

/** Order of secp256k1: a private key must be in [1, n). */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

/**
 * A deploy key (VIRVI_DCL_DEPLOY_KEY, VIRVI_DCL_PARCEL_DEPLOY_KEY) checked once at startup: a 32-byte hex secp256k1
 * private key, returned 0x-prefixed; unset is null. A malformed key stops the server at boot with an error that names
 * the variable but never includes the key.
 */
export function validDeployKey(raw: string | undefined, name = 'VIRVI_DCL_DEPLOY_KEY'): string | null {
  const hex = raw?.trim().replace(/^0x/i, '') ?? ''
  if (!hex) return null
  if (/^[0-9a-f]{64}$/i.test(hex)) {
    const n = BigInt(`0x${hex}`)
    if (n > 0n && n < SECP256K1_N) return `0x${hex}`
  }
  // Refuse to start rather than quietly turning deploys off. The message never includes the value.
  throw new Error(`${name} is not a valid private key (32 bytes of hex). Fix it or unset it.`)
}

/** The JSON-RPC URL per chain (POLYGON_RPC_URL, POLYGON_AMOY_RPC_URL), shared by BEATs and giveaways. */
function rpcUrlsFrom(e: Record<string, string | undefined>) {
  return {
    'polygon-amoy': e.POLYGON_AMOY_RPC_URL || 'https://polygon-amoy-bor-rpc.publicnode.com',
    polygon: e.POLYGON_RPC_URL || 'https://polygon-bor-rpc.publicnode.com',
  }
}

/**
 * Apple's App Attestation Root CA (https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem), the
 * root every App Attest attestation chains to. SHA-256 fingerprint
 * 1C:B9:82:3B:A2:8B:A6:AD:2D:33:A0:06:94:1D:E2:AE:4F:51:3E:F1:D4:E8:31:B9:F7:E0:FA:7B:62:42:C9:32; valid to 2045.
 */
export const APPLE_APP_ATTESTATION_ROOT_CA = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----
`

/**
 * App Attest (the Virvi app's BEAT claims): the app id the attestations are for (`<team id>.<bundle id>`), which App
 * Attest environment the app is built for (`development` or `production`; it decides the aaguid) and the root CA
 * (a PEM; `\n` escapes allowed). A bad environment refuses to start. APP_ATTEST_ALLOW_DEVELOPMENT=true (default off) also
 * accepts the development aaguid, for test builds of the app, on top of the configured environment's.
 */
export function appAttestFrom(e: Record<string, string | undefined>) {
  const env = (e.APP_ATTEST_ENV || 'production') as 'development' | 'production'
  if (env !== 'development' && env !== 'production') throw new Error('APP_ATTEST_ENV must be development or production')
  return {
    appId: e.APP_ATTEST_APP_ID || 'P22YGT64VU.io.virvi.app',
    env,
    rootCa: e.APP_ATTEST_ROOT_CA ? e.APP_ATTEST_ROOT_CA.replace(/\\n/g, '\n') : APPLE_APP_ATTESTATION_ROOT_CA,
    allowDevelopment: e.APP_ATTEST_ALLOW_DEVELOPMENT === 'true',
  }
}

/**
 * Automatic giveaway settings (LIV-194), checked once at startup. On only when GIVEAWAY_WALLET_SECRET (64 hex characters:
 * the key that seals each giveaway wallet's private key) is set. A malformed secret or gas key refuses to start; no
 * message ever includes the value.
 */
export function giveawaysFrom(e: Record<string, string | undefined>) {
  const raw = e.GIVEAWAY_WALLET_SECRET?.trim()
  if (raw && !/^[0-9a-f]{64}$/i.test(raw)) throw new Error('GIVEAWAY_WALLET_SECRET must be 64 hex characters')
  const pol = (name: string, def: string) => {
    try {
      return parseEther(e[name] || def)
    } catch {
      throw new Error(`${name} must be a decimal amount of POL`)
    }
  }
  const jobEveryRaw = e.GIVEAWAY_JOB_EVERY_MS
  if (jobEveryRaw && !/^\d+$/.test(jobEveryRaw)) throw new Error('GIVEAWAY_JOB_EVERY_MS must be a whole number')
  const tankMinWeiByChain: Record<GiveawayChain, bigint> = {
    polygon: pol('GIVEAWAY_GAS_TANK_MIN_POL', '5'),
    'polygon-amoy': parseEther('0.05'),
  }
  return {
    enabled: !!raw,
    walletSecret: raw ? Buffer.from(raw, 'hex') : null,
    /** The shared gas tank's key: pays for the giveaways of paid accounts. Null: no tank. */
    gasKey: validDeployKey(e.GIVEAWAY_GAS_KEY, 'GIVEAWAY_GAS_KEY'),
    /** The tank's floor per chain: GIVEAWAY_GAS_TANK_MIN_POL on Polygon (default 5), a fixed 0.05 POL on Amoy; tankMinWei is Polygon's. */
    tankMinWei: tankMinWeiByChain.polygon,
    tankMinWeiByChain,
    jobEveryMs: jobEveryRaw ? Number(jobEveryRaw) || GIVEAWAY_JOB_EVERY_MS_DEFAULT : GIVEAWAY_JOB_EVERY_MS_DEFAULT,
    rpc: rpcUrlsFrom(e) as Record<GiveawayChain, string>,
  }
}

export type ProofDropChain = 'polygon' | 'polygon-amoy'

const PROOF_DROP_CHAINS: readonly ProofDropChain[] = ['polygon', 'polygon-amoy']

export interface ProofDropConfig {
  /** True only when PROOF_DROP_ENABLED=true AND PROOF_DROP_ADDRESS AND PROOF_DROP_SIGNER_KEY are all set. */
  enabled: boolean
  /** Whether the PROOF_DROP_ENABLED flag itself is true (useful for diagnostics when address/key aren't set yet). */
  enabledFlag: boolean
  chain: ProofDropChain
  contractAddress: string | null
  /** EIP-712 claim signer private key (0x-prefixed). NEVER the same key as GIVEAWAY_GAS_KEY. */
  signerKey: string | null
  /** Optional dedicated HMAC secret for accountRef derivation; defaults to signerKey when unset. */
  accountRefSecret: string | null
  /** Virvi user IDs explicitly excluded from qualifying (in addition to all Virvi admins). */
  excludeUserIds: string[]
  /** Etherscan V2 multichain API key for older-wallet route (optional; without it, other routes still work). */
  etherscanApiKey: string | null
  /** Display amount in whole MANA per claim (matches contract immutable amountPerClaim; default 100). */
  amountMana: number
  /** Maximum claims in pool (matches contract immutable maxClaims; default 50). */
  maxClaims: number
  /** Periodic sweep & payout interval in ms (default 60s). */
  jobEveryMs: number
  rpc: Record<ProofDropChain, string>
}

/**
 * Virvi Proof Welcome Drop settings (LIV-294): 100 MANA × 50 early verified users on Polygon.
 * Stays off until PROOF_DROP_ADDRESS, PROOF_DROP_SIGNER_KEY, and PROOF_DROP_ENABLED=true are all set.
 * Refuses to start if any configured address, key, chain, or flag is malformed, or if PROOF_DROP_SIGNER_KEY
 * matches GIVEAWAY_GAS_KEY (separation of signing vs gas-tank keys).
 */
export function proofDropFrom(e: Record<string, string | undefined>): ProofDropConfig {
  const rawChain = (e.PROOF_DROP_CHAIN?.trim() || 'polygon') as ProofDropChain
  if (!PROOF_DROP_CHAINS.includes(rawChain)) {
    throw new Error(`PROOF_DROP_CHAIN must be one of: ${PROOF_DROP_CHAINS.join(', ')}`)
  }
  const rawEnabled = e.PROOF_DROP_ENABLED?.trim()
  if (rawEnabled && rawEnabled !== 'true' && rawEnabled !== 'false') {
    throw new Error(`PROOF_DROP_ENABLED must be true or false, not ${rawEnabled}`)
  }
  const enabledFlag = rawEnabled === 'true'

  let contractAddress: string | null = null
  const rawAddress = e.PROOF_DROP_ADDRESS?.trim()
  if (rawAddress) {
    try {
      contractAddress = getAddress(rawAddress)
    } catch {
      throw new Error('PROOF_DROP_ADDRESS must be a valid, correctly checksummed EVM address')
    }
  }

  const signerKey = validDeployKey(e.PROOF_DROP_SIGNER_KEY, 'PROOF_DROP_SIGNER_KEY')
  const gasKey = validDeployKey(e.GIVEAWAY_GAS_KEY, 'GIVEAWAY_GAS_KEY')
  if (signerKey && gasKey && signerKey.toLowerCase() === gasKey.toLowerCase()) {
    throw new Error('PROOF_DROP_SIGNER_KEY must not be the same key as GIVEAWAY_GAS_KEY')
  }

  const excludeUserIds = Array.from(
    new Set(
      (e.PROOF_DROP_EXCLUDE ?? '')
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  )

  return {
    enabled: enabledFlag && Boolean(contractAddress) && Boolean(signerKey),
    enabledFlag,
    chain: rawChain,
    contractAddress,
    signerKey,
    accountRefSecret: e.PROOF_DROP_ACCOUNT_REF_SECRET?.trim() || null,
    excludeUserIds,
    etherscanApiKey: e.ETHERSCAN_API_KEY?.trim() || null,
    amountMana: positiveInt(e.PROOF_DROP_AMOUNT_MANA, 100),
    maxClaims: positiveInt(e.PROOF_DROP_MAX_CLAIMS, 50),
    jobEveryMs: positiveInt(e.PROOF_DROP_JOB_EVERY_MS, 60_000),
    rpc: rpcUrlsFrom(e) as Record<ProofDropChain, string>,
  }
}

/**
 * BEAT (free attendance token) settings, checked once at startup (LIV-11). Off unless BEAT_ENABLED=true. A bad chain,
 * contract address, minter key or number refuses to start; no message ever includes the key.
 */
export function beatSettingsFrom(e: Record<string, string | undefined>) {
  const chain = (e.BEAT_CHAIN || 'polygon-amoy') as BeatChain
  if (!BEAT_CHAINS.includes(chain)) throw new Error(`BEAT_CHAIN must be one of: ${BEAT_CHAINS.join(', ')}`)
  const contracts: Partial<Record<BeatChain, string>> = {}
  for (const [name, c] of [['BEAT_CONTRACT_POLYGON_AMOY', 'polygon-amoy'], ['BEAT_CONTRACT_POLYGON', 'polygon']] as const) {
    const raw = e[name]
    if (raw === undefined || raw === '') continue
    try {
      contracts[c] = getAddress(raw)
    } catch {
      throw new Error(`${name} must be a valid, correctly checksummed address`)
    }
  }
  // The admin Safe per chain (optional): named in the reissue batch file's meta, so Safe's Transaction Builder can tell
  // a file prepared for another Safe
  const adminSafes: Partial<Record<BeatChain, string>> = {}
  for (const [name, c] of [['BEAT_ADMIN_SAFE_POLYGON_AMOY', 'polygon-amoy'], ['BEAT_ADMIN_SAFE_POLYGON', 'polygon']] as const) {
    // M-2: the Safe app copies an address with its chain's short name in front (matic:0x…, pol:0x…); that part goes
    const raw = e[name]?.trim().replace(/^[a-z][a-z0-9-]*:/i, '')
    if (raw === undefined || raw === '') continue
    try {
      adminSafes[c] = getAddress(raw)
    } catch {
      throw new Error(`${name} must be a valid, correctly checksummed address`)
    }
  }
  const whole = (name: string, def: number) => {
    const raw = e[name]
    if (raw === undefined || raw === '') return def
    if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number`)
    return Number(raw)
  }
  // Null when unset: each chain's default then applies (beatMinGasWei in beats/job.ts: 10 POL on Polygon, 0.1 on Amoy)
  let minGasWei: bigint | null = null
  try {
    if (e.BEAT_MIN_GAS_POL) minGasWei = parseEther(e.BEAT_MIN_GAS_POL)
  } catch {
    throw new Error('BEAT_MIN_GAS_POL must be a decimal amount of POL')
  }
  // The fee ceiling (null: each chain's default, 1000 gwei on Polygon and 300 on Amoy): nothing is signed above it
  const maxFeeGwei = e.BEAT_MAX_FEE_GWEI ? whole('BEAT_MAX_FEE_GWEI', 0) : null
  if (maxFeeGwei !== null && maxFeeGwei <= 0) throw new Error('BEAT_MAX_FEE_GWEI must be more than 0')
  // M-1: per-chain floors and ceilings (BEAT_MIN_GAS_POL_POLYGON[_AMOY], BEAT_MAX_FEE_GWEI_POLYGON[_AMOY]) win over the
  // global ones above, which are kept for compatibility but apply to both chains
  const minGasWeiByChain: Partial<Record<BeatChain, bigint>> = {}
  const maxFeeGweiByChain: Partial<Record<BeatChain, number>> = {}
  for (const [suffix, c] of [['POLYGON_AMOY', 'polygon-amoy'], ['POLYGON', 'polygon']] as const) {
    const gas = e[`BEAT_MIN_GAS_POL_${suffix}`]
    if (gas) {
      try {
        minGasWeiByChain[c] = parseEther(gas)
      } catch {
        throw new Error(`BEAT_MIN_GAS_POL_${suffix} must be a decimal amount of POL`)
      }
    }
    if (e[`BEAT_MAX_FEE_GWEI_${suffix}`]) {
      const fee = whole(`BEAT_MAX_FEE_GWEI_${suffix}`, 0)
      if (fee <= 0) throw new Error(`BEAT_MAX_FEE_GWEI_${suffix} must be more than 0`)
      maxFeeGweiByChain[c] = fee
    }
  }
  const rpcFailsBeforePause = whole('BEAT_RPC_FAILS_BEFORE_PAUSE', 10)
  if (rpcFailsBeforePause < 1) throw new Error('BEAT_RPC_FAILS_BEFORE_PAUSE must be at least 1')
  const commit = (name: string) => {
    const raw = e[name]
    if (raw === undefined || raw === '') return null
    if (!/^[0-9a-f]{7,40}$/.test(raw)) throw new Error(`${name} must be a git commit hash (lower-case hex)`)
    return raw
  }
  const baseCents = whole('BEAT_PRICE_BASE_CENTS', 500)
  // Stripe's card minimum (BEAT_CARD_MIN_CENTS): a base price under it could never be paid by card
  if (baseCents < 50) throw new Error('BEAT_PRICE_BASE_CENTS must be at least 50 (Stripe\'s card minimum)')
  return {
    enabled: e.BEAT_ENABLED === 'true',
    chain,
    contracts,
    /** The admin Safe on each chain (BEAT_ADMIN_SAFE_POLYGON[_AMOY]), for the reissue batch's meta; optional. */
    adminSafes,
    minterKey: validDeployKey(e.BEAT_MINTER_KEY, 'BEAT_MINTER_KEY'),
    rpc: rpcUrlsFrom(e) as Record<BeatChain, string>,
    /** Ethereum mainnet, used only to look up a .eth name a host scans or types for a BEAT. */
    ethRpcUrl: e.ETH_RPC_URL || 'https://ethereum-rpc.publicnode.com',
    price: {
      baseCents,
      includedMints: whole('BEAT_INCLUDED_MINTS', 100),
      extraMintCents: whole('BEAT_PRICE_EXTRA_MINT_CENTS', 2),
    },
    /** BEAT_MIN_GAS_POL and BEAT_MAX_FEE_GWEI: both chains, unless a chain has its own below (null: the chain's default). */
    minGasWei,
    maxFeeGwei,
    /** BEAT_MIN_GAS_POL_POLYGON[_AMOY] and BEAT_MAX_FEE_GWEI_POLYGON[_AMOY]: each chain's own, over the global ones. */
    minGasWeiByChain,
    maxFeeGweiByChain,
    /** After this many chain passes in a row fail on the RPC, the chain pauses `rpc_down` and a job failure is recorded. */
    rpcFailsBeforePause,
    /** The commit each chain's contract was deployed from, for the Transparency page (null: not claimed). */
    contractCommits: {
      'polygon-amoy': commit('BEAT_CONTRACT_COMMIT_POLYGON_AMOY'),
      polygon: commit('BEAT_CONTRACT_COMMIT_POLYGON'),
    } as Record<BeatChain, string | null>,
    /** At most this many claims per BEAT from one network (an IPv4 address, or an IPv6 /64). */
    claimsPerIp: whole('BEAT_CLAIMS_PER_IP', BEAT_CLAIMS_PER_NETWORK_DEFAULT),
    /** Scene passes for wallets never seen before, per network and hour (pass issuance at /api/auth/platform). */
    newWalletsPerIpHour: whole('BEAT_NEW_WALLETS_PER_IP_HOUR', 10),
    /** Keys the per-network claim hashes with each BEAT's salt (fix round N-2): BEAT_NETWORK_HASH_SECRET, else a key
     * derived from JWT_SECRET with a fixed label (never JWT_SECRET itself). Rotating it only resets the counts. */
    networkHashSecret: e.BEAT_NETWORK_HASH_SECRET
      || createHmac('sha256', e.JWT_SECRET || 'dev-secret-change-me').update('virvi-beat-network-hash').digest('hex'),
    /** The catalyst asked whether a wallet has a Decentraland profile (defaults to DCL_CATALYST_URL). */
    profileCatalystUrl: e.BEAT_PROFILE_CATALYST_URL || e.DCL_CATALYST_URL || 'https://peer.decentraland.org',
  }
}

/**
 * Contracts & Revenue-Sharing Splits settings (LIV-164).
 * Reuses BEAT_MINTER_KEY as the deployer wallet when CONTRACTS_DEPLOYER_KEY isn't set separately.
 * Pricing defaults to $9 (900 cents) on mainnet chains and $0 on Base Sepolia testnet.
 */
export function contractsSettingsFrom(e: Record<string, string | undefined>) {
  const whole = (name: string, def: number) => {
    const raw = e[name]
    if (raw === undefined || raw === '') return def
    if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number`)
    return Number(raw)
  }
  const splitPriceCents = whole('CONTRACT_SPLIT_PRICE_CENTS', 900)
  const deployerKey = validDeployKey(e.CONTRACTS_DEPLOYER_KEY || e.BEAT_MINTER_KEY, e.CONTRACTS_DEPLOYER_KEY ? 'CONTRACTS_DEPLOYER_KEY' : 'BEAT_MINTER_KEY')
  const polygonRpc = e.CONTRACTS_RPC_POLYGON || e.POLYGON_RPC_URL || e.BEAT_RPC_POLYGON || 'https://polygon-bor-rpc.publicnode.com'
  const baseRpc = e.CONTRACTS_RPC_BASE || e.BASE_RPC_URL || 'https://mainnet.base.org'
  const baseSepoliaRpc = e.CONTRACTS_RPC_BASE_SEPOLIA || e.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org'
  return {
    splitPriceCents,
    deployerKey,
    rpc: {
      polygon: polygonRpc,
      base: baseRpc,
      'base-sepolia': baseSepoliaRpc,
    },
  }
}

/** The first line of a RELEASE file (the deploy stamps the commit SHA there, since `railway up` from a checkout passes
 * no RAILWAY_GIT_COMMIT_SHA); null when it's missing or unreadable. */
export function readReleaseFile(path: string): string | null {
  try { return readFileSync(path, 'utf8').split('\n')[0].trim() || null } catch { return null }
}

/** The build SHA a release is known by: VIRVI_RELEASE, else RAILWAY_GIT_COMMIT_SHA or SOURCE_COMMIT, else the stamped
 * RELEASE file, cut to 12; else 'dev'. */
export function releaseFrom(e: Record<string, string | undefined>, stamped: string | null = null): string {
  const raw = (e.VIRVI_RELEASE || e.RAILWAY_GIT_COMMIT_SHA || e.SOURCE_COMMIT || stamped || '').trim()
  return /^[A-Za-z0-9._-]+$/.test(raw) ? raw.slice(0, 12) : 'dev'
}


/** "104,60; -9,-122" → ["104,60", "-9,-122"]: Genesis City parcels, anything malformed dropped. */
export function parcelList(raw: string | undefined | null): string[] {
  return (raw ?? '').split(/[;\s]+/).map((p) => p.trim()).filter((p) => /^-?\d+,-?\d+$/.test(p))
}

export interface ProofConfig {
  rpId: string
  rpName: string
  expectedOrigins: string[]
  issuer: string
  maxIdentitiesPerUser: number
}

function originOf(raw: string | undefined): string | null {
  if (!raw?.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return u.origin
  } catch {
    return null
  }
}

function hostMatchesRpId(hostname: string, rpId: string): boolean {
  const h = hostname.toLowerCase()
  const r = rpId.toLowerCase()
  return h === r || h.endsWith(`.${r}`)
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')
}

/**
 * Virvi Proof WebAuthn Relying Party configuration (LIV-268).
 * Canonical production RP ID is `virvi.io` (configured via `PROOF_RP_ID`, defaulting to `WEB_APP_URL` / `PUBLIC_URL` host).
 */
export function proofConfigFrom(
  e: Record<string, string | undefined>,
  m: VirviMode,
  webAppUrl: string,
  publicUrl: string,
): ProofConfig {
  const webOrigin = originOf(webAppUrl) ?? 'http://localhost:3010'
  const pubOrigin = originOf(publicUrl) ?? webOrigin
  const derivedHost = new URL(webOrigin).hostname.toLowerCase()
  const defaultRpId =
    m === 'cloud' && derivedHost.startsWith('api.') && derivedHost.split('.').length >= 3
      ? derivedHost.slice(4)
      : derivedHost

  const rpId = (e.PROOF_RP_ID?.trim().toLowerCase() || defaultRpId).replace(/\.$/, '')
  const rpName = e.PROOF_RP_NAME?.trim() || 'Virvi Proof'
  const issuer = (e.PROOF_ISSUER?.trim() || webOrigin).replace(/\/+$/, '')

  const rawOrigins = e.PROOF_EXPECTED_ORIGINS
    ? e.PROOF_EXPECTED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : Array.from(new Set([webOrigin, pubOrigin]))

  const expectedOrigins: string[] = []
  for (const raw of rawOrigins) {
    const o = originOf(raw)
    if (!o) throw new Error(`PROOF_EXPECTED_ORIGINS contains invalid origin: ${raw}`)
    if (!expectedOrigins.includes(o)) expectedOrigins.push(o)
  }

  return {
    rpId,
    rpName,
    expectedOrigins,
    issuer,
    maxIdentitiesPerUser: positiveInt(e.PROOF_MAX_IDENTITIES_PER_USER, 5),
  }
}

/** Fail-closed WebAuthn Relying Party validation for cloud/scalable production deployments. */
export function assertProofConfig(opts: { mode: VirviMode; proof: ProofConfig }): void {
  const { rpId, expectedOrigins } = opts.proof
  if (!rpId || !/^[a-z0-9.-]+$/.test(rpId)) {
    throw new Error(`PROOF_RP_ID is invalid: ${rpId || '(empty)'}`)
  }
  if (expectedOrigins.length === 0) {
    throw new Error('PROOF_EXPECTED_ORIGINS must include at least one valid origin')
  }
  if (opts.mode === 'cloud' || opts.mode === 'scalable') {
    if (rpId === 'localhost' || isIpLiteral(rpId) || !rpId.includes('.')) {
      throw new Error(`PROOF_RP_ID must be a registered domain in ${opts.mode} mode (got ${rpId})`)
    }
    for (const origin of expectedOrigins) {
      const u = new URL(origin)
      if (u.protocol !== 'https:') {
        throw new Error(`PROOF_EXPECTED_ORIGINS must use https:// in ${opts.mode} mode (got ${origin})`)
      }
      if (!hostMatchesRpId(u.hostname, rpId)) {
        throw new Error(`PROOF_EXPECTED_ORIGINS entry ${origin} does not match PROOF_RP_ID ${rpId}`)
      }
    }
  } else {
    for (const origin of expectedOrigins) {
      const u = new URL(origin)
      if (!hostMatchesRpId(u.hostname, rpId)) {
        throw new Error(`PROOF_EXPECTED_ORIGINS entry ${origin} does not match PROOF_RP_ID ${rpId}`)
      }
    }
  }
}

export const config = {
  mode,

  // ── Server ──────────────────────────────────────────────────────────────
  port: parseInt(env('PORT') || '3010'),
  publicUrl: env('PUBLIC_URL') || 'http://localhost:3010',
  webAppUrl: env('WEB_APP_URL') || env('PUBLIC_URL') || 'http://localhost:3010',
  logLevel: env('LOG_LEVEL') || (env('NODE_ENV') === 'production' ? 'info' : 'debug'),

  // ── Android app links (/.well-known/assetlinks.json) ─────────────────────
  androidAppPackage: env('ANDROID_APP_PACKAGE') || 'io.virvi.ar',
  // Release-key SHA-256 fingerprints, comma-separated; empty until the app is signed
  androidCertSha256: normalizeCertFingerprints(env('ANDROID_CERT_SHA256') || ''),

  // ── Apple universal links (/.well-known/apple-app-site-association) ───────
  // App IDs (TeamID.bundleId), comma-separated; empty claims nothing
  appleAppIds: (env('APPLE_APP_IDS') ?? 'P22YGT64VU.io.virvi.app,P22YGT64VU.io.virvi.ar').split(',').map((s) => s.trim()).filter(Boolean),

  // ── Virvi Spaces reports ───────────────────────────────────────────────────
  // Where a visitor's "Report this space" is emailed (best-effort; reports are always stored and shown on /admin)
  // Where AR space reports go: support@virvi.io on Virvi's own servers only, so a self-hosted install's reports never
  // come to Virvi. Unset elsewhere: reports are kept but not emailed
  arReportsEmail: env('AR_REPORTS_EMAIL') || (mode === 'cloud' ? 'support@virvi.io' : ''),

  // ── Database ────────────────────────────────────────────────────────────
  databaseUrl: env('DATABASE_URL')!,
  dbPoolMax: parseInt(env('DB_POOL_MAX') || (mode === 'single' ? '10' : '20')),

  // ── Auth ─────────────────────────────────────────────────────────────────
  jwtSecret: env('JWT_SECRET') || 'dev-secret-change-me',
  jwtAccessExpiry: env('JWT_ACCESS_EXPIRY') || '15m',
  jwtRefreshExpiry: env('JWT_REFRESH_EXPIRY') || '7d',
  // Signed-out Design Studio trials (see auth/trial.ts)
  trialsEnabled: trialsEnabledFrom(env('TRIALS_ENABLED'), mode),
  turnstileSecretKey: env('TURNSTILE_SECRET_KEY') || '',
  trialPrompts: intEnv('TRIAL_PROMPTS', 3),
  trialCostCeilingUsd: numEnv('TRIAL_COST_CEILING_USD', 3),
  trialDesigns: intEnv('TRIAL_DESIGNS', 2),
  trialUploadBytes: intEnv('TRIAL_UPLOAD_BYTES', 26214400),
  // Scene imports a trial may start, ever (failed ones included), and the largest zip it may upload
  trialImports: intEnv('TRIAL_IMPORTS', 2),
  trialImportMaxBytes: intEnv('TRIAL_IMPORT_MAX_BYTES', 26214400),
  // Room scans a trial may hold at once (deleting one makes room)
  trialRoomScans: intEnv('TRIAL_ROOM_SCANS', 5),
  trialPerIpDay: intEnv('TRIAL_PER_IP_DAY', 3),
  trialPerDeviceDay: intEnv('TRIAL_PER_DEVICE_DAY', 3),
  trialDailyBudgetUsd: numEnv('TRIAL_DAILY_BUDGET_USD', 50),
  trialIdleDays: intEnv('TRIAL_IDLE_DAYS', 14),
  // The oldest Decentraland HUD edit protocol (x-virvi-hud-protocol) allowed to write; older HUDs get 426 redeploy_required.
  // 0 lets every HUD edit, including those deployed before the header. Raise it when a release breaks old HUDs' edits.
  minDclHudProtocol: parseInt(env('MIN_DCL_HUD_PROTOCOL') || '0'),
  // Accept unverified DCL platform logins (local preview only — never in production)
  allowUnverifiedPlatformAuth: env('ALLOW_UNVERIFIED_PLATFORM_AUTH') === 'true',

  // Let platform hooks call back to private/loopback addresses (local development and tests only)
  allowPrivateCallbackUrls: env('ALLOW_PRIVATE_CALLBACK_URLS') === 'true',

  // ── Google OAuth ──────────────────────────────────────────────────────────
  googleClientId: env('GOOGLE_CLIENT_ID'),
  googleClientSecret: env('GOOGLE_CLIENT_SECRET'),
  oauthCallbackUrl: env('OAUTH_CALLBACK_URL') || env('PUBLIC_URL') || 'http://localhost:3010',

  // ── Sign in with Apple (all four enable it; the private key is the .p8 PEM, `\n` escapes allowed) ──
  appleSigninServiceId: env('APPLE_SIGNIN_SERVICE_ID'),
  appleSigninTeamId: env('APPLE_SIGNIN_TEAM_ID'),
  appleSigninKeyId: env('APPLE_SIGNIN_KEY_ID'),
  appleSigninPrivateKey: env('APPLE_SIGNIN_PRIVATE_KEY'),

  // ── Discord OAuth ────────────────────────────────────────────────────────
  discordClientId: env('DISCORD_CLIENT_ID'),
  discordClientSecret: env('DISCORD_CLIENT_SECRET'),

  // ── Colyseus Presence ───────────────────────────────────────────────────
  // single: in-memory (no Redis needed)
  // scalable/cloud: Redis required for cross-server room routing
  useRedisPresence: env('REDIS_URL')
    ? true
    : mode !== 'single',
  redisUrl: env('REDIS_URL'),
  // The address clients use to reach THIS server's rooms, when several servers share one domain (LIV-156): Colyseus
  // hands it out with each seat, so a client joins the server holding its room instead of whichever one the load
  // balancer picks. Unset with one server.
  colyseusPublicAddress: colyseusPublicAddress(env('COLYSEUS_PUBLIC_ADDRESS'), env('ROOM_SERVER_PATH'), env('PUBLIC_URL')),

  // ── Billing & Feature Gating ────────────────────────────────────────────
  billingEnabled: env('STRIPE_SECRET_KEY')
    ? true
    : mode === 'cloud',
  stripeSecretKey: env('STRIPE_SECRET_KEY'),
  stripeWebhookSecret: env('STRIPE_WEBHOOK_SECRET'),

  // All features unlocked when billing is disabled (self-hosted gets everything)
  allFeaturesUnlocked: !env('STRIPE_SECRET_KEY') && mode !== 'cloud',

  // ── Storage ─────────────────────────────────────────────────────────────
  storageProvider: resolveStorageProvider(), // throws at boot on an unknown STORAGE_PROVIDER
  cdnUrl: env('CDN_URL') || null,

  // Decentraland wallet Virvi deploys Worlds scenes with ("Let Virvi deploy for me"). Env only:
  // never logged, never returned.
  virviDclDeployKey: validDeployKey(env('VIRVI_DCL_DEPLOY_KEY')),
  // A separate wallet for Genesis City parcels, which owners make an update operator on-chain. Unset hides that
  // option (browser signing still works). Env only: never logged, never returned.
  virviDclParcelDeployKey: validDeployKey(env('VIRVI_DCL_PARCEL_DEPLOY_KEY'), 'VIRVI_DCL_PARCEL_DEPLOY_KEY'),

  // S3 / R2
  s3Bucket: env('S3_BUCKET'),
  s3Region: env('S3_REGION'),
  s3Endpoint: env('S3_ENDPOINT'), // For R2 or MinIO

  // Local filesystem
  localStoragePath: env('LOCAL_STORAGE_PATH') || './uploads',
  // Private local objects (single mode scene imports). Never under localStoragePath: that folder is served at /uploads/
  privateStoragePath: env('PRIVATE_STORAGE_PATH') || resolve(env('LOCAL_STORAGE_PATH') || './uploads', '..', 'private'),

  // ── Streaming ───────────────────────────────────────────────────────────
  streamingEnabled: env('ENABLE_STREAMING') === 'true' || mode === 'cloud',

  // ── Hosted Hyperfy worlds (Fly) ─────────────────────────────────────────
  // Offered only when the provider is `fly` and every value below is set (see hyperfyHosting()).
  hyperfyInfraProvider: env('HYPERFY_INFRA_PROVIDER'),
  flyApiToken: env('FLY_API_TOKEN'), // scoped to the worlds org only
  flyWorldsOrg: env('FLY_WORLDS_ORG'),
  hyperfyImage: env('HYPERFY_IMAGE'), // registry.fly.io/vlm-hyperfy-image:<git-sha>
  // How world roles/schemas are created and dropped: `fly-job` (default on fly; in a one-shot machine of
  // HYPERFY_DB_JOB_APP, inside Fly's private network, with the admin URL as that app's secret DB_ADMIN_URL) or `direct`
  // (from this server, with HYPERFY_WORLDS_DATABASE_URL). Resolved by worldsDbMode().
  hyperfyWorldsDatabaseUrl: env('HYPERFY_WORLDS_DATABASE_URL'), // admin URL, direct mode only
  hyperfyWorldsDbMode: env('HYPERFY_WORLDS_DB_MODE'),
  hyperfyDbJobApp: env('HYPERFY_DB_JOB_APP') ?? 'vlm-worlds-db-jobs',
  hyperfyWorldsDbUrlTemplate: env('HYPERFY_WORLDS_DB_URL_TEMPLATE'), // what worlds connect with; {user} and {password}
  hyperfyAssetsS3Uri: env('HYPERFY_ASSETS_S3_URI'), // s3://<key>:<secret>@<account>.r2.cloudflarestorage.com/<bucket>
  hyperfyAssetsBaseUrl: env('HYPERFY_ASSETS_BASE_URL'), // the bucket's CDN origin
  hyperfyRouterDomain: env('HYPERFY_ROUTER_DOMAIN'), // worlds.virvi.io
  hyperfySecretKey: env('HYPERFY_SECRET_KEY'), // 32-byte hex, encrypts admin codes

  // ── Design Studio (cloud only; see src/studio/README.md) ───────────────
  studioWorkerImage: env('STUDIO_WORKER_IMAGE'), // registry.fly.io/vlm-studio-worker:<git-sha>
  studioS3Uri: env('STUDIO_S3_URI'), // private bucket, s3://<key>:<secret>@<account>.r2.cloudflarestorage.com/<bucket>, or file://<dir>
  // Scene imports (uploaded sources, built output, logs): private bucket, s3://<key>:<secret>@<account>.r2.cloudflarestorage.com/<bucket>, or file://<dir>
  // Outside cloud mode it falls back to <LOCAL_STORAGE_PATH>/private (storage/private-store.ts)
  sceneImportS3Uri: env('SCENE_IMPORT_S3_URI'),
  // Where uploaded scenes are built (apps/scene-builder/README.md): `fly` (a one-shot machine per build in
  // SCENE_BUILD_FLY_APP, from SCENE_BUILD_IMAGE), `local` (build.mjs on this server, unisolated: development only, refused
  // in cloud mode) or `off` (imports are refused). Default: `fly` in cloud mode, else `off`.
  sceneBuildRunner: sceneBuildRunnerFrom(env('SCENE_BUILD_RUNNER'), mode),
  sceneBuildImage: env('SCENE_BUILD_IMAGE'), // registry.fly.io/virvi-scene-builds:<git-sha>
  sceneBuildFlyApp: env('SCENE_BUILD_FLY_APP') || 'virvi-scene-builds',
  sceneBuildFlyToken: env('SCENE_BUILD_FLY_TOKEN'), // scoped to the build app only
  studioFlyApp: env('STUDIO_FLY_APP') || 'vlm-studio-worker',
  // `external`: Virvi never creates or starts worker machines; a worker is run by hand (local development)
  studioMachines: (['external', 'docker'].includes(env('STUDIO_MACHINES') ?? '') ? env('STUDIO_MACHINES') : 'fly') as 'fly' | 'external' | 'docker',
  // LIV-157: workers as Docker containers on this machine (STUDIO_MACHINES=docker, self-hosted): the Docker socket, the
  // network they join (so they reach this server), how many run at once, and the address they call the server on
  studioDockerSocket: env('STUDIO_DOCKER_SOCKET') || '/var/run/docker.sock',
  studioDockerNetwork: env('STUDIO_DOCKER_NETWORK') || null,
  studioDockerMax: positiveInt(env('STUDIO_DOCKER_MAX'), 2),
  studioWorkerApiUrl: env('STUDIO_WORKER_API_URL') || null,
  // LIV-157: a self-hosted Studio's prompts per account per UTC day, and an optional daily cost ceiling in USD (unset: none)
  studioSelfHostedPromptsPerDay: positiveInt(env('STUDIO_PROMPTS_PER_DAY'), 50, true),
  studioSelfHostedDailyCostUsd: env('STUDIO_DAILY_COST_USD') ? Number(env('STUDIO_DAILY_COST_USD')) : null,
  studioClaudeModel: env('STUDIO_CLAUDE_MODEL') || 'claude-opus-5-5',
  studioCodexModel: env('STUDIO_CODEX_MODEL') || 'gpt-6.1-sol',
  studioGrokModel: env('STUDIO_GROK_MODEL') || 'grok-4.7',
  // Drafting agent lessons from a batch of 👎s on the Studio admin page (LIV-142, src/studio/lesson-drafts.ts). Unset,
  // there is no Draft button and admins write lessons by hand. The workers' keys stay behind their key proxy
  anthropicApiKey: env('ANTHROPIC_API_KEY') || null,
  // Virvi Assistant (LIV-155): who gets it, its model, tools switched off, per-message and per-minute limits, and the monthly model-cost budget for admins (USD)
  assistantEnabled: assistantEnabledFrom(env('ASSISTANT_ENABLED')),
  assistantAudience: assistantAudienceFrom(env('ASSISTANT_AUDIENCE')),
  assistantModel: env('ASSISTANT_MODEL') || 'claude-sonnet-5-5',
  assistantDisabledTools: (env('ASSISTANT_DISABLED_TOOLS') ?? '').split(',').map((t) => t.trim()).filter(Boolean),
  assistantToolCallsPerMessage: positiveInt(env('ASSISTANT_TOOL_CALLS_PER_MESSAGE'), 12),
  assistantMessagesPerMinute: positiveInt(env('ASSISTANT_MESSAGES_PER_MINUTE'), 10),
  assistantAdminBudgetUsd: numEnv('ASSISTANT_ADMIN_BUDGET_USD', 20),
  studioLessonModel: env('STUDIO_LESSON_MODEL') || 'claude-sonnet-5-5',
  // "Improve my prompt" on a design's message box (src/studio/prompt-help.ts): its model, and how many a day per account
  studioPromptHelpModel: env('STUDIO_PROMPT_HELP_MODEL') || 'claude-haiku-5-5',
  studioPromptHelpPerDay: positiveInt(env('STUDIO_PROMPT_HELP_PER_DAY'), 30, true),
  // Most people on one design (members plus pending invites), owner not counted (LIV-159)
  studioMaxMembers: positiveInt(env('STUDIO_MAX_MEMBERS'), 50),
  studioPrices: studioPricesFrom(process.env),
  studioMana: manaSettingsFrom(process.env),
  // BEAT attendance tokens (LIV-11): dark unless BEAT_ENABLED=true
  beats: beatSettingsFrom(process.env),
  // Revenue-sharing split contracts (LIV-164): 0xSplits v2.2 PushSplit on Polygon, Base & Base Sepolia
  contracts: contractsSettingsFrom(process.env),
  // App Attest for the Virvi app's BEAT claims: only the genuine app on a real iPhone can track or claim
  appAttest: appAttestFrom(process.env),
  // Automatic wearable giveaways (LIV-194): dark unless GIVEAWAY_WALLET_SECRET is set
  giveaways: giveawaysFrom(process.env),
  // Virvi Proof Welcome Drop (LIV-294): dark unless PROOF_DROP_ENABLED=true, PROOF_DROP_ADDRESS & PROOF_DROP_SIGNER_KEY are set
  proofDrop: proofDropFrom(process.env),
  // The studio scene's parcels: each copy of the scene's base parcel, "x,y", separated by ";" or spaces
  // (for example "104,60; -9,-122"). Only these get the studio pass.
  studioSceneParcels: parcelList(env('STUDIO_SCENE_PARCEL')),
  // Development only: a cloud-mode server on your machine gives the studio pass to a Decentraland local preview
  // (realm localhost or 127.0.0.1) on STUDIO_SCENE_PARCEL. Never set in production, and ignored outside single/dev mode.
  studioLocalPreview: env('STUDIO_LOCAL_PREVIEW') === 'true' && mode === 'single' && process.env.NODE_ENV !== 'production',
  studioCheckoutLinkMs: 600000, // a one-time checkout link expires after 10 minutes
  // Turn-downs: who hears about an account that keeps sending off-topic work, after how many in how long, and how many
  // mistake refunds per piece are instant before the rest wait for review (src/studio/scope.ts)
  studioFlag: {
    email: env('STUDIO_FLAG_EMAIL') || null,
    threshold: positiveInt(env('STUDIO_FLAG_THRESHOLD'), 3),
    windowHours: positiveInt(env('STUDIO_FLAG_WINDOW_HOURS'), 24),
    instantReports: positiveInt(env('STUDIO_INSTANT_REPORTS'), 2, true),
  },
  studioEnabled: studioOn(mode, env('STUDIO_WORKER_IMAGE'), env('STUDIO_S3_URI'), env('STUDIO_MACHINES')),
  studioFree: studioFreeFor(mode, env('STUDIO_MACHINES')),

  // ── Metrics ─────────────────────────────────────────────────────────────
  metricsEnabled: env('ENABLE_METRICS') === 'true' || mode !== 'single',
  // The token a scraper sends to read /metrics (Authorization: Bearer). Unset: /metrics isn't served. A secret
  metricsToken: env('METRICS_TOKEN')?.trim() || undefined,

  // ── Auto-Promote First User ─────────────────────────────────────────────
  // In single/scalable mode, the first signup automatically becomes admin
  autoPromoteFirstUser: mode !== 'cloud',

  // ── Rate Limiting ──────────────────────────────────────────────────────
  rateLimitMax: parseInt(env('RATE_LIMIT_MAX') || '300'),
  uploadRateLimitMax: ((n) => (Number.isFinite(n) && n > 0 ? n : 300))(parseInt(env('UPLOAD_RATE_LIMIT_MAX') || '')),
  // Reverse-proxy hops to trust for the client's IP: how many proxies sit in front of the server (Railway is 2). Too
  // many lets a client choose its own IP for per-IP rate limits; 0 when nothing is in front
  trustProxyHops: ((n) => (Number.isNaN(n) || n < 0 ? 1 : n))(parseInt(env('TRUST_PROXY_HOPS') || '1')),

  // ── Email ──────────────────────────────────────────────────────────────
  smtpHost: env('SMTP_HOST'),
  smtpPort: parseInt(env('SMTP_PORT') || '587'),
  smtpUser: env('SMTP_USER'),
  smtpPass: env('SMTP_PASS'),
  emailFrom: env('EMAIL_FROM') || 'noreply@virvi.io',

  // ── Support alerts ─────────────────────────────────────────────────────
  // A Discord webhook that hears of each Design Studio help request (studio/help.ts). Unset: no Discord post; the
  // admin bell and the admin queue still get it. A secret: never logged or sent anywhere else.
  studioHelpDiscordWebhookUrl: env('STUDIO_HELP_DISCORD_WEBHOOK_URL'),

  // ── Limits ──────────────────────────────────────────────────────────────
  maxRoomsPerServer: parseInt(env('MAX_ROOMS') || (mode === 'single' ? '50' : '500')),
  maxUploadSize: parseInt(env('MAX_UPLOAD_MB') || '100') * 1024 * 1024,
  // Community stream fallbacks on screens (LIV-163): how long a community stream must be live before a screen switches
  // up to it, and how long a screen keeps a stream that dropped in case it comes back. Seconds.
  communityStreamUpS: intEnv('COMMUNITY_STREAM_UP_S', 30),
  communityStreamHoldS: intEnv('COMMUNITY_STREAM_HOLD_S', 15),

  // How often the venue booking lifecycle sweep runs (0 disables, used in tests)
  lifecycleSweepMs: parseInt(env('LIFECYCLE_SWEEP_MS') || '5000'),
  dclRedeploySweepMs: parseInt(env('DCL_REDEPLOY_SWEEP_MS') || '30000'),
  // LIV-135: checks whether Decentraland built a map snapshot (Initial Scene State) for each new deploy (0 disables)
  dclMapSweepMs: parseInt(env('DCL_MAP_SWEEP_MS') || '60000'),
  dclMapManifestUrl: (env('DCL_MAP_MANIFEST_URL') || 'https://abgen-cdn.decentraland.org/LOD/lods-unity/manifests').replace(/\/+$/, ''),
  // Assistant shows: how often a show waiting on a published wearable looks for one on Decentraland (0 disables)
  showWearableSweepMs: intEnv('SHOW_WEARABLE_SWEEP_MS', 600_000),
  dclMarketplaceApiUrl: (env('DCL_MARKETPLACE_API_URL') || 'https://marketplace-api.decentraland.org').replace(/\/+$/, ''),

  // Analytics background jobs (session close, rollups, retention); disabled in tests
  analyticsJobsEnabled: env('ANALYTICS_JOBS') !== 'false',

  // ── Decentraland directory (analytics scene validation & claims) ───────
  catalystUrl: env('DCL_CATALYST_URL') || 'https://peer.decentraland.org',
  dclLandSubgraphUrl: env('DCL_LAND_SUBGRAPH_URL') || 'https://subgraph.decentraland.org/land-manager',
  worldsUrl: env('DCL_WORLDS_URL') || 'https://worlds-content-server.decentraland.org',

  // ── Error reporting (LIV-66, src/errors/) ─────────────────────────────
  // The build this server runs (the Errors page's "since deploy"): VIRVI_RELEASE, else Railway's commit SHA, else 'dev'
  release: releaseFrom(process.env, readReleaseFile(resolve(process.cwd(), 'RELEASE')) ?? readReleaseFile(resolve(process.cwd(), '../../RELEASE'))),
  // ERROR_REPORTING=false stops recording (the ingest endpoint still answers 202 and drops what it gets)
  errorReportingEnabled: env('ERROR_REPORTING') !== 'false',
  // How often buffered error events are written (0 disables the flusher; tests flush by hand)
  errorFlushMs: intEnv('ERROR_FLUSH_MS', 2000),
  // Retention purge and Linear filing passes; disabled in tests
  errorJobsEnabled: env('ERROR_JOBS') !== 'false',
  // The status page's once-a-minute checks (LIV-40); disabled in tests
  statusChecksEnabled: env('STATUS_CHECKS') !== 'false',
  // Telling scene owners in the bell when their scene's HUD is behind (LIV-30); disabled in tests
  hudNoticesEnabled: env('HUD_NOTICES') !== 'false',
  // Operator continuity check-in ("dead man's switch") background sweep; disabled in tests
  continuityWatchdogEnabled: env('CONTINUITY_WATCHDOG') !== 'false',
  // Optional Discord webhook for dead man's switch alerts and recovery notices (never logged, never returned)
  continuityDiscordWebhookUrl: env('DISCORD_CONTINUITY_WEBHOOK') || null,
  continuityRepoUrl: env('CONTINUITY_REPO_URL') || 'https://github.com/virvi-xr/virvi',
  /** LIV-39: the webhook retry and event-start sweep (WEBHOOKS=false turns it off; tests run deliveries directly). */
  webhooksEnabled: env('WEBHOOKS') !== 'false',
  // Filing to Linear is off until both are set. Env only: never logged, never returned
  linearApiKey: env('LINEAR_API_KEY') || null,
  linearTeamId: env('LINEAR_TEAM_ID') || null,
  // Optional: the team's Triage state, labels (comma-separated, e.g. the Bug label) and the Bug template for new issues
  linearTriageStateId: env('LINEAR_TRIAGE_STATE_ID') || null,
  linearLabelIds: (env('LINEAR_LABEL_IDS') || '').split(',').map((s) => s.trim()).filter(Boolean),
  linearTemplateId: env('LINEAR_TEMPLATE_ID') || null,
  // Filing thresholds; each can be changed on the Errors page (stored in error_settings)
  errorThresholds: {
    newMinUsers: 2, // a new signature in a release hitting this many users
    severeMinUsers: 3, // a 5xx or crash hitting this many users in an hour (for browser errors: users or addresses)...
    severeMinCount: 10, // ...or a server-side one happening this many times in an hour (browser counts never count)
    spikeFactor: 3, // this many times its usual rate for that hour of the week
    spikeMinBaseline: 1, // "usual" is never taken as less than this many an hour
    spikeMinCount: 5, // and a spike needs at least this many in the hour
    spikeHistoryWeeks: 4, // how many past weeks make "usual"
    quietDays: 7, // no events this long after being marked fixed: noted as quiet
    maxIssuesPerPass: 5, // the most issues one filing pass makes (the rest wait for the next pass, or the page)
    maxIssuesPerDay: 20, // and the most in a day
    filing: true, // file at all (when Linear is set up)
  },

  // ── Dashboard ───────────────────────────────────────────────────────────
  dashboardDir: env('DASHBOARD_DIR') || './dashboard',
  /** The built docs site (apps/docs, Starlight with base /docs), served at /docs. Missing → no docs routes. */
  docsDir: env('DOCS_DIR') || './apps/docs/dist',

  // ── Virvi Proof (LIV-268) ───────────────────────────────────────────────
  proof: proofConfigFrom(
    process.env,
    mode,
    env('WEB_APP_URL') || env('PUBLIC_URL') || 'http://localhost:3010',
    env('PUBLIC_URL') || 'http://localhost:3010',
  ),
} as const
