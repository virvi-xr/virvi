'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useApi } from '@/lib/api'
import {
  sendBrowserWalletTx,
  shortAddr,
  type ContractsConfigResponse,
  type CreatorVaultKind,
  type CreatorVaultView,
  type SplitChain,
  type SplitContractSummary,
  type VaultOnChainState,
} from '@/lib/contracts'
import { ArrowUpRightIcon, CheckIcon, ContractsIcon, CopyIcon, PlusIcon, ShieldIcon } from '@/components/icons'
import { Breadcrumbs } from '@/components/ui'

const KIND_META: Record<
  CreatorVaultKind,
  { title: string; badge: string; accent: string; summary: string; cta: string }
> = {
  vesting: {
    title: 'Vesting & Streaming Retainer',
    badge: 'Linear Stream · 0% Fee',
    accent: 'border-cyan-900/70',
    summary:
      'Stream a monthly retainer to a scene maintainer or resident DJ (cancelable anytime), or lock an immutable team vesting schedule with optional cliff.',
    cta: 'Create Vesting / Retainer →',
  },
  auto_swap: {
    title: 'Auto-Swap Receiver (USDC)',
    badge: 'Uniswap V3 · Immutable',
    accent: 'border-emerald-900/70',
    summary:
      'Put this immutable address in front of any wallet or Virvi Split to swap incoming MANA, POL, or WETH straight into USDC via Uniswap V3 with slippage protection.',
    cta: 'Create Auto-Swap Receiver →',
  },
  prize_pool: {
    title: 'Pre-Funded Event Prize Pool',
    badge: 'Funder Refund Lock · Public Proof',
    accent: 'border-purple-900/70',
    summary:
      'Lock tournament or contest prizes on-chain before your event so attendees can verify the prize pool is real, then pay all winners in one transaction.',
    cta: 'Create Event Prize Pool →',
  },
  milestone_escrow: {
    title: 'Milestone Escrow / Commission',
    badge: 'Upfront Funded · Arbiter Safe',
    accent: 'border-amber-900/70',
    summary:
      'Lock funds upfront for 3D builds, wearables, or event production and release milestone-by-milestone with optional neutral arbiter dispute protection.',
    cta: 'Create Milestone Escrow →',
  },
}

interface MilestoneRow {
  key: string
  title: string
  amount: string
}

interface WinnerRow {
  key: string
  address: string
  amount: string
}

export const VAULT_KIND_LABELS: Record<CreatorVaultKind, string> = {
  vesting: KIND_META.vesting.title,
  auto_swap: KIND_META.auto_swap.title,
  prize_pool: KIND_META.prize_pool.title,
  milestone_escrow: KIND_META.milestone_escrow.title,
}

