'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import {
  sendBrowserDistributeTx,
  shortAddr,
  statusBadgeClasses,
  statusLabel,
  type PublicSharedContractResponse,
  type SplitChain,
} from '@/lib/contracts'
import { ArrowUpRightIcon, CheckIcon, ContractsIcon, CopyIcon, ShieldIcon } from '@/components/icons'
import { BrandMark } from '@/components/BrandMark'

function PublicShareContent() {
  const api = useApi()
  const searchParams = useSearchParams()
  const token = searchParams.get('t') ?? ''

  const [data, setData] = useState<PublicSharedContractResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!token.trim()) {
      setError('Missing share link token.')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await api.getPublicSharedContract(token)
      setData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This contract share link is invalid or has been revoked.')
    } finally {
      setLoading(false)
    }
  }, [api, token])

  useEffect(() => {
    void load()
  }, [load])

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 1600)
    } catch {
      // ignore clipboard errors
    }
  }

  async function runWalletTx(key: string, to: string, calldata: string, chain: SplitChain, label: string) {
    setBusyKey(key)
    setError(null)
    setNotice(null)
    try {
      const { txHash } = await sendBrowserDistributeTx({
        chain,
        contractAddress: to,
        calldata,
      })
      setNotice(`${label} submitted on-chain (${shortAddr(txHash)}). Refreshing balances…`)
      setTimeout(() => void load(), 5000)
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed.`)
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      <header className="border-b border-gray-800/80 bg-gray-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-2.5 text-white">
            <BrandMark href="/" />
            <span className="text-xs font-semibold uppercase tracking-wider text-cyan-300">Contracts</span>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <Link href="/contracts" className="text-gray-300 hover:text-white">
              Open Dashboard
            </Link>
            <Link
              href="/signin"
              className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-500"
            >
              Sign In
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-8 space-y-6">
        {loading ? (
          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-10 text-center text-sm text-gray-400">
            Loading shared contract…
          </div>
        ) : error && !data ? (
          <div className="rounded-2xl border border-red-900/70 bg-red-950/30 p-8 text-center space-y-3">
            <p className="text-base font-semibold text-red-200">Share link unavailable</p>
            <p className="text-sm text-red-300/80">{error}</p>
            <Link
              href="/"
              className="inline-block rounded-lg border border-gray-700 bg-gray-900 px-4 py-2 text-xs font-semibold text-gray-200 hover:bg-gray-800"
            >
              Back to Virvi
            </Link>
          </div>
        ) : data ? (
          (() => {
            const { contract, chainState, shareRole } = data
            const canDistribute = shareRole === 'distributor' && contract.status === 'deployed'
            return (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full border border-indigo-800 bg-indigo-950/70 px-2.5 py-0.5 text-[11px] font-medium text-indigo-200">
                        <ContractsIcon size={12} /> Shared Contract ({shareRole === 'distributor' ? 'View & Distribute' : 'View Only'})
                      </span>
                      <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusBadgeClasses(contract.status)}`}>
                        {statusLabel(contract.status)}
                      </span>
                      {contract.isMutable ? (
                        <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                          Mutable · Controlled by {contract.controllerInputLabel || shortAddr(contract.controllerAddress)}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                          <ShieldIcon size={12} /> Immutable · Locked Forever
                        </span>
                      )}
                      {contract.autoDistribute && (
                        <span className="rounded-full border border-cyan-800 bg-cyan-950/70 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300">
                          Auto-Distribute On
                        </span>
                      )}
                    </div>
                    <h1 className="mt-2.5 text-2xl font-bold text-white">{contract.name}</h1>
                    {contract.description && (
                      <p className="mt-1 text-sm text-gray-400">{contract.description}</p>
                    )}
                    <p className="mt-1.5 text-xs text-gray-500">
                      {contract.chainLabel} · 0% Virvi Fee · Audited 0xSplits v2.2
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void load()}
                    className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800"
                  >
                    Refresh On-Chain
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

                {/* Primary Payment Address + QR */}
                {contract.primaryAddress && (
                  <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 flex flex-wrap items-center justify-between gap-6">
                    <div className="min-w-0 flex-1 space-y-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-cyan-300">
                        {contract.kind === 'waterfall' ? 'Waterfall Payment Address' : 'Split Payment Address'}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="break-all rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 text-xs text-white">
                          {contract.primaryAddress}
                        </code>
                        <button
                          type="button"
                          onClick={() => copy(contract.primaryAddress!, 'primary')}
                          className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700"
                        >
                          {copiedKey === 'primary' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                          {copiedKey === 'primary' ? 'Copied' : 'Copy'}
                        </button>
                        {contract.primaryExplorerUrl && (
                          <a
                            href={contract.primaryExplorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-cyan-300 hover:bg-gray-800"
                          >
                            Explorer <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                      </div>
                      <p className="text-xs text-gray-400">
                        Send {contract.chainLabel} sales, royalties, or payments to this address. Funds route strictly according to the on-chain terms below.
                      </p>
                    </div>
                    {contract.qrCodeDataUrl && (
                      <img
                        src={contract.qrCodeDataUrl}
                        alt="Contract address QR code"
                        className="h-28 w-28 rounded-xl border border-gray-700 bg-white p-1.5"
                      />
                    )}
                  </section>
                )}

                {/* Multi-Tranche Waterfall Progress */}
                {contract.kind === 'waterfall' && contract.waterfall && (
                  <section className="rounded-2xl border border-indigo-900/70 bg-gray-900/70 p-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-base font-semibold text-white">
                          Pay-Back Waterfall ({contract.waterfall.paybackTokenSymbol})
                        </h2>
                        <p className="text-xs text-gray-400">
                          Total payback before residual split: {contract.waterfall.paybackAmountDisplay}{' '}
                          {contract.waterfall.paybackTokenSymbol}
                        </p>
                      </div>
                      {chainState?.waterfall && (
                        <div className="flex items-center gap-3">
                          <span className="font-mono text-xs text-indigo-200">
                            {chainState.waterfall.formattedPaidBack} / {chainState.waterfall.formattedThreshold}{' '}
                            {chainState.waterfall.paybackTokenSymbol} ({chainState.waterfall.progressPercent.toFixed(1)}%)
                          </span>
                          {canDistribute && chainState.waterfall.hasWaitingPayback && chainState.waterfall.distributeCalldata && (
                            <button
                              type="button"
                              disabled={busyKey === 'wf'}
                              onClick={() =>
                                runWalletTx(
                                  'wf',
                                  chainState.waterfall!.waterfallAddress,
                                  chainState.waterfall!.distributeCalldata,
                                  contract.chain,
                                  `Waterfall ${chainState.waterfall!.formattedWaitingPayback} ${chainState.waterfall!.paybackTokenSymbol}`,
                                )
                              }
                              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                            >
                              {busyKey === 'wf'
                                ? 'Sending…'
                                : `Waterfall ${chainState.waterfall.formattedWaitingPayback} ${chainState.waterfall.paybackTokenSymbol}`}
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2.5">
                      {(chainState?.waterfall?.trancheProgress ??
                        (contract.waterfall.tranches ?? []).map((t) => ({
                          ...t,
                          formattedPaid: '0',
                          formattedRemaining: t.amountDisplay,
                          progressPercent: 0,
                          status: 'waiting' as const,
                        }))).map((t, idx) => (
                        <div
                          key={`${t.address}-${idx}`}
                          className="rounded-xl border border-gray-800 bg-gray-950/60 p-3.5 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="rounded bg-indigo-950 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-300">
                                Tranche #{idx + 1}
                              </span>
                              <span className="font-semibold text-white">
                                {t.inputLabel || shortAddr(t.address)}
                              </span>
                              <span className="font-mono text-[11px] text-gray-500">{shortAddr(t.address)}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-gray-200">
                                {t.formattedPaid} / {t.amountDisplay} {contract.waterfall!.paybackTokenSymbol}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  t.status === 'paid'
                                    ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                    : t.status === 'in_progress'
                                      ? 'bg-indigo-950 text-indigo-200 border border-indigo-800'
                                      : 'bg-gray-900 text-gray-400 border border-gray-700'
                                }`}
                              >
                                {t.status === 'paid' ? 'Paid' : t.status === 'in_progress' ? 'Active' : 'Queued'}
                              </span>
                            </div>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
                            <div
                              className={`h-full transition-all ${
                                t.status === 'paid' ? 'bg-emerald-500' : 'bg-indigo-500'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(0, t.progressPercent))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Waiting Balances */}
                {chainState && (
                  <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-3">
                    <h2 className="text-base font-semibold text-white">Waiting Split Balances</h2>
                    <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                      {chainState.balances.map((b) => (
                        <div key={b.address} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                          <div>
                            <span className="font-semibold text-white">{b.symbol}</span>
                            <span className="ml-2 text-gray-500">{b.name}</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-sm text-gray-100">
                              {b.formattedBalance} {b.symbol}
                            </span>
                            {canDistribute && b.hasBalance && b.distributeCalldata && (
                              <button
                                type="button"
                                disabled={busyKey === `dist:${b.address}`}
                                onClick={() =>
                                  runWalletTx(
                                    `dist:${b.address}`,
                                    contract.contractAddress!,
                                    b.distributeCalldata,
                                    contract.chain,
                                    `Distribute ${b.formattedBalance} ${b.symbol}`,
                                  )
                                }
                                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                              >
                                {busyKey === `dist:${b.address}` ? 'Sending…' : 'Distribute'}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Recipients Table */}
                <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-3">
                  <h2 className="text-base font-semibold text-white">
                    {contract.kind === 'waterfall' ? 'Residual Split Recipients' : 'Beneficiary Recipients'} (
                    {contract.recipients.length})
                  </h2>
                  <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                    {contract.recipients.map((r) => (
                      <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                        <div className="min-w-0">
                          <p className="font-semibold text-white">{r.inputLabel || shortAddr(r.address)}</p>
                          <p className="font-mono text-[11px] text-gray-400 break-all">{r.address}</p>
                        </div>
                        <span className="rounded-full border border-cyan-900 bg-cyan-950/60 px-2.5 py-0.5 font-mono text-xs font-semibold text-cyan-200">
                          {r.percentDisplay}%
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )
          })()
        ) : null}
      </main>
    </div>
  )
}

export default function PublicContractSharePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-gray-950 p-10 text-center text-sm text-gray-400">
          Loading shared contract…
        </div>
      }
    >
      <PublicShareContent />
    </Suspense>
  )
}
