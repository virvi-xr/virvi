'use client'

import { useEffect, useState } from 'react'
import type { AdPricingConfig, AdPricingOverview, AdVenueType } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { tableHeadBand, TableScroll } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`
const pct = (ratio: number) => `${(ratio * 100).toFixed(1)}%`

export function AdPricingSection() {
  const api = useApi()
  const { t } = useI18n()
  const [pricing, setPricing] = useState<AdPricingOverview | null>(null)
  const [draft, setDraft] = useState<AdPricingConfig | null>(null)
  const [saving, setSaving] = useState(false)
  const [snapshotting, setSnapshotting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.getAdminAdPricing()
      .then((d) => { setPricing(d.pricing); setDraft(d.pricing.config) })
      .catch((e) => setError(e instanceof Error ? e.message : t('adminAds.pricingLoadErr')))
  }, [])

  if (error && !pricing) {
    return (
      <section className="mb-8 rounded-lg border border-red-900/60 bg-red-950/30 p-4 text-sm text-red-300">
        {error}
      </section>
    )
  }

  if (!pricing || !draft) return null

  const saveConfig = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.updateAdminAdPricing(draft)
      setPricing(res.pricing)
      setDraft(res.pricing.config)
      setNotice(t('adminAds.pricingSaved'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('adminAds.pricingSaveErr'))
    } finally {
      setSaving(false)
    }
  }

  const recordSnapshot = async () => {
    setSnapshotting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.snapshotAdminAdPricing('Manual admin snapshot')
      setPricing(res.pricing)
      setNotice(t('adminAds.snapshotRecorded'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('adminAds.snapshotErr'))
    } finally {
      setSnapshotting(false)
    }
  }

  const setVenueOverride = (vt: AdVenueType, raw: string) => {
    const next = { ...draft.venueOverridesCents }
    if (!raw.trim()) {
      delete next[vt]
    } else {
      const dollars = Number(raw)
      if (Number.isFinite(dollars) && dollars > 0) next[vt] = Math.round(dollars * 100)
    }
    setDraft({ ...draft, venueOverridesCents: next })
  }

  const na = pricing.networkAverage

  return (
    <section className="mb-8 space-y-5 rounded-xl border border-gray-800 bg-gray-900/60 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">{t('adminAds.pricingHeading')}</h2>
          <p className="mt-0.5 text-xs text-gray-400">
            {t('adminAds.pricingDesc')}
          </p>
        </div>
        <button
          type="button"
          disabled={snapshotting}
          onClick={recordSnapshot}
          className="rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white disabled:opacity-50"
        >
          {snapshotting ? t('adminAds.recording') : t('adminAds.recordSnapshot')}
        </button>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}
      {notice && <p role="status" className="text-xs text-emerald-400">{notice}</p>}

      {/* Network Average Paid Owner Rate */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-lg border border-gray-800 bg-gray-950 p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-gray-500">
            {t('adminAds.effOwnerRate')}
          </p>
          <p className="mt-1 text-2xl font-semibold text-white">{usd(na.effectiveOwnerRateCpmCents)}</p>
          <p className="mt-1 text-xs text-gray-400">
            {na.calculable
              ? t('adminAds.livePaidAvg', { days: na.windowDays, gross: usd(na.grossCpmCents ?? 0) })
              : t('adminAds.floorFallback', { floor: usd(draft.floorCpmCents) })}
          </p>
        </div>
        <div className="rounded-lg border border-gray-800 bg-gray-950 p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-gray-500">
            {t('adminAds.trailingVolume', { days: na.windowDays })}
          </p>
          <p className="mt-1 text-2xl font-semibold text-white">
            {na.paidViews.toLocaleString('en-US')} <span className="text-sm font-normal text-gray-400">{t('adminAds.viewsWord')}</span>
          </p>
          <p className="mt-1 text-xs text-gray-400">
            {na.paidCampaigns === 1
              ? t('adminAds.paidCampaignsOne', { count: na.paidCampaigns, minViews: draft.networkAvgMinViews.toLocaleString('en-US'), minCamps: draft.networkAvgMinCampaigns })
              : t('adminAds.paidCampaignsMany', { count: na.paidCampaigns, minViews: draft.networkAvgMinViews.toLocaleString('en-US'), minCamps: draft.networkAvgMinCampaigns })}
          </p>
        </div>
        <div className="rounded-lg border border-gray-800 bg-gray-950 p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-gray-500">
            {t('adminAds.payoutRules')}
          </p>
          <p className="mt-1 text-2xl font-semibold text-white">{t('adminAds.payoutMin', { amount: usd(draft.payoutMinCents) })}</p>
          <p className="mt-1 text-xs text-gray-400">
            {t('adminAds.payoutHoldMeta', { days: draft.payoutHoldDays, count: pricing.snapshots.length })}
          </p>
        </div>
      </div>

      {na.reason && (
        <p className="rounded-md border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          {na.reason}
        </p>
      )}

      {/* Pricing parameters form */}
      <form onSubmit={saveConfig} className="space-y-4 rounded-lg border border-gray-800 bg-gray-950/70 p-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <label className="block text-xs text-gray-400">
            {t('adminAds.floorCpm')}
            <input
              type="number"
              step="0.50"
              min="1"
              value={(draft.floorCpmCents / 100).toFixed(2)}
              onChange={(e) => setDraft({ ...draft, floorCpmCents: Math.max(100, Math.round(Number(e.target.value) * 100)) })}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-xs text-gray-400">
            {t('adminAds.launchCpm')}
            <input
              type="number"
              step="0.50"
              min="1"
              value={(draft.startingNetworkCpmCents / 100).toFixed(2)}
              onChange={(e) => setDraft({ ...draft, startingNetworkCpmCents: Math.max(100, Math.round(Number(e.target.value) * 100)) })}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-xs text-gray-400">
            {t('adminAds.specificPremium')}
            <input
              type="number"
              min="5"
              max="200"
              value={draft.specificSpacePremiumPct}
              onChange={(e) => setDraft({ ...draft, specificSpacePremiumPct: Number(e.target.value) })}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-xs text-gray-400">
            {t('adminAds.minRentalWeeks')}
            <input
              type="number"
              min="1"
              max="12"
              value={draft.minRentalWeeks}
              onChange={(e) => setDraft({ ...draft, minRentalWeeks: Number(e.target.value) })}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-xs text-gray-400">
            {t('adminAds.minViewsWeek')}
            <input
              type="number"
              min="10"
              value={draft.minRentalWeeklyViews}
              onChange={(e) => setDraft({ ...draft, minRentalWeeklyViews: Number(e.target.value) })}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-xs text-gray-400">
            {t('adminAds.payoutHoldDays')}
            <input
              type="number"
              min="0"
              max="90"
              value={draft.payoutHoldDays}
              onChange={(e) => setDraft({ ...draft, payoutHoldDays: Number(e.target.value) })}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
            />
          </label>
        </div>

        {/* House-ad rate, budget caps, and abuse thresholds (LIV-62) */}
        <div className="border-t border-gray-800 pt-3">
          <p className="mb-2 text-xs font-medium text-gray-300">{t('adminAds.houseLimitsHeading')}</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <label className="block text-xs text-gray-400">
              {t('adminAds.houseShare')}
              <input
                type="number"
                min="5"
                max="75"
                value={draft.houseSharePct}
                onChange={(e) => setDraft({ ...draft, houseSharePct: Number(e.target.value) })}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
              />
            </label>
            <label className="block text-xs text-gray-400">
              {t('adminAds.interimHouseCpm')}
              <input
                type="number"
                step="0.25"
                min="0.25"
                value={(draft.houseInterimFloorCpmCents / 100).toFixed(2)}
                onChange={(e) => setDraft({ ...draft, houseInterimFloorCpmCents: Math.max(25, Math.round(Number(e.target.value) * 100)) })}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
              />
            </label>
            <label className="block text-xs text-gray-400">
              {t('adminAds.monthlyBudget')}
              <input
                type="number"
                step="50"
                min="0"
                value={(draft.houseMonthlyNetworkBudgetCents / 100).toFixed(0)}
                onChange={(e) => setDraft({ ...draft, houseMonthlyNetworkBudgetCents: Math.max(0, Math.round(Number(e.target.value) * 100)) })}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
              />
            </label>
            <label className="block text-xs text-gray-400">
              {t('adminAds.perSceneCap')}
              <input
                type="number"
                step="10"
                min="0"
                value={(draft.houseMonthlySceneCapCents / 100).toFixed(0)}
                onChange={(e) => setDraft({ ...draft, houseMonthlySceneCapCents: Math.max(0, Math.round(Number(e.target.value) * 100)) })}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
              />
            </label>
            <label className="block text-xs text-gray-400">
              {t('adminAds.minWalletsDay')}
              <input
                type="number"
                min="1"
                max="500"
                value={draft.houseMinDistinctWalletsPerDay}
                onChange={(e) => setDraft({ ...draft, houseMinDistinctWalletsPerDay: Number(e.target.value) })}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
              />
            </label>
            <label className="block text-xs text-gray-400">
              {t('adminAds.hopFlag')}
              <input
                type="number"
                min="2"
                max="100"
                value={draft.houseMaxScenesPerWalletPerDay}
                onChange={(e) => setDraft({ ...draft, houseMaxScenesPerWalletPerDay: Number(e.target.value) })}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-sm text-white"
              />
            </label>
          </div>
        </div>

        {/* Venue Network Rates + Optional Overrides */}
        <div>
          <p className="mb-2 text-xs font-medium text-gray-300">{t('adminAds.venueRatesHeading')}</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {pricing.venueRates.map((vr) => (
              <label key={vr.venueType} className="block rounded border border-gray-800 bg-gray-900/70 p-2.5 text-xs text-gray-400">
                <span className="block font-medium text-gray-200">{vr.label}</span>
                <span className="block text-[11px] text-gray-500">
                  {t('adminAds.venueLiveRate', { net: usd(vr.networkCpmCents), owner: usd(vr.ownerCpmCents) })}
                </span>
                <input
                  type="number"
                  step="0.50"
                  min="1"
                  placeholder={t('adminAds.autoPlaceholder')}
                  aria-label={t('adminAds.venueOverrideAria', { label: vr.label })}
                  value={draft.venueOverridesCents[vr.venueType] !== undefined ? (draft.venueOverridesCents[vr.venueType]! / 100).toFixed(2) : ''}
                  onChange={(e) => setVenueOverride(vr.venueType, e.target.value)}
                  className="mt-1.5 w-full rounded border border-gray-800 bg-gray-950 px-2 py-1 text-xs text-white"
                />
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-end gap-3">
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? t('adminAds.savingDots') : t('adminAds.savePricingBtn')}
          </button>
        </div>
      </form>

      {/* Per-space computed prices & traffic breakdown */}
      {pricing.spaces.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-gray-400">
            {t('adminAds.spacePricesHeading', { count: pricing.spaces.length })}
          </h3>
          <TableScroll label={t('adminAds.spacePricesAria')}>
            <table className="w-full text-left text-xs">
              <thead className={tableHeadBand}>
                <tr>
                  <th className="px-3 py-2">{t('admin.colSpace')}</th>
                  <th className="px-3 py-2">{t('adminAds.colVenue')}</th>
                  <th className="px-3 py-2">{t('adminAds.colVerifiedViews')}</th>
                  <th className="px-3 py-2">{t('adminAds.colLookClick')}</th>
                  <th className="px-3 py-2">{t('adminAds.colNetworkCpm')}</th>
                  <th className="px-3 py-2">{t('adminAds.colSpecificCpm')}</th>
                  <th className="px-3 py-2">{t('adminAds.colWeeklyRental')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/80">
                {pricing.spaces.map((sp) => (
                  <tr key={sp.elementId} className="hover:bg-white/[0.02]">
                    <td className="px-3 py-2">
                      <p className="font-medium text-gray-200">{sp.sceneName} · {sp.elementName}</p>
                      <p className="text-[11px] text-gray-500">{sp.inputs.summary}</p>
                    </td>
                    <td className="px-3 py-2 capitalize text-gray-300">{sp.venueType}</td>
                    <td className="px-3 py-2 text-gray-300">
                      {sp.traffic.verifiedOnScreenViews.toLocaleString('en-US')}
                      <span className="block text-[11px] text-gray-500">
                        {Math.round(sp.traffic.weeklyOnScreenViews)}/wk · {sp.traffic.weeksWithData}w
                      </span>
                    </td>
                    <td className="px-3 py-2 text-gray-300">
                      {pct(sp.traffic.lookRate)} / {pct(sp.traffic.clickRate)}
                      <span className="block text-[11px] text-gray-500">×{sp.inputs.qualityMultiplier.toFixed(2)}</span>
                    </td>
                    <td className="px-3 py-2 text-gray-300">{usd(sp.networkCpmCents)}</td>
                    <td className="px-3 py-2 font-medium text-white">
                      {usd(sp.specificCpmCents)}
                      {sp.specificOverride && <span className="ml-1 text-[10px] text-amber-300">{t('adminAds.overrideTag')}</span>}
                    </td>
                    <td className="px-3 py-2 text-gray-300">
                      {sp.weeklyRentalCents !== null ? (
                        <span className="font-medium text-emerald-300">{usd(sp.weeklyRentalCents)}/wk</span>
                      ) : (
                        <span className="text-[11px] text-gray-500">{sp.rentalIneligibleReason}</span>
                      )}
                    </td>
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
