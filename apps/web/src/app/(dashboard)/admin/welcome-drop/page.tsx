'use client'

import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { ConfirmAction, PageHeader, Skeleton, tableHead, TableScroll } from '@/components/ui'
import { StatCard } from '@/components/analytics/StatCard'

type AdminOverview = Awaited<ReturnType<ReturnType<typeof useApi>['getAdminProofWelcomeDrop']>>

function shortAddr(addr: string | null | undefined): string {
  if (!addr) return '—'
  return addr.length >= 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr
}

function formatPol(weiStr: string | null): string {
  if (!weiStr) return '—'
  try {
    const wei = BigInt(weiStr)
    const unit = BigInt('1000000000000000000')
    const whole = wei / unit
    const frac = ((wei % unit) * BigInt(100)) / unit
    return `${whole.toString()}.${frac.toString().padStart(2, '0')} POL`
  } catch {
    return '—'
  }
}

const STATUS_BADGE: Record<string, string> = {
  queued: 'border-blue-500/40 bg-blue-500/15 text-blue-200',
  sent: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200',
  paid: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  failed: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  blocked: 'border-red-500/40 bg-red-500/15 text-red-200',
}

export default function AdminWelcomeDropPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t, formatDate } = useI18n()
  const [data, setData] = useState<AdminOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.getAdminProofWelcomeDrop()
      setData(res)
    } catch (err) {
      setError(t('adminDrop.errLoad', { msg: (err as Error).message }))
    } finally {
      setLoading(false)
    }
  }, [api, t])

  useEffect(() => {
    if (user?.role === 'admin') {
      void load()
    }
  }, [user?.role, load])

  if (user?.role !== 'admin') {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-gray-400">{t('admin.accessDenied')}</p>
      </div>
    )
  }

  const handleBlock = async (entryId: string) => {
    setBusyId(entryId)
    setError(null)
    setNotice(null)
    try {
      await api.blockAdminProofWelcomeDropEntry(entryId, reasons[entryId])
      setNotice(t('adminDrop.blockSuccess'))
      await load()
    } catch (err) {
      setError(t('adminDrop.errBlock', { msg: (err as Error).message }))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        crumbs={[t('admin.crumbSystem'), { label: t('admin.crumbAdmin'), href: '/admin' }, t('adminDrop.crumb')]}
        title={t('adminDrop.title')}
        subtitle={t('adminDrop.subtitle')}
        actions={
          <button
            type="button"
            onClick={() => void load()}
            className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-200 hover:border-gray-700 hover:text-white"
          >
            {t('adminDrop.refresh')}
          </button>
        }
      />

      {error && (
        <p className="rounded-md border border-red-500/40 bg-red-950/40 px-4 py-2 text-sm text-red-200" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-md border border-emerald-500/40 bg-emerald-950/40 px-4 py-2 text-sm text-emerald-200" role="status">
          {notice}
        </p>
      )}

      {loading && !data ? (
        <Skeleton rows={3} />
      ) : data ? (
        <>
          {!data.enabled && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-200">
              {t('adminDrop.notConfigured')}
            </div>
          )}

          {data.contract && !data.contract.configuredSignerMatches && (
            <div className="rounded-lg border border-red-500/40 bg-red-950/40 p-4 text-sm text-red-200" role="alert">
              {t('adminDrop.signerMismatch')}
            </div>
          )}

          {data.contract?.paused && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-200">
              {t('adminDrop.contractPaused')}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <StatCard
              label={t('adminDrop.statPool')}
              value={`${data.counts.activeSlots} / ${data.maxClaims}`}
              hint={t('adminDrop.statPoolHint', { remaining: data.counts.slotsRemaining, max: data.maxClaims })}
            />
            <StatCard
              label={t('adminDrop.statPaid')}
              value={String(data.counts.paid)}
              hint={t('adminDrop.statPaidHint', { queued: data.counts.queued, sent: data.counts.sent })}
            />
            <StatCard
              label={t('adminDrop.statBlocked')}
              value={`${data.counts.blocked} / ${data.counts.failed}`}
              hint={t('adminDrop.statBlockedHint', { blocked: data.counts.blocked, failed: data.counts.failed })}
            />
            <StatCard
              label={t('adminDrop.statGasTank')}
              value={data.gasTank.configured ? formatPol(data.gasTank.balanceWei) : '—'}
              hint={
                !data.gasTank.configured
                  ? t('adminDrop.gasTankMissing')
                  : data.gasTank.low
                    ? t('adminDrop.gasTankLow')
                    : t('adminDrop.gasTankOk')
              }
            />
          </div>

          {data.contractAddress && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-900/70 px-4 py-3 text-xs text-gray-300">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-white">{t('adminDrop.contractLabel', { chain: data.chain })}:</span>
                <a
                  href={`${data.explorerBaseUrl}/address/${data.contractAddress}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-blue-300 underline underline-offset-2 hover:text-blue-200"
                >
                  {data.contractAddress}
                </a>
              </div>
              <span
                className={`rounded-full border px-2 py-0.5 font-semibold ${
                  data.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-gray-700 bg-gray-800 text-gray-300'
                }`}
              >
                {data.enabled ? t('adminDrop.statusEnabled') : t('adminDrop.statusDisabled')}
              </span>
            </div>
          )}

          <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-3">
            <h2 className="text-lg font-semibold text-white">{t('adminDrop.entriesHeading')}</h2>
            {data.entries.length === 0 ? (
              <p className="text-sm text-gray-400">{t('adminDrop.empty')}</p>
            ) : (
              <TableScroll label={t('adminDrop.entriesHeading')}>
                <table className="w-full text-left text-sm">
                  <thead className={tableHead}>
                    <tr>
                      <th className="py-2 pr-4">{t('adminDrop.colAccount')}</th>
                      <th className="py-2 pr-4">{t('adminDrop.colWallet')}</th>
                      <th className="py-2 pr-4">{t('adminDrop.colRoute')}</th>
                      <th className="py-2 pr-4">{t('adminDrop.colIdentifiers')}</th>
                      <th className="py-2 pr-4">{t('adminDrop.colStatus')}</th>
                      <th className="py-2 pr-4">{t('adminDrop.colTx')}</th>
                      <th className="py-2">{t('adminDrop.colActions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/80 text-xs">
                    {data.entries.map((entry) => {
                      const canBlock = entry.status === 'queued' || entry.status === 'failed'
                      return (
                        <tr key={entry.id} className="align-top">
                          <td className="py-3 pr-4">
                            <div className="font-medium text-white">{entry.userDisplayName || entry.userEmail || entry.userId.slice(0, 8)}</div>
                            {entry.userEmail && <div className="text-gray-400">{entry.userEmail}</div>}
                            <div className="mt-0.5 text-[11px] text-gray-500">{formatDate(entry.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</div>
                          </td>
                          <td className="py-3 pr-4 font-mono text-gray-200">{shortAddr(entry.walletAddress)}</td>
                          <td className="py-3 pr-4">
                            <div className="font-medium text-gray-200">{entry.qualifyingKind}</div>
                            <div className="font-mono text-[11px] text-gray-400">{entry.qualifyingIdentifier}</div>
                          </td>
                          <td className="py-3 pr-4">
                            <div className="flex flex-wrap gap-1">
                              {entry.identifiers.map((id, idx) => (
                                <span
                                  key={`${id.kind}:${id.identifier}:${idx}`}
                                  className="rounded border border-gray-800 bg-gray-950 px-1.5 py-0.5 font-mono text-[10px] text-gray-300"
                                >
                                  {id.kind}:{id.displayLabel || id.identifier}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-3 pr-4">
                            <span
                              className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                                STATUS_BADGE[entry.status] ?? 'border-gray-700 text-gray-300'
                              }`}
                            >
                              {entry.status}
                            </span>
                            {entry.blockedReason && (
                              <div className="mt-1 max-w-44 text-[11px] text-red-300">{entry.blockedReason}</div>
                            )}
                            {entry.lastError && entry.status !== 'paid' && (
                              <div className="mt-1 max-w-44 text-[11px] text-amber-300">{entry.lastError}</div>
                            )}
                          </td>
                          <td className="py-3 pr-4 font-mono">
                            {entry.txHash && entry.explorerUrl ? (
                              <a
                                href={entry.explorerUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-300 underline underline-offset-2 hover:text-blue-200"
                              >
                                {shortAddr(entry.txHash)} ↗
                              </a>
                            ) : (
                              <span className="text-gray-500">—</span>
                            )}
                          </td>
                          <td className="py-3">
                            {canBlock ? (
                              <div className="flex flex-col gap-1.5">
                                <input
                                  type="text"
                                  aria-label={t('adminDrop.blockReasonPlaceholder')}
                                  value={reasons[entry.id] ?? ''}
                                  onChange={(e) => setReasons((prev) => ({ ...prev, [entry.id]: e.target.value }))}
                                  placeholder={t('adminDrop.blockReasonPlaceholder')}
                                  className="w-40 rounded border border-gray-700 bg-gray-950 px-2 py-1 text-[11px] text-white"
                                />
                                <ConfirmAction
                                  prompt={t('adminDrop.blockConfirm')}
                                  confirmLabel={t('adminDrop.blockConfirmAction')}
                                  danger
                                  disabled={busyId === entry.id}
                                  onConfirm={() => void handleBlock(entry.id)}
                                  className="rounded border border-red-500/40 bg-red-500/15 px-2 py-1 text-[11px] font-medium text-red-200 hover:border-red-400"
                                >
                                  {t('adminDrop.blockBtn')}
                                </ConfirmAction>
                              </div>
                            ) : (
                              <span className="text-gray-500">—</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </div>
        </>
      ) : null}
    </div>
  )
}
