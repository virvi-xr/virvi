import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { getAddress, verifyTypedData, Wallet } from 'ethers'
import { db } from '../src/db/connection.js'
import {
  identities,
  identityBindings,
  notifications,
  proofWelcomeDropEntries,
  proofWelcomeDropIdentifiers,
} from '../src/db/schema.js'
import { proofDropFrom, type ProofDropConfig } from '../src/config.js'
import {
  analyzeAccountBindings,
  clearWelcomeDropIdentifierCaches,
  discordSnowflakeCreatedAt,
  parseIcannRegistrableDomain,
  type IdentifiersExternalIo,
} from '../src/proof/welcome-drop/identifiers.js'
import {
  checkOlderWalletEligibility,
  clearOlderWalletCaches,
  DCL_NAME_CONTRACT_ETHEREUM,
  type OlderWalletExternalIo,
} from '../src/proof/welcome-drop/older-wallet.js'
import {
  deriveWelcomeDropAccountRef,
  signWelcomeDropClaim,
  WELCOME_DROP_EIP712_NAME,
  WELCOME_DROP_EIP712_TYPES,
  WELCOME_DROP_EIP712_VERSION,
  WelcomeDropRpcError,
  type WelcomeDropChainClient,
  type WelcomeDropContractState,
} from '../src/proof/welcome-drop/chain.js'
import {
  blockAdminWelcomeDropEntry,
  clearWelcomeDropStateCache,
  evaluateAccountForWelcomeDrop,
  getUserWelcomeDropStatus,
  listAdminWelcomeDrop,
} from '../src/proof/welcome-drop/service.js'
import { runProofWelcomeDropPass } from '../src/proof/welcome-drop/job.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const SIGNER_KEY = '0x' + '11'.repeat(32)
const GAS_KEY = '0x' + '22'.repeat(32)
const CONTRACT_ADDR = getAddress('0x000000000000000000000000000000000000dEaD')
const WALLET_A = getAddress('0x1000000000000000000000000000000000000001')
const WALLET_A2 = getAddress('0x1000000000000000000000000000000000000002')
const WALLET_B = getAddress('0x2000000000000000000000000000000000000001')
const WALLET_C = getAddress('0x3000000000000000000000000000000000000001')

const NOW = new Date('2026-12-09T00:00:00.000Z')
const OLD_TS_SEC = String(Math.floor((NOW.getTime() - 120 * 86_400_000) / 1000))
const NEW_TS_SEC = String(Math.floor((NOW.getTime() - 10 * 86_400_000) / 1000))

function discordSnowflakeForDate(d: Date): string {
  const discordEpoch = 1420070400000n
  const delta = BigInt(d.getTime()) - discordEpoch
  return String((delta << 22n) + 42n)
}

function makeCfg(overrides: Partial<ProofDropConfig> = {}): ProofDropConfig {
  return {
    enabled: true,
    enabledFlag: true,
    chain: 'polygon',
    contractAddress: CONTRACT_ADDR,
    signerKey: SIGNER_KEY,
    accountRefSecret: null,
    excludeUserIds: [],
    etherscanApiKey: 'test-etherscan-key',
    amountMana: 100,
    maxClaims: 50,
    jobEveryMs: 60_000,
    rpc: {
      polygon: 'https://polygon-bor-rpc.publicnode.com',
      'polygon-amoy': 'https://polygon-amoy-bor-rpc.publicnode.com',
    },
    ...overrides,
  }
}

function makeFakeChainClient(overrides: Partial<WelcomeDropChainClient> = {}): WelcomeDropChainClient {
  const defaultState: WelcomeDropContractState = {
    claimsPaid: 0,
    claimsLeft: 50,
    maxClaims: 50,
    amountPerClaimWei: 100n * 10n ** 18n,
    paused: false,
    signer: new Wallet(SIGNER_KEY).address,
  }
  return {
    chain: 'polygon',
    readContractState: async () => defaultState,
    hasClaimed: async () => ({ walletClaimed: false, accountClaimed: false }),
    balanceWei: async () => 10n * 10n ** 18n,
    nonce: async () => 7,
    latestBlock: async () => 1000,
    signClaimTx: async () => ({
      raw: '0x02f8rawtx',
      hash: '0x' + 'aa'.repeat(32),
      gasLimit: 120_000n,
      fees: { maxFeePerGas: 60_000_000_000n, maxPriorityFeePerGas: 30_000_000_000n },
    }),
    broadcast: async () => undefined,
    receipt: async () => null,
    ...overrides,
  }
}

