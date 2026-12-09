'use client'

import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { tierName } from '@/lib/billing'
import {
  COST_CADENCE_LABELS,
  COST_CATEGORY_OPTIONS,
  VIRVI_COST_PRESETS,
  currentMonthStr,
  formatSignedUsd,
  formatUsd,
  shiftMonthStr,
  type AdminCostCadence,
  type AdminCostCategory,
  type AdminCostEntryView,
  type AdminMonthlyCostsReport,
} from '@/lib/admin-costs'
import { useCallback, useEffect, useState } from 'react'
import {
  Badge,
  ConfirmAction,
  Dialog,
  PageHeader,
  PrimaryButton,
  Skeleton,
  TableScroll,
  tableHeadBand,
} from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'

interface EntryFormState {
  id: string | null
  name: string
  vendor: string
  category: AdminCostCategory
  cadence: AdminCostCadence
  amountUsd: string
  startMonth: string
  endMonth: string
  notes: string
  active: boolean
}

function emptyForm(month: string): EntryFormState {
  return {
    id: null,
    name: '',
    vendor: '',
    category: 'infrastructure',
    cadence: 'monthly',
    amountUsd: '',
    startMonth: month,
    endMonth: '',
    notes: '',
    active: true,
  }
}

function formFromEntry(entry: AdminCostEntryView): EntryFormState {
  return {
    id: entry.id,
    name: entry.name,
    vendor: entry.vendor,
    category: entry.category,
    cadence: entry.cadence,
    amountUsd: (entry.amountCents / 100).toFixed(2),
    startMonth: entry.startMonth,
    endMonth: entry.endMonth ?? '',
    notes: entry.notes,
    active: entry.active,
  }
}

