'use client'

import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { Badge, Skeleton, tableHead, TableScroll } from '@/components/ui'

function formatMoney(cents: number, currency = 'usd'): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents) / 100
  try {
    return `${sign}${new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).format(abs)}`
  } catch {
    return `${sign}$${abs.toFixed(2)}`
  }
}

export function CreatorPayoutsSection() {
  const api = useApi()
  const { user } = useAuth()
  const { t } = useI18n()
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getPayoutSummary>> | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await api.getPayoutSummary()
      setData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.payoutsLoadErr'))
    } finally {
      setLoading(false)
    }
  }, [api, t])

  useEffect(() => {
    if (!user || user.trial) {
      setLoading(false)
      return
    }
    const params = new URLSearchParams(window.location.search)
    const returned = params.get('payouts')
    if (returned === 'return' || returned === 'refresh') {
      api
        .refreshConnectStatus()
        .catch(() => null)
        .finally(() => {
          setNotice(t('settings.payoutsReturnedNote'))
          void load()
        })
    } else {
      void load()
    }
  }, [api, load, t, user])

  if (!user || user.trial) return null

  const handleOnboard = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.startConnectOnboarding()
      window.location.assign(res.url)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.payoutsLoadErr'))
      setBusy(false)
    }
  }

  const handleRefresh = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.refreshConnectStatus()
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.payoutsLoadErr'))
    } finally {
      setBusy(false)
    }
  }

  const handleDashboard = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.openConnectDashboard()
      window.open(res.url, '_blank', 'noopener,noreferrer')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.payoutsLoadErr'))
    } finally {
      setBusy(false)
    }
  }

  const handleRequestPayout = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.requestCreatorPayout()
      setNotice(t('settings.payoutsRequestedOk', { receipt: res.payout.receiptNumber }))
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.payoutsLoadErr'))
    } finally {
      setBusy(false)
    }
  }

  const account = data?.account ?? null
  const balance = data?.balance ?? null
  const currency = balance?.currency || 'usd'

  const statusTone =
    account?.payoutsEnabled
      ? 'success'
      : account?.onboardingStatus === 'restricted'
        ? 'danger'
        : account?.connected
          ? 'warning'
          : 'neutral'

  const statusLabel = account?.payoutsEnabled
    ? t('settings.payoutsStatusReady')
    : account?.onboardingStatus === 'restricted'
      ? t('settings.payoutsStatusRestricted')
      : account?.connected
        ? t('settings.payoutsStatusPending')
        : t('settings.payoutsStatusNotStarted')

  const taxLabel =
    account?.taxFormStatus === 'verified'
      ? t('settings.payoutsTaxVerified')
      : account?.taxFormStatus === 'pending'
        ? t('settings.payoutsTaxPending')
        : t('settings.payoutsTaxUnsubmitted')

  return (
    <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg font-semibold text-white">{t('settings.payoutsTitle')}</h2>
            {!loading && data && <Badge tone={statusTone}>{statusLabel}</Badge>}
          </div>
          <p className="mt-1 text-sm text-gray-400">
            {t('settings.payoutsDesc', { share: balance?.creatorSharePct ?? 90 })}
          </p>
        </div>

        {!loading && data && (
          <div className="flex flex-wrap items-center gap-2">
            {!data.connectConfigured ? (
              <span className="text-xs text-gray-500">{t('settings.payoutsNotConfigured')}</span>
            ) : !account?.connected ? (
              <button
                type="button"
                onClick={handleOnboard}
                disabled={busy}
                className="rounded-md bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {t('settings.payoutsSetupBtn')}
              </button>
            ) : (
              <>
                {!account.payoutsEnabled && (
                  <button
                    type="button"
                    onClick={handleOnboard}
                    disabled={busy}
                    className="rounded-md bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {t('settings.payoutsContinueBtn')}
                  </button>
                )}
                {account.detailsSubmitted && (
                  <button
                    type="button"
                    onClick={handleDashboard}
                    disabled={busy}
                    className="rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {t('settings.payoutsDashboardBtn')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRefresh}
                  disabled={busy}
                  className="rounded-md border border-gray-700 px-3 py-2 text-xs text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                >
                  {t('settings.payoutsRefreshBtn')}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {error && (
        <p className="rounded-md border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-300" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-md border border-emerald-800/60 bg-emerald-950/40 px-3 py-2 text-sm text-emerald-300">
          {notice}
        </p>
      )}
      {account?.payoutHold && (
        <p className="rounded-md border border-amber-700/60 bg-amber-950/40 px-3 py-2 text-sm text-amber-200" role="alert">
          {t('settings.payoutsHoldBanner', { reason: account.payoutHoldReason || 'Compliance review' })}
        </p>
      )}

      {loading ? (
        <Skeleton rows={3} className="h-16" />
      ) : balance ? (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
              <p className="text-xs text-gray-400">{t('settings.payoutsAvailable')}</p>
              <p className="mt-1 text-xl font-semibold text-emerald-400">
                {formatMoney(balance.availableCents, currency)}
              </p>
            </div>
            <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
              <p className="text-xs text-gray-400">{t('settings.payoutsPending')}</p>
              <p className="mt-1 text-xl font-semibold text-amber-300">
                {formatMoney(balance.pendingCents, currency)}
              </p>
            </div>
            <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
              <p className="text-xs text-gray-400">{t('settings.payoutsPaidOut')}</p>
              <p className="mt-1 text-xl font-semibold text-white">
                {formatMoney(balance.paidOutCents, currency)}
              </p>
            </div>
            <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
              <p className="text-xs text-gray-400">{t('settings.payoutsLifetime', { share: balance.creatorSharePct })}</p>
              <p className="mt-1 text-xl font-semibold text-gray-200">
                {formatMoney(balance.lifetimeNetCents, currency)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/40 px-4 py-3 text-xs text-gray-400">
            <div className="flex flex-wrap items-center gap-3">
              <span>{t('settings.payoutsMinNote', { min: formatMoney(balance.minPayoutCents, currency) })}</span>
              <span>
                {t('settings.payoutsTaxLabel')}{' '}
                <strong className="text-gray-200">{taxLabel}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={handleRequestPayout}
              disabled={busy || !balance.canRequestPayout}
              className="rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              {busy
                ? t('settings.payoutsRequesting')
                : t('settings.payoutsRequestBtn', { amount: formatMoney(balance.availableCents, currency) })}
            </button>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-200">{t('settings.payoutsHistoryTitle')}</h3>
            {data!.payouts.length === 0 ? (
              <p className="text-xs text-gray-500">{t('settings.payoutsHistoryEmpty')}</p>
            ) : (
              <TableScroll label={t('settings.payoutsHistoryTitle')}>
                <table className="w-full text-xs text-left">
                  <thead className={`${tableHead} border-b border-gray-800`}>
                    <tr>
                      <th className="px-3 py-2">{t('settings.payoutsColDate')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColReceipt')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColAmount')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColStatus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data!.payouts.map((p) => (
                      <tr key={p.id} className="border-b border-gray-800/80">
                        <td className="px-3 py-2 text-gray-400 whitespace-nowrap">
                          {new Date(p.requestedAt).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2 font-mono text-gray-300">{p.receiptNumber}</td>
                        <td className="px-3 py-2 font-medium text-white">{formatMoney(p.amountCents, p.currency)}</td>
                        <td className="px-3 py-2">
                          <Badge tone={p.status === 'paid' ? 'success' : p.status === 'failed' ? 'danger' : 'warning'}>
                            {p.status}
                          </Badge>
                          {p.failureReason && <span className="ml-2 text-red-400">{p.failureReason}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-200">{t('settings.payoutsLedgerTitle')}</h3>
            {data!.ledger.length === 0 ? (
              <p className="text-xs text-gray-500">{t('settings.payoutsLedgerEmpty')}</p>
            ) : (
              <TableScroll label={t('settings.payoutsLedgerTitle')}>
                <table className="w-full text-xs text-left">
                  <thead className={`${tableHead} border-b border-gray-800`}>
                    <tr>
                      <th className="px-3 py-2">{t('settings.payoutsColDate')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColReceipt')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColDetails')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColGross')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColFee')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColNet')}</th>
                      <th className="px-3 py-2">{t('settings.payoutsColStatus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data!.ledger.map((e) => (
                      <tr key={e.id} className="border-b border-gray-800/80">
                        <td className="px-3 py-2 text-gray-400 whitespace-nowrap">
                          {new Date(e.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2 font-mono text-gray-300">{e.receiptNumber}</td>
                        <td className="px-3 py-2 text-gray-200">{e.description}</td>
                        <td className="px-3 py-2 text-gray-400">
                          {e.grossCents ? formatMoney(e.grossCents, e.currency) : '—'}
                        </td>
                        <td className="px-3 py-2 text-gray-400">
                          {e.platformFeeCents ? formatMoney(e.platformFeeCents, e.currency) : '—'}
                        </td>
                        <td className={`px-3 py-2 font-medium ${e.netCents >= 0 ? 'text-emerald-400' : 'text-red-300'}`}>
                          {e.netCents > 0 ? '+' : ''}
                          {formatMoney(e.netCents, e.currency)}
                        </td>
                        <td className="px-3 py-2 text-gray-400 capitalize">{e.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </div>
        </>
      ) : null}
    </section>
  )
}