async function seedIdentityWithBindings(
  userId: string,
  handle: string,
  bindings: Array<{
    kind: 'ethereum' | 'dns' | 'website' | 'github' | 'discord' | 'x'
    externalId: string
    displayLabel?: string
    status?: 'active' | 'revoked' | 'compromised' | 'disputed'
    verifiedAt?: Date
  }>,
) {
  const [identity] = await db
    .insert(identities)
    .values({
      urn: `urn:virvi:id:${handle}-${Math.random().toString(16).slice(2, 10)}`,
      ownerUserId: userId,
      handle,
      displayName: handle,
      genesisFingerprint: 'a'.repeat(96),
      genesisSequence: 0,
    })
    .returning()

  const methodMap = {
    ethereum: 'siwe_eip4361',
    dns: 'dns_txt',
    website: 'well_known_json',
    github: 'github_gist',
    discord: 'discord_oauth',
    x: 'x_post',
  } as const

  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i]
    await db.insert(identityBindings).values({
      identityId: identity.id,
      kind: b.kind,
      externalId: b.externalId,
      displayLabel: b.displayLabel ?? b.externalId,
      status: b.status ?? 'active',
      verificationMethod: methodMap[b.kind],
      verifiedAt: b.verifiedAt ?? new Date(NOW.getTime() - (10 - i) * 60_000),
    })
  }
  return identity
}