function shortAddress(addr: string | null, notConfigured: string): string {
  if (!addr) return notConfigured
  if (addr.length <= 14) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

export default function AdminCostsPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t } = useI18n()
  const thisMonth = currentMonthStr()
  const [month, setMonth] = useState(thisMonth)
  const [report, setReport] = useState<AdminMonthlyCostsReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncingLive, setSyncingLive] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Modal state for adding / editing vendor ledger entries
  const [dialogOpen, setDialogOpen] = useState(false)
  const [form, setForm] = useState<EntryFormState>(() => emptyForm(thisMonth))
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [hideAdminAi, setHideAdminAi] = useState(false)

  const loadReport = useCallback(async (targetMonth: string, live: boolean) => {
    setError(null)
    if (live) setSyncingLive(true)
    else setLoading(true)
    try {
      const data = await api.getAdminCosts(targetMonth, live)
      setReport(data)
    } catch (err) {
      setError((err as Error).message || t('adminCost.loadErr'))
    } finally {
      setLoading(false)
      setSyncingLive(false)
    }
  }, [api, t])

  useEffect(() => {
    if (user?.role !== 'admin') return
    void loadReport(month, false)
  }, [user?.role, month, loadReport])

  if (user?.role !== 'admin') {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-gray-400">{t('admin.accessDenied')}</p>
      </div>
    )
  }

  const openNewModal = (preset?: (typeof VIRVI_COST_PRESETS)[number]) => {
    setFormError(null)
    if (preset) {
      setForm({
        id: null,
        name: preset.name,
        vendor: preset.vendor,
        category: preset.category,
        cadence: preset.cadence,
        amountUsd: preset.defaultUsd,
        startMonth: month,
        endMonth: '',
        notes: preset.notes,
        active: true,
      })
    } else {
      setForm(emptyForm(month))
    }
    setDialogOpen(true)
  }

  const openEditModal = (entry: AdminCostEntryView) => {
    setFormError(null)
    setForm(formFromEntry(entry))
    setDialogOpen(true)
  }

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    setSaving(true)
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        vendor: form.vendor.trim(),
        category: form.category,
        cadence: form.cadence,
        amountUsd: form.amountUsd.trim(),
        startMonth: form.startMonth,
        endMonth: form.cadence === 'one_time' ? null : (form.endMonth.trim() || null),
        notes: form.notes.trim(),
        active: form.active,
      }
      if (form.id) {
        await api.updateAdminCostEntry(form.id, payload)
      } else {
        await api.createAdminCostEntry(payload)
      }
      setDialogOpen(false)
      await loadReport(month, Boolean(report?.live))
    } catch (err) {
      setFormError((err as Error).message || t('adminCost.saveErr'))
    } finally {
      setSaving(false)
    }
  }

  const handleToggleActive = async (entry: AdminCostEntryView) => {
    setError(null)
    setBusyId(entry.id)
    try {
      await api.updateAdminCostEntry(entry.id, { active: !entry.active })
      await loadReport(month, Boolean(report?.live))
    } catch (err) {
      setError((err as Error).message || t('adminCost.updateErr'))
    } finally {
      setBusyId(null)
    }
  }

  const handleDeleteEntry = async (entry: AdminCostEntryView) => {
    setError(null)
    setBusyId(entry.id)
    try {
      await api.deleteAdminCostEntry(entry.id)
      await loadReport(month, Boolean(report?.live))
    } catch (err) {
      setError((err as Error).message || t('adminCost.deleteErr'))
    } finally {
      setBusyId(null)
    }
  }

  const handleExportCsv = async () => {
    setError(null)
    setExporting(true)
    try {
      await api.exportAdminCostsCsv(month)
    } catch (err) {
      setError((err as Error).message || t('adminCost.exportErr'))
    } finally {
      setExporting(false)
    }
  }

  const summary = report?.summary
  const activeLedgerCount = report ? report.entries.filter((e) => e.appliesToSelectedMonth).length : 0
  const maxCategoryCents = report
    ? Math.max(1, ...report.categories.map((c) => c.totalCents))
    : 1

  const parsedFormUsd = Number(form.amountUsd)
  const monthlyPreviewUsd =
    Number.isFinite(parsedFormUsd) && parsedFormUsd > 0
      ? form.cadence === 'annual'
        ? parsedFormUsd / 12
        : parsedFormUsd
      : null

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        crumbs={[t('admin.crumbSystem'), { label: t('admin.crumbAdmin'), href: '/admin' }, t('admin.linkCosts')]}
        title={t('adminCost.title')}
        subtitle={t('adminCost.subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-md border border-gray-800 bg-gray-900 p-0.5">
              <button
                type="button"
                onClick={() => setMonth((m) => shiftMonthStr(m, -1))}
                className="rounded px-2.5 py-1.5 text-xs text-gray-300 hover:bg-gray-800 hover:text-white"
                aria-label={t('adminCost.prevMonthAria')}
              >
                {t('adminCost.prevBtn')}
              </button>
              <label className="sr-only" htmlFor="admin-costs-month">{t('adminCost.selectedMonthAria')}</label>
              <input
                id="admin-costs-month"
                type="month"
                value={month}
                onChange={(e) => {
                  if (/^\d{4}-\d{2}$/.test(e.target.value)) setMonth(e.target.value)
                }}
                className="bg-transparent px-2 py-1 text-xs font-mono text-white outline-none"
              />
              <button
                type="button"
                onClick={() => setMonth((m) => shiftMonthStr(m, 1))}
                className="rounded px-2.5 py-1.5 text-xs text-gray-300 hover:bg-gray-800 hover:text-white"
                aria-label={t('adminCost.nextMonthAria')}
              >
                {t('adminCost.nextBtn')}
              </button>
            </div>
            {month !== thisMonth && (
              <button
                type="button"
                onClick={() => setMonth(thisMonth)}
                className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-xs text-gray-300 hover:border-gray-700 hover:text-white"
              >
                {t('adminCost.thisMonth')}
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadReport(month, true)}
              disabled={syncingLive || loading}
              className="rounded-md border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-200 hover:border-cyan-400 disabled:opacity-50"
            >
              {syncingLive ? t('adminCost.syncingLive') : t('adminCost.syncLiveBills')}
            </button>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={exporting || loading}
              className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-xs text-gray-200 hover:border-gray-700 disabled:opacity-50"
            >
              {exporting ? t('adminCost.exporting') : t('admin.exportCsv')}
            </button>
          </div>
        }
      />

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200" role="alert">
          {error}
        </div>
      )}

      {loading || !report || !summary ? (
        <Skeleton rows={4} className="h-28" />
      ) : (
        <>
          {/* Top KPI Summary Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
              <p className="text-xs uppercase tracking-wider text-gray-400">{t('adminCost.kpiSpend')}</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono text-white">
                {formatUsd(summary.totalCostCents)}
              </p>
              <p className="mt-1 text-xs text-gray-500">
                {t('adminCost.kpiSpendDetail', { ai: formatUsd(summary.variableAiCents), bills: formatUsd(summary.vendorLedgerCents), fees: formatUsd(summary.paymentFeesCents + summary.r2EstimatedCents) })}
              </p>
            </div>

            <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
              <p className="text-xs uppercase tracking-wider text-gray-400">{t('adminCost.kpiRevenue')}</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono text-white">
                {formatUsd(summary.totalRevenueCents)}
              </p>
              <p className="mt-1 text-xs text-gray-500">
                {t('adminCost.kpiRevenueDetail', { studio: formatUsd(summary.studioRevenueCents), beat: formatUsd(summary.beatRevenueCents), mrr: formatUsd(summary.subscriptionMrrCents) })}
              </p>
            </div>

            <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
              <p className="text-xs uppercase tracking-wider text-gray-400">{t('adminCost.kpiNet', { month: report.month })}</p>
              <p
                className={`mt-1.5 text-2xl font-semibold font-mono ${
                  summary.netCents >= 0 ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {formatSignedUsd(summary.netCents)}
              </p>
              <p className="mt-1 text-xs text-gray-500">
                {summary.netCents >= 0 ? t('adminCost.netPositive') : t('adminCost.netBurn')}
              </p>
            </div>

            <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
              <p className="text-xs uppercase tracking-wider text-gray-400">{t('adminCost.kpiAi')}</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono text-white">
                {formatUsd(summary.variableAiCents)}
              </p>
              <p className="mt-1 text-xs text-gray-500">
                {t('adminCost.kpiAiDetail', { prompts: summary.studioPrompts.toLocaleString(), msgs: summary.assistantMessages.toLocaleString() })}
              </p>
            </div>

            <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
              <p className="text-xs uppercase tracking-wider text-gray-400">{t('adminCost.kpiBills')}</p>
              <p className="mt-1.5 text-2xl font-semibold font-mono text-white">
                {formatUsd(summary.vendorLedgerCents)}
              </p>
              <p className="mt-1 text-xs text-gray-500">
                {activeLedgerCount === 1 ? t('adminCost.kpiBillsOne', { count: activeLedgerCount, month: report.month }) : t('adminCost.kpiBillsMany', { count: activeLedgerCount, month: report.month })}
              </p>
            </div>
          </div>

          {/* Category Breakdown + 6-Month Trend */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="rounded-lg border border-gray-800 bg-gray-900 p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-white">{t('adminCost.spendByCat')}</h2>
                  <p className="text-xs text-gray-400">{t('adminCost.spendByCatDesc')}</p>
                </div>
                <span className="font-mono text-xs text-gray-400">{report.month}</span>
              </div>
              <div className="space-y-3">
                {report.categories.map((cat) => {
                  const pct = summary.totalCostCents > 0 ? Math.round((cat.totalCents / summary.totalCostCents) * 100) : 0
                  const barWidth = cat.totalCents > 0 ? Math.max(3, Math.round((cat.totalCents / maxCategoryCents) * 100)) : 0
                  return (
                    <div key={cat.category} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="text-gray-200">{cat.label}</span>
                        <span className="font-mono text-gray-200">
                          {formatUsd(cat.totalCents)}{' '}
                          <span className="text-xs text-gray-500">({pct}%)</span>
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-gray-800">
                        <div
                          className="h-full rounded-full bg-cyan-400/80 transition-all"
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                      {(cat.autoCents > 0 || cat.ledgerCents > 0) && (
                        <div className="flex items-center justify-between text-[11px] text-gray-500">
                          <span>{t('adminCost.autoPrefix', { amount: formatUsd(cat.autoCents) })}</span>
                          <span>{t('adminCost.ledgerPrefix', { amount: formatUsd(cat.ledgerCents) })}</span>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>

            <section className="rounded-lg border border-gray-800 bg-gray-900 p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-white">{t('adminCost.trendHeading')}</h2>
                  <p className="text-xs text-gray-400">{t('adminCost.trendDesc')}</p>
                </div>
              </div>
              <TableScroll label={t('adminCost.trendAria')}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className={tableHeadBand}>
                      <th className="py-2 pr-3">{t('adminCost.colMonth')}</th>
                      <th className="py-2 px-2 text-right">{t('adminCost.colAi')}</th>
                      <th className="py-2 px-2 text-right">{t('adminCost.colBills')}</th>
                      <th className="py-2 px-2 text-right">{t('adminCost.colTotalCost')}</th>
                      <th className="py-2 px-2 text-right">{t('adminCost.colRevenue')}</th>
                      <th className="py-2 pl-2 text-right">{t('adminCost.colNetPl')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {report.trend.map((row) => {
                      const selected = row.month === report.month
                      return (
                        <tr
                          key={row.month}
                          onClick={() => setMonth(row.month)}
                          className={`cursor-pointer transition-colors hover:bg-white/[0.03] ${
                            selected ? 'bg-cyan-500/10' : ''
                          }`}
                        >
                          <td className="py-2.5 pr-3 font-mono text-xs text-white">
                            {row.month}
                            {selected && <span className="ml-1.5 text-[10px] text-cyan-300">●</span>}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs text-gray-300">
                            {formatUsd(row.variableAiCents)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs text-gray-300">
                            {formatUsd(row.vendorLedgerCents)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs font-medium text-white">
                            {formatUsd(row.totalCostCents)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs text-gray-200">
                            {formatUsd(row.totalRevenueCents)}
                          </td>
                          <td
                            className={`py-2.5 pl-2 text-right font-mono text-xs font-medium ${
                              row.netCents >= 0 ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {formatSignedUsd(row.netCents)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </TableScroll>
            </section>
          </div>

          {/* Auto-Tracked Usage + Footprint & Live Vendor Sync */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-white">{t('adminCost.autoHeading')}</h2>
                <p className="text-xs text-gray-400">{t('adminCost.autoDesc')}</p>
              </div>
              <TableScroll label={t('adminCost.autoAria')}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className={tableHeadBand}>
                      <th className="py-2 pr-3">{t('adminCost.colCostItem')}</th>
                      <th className="py-2 px-2">{t('adminCost.colVendor')}</th>
                      <th className="py-2 pl-2 text-right">{t('adminCost.colAmount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {report.autoLineItems.map((item) => (
                      <tr key={item.id}>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-gray-200">{item.name}</div>
                          <div className="text-xs text-gray-500">{item.detail}</div>
                        </td>
                        <td className="py-2.5 px-2 text-xs text-gray-400">{item.vendor}</td>
                        <td className="py-2.5 pl-2 text-right font-mono text-xs text-white">
                          {formatUsd(item.amountCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>

              <div className="grid grid-cols-1 gap-3 border-t border-gray-800 pt-4 sm:grid-cols-2">
                <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
                  <p className="text-xs text-gray-400">{t('adminCost.studioMargin')}</p>
                  <p
                    className={`mt-1 font-mono text-base font-semibold ${
                      report.unitEconomics.studioMarginCents >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {formatSignedUsd(report.unitEconomics.studioMarginCents)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-gray-500">
                    {t('adminCost.studioMarginDetail', { rev: formatUsd(summary.studioRevenueCents), ai: formatUsd(summary.studioPaidAiCents + summary.studioTrialAiCents) })}
                  </p>
                </div>
                <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
                  <p className="text-xs text-gray-400">{t('adminCost.assistantVsMrr')}</p>
                  <p
                    className={`mt-1 font-mono text-base font-semibold ${
                      report.unitEconomics.assistantVsMrrCents >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {formatSignedUsd(report.unitEconomics.assistantVsMrrCents)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-gray-500">
                    {summary.activePaidSubscriptions === 1
                      ? t('adminCost.paidSubsOne', { count: summary.activePaidSubscriptions, tiers: Object.entries(summary.subscriptionsByTier).map(([k, v]) => `${tierName(k)}: ${v}`).join(', ') || t('adminCost.noSubsNote') })
                      : t('adminCost.paidSubsMany', { count: summary.activePaidSubscriptions, tiers: Object.entries(summary.subscriptionsByTier).map(([k, v]) => `${tierName(k)}: ${v}`).join(', ') || t('adminCost.noSubsNote') })}
                  </p>
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-white">{t('adminCost.infraHeading')}</h2>
                  <p className="text-xs text-gray-400">{t('adminCost.infraDesc')}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadReport(month, true)}
                  disabled={syncingLive}
                  className="rounded-md border border-gray-700 bg-gray-800 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  {syncingLive ? t('adminCost.syncing') : report.live ? t('adminCost.refreshLive') : t('adminCost.pullLive')}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
                  <p className="text-[11px] uppercase tracking-wider text-gray-500">{t('adminCost.r2Storage')}</p>
                  <p className="mt-1 font-mono text-base font-semibold text-white">
                    {report.footprint.r2StorageGb.toFixed(2)} GB
                  </p>
                  <p className="text-[11px] text-gray-500">{t('adminCost.perMo', { amount: formatUsd(report.footprint.r2EstimatedMonthlyCents) })}</p>
                </div>
                <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
                  <p className="text-[11px] uppercase tracking-wider text-gray-500">{t('adminCost.runningWorlds')}</p>
                  <p className="mt-1 font-mono text-base font-semibold text-white">
                    {report.footprint.runningHyperfyWorlds}
                  </p>
                  <p className="text-[11px] text-gray-500">{t('adminCost.activeHyperfy')}</p>
                </div>
                <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
                  <p className="text-[11px] uppercase tracking-wider text-gray-500">{t('adminCost.streaming')}</p>
                  <p className="mt-1 font-mono text-base font-semibold text-white">
                    {report.footprint.streamingHours.toFixed(1)}h
                  </p>
                  <p className="text-[11px] text-gray-500">{t('adminCost.sessionsCount', { count: report.footprint.streamingSessionsCount })}</p>
                </div>
              </div>

              {!report.live ? (
                <div className="rounded-md border border-dashed border-gray-800 bg-gray-950/40 p-4 text-xs text-gray-400">
                  {t('adminCost.syncHintBefore')}<strong className="text-gray-200">{t('adminCost.syncLiveBills')}</strong>{t('adminCost.syncHintMid1')}
                  <span className="font-mono text-gray-200">{report.month}</span>{t('adminCost.syncHintMid2')}
                  <span className="font-mono">RAILWAY_API_TOKEN</span>{t('adminCost.syncHintAfter')}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">{t('adminCost.stripeBalance', { month: report.month })}</span>
                      <Badge tone={report.live.stripe.configured ? 'success' : 'neutral'}>
                        {report.live.stripe.configured ? t('adminCost.connected') : t('adminCost.notConfigured')}
                      </Badge>
                    </div>
                    {report.live.stripe.error ? (
                      <p className="mt-1 text-red-400">{report.live.stripe.error}</p>
                    ) : report.live.stripe.configured ? (
                      <div className="mt-2 grid grid-cols-2 gap-2 text-gray-300 sm:grid-cols-4">
                        <div>
                          <span className="text-gray-500">{t('adminCost.gross')}</span>{' '}
                          <span className="font-mono">{formatUsd(report.live.stripe.grossCents ?? 0)}</span>
                        </div>
                        <div>
                          <span className="text-gray-500">{t('adminCost.fees')}</span>{' '}
                          <span className="font-mono text-amber-300">{formatUsd(report.live.stripe.feesCents ?? 0)}</span>
                        </div>
                        <div>
                          <span className="text-gray-500">{t('adminCost.refunds')}</span>{' '}
                          <span className="font-mono">{formatUsd(report.live.stripe.refundsCents ?? 0)}</span>
                        </div>
                        <div>
                          <span className="text-gray-500">{t('adminCost.net')}</span>{' '}
                          <span className="font-mono text-emerald-400">{formatUsd(report.live.stripe.netCents ?? 0)}</span>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-1 text-gray-500">{t('adminCost.stripeSecretHint')}</p>
                    )}
                  </div>

                  <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">
                        Railway{report.live.railway.projectName ? ` (${report.live.railway.projectName})` : ''}
                      </span>
                      <Badge tone={report.live.railway.configured ? 'info' : 'neutral'}>
                        {report.live.railway.configured ? t('adminCost.connected') : t('adminCost.optional')}
                      </Badge>
                    </div>
                    {report.live.railway.error ? (
                      <p className="mt-1 text-red-400">{report.live.railway.error}</p>
                    ) : report.live.railway.configured ? (
                      <p className="mt-1 text-gray-300">
                        {t('adminCost.railwayEst')}{' '}
                        <span className="font-mono font-semibold text-white">
                          {formatUsd(report.live.railway.estimatedMonthlyCents ?? 0)}
                        </span>
                      </p>
                    ) : (
                      <p className="mt-1 text-gray-500">
                        {t('adminCost.railwayTokenHintBefore')}<span className="font-mono">RAILWAY_API_TOKEN</span> &amp;{' '}
                        <span className="font-mono">RAILWAY_PROJECT_ID</span>{t('adminCost.railwayTokenHintAfter')}
                      </p>
                    )}
                  </div>

                  <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3 text-xs">
                    <p className="font-medium text-white">{t('adminCost.relayerGas')}</p>
                    <div className="mt-2 space-y-1.5">
                      {report.live.relayerWallets.map((w) => (
                        <div key={w.chain} className="flex items-center justify-between gap-2">
                          <span className="capitalize text-gray-300">
                            {w.chain}{' '}
                            <span className="font-mono text-[11px] text-gray-500">({shortAddress(w.address, t('adminCost.notConfigured'))})</span>
                          </span>
                          <span className="inline-flex items-center gap-2 font-mono">
                            {w.error ? (
                              <span className="text-red-400">{w.error}</span>
                            ) : w.balanceFormatted ? (
                              <>
                                <span className="text-white">{w.balanceFormatted}</span>
                                {w.lowBalance && <Badge tone="warning">{t('adminCost.lowGas')}</Badge>}
                              </>
                            ) : (
                              <span className="text-gray-500">{t('adminCost.notConfigured')}</span>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Top AI Spenders (Per-User AI Cost vs Revenue) */}
          <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white">{t('adminCost.topAiHeading', { month: report.month })}</h2>
                <p className="text-xs text-gray-400">
                  {t('adminCost.topAiDesc')}
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-gray-300">
                <input
                  type="checkbox"
                  checked={hideAdminAi}
                  onChange={(e) => setHideAdminAi(e.target.checked)}
                />
                {t('adminCost.excludeAdmins')}
              </label>
            </div>

            {(() => {
              const allSpenders = report.topAiUsers ?? []
              const visibleSpenders = hideAdminAi
                ? allSpenders.filter((u) => u.role !== 'admin')
                : allSpenders
              if (visibleSpenders.length === 0) {
                return (
                  <div className="rounded-md border border-dashed border-gray-800 px-6 py-8 text-center text-sm text-gray-400">
                    {allSpenders.length > 0 && hideAdminAi
                      ? t('adminCost.allAdminSpend', { month: report.month })
                      : t('adminCost.noAiUsage', { month: report.month })}
                  </div>
                )
              }
              return (
                <TableScroll label={t('adminCost.topAiAria')}>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className={tableHeadBand}>
                        <th className="py-2 pr-3">{t('adminCost.colUser')}</th>
                        <th className="py-2 px-2 text-right">{t('adminCost.colStudioAi')}</th>
                        <th className="py-2 px-2 text-right">{t('adminCost.colAssistantAi')}</th>
                        <th className="py-2 px-2 text-right">{t('adminCost.colTotalAi')}</th>
                        <th className="py-2 px-2 text-right">{t('adminCost.colStudioPaid')}</th>
                        <th className="py-2 pl-2 text-right">{t('adminCost.colNetMargin')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800/70">
                      {visibleSpenders.map((u) => (
                        <tr key={u.userId}>
                          <td className="py-2.5 pr-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-white">{u.displayName}</span>
                              {u.role === 'admin' && <Badge tone="violet">{t('admin.crumbAdmin')}</Badge>}
                              {u.tier !== 'free' && (
                                <Badge tone={u.paidViaStripe ? 'info' : 'neutral'}>
                                  {tierName(u.tier)}{u.paidViaStripe ? '' : t('adminCost.compSuffix')}
                                </Badge>
                              )}
                            </div>
                            {u.email && <div className="text-xs text-gray-500">{u.email}</div>}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs text-gray-200">
                            <div>{formatUsd(u.studioAiCents)}</div>
                            <div className="text-[11px] text-gray-500">{t('adminCost.promptsCount', { count: u.studioPrompts.toLocaleString() })}</div>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs text-gray-200">
                            <div>{formatUsd(u.assistantAiCents)}</div>
                            <div className="text-[11px] text-gray-500">{t('adminCost.msgsCount', { count: u.assistantMessages.toLocaleString() })}</div>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs font-semibold text-amber-300">
                            {formatUsd(u.totalAiCents)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-xs text-gray-200">
                            {formatUsd(u.studioRevenueCents)}
                          </td>
                          <td
                            className={`py-2.5 pl-2 text-right font-mono text-xs font-semibold ${
                              u.netCents >= 0 ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {formatSignedUsd(u.netCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              )
            })()}
          </section>

          {/* Vendor & Recurring Bills Ledger */}
          <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white">{t('adminCost.ledgerHeading')}</h2>
                <p className="text-xs text-gray-400">
                  {t('adminCost.ledgerDesc')}
                </p>
              </div>
              <PrimaryButton type="button" onClick={() => openNewModal()}>
                {t('adminCost.addExpenseBtn')}
              </PrimaryButton>
            </div>

            {/* 1-click Virvi stack presets */}
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-gray-800/80 bg-gray-950/50 p-3">
              <span className="mr-1 text-xs font-medium text-gray-400">{t('adminCost.quickAddLabel')}</span>
              {VIRVI_COST_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => openNewModal(preset)}
                  className="rounded-full border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-gray-300 transition-colors hover:border-cyan-400/60 hover:text-white"
                >
                  + {preset.label}
                </button>
              ))}
            </div>

            {report.entries.length === 0 ? (
              <div className="rounded-md border border-dashed border-gray-800 px-6 py-10 text-center text-sm text-gray-400">
                {t('adminCost.ledgerEmptyBefore')}
                <strong className="text-gray-200">{t('adminCost.addExpenseBtn')}</strong>{t('adminCost.ledgerEmptyAfter')}
              </div>
            ) : (
              <TableScroll label={t('adminCost.ledgerAria')}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className={tableHeadBand}>
                      <th className="py-2 pr-3">{t('adminCost.colExpense')}</th>
                      <th className="py-2 px-2">{t('adminCost.colCategory')}</th>
                      <th className="py-2 px-2">{t('adminCost.colCadence')}</th>
                      <th className="py-2 px-2">{t('adminCost.colActiveRange')}</th>
                      <th className="py-2 px-2 text-right">{t('adminCost.colBilled')}</th>
                      <th className="py-2 px-2 text-right">{report.month}</th>
                      <th className="py-2 pl-2 text-right">{t('admin.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/70">
                    {report.entries.map((entry) => {
                      const catLabel =
                        COST_CATEGORY_OPTIONS.find((c) => c.value === entry.category)?.label ?? entry.category
                      const isBusy = busyId === entry.id
                      return (
                        <tr key={entry.id} className={!entry.active ? 'opacity-60' : undefined}>
                          <td className="py-3 pr-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-white">{entry.name}</span>
                              {!entry.active ? (
                                <Badge tone="neutral">{t('adminAds.paused')}</Badge>
                              ) : entry.appliesToSelectedMonth ? (
                                <Badge tone="success">{t('adminCost.activeBadge')}</Badge>
                              ) : (
                                <Badge tone="neutral">{t('adminCost.outsideMonth', { month: report.month })}</Badge>
                              )}
                            </div>
                            <div className="mt-0.5 text-xs text-gray-500">
                              {entry.vendor ? `${entry.vendor}` : t('adminCost.noVendor')}
                              {entry.notes ? ` · ${entry.notes}` : ''}
                            </div>
                          </td>
                          <td className="py-3 px-2 text-xs text-gray-300">{catLabel}</td>
                          <td className="py-3 px-2 text-xs text-gray-300">{COST_CADENCE_LABELS[entry.cadence]}</td>
                          <td className="py-3 px-2 font-mono text-xs text-gray-400">
                            {entry.cadence === 'one_time'
                              ? entry.startMonth
                              : `${entry.startMonth} → ${entry.endMonth ?? t('adminCost.ongoing')}`}
                          </td>
                          <td className="py-3 px-2 text-right font-mono text-xs text-gray-300">
                            {formatUsd(entry.amountCents)}
                          </td>
                          <td className="py-3 px-2 text-right font-mono text-xs font-semibold text-white">
                            {entry.appliesToSelectedMonth ? formatUsd(entry.monthlyCentsForSelectedMonth) : '—'}
                          </td>
                          <td className="py-3 pl-2 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-2 text-xs">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openEditModal(entry)}
                                className="rounded bg-gray-800 px-2.5 py-1 text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                              >
                                {t('adminCost.edit')}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleActive(entry)}
                                className="rounded bg-gray-800 px-2.5 py-1 text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                              >
                                {entry.active ? t('adminAds.pause') : t('adminAds.resume')}
                              </button>
                              <ConfirmAction
                                prompt={t('adminCost.deleteEntryPrompt', { name: entry.name })}
                                confirmLabel={t('admin.delete')}
                                disabled={isBusy}
                                onConfirm={() => void handleDeleteEntry(entry)}
                                className="rounded bg-red-500/15 px-2.5 py-1 text-red-300 hover:bg-red-500/25 disabled:opacity-50"
                              >
                                {t('admin.delete')}
                              </ConfirmAction>
                            </div>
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
      )}

      {/* Add / Edit Vendor Cost Dialog */}
      <Dialog
        open={dialogOpen}
        onClose={() => { if (!saving) setDialogOpen(false) }}
        title={form.id ? t('adminCost.editExpenseTitle') : t('adminCost.addExpenseTitle')}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveEntry} className="space-y-4">
          {formError && (
            <p className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200" role="alert">
              {formError}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-name">
                {t('adminCost.expenseNameLabel')}
              </label>
              <input
                id="cost-name"
                type="text"
                required
                minLength={2}
                maxLength={120}
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={t('adminCost.expenseNamePlaceholder')}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-vendor">
                {t('adminCost.colVendor')}
              </label>
              <input
                id="cost-vendor"
                type="text"
                maxLength={80}
                value={form.vendor}
                onChange={(e) => setForm((f) => ({ ...f, vendor: e.target.value }))}
                placeholder={t('adminCost.vendorPlaceholder')}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-category">
                {t('adminCost.colCategory')}
              </label>
              <select
                id="cost-category"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as AdminCostCategory }))}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              >
                {COST_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-cadence">
                {t('adminCost.cadenceLabel')}
              </label>
              <select
                id="cost-cadence"
                value={form.cadence}
                onChange={(e) => setForm((f) => ({ ...f, cadence: e.target.value as AdminCostCadence }))}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              >
                <option value="monthly">{t('adminCost.cadenceMonthly')}</option>
                <option value="annual">{t('adminCost.cadenceAnnual')}</option>
                <option value="one_time">{t('adminCost.cadenceOneTime')}</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-amount">
                {form.cadence === 'annual' ? t('adminCost.annualAmountLabel') : t('adminCost.amountLabel')}
              </label>
              <input
                id="cost-amount"
                type="text"
                inputMode="decimal"
                required
                value={form.amountUsd}
                onChange={(e) => setForm((f) => ({ ...f, amountUsd: e.target.value }))}
                placeholder="25.00"
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          {monthlyPreviewUsd !== null && form.cadence === 'annual' && (
            <p className="text-xs text-cyan-300">
              {t('adminCost.annualPreviewBefore')}<span className="font-mono font-semibold">${monthlyPreviewUsd.toFixed(2)}/mo</span>{t('adminCost.annualPreviewAfter')}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-start-month">
                {form.cadence === 'one_time' ? t('adminCost.monthIncurredLabel') : t('adminCost.startMonthLabel')}
              </label>
              <input
                id="cost-start-month"
                type="month"
                required
                value={form.startMonth}
                onChange={(e) => setForm((f) => ({ ...f, startMonth: e.target.value }))}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>

            {form.cadence !== 'one_time' && (
              <div>
                <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-end-month">
                  {t('adminCost.endMonthLabel')}
                </label>
                <input
                  id="cost-end-month"
                  type="month"
                  value={form.endMonth}
                  onChange={(e) => setForm((f) => ({ ...f, endMonth: e.target.value }))}
                  className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-cyan-400"
                />
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs text-gray-400" htmlFor="cost-notes">
              {t('adminCost.notesLabel')}
            </label>
            <textarea
              id="cost-notes"
              rows={2}
              maxLength={500}
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              placeholder={t('adminCost.notesPlaceholder')}
              className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-gray-300">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))}
            />
            {t('adminCost.includeInTotals')}
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => setDialogOpen(false)}
              className="rounded-md bg-gray-800 px-3.5 py-2 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
            >
              {t('common.cancel')}
            </button>
            <PrimaryButton type="submit" disabled={saving}>
              {saving ? t('adminAds.saving') : form.id ? t('adminCost.saveChanges') : t('adminCost.addExpenseSubmit')}
            </PrimaryButton>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
