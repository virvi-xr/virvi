'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useApi } from '@/lib/api'
import { shortAddr } from '@/lib/contracts'
import {
  CUSTOM_BEAT_CHAIN_IDS,
  connectBrowserWalletAddress,
  getBrowserWalletDeployContext,
  sendDeployBrandedBeatTx,
  sendRevokeVirviAccessTx,
  sendSetApprovalForAllTx,
  sendSetBaseUriTx,
  signOwnershipMessageInWallet,
  type BeatContractView,
  type ContractInspectionResult,
  type CustomBeatChain,
  type CustomBeatContractsListResponse,
  type CustomBeatDistributionMode,
} from '@/lib/beat-contracts'

export function CustomContractsSection() {
  const api = useApi()
  const [data, setData] = useState<CustomBeatContractsListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [wizardMode, setWizardMode] = useState<'import' | 'deploy'>('import')

  // Branded contract deployment state (customer-owned VirviBrandedBeat)
  const [deployChain, setDeployChain] = useState<CustomBeatChain>('polygon')
  const [deployName, setDeployName] = useState('')
  const [deploySymbol, setDeploySymbol] = useState('')
  const [deployAdmin, setDeployAdmin] = useState('')
  const [deployBaseUri, setDeployBaseUri] = useState('')
  const [deploying, setDeploying] = useState(false)
  const [deployStep, setDeployStep] = useState<string | null>(null)

  // Inspector / Import wizard state
  const [chain, setChain] = useState<CustomBeatChain>('polygon')
  const [address, setAddress] = useState('')
  const [tokenId, setTokenId] = useState('')
  const [vaultWallet, setVaultWallet] = useState('')
  const [inspecting, setInspecting] = useState(false)
  const [inspection, setInspection] = useState<ContractInspectionResult | null>(null)

  // Import configuration state (populated after inspection)
  const [customName, setCustomName] = useState('')
  const [distributionMode, setDistributionMode] = useState<CustomBeatDistributionMode>('vault_transfer')
  const [mintSig, setMintSig] = useState('')
  const [fallbackName, setFallbackName] = useState('')
  const [fallbackDescription, setFallbackDescription] = useState('')
  const [fallbackImageUrl, setFallbackImageUrl] = useState('')
  const [saving, setSaving] = useState(false)

  // Per-contract action state
  const [busyId, setBusyId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editFallbackName, setEditFallbackName] = useState('')
  const [editFallbackDesc, setEditFallbackDesc] = useState('')
  const [editFallbackImg, setEditFallbackImg] = useState('')
  const [editDefaultTokenId, setEditDefaultTokenId] = useState('')
  const [copiedMinter, setCopiedMinter] = useState(false)

  const loadContracts = useCallback(async () => {
    try {
      setError(null)
      const res = await api.listCustomBeatContracts()
      setData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load custom attendance token contracts.')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    void loadContracts()
  }, [loadContracts])

  async function handleInspect(e: FormEvent) {
    e.preventDefault()
    setInspecting(true)
    setError(null)
    setNotice(null)
    setInspection(null)
    try {
      const res = await api.inspectCustomBeatContract({
        chain,
        address: address.trim(),
        tokenId: tokenId.trim() || undefined,
        vaultWallet: vaultWallet.trim() || undefined,
      })
      const ins = res.inspection
      setInspection(ins)
      setCustomName(ins.name)
      setDistributionMode(ins.recommendedDistributionMode)
      setMintSig(
        ins.recommendedMintSignature ||
          (ins.standard === 'erc1155' ? 'mint(address,uint256,uint256,bytes)' : 'safeMint(address)'),
      )
      setFallbackName(ins.tokenPreview?.name ?? '')
      setFallbackDescription(ins.tokenPreview?.description ?? '')
      setFallbackImageUrl(ins.tokenPreview?.image ?? '')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to inspect contract on-chain.')
    } finally {
      setInspecting(false)
    }
  }

  async function handleImport(e: FormEvent) {
    e.preventDefault()
    if (!inspection) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const payload = {
        chain: inspection.chain,
        address: inspection.address,
        name: customName.trim() || inspection.name,
        distributionMode,
        mintFunctionSignature: distributionMode === 'delegated_mint' ? mintSig : undefined,
        vaultWallet: distributionMode === 'vault_transfer' ? vaultWallet.trim() : undefined,
        defaultTokenId: tokenId.trim() || undefined,
        metadataOverrides: {
          fallbackName: fallbackName.trim() || undefined,
          fallbackDescription: fallbackDescription.trim() || undefined,
          fallbackImageUrl: fallbackImageUrl.trim() || undefined,
        },
      }
      try {
        await api.importCustomBeatContract(payload)
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : ''
        if (!msg.includes('ownership') && !msg.includes('Link 0x')) throw firstErr
        const { message } = await api.getBeatContractOwnershipChallenge({
          chain: inspection.chain,
          address: inspection.address,
          vaultWallet: distributionMode === 'vault_transfer' ? vaultWallet.trim() : undefined,
        })
        const ownershipSignature = await signOwnershipMessageInWallet(message)
        await api.importCustomBeatContract({ ...payload, ownershipSignature })
      }
      setNotice(`Imported ${customName.trim() || inspection.name}! You can verify permissions and use it across your Virvi scenes.`)
      setInspection(null)
      setAddress('')
      setTokenId('')
      setVaultWallet('')
      await loadContracts()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save imported contract.')
    } finally {
      setSaving(false)
    }
  }

  async function handleApproveVaultInWallet(c: { chainId: number; address: string }, contractId?: string) {
    const operator = data?.virviMinterAddress
    if (!operator) {
      setError('Virvi dispenser address is not configured on this server.')
      return
    }
    setBusyId(contractId ?? 'inspect-approve')
    setError(null)
    setNotice(null)
    try {
      const txHash = await sendSetApprovalForAllTx({
        chainId: c.chainId,
        contractAddress: c.address,
        operatorAddress: operator,
      })
      setNotice(
        `Approval transaction submitted (${txHash.slice(0, 10)}…). Wait ~5 seconds for confirmation, then click Re-check Permissions.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Wallet approval was cancelled or failed.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleFillAdminFromWallet() {
    setError(null)
    try {
      const addr = await connectBrowserWalletAddress()
      setDeployAdmin(addr)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read wallet address.')
    }
  }

  async function handleDeployBranded(e: FormEvent) {
    e.preventDefault()
    setDeploying(true)
    setDeployStep('Connecting wallet and reading deployment nonce…')
    setError(null)
    setNotice(null)
    try {
      const targetChainId = CUSTOM_BEAT_CHAIN_IDS[deployChain]
      const { from: deployerAddress, nonce: deployerNonce } = await getBrowserWalletDeployContext(targetChainId)
      setDeployStep('Preparing verified VirviBrandedBeat bytecode…')
      const { deployment } = await api.prepareBrandedBeatDeploy({
        chain: deployChain,
        collectionName: deployName.trim(),
        collectionSymbol: deploySymbol.trim().toUpperCase(),
        adminAddress: deployAdmin.trim(),
        deployerAddress,
        deployerNonce,
        baseUri: deployBaseUri.trim() || undefined,
      })
      setDeployStep('Confirm the deployment transaction in your browser wallet…')
      const { txHash, contractAddress } = await sendDeployBrandedBeatTx({
        chainId: deployment.chainId,
        deployData: deployment.deployData,
      })
      // If another pending wallet transaction shifted the nonce mid-deploy, update baseURI to the actual address
      let syncedBaseUriNote = ''
      if (
        !deployBaseUri.trim() &&
        deployment.predictedAddress &&
        contractAddress.toLowerCase() !== deployment.predictedAddress.toLowerCase() &&
        deployerAddress.toLowerCase() === deployment.adminAddress.toLowerCase()
      ) {
        try {
          setDeployStep('Syncing contract-scoped metadata URI after nonce shift…')
          const actualBaseUri = deployment.baseUri.replace(
            deployment.predictedAddress.toLowerCase(),
            contractAddress.toLowerCase(),
          )
          await sendSetBaseUriTx({
            chainId: deployment.chainId,
            contractAddress,
            baseUri: actualBaseUri,
          })
        } catch {
          syncedBaseUriNote = ' Note: another wallet tx shifted your nonce — call setBaseURI to point metadata to the final contract address.'
        }
      }
      setDeployStep(`Confirmed (${txHash.slice(0, 10)}…). Verifying roles and registering on Virvi…`)
      try {
        await api.registerDeployedBrandedBeat({
          chain: deployment.chain,
          address: contractAddress,
          name: deployment.collectionName,
        })
      } catch (regErr) {
        const msg = regErr instanceof Error ? regErr.message : ''
        if (!msg.includes('ownership') && !msg.includes('Link 0x')) throw regErr
        setDeployStep('Sign the ownership proof in your browser wallet to finish registering…')
        const { message } = await api.getBeatContractOwnershipChallenge({
          chain: deployment.chain,
          address: contractAddress,
        })
        const ownershipSignature = await signOwnershipMessageInWallet(message)
        await api.registerDeployedBrandedBeat({
          chain: deployment.chain,
          address: contractAddress,
          name: deployment.collectionName,
          ownershipSignature,
        })
      }
      setNotice(
        `Deployed ${deployment.collectionName} (${deployment.collectionSymbol}) at ${contractAddress}! Your wallet is the sole owner/admin and Virvi is authorized as a revocable minter.${syncedBaseUriNote}`,
      )
      setDeployName('')
      setDeploySymbol('')
      setDeployBaseUri('')
      await loadContracts()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Branded contract deployment failed or was cancelled.')
    } finally {
      setDeploying(false)
      setDeployStep(null)
    }
  }

  async function handleRevokeAccess(c: BeatContractView) {
    const operator = data?.virviMinterAddress
    if (!operator) {
      setError('Virvi minter address is not configured on this server.')
      return
    }
    setBusyId(c.id)
    setError(null)
    setNotice(null)
    try {
      const txHash = await sendRevokeVirviAccessTx({
        chainId: c.chainId,
        contractAddress: c.address,
        operatorAddress: operator,
        mode: c.distributionMode,
      })
      setNotice(
        `Revocation transaction submitted (${txHash.slice(0, 10)}…). Wait ~5 seconds for confirmation, then click Re-check Permissions.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revocation transaction was cancelled or failed.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleVerify(id: string) {
    setBusyId(id)
    setError(null)
    setNotice(null)
    try {
      const res = await api.verifyCustomBeatContractDelegation(id)
      setNotice(
        res.contract.delegationVerified
          ? `Verified! Virvi is authorized to distribute tokens from ${res.contract.name}.`
          : res.contract.lastError || 'Delegation not detected on-chain yet.',
      )
      await loadContracts()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify delegation on-chain.')
    } finally {
      setBusyId(null)
    }
  }

  function startEdit(c: BeatContractView) {
    setEditingId(c.id)
    setEditDefaultTokenId(c.defaultTokenId ?? '')
    setEditFallbackName(c.metadataOverrides.fallbackName ?? '')
    setEditFallbackDesc(c.metadataOverrides.fallbackDescription ?? '')
    setEditFallbackImg(c.metadataOverrides.fallbackImageUrl ?? '')
  }

  async function handleSaveEdit(e: FormEvent, id: string) {
    e.preventDefault()
    setBusyId(id)
    setError(null)
    setNotice(null)
    try {
      await api.updateCustomBeatContract(id, {
        defaultTokenId: editDefaultTokenId.trim() || null,
        metadataOverrides: {
          fallbackName: editFallbackName.trim() || undefined,
          fallbackDescription: editFallbackDesc.trim() || undefined,
          fallbackImageUrl: editFallbackImg.trim() || undefined,
        },
      })
      setNotice('Updated fallback display traits and default token ID.')
      setEditingId(null)
      await loadContracts()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update contract settings.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleExportMetadata(c: BeatContractView) {
    setBusyId(c.id)
    setError(null)
    setNotice(null)
    try {
      const bundle = await api.exportCustomBeatContractMetadata(c.id)
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `virvi-contract-${(c.symbol || c.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-metadata.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      setNotice(`Exported self-hostable metadata JSON bundle for ${c.name}. Pin to IPFS or any web host anytime.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export metadata bundle.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(id: string, name: string) {
    setBusyId(id)
    setError(null)
    setNotice(null)
    try {
      await api.deleteCustomBeatContract(id)
      setNotice(`Removed ${name}.`)
      await loadContracts()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove contract.')
    } finally {
      setBusyId(null)
    }
  }

  async function copyMinterAddress() {
    if (!data?.virviMinterAddress) return
    try {
      await navigator.clipboard.writeText(data.virviMinterAddress)
      setCopiedMinter(true)
      setTimeout(() => setCopiedMinter(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  const contracts = data?.contracts ?? []
  const mintOptions = (data?.supportedMintSignatures ?? []).filter(
    (s) => !inspection || s.standard === inspection.standard,
  )

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl border border-emerald-800 bg-emerald-950/50 p-3.5 text-sm text-emerald-200">
          {notice}
        </p>
      )}

      {/* Intro + Virvi Dispenser Address */}
      <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-base font-semibold text-white">Custom &amp; Imported Attendance Token Contracts</h2>
            <p className="mt-1 text-xs leading-relaxed text-gray-300">
              Bring your own ERC-1155 or ERC-721 contract (like an event pass, attendance badge, or branded collection) so
              visitors can collect it automatically in your scenes just like a Virvi BEAT. Virvi inspects your contract
              on-chain, automatically compensates for missing BEAT safety traits, and never holds owner keys.{' '}
              <a href="/beat/custom/" className="text-cyan-400 underline-offset-2 hover:underline">
                Why use the BEAT template? Read the Custom BEATs guide →
              </a>
            </p>
          </div>
          {data?.virviMinterAddress && (
            <div className="rounded-xl border border-gray-800 bg-gray-950/80 px-3.5 py-2.5 text-xs">
              <p className="text-[10px] uppercase tracking-wide text-gray-400">Virvi Minter / Dispenser Address</p>
              <div className="mt-1 flex items-center gap-2">
                <code className="font-mono text-gray-200">{shortAddr(data.virviMinterAddress)}</code>
                <button
                  type="button"
                  onClick={copyMinterAddress}
                  className="rounded border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] font-medium text-gray-200 hover:bg-gray-700"
                >
                  {copiedMinter ? 'Copied ✓' : 'Copy'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Mode toggle: Import Existing vs Deploy Customer-Owned Branded Contract */}
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={() => setWizardMode('import')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              wizardMode === 'import'
                ? 'bg-blue-600 text-white'
                : 'border border-gray-700 bg-gray-950 text-gray-300 hover:text-white'
            }`}
          >
            Import Existing Contract
          </button>
          <button
            type="button"
            onClick={() => setWizardMode('deploy')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              wizardMode === 'deploy'
                ? 'bg-blue-600 text-white'
                : 'border border-gray-700 bg-gray-950 text-gray-300 hover:text-white'
            }`}
          >
            Deploy Branded Contract (Customer-Owned)
          </button>
        </div>
      </div>

      {/* Mode B: Deploy Customer-Owned VirviBrandedBeat from Organizer's Own Wallet */}
      {wizardMode === 'deploy' && (
        <form
          onSubmit={handleDeployBranded}
          className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-4 text-xs"
        >
          <div>
            <h3 className="text-sm font-semibold text-white">Deploy Your Own Branded Attendance Token Contract</h3>
            <p className="mt-0.5 text-xs text-gray-400">
              Deploys open-source <code className="font-mono text-gray-200">VirviBrandedBeat.sol</code> (ERC-1155 + ERC-6454
              soulbound option + receiver gas guard) straight from your browser wallet. Your wallet holds{' '}
              <strong className="text-gray-200">DEFAULT_ADMIN_ROLE</strong>; Virvi only receives revocable{' '}
              <strong className="text-gray-200">MINTER_ROLE</strong> and never holds owner keys.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <label htmlFor="dbd-chain" className="block text-gray-300">
                Network
              </label>
              <select
                id="dbd-chain"
                value={deployChain}
                onChange={(e) => setDeployChain(e.target.value as CustomBeatChain)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              >
                <option value="polygon">Polygon</option>
                <option value="base">Base</option>
                <option value="polygon-amoy">Polygon Amoy (Testnet)</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="dbd-name" className="block text-gray-300">
                Collection Name
              </label>
              <input
                id="dbd-name"
                type="text"
                required
                maxLength={64}
                value={deployName}
                onChange={(e) => setDeployName(e.target.value)}
                placeholder="e.g. Neon Festival Pass"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white placeholder-gray-500"
              />
            </div>
            <div>
              <label htmlFor="dbd-symbol" className="block text-gray-300">
                Symbol
              </label>
              <input
                id="dbd-symbol"
                type="text"
                required
                maxLength={16}
                value={deploySymbol}
                onChange={(e) => setDeploySymbol(e.target.value.toUpperCase())}
                placeholder="PASS"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono uppercase text-white placeholder-gray-500"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="dbd-admin" className="block text-gray-300">
                  Owner / Admin Wallet (or Safe Multisig)
                </label>
                <button
                  type="button"
                  onClick={handleFillAdminFromWallet}
                  className="text-[11px] font-medium text-blue-400 hover:text-blue-300"
                >
                  Use connected wallet
                </button>
              </div>
              <input
                id="dbd-admin"
                type="text"
                required
                value={deployAdmin}
                onChange={(e) => setDeployAdmin(e.target.value)}
                placeholder="0x…"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white placeholder-gray-500"
              />
            </div>
            <div>
              <label htmlFor="dbd-baseuri" className="block text-gray-300">
                Metadata Base URI (optional — defaults to Virvi; change anytime as owner)
              </label>
              <input
                id="dbd-baseuri"
                type="text"
                value={deployBaseUri}
                onChange={(e) => setDeployBaseUri(e.target.value)}
                placeholder="https://virvi.io/api/beats/metadata/ or ipfs://…/"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white placeholder-gray-500"
              />
            </div>
          </div>

          {deployStep && (
            <p role="status" className="rounded-lg border border-blue-800/70 bg-blue-950/40 px-3 py-2 text-blue-200">
              {deployStep}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={deploying}
              className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {deploying ? 'Deploying…' : 'Deploy Branded Contract from Wallet'}
            </button>
            <span className="text-[11px] text-gray-400">
              Paid directly in gas by your wallet (~3.3M gas, typically &lt;$0.05 on Polygon / Base).
            </span>
          </div>
        </form>
      )}

      {/* Step 1: On-Chain Inspector Form */}
      {wizardMode === 'import' && (
      <form
        onSubmit={handleInspect}
        className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-4 text-xs"
      >
        <div>
          <h3 className="text-sm font-semibold text-white">Import an Existing Contract</h3>
          <p className="mt-0.5 text-xs text-gray-400">
            Enter your contract address to auto-detect ERC-1155 / ERC-721 capabilities, token artwork, missing traits,
            and delegation status.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <label htmlFor="cbc-chain" className="block text-gray-300">
              Chain
            </label>
            <select
              id="cbc-chain"
              value={chain}
              onChange={(e) => setChain(e.target.value as CustomBeatChain)}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
            >
              <option value="polygon">Polygon</option>
              <option value="base">Base</option>
              <option value="polygon-amoy">Polygon Amoy (Testnet)</option>
            </select>
          </div>
          <div className="sm:col-span-3">
            <label htmlFor="cbc-address" className="block text-gray-300">
              Contract Address (0x…)
            </label>
            <input
              id="cbc-address"
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x…"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white placeholder-gray-500"
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="cbc-token-id" className="block text-gray-300">
              Sample / Default Token ID (optional, for ERC-1155 preview)
            </label>
            <input
              id="cbc-token-id"
              type="text"
              value={tokenId}
              onChange={(e) => setTokenId(e.target.value)}
              placeholder="e.g. 1"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white placeholder-gray-500"
            />
          </div>
          <div>
            <label htmlFor="cbc-vault" className="block text-gray-300">
              Holder / Vault Wallet (optional — for Pre-Minted Inventory mode)
            </label>
            <input
              id="cbc-vault"
              type="text"
              value={vaultWallet}
              onChange={(e) => setVaultWallet(e.target.value)}
              placeholder="0x… wallet holding pre-minted copies"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white placeholder-gray-500"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={inspecting || !address.trim()}
          className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
        >
          {inspecting ? 'Inspecting On-Chain…' : 'Inspect Contract On-Chain'}
        </button>
      </form>
      )}

      {/* Step 2: Inspection Result + Trait Fallbacks + Save */}
      {wizardMode === 'import' && inspection && (
        <form
          onSubmit={handleImport}
          className="rounded-2xl border border-blue-900/70 bg-gray-900/80 p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-white">{inspection.name}</h3>
                {inspection.symbol && (
                  <span className="font-mono text-xs text-gray-400">({inspection.symbol})</span>
                )}
                <span className="rounded-full border border-blue-800 bg-blue-950/70 px-2.5 py-0.5 font-mono text-[10px] uppercase text-blue-200">
                  {inspection.standard}
                </span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${
                    inspection.origin === 'virvi_branded'
                      ? 'border-emerald-700 bg-emerald-950/60 text-emerald-200'
                      : 'border-purple-700 bg-purple-950/60 text-purple-200'
                  }`}
                >
                  {inspection.origin === 'virvi_branded' ? 'VirviBeat Compatible' : 'External Contract'}
                </span>
              </div>
              <a
                href={inspection.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block font-mono text-[11px] text-blue-300 underline underline-offset-2 hover:text-white"
              >
                {inspection.address} ↗
              </a>
            </div>
            {inspection.tokenPreview?.image && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={inspection.tokenPreview.image}
                alt={inspection.tokenPreview.name || inspection.name}
                className="h-14 w-14 rounded-xl border border-gray-700 object-cover"
              />
            )}
          </div>

          {/* Capability Compensations */}
          {inspection.compensations.length > 0 && (
            <div className="rounded-xl border border-amber-900/60 bg-amber-950/20 p-3.5 space-y-1.5">
              <p className="font-semibold text-amber-200">
                How Virvi Compensates for Missing BEAT Traits
              </p>
              <ul className="list-disc pl-4 space-y-1 text-gray-300">
                {inspection.compensations.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Missing Metadata Warning */}
          {inspection.tokenPreview && inspection.tokenPreview.missingTraits.length > 0 && (
            <div className="rounded-xl border border-cyan-900/60 bg-cyan-950/20 p-3 text-cyan-100">
              Missing on-chain metadata traits detected:{' '}
              <strong className="text-white">{inspection.tokenPreview.missingTraits.join(', ')}</strong>. Fill in the
              Virvi fallback display fields below so your token renders cleanly in scenes and collections.
            </div>
          )}

          {/* Configuration fields */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="imp-name" className="block text-gray-300">
                Display Name in Virvi
              </label>
              <input
                id="imp-name"
                type="text"
                required
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              />
            </div>

            <div>
              <label htmlFor="imp-mode" className="block text-gray-300">
                Distribution Mode
              </label>
              <select
                id="imp-mode"
                value={distributionMode}
                onChange={(e) => setDistributionMode(e.target.value as CustomBeatDistributionMode)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              >
                <option value="vault_transfer">Pre-Minted Inventory (setApprovalForAll — works with any contract)</option>
                <option value="delegated_mint">Delegated Minting (grant MINTER_ROLE to Virvi)</option>
              </select>
            </div>
          </div>

          {distributionMode === 'delegated_mint' ? (
            <div className="space-y-2">
              <label htmlFor="imp-sig" className="block text-gray-300">
                Mint Function Signature
              </label>
              <select
                id="imp-sig"
                value={mintSig}
                onChange={(e) => setMintSig(e.target.value)}
                className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white"
              >
                {mintOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-gray-400">
                Status:{' '}
                {inspection.delegation.minterRoleGranted ? (
                  <span className="text-emerald-300">✓ Virvi minter holds MINTER_ROLE</span>
                ) : (
                  <span className="text-amber-300">
                    Grant MINTER_ROLE to {inspection.virviMinterAddress ?? 'Virvi minter'} on-chain (revocable anytime).
                  </span>
                )}
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-3.5 space-y-2">
              <label htmlFor="imp-vault" className="block text-gray-300">
                Holder / Vault Wallet Address (0x…)
              </label>
              <input
                id="imp-vault"
                type="text"
                required
                value={vaultWallet}
                onChange={(e) => setVaultWallet(e.target.value)}
                placeholder="0x…"
                className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-white"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-gray-400">
                  {inspection.delegation.vaultApproved ? (
                    <span className="text-emerald-300">✓ setApprovalForAll active</span>
                  ) : (
                    <span className="text-amber-300">Not approved yet — approve Virvi dispenser from your vault wallet</span>
                  )}
                  {inspection.delegation.vaultTokenBalance !== null && (
                    <> · Inventory: <strong className="text-white">{inspection.delegation.vaultTokenBalance}</strong></>
                  )}
                </span>
                {!inspection.delegation.vaultApproved && data?.virviMinterAddress && (
                  <button
                    type="button"
                    disabled={busyId === 'inspect-approve'}
                    onClick={() => handleApproveVaultInWallet(inspection)}
                    className="rounded-lg border border-blue-700 bg-blue-950/70 px-2.5 py-1 font-semibold text-blue-200 hover:bg-blue-900"
                  >
                    {busyId === 'inspect-approve' ? 'Waiting for wallet…' : 'Approve Virvi Dispenser in Wallet'}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Fallback Display Metadata (Compensating for Missing Traits) */}
          <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-950/50 p-3.5">
            <p className="font-semibold text-gray-200">Virvi Fallback Metadata (used if on-chain traits are missing)</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="imp-fb-name" className="block text-gray-300">
                  Fallback Token Title (optional)
                </label>
                <input
                  id="imp-fb-name"
                  type="text"
                  value={fallbackName}
                  onChange={(e) => setFallbackName(e.target.value)}
                  placeholder="e.g. Opening Night Badge"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-white"
                />
              </div>
              <div>
                <label htmlFor="imp-fb-img" className="block text-gray-300">
                  Fallback Image URL (https:// or ipfs://, optional)
                </label>
                <input
                  id="imp-fb-img"
                  type="text"
                  value={fallbackImageUrl}
                  onChange={(e) => setFallbackImageUrl(e.target.value)}
                  placeholder="https://… or ipfs://…"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-white"
                />
              </div>
            </div>
            <div>
              <label htmlFor="imp-fb-desc" className="block text-gray-300">
                Fallback Description (optional)
              </label>
              <textarea
                id="imp-fb-desc"
                rows={2}
                value={fallbackDescription}
                onChange={(e) => setFallbackDescription(e.target.value)}
                placeholder="Shown in scenes & collections if the external contract omits a description"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Imported Contract'}
            </button>
            <button
              type="button"
              onClick={() => setInspection(null)}
              className="rounded-lg bg-gray-800 px-3.5 py-2 text-gray-300 hover:bg-gray-700"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Saved Imported Contracts */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-white">Your Connected Contracts ({contracts.length})</h3>
        {loading ? (
          <div className="h-24 animate-pulse rounded-xl border border-gray-800 bg-gray-900/50" />
        ) : contracts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/40 p-6 text-center text-xs text-gray-400">
            No custom attendance token contracts imported yet. Paste any Polygon or Base ERC-1155 / ERC-721 address
            above to inspect and connect it.
          </div>
        ) : (
          contracts.map((c) => {
            const isBusy = busyId === c.id
            const isEditing = editingId === c.id
            return (
              <article key={c.id} className="rounded-2xl border border-gray-800 bg-gray-900/60 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-semibold text-white">{c.name}</h4>
                      {c.symbol && <span className="font-mono text-gray-400">({c.symbol})</span>}
                      <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 font-mono text-[10px] uppercase text-gray-200">
                        {c.standard} · {c.chain}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          c.delegationVerified
                            ? 'border-emerald-800 bg-emerald-950/60 text-emerald-300'
                            : 'border-amber-800 bg-amber-950/60 text-amber-200'
                        }`}
                      >
                        {c.delegationVerified ? 'Authorized ✓' : 'Pending Permission'}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-gray-400">
                      <a href={c.explorerUrl} target="_blank" rel="noreferrer" className="text-blue-300 hover:text-white underline">
                        {c.address} ↗
                      </a>
                      {' · '}
                      {c.distributionMode === 'vault_transfer'
                        ? `Vault transfer from ${c.vaultWallet ? shortAddr(c.vaultWallet) : 'unset'}`
                        : `Delegated mint (${c.mintFunctionSignature ?? 'custom'})`}
                      {c.defaultTokenId ? ` · Token #${c.defaultTokenId}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {c.distributionMode === 'vault_transfer' && !c.delegationVerified && data?.virviMinterAddress && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleApproveVaultInWallet(c, c.id)}
                        className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        Approve in Wallet
                      </button>
                    )}
                    {c.delegationVerified && data?.virviMinterAddress && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRevokeAccess(c)}
                        className="rounded-lg border border-amber-800/70 bg-amber-950/30 px-3 py-1.5 font-medium text-amber-200 hover:bg-amber-950/60 disabled:opacity-50"
                      >
                        Revoke Virvi Access
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleVerify(c.id)}
                      className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                    >
                      {isBusy ? 'Checking…' : 'Re-check Permissions'}
                    </button>
                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(c))}
                      className="rounded-lg border border-gray-800 bg-gray-950 px-3 py-1.5 text-gray-300 hover:border-gray-700 hover:text-white"
                    >
                      {isEditing ? 'Close' : 'Fallback Traits'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleExportMetadata(c)}
                      className="rounded-lg border border-gray-800 bg-gray-950 px-3 py-1.5 text-gray-300 hover:border-blue-700 hover:text-blue-200 disabled:opacity-50"
                    >
                      Export Metadata
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDelete(c.id, c.name)}
                      className="rounded-lg border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-gray-400 hover:border-red-800 hover:text-red-300 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </div>
                </div>

                {c.lastError && !c.delegationVerified && (
                  <p className="rounded-lg border border-amber-900/60 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200">
                    {c.lastError}
                  </p>
                )}

                {isEditing && (
                  <form
                    onSubmit={(e) => handleSaveEdit(e, c.id)}
                    className="space-y-3 rounded-xl border border-gray-800 bg-gray-950/80 p-3.5"
                  >
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`ed-tid-${c.id}`} className="block text-gray-300">
                          Default Token ID
                        </label>
                        <input
                          id={`ed-tid-${c.id}`}
                          type="text"
                          value={editDefaultTokenId}
                          onChange={(e) => setEditDefaultTokenId(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white"
                        />
                      </div>
                      <div>
                        <label htmlFor={`ed-name-${c.id}`} className="block text-gray-300">
                          Fallback Token Title
                        </label>
                        <input
                          id={`ed-name-${c.id}`}
                          type="text"
                          value={editFallbackName}
                          onChange={(e) => setEditFallbackName(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor={`ed-img-${c.id}`} className="block text-gray-300">
                        Fallback Image URL
                      </label>
                      <input
                        id={`ed-img-${c.id}`}
                        type="text"
                        value={editFallbackImg}
                        onChange={(e) => setEditFallbackImg(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor={`ed-desc-${c.id}`} className="block text-gray-300">
                        Fallback Description
                      </label>
                      <textarea
                        id={`ed-desc-${c.id}`}
                        rows={2}
                        value={editFallbackDesc}
                        onChange={(e) => setEditFallbackDesc(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isBusy}
                      className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      Save Settings
                    </button>
                  </form>
                )}
              </article>
            )
          })
        )}
      </section>
    </div>
  )
}
