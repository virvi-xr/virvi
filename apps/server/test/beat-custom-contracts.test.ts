import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Interface, Wallet, zeroPadValue } from 'ethers'
import { db } from '../src/db/connection.js'
import { userAuthMethods } from '../src/db/schema.js'
import {
  buildCompensations,
  buildContractOwnershipMessage,
  setBeatContractInspectorForTest,
  type ContractInspectionResult,
} from '../src/beats/custom-contracts.js'
import { beatRetired } from '../src/beats/contract.js'
import { rpcLogReader } from '../src/beats/holdings.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const MEMENTO_ADDR = '0x1111111111111111111111111111111111111111'
const PIT_PASS_ADDR = '0x2222222222222222222222222222222222222222'
const VAULT_WALLET = '0x3333333333333333333333333333333333333333'
const VIRVI_MINTER = '0x1643E8EBD286087E698a7A07358e826545C95A61'

function makeExternalInspection(
  overrides: Partial<ContractInspectionResult> = {},
): ContractInspectionResult {
  const capabilities = {
    canCreateTokenOnChain: false,
    canBatchMint: false,
    hasOnChainMintedGuard: false,
    hasReceiverGasGuard: false,
    supportsSoulbound: false,
    canCloseOnChain: false,
    supportsReissue: false,
    supportsAccessControl: false,
    metadataHostedBy: 'external' as const,
  }
  return {
    chain: 'polygon',
    chainId: 137,
    address: MEMENTO_ADDR,
    explorerUrl: `https://polygonscan.com/address/${MEMENTO_ADDR}`,
    virviMinterAddress: VIRVI_MINTER,
    hasCode: true,
    origin: 'external_imported',
    standard: 'erc1155',
    name: "Roustan's Memento",
    symbol: 'MEMENTO',
    ownerAddress: VAULT_WALLET,
    recommendedDistributionMode: 'vault_transfer',
    recommendedMintSignature: null,
    capabilities,
    compensations: buildCompensations(capabilities, 'vault_transfer'),
    delegation: {
      minterRoleGranted: null,
      vaultApproved: true,
      vaultTokenBalance: '250',
    },
    tokenPreview: {
      rawUri: 'ipfs://QmExample/{id}.json',
      resolvedUrl: 'https://ipfs.io/ipfs/QmExample/0000000000000000000000000000000000000000000000000000000000000001.json',
      name: 'Live Bodypaint Memento',
      description: null, // missing trait!
      image: 'https://ipfs.io/ipfs/QmImg',
      attributesCount: 2,
      missingTraits: ['description'],
    },
    ...overrides,
  }
}

