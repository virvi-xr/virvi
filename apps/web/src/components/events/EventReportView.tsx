'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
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
      .catch(() => { if (live) setError("Couldn't load the event report.") })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [api, event.id])

  const copySummary = () => {
    if (!report) return
    navigator.clipboard.writeText(formatReportMarkdown(report)).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  if (loading) return <Skeleton rows={3} className="h-24" />
  if (error || !report) return <p className="text-sm text-red-400" role="alert">{error || 'Report unavailable.'}</p>

  const showAdNudge =
    !report.hasAdSpaces &&
    report.attendance.visitors >= AD_SPACE_MIN_VISITORS &&
    report.spaces.length > 0

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">Event Report</h2>
            <p className="text-xs text-gray-400">
              {report.windowReady
                ? 'Cross-platform attendance, rewards, and ad performance across all linked spaces.'
                : 'Set a start and end time in Overview to bound attendance and reward metrics to the event window.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={copySummary}
              className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
            >
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              {copied ? 'Copied Markdown' : 'Copy summary'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
            >
              Print / Save PDF
            </button>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <MetricCard
            label="Visitors"
            value={report.attendance.visitors}
            sub={`${report.attendance.verifiedVisitors} verified`}
          />
          <MetricCard
            label="Peak at once"
            value={report.attendance.peakConcurrent}
            sub={report.attendance.visitors > 0 ? `Avg ${presentLabel(report.attendance.avgSecondsPresent)}` : 'No sessions'}
          />
          <MetricCard
            label="BEATs claimed"
            value={report.rewards.beatClaims}
            sub="Attendance proofs"
          />
          <MetricCard
            label="Drops claimed"
            value={report.rewards.dropClaims}
            sub="Linked drops"
          />
          <MetricCard
            label="Raffles drawn"
            value={report.rewards.rafflesDrawn}
            sub={`${report.rewards.raffleWinners} winner${report.rewards.raffleWinners === 1 ? '' : 's'}`}
          />
          <MetricCard
            label="Ad impressions"
            value={report.ads.impressions}
            sub={`${report.ads.verifiedImpressions} verified`}
          />
        </dl>

        {report.attendance.byLocation.length > 0 && (
          <div className="mt-4 border-t border-gray-800 pt-4">
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-gray-400">Visitors by space</h3>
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
          aria-label="Monetize future events with Ad Spaces"
          className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-gray-800 bg-gray-900/90 px-4 py-3.5 print:hidden"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-white">Monetize your next event with Ad Spaces</p>
              <Badge tone="info">Partner · Early Access</Badge>
            </div>
            <p className="text-xs text-gray-400">
              {report.attendance.visitors} visitors attended without an Ad Space placed in {report.spaces[0].name}. Add an Ad Space so Virvi&apos;s team can connect partner campaigns.
            </p>
          </div>
          <Link
            href={adSpaceSetupHref(report.spaces[0].id)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
          >
            Add an Ad Space <ArrowUpRightIcon size={13} />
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
