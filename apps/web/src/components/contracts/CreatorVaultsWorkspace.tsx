'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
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

const KIND_META_KEYS: Record<
  CreatorVaultKind,
  { titleKey: MessageKey; badgeKey: MessageKey; accent: string; summaryKey: MessageKey; ctaKey: MessageKey }
> = {
  vesting: {
    titleKey: 'contracts.vaultVestingTitle',
    badgeKey: 'contracts.vaultVestingBadge',
    accent: 'border-cyan-900/70',
    summaryKey: 'contracts.vaultVestingSummary',
    ctaKey: 'contracts.vaultVestingCta',
  },
  auto_swap: {
    titleKey: 'contracts.vaultSwapTitle',
    badgeKey: 'contracts.vaultSwapBadge',
    accent: 'border-emerald-900/70',
    summaryKey: 'contracts.vaultSwapSummary',
    ctaKey: 'contracts.vaultSwapCta',
  },
  prize_pool: {
    titleKey: 'contracts.vaultPrizeTitle',
    badgeKey: 'contracts.vaultPrizeBadge',
    accent: 'border-purple-900/70',
    summaryKey: 'contracts.vaultPrizeSummary',
    ctaKey: 'contracts.vaultPrizeCta',
  },
  milestone_escrow: {
    titleKey: 'contracts.vaultEscrowTitle',
    badgeKey: 'contracts.vaultEscrowBadge',
    accent: 'border-amber-900/70',
    summaryKey: 'contracts.vaultEscrowSummary',
    ctaKey: 'contracts.vaultEscrowCta',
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

export const VAULT_KIND_LABEL_KEYS: Record<CreatorVaultKind, MessageKey> = {
  vesting: KIND_META_KEYS.vesting.titleKey,
  auto_swap: KIND_META_KEYS.auto_swap.titleKey,
  prize_pool: KIND_META_KEYS.prize_pool.titleKey,
  milestone_escrow: KIND_META_KEYS.milestone_escrow.titleKey,
}

export const VAULT_KIND_LABELS: Record<CreatorVaultKind, string> = {
  vesting: 'Vesting & Streaming Retainer',
  auto_swap: 'Auto-Swap Receiver (USDC)',
  prize_pool: 'Pre-Funded Event Prize Pool',
  milestone_escrow: 'Milestone Escrow / Commission',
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
  const { t } = useI18n()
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
  const [milestones, setMilestones] = useState<MilestoneRow[]>(() => [
    { key: 'm1', title: t('contracts.vaultDefaultM1'), amount: '250' },
    { key: 'm2', title: t('contracts.vaultDefaultM2'), amount: '500' },
    { key: 'm3', title: t('contracts.vaultDefaultM3'), amount: '250' },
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
      setError(err instanceof Error ? err.message : t('contracts.vaultLoadErr'))
    } finally {
      setLoading(false)
    }
  }, [api, t])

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
        setError(err instanceof Error ? err.message : t('contracts.vaultDetailErr'))
      }
    },
    [api, t],
  )

  useEffect(() => {
    if (initialVaultId) {
      void loadVaultDetail(initialVaultId)
    }
  }, [initialVaultId, loadVaultDetail])

  async function resolveInput(raw: string): Promise<{ address: string; label: string }> {
    const clean = raw.trim()
    if (!clean) throw new Error(t('contracts.vaultResolvePrompt'))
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
      setNotice(t('contracts.vaultDraftReady'))
      onVaultsChanged?.()
      if (!hideList) await loadList()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.vaultCreateErr'))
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
        setNotice(t('contracts.vaultDeployed', { chain: vault.chainLabel, addr: vault.contractAddress ?? '' }))
        onVaultsChanged?.()
        if (!hideList) await loadList()
        await loadVaultDetail(vault.id)
      } else {
        setNotice(t('contracts.vaultDeploySubmitted', { tx: shortAddr(res.txHash) }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.vaultDeployErr'))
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
      setNotice(t('contracts.vaultManualVerified'))
      await loadList()
      await loadVaultDetail(vault.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.vaultManualErr'))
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
      setNotice(t('contracts.vaultActionSubmitted', { label, tx: shortAddr(txHash) }))
      setTimeout(() => void loadVaultDetail(selected.id), 4500)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.vaultActionFailed', { label }))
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
        setNotice(t('contracts.vaultStep1Approve', { token: selected.tokenSymbol }))
        await sendBrowserWalletTx({
          chain: enc.chain,
          to: enc.approveTx.to,
          data: enc.approveTx.data,
          value: enc.approveTx.value,
        })
      }
      setNotice(
        enc.approveTx
          ? t('contracts.vaultStep2Confirm', { label })
          : t('contracts.vaultConfirmWallet', { label }),
      )
      const { txHash } = await sendBrowserWalletTx({
        chain: enc.chain,
        to: enc.to,
        data: enc.data,
        value: enc.value,
      })
      setNotice(t('contracts.vaultActionSubmitted', { label, tx: shortAddr(txHash) }))
      setTimeout(() => void loadVaultDetail(selected.id), 5000)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.vaultActionFailed', { label }))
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
            crumbs={[
              t('contracts.crumbWorkspace'),
              { label: t('contracts.crumbContracts'), onClick: onBack },
              t('contracts.crumbContract'),
            ]}
          />
        )}
        {error ? (
          <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
            {error}
          </p>
        ) : (
          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            {t('contracts.vaultLoadingDetails')}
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
                    t('contracts.crumbWorkspace'),
                    {
                      label: t('contracts.crumbContracts'),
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
                    t('contracts.crumbWorkspace'),
                    {
                      label: t('contracts.crumbVaults'),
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
                {loadingChain ? t('contracts.refreshing') : t('contracts.refreshOnChain')}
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
                {t('contracts.deleteDraft')}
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
                  {t(KIND_META_KEYS[selected.kind].titleKey)}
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
                  {selected.status === 'deployed'
                    ? t('contracts.vaultLiveNonCustodial')
                    : t('contracts.vaultDraftReadyBadge')}
                </span>
              </div>
              <h2 className="mt-2.5 text-xl font-bold text-white">{selected.name}</h2>
              {selected.description && <p className="mt-1 text-sm text-gray-400">{selected.description}</p>}
            </div>
            {selected.qrCodeDataUrl && (
              <img
                src={selected.qrCodeDataUrl}
                alt={t('contracts.qrAlt')}
                className="h-24 w-24 rounded-xl border border-gray-700 bg-white p-1"
              />
            )}
          </div>

          {/* Draft 1-Click Deploy Panel */}
          {selected.status === 'draft' && selected.deployTx && (
            <div className="rounded-xl border border-blue-900/70 bg-blue-950/20 p-4 space-y-3">
              <p className="text-xs text-blue-100">
                <strong>{t('contracts.vaultSelfDeployStrong')}</strong> {t('contracts.vaultSelfDeploy1')}{' '}
                <code className="font-mono">{selected.deployTx.contractName}</code>{' '}
                {t('contracts.vaultSelfDeploy2', { chain: selected.chainLabel })}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={busy === 'deploy'}
                  onClick={() => void handleDeploySelected()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {busy === 'deploy'
                    ? t('contracts.vaultDeployingWallet')
                    : t('contracts.vaultDeployWithWallet', { name: selected.deployTx.contractName })}
                </button>
              </div>
              <div className="pt-2 border-t border-blue-900/40 flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="text"
                  aria-label={t('contracts.vaultManualAria')}
                  value={manualDeployAddr}
                  onChange={(e) => setManualDeployAddr(e.target.value)}
                  placeholder={t('contracts.vaultManualPlaceholder')}
                  className="min-w-[260px] flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                />
                <button
                  type="button"
                  disabled={busy === 'confirm' || !manualDeployAddr.trim()}
                  onClick={() => void handleManualConfirm()}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                >
                  {busy === 'confirm' ? t('contracts.vaultVerifying') : t('contracts.vaultVerifyAddr')}
                </button>
              </div>
            </div>
          )}

          {/* Deployed Contract Address & Public Verification Link */}
          {selected.status === 'deployed' && selected.contractAddress && (
            <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-950/70 p-4 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-gray-300">{t('contracts.vaultContractAddress')}</span>
                <code className="break-all font-mono text-cyan-300">{selected.contractAddress}</code>
                <button
                  type="button"
                  onClick={() => copy(selected.contractAddress!, 'addr')}
                  className="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-800 px-2 py-1 text-[11px] text-gray-200 hover:bg-gray-700"
                >
                  {copiedKey === 'addr' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                  {copiedKey === 'addr' ? t('contracts.copied') : t('contracts.copy')}
                </button>
                {selected.explorerAddressUrl && (
                  <a
                    href={selected.explorerAddressUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-cyan-300 hover:underline"
                  >
                    {t('contracts.explorer')} <ArrowUpRightIcon size={12} />
                  </a>
                )}
              </div>
              {publicUrl && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-gray-300">{t('contracts.vaultPublicVerifyLink')}</span>
                  <code className="truncate max-w-md font-mono text-indigo-300">{publicUrl}</code>
                  <button
                    type="button"
                    onClick={() => copy(publicUrl, 'pub')}
                    className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
                  >
                    {copiedKey === 'pub' ? t('contracts.copiedBang') : t('contracts.vaultCopyPublicProof')}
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
                  <h3 className="text-base font-semibold text-white">{t('contracts.vaultVestingProgressTitle')}</h3>
                  <span className="font-mono text-xs text-cyan-300">
                    {t('contracts.vaultVestedPct', { pct: chainState.vesting.progressPercent.toFixed(1) })}
                    {chainState.vesting.canceled ? t('contracts.vaultCanceledSuffix') : ''}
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
                    <dt className="text-gray-400">{t('contracts.vaultFunded')}</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-white">
                      {chainState.vesting.formattedTotalDeposited} {selected.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                    <dt className="text-gray-400">{t('contracts.vaultVestedSoFar')}</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-cyan-300">
                      {chainState.vesting.formattedVested} {selected.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                    <dt className="text-gray-400">{t('contracts.vaultWithdrawn')}</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-gray-200">
                      {chainState.vesting.formattedTotalWithdrawn} {selected.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                    <dt className="text-gray-400">{t('contracts.vaultReadyWithdraw')}</dt>
                    <dd className="mt-1 font-mono text-sm font-bold text-emerald-300">
                      {chainState.vesting.formattedWithdrawable} {selected.tokenSymbol}
                    </dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label={t('contracts.vaultFundAmtAria', { token: selected.tokenSymbol })}
                      value={fundAmount}
                      onChange={(e) => setFundAmount(e.target.value)}
                      placeholder={t('contracts.vaultAmtPlaceholder', { token: selected.tokenSymbol })}
                      className="w-36 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={busy !== null || !fundAmount.trim()}
                      onClick={() =>
                        void handleEncodedAction(
                          'fund',
                          { action: 'fund', amount: fundAmount },
                          t('contracts.vaultFundLabel', { amount: fundAmount, token: selected.tokenSymbol }),
                        )
                      }
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      {t('contracts.vaultFundStream')}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null || chainState.vesting.withdrawableWei === '0'}
                    onClick={() =>
                      void handleDirectCall('withdraw', chainState.vesting!.withdrawCalldata, t('contracts.vaultWithdrawLabel'))
                    }
                    className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {t('contracts.vaultWithdrawBtn', {
                      amount: chainState.vesting.formattedWithdrawable,
                      token: selected.tokenSymbol,
                    })}
                  </button>
                  {Boolean(selected.config.cancelable) && !chainState.vesting.canceled && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void handleDirectCall('cancel', chainState.vesting!.cancelCalldata, t('contracts.vaultCancelLabel'))
                      }
                      className="rounded-lg border border-red-800 bg-red-950/50 px-3 py-1.5 text-xs text-red-200 hover:bg-red-900/50 disabled:opacity-50"
                    >
                      {t('contracts.vaultCancelBtn')}
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* 2. AUTO-SWAP RECEIVER */}
            {chainState.autoSwap && (
              <section className="rounded-2xl border border-emerald-900/70 bg-gray-900/70 p-6 space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    {t('contracts.vaultSwapWaitingTitle', { token: selected.tokenSymbol })}
                  </h3>
                  <p className="text-xs text-gray-400">
                    {t('contracts.vaultSwapRouting')}{' '}
                    <code className="font-mono text-emerald-300">{String(selected.config.recipient)}</code>.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <label htmlFor="swap-min-out" className="text-gray-300">
                    {t('contracts.vaultSwapMinOut', { token: selected.tokenSymbol })}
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
                            onClick={() =>
                              void handleDirectCall(
                                `fwd:${b.address}`,
                                b.forwardCalldata!,
                                t('contracts.vaultForwardLabel', { symbol: b.symbol }),
                              )
                            }
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {t('contracts.vaultForwardLabel', { symbol: b.symbol })}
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
                                t('contracts.vaultSwapActionLabel', { from: b.symbol, to: selected.tokenSymbol }),
                              )
                            }
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {t('contracts.vaultSwapToBtn', { token: selected.tokenSymbol })}
                          </button>
                        )}
                        {b.balanceWei !== '0' && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              void handleDirectCall(
                                `res:${b.address}`,
                                b.rescueCalldata,
                                t('contracts.vaultRescueLabel', { symbol: b.symbol }),
                              )
                            }
                            className="rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                          >
                            {t('contracts.vaultRescueBtn')}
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
                    <h3 className="text-base font-semibold text-white">{t('contracts.vaultPrizeVaultTitle')}</h3>
                    <p className="text-xs text-gray-400">
                      {t('contracts.vaultPrizeLockPrefix')}{' '}
                      <strong className="text-purple-200">
                        {new Date(chainState.prizePool.refundAfter * 1000).toLocaleString()}
                      </strong>
                      {t('contracts.vaultPrizeLockSuffix')}
                    </p>
                  </div>
                  <span className="rounded-full border border-emerald-700 bg-emerald-950/70 px-3 py-1 font-mono text-xs font-bold text-emerald-300">
                    {t('contracts.vaultLockedAmt', {
                      amount: chainState.prizePool.formattedPrizeBalance,
                      token: selected.tokenSymbol,
                    })}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label={t('contracts.vaultPrizeFundAria', { token: selected.tokenSymbol })}
                    value={fundAmount}
                    onChange={(e) => setFundAmount(e.target.value)}
                    placeholder={t('contracts.vaultDepositPlaceholder', { token: selected.tokenSymbol })}
                    className="w-40 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={busy !== null || !fundAmount.trim()}
                    onClick={() =>
                      void handleEncodedAction(
                        'fund',
                        { action: 'fund', amount: fundAmount },
                        t('contracts.vaultDepositLabel', { amount: fundAmount, token: selected.tokenSymbol }),
                      )
                    }
                    className="rounded-lg bg-purple-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
                  >
                    {t('contracts.vaultFundPrizePool')}
                  </button>
                  {chainState.prizePool.refundUnlocked && chainState.prizePool.prizeBalanceWei !== '0' && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void handleDirectCall('refund', chainState.prizePool!.refundCalldata, t('contracts.vaultRefundUnclaimedLabel'))
                      }
                      className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                    >
                      {t('contracts.vaultRefundUnclaimedBtn')}
                    </button>
                  )}
                </div>

                {/* Award Winners Form */}
                <div className="rounded-xl border border-purple-900/50 bg-gray-950/70 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wide text-purple-300">
                      {t('contracts.vaultAwardWinnersTitle')}
                    </p>
                    <button
                      type="button"
                      onClick={() => setWinnerRows((p) => [...p, { key: `w-${Date.now()}`, address: '', amount: '' }])}
                      className="text-xs text-purple-300 hover:text-white"
                    >
                      {t('contracts.vaultAddWinner')}
                    </button>
                  </div>
                  {winnerRows.map((w, idx) => (
                    <div key={w.key} className="grid gap-2 sm:grid-cols-[1fr,140px]">
                      <input
                        type="text"
                        aria-label={t('contracts.vaultWinnerAddrAria', { n: String(idx + 1) })}
                        value={w.address}
                        onChange={(e) =>
                          setWinnerRows((p) => p.map((x) => (x.key === w.key ? { ...x, address: e.target.value } : x)))
                        }
                        placeholder={t('contracts.vaultWinnerAddrPlaceholder', { n: String(idx + 1) })}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-xs text-white"
                      />
                      <input
                        type="text"
                        aria-label={t('contracts.vaultWinnerAmtAria', { n: String(idx + 1) })}
                        value={w.amount}
                        onChange={(e) =>
                          setWinnerRows((p) => p.map((x) => (x.key === w.key ? { ...x, amount: e.target.value } : x)))
                        }
                        placeholder={t('contracts.vaultAmtPlaceholder', { token: selected.tokenSymbol })}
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
                        t('contracts.vaultAwardWinnersLabel'),
                      )
                    }
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {t('contracts.vaultPayWinnersBtn')}
                  </button>
                </div>
              </section>
            )}

            {/* 4. MILESTONE ESCROW */}
            {chainState.milestoneEscrow && (
              <section className="rounded-2xl border border-amber-900/70 bg-gray-900/70 p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-white">{t('contracts.vaultMilestonesTitle')}</h3>
                    <p className="text-xs text-gray-400">
                      {t('contracts.vaultMilestonesLocked')}{' '}
                      <strong className="text-white">{chainState.milestoneEscrow.formattedEscrowBalance}</strong>{' '}
                      {t('contracts.vaultMilestonesBudget')}{' '}
                      <strong className="text-white">{chainState.milestoneEscrow.formattedTotalBudget}</strong> {selected.tokenSymbol}{' '}
                      {t('contracts.vaultMilestonesReleased')}{' '}
                      <strong className="text-emerald-300">{chainState.milestoneEscrow.formattedTotalReleased}</strong> {selected.tokenSymbol}
                    </p>
                  </div>
                  {chainState.milestoneEscrow.disputed && (
                    <span className="rounded-full border border-red-700 bg-red-950/70 px-3 py-1 text-xs font-semibold text-red-200">
                      {t('contracts.vaultDisputedBadge')}
                    </span>
                  )}
                  {chainState.milestoneEscrow.resolved && (
                    <span className="rounded-full border border-emerald-700 bg-emerald-950/70 px-3 py-1 text-xs font-semibold text-emerald-300">
                      {t('contracts.vaultResolvedBadge')}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label={t('contracts.vaultEscrowFundAria', { token: selected.tokenSymbol })}
                    value={fundAmount}
                    onChange={(e) => setFundAmount(e.target.value)}
                    placeholder={t('contracts.vaultFundPlaceholder', { token: selected.tokenSymbol })}
                    className="w-40 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={busy !== null || !fundAmount.trim()}
                    onClick={() =>
                      void handleEncodedAction(
                        'fund',
                        { action: 'fund', amount: fundAmount },
                        t('contracts.vaultFundEscrowLabel', { amount: fundAmount, token: selected.tokenSymbol }),
                      )
                    }
                    className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {t('contracts.vaultFundEscrowBtn')}
                  </button>
                  {!chainState.milestoneEscrow.resolved && (
                    <>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void handleDirectCall('refund', chainState.milestoneEscrow!.refundCalldata, t('contracts.vaultVoluntaryRefundLabel'))
                        }
                        className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                      >
                        {t('contracts.vaultRefundClientBtn')}
                      </button>
                      {Boolean(selected.config.arbiter) && !chainState.milestoneEscrow.disputed && (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void handleDirectCall('dispute', chainState.milestoneEscrow!.raiseDisputeCalldata, t('contracts.vaultRaiseDispute'))
                          }
                          className="rounded-lg border border-red-900 bg-red-950/50 px-3 py-1.5 text-xs text-red-200 hover:bg-red-900/50"
                        >
                          {t('contracts.vaultRaiseDispute')}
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
                          {t('contracts.vaultReleasedCheck')}
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busy !== null || chainState.milestoneEscrow!.disputed || chainState.milestoneEscrow!.resolved}
                          onClick={() =>
                            void handleDirectCall(
                              `rel:${m.index}`,
                              m.releaseCalldata,
                              t('contracts.vaultReleaseMilestoneLabel', { n: String(m.index + 1) }),
                            )
                          }
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                        >
                          {t('contracts.vaultReleaseToCreator')}
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {chainState.milestoneEscrow.disputed && Boolean(selected.config.arbiter) && (
                  <div className="rounded-xl border border-red-900/60 bg-red-950/20 p-4 space-y-3 text-xs">
                    <p className="font-semibold text-red-200">
                      {t('contracts.vaultArbiterTitle', {
                        amount: chainState.milestoneEscrow.formattedEscrowBalance,
                        token: selected.tokenSymbol,
                      })}
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        aria-label={t('contracts.vaultArbiterCreatorAria')}
                        value={resolveProviderAmt}
                        onChange={(e) => setResolveProviderAmt(e.target.value)}
                        placeholder={t('contracts.vaultArbiterCreatorPlaceholder', { token: selected.tokenSymbol })}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-white"
                      />
                      <input
                        type="text"
                        aria-label={t('contracts.vaultArbiterClientAria')}
                        value={resolveClientAmt}
                        onChange={(e) => setResolveClientAmt(e.target.value)}
                        placeholder={t('contracts.vaultArbiterClientPlaceholder', { token: selected.tokenSymbol })}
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
                          t('contracts.vaultResolveDisputeLabel'),
                        )
                      }
                      className="rounded-lg bg-amber-600 px-3.5 py-1.5 font-semibold text-white hover:bg-amber-500"
                    >
                      {t('contracts.vaultExecuteRuling')}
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
    const kindTitle = t(KIND_META_KEYS[createKind].titleKey)
    return (
      <form onSubmit={handleCreateVault} className="rounded-2xl border border-gray-800 bg-gray-900/80 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-cyan-300">
              {t(KIND_META_KEYS[createKind].badgeKey)}
            </p>
            <h2 className="text-xl font-bold text-white">{t('contracts.vaultNewTitle', { kind: kindTitle })}</h2>
          </div>
          <button
            type="button"
            onClick={() => setCreateKind(null)}
            className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
          >
            {t('contracts.cancel')}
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
              {t('contracts.vaultContractName')}
            </label>
            <input
              id="vault-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('contracts.vaultContractNamePlaceholder', { kind: kindTitle })}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="vault-chain" className="block font-semibold text-gray-300">
              {t('contracts.vaultNetwork')}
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
              {t('contracts.vaultDescOptional')}
            </label>
            <input
              id="vault-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('contracts.vaultDescPlaceholder')}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="vault-token" className="block font-semibold text-gray-300">
              {createKind === 'auto_swap' ? t('contracts.vaultTargetPayoutToken') : t('contracts.vaultToken')}
            </label>
            <select
              id="vault-token"
              value={createKind === 'auto_swap' ? 'USDC' : token}
              onChange={(e) => setToken(e.target.value)}
              disabled={createKind === 'auto_swap'}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white disabled:opacity-70"
            >
              {(selectedChainCfg?.tokens ?? [{ symbol: 'USDC', name: 'USD Coin' }, { symbol: 'MANA', name: 'Decentraland MANA' }]).map(
                (tok) => (
                  <option key={tok.symbol} value={tok.symbol}>
                    {tok.symbol} — {tok.name}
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
                  {t('contracts.vaultPayerWallet')}
                </label>
                <input
                  id="vest-payer"
                  type="text"
                  required
                  value={payerInput}
                  onChange={(e) => setPayerInput(e.target.value)}
                  placeholder={t('contracts.vaultPayerPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="vest-benef" className="block font-semibold text-gray-300">
                  {t('contracts.vaultBeneficiaryWallet')}
                </label>
                <input
                  id="vest-benef"
                  type="text"
                  required
                  value={beneficiaryInput}
                  onChange={(e) => setBeneficiaryInput(e.target.value)}
                  placeholder={t('contracts.vaultBeneficiaryPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="vest-days" className="block font-semibold text-gray-300">
                  {t('contracts.vaultDurationDays')}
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
                  {t('contracts.vaultCliffDays')}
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
                  {t('contracts.vaultPlannedTotal', { token })}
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
                <strong>{t('contracts.vaultCancelableStrong')}</strong> {t('contracts.vaultCancelable1')}{' '}
                <strong>{t('contracts.vaultCancelable2')}</strong>.
              </span>
            </label>
          </div>
        )}

        {createKind === 'auto_swap' && (
          <div className="space-y-4 rounded-xl border border-emerald-900/60 bg-emerald-950/10 p-4 text-xs">
            <div>
              <label htmlFor="swap-recipient" className="block font-semibold text-gray-300">
                {t('contracts.vaultSwapDestLabel')}
              </label>
              <input
                id="swap-recipient"
                type="text"
                required
                value={swapRecipientInput}
                onChange={(e) => setSwapRecipientInput(e.target.value)}
                placeholder={t('contracts.vaultSwapDestPlaceholder')}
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
                      {t('contracts.vaultUseSplit', { name: s.name })}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label htmlFor="swap-fee" className="block font-semibold text-gray-300">
                {t('contracts.vaultPoolFeeLabel')}
              </label>
              <select
                id="swap-fee"
                value={poolFee}
                onChange={(e) => setPoolFee(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              >
                <option value="3000">{t('contracts.vaultPoolFee3000')}</option>
                <option value="500">{t('contracts.vaultPoolFee500')}</option>
                <option value="10000">{t('contracts.vaultPoolFee10000')}</option>
              </select>
            </div>
          </div>
        )}

        {createKind === 'prize_pool' && (
          <div className="space-y-4 rounded-xl border border-purple-900/60 bg-purple-950/10 p-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="prize-org" className="block font-semibold text-gray-300">
                  {t('contracts.vaultPrizeOrgLabel')}
                </label>
                <input
                  id="prize-org"
                  type="text"
                  required
                  value={organizerInput}
                  onChange={(e) => setOrganizerInput(e.target.value)}
                  placeholder={t('contracts.vaultPrizeOrgPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="prize-funder" className="block font-semibold text-gray-300">
                  {t('contracts.vaultPrizeFunderLabel')}
                </label>
                <input
                  id="prize-funder"
                  type="text"
                  value={funderInput}
                  onChange={(e) => setFunderInput(e.target.value)}
                  placeholder={t('contracts.vaultPrizeFunderPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="prize-lock" className="block font-semibold text-gray-300">
                  {t('contracts.vaultPrizeLockLabel')}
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
                  {t('contracts.vaultPrizeTotalLabel', { token })}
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
                  {t('contracts.vaultPrizeEventLabel')}
                </label>
                <input
                  id="prize-event"
                  type="text"
                  value={eventTitle}
                  onChange={(e) => setEventTitle(e.target.value)}
                  placeholder={t('contracts.vaultPrizeEventPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div>
              <label htmlFor="prize-event-id" className="block font-semibold text-gray-300">
                {t('contracts.vaultPrizeEventIdLabel')}
              </label>
              <input
                id="prize-event-id"
                type="text"
                value={linkedEventId}
                onChange={(e) => setLinkedEventId(e.target.value)}
                placeholder={t('contracts.vaultPrizeEventIdPlaceholder')}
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
                  {t('contracts.vaultClientWallet')}
                </label>
                <input
                  id="esc-client"
                  type="text"
                  required
                  value={clientInput}
                  onChange={(e) => setClientInput(e.target.value)}
                  placeholder={t('contracts.vaultClientPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="esc-provider" className="block font-semibold text-gray-300">
                  {t('contracts.vaultCreatorWallet')}
                </label>
                <input
                  id="esc-provider"
                  type="text"
                  required
                  value={providerInput}
                  onChange={(e) => setProviderInput(e.target.value)}
                  placeholder={t('contracts.vaultCreatorPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="esc-arbiter" className="block font-semibold text-gray-300">
                  {t('contracts.vaultArbiterWallet')}
                </label>
                <input
                  id="esc-arbiter"
                  type="text"
                  value={arbiterInput}
                  onChange={(e) => setArbiterInput(e.target.value)}
                  placeholder={t('contracts.vaultArbiterPlaceholder')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-amber-200">
                  {t('contracts.vaultOrderedMilestones', { count: String(milestones.length) })}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setMilestones((p) => [
                      ...p,
                      { key: `m-${Date.now()}`, title: t('contracts.vaultMilestoneN', { n: String(p.length + 1) }), amount: '' },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-amber-300 hover:text-white"
                >
                  <PlusIcon size={12} /> {t('contracts.vaultAddMilestone')}
                </button>
              </div>
              {milestones.map((m, idx) => (
                <div key={m.key} className="grid gap-2 sm:grid-cols-[1fr,140px,auto]">
                  <input
                    type="text"
                    aria-label={t('contracts.vaultMilestoneTitleAria', { n: String(idx + 1) })}
                    value={m.title}
                    onChange={(e) =>
                      setMilestones((p) => p.map((x) => (x.key === m.key ? { ...x, title: e.target.value } : x)))
                    }
                    placeholder={t('contracts.vaultMilestoneTitlePlaceholder', { n: String(idx + 1) })}
                    className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-white"
                  />
                  <input
                    type="text"
                    aria-label={t('contracts.vaultMilestoneAmtAria', { n: String(idx + 1), token })}
                    value={m.amount}
                    onChange={(e) =>
                      setMilestones((p) => p.map((x) => (x.key === m.key ? { ...x, amount: e.target.value } : x)))
                    }
                    placeholder={t('contracts.vaultAmtPlaceholder', { token })}
                    className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-white"
                  />
                  <button
                    type="button"
                    disabled={milestones.length <= 1}
                    onClick={() => setMilestones((p) => p.filter((x) => x.key !== m.key))}
                    className="rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-gray-400 hover:text-red-300 disabled:opacity-40"
                  >
                    {t('contracts.remove')}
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
            {busy === 'create' ? t('contracts.vaultPreparingBytecode') : t('contracts.vaultContinueDeploy')}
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
          {t('contracts.vaultTemplatesHeading')}
        </h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {(['vesting', 'auto_swap', 'prize_pool', 'milestone_escrow'] as const).map((k) => {
            const meta = KIND_META_KEYS[k]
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
                      {t(meta.badgeKey)}
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">{t(meta.titleKey)}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">{t(meta.summaryKey)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateKind(k)}
                  className="mt-4 w-full rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  {t(meta.ctaKey)}
                </button>
              </div>
            )
          })}
        </div>
      </section>

      {!hideList && (
      <section aria-labelledby="my-vaults-heading">
        <h2 id="my-vaults-heading" className="text-lg font-semibold text-white">
          {t('contracts.vaultYourVaultsHeading', { count: String(allVaults.length) })}
        </h2>
        {loading ? (
          <p className="mt-3 text-xs text-gray-400">{t('contracts.vaultLoadingVaults')}</p>
        ) : allVaults.length === 0 ? (
          <div className="mt-3 rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-xs text-gray-400">
            {t('contracts.vaultEmptyVaults')}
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
                      {t(KIND_META_KEYS[v.kind].titleKey)}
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
                      {v.status === 'deployed' ? t('contracts.vaultStatusLive') : t('contracts.vaultStatusDraft')}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-gray-400">
                    {v.contractAddress ? v.contractAddress : t('contracts.vaultReadyWallet')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadVaultDetail(v.id)}
                  className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  {t('contracts.open')}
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