describe('Custom & Imported Attendance Token Contracts (LIV-247 Phase 1)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    setBeatContractInspectorForTest(null)
    await app.close()
  })

  it('inspects, imports, re-verifies delegation, updates fallback traits, and isolates external contracts across users', async () => {
    const organizer = await createUser({ displayName: 'Roustan' })
    const outsider = await createUser({ displayName: 'Outsider' })
    // Link VAULT_WALLET to organizer so ownership verification succeeds seamlessly
    await db.insert(userAuthMethods).values({
      userId: organizer.id,
      type: 'wallet',
      identifier: VAULT_WALLET.toLowerCase(),
    })
    const orgJwt = tokenFor(organizer)
    const outJwt = tokenFor(outsider)

    let vaultApprovedState = false
    setBeatContractInspectorForTest(async (chain, address, opts) => {
      if (address.toLowerCase() === PIT_PASS_ADDR.toLowerCase()) {
        const caps = {
          canCreateTokenOnChain: false,
          canBatchMint: false,
          hasOnChainMintedGuard: false,
          hasReceiverGasGuard: false,
          supportsSoulbound: false,
          canCloseOnChain: false,
          supportsReissue: false,
          supportsAccessControl: true,
          metadataHostedBy: 'external' as const,
        }
        return makeExternalInspection({
          chain,
          address: PIT_PASS_ADDR,
          name: "Old Guy's Pit Pass",
          symbol: 'PITPASS',
          standard: 'erc721',
          recommendedDistributionMode: 'delegated_mint',
          recommendedMintSignature: 'safeMint(address)',
          capabilities: caps,
          compensations: buildCompensations(caps, 'delegated_mint'),
          delegation: { minterRoleGranted: true, vaultApproved: null, vaultTokenBalance: null },
        })
      }
      return makeExternalInspection({
        chain,
        address,
        delegation: {
          minterRoleGranted: null,
          vaultApproved: vaultApprovedState,
          vaultTokenBalance: opts?.vaultWallet ? '250' : null,
        },
      })
    })

    // 1. Live inspect detects ERC-1155, missing 'description' trait, vault balance, and Virvi compensations
    const inspectRes = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts/inspect',
      headers: { authorization: `Bearer ${orgJwt}` },
      payload: { chain: 'polygon', address: MEMENTO_ADDR, tokenId: '1', vaultWallet: VAULT_WALLET },
    })
    expect(inspectRes.statusCode).toBe(200)
    const ins = inspectRes.json().inspection
    expect(ins.standard).toBe('erc1155')
    expect(ins.recommendedDistributionMode).toBe('vault_transfer')
    expect(ins.tokenPreview.missingTraits).toEqual(['description'])
    expect(ins.compensations.some((c: string) => c.includes('balanceOf'))).toBe(true)

    // 2. Import Memento in vault_transfer mode with Virvi fallback description for missing trait
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${orgJwt}` },
      payload: {
        chain: 'polygon',
        address: MEMENTO_ADDR,
        distributionMode: 'vault_transfer',
        vaultWallet: VAULT_WALLET,
        defaultTokenId: '1',
        metadataOverrides: {
          fallbackDescription: 'Awarded for attending live bodypainting in Decentraland.',
        },
      },
    })
    expect(importRes.statusCode).toBe(201)
    const memento = importRes.json().contract
    expect(memento.name).toBe("Roustan's Memento")
    expect(memento.delegationVerified).toBe(false)
    expect(memento.metadataOverrides.fallbackDescription).toContain('live bodypainting')

    // 3. Organizer approves setApprovalForAll on-chain -> verify-delegation flips delegationVerified to true
    vaultApprovedState = true
    const verifyRes = await app.inject({
      method: 'POST',
      url: `/api/beats/contracts/${memento.id}/verify-delegation`,
      headers: { authorization: `Bearer ${orgJwt}` },
    })
    expect(verifyRes.statusCode).toBe(200)
    expect(verifyRes.json().contract.delegationVerified).toBe(true)

    // 4. Import ERC-721 Pit Pass in delegated_mint mode
    const pitRes = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${orgJwt}` },
      payload: {
        chain: 'polygon',
        address: PIT_PASS_ADDR,
        distributionMode: 'delegated_mint',
        mintFunctionSignature: 'safeMint(address)',
      },
    })
    expect(pitRes.statusCode).toBe(201)
    expect(pitRes.json().contract.standard).toBe('erc721')
    expect(pitRes.json().contract.delegationVerified).toBe(true)

    // 5. Outsider cannot see, hijack/re-import, or mutate organizer's imported contracts
    const outList = (
      await app.inject({ method: 'GET', url: '/api/beats/contracts', headers: { authorization: `Bearer ${outJwt}` } })
    ).json()
    expect(outList.contracts).toHaveLength(0)

    // Outsider cannot import organizer's delegated-mint contract without owning its on-chain owner()
    const outHijackMint = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${outJwt}` },
      payload: {
        chain: 'polygon',
        address: PIT_PASS_ADDR,
        distributionMode: 'delegated_mint',
        mintFunctionSignature: 'safeMint(address)',
      },
    })
    expect(outHijackMint.statusCode).toBe(403)

    // Outsider cannot import organizer's vault_transfer contract using organizer's vaultWallet
    const outHijackVault = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${outJwt}` },
      payload: {
        chain: 'polygon',
        address: MEMENTO_ADDR,
        distributionMode: 'vault_transfer',
        vaultWallet: VAULT_WALLET,
        defaultTokenId: '1',
      },
    })
    expect(outHijackVault.statusCode).toBe(403)

    const outDel = await app.inject({
      method: 'DELETE',
      url: `/api/beats/contracts/${memento.id}`,
      headers: { authorization: `Bearer ${outJwt}` },
    })
    expect(outDel.statusCode).toBe(404)

    // 6. Organizer can update overrides, changing mode resets delegationVerified, and invalid signatures are rejected
    const badSigPatch = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${memento.id}`,
      headers: { authorization: `Bearer ${orgJwt}` },
      payload: { mintFunctionSignature: 'evilDrain(address)' },
    })
    expect(badSigPatch.statusCode).toBe(400)

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${memento.id}`,
      headers: { authorization: `Bearer ${orgJwt}` },
      payload: { defaultTokenId: '2', metadataOverrides: { fallbackName: 'Memento #2' } },
    })
    expect(patchRes.statusCode).toBe(200)
    expect(patchRes.json().contract.defaultTokenId).toBe('2')
    expect(patchRes.json().contract.delegationVerified).toBe(true)

    const modePatch = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${memento.id}`,
      headers: { authorization: `Bearer ${orgJwt}` },
      payload: { distributionMode: 'delegated_mint' },
    })
    expect(modePatch.statusCode).toBe(200)
    expect(modePatch.json().contract.delegationVerified).toBe(false)

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/beats/contracts/${memento.id}`,
      headers: { authorization: `Bearer ${orgJwt}` },
    })
    expect(delRes.statusCode).toBe(204)
  })

  it('indexes ERC-721 Transfer logs alongside ERC-1155 in rpcLogReader without misreading 3-topic ERC-20 logs', async () => {
    const erc721 = new Interface(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)'])
    const erc20 = new Interface(['event Transfer(address indexed from, address indexed to, uint256 value)'])
    const topic = erc721.getEvent('Transfer')!.topicHash

    const fakeProvider = {
      getBlockNumber: async () => 100,
      getTransactionReceipt: async () => null,
      getLogs: async () => [
        // Valid 4-topic ERC-721 mint (tokenId = 42)
        {
          address: PIT_PASS_ADDR,
          blockNumber: 50,
          topics: [topic, zeroPadValue('0x0000000000000000000000000000000000000000', 32), zeroPadValue(VAULT_WALLET, 32), zeroPadValue('0x2a', 32)],
          data: '0x',
        },
        // 3-topic ERC-20 Transfer (must be ignored!)
        {
          address: PIT_PASS_ADDR,
          blockNumber: 51,
          topics: [erc20.getEvent('Transfer')!.topicHash, zeroPadValue(VAULT_WALLET, 32), zeroPadValue(VIRVI_MINTER, 32)],
          data: zeroPadValue('0x64', 32),
        },
      ],
    } as any

    const reader = rpcLogReader(fakeProvider)
    const events = await reader.transfers(PIT_PASS_ADDR, 1, 100)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      contract: PIT_PASS_ADDR.toLowerCase(),
      to: VAULT_WALLET,
      tokenId: 42n,
      value: 1n,
      blockNumber: 50,
    })
  })

  it('prepares customer-owned VirviBrandedBeat bytecode, registers deployed contracts via signed ownership proof, and never marks custom BEATs retired', async () => {
    const organizer = await createUser({ displayName: 'Branded Host' })
    const jwt = tokenFor(organizer)
    const adminWallet = Wallet.createRandom()

    // Temporarily configure a minter key if not set in test env
    const prevKey = process.env.BEAT_MINTER_KEY
    const { config } = await import('../src/config.js')
    const prevCfgKey = config.beats.minterKey
    if (!config.beats.minterKey) {
      config.beats.minterKey = '0x0000000000000000000000000000000000000000000000000000000000000001'
    }

    try {
      // 1. Prepare bytecode for customer-owned VirviBrandedBeat deployment (with deployerNonce -> contract-scoped baseUri)
      const prepRes = await app.inject({
        method: 'POST',
        url: '/api/beats/contracts/deploy-prepare',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          chain: 'polygon',
          collectionName: 'Roustan Live Memento',
          collectionSymbol: 'memento',
          adminAddress: adminWallet.address,
          deployerAddress: adminWallet.address,
          deployerNonce: 7,
        },
      })
      expect(prepRes.statusCode).toBe(200)
      const prep = prepRes.json().deployment
      expect(prep.chain).toBe('polygon')
      expect(prep.chainId).toBe(137)
      expect(prep.collectionName).toBe('Roustan Live Memento')
      expect(prep.collectionSymbol).toBe('MEMENTO')
      expect(prep.adminAddress.toLowerCase()).toBe(adminWallet.address.toLowerCase())
      expect(prep.predictedAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
      expect(prep.deployerNonce).toBe(7)
      expect(prep.baseUri).toContain(`/api/beats/metadata/polygon/${prep.predictedAddress.toLowerCase()}/`)
      expect(prep.deployData.startsWith('0x')).toBe(true)
      expect(prep.deployData.length).toBeGreaterThan(20_000)

      // 2. Register freshly deployed branded contract (requires linked wallet OR signed EIP-191 ownership proof)
      const brandedCaps = {
        canCreateTokenOnChain: true,
        canBatchMint: true,
        hasOnChainMintedGuard: true,
        hasReceiverGasGuard: true,
        supportsSoulbound: true,
        canCloseOnChain: true,
        supportsReissue: true,
        supportsAccessControl: true,
        metadataHostedBy: 'virvi' as const,
      }
      setBeatContractInspectorForTest(async (chain, address) =>
        makeExternalInspection({
          chain,
          address,
          origin: 'virvi_branded',
          standard: 'erc1155',
          name: 'Roustan Live Memento',
          symbol: 'MEMENTO',
          ownerAddress: adminWallet.address,
          recommendedDistributionMode: 'delegated_mint',
          recommendedMintSignature: 'mintTo(uint256,address[])',
          capabilities: brandedCaps,
          compensations: [],
          delegation: { minterRoleGranted: true, vaultApproved: null, vaultTokenBalance: null },
        }),
      )

      // Unverified registration without linked wallet or signature is rejected
      const unauthReg = await app.inject({
        method: 'POST',
        url: '/api/beats/contracts/register-deployed',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { chain: 'polygon', address: MEMENTO_ADDR, name: 'Roustan Live Memento' },
      })
      expect(unauthReg.statusCode).toBe(403)

      // Request ownership challenge and sign with the admin wallet
      const chalRes = await app.inject({
        method: 'POST',
        url: '/api/beats/contracts/ownership-challenge',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { chain: 'polygon', address: MEMENTO_ADDR },
      })
      expect(chalRes.statusCode).toBe(200)
      const expectedMsg = buildContractOwnershipMessage({ userId: organizer.id, chain: 'polygon', address: MEMENTO_ADDR })
      expect(chalRes.json().message).toBe(expectedMsg)
      const ownershipSignature = await adminWallet.signMessage(expectedMsg)

      const regRes = await app.inject({
        method: 'POST',
        url: '/api/beats/contracts/register-deployed',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          chain: 'polygon',
          address: MEMENTO_ADDR,
          name: 'Roustan Live Memento',
          ownershipSignature,
        },
      })
      expect(regRes.statusCode).toBe(201)
      const saved = regRes.json().contract
      expect(saved.origin).toBe('virvi_branded')
      expect(saved.delegationVerified).toBe(true)
      expect(saved.distributionMode).toBe('delegated_mint')

      // 3. Export self-hostable IPFS metadata bundle + public contract-scoped contract.json
      const expRes = await app.inject({
        method: 'GET',
        url: `/api/beats/contracts/${saved.id}/metadata-export`,
        headers: { authorization: `Bearer ${jwt}` },
      })
      expect(expRes.statusCode).toBe(200)
      expect(expRes.headers['cache-control']).toBe('private, no-store')
      expect(expRes.headers['content-disposition']).toBe('attachment; filename="virvi-contract-MEMENTO-metadata.json"')
      const bundle = expRes.json()
      expect(bundle.contract.address).toBe(MEMENTO_ADDR)
      expect(bundle.files['contract.json'].name).toBe('Roustan Live Memento')
      expect(bundle.files['contract.json'].symbol).toBe('MEMENTO')

      // 3b. Malicious on-chain symbol cannot inject into Content-Disposition filename header
      const { db } = await import('../src/db/connection.js')
      const { beatContracts } = await import('../src/db/schema.js')
      const { eq } = await import('drizzle-orm')
      await db.update(beatContracts).set({ symbol: 'EVIL"; filename="../pwn.html' }).where(eq(beatContracts.id, saved.id))
      const sanitizedRes = await app.inject({
        method: 'GET',
        url: `/api/beats/contracts/${saved.id}/metadata-export`,
        headers: { authorization: `Bearer ${jwt}` },
      })
      expect(sanitizedRes.statusCode).toBe(200)
      expect(sanitizedRes.headers['content-disposition']).toBe(
        'attachment; filename="virvi-contract-EVILfilenamepwnhtml-metadata.json"',
      )
      expect(sanitizedRes.headers['cache-control']).toBe('private, no-store')

      // 4. BEATs attached to custom/branded contracts are NEVER flagged as retired
      expect(
        beatRetired({
          chain: 'polygon',
          contractAddress: MEMENTO_ADDR,
          customContractId: saved.id,
        }),
      ).toBe(false)
    } finally {
      config.beats.minterKey = prevCfgKey
      if (prevKey === undefined) delete process.env.BEAT_MINTER_KEY
      else process.env.BEAT_MINTER_KEY = prevKey
    }
  })

  it('blocks vault_transfer -> delegated_mint privilege escalation, enforces vault/URL/uint256 validation, and sets private no-store', async () => {
    const holder = await createUser({ displayName: 'Token Holder' })
    const holderWallet = Wallet.createRandom().address
    const trueOwnerWallet = Wallet.createRandom().address
    await db.insert(userAuthMethods).values({
      userId: holder.id,
      type: 'wallet',
      identifier: holderWallet.toLowerCase(),
      metadata: { verified: true },
    })
    const holderJwt = tokenFor(holder)

    setBeatContractInspectorForTest(async (chain, address) =>
      makeExternalInspection({
        chain,
        address,
        ownerAddress: trueOwnerWallet,
        delegation: { minterRoleGranted: true, vaultApproved: true, vaultTokenBalance: '5' },
      }),
    )

    // 1. Holder legitimately imports contract in vault_transfer mode using their own holderWallet
    const imported = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${holderJwt}` },
      payload: {
        chain: 'polygon',
        address: MEMENTO_ADDR,
        distributionMode: 'vault_transfer',
        vaultWallet: holderWallet,
        defaultTokenId: '1',
      },
    })
    expect(imported.statusCode).toBe(201)
    expect(imported.headers['cache-control']).toBe('private, no-store')
    const contractId = imported.json().contract.id

    // 2. Holder attempts to escalate from vault_transfer -> delegated_mint without owning trueOwnerWallet
    const escalate = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${contractId}`,
      headers: { authorization: `Bearer ${holderJwt}` },
      payload: {
        distributionMode: 'delegated_mint',
        mintFunctionSignature: 'mint(address,uint256,uint256,bytes)',
      },
    })
    expect(escalate.statusCode).toBe(403)
    expect(escalate.json().error).toBe('ownership_proof_required')

    // 3. Clearing vaultWallet while staying in vault_transfer mode is rejected
    const clearVault = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${contractId}`,
      headers: { authorization: `Bearer ${holderJwt}` },
      payload: { vaultWallet: null },
    })
    expect(clearVault.statusCode).toBe(400)
    expect(clearVault.json().error).toBe('vault_wallet_required')

    // 4. Rejects uint256 overflow tokenId, http:// and credentialed override URLs
    const overflowId = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${contractId}`,
      headers: { authorization: `Bearer ${holderJwt}` },
      payload: { defaultTokenId: (1n << 256n).toString() },
    })
    expect(overflowId.statusCode).toBe(400)
    expect(overflowId.json().error).toBe('invalid_token_id')

    const httpImg = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${contractId}`,
      headers: { authorization: `Bearer ${holderJwt}` },
      payload: { metadataOverrides: { fallbackImageUrl: 'http://cdn.example/img.png' } },
    })
    expect(httpImg.statusCode).toBe(400)
    expect(httpImg.json().error).toBe('invalid_image_url')

    const credUrl = await app.inject({
      method: 'PATCH',
      url: `/api/beats/contracts/${contractId}`,
      headers: { authorization: `Bearer ${holderJwt}` },
      payload: { metadataOverrides: { externalUrl: 'https://user:pass@evil.example/a' } },
    })
    expect(credUrl.statusCode).toBe(400)
    expect(credUrl.json().error).toBe('invalid_url')

    // 5. GET /api/beats/contracts sends private, no-store
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${holderJwt}` },
    })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.headers['cache-control']).toBe('private, no-store')

    // 6. deploy-prepare rejects credentialed or oversized baseUri
    const { config } = await import('../src/config.js')
    const prevCfgKey = config.beats.minterKey
    if (!config.beats.minterKey) {
      config.beats.minterKey = '0x0000000000000000000000000000000000000000000000000000000000000001'
    }
    try {
      const badBase = await app.inject({
        method: 'POST',
        url: '/api/beats/contracts/deploy-prepare',
        headers: { authorization: `Bearer ${holderJwt}` },
        payload: {
          chain: 'polygon',
          collectionName: 'Test Event',
          collectionSymbol: 'TEST',
          adminAddress: holderWallet,
          baseUri: 'https://user:pass@evil.example/meta/',
        },
      })
      expect(badBase.statusCode).toBe(400)
      expect(badBase.json().error).toBe('invalid_base_uri')
    } finally {
      config.beats.minterKey = prevCfgKey
    }
  })
})
