import { describe, it, expect, vi } from 'vitest'
import { runWelcomeDropPrecheck } from '../src/proof/welcome-drop/precheck.js'

const NOW = new Date('2026-12-23T12:00:00.000Z')
const OLD_TS = String(Math.floor(new Date('2025-01-15T00:00:00.000Z').getTime() / 1000))
const WALLET = '0x49489CDEB4f2cA8a8F37bb47092D60eAF8F17cA8'

describe('Welcome Drop public eligibility pre-check', () => {
  it('validates wallet addresses and detects qualifying 90+ day older wallets', async () => {
    const invalid = await runWelcomeDropPrecheck({ kind: 'wallet', value: 'not-a-wallet' }, { now: () => NOW, etherscanApiKey: 'test-key' })
    expect(invalid.valid).toBe(false)
    expect(invalid.qualifiesAsSecondProof).toBe(false)

    const older = await runWelcomeDropPrecheck(
      { kind: 'wallet', value: WALLET.toLowerCase() },
      {
        now: () => NOW,
        etherscanApiKey: 'test-key',
        olderWalletIo: {
          fetchNormalTxs: vi.fn(async (chainId) =>
            chainId === 1
              ? { ok: true as const, items: [{ from: WALLET.toLowerCase(), timeStamp: OLD_TS, isError: '0' }] }
              : { ok: true as const, items: [] },
          ),
          fetchNftTxs: vi.fn(async () => ({ ok: true as const, items: [] })),
          isDclPolygonCollection: vi.fn(async () => ({ ok: true as const, isDclCollection: false })),
        },
      },
    )
    expect(older).toMatchObject({
      kind: 'wallet',
      valid: true,
      normalized: WALLET,
      olderWalletEnabled: true,
      qualifiesAsSecondProof: true,
      route: 'outgoing_tx_ethereum',
    })
  })

  it('checks GitHub account age against the 90-day requirement', async () => {
    const oldUser = await runWelcomeDropPrecheck(
      { kind: 'github', value: 'https://github.com/octocat/' },
      {
        now: () => NOW,
        identifiersIo: {
          fetchGitHubUser: vi.fn(async () => ({
            ok: true as const,
            numericId: '583231',
            login: 'octocat',
            createdAt: new Date('2024-01-01T00:00:00.000Z'),
          })),
        },
      },
    )
    expect(oldUser).toMatchObject({
      kind: 'github',
      valid: true,
      normalized: 'octocat',
      qualified: true,
      daysRemaining: 0,
    })

    const youngUser = await runWelcomeDropPrecheck(
      { kind: 'github', value: '@newbie' },
      {
        now: () => NOW,
        identifiersIo: {
          fetchGitHubUser: vi.fn(async () => ({
            ok: true as const,
            numericId: '999999',
            login: 'newbie',
            createdAt: new Date('2026-11-23T12:00:00.000Z'),
          })),
        },
      },
    )
    expect(youngUser).toMatchObject({
      kind: 'github',
      valid: true,
      qualified: false,
      accountAgeDays: 30,
      daysRemaining: 60,
      reason: 'too_new',
    })
  })

  it('distinguishes ICANN custom domains from free-hosting private suffixes and invalid hosts', async () => {
    const custom = await runWelcomeDropPrecheck({ kind: 'domain', value: 'https://sub.virvi.io/about' })
    expect(custom).toEqual({
      kind: 'domain',
      valid: true,
      qualified: true,
      registrableDomain: 'virvi.io',
    })

    const freeSub = await runWelcomeDropPrecheck({ kind: 'domain', value: 'alice.github.io' })
    expect(freeSub).toEqual({
      kind: 'domain',
      valid: true,
      qualified: false,
      registrableDomain: null,
      reason: 'private_suffix',
    })

    const bad = await runWelcomeDropPrecheck({ kind: 'domain', value: 'localhost' })
    expect(bad).toMatchObject({
      kind: 'domain',
      valid: false,
      qualified: false,
      reason: 'invalid_domain',
    })
  })

  it('decodes Discord snowflake IDs and enforces the 90-day minimum age', async () => {
    // 2020-01-01 snowflake
    const oldSnowflake = String((BigInt(new Date('2020-01-01T00:00:00.000Z').getTime()) - 1420070400000n) << 22n)
    const oldRes = await runWelcomeDropPrecheck({ kind: 'discord_id', value: oldSnowflake }, { now: () => NOW })
    expect(oldRes).toMatchObject({ kind: 'discord_id', valid: true, qualified: true, daysRemaining: 0 })

    // 20-day-old snowflake
    const newSnowflake = String((BigInt(new Date('2026-12-03T12:00:00.000Z').getTime()) - 1420070400000n) << 22n)
    const newRes = await runWelcomeDropPrecheck({ kind: 'discord_id', value: newSnowflake }, { now: () => NOW })
    expect(newRes).toMatchObject({ kind: 'discord_id', valid: true, qualified: false, accountAgeDays: 20, daysRemaining: 70 })

    const invalid = await runWelcomeDropPrecheck({ kind: 'discord_id', value: 'not-a-snowflake' }, { now: () => NOW })
    expect(invalid).toMatchObject({ kind: 'discord_id', valid: false, qualified: false, reason: 'invalid_discord_id' })
  })
})
