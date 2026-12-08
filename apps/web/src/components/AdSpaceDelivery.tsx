'use client'

import { useEffect, useState } from 'react'
import type { OwnerAdSpaceReport, OwnerHouseEarningsSummary } from '@virvixr/shared'
import type { useApi } from '@/lib/api'
import { clickRate, guestViews } from '@/lib/ads'
import { TableScroll } from '@/components/ui'

const RANGES = [7, 30, 90] as const
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`

/**
 * LIV-38 + LIV-62: what this ad space delivered, per ad, for the scene's owner, plus accrued house-ad earnings.
 */
export default function AdSpaceDelivery({ elementId, api }: { elementId: string; api: ReturnType<typeof useApi> }) {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30)
  const [report, setReport] = useState<OwnerAdSpaceReport | null>(null)
  const [house, setHouse] = useState<OwnerHouseEarningsSummary | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    setFailed(false)
    api.getAdSpaceReport(elementId, days).then((d) => { if (live) setReport(d.report) }, () => { if (live) setFailed(true) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elementId, days])

  useEffect(() => {
    let live = true
    api.getOwnerHouseEarnings().then((d) => { if (live) setHouse(d.earnings) }, () => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elementId])

  const spaceHouseRows = house?.rows.filter((r) => r.elementId === elementId) ?? []
  const spaceAccruedCents = spaceHouseRows
    .filter((r) => r.status === 'accrued' || r.status === 'paid')
    .reduce((sum, r) => sum + r.earnedCents, 0)

  const guests = report ? guestViews(report.totals) : 0
  return (
    <div className="space-y-2 border-t border-gray-800 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-gray-500">What this space delivered</span>
        <select aria-label="Delivery period" value={days} onChange={(e) => setDays(Number(e.target.value) as typeof days)}
          className="rounded border border-gray-800 bg-gray-950 px-2 py-1 text-xs text-white outline-none focus:border-blue-400">
          {RANGES.map((d) => <option key={d} value={d}>Last {d} days</option>)}
        </select>
      </div>
      {failed && <p className="text-xs text-red-400">Couldn’t load the delivery numbers.</p>}
      {report && report.ads.length === 0 && <p className="text-sm text-gray-500">No ad has shown here in the last {report.days} days.</p>}
      {report && report.ads.length > 0 && (
        <TableScroll label="Ad delivery">
          <table className="w-full min-w-[28rem] text-left text-sm">
            <thead className="text-xs text-gray-500">
              <tr>
                <th scope="col" className="py-1 pr-3 font-normal">Ad</th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">In scene</th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">On screen</th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">Looked at</th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">Clicked</th>
                <th scope="col" className="py-1 text-right font-normal">Click rate</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {report.ads.map((a) => (
                <tr key={a.adId} className="border-t border-gray-800">
                  <td className="py-1.5 pr-3">
                    <span className="text-white">{a.name}</span>
                    {a.house && <span className="ml-2 rounded bg-gray-800 px-1.5 py-0.5 text-xs text-gray-400">Virvi</span>}
                  </td>
                  <td className="py-1.5 pr-3 text-right">{a.scene}</td>
                  <td className="py-1.5 pr-3 text-right">{a.screen}</td>
                  <td className="py-1.5 pr-3 text-right">{a.look}</td>
                  <td className="py-1.5 pr-3 text-right">{a.click}</td>
                  <td className="py-1.5 text-right">{clickRate(a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
      {report && (
        <p className="text-xs text-gray-500">
          Verified wallets, each counted once a day.{guests > 0 && ` Guests without a verified wallet added ${guests} more ${guests === 1 ? 'view' : 'views'}, which campaigns don’t count.`}
        </p>
      )}
      {house && (
        <div className="mt-2 space-y-2 rounded-lg border border-gray-800 bg-gray-900/60 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-gray-200">House-ad earnings</span>
            <span className="text-xs text-gray-400">
              Current rate: <strong className="text-white">{usd(house.rate.rateCpmCents)}</strong> / 1k verified on-screen views
              {' '}({house.rate.source === 'network_average' ? `${house.rate.houseSharePct}% of paid network avg` : 'interim floor'})
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
            <div className="rounded border border-gray-800 bg-gray-950 px-2.5 py-2">
              <span className="block text-[11px] text-gray-500">This space (accrued)</span>
              <span className="font-semibold text-white">{usd(spaceAccruedCents)}</span>
            </div>
            <div className="rounded border border-gray-800 bg-gray-950 px-2.5 py-2">
              <span className="block text-[11px] text-gray-500">All scenes unpaid</span>
              <span className="font-semibold text-white">{usd(house.accruedUnpaidCents)}</span>
            </div>
            <div className="rounded border border-gray-800 bg-gray-950 px-2.5 py-2">
              <span className="block text-[11px] text-gray-500">Monthly scene cap</span>
              <span className="font-semibold text-white">{usd(house.rate.sceneMonthlyCapCents)}</span>
            </div>
          </div>
          {house.heldForReviewCents > 0 && (
            <p className="text-xs text-amber-300">
              {usd(house.heldForReviewCents)} is currently held for routine traffic review.
            </p>
          )}
          {house.rate.networkBudgetExhausted && (
            <p className="rounded border border-amber-800/60 bg-amber-950/40 px-2.5 py-1.5 text-xs text-amber-200">
              Virvi’s monthly house-ad budget is reached for {house.rate.month}. House ads still keep opted-in spaces filled and resume accruing next month.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