export default function CreatorVaultsWorkspace({
  config,
  availableSplits,
  initialCreateKind,
  initialVaultId,
  hideList = false,
  onBack,
  onVaultsChanged,
}: {
  config: ContractsConfigResponse | null
  availableSplits: SplitContractSummary[]
  initialCreateKind?: CreatorVaultKind | null
  initialVaultId?: string | null
  hideList?: boolean
  onBack?: () => void
  onVaultsChanged?: () => void
}) {
  const api = useApi()
  const [created, setCreated] = useState<CreatorVaultView[]>([])
  const [participating, setParticipating] = useState<CreatorVaultView[]>([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<CreatorVaultView | null>(null)
  const [chainState, setChainState] = useState<VaultOnChainState | null>(null)
  const [loadingChain, setLoadingChain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  // Creation wizard state
  const [createKind, setCreateKind] = useState<CreatorVaultKind | null>(initialCreateKind ?? null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [chain, setChain] = useState<SplitChain>('polygon')
  const [token, setToken] = useState('USDC')

  // Vesting fields
  const [payerInput, setPayerInput] = useState('')
  const [beneficiaryInput, setBeneficiaryInput] = useState('')
  const [durationDays, setDurationDays] = useState('90')
  const [cliffDays, setCliffDays] = useState('0')
  const [cancelable, setCancelable] = useState(true)
  const [targetAmount, setTargetAmount] = useState('1000')

  // Auto-swap fields
  const [swapRecipientInput, setSwapRecipientInput] = useState('')
  const [poolFee, setPoolFee] = useState('3000')

  // Prize pool fields
  const [organizerInput, setOrganizerInput] = useState('')
  const [funderInput, setFunderInput] = useState('')
  const [lockDays, setLockDays] = useState('14')
  const [eventTitle, setEventTitle] = useState('')
  const [linkedEventId, setLinkedEventId] = useState('')
  const [prizeTargetTotal, setPrizeTargetTotal] = useState('500')

  // Milestone escrow fields
  const [clientInput, setClientInput] = useState('')
  const [providerInput, setProviderInput] = useState('')
  const [arbiterInput, setArbiterInput] = useState('')
  const [milestones, setMilestones] = useState<MilestoneRow[]>([
    { key: 'm1', title: 'Concept & Approval', amount: '250' },
    { key: 'm2', title: 'Build & Review', amount: '500' },
    { key: 'm3', title: 'Final Delivery', amount: '250' },
  ])

  // Action inputs on deployed vaults
  const [fundAmount, setFundAmount] = useState('')
  const [manualDeployAddr, setManualDeployAddr] = useState('')
  const [swapMinOut, setSwapMinOut] = useState('1')
  const [winnerRows, setWinnerRows] = useState<WinnerRow[]>([{ key: 'w1', address: '', amount: '' }])
  const [resolveProviderAmt, setResolveProviderAmt] = useState('')
  const [resolveClientAmt, setResolveClientAmt] = useState('')

  useEffect(() => {
    if (initialCreateKind) setCreateKind(initialCreateKind)
  }, [initialCreateKind])

  const loadList = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.listCreatorVaults()
      setCreated(res.created)
      setParticipating(res.participating)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load creator vaults.')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    if (!hideList && !initialVaultId) {
      void loadList()
    } else {
      setLoading(false)
    }
  }, [loadList, hideList, initialVaultId])

  const loadVaultDetail = useCallback(
    async (vaultId: string) => {
      setError(null)
      try {
        const { vault } = await api.getCreatorVault(vaultId)
        setSelected(vault)
        if (vault.status === 'deployed') {
          setLoadingChain(true)
          try {
            const st = await api.getCreatorVaultChain(vault.id)
            setChainState(st)
          } finally {
            setLoadingChain(false)
          }
        } else {
          setChainState(null)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load contract details.')
      }
    },
    [api],
  )

  useEffect(() => {
    if (initialVaultId) {
      void loadVaultDetail(initialVaultId)
    }
  }, [initialVaultId, loadVaultDetail])

  async function resolveInput(raw: string): Promise<{ address: string; label: string }> {
    const clean = raw.trim()
    if (!clean) throw new Error('Enter a 0x wallet, .dcl.eth name, or .eth ENS name.')
    const res = await api.resolveContractRecipient(clean)
    return { address: res.address, label: res.inputLabel || clean }
  }

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 1600)
    } catch {
      // ignore clipboard errors
    }
  }

  async function handleCreateVault(e: FormEvent) {
    e.preventDefault()
    if (!createKind) return
    setError(null)
    setNotice(null)
    setBusy('create')
    try {
      let cfg: Record<string, unknown> = {}
      if (createKind === 'vesting') {
        const p = await resolveInput(payerInput)
        const b = await resolveInput(beneficiaryInput)
        cfg = {
          payer: p.address,
          beneficiary: b.address,
          beneficiaryLabel: b.label,
          durationDays: Number(durationDays),
          cliffDays: Number(cliffDays || 0),
          cancelable,
          targetAmount: targetAmount.trim(),
        }
      } else if (createKind === 'auto_swap') {
        const r = await resolveInput(swapRecipientInput)
        cfg = {
          recipient: r.address,
          recipientLabel: r.label,
          defaultPoolFee: Number(poolFee),
        }
      } else if (createKind === 'prize_pool') {
        const org = await resolveInput(organizerInput)
        const fun = funderInput.trim() ? await resolveInput(funderInput) : org
        cfg = {
          organizer: org.address,
          funder: fun.address,
          lockDays: Number(lockDays || 14),
          eventTitle: eventTitle.trim(),
          targetTotal: prizeTargetTotal.trim(),
        }
      } else {
        const cli = await resolveInput(clientInput)
        const prov = await resolveInput(providerInput)
        const arb = arbiterInput.trim() ? await resolveInput(arbiterInput) : null
        cfg = {
          client: cli.address,
          clientLabel: cli.label,
          provider: prov.address,
          providerLabel: prov.label,
          arbiter: arb?.address ?? '',
          arbiterLabel: arb?.label ?? '',
          milestones: milestones.map((m) => ({ title: m.title.trim(), amount: m.amount.trim().replace(/,/g, '') })),
        }
      }

      const { vault } = await api.createCreatorVault({
        kind: createKind,
        name: name.trim(),
        description: description.trim(),
        chain,
        token: createKind === 'auto_swap' ? 'USDC' : token,
        ...(createKind === 'prize_pool' && linkedEventId.trim() ? { linkedEventId: linkedEventId.trim() } : {}),
        config: cfg,
      })
      setCreateKind(null)
      setSelected(vault)
      setChainState(null)
      setNotice('Contract draft ready! Click "Deploy with Browser Wallet" below to publish it on-chain with 0% Virvi fee.')
      onVaultsChanged?.()
      if (!hideList) await loadList()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create contract draft.')
    } finally {
      setBusy(null)
    }
  }

  async function handleDeploySelected() {
    if (!selected?.deployTx) return
    setBusy('deploy')
    setError(null)
    setNotice(null)
    try {
      const res = await sendBrowserWalletTx({
        chain: selected.deployTx.chain,
        data: selected.deployTx.data,
        value: selected.deployTx.value,
      })
      if (res.contractAddress) {
        const { vault } = await api.confirmCreatorVaultDeploy(selected.id, {
          contractAddress: res.contractAddress,
          txHash: res.txHash,
        })
        setSelected(vault)
        setNotice(`Deployed on ${vault.chainLabel} at ${vault.contractAddress}!`)
        onVaultsChanged?.()
        if (!hideList) await loadList()
        await loadVaultDetail(vault.id)
      } else {
        setNotice(
          `Deployment tx submitted (${shortAddr(res.txHash)}). Paste the deployed contract address below once confirmed to link it.`,
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deployment failed or was rejected.')
    } finally {
      setBusy(null)
    }
  }

  async function handleManualConfirm() {
    if (!selected || !manualDeployAddr.trim()) return
    setBusy('confirm')
    setError(null)
    try {
      const { vault } = await api.confirmCreatorVaultDeploy(selected.id, {
        contractAddress: manualDeployAddr.trim(),
      })
      setSelected(vault)
      setManualDeployAddr('')
      setNotice('Verified on-chain bytecode and activated contract!')
      await loadList()
      await loadVaultDetail(vault.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify contract address on-chain.')
    } finally {
      setBusy(null)
    }
  }

  async function handleDirectCall(key: string, calldata: string, label: string) {
    if (!selected?.contractAddress) return
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const { txHash } = await sendBrowserWalletTx({
        chain: selected.chain,
        to: selected.contractAddress,
        data: calldata,
      })
      setNotice(`${label} submitted (${shortAddr(txHash)}). Refreshing on-chain state…`)
      setTimeout(() => void loadVaultDetail(selected.id), 4500)
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed.`)
    } finally {
      setBusy(null)
    }
  }

  async function handleEncodedAction(key: string, payload: Record<string, unknown>, label: string) {
    if (!selected?.contractAddress) return
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const enc = await api.encodeCreatorVaultAction(selected.id, payload)
      if (enc.approveTx) {
        setNotice(`Step 1/2: Approve ${selected.tokenSymbol} spending in your wallet…`)
        await sendBrowserWalletTx({
          chain: enc.chain,
          to: enc.approveTx.to,
          data: enc.approveTx.data,
          value: enc.approveTx.value,
        })
      }
      setNotice(enc.approveTx ? `Step 2/2: Confirm ${label} in your wallet…` : `Confirm ${label} in your wallet…`)
      const { txHash } = await sendBrowserWalletTx({
        chain: enc.chain,
        to: enc.to,
        data: enc.data,
        value: enc.value,
      })
      setNotice(`${label} submitted (${shortAddr(txHash)}). Refreshing on-chain state…`)
      setTimeout(() => void loadVaultDetail(selected.id), 5000)
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed.`)
    } finally {
      setBusy(null)
    }
  }

  const selectedChainCfg = config?.chains.find((c) => c.id === chain) ?? config?.chains[0]
  const deployedSplits = availableSplits.filter((s) => s.status === 'deployed' && s.primaryAddress)

  // ── Vault Detail Loading Placeholder (when opened directly via initialVaultId) ─
  if (initialVaultId && !selected) {
    return (
      <div className="space-y-4">
        {onBack && (
          <Breadcrumbs
            className="mb-0"
            crumbs={['Workspace', { label: 'Contracts', onClick: onBack }, 'Contract']}
          />
        )}
        {error ? (
          <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
            {error}
          </p>
        ) : (
          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            Loading contract details…
          </div>
        )}
      </div>
    )
  }

  // ── Vault Detail View ────────────────────────────────────────────────────
  if (selected) {
    const publicUrl =
      selected.shareToken && typeof window !== 'undefined'
        ? `${window.location.origin}/contracts/vault?t=${selected.shareToken}`
        : null

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Breadcrumbs
            className="mb-0"
            crumbs={
              onBack
                ? [
                    'Workspace',
                    {
                      label: 'Contracts',
                      onClick: () => {
                        setSelected(null)
                        setChainState(null)
                        setError(null)
                        setNotice(null)
                        onBack()
                      },
                    },
                    selected.name,
                  ]
                : [
                    'Workspace',
                    {
                      label: 'Vaults & Escrows',
                      onClick: () => {
                        setSelected(null)
                        setChainState(null)
                        setError(null)
                        setNotice(null)
                      },
                    },
                    selected.name,
                  ]
            }
          />
          <div className="flex items-center gap-2">
            {selected.status === 'deployed' && (
              <button
                type="button"
                disabled={loadingChain}
                onClick={() => void loadVaultDetail(selected.id)}
                className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
              >
                {loadingChain ? 'Refreshing…' : 'Refresh On-Chain'}
              </button>
            )}
            {selected.status === 'draft' && selected.isOwner && (
              <button
                type="button"
                disabled={busy === 'delete'}
                onClick={async () => {
                  setBusy('delete')
                  try {
                    await api.deleteCreatorVault(selected.id)
                    setSelected(null)
                    onVaultsChanged?.()
                    if (onBack) {
                      onBack()
                    } else if (!hideList) {
                      await loadList()
                    }
                  } finally {
                    setBusy(null)
                  }
                }}
                className="rounded-lg border border-red-900 bg-red-950/50 px-3 py-1.5 text-xs text-red-200 hover:bg-red-900/50"
              >
                Delete Draft
              </button>
            )}
          </div>
        </div>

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

        <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-cyan-800 bg-cyan-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200">
                  {KIND_META[selected.kind].title}
                </span>
                <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-[11px] text-gray-200">
                  {selected.chainLabel} · {selected.tokenSymbol}
                </span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    selected.status === 'deployed'
                      ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                      : 'border-amber-700 bg-amber-950/70 text-amber-200'
                  }`}
                >
                  {selected.status === 'deployed' ? 'Live On-Chain · Non-Custodial' : 'Draft · Ready to Deploy'}
                </span>
              </div>
              <h2 className="mt-2.5 text-xl font-bold text-white">{selected.name}</h2>
              {selected.description && <p className="mt-1 text-sm text-gray-400">{selected.description}</p>}
            </div>
            {selected.qrCodeDataUrl && (
              <img
                src={selected.qrCodeDataUrl}
                alt="Contract address QR code"
                className="h-24 w-24 rounded-xl border border-gray-700 bg-white p-1"
              />
            )}
          </div>

          {/* Draft 1-Click Deploy Panel */}
          {selected.status === 'draft' && selected.deployTx && (
            <div className="rounded-xl border border-blue-900/70 bg-blue-950/20 p-4 space-y-3">
              <p className="text-xs text-blue-100">
                <strong>Self-Deployed · $0 Virvi Fee:</strong> Deploy your audited, Foundry-verified{' '}
                <code className="font-mono">{selected.deployTx.contractName}</code> straight from your browser wallet on{' '}
                {selected.chainLabel}. You only pay network gas (~$0.01–$0.05). Virvi holds zero admin keys.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={busy === 'deploy'}
                  onClick={() => void handleDeploySelected()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {busy === 'deploy' ? 'Deploying in Wallet…' : `Deploy ${selected.deployTx.contractName} with Wallet`}
                </button>
              </div>
              <div className="pt-2 border-t border-blue-900/40 flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="text"
                  aria-label="Deployed contract address confirmation"
                  value={manualDeployAddr}
                  onChange={(e) => setManualDeployAddr(e.target.value)}
                  placeholder="Already deployed? Paste 0x contract address to verify…"
                  className="min-w-[260px] flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                />
                <button
                  type="button"
                  disabled={busy === 'confirm' || !manualDeployAddr.trim()}
                  onClick={() => void handleManualConfirm()}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                >
                  {busy === 'confirm' ? 'Verifying…' : 'Verify Address'}
                </button>
              </div>
            </div>
          )}

          {/* Deployed Contract Address & Public Verification Link */}
          {selected.status === 'deployed' && selected.contractAddress && (
            <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-950/70 p-4 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-gray-300">Contract Address:</span>
                <code className="break-all font-mono text-cyan-300">{selected.contractAddress}</code>
                <button
                  type="button"
                  onClick={() => copy(selected.contractAddress!, 'addr')}
                  className="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-800 px-2 py-1 text-[11px] text-gray-200 hover:bg-gray-700"
                >
                  {copiedKey === 'addr' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                  {copiedKey === 'addr' ? 'Copied' : 'Copy'}
                </button>
                {selected.explorerAddressUrl && (
                  <a
                    href={selected.explorerAddressUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-cyan-300 hover:underline"
                  >
                    Explorer <ArrowUpRightIcon size={12} />
                  </a>
                )}
              </div>
              {publicUrl && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-gray-300">Public Verification Link:</span>
                  <code className="truncate max-w-md font-mono text-indigo-300">{publicUrl}</code>
                  <button
                    type="button"
                    onClick={() => copy(publicUrl, 'pub')}
                    className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
                  >
                    {copiedKey === 'pub' ? 'Copied!' : 'Copy Public Proof URL'}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Live On-Chain Controls per Vault Kind */}
        {selected.status === 'deployed' && chainState && (
          <>
            {/* 1. VESTING / RETAINER */}
            {chainState.vesting && (
              <section className="rounded-2xl border border-cyan-900/70 bg-gray-900/70 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-white">Live Streaming / Vesting Progress</h3>
                  <span className="font-mono text-xs text-cyan-300">
                    {chainState.vesting.progressPercent.toFixed(1)}% Vested
                    {chainState.vesting.canceled ? ' · Canceled' : ''}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-gray-800">
                  <div
                    className="h-full bg-cyan-500 transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, chainState.vesting.progressPercent))}%` }}
                  />
                </div>
                <dl className="grid gap-3 sm:grid-cols-4 text-xs">
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                    <dt className="text-gray-400">Funded</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-white">
                      {chainState.vesting.formattedTotalDeposited} {selected.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                    <dt className="text-gray-400">Vested So Far</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-cyan-300">
                      {chainState.vesting.formattedVested} {selected.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                    <dt className="text-gray-400">Withdrawn</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-gray-200">
                      {chainState.vesting.formattedTotalWithdrawn} {selected.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                    <dt className="text-gray-400">Ready to Withdraw</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-emerald-300">
                      {chainState.vesting.formattedWithdrawable} {selected.tokenSymbol}
                    </dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label={`Fund amount in ${selected.tokenSymbol}`}
                      value={fundAmount}
                      onChange={(e) => setFundAmount(e.target.value)}
                      placeholder={`Amount (${selected.tokenSymbol})`}
                      className="w-36 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={busy !== null || !fundAmount.trim()}
                      onClick={() => void handleEncodedAction('fund', { action: 'fund', amount: fundAmount }, `Fund ${fundAmount} ${selected.tokenSymbol}`)}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      Fund Stream
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null || chainState.vesting.withdrawableWei === '0'}
                    onClick={() => void handleDirectCall('withdraw', chainState.vesting!.withdrawCalldata, 'Withdraw Vested Funds')}
                    className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    Withdraw {chainState.vesting.formattedWithdrawable} {selected.tokenSymbol}
                  </button>
                  {Boolean(selected.config.cancelable) && !chainState.vesting.canceled && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleDirectCall('cancel', chainState.vesting!.cancelCalldata, 'Cancel Retainer')}
                      className="rounded-lg border border-red-800 bg-red-950/50 px-3 py-1.5 text-xs text-red-200 hover:bg-red-900/50 disabled:opacity-50"
                    >
                      Cancel Retainer (Payer Only)
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* 2. AUTO-SWAP RECEIVER */}
            {chainState.autoSwap && (
              <section className="rounded-2xl border border-emerald-900/70 bg-gray-900/70 p-6 space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-white">Waiting Balances → Auto-Swap to {selected.tokenSymbol}</h3>
                  <p className="text-xs text-gray-400">
                    Swaps route through Uniswap V3 SwapRouter02 directly to immutable destination{' '}
                    <code className="font-mono text-emerald-300">{String(selected.config.recipient)}</code>.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <label htmlFor="swap-min-out" className="text-gray-300">
                    Minimum {selected.tokenSymbol} out (slippage protection):
                  </label>
                  <input
                    id="swap-min-out"
                    type="text"
                    value={swapMinOut}
                    onChange={(e) => setSwapMinOut(e.target.value)}
                    className="w-28 rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-1 font-mono text-xs text-white"
                  />
                </div>
                <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                  {chainState.autoSwap.balances.map((b) => (
                    <div key={b.address} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                      <div>
                        <span className="font-semibold text-white">{b.symbol}</span>
                        <span className="ml-2 font-mono text-gray-300">{b.formattedBalance}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {b.isTarget && b.forwardCalldata && b.balanceWei !== '0' && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleDirectCall(`fwd:${b.address}`, b.forwardCalldata!, `Forward ${b.symbol}`)}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            Forward {b.symbol}
                          </button>
                        )}
                        {!b.isTarget && b.balanceWei !== '0' && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              void handleEncodedAction(
                                `swap:${b.address}`,
                                { action: 'swapAndForward', inputToken: b.address, poolFee: 0, minAmountOut: swapMinOut },
                                `Swap ${b.symbol} → ${selected.tokenSymbol}`,
                              )
                            }
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            Swap to {selected.tokenSymbol}
                          </button>
                        )}
                        {b.balanceWei !== '0' && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleDirectCall(`res:${b.address}`, b.rescueCalldata, `Rescue ${b.symbol}`)}
                            className="rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                          >
                            Rescue (Recipient)
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 3. EVENT PRIZE POOL */}
            {chainState.prizePool && (
              <section className="rounded-2xl border border-purple-900/70 bg-gray-900/70 p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-white">Pre-Funded Prize Pool Vault</h3>
                    <p className="text-xs text-gray-400">
                      Funder refund lock active until{' '}
                      <strong className="text-purple-200">
                        {new Date(chainState.prizePool.refundAfter * 1000).toLocaleString()}
                      </strong>
                      . Funder cannot reclaim unallocated funds before this deadline; the named organizer wallet awards winners (use a Safe multisig for trust-minimized competitions).
                    </p>
                  </div>
                  <span className="rounded-full border border-emerald-700 bg-emerald-950/70 px-3 py-1 font-mono text-xs font-bold text-emerald-300">
                    Locked: {chainState.prizePool.formattedPrizeBalance} {selected.tokenSymbol}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label={`Fund prize pool in ${selected.tokenSymbol}`}
                    value={fundAmount}
                    onChange={(e) => setFundAmount(e.target.value)}
                    placeholder={`Deposit (${selected.tokenSymbol})`}
                    className="w-40 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={busy !== null || !fundAmount.trim()}
                    onClick={() => void handleEncodedAction('fund', { action: 'fund', amount: fundAmount }, `Deposit ${fundAmount} ${selected.tokenSymbol}`)}
                    className="rounded-lg bg-purple-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
                  >
                    Fund Prize Pool
                  </button>
                  {chainState.prizePool.refundUnlocked && chainState.prizePool.prizeBalanceWei !== '0' && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleDirectCall('refund', chainState.prizePool!.refundCalldata, 'Refund Unclaimed Prizes')}
                      className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                    >
                      Refund Unclaimed (Funder)
                    </button>
                  )}
                </div>

                {/* Award Winners Form */}
                <div className="rounded-xl border border-purple-900/50 bg-gray-950/70 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wide text-purple-300">
                      Award Winners (Organizer Only · 1 Tx)
                    </p>
                    <button
                      type="button"
                      onClick={() => setWinnerRows((p) => [...p, { key: `w-${Date.now()}`, address: '', amount: '' }])}
                      className="text-xs text-purple-300 hover:text-white"
                    >
                      + Add Winner
                    </button>
                  </div>
                  {winnerRows.map((w, idx) => (
                    <div key={w.key} className="grid gap-2 sm:grid-cols-[1fr,140px]">
                      <input
                        type="text"
                        aria-label={`Winner ${idx + 1} wallet address`}
                        value={w.address}
                        onChange={(e) =>
                          setWinnerRows((p) => p.map((x) => (x.key === w.key ? { ...x, address: e.target.value } : x)))
                        }
                        placeholder={`Winner #${idx + 1} (0x…)`}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-xs text-white"
                      />
                      <input
                        type="text"
                        aria-label={`Winner ${idx + 1} prize amount`}
                        value={w.amount}
                        onChange={(e) =>
                          setWinnerRows((p) => p.map((x) => (x.key === w.key ? { ...x, amount: e.target.value } : x)))
                        }
                        placeholder={`Amount (${selected.tokenSymbol})`}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-xs text-white"
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void handleEncodedAction(
                        'award',
                        {
                          action: 'awardWinners',
                          winners: winnerRows.filter((w) => w.address.trim() && w.amount.trim()),
                        },
                        'Award Winners',
                      )
                    }
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    Pay Winners On-Chain
                  </button>
                </div>
              </section>
            )}

            {/* 4. MILESTONE ESCROW */}
            {chainState.milestoneEscrow && (
              <section className="rounded-2xl border border-amber-900/70 bg-gray-900/70 p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-white">Commission Milestones</h3>
                    <p className="text-xs text-gray-400">
                      Locked: <strong className="text-white">{chainState.milestoneEscrow.formattedEscrowBalance}</strong> / Budget:{' '}
                      <strong className="text-white">{chainState.milestoneEscrow.formattedTotalBudget}</strong> {selected.tokenSymbol} · Released:{' '}
                      <strong className="text-emerald-300">{chainState.milestoneEscrow.formattedTotalReleased}</strong> {selected.tokenSymbol}
                    </p>
                  </div>
                  {chainState.milestoneEscrow.disputed && (
                    <span className="rounded-full border border-red-700 bg-red-950/70 px-3 py-1 text-xs font-semibold text-red-200">
                      Disputed · Awaiting Arbiter
                    </span>
                  )}
                  {chainState.milestoneEscrow.resolved && (
                    <span className="rounded-full border border-emerald-700 bg-emerald-950/70 px-3 py-1 text-xs font-semibold text-emerald-300">
                      Resolved
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label={`Fund escrow amount in ${selected.tokenSymbol}`}
                    value={fundAmount}
                    onChange={(e) => setFundAmount(e.target.value)}
                    placeholder={`Fund (${selected.tokenSymbol})`}
                    className="w-40 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={busy !== null || !fundAmount.trim()}
                    onClick={() => void handleEncodedAction('fund', { action: 'fund', amount: fundAmount }, `Fund Escrow ${fundAmount} ${selected.tokenSymbol}`)}
                    className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    Fund Escrow
                  </button>
                  {!chainState.milestoneEscrow.resolved && (
                    <>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleDirectCall('refund', chainState.milestoneEscrow!.refundCalldata, 'Provider Voluntary Refund')}
                        className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                      >
                        Refund Client (Provider)
                      </button>
                      {Boolean(selected.config.arbiter) && !chainState.milestoneEscrow.disputed && (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void handleDirectCall('dispute', chainState.milestoneEscrow!.raiseDisputeCalldata, 'Raise Dispute')}
                          className="rounded-lg border border-red-900 bg-red-950/50 px-3 py-1.5 text-xs text-red-200 hover:bg-red-900/50"
                        >
                          Raise Dispute
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                  {chainState.milestoneEscrow.milestones.map((m) => (
                    <div key={m.index} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                      <div>
                        <span className="font-mono text-amber-300">#{m.index + 1}</span>{' '}
                        <span className="font-semibold text-white">{m.title}</span>
                        <span className="ml-2 font-mono text-gray-300">
                          {m.amountDisplay} {selected.tokenSymbol}
                        </span>
                      </div>
                      {m.released ? (
                        <span className="rounded-full border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                          Released ✓
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busy !== null || chainState.milestoneEscrow!.disputed || chainState.milestoneEscrow!.resolved}
                          onClick={() => void handleDirectCall(`rel:${m.index}`, m.releaseCalldata, `Release Milestone #${m.index + 1}`)}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                        >
                          Release to Creator (Client)
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {chainState.milestoneEscrow.disputed && Boolean(selected.config.arbiter) && (
                  <div className="rounded-xl border border-red-900/60 bg-red-950/20 p-4 space-y-3 text-xs">
                    <p className="font-semibold text-red-200">
                      Arbiter Dispute Resolution (must sum to exact locked balance: {chainState.milestoneEscrow.formattedEscrowBalance} {selected.tokenSymbol})
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        aria-label="Arbiter payout to creator"
                        value={resolveProviderAmt}
                        onChange={(e) => setResolveProviderAmt(e.target.value)}
                        placeholder={`Amount to Creator (${selected.tokenSymbol})`}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-white"
                      />
                      <input
                        type="text"
                        aria-label="Arbiter refund to client"
                        value={resolveClientAmt}
                        onChange={(e) => setResolveClientAmt(e.target.value)}
                        placeholder={`Amount to Client (${selected.tokenSymbol})`}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-white"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void handleEncodedAction(
                          'resolve',
                          { action: 'resolveDispute', providerAmount: resolveProviderAmt || '0', clientAmount: resolveClientAmt || '0' },
                          'Resolve Dispute',
                        )
                      }
                      className="rounded-lg bg-amber-600 px-3.5 py-1.5 font-semibold text-white hover:bg-amber-500"
                    >
                      Execute Arbiter Ruling
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>
    )
  }

  // ── Creation Wizard Modal/Form ───────────────────────────────────────────
  if (createKind) {
    return (
      <form onSubmit={handleCreateVault} className="rounded-2xl border border-gray-800 bg-gray-900/80 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-cyan-300">
              {KIND_META[createKind].badge}
            </p>
            <h2 className="text-xl font-bold text-white">New {KIND_META[createKind].title}</h2>
          </div>
          <button
            type="button"
            onClick={() => setCreateKind(null)}
            className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
          >
            Cancel
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-lg border border-red-800 bg-red-950/50 p-3 text-xs text-red-200">
            {error}
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2 text-xs">
          <div>
            <label htmlFor="vault-name" className="block font-semibold text-gray-300">
              Contract Name
            </label>
            <input
              id="vault-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={`e.g. ${KIND_META[createKind].title}`}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="vault-chain" className="block font-semibold text-gray-300">
              Network
            </label>
            <select
              id="vault-chain"
              value={chain}
              onChange={(e) => setChain(e.target.value as SplitChain)}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
            >
              {(config?.chains ?? [{ id: 'polygon', label: 'Polygon' }, { id: 'base', label: 'Base' }]).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 text-xs">
          <div>
            <label htmlFor="vault-desc" className="block font-semibold text-gray-300">
              Description (optional)
            </label>
            <input
              id="vault-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Terms, deliverable summary, or event details"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="vault-token" className="block font-semibold text-gray-300">
              {createKind === 'auto_swap' ? 'Target Payout Token' : 'Token'}
            </label>
            <select
              id="vault-token"
              value={createKind === 'auto_swap' ? 'USDC' : token}
              onChange={(e) => setToken(e.target.value)}
              disabled={createKind === 'auto_swap'}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white disabled:opacity-70"
            >
              {(selectedChainCfg?.tokens ?? [{ symbol: 'USDC', name: 'USD Coin' }, { symbol: 'MANA', name: 'Decentraland MANA' }]).map(
                (t) => (
                  <option key={t.symbol} value={t.symbol}>
                    {t.symbol} — {t.name}
                  </option>
                ),
              )}
            </select>
          </div>
        </div>

        {/* Kind-specific form inputs */}
        {createKind === 'vesting' && (
          <div className="space-y-4 rounded-xl border border-cyan-900/60 bg-cyan-950/10 p-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="vest-payer" className="block font-semibold text-gray-300">
                  Payer Wallet (0x…, .dcl.eth, or .eth)
                </label>
                <input
                  id="vest-payer"
                  type="text"
                  required
                  value={payerInput}
                  onChange={(e) => setPayerInput(e.target.value)}
                  placeholder="0x… or studio.eth"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="vest-benef" className="block font-semibold text-gray-300">
                  Recipient / Team Member Wallet
                </label>
                <input
                  id="vest-benef"
                  type="text"
                  required
                  value={beneficiaryInput}
                  onChange={(e) => setBeneficiaryInput(e.target.value)}
                  placeholder="0x… or dj.dcl.eth"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="vest-days" className="block font-semibold text-gray-300">
                  Duration (Days)
                </label>
                <input
                  id="vest-days"
                  type="number"
                  min={1}
                  max={3650}
                  value={durationDays}
                  onChange={(e) => setDurationDays(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="vest-cliff" className="block font-semibold text-gray-300">
                  Cliff (Days, optional)
                </label>
                <input
                  id="vest-cliff"
                  type="number"
                  min={0}
                  max={3650}
                  value={cliffDays}
                  onChange={(e) => setCliffDays(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="vest-target" className="block font-semibold text-gray-300">
                  Planned Total ({token})
                </label>
                <input
                  id="vest-target"
                  type="text"
                  value={targetAmount}
                  onChange={(e) => setTargetAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white"
                />
              </div>
            </div>
            <label className="flex items-start gap-2.5 text-gray-200">
              <input
                type="checkbox"
                checked={cancelable}
                onChange={(e) => setCancelable(e.target.checked)}
                className="mt-0.5 rounded border-gray-600 bg-gray-900"
              />
              <span>
                <strong>Cancelable Streaming Retainer:</strong> Payer can stop the stream anytime — accrued funds up to that second go to the recipient, and unvested funds return to the payer. Uncheck for an <strong>immutable vesting lock</strong>.
              </span>
            </label>
          </div>
        )}

        {createKind === 'auto_swap' && (
          <div className="space-y-4 rounded-xl border border-emerald-900/60 bg-emerald-950/10 p-4 text-xs">
            <div>
              <label htmlFor="swap-recipient" className="block font-semibold text-gray-300">
                Immutable USDC Destination (Wallet OR Existing Split/Waterfall Address)
              </label>
              <input
                id="swap-recipient"
                type="text"
                required
                value={swapRecipientInput}
                onChange={(e) => setSwapRecipientInput(e.target.value)}
                placeholder="0x… or name.dcl.eth or pick one of your Splits below"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              />
              {deployedSplits.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {deployedSplits.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSwapRecipientInput(s.primaryAddress!)}
                      className="rounded-md border border-emerald-800 bg-emerald-950/50 px-2 py-1 text-[11px] text-emerald-200 hover:bg-emerald-900/50"
                    >
                      Use Split: {s.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label htmlFor="swap-fee" className="block font-semibold text-gray-300">
                Default Uniswap V3 Pool Fee Tier
              </label>
              <select
                id="swap-fee"
                value={poolFee}
                onChange={(e) => setPoolFee(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              >
                <option value="3000">0.30% (Standard — MANA/USDC, POL/USDC)</option>
                <option value="500">0.05% (High-liquidity — WETH/USDC)</option>
                <option value="10000">1.00% (Exotic pairs)</option>
              </select>
            </div>
          </div>
        )}

        {createKind === 'prize_pool' && (
          <div className="space-y-4 rounded-xl border border-purple-900/60 bg-purple-950/10 p-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="prize-org" className="block font-semibold text-gray-300">
                  Event Organizer Wallet (awards winners)
                </label>
                <input
                  id="prize-org"
                  type="text"
                  required
                  value={organizerInput}
                  onChange={(e) => setOrganizerInput(e.target.value)}
                  placeholder="0x… or host.dcl.eth"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="prize-funder" className="block font-semibold text-gray-300">
                  Sponsor / Funder Wallet (optional, defaults to Organizer)
                </label>
                <input
                  id="prize-funder"
                  type="text"
                  value={funderInput}
                  onChange={(e) => setFunderInput(e.target.value)}
                  placeholder="Leave blank if same as Organizer"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="prize-lock" className="block font-semibold text-gray-300">
                  Funder Refund Lock (Days)
                </label>
                <input
                  id="prize-lock"
                  type="number"
                  min={1}
                  max={365}
                  value={lockDays}
                  onChange={(e) => setLockDays(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="prize-total" className="block font-semibold text-gray-300">
                  Target Prize Pool ({token})
                </label>
                <input
                  id="prize-total"
                  type="text"
                  value={prizeTargetTotal}
                  onChange={(e) => setPrizeTargetTotal(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="prize-event" className="block font-semibold text-gray-300">
                  Event Name (shown on public proof)
                </label>
                <input
                  id="prize-event"
                  type="text"
                  value={eventTitle}
                  onChange={(e) => setEventTitle(e.target.value)}
                  placeholder="e.g. Virvi Build Jam"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div>
              <label htmlFor="prize-event-id" className="block font-semibold text-gray-300">
                Link to Virvi Event ID (optional UUID)
              </label>
              <input
                id="prize-event-id"
                type="text"
                value={linkedEventId}
                onChange={(e) => setLinkedEventId(e.target.value)}
                placeholder="Optional Virvi event UUID"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white"
              />
            </div>
          </div>
        )}

        {createKind === 'milestone_escrow' && (
          <div className="space-y-4 rounded-xl border border-amber-900/60 bg-amber-950/10 p-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="esc-client" className="block font-semibold text-gray-300">
                  Client / Brand Wallet
                </label>
                <input
                  id="esc-client"
                  type="text"
                  required
                  value={clientInput}
                  onChange={(e) => setClientInput(e.target.value)}
                  placeholder="0x… or brand.eth"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="esc-provider" className="block font-semibold text-gray-300">
                  Creator / Builder Wallet
                </label>
                <input
                  id="esc-provider"
                  type="text"
                  required
                  value={providerInput}
                  onChange={(e) => setProviderInput(e.target.value)}
                  placeholder="0x… or artist.dcl.eth"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="esc-arbiter" className="block font-semibold text-gray-300">
                  Neutral Arbiter Wallet (optional)
                </label>
                <input
                  id="esc-arbiter"
                  type="text"
                  value={arbiterInput}
                  onChange={(e) => setArbiterInput(e.target.value)}
                  placeholder="Optional dispute arbiter 0x…"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-amber-200">Ordered Milestones ({milestones.length})</span>
                <button
                  type="button"
                  onClick={() =>
                    setMilestones((p) => [...p, { key: `m-${Date.now()}`, title: `Milestone #${p.length + 1}`, amount: '' }])
                  }
                  className="inline-flex items-center gap-1 text-amber-300 hover:text-white"
                >
                  <PlusIcon size={12} /> Add Milestone
                </button>
              </div>
              {milestones.map((m, idx) => (
                <div key={m.key} className="grid gap-2 sm:grid-cols-[1fr,140px,auto]">
                  <input
                    type="text"
                    aria-label={`Milestone ${idx + 1} title`}
                    value={m.title}
                    onChange={(e) =>
                      setMilestones((p) => p.map((x) => (x.key === m.key ? { ...x, title: e.target.value } : x)))
                    }
                    placeholder={`Milestone #${idx + 1} deliverable`}
                    className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-white"
                  />
                  <input
                    type="text"
                    aria-label={`Milestone ${idx + 1} amount in ${token}`}
                    value={m.amount}
                    onChange={(e) =>
                      setMilestones((p) => p.map((x) => (x.key === m.key ? { ...x, amount: e.target.value } : x)))
                    }
                    placeholder={`Amount (${token})`}
                    className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-white"
                  />
                  <button
                    type="button"
                    disabled={milestones.length <= 1}
                    onClick={() => setMilestones((p) => p.filter((x) => x.key !== m.key))}
                    className="rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-gray-400 hover:text-red-300 disabled:opacity-40"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-gray-800">
          <button
            type="submit"
            disabled={busy === 'create'}
            className="rounded-lg bg-blue-600 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {busy === 'create' ? 'Preparing Bytecode…' : 'Continue to Deploy →'}
          </button>
        </div>
      </form>
    )
  }

  // ── Overview: 4 Vault Templates + User's Vaults ──────────────────────────
  const allVaults = [...created, ...participating]

  return (
    <div className="space-y-8">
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

      <section aria-labelledby="vault-templates-heading">
        <h2 id="vault-templates-heading" className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Non-Custodial Vault &amp; Escrow Templates ($0 Virvi Fee)
        </h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {(['vesting', 'auto_swap', 'prize_pool', 'milestone_escrow'] as const).map((k) => {
            const meta = KIND_META[k]
            return (
              <div
                key={k}
                className={`flex flex-col justify-between rounded-2xl border ${meta.accent} bg-gray-900/70 p-5`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-gray-700 bg-gray-950 text-cyan-300">
                      {k === 'prize_pool' ? <ShieldIcon size={18} /> : <ContractsIcon size={18} />}
                    </span>
                    <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      {meta.badge}
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">{meta.title}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">{meta.summary}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateKind(k)}
                  className="mt-4 w-full rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  {meta.cta}
                </button>
              </div>
            )
          })}
        </div>
      </section>

      {!hideList && (
      <section aria-labelledby="my-vaults-heading">
        <h2 id="my-vaults-heading" className="text-lg font-semibold text-white">
          Your Vaults, Prize Pools &amp; Escrows ({allVaults.length})
        </h2>
        {loading ? (
          <p className="mt-3 text-xs text-gray-400">Loading vaults…</p>
        ) : allVaults.length === 0 ? (
          <div className="mt-3 rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-xs text-gray-400">
            No vaults or escrows yet. Choose any template above to deploy a zero-fee, non-custodial smart contract directly from your wallet.
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            {allVaults.map((v) => (
              <div
                key={v.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900/70 px-5 py-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-white">{v.name}</span>
                    <span className="rounded-full border border-cyan-800 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                      {KIND_META[v.kind].title}
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
                      {v.chainLabel} · {v.tokenSymbol}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        v.status === 'deployed'
                          ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                          : 'border-amber-700 bg-amber-950/70 text-amber-200'
                      }`}
                    >
                      {v.status === 'deployed' ? 'Live On-Chain' : 'Draft'}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-gray-400">
                    {v.contractAddress ? v.contractAddress : 'Ready to deploy from your wallet'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadVaultDetail(v.id)}
                  className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  Open
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
      )}
    </div>
  )
}
