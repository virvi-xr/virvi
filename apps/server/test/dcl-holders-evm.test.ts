import { describe, expect, it } from 'vitest'
import {
  BLOCKSCOUT_V2_BASE_URLS,
  ETHERSCAN_V2_API_URL,
  fetchAndReconcileEvmCollection,
  normalizeNftImageUrl,
  reconcileEvmTransfers,
  safePgInt32,
  ZERO_ADDRESS,
} from '../src/dcl-holders/evm-sync.js'
import { aggregateHolders, annotateEventsWithHolding } from '../src/dcl-holders/reconcile.js'
import { buildExportFilename } from '../src/dcl-holders/csv.js'

const CONTRACT = '0x1234567890abcdef1234567890abcdef12345678'
const CREATOR = '0x1111111111111111111111111111111111111111'
const ALICE = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BOB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const CAROL = '0xcccccccccccccccccccccccccccccccccccccccc'
const BURN_DEAD = '0x000000000000000000000000000000000000dead'

describe('Generic EVM ERC-721 / ERC-1155 Item Holders Engine', () => {
  it('replays ERC-721 mints, transfers, burns, and 256-bit token IDs accurately', () => {
    const bigTokenId = '115792089237316195423570985008687907853269984665640564039457584007913129639935'
    const res = reconcileEvmTransfers({
      standard: 'erc721',
      creator: CREATOR,
      transfers: [
        // #1 creator mint
        { txHash: '0x1', blockNumber: 100, logIndex: 0, timestamp: 1700000100, from: ZERO_ADDRESS, to: CREATOR, tokenId: '1', value: 1, source: 'etherscan' },
        // #2 minted to ALICE, then transferred to BOB
        { txHash: '0x2', blockNumber: 101, logIndex: 0, timestamp: 1700000200, from: ZERO_ADDRESS, to: ALICE, tokenId: '2', value: 1, source: 'etherscan' },
        // duplicate row from overlapping block boundary pagination (must be deduped)
        { txHash: '0x2', blockNumber: 101, logIndex: 0, timestamp: 1700000200, from: ZERO_ADDRESS, to: ALICE, tokenId: '2', value: 1, source: 'etherscan' },
        { txHash: '0x3', blockNumber: 105, logIndex: 1, timestamp: 1700000500, from: ALICE, to: BOB, tokenId: '2', value: 1, source: 'etherscan' },
        // #3 minted to ALICE then burned to 0xdead
        { txHash: '0x4', blockNumber: 102, logIndex: 0, timestamp: 1700000300, from: ZERO_ADDRESS, to: ALICE, tokenId: '3', value: 1, source: 'etherscan' },
        { txHash: '0x5', blockNumber: 106, logIndex: 0, timestamp: 1700000600, from: ALICE, to: BURN_DEAD, tokenId: '3', value: 1, source: 'etherscan' },
        // huge 256-bit tokenId minted to CAROL (must not overflow PG int32)
        { txHash: '0x6', blockNumber: 103, logIndex: 0, timestamp: 1700000400, from: ZERO_ADDRESS, to: CAROL, tokenId: bigTokenId, value: 1, source: 'etherscan' },
      ],
    })

    expect(res.totalMinted).toBe(4)
    expect(res.burnedCount).toBe(1)

    const { holders, totalActiveTokens } = aggregateHolders(res.tokens, new Map())
    expect(totalActiveTokens).toBe(3)
    expect(holders.map((h) => h.wallet).sort()).toEqual([CREATOR, BOB, CAROL].sort())

    // CAROL's 256-bit tokenId safely clamps issuedId to 0 (omitted from #issued list) while quantity = 1
    const carolHolder = holders.find((h) => h.wallet === CAROL)!
    expect(carolHolder.quantity).toBe(1)
    expect(carolHolder.issuedIds).toEqual([])

    const annotated = annotateEventsWithHolding(res.events, res.tokens, new Map())
    const creatorMint = annotated.find((e) => e.tokenId === '1')!
    expect(creatorMint.eventType).toBe('creator_mint')
    expect(creatorMint.stillHoldingToken).toBe(true)

    const aliceMint2 = annotated.find((e) => e.tokenId === '2' && e.buyer === ALICE)!
    expect(aliceMint2.eventType).toBe('airdrop_mint')
    expect(aliceMint2.stillHoldingToken).toBe(false)
    expect(aliceMint2.stillHoldingAny).toBe(false)

    const bobTransfer = annotated.find((e) => e.tokenId === '2' && e.buyer === BOB)!
    expect(bobTransfer.eventType).toBe('secondary_sale')
    expect(bobTransfer.stillHoldingToken).toBe(true)
  })

  it('replays ERC-1155 multi-edition pass mints, partial transfers, and burns accurately', () => {
    const res = reconcileEvmTransfers({
      standard: 'erc1155',
      creator: CREATOR,
      filterTokenId: '42',
      transfers: [
        // Token #99 should be ignored by filterTokenId
        { txHash: '0x99', blockNumber: 90, logIndex: 0, timestamp: 1700000000, from: ZERO_ADDRESS, to: CAROL, tokenId: '99', value: 10, source: 'blockscout' },
        // ALICE mints 5 copies of VIP Pass #42
        { txHash: '0xa', blockNumber: 100, logIndex: 0, timestamp: 1700000100, from: ZERO_ADDRESS, to: ALICE, tokenId: '42', value: 5, source: 'blockscout' },
        // ALICE transfers 2 copies to BOB
        { txHash: '0xb', blockNumber: 101, logIndex: 0, timestamp: 1700000200, from: ALICE, to: BOB, tokenId: '42', value: 2, source: 'blockscout' },
        // BOB burns 1 copy
        { txHash: '0xc', blockNumber: 102, logIndex: 0, timestamp: 1700000300, from: BOB, to: ZERO_ADDRESS, tokenId: '42', value: 1, source: 'blockscout' },
      ],
    })

    expect(res.totalMinted).toBe(5)
    expect(res.burnedCount).toBe(1)

    const { holders, totalActiveTokens } = aggregateHolders(res.tokens, new Map())
    expect(totalActiveTokens).toBe(4)
    expect(holders).toHaveLength(2)
    expect(holders[0].wallet).toBe(ALICE)
    expect(holders[0].quantity).toBe(3)
    expect(holders[1].wallet).toBe(BOB)
    expect(holders[1].quantity).toBe(1)

    const annotated = annotateEventsWithHolding(res.events, res.tokens, new Map())
    expect(annotated.find((e) => e.buyer === ALICE)?.stillHoldingToken).toBe(true)
    expect(annotated.find((e) => e.buyer === BOB)?.stillHoldingToken).toBe(true)
  })

  it('merges authoritative Blockscout holders when transfer history is truncated', () => {
    const res = reconcileEvmTransfers({
      standard: 'erc721',
      creator: null,
      transfersTruncated: true,
      transfers: [
        { txHash: '0x1', blockNumber: 10, logIndex: 0, timestamp: 1700000100, from: ZERO_ADDRESS, to: ALICE, tokenId: '1', value: 1, source: 'blockscout' },
      ],
      authoritativeHolders: [
        { wallet: ALICE, quantity: 3 },
        { wallet: BOB, quantity: 10 },
      ],
    })

    const { holders, totalActiveTokens } = aggregateHolders(res.tokens, new Map())
    expect(totalActiveTokens).toBe(13)
    expect(holders[0]).toMatchObject({ wallet: BOB, quantity: 10 })
    expect(holders[1]).toMatchObject({ wallet: ALICE, quantity: 3 })
    expect(holders[1].firstAcquiredAt).toBe(new Date(1700000100 * 1000).toISOString())
  })

  it('fetches ERC-1155 pass via Blockscout, falls back when Etherscan fails, and rejects ERC-20 contracts', async () => {
    // 1. ERC-1155 specific pass (#1) on Base via Blockscout + RPC owner()
    const baseBs = BLOCKSCOUT_V2_BASE_URLS.BASE
    const mockFetch1155: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `${baseBs}/tokens/${CONTRACT}`) {
        return new Response(JSON.stringify({ name: 'Virvi VIP Pass', symbol: 'VVIP', type: 'ERC-1155', total_supply: '50' }))
      }
      if (url === `${baseBs}/tokens/${CONTRACT}/instances/1`) {
        return new Response(JSON.stringify({ id: '1', metadata: { name: 'Founders Pass #1', image: 'ipfs://QmHash123/pass.png' } }))
      }
      if (url === `${baseBs}/tokens/${CONTRACT}/instances/1/transfers`) {
        return new Response(JSON.stringify({
          items: [
            {
              tx_hash: '0xmint1',
              block_number: 500,
              log_index: 0,
              timestamp: '2026-12-01T00:00:00Z',
              from: { hash: ZERO_ADDRESS },
              to: { hash: ALICE },
              total: { token_id: '1', value: '2' },
            },
          ],
          next_page_params: null,
        }))
      }
      if (url === `${baseBs}/tokens/${CONTRACT}/instances/1/holders`) {
        return new Response(JSON.stringify({
          items: [
            { address: { hash: ALICE }, value: '2', token_id: '1' },
            { address: { hash: BOB }, value: '1', token_id: '1' },
          ],
          next_page_params: null,
        }))
      }
      // RPC eth_call responses
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { params: Array<{ data?: string }> }
        const data = body.params?.[0]?.data ?? ''
        if (data.startsWith('0x8da5cb5b')) {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: `0x000000000000000000000000${CREATOR.slice(2)}` }))
        }
        if (data.startsWith('0x01ffc9a7d9b67a26')) {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0000000000000000000000000000000000000000000000000000000000000001' }))
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }))
      }
      return new Response('not found', { status: 404 })
    }

    const pass = await fetchAndReconcileEvmCollection(mockFetch1155, 'BASE', CONTRACT, '1', {
      pageDelayMs: 0,
      etherscanApiKey: null,
    })
    expect(pass).not.toBeNull()
    expect(pass!.meta.standard).toBe('erc1155')
    expect(pass!.meta.itemName).toBe('Founders Pass #1')
    expect(pass!.meta.thumbnail).toBe('https://ipfs.io/ipfs/QmHash123/pass.png')
    expect(pass!.meta.creator).toBe(CREATOR)
    expect(pass!.tokens.map((t) => ({ w: t.currentOwner, q: t.quantity }))).toEqual([
      { w: ALICE, q: 2 },
      { w: BOB, q: 1 },
    ])

    // 2. ERC-721 whole collection where Etherscan fails -> falls back to Blockscout seamlessly
    const ethBs = BLOCKSCOUT_V2_BASE_URLS.ETHEREUM
    const mockFetchFallback: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith(ETHERSCAN_V2_API_URL)) {
        return new Response(JSON.stringify({ status: '0', message: 'NOTOK', result: 'Max rate limit reached' }))
      }
      if (url === `${ethBs}/tokens/${CONTRACT}`) {
        return new Response(JSON.stringify({ name: 'Cyber Passes', symbol: 'CPASS', type: 'ERC-721', total_supply: '1' }))
      }
      if (url === `${ethBs}/tokens/${CONTRACT}/transfers`) {
        return new Response(JSON.stringify({
          items: [
            {
              tx_hash: '0xeth1',
              block_number: 20000000,
              log_index: 3,
              timestamp: '2026-12-02T12:00:00Z',
              from: { hash: ZERO_ADDRESS },
              to: { hash: CAROL },
              total: { token_id: '7' },
            },
          ],
          next_page_params: null,
        }))
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }))
    }

    const fallback = await fetchAndReconcileEvmCollection(mockFetchFallback, 'ETHEREUM', CONTRACT, 'all', {
      pageDelayMs: 0,
      etherscanApiKey: 'test-key',
    })
    expect(fallback).not.toBeNull()
    expect(fallback!.meta.standard).toBe('erc721')
    expect(fallback!.tokens).toHaveLength(1)
    expect(fallback!.tokens[0]).toMatchObject({ tokenId: '7', issuedId: 7, currentOwner: CAROL, quantity: 1 })

    // 3. ERC-20 contract is explicitly flagged as `isErc20: true`
    const mockFetchErc20: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `${ethBs}/tokens/${CONTRACT}`) {
        return new Response(JSON.stringify({ name: 'USD Coin', symbol: 'USDC', type: 'ERC-20' }))
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }))
    }
    const erc20 = await fetchAndReconcileEvmCollection(mockFetchErc20, 'ETHEREUM', CONTRACT, 'all', {
      pageDelayMs: 0,
      etherscanApiKey: null,
    })
    expect(erc20?.meta.isErc20).toBe(true)
  })

  it('normalizes IPFS/HTTPS image URLs safely and builds clean whole-collection CSV filenames', () => {
    expect(normalizeNftImageUrl('ipfs://QmAbc/img.png')).toBe('https://ipfs.io/ipfs/QmAbc/img.png')
    expect(normalizeNftImageUrl('ipfs://ipfs/QmAbc/img.png')).toBe('https://ipfs.io/ipfs/QmAbc/img.png')
    expect(normalizeNftImageUrl('https://cdn.example.com/pass.png')).toBe('https://cdn.example.com/pass.png')
    expect(normalizeNftImageUrl('http://insecure.example.com/pass.png')).toBeNull()
    expect(normalizeNftImageUrl('javascript:alert(1)')).toBeNull()
    expect(safePgInt32('42')).toBe(42)
    expect(safePgInt32('99999999999999999999')).toBe(0)
    expect(
      buildExportFilename({
        itemName: 'Virvi VIP Pass',
        contractAddress: CONTRACT,
        itemId: 'all',
        view: 'holders',
        now: new Date('2026-12-21T00:00:00Z'),
      }),
    ).toBe('virvi-vip-pass-holders-2026-12-21.csv')
  })
})
