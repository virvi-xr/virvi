import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Interface, Wallet, ZeroAddress, zeroPadValue } from 'ethers'
import { db } from '../src/db/connection.js'
import { beatContracts, beatHoldings, userAuthMethods } from '../src/db/schema.js'
import {
  CustomBeatContractError,
  MAX_CUSTOM_ADMIN_GAS_LIMIT,
  MAX_CUSTOM_DISPENSE_GAS_LIMIT,
  buildCompensations,
  buildContractOwnershipMessage,
  closeEventOnCustomBeatContract,
  createEventOnCustomBeatContract,
  dispenseFromCustomBeatContract,
  setBeatContractInspectorForTest,
  setBeatCustomProviderForTest,
  type ContractInspectionResult,
} from '../src/beats/custom-contracts.js'
import { beatRetired } from '../src/beats/contract.js'
import { applyTransfers, rpcLogReader } from '../src/beats/holdings.js'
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
    setBeatCustomProviderForTest(null)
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
      metadata: { verified: true },
    })
    // Outsider having an unverified visitor wallet row for VAULT_WALLET must NEVER pass ownership verification
    await db.insert(userAuthMethods).values({
      userId: outsider.id,
      type: 'wallet',
      identifier: VAULT_WALLET.toLowerCase(),
      metadata: { verified: false },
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

      // Rejects boolean deployerNonce & ZeroAddress adminAddress
      const boolNonce = await app.inject({
        method: 'POST',
        url: '/api/beats/contracts/deploy-prepare',
        headers: { authorization: `Bearer ${holderJwt}` },
        payload: {
          chain: 'polygon',
          collectionName: 'Test Event',
          collectionSymbol: 'TEST',
          adminAddress: holderWallet,
          deployerNonce: true,
        },
      })
      expect(boolNonce.statusCode).toBe(400)
      expect(boolNonce.json().error).toBe('invalid_nonce')

      const zeroAdmin = await app.inject({
        method: 'POST',
        url: '/api/beats/contracts/deploy-prepare',
        headers: { authorization: `Bearer ${holderJwt}` },
        payload: {
          chain: 'polygon',
          collectionName: 'Test Event',
          collectionSymbol: 'TEST',
          adminAddress: ZeroAddress,
        },
      })
      expect(zeroAdmin.statusCode).toBe(400)
      expect(zeroAdmin.json().error).toBe('invalid_admin')
    } finally {
      config.beats.minterKey = prevCfgKey
    }
  })

  it('enforces relayer gas-limit ceilings, rejects API keys/ZeroAddress/invalid modes, and tolerates 256-bit tokenIds in holdings', async () => {
    const user = await createUser({ displayName: 'Security Host' })
    const jwt = tokenFor(user)
    const apiKeyJwt = tokenFor(user, { viaApiKey: true })

    // 1. API keys are rejected from managing custom BEAT contracts
    const apiKeyList = await app.inject({
      method: 'GET',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${apiKeyJwt}` },
    })
    expect(apiKeyList.statusCode).toBe(403)
    expect(apiKeyList.json().error).toBe('account_required')

    // 2. Rejects invalid distributionMode and ZeroAddress vaultWallet
    const badMode = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        chain: 'polygon',
        address: MEMENTO_ADDR,
        distributionMode: 'bogus_mode',
      },
    })
    expect(badMode.statusCode).toBe(400)
    expect(badMode.json().error).toBe('invalid_distribution_mode')

    const zeroVault = await app.inject({
      method: 'POST',
      url: '/api/beats/contracts',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        chain: 'polygon',
        address: MEMENTO_ADDR,
        distributionMode: 'vault_transfer',
        vaultWallet: ZeroAddress,
      },
    })
    expect(zeroVault.statusCode).toBe(400)
    expect(zeroVault.json().error).toBe('invalid_vault_wallet')

    // 3. Relayer gas-limit ceiling blocks gas-burning external contracts/receivers before broadcast
    const { config } = await import('../src/config.js')
    const prevCfgKey = config.beats.minterKey
    if (!config.beats.minterKey) {
      config.beats.minterKey = '0x0000000000000000000000000000000000000000000000000000000000000001'
    }

    let broadcastCalled = false
    const makeMockProvider = (estimatedGas: bigint) =>
      ({
        call: async () => zeroPadValue('0x00', 32), // balanceOf = 0, exists = false, closed = false
        getFeeData: async () => ({
          gasPrice: 30_000_000_000n,
          maxFeePerGas: 60_000_000_000n,
          maxPriorityFeePerGas: 30_000_000_000n,
        }),
        estimateGas: async () => estimatedGas,
        broadcastTransaction: async () => {
          broadcastCalled = true
          throw new Error('should not broadcast when gas exceeds ceiling')
        },
        getTransactionCount: async () => 1,
        getNetwork: async () => ({ chainId: 137n, name: 'polygon' }),
      }) as any

    const externalRow = {
      id: '00000000-0000-4000-8000-000000000001',
      ownerUserId: user.id,
      chain: 'polygon',
      address: MEMENTO_ADDR,
      addressLower: MEMENTO_ADDR.toLowerCase(),
      name: 'Gas Burner',
      symbol: 'BURN',
      origin: 'external_imported',
      standard: 'erc1155',
      distributionMode: 'delegated_mint',
      mintFunctionSignature: 'mint(address,uint256,uint256,bytes)',
      vaultWallet: null,
      defaultTokenId: '1',
      capabilities: {
        canCreateTokenOnChain: false,
        canBatchMint: false,
        hasOnChainMintedGuard: false,
        hasReceiverGasGuard: false,
        supportsSoulbound: false,
        canCloseOnChain: false,
        supportsReissue: false,
        supportsAccessControl: true,
        metadataHostedBy: 'external',
      },
      metadataOverrides: {},
      delegationVerified: true,
      delegationCheckedAt: new Date(),
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as typeof beatContracts.$inferSelect

    try {
      // ZeroAddress recipient & invalid tokenId rejected before touching RPC
      await expect(
        dispenseFromCustomBeatContract(externalRow, { toWallet: ZeroAddress, tokenId: '1' }),
      ).rejects.toMatchObject({ code: 'invalid_recipient', status: 400 })
      await expect(
        dispenseFromCustomBeatContract(externalRow, { toWallet: VAULT_WALLET, tokenId: 'not-a-number' }),
      ).rejects.toMatchObject({ code: 'invalid_token_id', status: 400 })

      // Excessive estimateGas exceeds MAX_CUSTOM_DISPENSE_GAS_LIMIT -> aborts before broadcast
      setBeatCustomProviderForTest(() => makeMockProvider(MAX_CUSTOM_DISPENSE_GAS_LIMIT))
      await expect(
        dispenseFromCustomBeatContract(externalRow, { toWallet: VAULT_WALLET, tokenId: '1' }),
      ).rejects.toSatisfy((err: unknown) => err instanceof CustomBeatContractError && err.code === 'gas_limit_exceeded')
      expect(broadcastCalled).toBe(false)

      // createEventOnCustomBeatContract & closeEventOnCustomBeatContract reject non-branded origin
      await expect(createEventOnCustomBeatContract(externalRow, '1', false)).rejects.toMatchObject({
        code: 'not_virvi_branded_contract',
        status: 400,
      })
      await expect(closeEventOnCustomBeatContract(externalRow, '1')).rejects.toMatchObject({
        code: 'not_virvi_branded_contract',
        status: 400,
      })

      // Branded contract with excessive admin gas is also blocked before broadcast
      const brandedRow = { ...externalRow, origin: 'virvi_branded' as const }
      setBeatCustomProviderForTest(() => makeMockProvider(MAX_CUSTOM_ADMIN_GAS_LIMIT))
      await expect(createEventOnCustomBeatContract(brandedRow, '1', false)).rejects.toMatchObject({
        code: 'gas_limit_exceeded',
        status: 502,
      })
      await expect(closeEventOnCustomBeatContract(brandedRow, '1')).rejects.toMatchObject({
        code: 'gas_limit_exceeded',
        status: 502,
      })
      expect(broadcastCalled).toBe(false)
    } finally {
      config.beats.minterKey = prevCfgKey
    }

    // 4. Holdings indexer tolerates malformed logs and >64-bit external ERC-721/1155 tokenIds without rolling back valid transfers
    const badProvider = {
      getBlockNumber: async () => 100,
      getTransactionReceipt: async () => null,
      getLogs: async () => [
        // Malformed TransferSingle log with truncated data (must not throw)
        {
          address: MEMENTO_ADDR,
          blockNumber: 50,
          topics: ['0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', zeroPadValue(VIRVI_MINTER, 32), zeroPadValue(ZeroAddress, 32), zeroPadValue(VAULT_WALLET, 32)],
          data: '0x1234',
        },
      ],
    } as any
    expect(await rpcLogReader(badProvider).transfers(MEMENTO_ADDR, 1, 100)).toEqual([])

    const huge256BitTokenId = 1n << 128n
    await applyTransfers('polygon', [
      { contract: MEMENTO_ADDR, tokenId: huge256BitTokenId, from: ZeroAddress, to: VAULT_WALLET, value: 1n, blockNumber: 50 },
      { contract: MEMENTO_ADDR, tokenId: 7n, from: ZeroAddress, to: VAULT_WALLET, value: 1n, blockNumber: 51 },
    ])
    const rows = await db.select().from(beatHoldings)
    expect(rows).toHaveLength(1)
    expect(rows[0].tokenId).toBe(7n)
  })
})
