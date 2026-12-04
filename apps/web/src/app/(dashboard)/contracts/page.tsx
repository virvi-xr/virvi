'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import {
  ArrowUpRightIcon,
  CheckIcon,
  ContractsIcon,
  CopyIcon,
  MedalIcon,
  PlusIcon,
  ShieldIcon,
  TrashIcon,
} from '@/components/icons'
import {
  formatUsd,
  sendBrowserDistributeTx,
  shortAddr,
  statusBadgeClasses,
  statusLabel,
  type ContractsConfigResponse,
  type ContractsListResponse,
  type SplitChain,
  type SplitChainStateResponse,
  type SplitContractDetail,
  type SplitContractSummary,
  type SplitTokenBalance,
} from '@/lib/contracts'

interface DraftRecipientRow {
  key: string
  rawInput: string
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  percent: string
  resolving: boolean
  error: string | null
}

function makeRow(percent = ''): DraftRecipientRow {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    rawInput: '',
    address: '',
    inputLabel: '',
    resolvedSource: 'address',
    percent,
    resolving: false,
    error: null,
  }
}

function parsePercentBpsClient(raw: string): number | null {
  const s = raw.trim().replace(/%$/, '').trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null
  const [w, f = ''] = s.split('.')
  const bps = Number.parseInt(w, 10) * 100 + Number.parseInt(f.padEnd(2, '0'), 10)
  if (!Number.isSafeInteger(bps) || bps < 1 || bps >= 10_000) return null
  return bps
}

