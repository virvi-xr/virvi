'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { Badge, ConfirmDialog, PageHeader, Skeleton, tableHead, TableScroll } from '@/components/ui'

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

interface PendingConfirm {
  id: string
  message: string
  confirmLabel: string
  danger?: boolean
  action: () => Promise<unknown>
}

export default function AdminPayoutsPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t } = useI18n()
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getAdminPayouts>> | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      setData(await api.getAdminPayouts())
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.payoutsLoadErr'))
    } finally {
      setLoading(false)
    }
  }, [api, t])

  useEffect(() => {
    if (user?.role === 'admin') void load()
  }, [load, user?.role])

  if (user?.role !== 'admin') {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-gray-400">{t('admin.accessDenied')}</p>
      </div>
    )
  }

  const runAction = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id)
    setError(null)
    try {
      await fn()
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.payoutsLoadErr'))
    } finally {
      setBusyId(null)
      setPendingConfirm(null)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('admin.payoutsTitle')}
        subtitle={t('admin.payoutsSubtitle')}
        actions={
          <Link
            href="/admin"
            className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-200 hover:border-gray-700"
          >
            ← {t('nav.admin')}
          </Link>
        }
      />

      {data && (
        <div className="text-xs text-gray-400">
          <Badge tone="neutral">
            {t('admin.payoutsSplitBadge', {
              share: data.config.creatorSharePct,
              fee: Math.round(data.config.platformFeeBps / 100),
              min: formatMoney(data.config.minPayoutCents),
            })}
          </Badge>
        </div>
      )}

      {error && (
        <p className="rounded-md border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-300" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <Skeleton rows={4} className="h-14" />
      ) : data ? (
        <>
          {/* Payout Requests */}
          <section className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-3">
            <h2 className="text-base font-semibold text-white">{t('admin.payoutsRequestsHeading')}</h2>
            {data.payouts.length === 0 ? (
              <p className="text-sm text-gray-500">{t('admin.payoutsRequestsEmpty')}</p>
            ) : (
              <TableScroll label={t('admin.payoutsRequestsHeading')}>
                <table className="w-full text-xs text-left">
                  <thead className={`${tableHead} border-b border-gray-800`}>
                    <tr>
                      <th className="px-3 py-2">{t('admin.payoutsColCreator')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColReceipt')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColAmount')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColStatus')}</th>
                      <th className="px-3 py-2 text-right">{t('admin.payoutsColActions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.payouts.map((p) => (
                      <tr key={p.id} className="border-b border-gray-800/80">
                        <td className="px-3 py-2 text-white">
                          <div>{p.displayName}</div>
                          {p.email && <div className="text-gray-500">{p.email}</div>}
                        </td>
                        <td className="px-3 py-2 font-mono text-gray-300">{p.receiptNumber}</td>
                        <td className="px-3 py-2 font-medium text-white">{formatMoney(p.amountCents, p.currency)}</td>
                        <td className="px-3 py-2">
                          <Badge tone={p.status === 'paid' ? 'success' : p.status === 'failed' ? 'danger' : 'warning'}>
                            {p.status}
                          </Badge>
                          {p.failureReason && <div className="mt-0.5 text-red-400">{p.failureReason}</div>}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {p.status === 'requested' && (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busyId === p.id}
                                onClick={() =>
                                  setPendingConfirm({
                                    id: p.id,
                                    message: t('admin.payoutsProcessConfirm', {
                                      amount: formatMoney(p.amountCents, p.currency),
                                      name: p.displayName,
                                    }),
                                    confirmLabel: t('admin.payoutsProcessBtn'),
                                    action: () => api.processAdminPayout(p.id),
                                  })
                                }
                                className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                {t('admin.payoutsProcessBtn')}
                              </button>
                              <button
                                type="button"
                                disabled={busyId === p.id}
                                onClick={() =>
                                  setPendingConfirm({
                                    id: p.id,
                                    message: t('admin.payoutsCancelConfirm', {
                                      receipt: p.receiptNumber,
                                      amount: formatMoney(p.amountCents, p.currency),
                                    }),
                                    confirmLabel: t('admin.payoutsCancelBtn'),
                                    danger: true,
                                    action: () => api.cancelAdminPayout(p.id),
                                  })
                                }
                                className="rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                              >
                                {t('admin.payoutsCancelBtn')}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </section>

          {/* Connected Accounts & Holds */}
          <section className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-3">
            <h2 className="text-base font-semibold text-white">{t('admin.payoutsAccountsHeading')}</h2>
            {data.accounts.length === 0 ? (
              <p className="text-sm text-gray-500">{t('admin.payoutsAccountsEmpty')}</p>
            ) : (
              <TableScroll label={t('admin.payoutsAccountsHeading')}>
                <table className="w-full text-xs text-left">
                  <thead className={`${tableHead} border-b border-gray-800`}>
                    <tr>
                      <th className="px-3 py-2">{t('admin.payoutsColCreator')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColStatus')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColTax')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColHold')}</th>
                      <th className="px-3 py-2 text-right">{t('admin.payoutsColActions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.accounts.map((a) => (
                      <tr key={a.id} className="border-b border-gray-800/80">
                        <td className="px-3 py-2 text-white">
                          <div>{a.displayName}</div>
                          {a.email && <div className="text-gray-500">{a.email}</div>}
                        </td>
                        <td className="px-3 py-2">
                          <Badge tone={a.payoutsEnabled ? 'success' : 'warning'}>{a.onboardingStatus}</Badge>
                        </td>
                        <td className="px-3 py-2 text-gray-300 capitalize">{a.taxFormStatus}</td>
                        <td className="px-3 py-2">
                          {a.payoutHold ? (
                            <Badge tone="danger">{a.payoutHoldReason || 'Hold'}</Badge>
                          ) : (
                            <span className="text-gray-500">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={busyId === a.userId}
                            onClick={() =>
                              runAction(a.userId, () =>
                                api.setAdminPayoutHold(
                                  a.userId,
                                  !a.payoutHold,
                                  !a.payoutHold ? 'Manual compliance review' : undefined,
                                ),
                              )
                            }
                            className="rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-800 disabled:opacity-50"
                          >
                            {a.payoutHold ? t('admin.payoutsLiftHoldBtn') : t('admin.payoutsHoldBtn')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </section>

          {/* Recent Ledger & Refunds/Disputes */}
          <section className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-3">
            <h2 className="text-base font-semibold text-white">{t('admin.payoutsLedgerHeading')}</h2>
            {data.ledger.length === 0 ? (
              <p className="text-sm text-gray-500">{t('admin.payoutsLedgerEmpty')}</p>
            ) : (
              <TableScroll label={t('admin.payoutsLedgerHeading')}>
                <table className="w-full text-xs text-left">
                  <thead className={`${tableHead} border-b border-gray-800`}>
                    <tr>
                      <th className="px-3 py-2">{t('admin.payoutsColCreator')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColReceipt')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColSource')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColAmount')}</th>
                      <th className="px-3 py-2">{t('admin.payoutsColStatus')}</th>
                      <th className="px-3 py-2 text-right">{t('admin.payoutsColActions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.ledger.map((e) => {
                      const reversible =
                        (e.source === 'ad_revenue' || e.source === 'house_ad' || e.source === 'marketplace_sale') &&
                        e.status !== 'reversed'
                      return (
                        <tr key={e.id} className="border-b border-gray-800/80">
                          <td className="px-3 py-2 text-white">{e.displayName}</td>
                          <td className="px-3 py-2 font-mono text-gray-300">{e.receiptNumber}</td>
                          <td className="px-3 py-2 text-gray-300">{e.source}</td>
                          <td className={`px-3 py-2 font-medium ${e.netCents >= 0 ? 'text-emerald-400' : 'text-red-300'}`}>
                            {e.netCents > 0 ? '+' : ''}
                            {formatMoney(e.netCents, e.currency)}
                          </td>
                          <td className="px-3 py-2 text-gray-400 capitalize">{e.status}</td>
                          <td className="px-3 py-2 text-right">
                            {reversible && (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busyId === e.id}
                                  onClick={() =>
                                    setPendingConfirm({
                                      id: e.id,
                                      message: t('admin.payoutsReverseConfirm', {
                                        kind: t('admin.payoutsRefundBtn'),
                                        receipt: e.receiptNumber,
                                      }),
                                      confirmLabel: t('admin.payoutsRefundBtn'),
                                      danger: true,
                                      action: () => api.reverseAdminLedgerEntry(e.id, 'refund', 'Admin refund'),
                                    })
                                  }
                                  className="rounded-md border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                                >
                                  {t('admin.payoutsRefundBtn')}
                                </button>
                                <button
                                  type="button"
                                  disabled={busyId === e.id}
                                  onClick={() =>
                                    setPendingConfirm({
                                      id: e.id,
                                      message: t('admin.payoutsReverseConfirm', {
                                        kind: t('admin.payoutsDisputeBtn'),
                                        receipt: e.receiptNumber,
                                      }),
                                      confirmLabel: t('admin.payoutsDisputeBtn'),
                                      danger: true,
                                      action: () => api.reverseAdminLedgerEntry(e.id, 'dispute', 'Payment dispute'),
                                    })
                                  }
                                  className="rounded-md border border-red-800/60 px-2 py-1 text-xs text-red-300 hover:bg-red-950/60 disabled:opacity-50"
                                >
                                  {t('admin.payoutsDisputeBtn')}
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </section>
        </>
      ) : null}

      <ConfirmDialog
        open={Boolean(pendingConfirm)}
        message={pendingConfirm?.message ?? ''}
        confirmLabel={pendingConfirm?.confirmLabel}
        danger={pendingConfirm?.danger}
        busy={Boolean(pendingConfirm && busyId === pendingConfirm.id)}
        onConfirm={() => {
          if (pendingConfirm) void runAction(pendingConfirm.id, pendingConfirm.action)
        }}
        onClose={() => setPendingConfirm(null)}
      />
    </div>
  )
}
