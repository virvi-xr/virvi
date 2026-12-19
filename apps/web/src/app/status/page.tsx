'use client'
import { useEffect, useState } from 'react'
import { API_URL } from '@/lib/config'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { dayBar, formatUptime, type ComponentState, type StatusPage } from '@/lib/status'
import { fetchPublicContinuityStatus, type PublicContinuityStatus } from '@/lib/continuity'

const DOT: Record<ComponentState, string> = { up: 'bg-emerald-400', degraded: 'bg-amber-400', down: 'bg-red-500', unknown: 'bg-gray-500' }
const BAR = { none: 'bg-gray-800', up: 'bg-emerald-500/80', degraded: 'bg-amber-400/90', down: 'bg-red-500/90' } as const

const STATE_KEY: Record<ComponentState, MessageKey> = {
  up: 'status.state.up',
  degraded: 'status.state.degraded',
  down: 'status.state.down',
  unknown: 'status.state.unknown',
}

const WORD_KEY: Record<string, MessageKey> = {
  investigating: 'status.word.investigating',
  identified: 'status.word.identified',
  monitoring: 'status.word.monitoring',
  resolved: 'status.word.resolved',
}

function localizedHeadlineKey(page: Pick<StatusPage, 'state' | 'incidents'>): MessageKey {
  const open = page.incidents.filter((i) => !i.resolvedAt)
  if (open.some((i) => i.kind === 'incident')) return 'status.headline.incident'
  if (page.state === 'down') return 'status.headline.down'
  if (page.state === 'degraded') return 'status.headline.degraded'
  if (open.length) return 'status.headline.maintenance'
  return 'status.headline.ok'
}

