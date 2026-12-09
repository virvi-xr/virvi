'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { formatReportMarkdown, type EventReport } from '@/lib/command-center'
import { AD_SPACE_MIN_VISITORS, adSpaceSetupHref } from '@/lib/conversion-bridges'
import { presentLabel } from '@/lib/analytics/attendance'
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from '@/components/icons'
import { Badge, Skeleton } from '@/components/ui'
import EventAttendance from '@/components/EventAttendance'

/**
 * Shareable Post-Event Report mounted inside `/events?id=<eventId>&tab=report` (IA-4 / LIV-263).
 * Summarizes cross-platform visitors, peak concurrency, BEAT claims, Drops/Raffles awarded,
 * and Ad impressions, with Markdown copy and Print/PDF export for sponsors and collaborators.
 */
export function EventReportView({
  event,
}: {
  event: { id: string; name: string; startTime?: string | null; endTime?: string | null }
}) {
  const { t } = useI18n()
  const api = useApi()
  const [report, setReport] = useState<EventReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    api.getEventReport(event.id)
      .then((data) => { if (live) setReport(data) })
      .catch(() => { if (live) setError(t('eventReport.loadError')) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [api, event.id, t])

  const copySummary = () => {
    if (!report) return
    navigator.clipboard.writeText(formatReportMarkdown(report)).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  if (loading) return <Skeleton rows={3} className="h-24" />
  if (error || !report) return <p className="text-sm text-red-400" role="alert">{error || t('eventReport.unavailable')}</p>

  const showAdNudge =
    !report.hasAdSpaces &&
    report.attendance.visitors >= AD_SPACE_MIN_VISITORS &&
    report.spaces.length > 0

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">{t('eventReport.title')}</h2>
            <p className="text-xs text-gray-400">
              {report.windowReady
                ? t('eventReport.windowReadyDesc')
                : t('eventReport.windowMissingDesc')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={copySummary}
              className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
            >
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              {copied ? t('eventReport.copiedMarkdown') : t('eventReport.copySummary')}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
            >
              {t('eventReport.printPdf')}
            </button>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <MetricCard
            label={t('eventReport.metricVisitors')}
            value={report.attendance.visitors}
            sub={t('eventReport.metricVerified', { count: report.attendance.verifiedVisitors })}
          />
          <MetricCard
            label={t('eventReport.metricPeak')}
            value={report.attendance.peakConcurrent}
            sub={report.attendance.visitors > 0 ? t('eventReport.metricAvg', { duration: presentLabel(report.attendance.avgSecondsPresent) }) : t('eventReport.metricNoSessions')}
          />
          <MetricCard
            label={t('eventReport.metricBeats')}
            value={report.rewards.beatClaims}
            sub={t('eventReport.metricBeatsSub')}
          />
          <MetricCard
            label={t('eventReport.metricDrops')}
            value={report.rewards.dropClaims}
            sub={t('eventReport.metricDropsSub')}
          />
          <MetricCard
            label={t('eventReport.metricRaffles')}
            value={report.rewards.rafflesDrawn}
            sub={report.rewards.raffleWinners === 1
              ? t('eventReport.metricWinnerOne', { count: report.rewards.raffleWinners })
              : t('eventReport.metricWinnerMany', { count: report.rewards.raffleWinners })}
          />
          <MetricCard
            label={t('eventReport.metricAds')}
            value={report.ads.impressions}
            sub={t('eventReport.metricVerified', { count: report.ads.verifiedImpressions })}
          />
        </dl>

        {report.attendance.byLocation.length > 0 && (
          <div className="mt-4 border-t border-gray-800 pt-4">
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-gray-400">{t('eventReport.visitorsBySpace')}</h3>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {report.attendance.byLocation.map((loc) => (
                <li key={loc.location} className="flex items-center justify-between rounded-md bg-gray-950/70 px-3 py-2 text-sm">
                  <span className="truncate text-gray-200">{loc.location}</span>
                  <span className="ml-2 font-semibold text-white tabular-nums">{loc.visitors}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {showAdNudge && (
        <aside
          aria-label={t('eventReport.adNudgeAria')}
          className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-gray-800 bg-gray-900/90 px-4 py-3.5 print:hidden"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-white">{t('eventReport.adNudgeTitle')}</p>
              <Badge tone="info">{t('eventReport.adNudgeBadge')}</Badge>
            </div>
            <p className="text-xs text-gray-400">
              {t('eventReport.adNudgeBody', { visitors: report.attendance.visitors, space: report.spaces[0].name })}
            </p>
          </div>
          <Link
            href={adSpaceSetupHref(report.spaces[0].id)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
          >
            {t('eventReport.adNudgeCta')} <ArrowUpRightIcon size={13} />
          </Link>
        </aside>
      )}

      {/* Detailed attendee list & CSV download */}
      <EventAttendance event={event} api={api} />
    </div>
  )
}

function MetricCard({ label, value, sub }: { label: string; value: number | string; sub: string }) {
  return (
    <div className="rounded-md border border-gray-800/80 bg-gray-950/70 px-3 py-2.5">
      <dt className="text-[11px] uppercase tracking-wider text-gray-500">{label}</dt>
      <dd className="mt-1 text-xl font-semibold text-white tabular-nums">{value}</dd>
      <dd className="mt-0.5 text-[11px] text-gray-400">{sub}</dd>
    </div>
  )
}