describe('Virvi Proof Welcome Drop (LIV-294)', () => {
  beforeEach(async () => {
    await resetDb()
    clearWelcomeDropIdentifierCaches()
    clearOlderWalletCaches()
    clearWelcomeDropStateCache()
  })

  describe('config: proofDropFrom', () => {
    it('stays off until PROOF_DROP_ENABLED=true, PROOF_DROP_ADDRESS, and PROOF_DROP_SIGNER_KEY are all set', () => {
      expect(proofDropFrom({}).enabled).toBe(false)
      expect(proofDropFrom({ PROOF_DROP_ENABLED: 'true', PROOF_DROP_ADDRESS: CONTRACT_ADDR }).enabled).toBe(false)
      expect(proofDropFrom({ PROOF_DROP_ENABLED: 'true', PROOF_DROP_SIGNER_KEY: SIGNER_KEY }).enabled).toBe(false)
      expect(proofDropFrom({ PROOF_DROP_ENABLED: 'false', PROOF_DROP_ADDRESS: CONTRACT_ADDR, PROOF_DROP_SIGNER_KEY: SIGNER_KEY }).enabled).toBe(false)

      const on = proofDropFrom({
        PROOF_DROP_ENABLED: 'true',
        PROOF_DROP_ADDRESS: CONTRACT_ADDR,
        PROOF_DROP_SIGNER_KEY: SIGNER_KEY,
        GIVEAWAY_GAS_KEY: GAS_KEY,
        PROOF_DROP_EXCLUDE: 'user-1, user-2',
      })
      expect(on.enabled).toBe(true)
      expect(on.chain).toBe('polygon')
      expect(on.amountMana).toBe(100)
      expect(on.maxClaims).toBe(50)
      expect(on.excludeUserIds).toEqual(['user-1', 'user-2'])
    })

    it('rejects PROOF_DROP_SIGNER_KEY matching GIVEAWAY_GAS_KEY and malformed values', () => {
      expect(() =>
        proofDropFrom({
          PROOF_DROP_SIGNER_KEY: SIGNER_KEY,
          GIVEAWAY_GAS_KEY: SIGNER_KEY,
        }),
      ).toThrow(/must not be the same key/i)

      expect(() => proofDropFrom({ PROOF_DROP_CHAIN: 'ethereum' })).toThrow(/PROOF_DROP_CHAIN/)
      expect(() => proofDropFrom({ PROOF_DROP_ADDRESS: 'not-an-address' })).toThrow(/PROOF_DROP_ADDRESS/)
      expect(() => proofDropFrom({ PROOF_DROP_ENABLED: 'yes' })).toThrow(/PROOF_DROP_ENABLED/)
    })
  })

  describe('identifiers, PSL domains, and Discord snowflakes', () => {
    it('normalizes ICANN PSL registrable domains and rejects PSL private free-hosting suffixes', () => {
      expect(parseIcannRegistrableDomain('a.example.com')).toBe('example.com')
      expect(parseIcannRegistrableDomain('b.example.com')).toBe('example.com')
      expect(parseIcannRegistrableDomain('deep.sub.example.co.uk')).toBe('example.co.uk')

      // PSL private suffixes must NEVER qualify
      expect(parseIcannRegistrableDomain('alice.github.io')).toBeNull()
      expect(parseIcannRegistrableDomain('demo.vercel.app')).toBeNull()
      expect(parseIcannRegistrableDomain('site.netlify.app')).toBeNull()
      expect(parseIcannRegistrableDomain('app.pages.dev')).toBeNull()
      expect(parseIcannRegistrableDomain('127.0.0.1')).toBeNull()
    })

    it('extracts Discord creation timestamps from snowflakes', () => {
      const oldDate = new Date('2022-06-15T12:00:00.000Z')
      const sf = discordSnowflakeForDate(oldDate)
      const parsed = discordSnowflakeCreatedAt(sf, NOW.getTime())
      expect(parsed).not.toBeNull()
      expect(Math.abs(parsed!.getTime() - oldDate.getTime())).toBeLessThan(2000)
      expect(discordSnowflakeCreatedAt('not-a-snowflake', NOW.getTime())).toBeNull()
    })

    it('rejects X as a qualifying second proof while still recording X in usedIdentifiers', async () => {
      const analysis = await analyzeAccountBindings(
        [
          {
            id: '1',
            identityId: 'id1',
            kind: 'ethereum',
            externalId: WALLET_A.toLowerCase(),
            displayLabel: WALLET_A,
            status: 'active',
            verifiedAt: new Date(NOW.getTime() - 10_000),
            createdAt: new Date(NOW.getTime() - 10_000),
          },
          {
            id: '2',
            identityId: 'id1',
            kind: 'x',
            externalId: 'alice_x',
            displayLabel: '@alice_x',
            status: 'active',
            verifiedAt: new Date(NOW.getTime() - 5_000),
            createdAt: new Date(NOW.getTime() - 5_000),
          },
        ],
        NOW,
      )
      expect(analysis.earliestWallet?.addressChecksum).toBe(WALLET_A)
      expect(analysis.qualifyingSecondProof).toBeNull()
      expect(analysis.usedIdentifiers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'ethereum', identifier: WALLET_A.toLowerCase() }),
          expect.objectContaining({ kind: 'x', identifier: 'alice_x' }),
        ]),
      )
    })
  })

  describe('older-wallet route (Etherscan V2)', () => {
    const emptyIo: OlderWalletExternalIo = {
      fetchNormalTxs: async () => ({ ok: true, items: [] }),
      fetchNftTxs: async () => ({ ok: true, items: [] }),
      isDclPolygonCollection: async () => ({ ok: true, isDclCollection: false }),
    }

    it('returns disabled when ETHERSCAN_API_KEY is unset', async () => {
      const res = await checkOlderWalletEligibility([WALLET_A.toLowerCase()], { apiKey: null, now: NOW, io: emptyIo })
      expect(res.status).toBe('disabled')
    })

    it('qualifies on outgoing tx >= 90d ago, but ignores incoming dust', async () => {
      const dustOnly = await checkOlderWalletEligibility([WALLET_A.toLowerCase()], {
        apiKey: 'k',
        now: NOW,
        io: {
          ...emptyIo,
          fetchNormalTxs: async (chainId) =>
            chainId === 1
              ? { ok: true, items: [{ from: WALLET_B.toLowerCase(), to: WALLET_A.toLowerCase(), timeStamp: OLD_TS_SEC, isError: '0' }] }
              : { ok: true, items: [] },
        },
      })
      expect(dustOnly.status).toBe('not_qualified')

      const outgoing = await checkOlderWalletEligibility([WALLET_A.toLowerCase()], {
        apiKey: 'k',
        now: NOW,
        io: {
          ...emptyIo,
          fetchNormalTxs: async (chainId) =>
            chainId === 137
              ? { ok: true, items: [{ from: WALLET_A.toLowerCase(), to: WALLET_B.toLowerCase(), timeStamp: OLD_TS_SEC, isError: '0' }] }
              : { ok: true, items: [] },
        },
      })
      expect(outgoing).toEqual({
        status: 'qualified',
        walletLower: WALLET_A.toLowerCase(),
        route: 'outgoing_tx_polygon',
      })
    })

    it('qualifies on still-held DCL NAME on Ethereum (>=90d) and rejects transferred-away NAME', async () => {
      const transferredAway = await checkOlderWalletEligibility([WALLET_A.toLowerCase()], {
        apiKey: 'k',
        now: NOW,
        io: {
          ...emptyIo,
          fetchNftTxs: async (chainId, _w, _k, contract) =>
            chainId === 1 && contract === DCL_NAME_CONTRACT_ETHEREUM
              ? {
                  ok: true,
                  items: [
                    { contractAddress: DCL_NAME_CONTRACT_ETHEREUM, tokenID: '42', from: WALLET_B.toLowerCase(), to: WALLET_A.toLowerCase(), timeStamp: OLD_TS_SEC },
                    { contractAddress: DCL_NAME_CONTRACT_ETHEREUM, tokenID: '42', from: WALLET_A.toLowerCase(), to: WALLET_C.toLowerCase(), timeStamp: NEW_TS_SEC },
                  ],
                }
              : { ok: true, items: [] },
        },
      })
      expect(transferredAway.status).toBe('not_qualified')

      const stillHeld = await checkOlderWalletEligibility([WALLET_A.toLowerCase()], {
        apiKey: 'k',
        now: NOW,
        io: {
          ...emptyIo,
          fetchNftTxs: async (chainId, _w, _k, contract) =>
            chainId === 1 && contract === DCL_NAME_CONTRACT_ETHEREUM
              ? {
                  ok: true,
                  items: [
                    { contractAddress: DCL_NAME_CONTRACT_ETHEREUM, tokenID: '42', from: WALLET_B.toLowerCase(), to: WALLET_A.toLowerCase(), timeStamp: OLD_TS_SEC },
                  ],
                }
              : { ok: true, items: [] },
        },
      })
      expect(stillHeld).toEqual({
        status: 'qualified',
        walletLower: WALLET_A.toLowerCase(),
        route: 'dcl_name_ethereum',
      })
    })

    it('qualifies on still-held DCL Polygon wearable/emote (>=90d) and returns retry on transient Etherscan error', async () => {
      const dclCollection = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      const wearableOk = await checkOlderWalletEligibility([WALLET_A.toLowerCase()], {
        apiKey: 'k',
        now: NOW,
        io: {
          ...emptyIo,
          fetchNftTxs: async (chainId) =>
            chainId === 137
              ? {
                  ok: true,
                  items: [{ contractAddress: dclCollection, tokenID: '7', from: WALLET_B.toLowerCase(), to: WALLET_A.toLowerCase(), timeStamp: OLD_TS_SEC }],
                }
              : { ok: true, items: [] },
          isDclPolygonCollection: async (c) => ({ ok: true, isDclCollection: c === dclCollection }),
        },
      })
      expect(wearableOk).toEqual({
        status: 'qualified',
        walletLower: WALLET_A.toLowerCase(),
        route: 'dcl_wearable_polygon',
      })

      const transientErr = await checkOlderWalletEligibility([WALLET_A.toLowerCase()], {
        apiKey: 'k',
        now: NOW,
        io: {
          ...emptyIo,
          fetchNormalTxs: async () => ({ ok: false, retryable: true, reason: 'etherscan_http_429' }),
        },
      })
      expect(transientErr).toEqual({ status: 'retry', reason: 'etherscan_http_429' })
    })
  })

  describe('EIP-712 claim signing', () => {
    it('produces a valid EIP-712 signature matching VirviProofWelcomeDrop.sol domain and types', async () => {
      const accountRef = deriveWelcomeDropAccountRef({
        userId: '11111111-1111-4111-8111-111111111111',
        chain: 'polygon',
        contractAddress: CONTRACT_ADDR,
        secret: SIGNER_KEY,
      })
      expect(accountRef).toMatch(/^0x[0-9a-f]{64}$/)

      const deadline = Math.floor(NOW.getTime() / 1000) + 3600
      const sig = await signWelcomeDropClaim({
        signerKey: SIGNER_KEY,
        chain: 'polygon',
        contractAddress: CONTRACT_ADDR,
        wallet: WALLET_A,
        accountRef,
        deadline,
      })

      const recovered = verifyTypedData(
        {
          name: WELCOME_DROP_EIP712_NAME,
          version: WELCOME_DROP_EIP712_VERSION,
          chainId: 137,
          verifyingContract: CONTRACT_ADDR,
        },
        WELCOME_DROP_EIP712_TYPES,
        { wallet: WALLET_A, accountRef, deadline: BigInt(deadline) },
        sig,
      )
      expect(getAddress(recovered)).toBe(new Wallet(SIGNER_KEY).address)
    })
  })

  describe('eligibility, identifier burn, slot races, and admin blocking', () => {
    const githubIo: IdentifiersExternalIo = {
      fetchGitHubUser: async (username) => {
        if (username === 'alice-old') {
          return { ok: true, numericId: '10001', login: 'alice-old', createdAt: new Date('2021-01-01T00:00:00Z') }
        }
        if (username === 'alice-renamed') {
          // Same numeric GitHub ID after rename!
          return { ok: true, numericId: '10001', login: 'alice-renamed', createdAt: new Date('2021-01-01T00:00:00Z') }
        }
        if (username === 'bob-new') {
          return { ok: true, numericId: '20002', login: 'bob-new', createdAt: new Date('2026-11-20T00:00:00Z') }
        }
        return { ok: false, retryable: false, reason: 'github_user_not_found' }
      },
    }

    it('qualifies earliest-verified wallet, burns all identifiers (including X & renamed GitHub ID), and blocks reuse', async () => {
      const cfg = makeCfg({ etherscanApiKey: null })
      const chainClient = makeFakeChainClient()

      const alice = await createUser({ email: 'alice@example.com' })
      await seedIdentityWithBindings(alice.id, 'alice', [
        { kind: 'ethereum', externalId: WALLET_A.toLowerCase(), displayLabel: WALLET_A, verifiedAt: new Date('2026-12-01T00:00:00Z') },
        { kind: 'ethereum', externalId: WALLET_A2.toLowerCase(), displayLabel: WALLET_A2, verifiedAt: new Date('2026-12-05T00:00:00Z') },
        { kind: 'github', externalId: 'alice-old', displayLabel: 'alice-old' },
        { kind: 'x', externalId: 'alice_x', displayLabel: '@alice_x' },
      ])

      const resA = await evaluateAccountForWelcomeDrop(alice.id, { cfg, now: () => NOW, identifiersIo: githubIo, chainClient })
      expect(resA.outcome).toBe('queued')
      if (resA.outcome !== 'queued') throw new Error('expected queued')
      // Paid to earliest-verified wallet (WALLET_A, not WALLET_A2)
      expect(resA.entry.walletAddress).toBe(WALLET_A.toLowerCase())
      expect(resA.entry.qualifyingKind).toBe('github')
      expect(resA.entry.qualifyingIdentifier).toBe('10001')

      // Second account tries to reuse renamed GitHub account (same numeric ID 10001) -> rejected!
      const bob = await createUser({ email: 'bob@example.com' })
      await seedIdentityWithBindings(bob.id, 'bob', [
        { kind: 'ethereum', externalId: WALLET_B.toLowerCase(), displayLabel: WALLET_B },
        { kind: 'github', externalId: 'alice-renamed', displayLabel: 'alice-renamed' },
      ])
      const resB = await evaluateAccountForWelcomeDrop(bob.id, { cfg, now: () => NOW, identifiersIo: githubIo, chainClient })
      expect(resB.outcome).toBe('identifier_already_used')

      // Third account has fresh wallet + fresh domain, BUT shares Alice's X handle -> rejected!
      const carol = await createUser({ email: 'carol@example.com' })
      await seedIdentityWithBindings(carol.id, 'carol', [
        { kind: 'ethereum', externalId: WALLET_C.toLowerCase(), displayLabel: WALLET_C },
        { kind: 'dns', externalId: 'carol.example.org', displayLabel: 'carol.example.org' },
        { kind: 'x', externalId: 'alice_x', displayLabel: '@alice_x' },
      ])
      const resC = await evaluateAccountForWelcomeDrop(carol.id, { cfg, now: () => NOW, identifiersIo: githubIo, chainClient })
      expect(resC.outcome).toBe('identifier_already_used')

      // Account with brand-new GitHub (<90d) -> missing_second_proof
      const dave = await createUser({ email: 'dave@example.com' })
      await seedIdentityWithBindings(dave.id, 'dave', [
        { kind: 'ethereum', externalId: '0x4000000000000000000000000000000000000001' },
        { kind: 'github', externalId: 'bob-new', displayLabel: 'bob-new' },
      ])
      const resD = await evaluateAccountForWelcomeDrop(dave.id, { cfg, now: () => NOW, identifiersIo: githubIo, chainClient })
      expect(resD.outcome).toBe('missing_second_proof')
    })

    it('excludes Virvi admins and PROOF_DROP_EXCLUDE users', async () => {
      const admin = await createUser({ email: 'admin@example.com', role: 'admin' })
      const excluded = await createUser({ email: 'excluded@example.com' })
      const cfg = makeCfg({ etherscanApiKey: null, excludeUserIds: [excluded.id] })
      const chainClient = makeFakeChainClient()

      await seedIdentityWithBindings(admin.id, 'admin-id', [
        { kind: 'ethereum', externalId: WALLET_A.toLowerCase() },
        { kind: 'dns', externalId: 'admin.example.com' },
      ])
      await seedIdentityWithBindings(excluded.id, 'excl-id', [
        { kind: 'ethereum', externalId: WALLET_B.toLowerCase() },
        { kind: 'dns', externalId: 'excl.example.com' },
      ])

      expect((await evaluateAccountForWelcomeDrop(admin.id, { cfg, now: () => NOW, chainClient })).outcome).toBe('excluded')
      expect((await evaluateAccountForWelcomeDrop(excluded.id, { cfg, now: () => NOW, chainClient })).outcome).toBe('excluded')
    })

    it('enforces maxClaims under concurrent race and returns slot on admin block while keeping identifiers burned', async () => {
      const cfg = makeCfg({ maxClaims: 1, etherscanApiKey: null })
      const chainClient = makeFakeChainClient({
        readContractState: async () => ({
          claimsPaid: 0,
          claimsLeft: 1,
          maxClaims: 1,
          amountPerClaimWei: 100n * 10n ** 18n,
          paused: false,
          signer: new Wallet(SIGNER_KEY).address,
        }),
      })

      const u1 = await createUser({ email: 'race1@example.com' })
      const u2 = await createUser({ email: 'race2@example.com' })
      const admin = await createUser({ email: 'admin2@example.com', role: 'admin' })

      const oldDiscord1 = discordSnowflakeForDate(new Date('2021-01-01T00:00:00Z'))
      const oldDiscord2 = discordSnowflakeForDate(new Date('2021-02-01T00:00:00Z'))

      await seedIdentityWithBindings(u1.id, 'race1', [
        { kind: 'ethereum', externalId: WALLET_A.toLowerCase() },
        { kind: 'discord', externalId: oldDiscord1 },
      ])
      await seedIdentityWithBindings(u2.id, 'race2', [
        { kind: 'ethereum', externalId: WALLET_B.toLowerCase() },
        { kind: 'discord', externalId: oldDiscord2 },
      ])

      const [r1, r2] = await Promise.all([
        evaluateAccountForWelcomeDrop(u1.id, { cfg, now: () => NOW, chainClient }),
        evaluateAccountForWelcomeDrop(u2.id, { cfg, now: () => NOW, chainClient }),
      ])
      const outcomes = [r1.outcome, r2.outcome].sort()
      expect(outcomes).toEqual(['pool_full', 'queued'])

      const winner = r1.outcome === 'queued' ? r1.entry : (r2 as { outcome: 'queued'; entry: typeof proofWelcomeDropEntries.$inferSelect }).entry
      const loserId = winner.userId === u1.id ? u2.id : u1.id
      const winnerDiscord = winner.userId === u1.id ? oldDiscord1 : oldDiscord2

      // Admin blocks the unpaid queued winner -> slot returns to pool, identifiers stay burned!
      const blockRes = await blockAdminWelcomeDropEntry({
        entryId: winner.id,
        adminUserId: admin.id,
        reason: 'Suspected sybil farmer',
        now: NOW,
      })
      expect(blockRes.ok).toBe(true)

      // A new account using winner's burned Discord ID is STILL rejected
      const sybil = await createUser({ email: 'sybil@example.com' })
      await seedIdentityWithBindings(sybil.id, 'sybil', [
        { kind: 'ethereum', externalId: WALLET_C.toLowerCase() },
        { kind: 'discord', externalId: winnerDiscord },
      ])
      const sybilRes = await evaluateAccountForWelcomeDrop(sybil.id, { cfg, now: () => NOW, chainClient })
      expect(sybilRes.outcome).toBe('identifier_already_used')

      // Meanwhile the clean loser can now claim the freed slot!
      const loserRes = await evaluateAccountForWelcomeDrop(loserId, { cfg, now: () => NOW, chainClient })
      expect(loserRes.outcome).toBe('queued')
    })

    it('isolates polygon-amoy rehearsals from polygon mainnet slots and identifiers', async () => {
      const amoyCfg = makeCfg({ chain: 'polygon-amoy', etherscanApiKey: null })
      const polyCfg = makeCfg({ chain: 'polygon', etherscanApiKey: null })
      const amoyClient = makeFakeChainClient({ chain: 'polygon-amoy' })
      const polyClient = makeFakeChainClient({ chain: 'polygon' })

      const u = await createUser({ email: 'rehearsal@example.com' })
      await seedIdentityWithBindings(u.id, 'rehearsal', [
        { kind: 'ethereum', externalId: WALLET_A.toLowerCase() },
        { kind: 'website', externalId: 'sub.rehearsal.org' },
      ])

      const rAmoy = await evaluateAccountForWelcomeDrop(u.id, { cfg: amoyCfg, now: () => NOW, chainClient: amoyClient })
      expect(rAmoy.outcome).toBe('queued')

      // Same user & same domain & same wallet still qualify fresh on Polygon mainnet!
      const rPoly = await evaluateAccountForWelcomeDrop(u.id, { cfg: polyCfg, now: () => NOW, chainClient: polyClient })
      expect(rPoly.outcome).toBe('queued')
    })
  })

  describe('payout worker (runProofWelcomeDropPass)', () => {
    it('guards on gas tank floor, never double-signs sent tx, confirms receipt, and sends bell notification', async () => {
      const cfg = makeCfg({ etherscanApiKey: null })
      const user = await createUser({ email: 'payout@example.com' })
      await seedIdentityWithBindings(user.id, 'payout-user', [
        { kind: 'ethereum', externalId: WALLET_A.toLowerCase() },
        { kind: 'dns', externalId: 'payout.example.com' },
      ])

      // 1. Low gas tank -> sweeps & queues user, but skips dispatch!
      let signCalls = 0
      let broadcastCalls = 0
      const lowTankClient = makeFakeChainClient({
        balanceWei: async () => 1n * 10n ** 18n, // below 5 POL floor
        signClaimTx: async () => {
          signCalls += 1
          throw new Error('should not sign when gas tank is low')
        },
      })
      const pass1 = await runProofWelcomeDropPass({
        cfg,
        now: () => NOW,
        chainClient: lowTankClient,
        gasKey: GAS_KEY,
        tankMinWei: 5n * 10n ** 18n,
      })
      expect(pass1.newlyQueued).toBe(1)
      expect(pass1.dispatched).toBe(0)
      expect(pass1.skippedReason).toBe('gas_tank_low')
      expect(signCalls).toBe(0)

      // 2. Funded gas tank -> signs ONCE and broadcasts
      const txHash = '0x' + 'cc'.repeat(32)
      let receiptBlock: number | null = null
      let headBlock = 100
      const fundedClient = makeFakeChainClient({
        balanceWei: async () => 10n * 10n ** 18n,
        signClaimTx: async () => {
          signCalls += 1
          return {
            raw: '0x02f8signedonce',
            hash: txHash,
            gasLimit: 120_000n,
            fees: { maxFeePerGas: 60_000_000_000n, maxPriorityFeePerGas: 30_000_000_000n },
          }
        },
        broadcast: async () => {
          broadcastCalls += 1
        },
        receipt: async () => (receiptBlock !== null ? { ok: true, blockNumber: receiptBlock } : null),
        latestBlock: async () => headBlock,
      })

      const pass2 = await runProofWelcomeDropPass({
        cfg,
        now: () => NOW,
        chainClient: fundedClient,
        gasKey: GAS_KEY,
        tankMinWei: 5n * 10n ** 18n,
      })
      expect(pass2.dispatched).toBe(1)
      expect(signCalls).toBe(1)
      expect(broadcastCalls).toBe(1)

      // 3. Still unconfirmed -> rebroadcasts EXACT rawTx, NEVER calls signClaimTx a second time!
      const pass3 = await runProofWelcomeDropPass({
        cfg,
        now: () => NOW,
        chainClient: fundedClient,
        gasKey: GAS_KEY,
        tankMinWei: 5n * 10n ** 18n,
      })
      expect(pass3.reconciled).toBe(1)
      expect(pass3.paid).toBe(0)
      expect(signCalls).toBe(1) // NEVER double-signed!
      expect(broadcastCalls).toBe(2)

      // Admin cannot block an already-sent entry!
      const [sentEntry] = await db.select().from(proofWelcomeDropEntries).where(eq(proofWelcomeDropEntries.userId, user.id))
      const blockSent = await blockAdminWelcomeDropEntry({ entryId: sentEntry.id, adminUserId: user.id })
      expect(blockSent.ok).toBe(false)
      if (!blockSent.ok) expect(blockSent.code).toBe('already_dispatched')

      // 4. Receipt mined & confirmed (3 blocks deep on Polygon) -> marks paid + delivers bell notification!
      receiptBlock = 100
      headBlock = 102 // 102 - 100 + 1 = 3 confirmations
      const pass4 = await runProofWelcomeDropPass({
        cfg,
        now: () => NOW,
        chainClient: fundedClient,
        gasKey: GAS_KEY,
        tankMinWei: 5n * 10n ** 18n,
      })
      expect(pass4.paid).toBe(1)

      const [paidEntry] = await db.select().from(proofWelcomeDropEntries).where(eq(proofWelcomeDropEntries.userId, user.id))
      expect(paidEntry.status).toBe('paid')
      expect(paidEntry.rawTx).toBeNull()
      expect(paidEntry.txHash).toBe(txHash)

      const notifRows = await db.select().from(notifications).where(eq(notifications.userId, user.id))
      expect(notifRows).toHaveLength(1)
      expect(notifRows[0].kind).toBe('proof_welcome_drop_paid')
      expect(notifRows[0].data).toMatchObject({
        amountMana: 100,
        walletAddress: WALLET_A,
        txHash,
        explorerUrl: `https://polygonscan.com/tx/${txHash}`,
      })
    })

    it('retries with backoff when RPC fails before signing/sending', async () => {
      const cfg = makeCfg({ etherscanApiKey: null })
      const user = await createUser({ email: 'retry@example.com' })
      await seedIdentityWithBindings(user.id, 'retry-user', [
        { kind: 'ethereum', externalId: WALLET_A.toLowerCase() },
        { kind: 'dns', externalId: 'retry.example.com' },
      ])

      const flakyClient = makeFakeChainClient({
        nonce: async () => {
          throw new WelcomeDropRpcError('nonce', 'NETWORK_ERROR')
        },
      })

      await runProofWelcomeDropPass({
        cfg,
        now: () => NOW,
        chainClient: flakyClient,
        gasKey: GAS_KEY,
        tankMinWei: 5n * 10n ** 18n,
      })

      const [entry] = await db.select().from(proofWelcomeDropEntries).where(eq(proofWelcomeDropEntries.userId, user.id))
      expect(entry.status).toBe('queued')
      expect(entry.attempts).toBe(1)
      expect(entry.nextRetryAt).not.toBeNull()
      expect(entry.lastError).toContain('NETWORK_ERROR')
    })
  })

  describe('status views & HTTP routes', () => {
    it('returns checklist & admin overview accurately and enforces admin auth on HTTP routes', async () => {
      const cfg = makeCfg({ etherscanApiKey: null })
      const chainClient = makeFakeChainClient()
      const user = await createUser({ email: 'status@example.com' })
      await seedIdentityWithBindings(user.id, 'status-user', [
        { kind: 'ethereum', externalId: WALLET_A.toLowerCase() },
        { kind: 'website', externalId: 'alice.github.io' }, // rejected private suffix!
      ])

      const status = await getUserWelcomeDropStatus(user.id, { cfg, now: () => NOW, chainClient })
      expect(status.enabled).toBe(true)
      expect(status.slotsRemaining).toBe(50)
      expect(status.entry).toBeNull()
      expect(status.checklist?.hasVerifiedWallet).toBe(true)
      expect(status.checklist?.hasSecondProof).toBe(false)
      expect(status.checklist?.domain.privateSuffixRejected).toBe(true)

      const adminOverview = await listAdminWelcomeDrop({ cfg, now: () => NOW, chainClient, gasKey: GAS_KEY })
      expect(adminOverview.enabled).toBe(true)
      expect(adminOverview.contract?.configuredSignerMatches).toBe(true)
      expect(adminOverview.gasTank.low).toBe(false)

      // HTTP routes: admin endpoint refuses non-admin, allows admin
      const app = await testApp()
      const regularUser = await createUser({ email: 'regular@example.com' })
      const adminUser = await createUser({ email: 'superadmin@example.com', role: 'admin' })
      const userToken = tokenFor(app, regularUser)
      const adminToken = tokenFor(app, adminUser)

      const pubRes = await app.inject({ method: 'GET', url: '/api/proof/welcome-drop/public' })
      expect(pubRes.statusCode).toBe(200)
      expect(pubRes.json()).toMatchObject({ enabled: false })

      const forbiddenRes = await app.inject({
        method: 'GET',
        url: '/api/admin/proof/welcome-drop',
        headers: { authorization: `Bearer ${userToken}` },
      })
      expect(forbiddenRes.statusCode).toBe(403)

      const okAdminRes = await app.inject({
        method: 'GET',
        url: '/api/admin/proof/welcome-drop',
        headers: { authorization: `Bearer ${adminToken}` },
      })
      expect(okAdminRes.statusCode).toBe(200)
      expect(okAdminRes.json()).toMatchObject({ enabled: false, entries: [] })
      await app.close()
    })
  })
})