export default function StatusPageView() {
  const { t, formatDate, formatDateTime } = useI18n()
  const [page, setPage] = useState<StatusPage | null>(null)
  const [failed, setFailed] = useState(false)
  const [continuity, setContinuity] = useState<PublicContinuityStatus | null>(null)

  useEffect(() => {
    const load = () => {
      fetch(`${API_URL}/api/status`).then((r) => (r.ok ? r.json() : Promise.reject())).then((p) => { setPage(p); setFailed(false) }, () => setFailed(true))
      void fetchPublicContinuityStatus().then((c) => { if (c) setContinuity(c) })
    }
    load()
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
  }, [])

  const state: ComponentState = failed ? 'down' : page?.state ?? 'unknown'
  const uptimeText = (u: number | null) => (u === null ? t('status.noData') : formatUptime(u))

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-3xl text-gray-300">
        <a href="/" className="text-sm text-gray-400 hover:text-white">{t('common.backToVirvi')}</a>
        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">{t('status.title')}</h1>

        <section aria-live="polite" className="mt-6 flex items-center gap-3 rounded-lg border border-gray-800 bg-gray-900 p-5">
          <span aria-hidden className={`h-3 w-3 shrink-0 rounded-full ${DOT[state]}`} />
          <p className="text-lg font-medium text-white">
            {failed ? t('status.unreachable') : page ? t(localizedHeadlineKey(page)) : t('status.checking')}
          </p>
        </section>

        {continuity && continuity.enabled && (
          <section
            aria-label="Operator continuity check-in"
            className={`mt-4 rounded-lg border p-5 ${
              continuity.warningActive
                ? 'border-amber-500/50 bg-amber-950/30 text-amber-100'
                : 'border-gray-800 bg-gray-900 text-gray-300'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${continuity.warningActive ? 'bg-amber-400' : 'bg-emerald-400'}`}
                />
                <h2 className="text-sm font-semibold text-white">
                  {continuity.warningActive
                    ? `Operator Continuity Warning — No admin check-in for ${continuity.daysSinceCheckIn} days`
                    : 'Operator Continuity Check-in Active'}
                </h2>
              </div>
              <span className="text-xs text-gray-400">
                Last check-in: {formatDate(continuity.lastCheckInAt, { month: 'short', day: 'numeric', year: 'numeric' })}
              </span>
            </div>
            {continuity.warningActive ? (
              <div className="mt-2 space-y-2 text-sm text-amber-100/90">
                <p>
                  No Virvi administrator has checked in for over {continuity.warningAfterDays} days. Hosted Virvi may be at risk of going unmaintained or offline.
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium">
                  <a href="/settings/" className="underline underline-offset-2 hover:text-white">Export your data</a>
                  <a href="/docs/dashboard/export-your-data/" className="underline underline-offset-2 hover:text-white">Export guide</a>
                  <a href="/docs/self-hosting/overview/" className="underline underline-offset-2 hover:text-white">Self-host Virvi</a>
                  <a href="/docs/self-hosting/disaster-recovery-drill/" className="underline underline-offset-2 hover:text-white">Disaster recovery drill</a>
                  <a href="/continuity/" className="underline underline-offset-2 hover:text-white">Continuity policy</a>
                </div>
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-gray-400">
                An administrator checks in weekly. If no check-in is recorded for {continuity.warningAfterDays} days, Virvi automatically warns users with export and self-hosting instructions.{' '}
                <a href="/continuity/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">Continuity policy</a>
              </p>
            )}
          </section>
        )}

        {page?.incidents.filter((i) => !i.resolvedAt).map((i) => <Incident key={i.id} incident={i} open formatDateTime={formatDateTime} />)}

        {page && (
          <section className="mt-10" aria-labelledby="components">
            <div className="flex items-baseline justify-between">
              <h2 id="components" className="text-xl font-semibold text-white">{t('status.last90Days')}</h2>
              <span className="text-xs text-gray-400">{t('status.checkedEveryMinute')}</span>
            </div>
            <ul className="mt-4 space-y-6">
              {page.components.map((c) => (
                <li key={c.key} className="rounded-lg border border-gray-800 bg-gray-900 p-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="font-medium text-white">{c.label}</h3>
                    <span className="flex items-center gap-2 text-sm">
                      <span aria-hidden className={`h-2 w-2 rounded-full ${DOT[c.state]}`} />
                      {t(STATE_KEY[c.state])}
                    </span>
                  </div>
                  {c.note && <p className="mt-1 text-xs text-gray-400">{c.note}</p>}
                  {c.detail && <p className="mt-1 text-sm text-amber-300">{c.detail}</p>}
                  <div role="img" aria-label={t('status.uptimeAria', { label: c.label, uptime: uptimeText(c.uptime) })} className="mt-4 flex h-8 gap-[2px]">
                    {c.days.map((d) => {
                      const b = dayBar(d)
                      return <span key={d.day} title={b.label} className={`flex-1 rounded-[1px] ${BAR[b.tone]}`} />
                    })}
                  </div>
                  <div className="mt-2 flex justify-between text-xs text-gray-400">
                    <span>{t('status.90DaysAgo')}</span>
                    <span>{t('status.uptimeLabel', { uptime: uptimeText(c.uptime) })}</span>
                    <span>{t('status.today')}</span>
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-gray-400">
              {t('status.footnote')}
              {page.since && t('status.trackingBegan', { date: formatDate(page.since, { month: 'long', day: 'numeric', year: 'numeric' }) })}
            </p>
          </section>
        )}

        {page && page.incidents.some((i) => i.resolvedAt) && (
          <section className="mt-10" aria-labelledby="past">
            <h2 id="past" className="text-xl font-semibold text-white">{t('status.past14Days')}</h2>
            {page.incidents.filter((i) => i.resolvedAt).map((i) => <Incident key={i.id} incident={i} formatDateTime={formatDateTime} />)}
          </section>
        )}
        {page && !page.incidents.some((i) => i.resolvedAt) && <p className="mt-10 text-sm text-gray-400">{t('status.noIncidents')}</p>}
      </div>
    </main>
  )
}

function Incident({
  incident: i,
  open = false,
  formatDateTime,
}: {
  incident: StatusPage['incidents'][number]
  open?: boolean
  formatDateTime: (input: Date | string | number, options?: Intl.DateTimeFormatOptions) => string
}) {
  const { t } = useI18n()
  return (
    <article className={`mt-4 rounded-lg border p-5 ${open ? (i.kind === 'maintenance' ? 'border-blue-800 bg-blue-950/30' : 'border-amber-700 bg-amber-950/30') : 'border-gray-800 bg-gray-900'}`}>
      <h3 className="font-medium text-white">{i.kind === 'maintenance' ? t('status.maintenancePrefix') : ''}{i.title}</h3>
      <ol className="mt-3 space-y-3">
        {i.updates.map((u, n) => (
          <li key={n} className="text-sm">
            <p><span className="font-medium text-white">{WORD_KEY[u.status] ? t(WORD_KEY[u.status]) : u.status}.</span> {u.body}</p>
            <p className="mt-0.5 text-xs text-gray-400">
              <time dateTime={u.at}>{formatDateTime(u.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</time>
            </p>
          </li>
        ))}
      </ol>
    </article>
  )
}