function ContractsContent() {
  const api = useApi()
  const { user } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const selectedId = searchParams.get('id')
  const paymentQuery = searchParams.get('payment')

  const [config, setConfig] = useState<ContractsConfigResponse | null>(null)
  const [list, setList] = useState<ContractsListResponse | null>(null)
  const [detail, setDetail] = useState<SplitContractDetail | null>(null)
  const [chainState, setChainState] = useState<SplitChainStateResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingChain, setLoadingChain] = useState(false)
  const [customToken, setCustomToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [distributingToken, setDistributingToken] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState(false)

  // Wizard state
  const [wizardOpen, setWizardOpen] = useState(false)
  const [wizardStep, setWizardStep] = useState<'edit' | 'review'>('edit')
  const [draftName, setDraftName] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftChain, setDraftChain] = useState<SplitChain>('polygon')
  const [rows, setRows] = useState<DraftRecipientRow[]>([makeRow('50'), makeRow('50')])
  const [createdDraft, setCreatedDraft] = useState<SplitContractDetail | null>(null)
  const [confirmImmutable, setConfirmImmutable] = useState(false)

  const copyText = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600)
    } catch {
      // ignore clipboard errors
    }
  }, [])

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [cfg, lst] = await Promise.all([
        api.getContractsConfig(),
        api.listContracts(),
      ])
      setConfig(cfg)
      setList(lst)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Contracts')
    } finally {
      setLoading(false)
    }
  }, [api])

  const loadChainState = useCallback(
    async (contractId: string, tokenAddr?: string) => {
      setLoadingChain(true)
      try {
        const state = await api.getSplitContractChain(contractId, tokenAddr)
        setChainState(state)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to fetch on-chain balances')
      } finally {
        setLoadingChain(false)
      }
    },
    [api],
  )

  const loadDetail = useCallback(
    async (contractId: string) => {
      setLoading(true)
      setError(null)
      setChainState(null)
      try {
        const [cfg, res] = await Promise.all([
          api.getContractsConfig(),
          api.getSplitContract(contractId),
        ])
        setConfig(cfg)
        setDetail(res.contract)
        if (res.contract.status === 'deployed' && res.contract.contractAddress) {
          void loadChainState(res.contract.id)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load split contract')
        setDetail(null)
      } finally {
        setLoading(false)
      }
    },
    [api, loadChainState],
  )

  useEffect(() => {
    if (!user || user.trial) {
      setLoading(false)
      return
    }
    if (selectedId) {
      setWizardOpen(false)
      void loadDetail(selectedId)
    } else {
      setDetail(null)
      setChainState(null)
      void loadOverview()
    }
  }, [user, selectedId, loadDetail, loadOverview])

  useEffect(() => {
    if (paymentQuery === 'cancelled') {
      setNotice('Card checkout was cancelled. Your draft split is saved below if you want to finish deploying later.')
    } else if (paymentQuery && selectedId) {
      setNotice('Payment received — confirming on-chain deployment automatically…')
    }
  }, [paymentQuery, selectedId])

  useEffect(() => {
    if (!selectedId || !detail) return
    if (detail.status !== 'payment_pending' && detail.status !== 'deploying') return
    let ticks = 0
    const timer = window.setInterval(() => {
      ticks += 1
      if (ticks > 20) {
        window.clearInterval(timer)
        return
      }
      void api
        .getSplitContract(selectedId)
        .then((res) => {
          setDetail(res.contract)
          if (res.contract.status === 'deployed') {
            setNotice(`Deployed immutable split contract at ${res.contract.contractAddress}!`)
            void loadChainState(res.contract.id)
            window.clearInterval(timer)
          } else if (res.contract.status === 'failed') {
            window.clearInterval(timer)
          }
        })
        .catch(() => {})
    }, 3000)
    return () => window.clearInterval(timer)
  }, [selectedId, detail, api, loadChainState])

  const totalBps = useMemo(() => {
    let sum = 0
    for (const r of rows) {
      const bps = parsePercentBpsClient(r.percent)
      if (bps !== null) sum += bps
    }
    return sum
  }, [rows])

  const selectedChainCfg = useMemo(
    () => config?.chains.find((c) => c.id === draftChain) ?? config?.chains[0] ?? null,
    [config, draftChain],
  )

  async function resolveRow(rowKey: string, overrideInput?: string) {
    const target = rows.find((r) => r.key === rowKey)
    const raw = (overrideInput ?? target?.rawInput ?? '').trim()
    if (!raw) return

    setRows((prev) => prev.map((r) => (r.key === rowKey ? { ...r, resolving: true, error: null } : r)))
    try {
      const res = await api.resolveContractRecipient(raw)
      setRows((prev) =>
        prev.map((r) =>
          r.key === rowKey
            ? {
                ...r,
                address: res.address,
                inputLabel: res.inputLabel,
                resolvedSource: res.resolvedSource,
                resolving: false,
                error: null,
              }
            : r,
        ),
      )
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.key === rowKey
            ? {
                ...r,
                address: '',
                resolving: false,
                error: err instanceof Error ? err.message : 'Could not resolve recipient',
              }
            : r,
        ),
      )
    }
  }

  function splitEvenly() {
    const n = rows.length
    if (n < 2) return
    const baseBps = Math.floor(10_000 / n)
    const remainder = 10_000 - baseBps * n
    setRows((prev) =>
      prev.map((r, i) => ({
        ...r,
        percent: ((baseBps + (i < remainder ? 1 : 0)) / 100).toFixed(2),
      })),
    )
  }

  async function handleProceedToReview(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)

    if (draftName.trim().length < 2) {
      setError('Give your split contract a name (at least 2 characters).')
      return
    }
    if (rows.length < 2 || rows.length > 50) {
      setError('A split must have between 2 and 50 recipients.')
      return
    }

    // Resolve any rows that have rawInput typed but haven't been resolved yet
    const working = [...rows]
    for (let i = 0; i < working.length; i++) {
      if (!working[i].address && working[i].rawInput.trim()) {
        try {
          const res = await api.resolveContractRecipient(working[i].rawInput.trim())
          working[i] = {
            ...working[i],
            address: res.address,
            inputLabel: res.inputLabel,
            resolvedSource: res.resolvedSource,
            error: null,
          }
        } catch (err) {
          working[i] = {
            ...working[i],
            error: err instanceof Error ? err.message : 'Could not resolve recipient',
          }
          setRows(working)
          setError(`Recipient #${i + 1}: ${working[i].error}`)
          return
        }
      }
    }
    setRows(working)

    if (working.some((r) => !r.address)) {
      setError('Resolve every recipient to a valid 0x wallet address before continuing.')
      return
    }
    if (totalBps !== 10_000) {
      setError(`Percentages must add up to exactly 100.00% (currently ${(totalBps / 100).toFixed(2)}%).`)
      return
    }

    setBusyAction(true)
    try {
      const res = await api.createSplitContract({
        name: draftName.trim(),
        description: draftDescription.trim(),
        chain: draftChain,
        recipients: working.map((r) => ({
          address: r.address,
          percent: r.percent,
          inputLabel: r.inputLabel,
          resolvedSource: r.resolvedSource,
        })),
      })
      setCreatedDraft(res.contract)
      setConfirmImmutable(false)
      setWizardStep('review')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create split draft')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleDeploy(contract: SplitContractDetail, method: 'card' | 'credit') {
    if (!confirmImmutable) {
      setError('Check the confirmation box acknowledging that recipients and percentages can never be changed.')
      return
    }
    setBusyAction(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.checkoutSplitContract(contract.id, { method, confirmImmutable: true })
      if (res.kind === 'stripe_redirect') {
        window.location.href = res.url
        return
      }
      setNotice(`Deployed immutable split contract at ${res.contractAddress}!`)
      setWizardOpen(false)
      setCreatedDraft(null)
      router.push(`/contracts?id=${contract.id}`)
      void loadDetail(contract.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deployment failed')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleRetryDeploy(contractId: string) {
    setBusyAction(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.retrySplitContractDeploy(contractId)
      setNotice(`Split contract deployed at ${res.contractAddress}!`)
      await loadDetail(contractId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleDeleteDraft(contractId: string) {
    setBusyAction(true)
    setError(null)
    try {
      await api.deleteSplitContract(contractId)
      setNotice('Draft split deleted.')
      router.push('/contracts')
      await loadOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete draft')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleDistribute(bal: SplitTokenBalance) {
    if (!detail?.contractAddress) return
    setDistributingToken(bal.address)
    setError(null)
    setNotice(null)
    try {
      const { txHash } = await sendBrowserDistributeTx({
        chain: detail.chain,
        contractAddress: detail.contractAddress,
        calldata: bal.distributeCalldata,
      })
      setNotice(`Distribute transaction submitted (${shortAddr(txHash)})! Balances will update once confirmed on-chain.`)
      setTimeout(() => {
        void loadChainState(detail.id, customToken)
      }, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit Distribute transaction')
    } finally {
      setDistributingToken(null)
    }
  }

  function openNewSplitWizard() {
    setError(null)
    setNotice(null)
    setDraftName('')
    setDraftDescription('')
    setDraftChain('polygon')
    setRows([makeRow('50'), makeRow('50')])
    setCreatedDraft(null)
    setConfirmImmutable(false)
    setWizardStep('edit')
    setWizardOpen(true)
  }

  if (user?.trial) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <h1 className="text-2xl font-bold text-white">Contracts</h1>
        <div className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 text-sm text-gray-300">
          Create a free Virvi account to deploy immutable revenue-sharing split contracts on Polygon and Base.
        </div>
      </div>
    )
  }

  // ── Detail View (/contracts?id=<uuid>) ───────────────────────────────────
  if (selectedId) {
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/contracts" className="text-sm text-gray-400 underline underline-offset-2 hover:text-white">
            ← Back to Contracts
          </Link>
          {detail?.canDelete && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => handleDeleteDraft(detail.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/50 disabled:opacity-50"
            >
              <TrashIcon size={14} /> Delete Draft
            </button>
          )}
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

        {loading || !detail ? (
          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            {loading ? 'Loading split contract…' : 'Split contract not found.'}
          </div>
        ) : (
          <>
            {/* Header Card */}
            <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClasses(detail.status)}`}>
                      {statusLabel(detail.status)}
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-xs font-medium text-gray-200">
                      {detail.chainLabel}
                    </span>
                    <span className="rounded-full border border-cyan-800/80 bg-cyan-950/50 px-2.5 py-0.5 text-xs font-medium text-cyan-200">
                      0xSplits v2.2 · Immutable · 0% Virvi Cut
                    </span>
                    {detail.mySharePercent && (
                      <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2.5 py-0.5 text-xs font-medium text-purple-200">
                        Your Share: {detail.mySharePercent}%
                      </span>
                    )}
                  </div>
                  <h1 className="mt-3 text-2xl font-bold text-white">{detail.name}</h1>
                  {detail.description && <p className="mt-1 text-sm text-gray-400">{detail.description}</p>}
                </div>
                {detail.canRetryDeploy && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => handleRetryDeploy(detail.id)}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {busyAction ? 'Retrying…' : 'Retry On-Chain Deploy'}
                  </button>
                )}
              </div>

              {detail.deployError && (
                <p className="mt-4 rounded-xl border border-red-800/70 bg-red-950/30 p-3 text-xs text-red-200">
                  Last deploy error: {detail.deployError}
                </p>
              )}

              {/* Unpaid Draft Checkout Box */}
              {(detail.status === 'draft' || (detail.status === 'failed' && !detail.canRetryDeploy)) && detail.role !== 'recipient' && (
                <div className="mt-5 rounded-xl border border-amber-800/70 bg-amber-950/20 p-4 space-y-4">
                  <p className="text-xs leading-relaxed text-amber-200">
                    <strong>Warning — Immutable once deployed:</strong> Recipients and percentages can never be changed,
                    and neither Virvi nor you will have an admin key to alter or freeze this split. Deployment fee:{' '}
                    <strong className="text-white">{formatUsd(detail.quote.amountCents)}</strong> (Virvi takes 0% of funds received).
                  </p>
                  <label className="flex items-start gap-2.5 text-xs text-gray-200">
                    <input
                      type="checkbox"
                      checked={confirmImmutable}
                      onChange={(e) => setConfirmImmutable(e.target.checked)}
                      className="mt-0.5 rounded border-gray-600 bg-gray-900"
                    />
                    <span>I have verified every recipient wallet and percentage and understand this split is permanent.</span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {detail.quote.isTestnet ? (
                      <button
                        type="button"
                        disabled={busyAction || !confirmImmutable}
                        onClick={() => handleDeploy(detail, 'credit')}
                        className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {busyAction ? 'Deploying…' : 'Deploy Free on Base Sepolia'}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busyAction || !confirmImmutable || (config?.creditCents ?? 0) < detail.quote.amountCents}
                          onClick={() => handleDeploy(detail, 'credit')}
                          className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {busyAction
                            ? 'Deploying…'
                            : `Deploy with Virvi Credit (${formatUsd(config?.creditCents ?? 0)} available)`}
                        </button>
                        {config?.cardCheckoutEnabled && (
                          <button
                            type="button"
                            disabled={busyAction || !confirmImmutable}
                            onClick={() => handleDeploy(detail, 'card')}
                            className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700 disabled:opacity-50"
                          >
                            Pay {formatUsd(detail.quote.amountCents)} by Card (Stripe)
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Deployed Address, QR Code & Usage Guide */}
              {detail.status === 'deployed' && detail.contractAddress && (
                <div className="mt-6 grid gap-5 lg:grid-cols-[1fr,220px]">
                  <div className="space-y-4">
                    <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                        Split Contract Address ({detail.chainLabel})
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <code className="break-all font-mono text-sm text-cyan-300">{detail.contractAddress}</code>
                        <button
                          type="button"
                          onClick={() => copyText(detail.contractAddress!, 'addr')}
                          className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1 text-xs font-medium text-gray-200 hover:bg-gray-700"
                        >
                          {copiedKey === 'addr' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                          {copiedKey === 'addr' ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-4 text-xs">
                        {detail.explorerAddressUrl && (
                          <a
                            href={detail.explorerAddressUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2 hover:text-white"
                          >
                            Block Explorer <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                        {detail.splitsAppUrl && (
                          <a
                            href={detail.splitsAppUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2 hover:text-white"
                          >
                            Verify on Splits.org <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                        {detail.explorerTxUrl && (
                          <a
                            href={detail.explorerTxUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-gray-400 underline underline-offset-2 hover:text-white"
                          >
                            Deploy Tx ({shortAddr(detail.deployTxHash)}) <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4 text-xs text-gray-300">
                      <h2 className="text-sm font-semibold text-white">How to Use This Split Address</h2>
                      <ul className="mt-2 space-y-1.5 text-gray-400">
                        <li>
                          <strong className="text-gray-200">Decentraland Wearables:</strong> Paste this address into the{' '}
                          <em>Beneficiary</em> field in the Decentraland Builder so primary sales &amp; royalties route here automatically.
                        </li>
                        <li>
                          <strong className="text-gray-200">Donations &amp; Tips:</strong> Share the address or QR code directly, or use it as your scene&apos;s tip jar address.
                        </li>
                        <li>
                          <strong className="text-gray-200">Any {detail.chainLabel} Payout:</strong> Works for marketplace sales, grants, ticket sales, or any ERC-20 / native transfer.
                        </li>
                      </ul>
                    </div>
                  </div>

                  {detail.qrCodeDataUrl && (
                    <div className="flex flex-col items-center justify-center rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={detail.qrCodeDataUrl}
                        alt={`QR code for split contract ${detail.contractAddress}`}
                        className="h-44 w-44 rounded-lg bg-white p-1.5"
                      />
                      <span className="mt-2 text-[11px] text-gray-400">Scan to send {detail.chainLabel} funds</span>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Live Balances & One-Click Distribute */}
            {detail.status === 'deployed' && detail.contractAddress && (
              <section aria-labelledby="split-balances-heading" className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 id="split-balances-heading" className="text-lg font-semibold text-white">
                      Waiting Balances &amp; Payouts
                    </h2>
                    <p className="mt-0.5 text-xs text-gray-400">
                      Anyone — creator or recipient — can press <strong>Distribute</strong> to send every recipient their
                      exact share directly to their wallet in one transaction.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingChain}
                    onClick={() => loadChainState(detail.id, customToken)}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {loadingChain ? 'Refreshing…' : 'Refresh On-Chain'}
                  </button>
                </div>

                {/* Custom ERC-20 token check */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void loadChainState(detail.id, customToken)
                  }}
                  className="mt-4 flex flex-wrap items-center gap-2"
                >
                  <label htmlFor="custom-token-input" className="sr-only">
                    Check another ERC-20 token address
                  </label>
                  <input
                    id="custom-token-input"
                    type="text"
                    value={customToken}
                    onChange={(e) => setCustomToken(e.target.value)}
                    placeholder="Check another ERC-20 token address (0x…)"
                    className="w-full max-w-md rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white placeholder-gray-500"
                  />
                  <button
                    type="submit"
                    disabled={loadingChain || !customToken.trim()}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    Check Token
                  </button>
                </form>

                <div className="mt-4 space-y-2.5">
                  {loadingChain && !chainState ? (
                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                      Reading live balances from {detail.chainLabel}…
                    </div>
                  ) : (chainState?.balances ?? []).length === 0 ? (
                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                      No balance data available yet.
                    </div>
                  ) : (
                    (chainState?.balances ?? []).map((bal) => (
                      <div
                        key={bal.address}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-950/70 p-4"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-white">{bal.symbol}</span>
                            <span className="text-xs text-gray-400">{bal.name}</span>
                          </div>
                          <p className="mt-1 font-mono text-lg font-bold text-emerald-300">
                            {bal.formattedBalance} <span className="text-xs font-normal text-gray-400">{bal.symbol}</span>
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!bal.hasBalance || distributingToken === bal.address}
                          onClick={() => handleDistribute(bal)}
                          className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-500"
                        >
                          {distributingToken === bal.address
                            ? 'Confirm in Wallet…'
                            : bal.hasBalance
                              ? `Distribute ${bal.symbol}`
                              : 'Nothing Waiting'}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}

            {/* Recipients Table */}
            <section aria-labelledby="split-recipients-heading" className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
              <h2 id="split-recipients-heading" className="text-lg font-semibold text-white">
                Immutable Recipients ({detail.recipients.length})
              </h2>
              <div className="mt-4 divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                {detail.recipients.map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {r.inputLabel && <span className="font-semibold text-white">{r.inputLabel}</span>}
                        <code className="break-all font-mono text-xs text-gray-300">{r.address}</code>
                        {r.resolvedSource !== 'address' && (
                          <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] uppercase text-gray-400">
                            {r.resolvedSource}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="font-mono text-sm font-bold text-cyan-300">{r.percentDisplay}%</span>
                  </div>
                ))}
              </div>
            </section>

            {/* On-Chain Incoming & Outgoing History */}
            {detail.status === 'deployed' && (
              <section aria-labelledby="split-history-heading" className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
                <h2 id="split-history-heading" className="text-lg font-semibold text-white">
                  Recent On-Chain Activity
                </h2>
                <p className="mt-0.5 text-xs text-gray-400">
                  Incoming ERC-20 transfers and completed distributions read directly from {detail.chainLabel}.
                </p>
                {loadingChain && !chainState ? (
                  <p className="mt-4 text-xs text-gray-400">Loading history…</p>
                ) : (chainState?.history ?? []).length === 0 ? (
                  <p className="mt-4 rounded-xl border border-gray-800 bg-gray-950/50 p-5 text-center text-xs text-gray-400">
                    No recent on-chain transfers or distributions found yet.
                  </p>
                ) : (
                  <ul className="mt-4 space-y-3">
                    {(chainState?.history ?? []).map((ev, idx) => (
                      <li key={`${ev.txHash}-${idx}`} className="rounded-xl border border-gray-800 bg-gray-950/60 p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                ev.kind === 'distribution'
                                  ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                                  : 'border-blue-700 bg-blue-950/70 text-blue-300'
                              }`}
                            >
                              {ev.kind === 'distribution' ? 'Distributed' : 'Received'}
                            </span>
                            <span className="font-mono text-sm font-bold text-white">
                              {ev.formattedAmount} {ev.tokenSymbol}
                            </span>
                            {ev.fromAddress && (
                              <span className="text-gray-400">from {shortAddr(ev.fromAddress)}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-gray-400">
                            {ev.timestamp && <span>{new Date(ev.timestamp).toLocaleString()}</span>}
                            <a
                              href={`${config?.chains.find((c) => c.id === detail.chain)?.explorerUrl ?? 'https://polygonscan.com'}/tx/${ev.txHash}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-300 underline underline-offset-2 hover:text-white"
                            >
                              Tx {shortAddr(ev.txHash)}
                            </a>
                          </div>
                        </div>
                        {ev.payouts && ev.payouts.length > 0 && (
                          <div className="mt-2.5 grid gap-1.5 border-t border-gray-800/80 pt-2.5 sm:grid-cols-2">
                            {ev.payouts.map((p) => (
                              <div key={p.address} className="flex items-center justify-between text-[11px] text-gray-400">
                                <span className="truncate">
                                  {p.inputLabel || shortAddr(p.address)} ({(p.percentBps / 100).toFixed(2)}%)
                                </span>
                                <span className="font-mono text-emerald-300">
                                  +{p.formattedAmount} {ev.tokenSymbol}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </>
        )}
      </div>
    )
  }

  // ── Create Split Wizard ──────────────────────────────────────────────────
  if (wizardOpen) {
    const sumOk = totalBps === 10_000
    return (
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setWizardOpen(false)
              setError(null)
            }}
            className="text-sm text-gray-400 underline underline-offset-2 hover:text-white"
          >
            ← Cancel &amp; back to Contracts
          </button>
          <span className="font-mono text-xs text-gray-400">
            Step {wizardStep === 'edit' ? '1 of 2 · Configure Split' : '2 of 2 · Immutable Review & Deploy'}
          </span>
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
            {error}
          </p>
        )}

        {wizardStep === 'edit' ? (
          <form onSubmit={handleProceedToReview} className="space-y-6 rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
            <div>
              <h1 className="text-2xl font-bold text-white">Create a Revenue Split Contract</h1>
              <p className="mt-1 text-sm text-gray-400">
                Deploy an immutable 0xSplits v2.2 contract with one shared address that pays every recipient their exact
                percentage automatically. Virvi takes <strong>0%</strong> of incoming funds.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="split-name" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                  Split Name
                </label>
                <input
                  id="split-name"
                  type="text"
                  required
                  maxLength={120}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder="e.g. Cyber Jacket Collab Split"
                  className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-white placeholder-gray-500"
                />
              </div>
              <div>
                <label htmlFor="split-chain" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                  Network
                </label>
                <select
                  id="split-chain"
                  value={draftChain}
                  onChange={(e) => setDraftChain(e.target.value as SplitChain)}
                  className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-white"
                >
                  {(config?.chains ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label} — {formatUsd(c.quote.amountCents)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="split-desc" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                Description (optional)
              </label>
              <input
                id="split-desc"
                type="text"
                maxLength={400}
                value={draftDescription}
                onChange={(e) => setDraftDescription(e.target.value)}
                placeholder="Wearable beneficiary, event tip jar, or collab revenue share"
                className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-white placeholder-gray-500"
              />
            </div>

            {/* Recipients Editor */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Recipients ({rows.length} / 50)</h2>
                  <p className="text-xs text-gray-400">
                    Enter a <code className="text-gray-300">0x</code> address, Decentraland name (<code className="text-gray-300">name.dcl.eth</code>), or ENS name (<code className="text-gray-300">name.eth</code>).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={splitEvenly}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700"
                  >
                    Split Evenly
                  </button>
                  <button
                    type="button"
                    disabled={rows.length >= 50}
                    onClick={() => setRows((prev) => [...prev, makeRow('')])}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-800 bg-blue-950/60 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-900/60 disabled:opacity-40"
                  >
                    <PlusIcon size={14} /> Add Recipient
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {rows.map((r, idx) => (
                  <div key={r.key} className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <div className="grid gap-2.5 sm:grid-cols-[1fr,130px,auto]">
                      <div>
                        <label htmlFor={`rec-input-${r.key}`} className="sr-only">
                          Recipient {idx + 1} wallet, Decentraland name, or ENS name
                        </label>
                        <div className="flex gap-2">
                          <input
                            id={`rec-input-${r.key}`}
                            type="text"
                            value={r.rawInput}
                            onChange={(e) => {
                              const val = e.target.value
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.key === r.key
                                    ? { ...x, rawInput: val, address: '', inputLabel: '', error: null }
                                    : x,
                                ),
                              )
                            }}
                            onBlur={() => {
                              if (r.rawInput.trim() && !r.address) void resolveRow(r.key)
                            }}
                            placeholder="0x… or alice.dcl.eth or alice.eth"
                            className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                          />
                          <button
                            type="button"
                            disabled={r.resolving || !r.rawInput.trim()}
                            onClick={() => void resolveRow(r.key)}
                            className="shrink-0 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                          >
                            {r.resolving ? '…' : 'Resolve'}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label htmlFor={`rec-pct-${r.key}`} className="sr-only">
                          Recipient {idx + 1} percentage share
                        </label>
                        <div className="relative">
                          <input
                            id={`rec-pct-${r.key}`}
                            type="text"
                            inputMode="decimal"
                            value={r.percent}
                            onChange={(e) => {
                              const val = e.target.value
                              setRows((prev) => prev.map((x) => (x.key === r.key ? { ...x, percent: val } : x)))
                            }}
                            placeholder="50.00"
                            className="w-full rounded-lg border border-gray-700 bg-gray-900 py-2 pl-3 pr-7 font-mono text-xs text-white placeholder-gray-500"
                          />
                          <span className="pointer-events-none absolute right-2.5 top-2 text-xs text-gray-400">%</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={rows.length <= 2}
                        aria-label={`Remove recipient ${idx + 1}`}
                        onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                        className="rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-2 text-gray-400 hover:text-red-300 disabled:opacity-30"
                      >
                        <TrashIcon size={15} />
                      </button>
                    </div>

                    {r.address && (
                      <p className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-emerald-300">
                        <span>✓ Resolved: {r.address}</span>
                        {r.inputLabel && <span className="text-gray-400">({r.inputLabel})</span>}
                      </p>
                    )}
                    {r.error && <p className="mt-1.5 text-[11px] text-red-300">{r.error}</p>}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between rounded-xl border border-gray-800 bg-gray-950/70 px-4 py-3 text-sm">
                <span className="text-gray-300">Total Allocation (must equal exactly 100.00%)</span>
                <span className={`font-mono font-bold ${sumOk ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {(totalBps / 100).toFixed(2)}%
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <p className="text-xs text-gray-400">
                Deploy cost on {selectedChainCfg?.label ?? 'Polygon'}:{' '}
                <strong className="text-white">{formatUsd(selectedChainCfg?.quote.amountCents ?? 900)}</strong> · 0% Virvi cut
              </p>
              <button
                type="submit"
                disabled={busyAction || !sumOk}
                className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {busyAction ? 'Validating…' : 'Review & Confirm Split →'}
              </button>
            </div>
          </form>
        ) : (
          createdDraft && (
            <section className="space-y-6 rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
              <div>
                <h1 className="text-2xl font-bold text-white">Review Immutable Split Contract</h1>
                <p className="mt-1 text-sm text-gray-400">
                  Double-check every wallet address and percentage before deploying on{' '}
                  <strong className="text-white">{createdDraft.chainLabel}</strong>.
                </p>
              </div>

              <div className="rounded-xl border border-amber-700/80 bg-amber-950/30 p-4 text-xs leading-relaxed text-amber-100">
                <p className="font-bold text-amber-300">Permanent Warning: Recipients &amp; Percentages Can Never Be Changed</p>
                <p className="mt-1">
                  This deploys an immutable <strong>0xSplits v2.2 PushSplit</strong> via factory{' '}
                  <code className="text-amber-200">{createdDraft.factoryAddress}</code> with{' '}
                  <code className="text-amber-200">owner = 0x0000…0000</code>. Neither you nor Virvi can edit, pause,
                  or redirect payouts after deployment.
                </p>
              </div>

              <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                {createdDraft.recipients.map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                    <div>
                      {r.inputLabel && <span className="mr-2 font-semibold text-white">{r.inputLabel}</span>}
                      <code className="font-mono text-gray-300">{r.address}</code>
                    </div>
                    <span className="font-mono text-sm font-bold text-cyan-300">{r.percentDisplay}%</span>
                  </div>
                ))}
              </div>

              <dl className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">Network</dt>
                  <dd className="mt-1 text-sm font-semibold text-white">{createdDraft.chainLabel}</dd>
                </div>
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">Setup + Deploy Cost</dt>
                  <dd className="mt-1 font-mono text-sm font-bold text-white">
                    {formatUsd(createdDraft.quote.amountCents)}
                  </dd>
                </div>
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">Virvi Cut of Revenue</dt>
                  <dd className="mt-1 font-mono text-sm font-bold text-emerald-300">0.00%</dd>
                </div>
              </dl>

              <label className="flex items-start gap-2.5 rounded-xl border border-gray-800 bg-gray-950/60 p-3.5 text-xs text-gray-200">
                <input
                  type="checkbox"
                  checked={confirmImmutable}
                  onChange={(e) => setConfirmImmutable(e.target.checked)}
                  className="mt-0.5 rounded border-gray-600 bg-gray-900"
                />
                <span>
                  I verified every recipient&apos;s resolved 0x wallet address and percentage, and I understand that{' '}
                  <strong>they can never be changed after deployment</strong>.
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setWizardStep('edit')
                    setCreatedDraft(null)
                  }}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700"
                >
                  ← Edit Recipients
                </button>
                <div className="flex flex-wrap gap-2">
                  {createdDraft.quote.isTestnet ? (
                    <button
                      type="button"
                      disabled={busyAction || !confirmImmutable || !config?.deployerReady}
                      onClick={() => handleDeploy(createdDraft, 'credit')}
                      className="rounded-lg bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      {busyAction ? 'Deploying on Base Sepolia…' : 'Deploy Free Testnet Split'}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={
                          busyAction ||
                          !confirmImmutable ||
                          !config?.deployerReady ||
                          (config?.creditCents ?? 0) < createdDraft.quote.amountCents
                        }
                        onClick={() => handleDeploy(createdDraft, 'credit')}
                        className="rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {busyAction
                          ? 'Deploying…'
                          : `Deploy with Virvi Credit (${formatUsd(config?.creditCents ?? 0)} avail)`}
                      </button>
                      {config?.cardCheckoutEnabled && (
                        <button
                          type="button"
                          disabled={busyAction || !confirmImmutable || !config?.deployerReady}
                          onClick={() => handleDeploy(createdDraft, 'card')}
                          className="rounded-lg border border-blue-700 bg-blue-950/60 px-4 py-2.5 text-xs font-semibold text-blue-100 hover:bg-blue-900/60 disabled:opacity-50"
                        >
                          Pay {formatUsd(createdDraft.quote.amountCents)} by Card (Stripe)
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
              {!config?.deployerReady && (
                <p className="text-xs text-amber-300">
                  On-chain deployment wallet is not configured on this server yet. Your draft is saved and ready once enabled.
                </p>
              )}
            </section>
          )
        )}
      </div>
    )
  }

  // ── Contracts Hub Overview (/contracts/) ─────────────────────────────────
  const renderContractCard = (c: SplitContractSummary, showRoleShare = false) => (
    <div
      key={c.id}
      className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900/60 p-4"
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/contracts?id=${c.id}`} className="font-semibold text-white hover:text-blue-300">
            {c.name}
          </Link>
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadgeClasses(c.status)}`}>
            {statusLabel(c.status)}
          </span>
          <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
            {c.chainLabel}
          </span>
          {showRoleShare && c.mySharePercent && (
            <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2 py-0.5 font-mono text-[10px] font-semibold text-purple-200">
              Your Share: {c.mySharePercent}%
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400">
          <span>{c.recipientsCount} recipients</span>
          {c.contractAddress ? (
            <code className="font-mono text-cyan-300">{c.contractAddress}</code>
          ) : (
            <span>Not deployed yet</span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        {c.contractAddress && (
          <button
            type="button"
            onClick={() => copyText(c.contractAddress!, c.id)}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
          >
            {copiedKey === c.id ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            {copiedKey === c.id ? 'Copied' : 'Copy'}
          </button>
        )}
        <Link
          href={`/contracts?id=${c.id}`}
          className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
        >
          Open
        </Link>
      </div>
    </div>
  )

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-cyan-300">
            <ContractsIcon size={15} /> Smart Contracts
          </p>
          <h1 className="mt-1 text-2xl font-bold text-white">Contracts &amp; Revenue Splits</h1>
          <p className="mt-1 text-sm text-gray-400">
            Deploy audited, immutable contracts on Polygon and Base without managing gas or writing Solidity.
          </p>
        </div>
        <button
          type="button"
          onClick={openNewSplitWizard}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500"
        >
          <PlusIcon size={16} /> New Split Contract
        </button>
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

      {/* Ready-Made Templates */}
      <section aria-labelledby="templates-heading">
        <h2 id="templates-heading" className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Contract Templates
        </h2>
        <div className="mt-3 grid gap-4 md:grid-cols-3">
          <div className="flex flex-col justify-between rounded-2xl border border-blue-900/70 bg-gray-900/70 p-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-800 bg-cyan-950/60 text-cyan-300">
                  <ContractsIcon size={18} />
                </span>
                <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                  {formatUsd(config?.chains.find((c) => !c.testnet)?.quote.amountCents ?? 900)} · 0% Cut
                </span>
              </div>
              <h3 className="mt-3 text-base font-semibold text-white">Beneficiary Split Contract</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                One immutable address on Polygon or Base that splits wearable sales, tips, or collab revenue across 2–50
                wallets via audited 0xSplits v2.2.
              </p>
            </div>
            <button
              type="button"
              onClick={openNewSplitWizard}
              className="mt-4 w-full rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              Create Split Contract →
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/50 p-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-purple-800 bg-purple-950/60 text-purple-300">
                  <MedalIcon size={18} />
                </span>
                <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-[11px] text-gray-300">
                  Virvi BEATs
                </span>
              </div>
              <h3 className="mt-3 text-base font-semibold text-white">Attendance Token Contract</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                Issue verified Proof-of-Attendance BEATs for live virtual and in-person events, with custom artwork and
                event windows.
              </p>
            </div>
            <Link
              href="/beats"
              className="mt-4 block w-full rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2 text-center text-xs font-semibold text-gray-200 hover:bg-gray-700"
            >
              Open Virvi BEATs →
            </Link>
          </div>

          <div className="flex flex-col justify-between rounded-2xl border border-gray-800/80 bg-gray-900/40 p-5 opacity-85">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-gray-700 bg-gray-800 text-gray-300">
                  <ShieldIcon size={18} />
                </span>
                <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-[11px] text-gray-400">
                  Coming Next
                </span>
              </div>
              <h3 className="mt-3 text-base font-semibold text-white">Pay-Back-Then-Split Waterfall</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                Repay upfront production or sponsorship costs to one recipient first, then automatically split all
                proceeds after that.
              </p>
            </div>
            <span className="mt-4 block w-full rounded-lg border border-gray-800 bg-gray-950/60 px-3.5 py-2 text-center text-xs font-medium text-gray-500">
              Planned (LIV-169)
            </span>
          </div>
        </div>
      </section>

      {/* Created Splits */}
      <section aria-labelledby="created-splits-heading">
        <h2 id="created-splits-heading" className="text-lg font-semibold text-white">
          Your Deployed &amp; Draft Splits ({list?.created.length ?? 0})
        </h2>
        {loading ? (
          <div className="mt-3 rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-sm text-gray-400">
            Loading your contracts…
          </div>
        ) : (list?.created ?? []).length === 0 ? (
          <div className="mt-3 rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-sm text-gray-400">
            No split contracts yet. Click <strong>New Split Contract</strong> above to deploy your first immutable split.
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            {(list?.created ?? []).map((c) => renderContractCard(c, false))}
          </div>
        )}
      </section>

      {/* Splits Where You're a Recipient */}
      <section aria-labelledby="recipient-splits-heading">
        <h2 id="recipient-splits-heading" className="text-lg font-semibold text-white">
          Splits Where You&apos;re a Recipient ({list?.receiving.length ?? 0})
        </h2>
        <p className="mt-0.5 text-xs text-gray-400">
          Automatically matched against your linked Virvi wallets and verified Virvi Proof Ethereum bindings.
        </p>
        {(list?.receiving ?? []).length === 0 ? (
          <div className="mt-3 rounded-xl border border-gray-800 bg-gray-900/40 p-5 text-xs text-gray-400">
            No deployed splits currently list your connected wallets
            {(list?.knownWallets ?? []).length === 0
              ? ' — link a wallet in Settings or bind an Ethereum address on Virvi Proof so splits you receive appear here.'
              : '.'}
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            {(list?.receiving ?? []).map((c) => renderContractCard(c, true))}
          </div>
        )}
      </section>
    </div>
  )
}

export default function ContractsPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-5xl p-6 text-sm text-gray-400">
          Loading Contracts…
        </div>
      }
    >
      <ContractsContent />
    </Suspense>
  )
}
