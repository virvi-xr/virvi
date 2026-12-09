'use client'

import { useEffect, useState } from 'react'
import type { AdminHouseEarningsOverview } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { tableHeadBand, TableScroll } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`

/** Admin view of house-ad monthly spend, budget progress, per-scene caps, and flagged earnings review (LIV-62). */
export function HouseEarningsSection() {
  const api = useApi()
  const { t } = useI18n()
  const [data, setData] = useState<AdminHouseEarningsOverview | null>(null)
  const [busy, setBusy] = useState(false)
  const [reviewingId, setReviewingId] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    api.getAdminHouseEarnings()
      .then((d) => setData(d.house))
      .catch((e) => setError(e instanceof Error ? e.message : t('adminAds.houseLoadErr')))
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const settleYesterday = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.settleAdminHouseEarnings()
      setData(res.house)
      setNotice(
        t('adminAds.houseSettled', {
          day: res.settlement.day,
          rows: res.settlement.settledRows,
          accrued: usd(res.settlement.accruedCents),
          held: usd(res.settlement.heldCents),
        }),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : t('adminAds.houseSettleErr'))
    } finally {
      setBusy(false)
    }
  }

  const reviewRow = async (id: number, decision: 'approve' | 'reject') => {
    setReviewingId(id)
    setError(null)
    setNotice(null)
    try {
      await api.reviewAdminHouseEarning(id, decision)
      setNotice(decision === 'approve' ? t('adminAds.houseRowApproved', { id }) : t('adminAds.houseRowRejected', { id }))
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('adminAds.houseRowErr'))
    } finally {
      setReviewingId(null)
    }
  }

  if (error && !data) {
    return (
      <section className="mb-8 rounded-lg border border-red-900/60 bg-red-950/30 p-4 text-sm text-red-300">
        {error}
      </section>
    )
  }

  if (!data) return null

  const { rate } = data
  const budgetPct = rate.networkBudgetCents > 0
    ? Math.min(100, Math.round((rate.networkSpentThisMonthCents / rate.networkBudgetCents) * 100))
    : 100

  return (
    <section className="mb-8 space-y-5 rounded-xl border border-gray-800 bg-gray-900/60 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">{t('adminAds.houseHeading', { month: rate.month })}</h2>
          <p className="mt-0.5 text-xs text-gray-400">
            {t('adminAds.houseDesc')}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={settleYesterday}
          className="rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white disabled:opacity-50"
        >
          {busy ? t('adminAds.settling') : t('adminAds.settleYesterday')}
        </button>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}
      {notice && <p role="status" className="text-xs text-emerald-400">{notice}</p>}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-lg border border-gray-800 bg-gray-950 p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-gray-500">{t('adminAds.currentHouseRate')}</p>
          <p className="mt-1 text-2xl font-semibold text-white">{usd(rate.rateCpmCents)}</p>
          <p className="mt-1 text-xs text-gray-400">
            {rate.source === 'network_average'
              ? t('adminAds.houseRateAvg', { pct: rate.houseSharePct, rate: usd(rate.networkOwnerRateCpmCents) })
              : t('adminAds.houseRateFloor', { rate: usd(rate.networkOwnerRateCpmCents) })}
          </p>
        </div>

        <div className="rounded-lg border border-gray-800 bg-gray-950 p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-gray-500">{t('adminAds.monthlyNetworkSpend')}</p>
          <p className="mt-1 text-2xl font-semibold text-white">
            {usd(rate.networkSpentThisMonthCents)}{' '}
            <span className="text-sm font-normal text-gray-400">/ {usd(rate.networkBudgetCents)}</span>
          </p>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
            <div
              className={`h-full rounded-full ${rate.networkBudgetExhausted ? 'bg-amber-400' : 'bg-blue-500'}`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-gray-400">
            {rate.networkBudgetExhausted
              ? t('adminAds.budgetReached')
              : t('adminAds.budgetProgress', { pct: budgetPct, cap: usd(rate.sceneMonthlyCapCents) })}
          </p>
        </div>

        <div className="rounded-lg border border-gray-800 bg-gray-950 p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-gray-500">{t('adminAds.flaggedReview')}</p>
          <p className="mt-1 text-2xl font-semibold text-white">{data.flagged.length}</p>
          <p className="mt-1 text-xs text-gray-400">
            {data.flagged.length === 0 ? t('adminAds.noSuspicious') : t('adminAds.heldPending')}
          </p>
        </div>
      </div>

      {data.flagged.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-amber-300">
            {t('adminAds.heldAbuseHeading', { count: data.flagged.length })}
          </h3>
          <TableScroll label={t('adminAds.flaggedAria')}>
            <table className="w-full text-left text-xs">
              <thead className={tableHeadBand}>
                <tr>
                  <th className="px-3 py-2">{t('adminAds.colDay')}</th>
                  <th className="px-3 py-2">{t('adminAds.colSceneSpace')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colVerified')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colWallets')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colHeldAmount')}</th>
                  <th className="px-3 py-2">{t('admin.reason')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colAction')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/80">
                {data.flagged.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2 tabular-nums text-gray-300">{row.day}</td>
                    <td className="px-3 py-2 text-white">
                      {row.sceneName} <span className="text-gray-500">/ {row.elementName}</span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-gray-300">{row.verifiedOnScreenViews.toLocaleString('en-US')}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-gray-300">{row.distinctWallets.toLocaleString('en-US')}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-medium text-amber-300">{usd(row.earnedCents)}</td>
                    <td className="px-3 py-2 text-gray-400">{row.flagReason ?? t('adminAds.flaggedDefault')}</td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          disabled={reviewingId === row.id}
                          onClick={() => reviewRow(row.id, 'approve')}
                          className="rounded bg-emerald-700 px-2.5 py-1 text-xs text-white hover:bg-emerald-600 disabled:opacity-50"
                        >
                          {t('admin.approve')}
                        </button>
                        <button
                          type="button"
                          disabled={reviewingId === row.id}
                          onClick={() => reviewRow(row.id, 'reject')}
                          className="rounded bg-red-700 px-2.5 py-1 text-xs text-white hover:bg-red-600 disabled:opacity-50"
                        >
                          {t('admin.reject')}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </div>
      )}

      {data.byScene.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-gray-400">
            {t('adminAds.thisMonthByScene', { count: data.byScene.length })}
          </h3>
          <TableScroll label={t('adminAds.bySceneAria')}>
            <table className="w-full text-left text-xs">
              <thead className={tableHeadBand}>
                <tr>
                  <th className="px-3 py-2">{t('admin.scene')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colVerifiedHouse')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colAccrued')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colHeld')}</th>
                  <th className="px-3 py-2 text-right">{t('adminAds.colSceneCap')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/80 tabular-nums">
                {data.byScene.map((s) => (
                  <tr key={s.sceneId}>
                    <td className="px-3 py-2 font-medium text-white">{s.sceneName}</td>
                    <td className="px-3 py-2 text-right text-gray-300">{s.monthViews.toLocaleString('en-US')}</td>
                    <td className="px-3 py-2 text-right text-emerald-300">{usd(s.monthEarnedCents)}</td>
                    <td className="px-3 py-2 text-right text-amber-300">{s.heldCents > 0 ? usd(s.heldCents) : '—'}</td>
                    <td className="px-3 py-2 text-right text-gray-400">{usd(s.capCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </div>
      )}
    </section>
  )
}
