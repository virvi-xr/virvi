'use client'
import Link from 'next/link'
import { downloadText } from '@/lib/download'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useApi } from '@/lib/api'
import type { AnalyticsLocation, AnalyticsSession, AnalyticsSummary, HeatmapData, LayoutItem, LiveData, TimeseriesPoint } from '@/lib/analytics/types'
import { rangeQuery, type RangeKey, type RangeQuery } from '@/lib/analytics/range'
import { formatDuration, visitorLabel } from '@/lib/analytics/labels'
import { isNoAccess } from '@/lib/analytics/view'
import { loadLayout } from '@/lib/analytics/layout-fetch'
import { csvFileName, timeseriesCsv } from '@/lib/analytics/csv'
import { StatCard } from '@/components/analytics/StatCard'
import { AdSpacePrompt } from '@/components/analytics/AdSpacePrompt'
import { TimeSeriesChart } from '@/components/analytics/TimeSeriesChart'
import { BarList } from '@/components/analytics/BarList'
import { ParcelMap } from '@/components/analytics/ParcelMap'
import { Toggle } from '@/components/analytics/Toggle'
import { useI18n } from '@/lib/i18n/context'
import dynamic from 'next/dynamic'

function HeatmapLoading() {
  const { t } = useI18n()
  return <div className="mx-auto aspect-square w-full max-w-xl animate-pulse rounded-lg bg-gray-950" aria-label={t('analytics.loadingHeatmap')} />
}

// The heatmap's views (bird's-eye layout, 3D) load with the heatmap's data, so the page's first load doesn't grow.
const HeatmapPanel = dynamic(() => import('@/components/analytics/HeatmapPanel').then((m) => m.HeatmapPanel), {
  ssr: false,
  loading: () => <HeatmapLoading />,
})
import { Section, type SectionState } from '@/components/analytics/Section'
import { full } from '@/components/analytics/format'
import { tenureLabel } from './LocationList'
import { Badge, PageHeader, tableHead, TableScroll } from '@/components/ui'
import { screenRows, type ScreenRow } from '@/lib/analytics/screens'

const LIVE_MS = 15_000
const LIVE_ERROR_MS = 60_000
const ignore = () => {}

type Api = ReturnType<typeof useApi>
type Series = 'uniqueVisitors' | 'sessions' | 'peakConcurrency'
type Req<T> = { status: 'loading' | 'error' | 'ready'; data?: T }

export function NoAccess() {
  const { t } = useI18n()
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader crumbs={[t('library.crumbWorkspace'), t('analytics.title')]} title={t('analytics.title')} />
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 text-sm text-gray-300">
        <p>{t('analytics.noAccess')}</p>
        <Link href="/analytics/" className="mt-3 inline-block text-blue-400 hover:text-blue-300 underline underline-offset-2">{t('analytics.seeScenesLink')}</Link>
      </div>
    </div>
  )
}

/** Latest-value ref: effects read the current `useApi()` object / callbacks without re-running. */
function useLatest<T>(value: T) {
  const ref = useRef(value)
  ref.current = value
  return ref
}

/** One request per `key` (null = don't request, keep the last state); `retry` re-runs it. */
function useRequest<T>(key: string | null, run: () => Promise<T>, onNoAccess: () => void): [Req<T>, () => void] {
  const [state, setState] = useState<Req<T>>({ status: 'loading' })
  const [nonce, setNonce] = useState(0)
  const runRef = useLatest(run)
  const noAccessRef = useLatest(onNoAccess)
  useEffect(() => {
    if (key === null) return
    let live = true
    setState({ status: 'loading' })
    runRef.current().then(
      (data) => { if (live) setState({ status: 'ready', data }) },
      (err) => {
        if (!live) return
        if (isNoAccess(err)) noAccessRef.current()
        setState({ status: 'error' })
      },
    )
    return () => { live = false }
  }, [key, nonce, runRef, noAccessRef])
  return [state, useCallback(() => setNonce((n) => n + 1), [])]
}

/** Polls live presence every 15 s while the tab is visible; 60 s after an error. */
function useLive(apiRef: { current: Api }, id: string, enabled: boolean, onNoAccess: () => void) {
  const [data, setData] = useState<LiveData | null>(null)
  const [failed, setFailed] = useState(false)
  const [nonce, setNonce] = useState(0)
  const noAccessRef = useLatest(onNoAccess)
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let inFlight = false
    let stopped = false
    const schedule = (ms: number) => {
      timer = setTimeout(() => { timer = null; void tick() }, ms)
    }
    const tick = async () => {
      // Hidden: stop here; `visibilitychange` restarts the chain.
      if (stopped || inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try {
        const d = await apiRef.current.getAnalyticsLive(id)
        if (stopped) return
        setData(d)
        setFailed(false)
        schedule(LIVE_MS)
      } catch (err) {
        if (stopped) return
        if (isNoAccess(err)) return noAccessRef.current()
        setFailed(true)
        schedule(LIVE_ERROR_MS)
      } finally {
        inFlight = false
      }
    }
    const onVisibility = () => { if (document.visibilityState === 'visible' && !timer) void tick() }
    document.addEventListener('visibilitychange', onVisibility)
    void tick()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [apiRef, id, enabled, nonce, noAccessRef])
  const state: SectionState = data ? 'ready' : failed ? 'error' : 'loading'
  return { data, failed, state, retry: useCallback(() => setNonce((n) => n + 1), []) }
}

const toLocalDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const Note = ({ children }: { children: ReactNode }) => <p className="mb-3 text-sm text-gray-400">{children}</p>

export function Dashboard({ location, showAllLink, onWalletVisibility }: {
  location: AnalyticsLocation
  showAllLink: boolean
  onWalletVisibility?: (on: boolean) => void
}) {
  const { t, locale } = useI18n()
  const apiRef = useLatest(useApi())
  const id = location.id
  const [noAccess, setNoAccess] = useState(false)
  const denied = useCallback(() => setNoAccess(true), [])

  // Range: default 7 d. A preset's `now` is taken when it's picked.
  const [rangeKey, setRangeKey] = useState<RangeKey>('7d')
  const [custom, setCustom] = useState(() => {
    const now = new Date()
    return { from: toLocalDate(new Date(now.getTime() - 6 * 86_400_000)), to: toLocalDate(now) }
  })
  const range = useMemo(() => rangeQuery(rangeKey, new Date(), custom), [rangeKey, custom])
  const q: RangeQuery | null = 'error' in range ? null : range
  const qKey = q ? `${q.from}|${q.to}|${q.bucket}` : null

  const [summary, retrySummary] = useRequest<AnalyticsSummary>(qKey, () => apiRef.current.getAnalyticsSummary(id, { from: q!.from, to: q!.to }), denied)
  const [series, retrySeries] = useRequest<{ points: TimeseriesPoint[]; q: RangeQuery }>(
    qKey,
    async () => ({ points: (await apiRef.current.getAnalyticsTimeseries(id, q!)).points, q: q! }),
    denied,
  )
  const [heat, retryHeat] = useRequest<HeatmapData>(qKey, () => apiRef.current.getAnalyticsHeatmap(id, { from: q!.from, to: q!.to }), denied)
  // The linked scene's layout under the heatmap; without one, or if it can't load for any reason (an older server
  // answers 404), the map is just the parcels and the dashboard carries on: loadLayout never rejects.
  const [layout] = useRequest<LayoutItem[] | null>(location.virviSceneId ? id : null, () => loadLayout(() => apiRef.current.getAnalyticsLayout(id)), ignore)
  const ended = !!location.until
  const live = useLive(apiRef, id, !ended, denied)

  const [chartSeries, setChartSeries] = useState<Series>('uniqueVisitors')
  const [heatMetric, setHeatMetric] = useState<'dwell' | 'visits'>('dwell')

  if (noAccess) return <NoAccess />

  const s = summary.data
  const tenure = tenureLabel(location, t, locale)
  const title = location.title || location.locationKey
  const sumState: SectionState = summary.status === 'ready' ? (s && s.sessions > 0 ? 'ready' : 'empty') : summary.status

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* 1. Header */}
      <PageHeader
        crumbs={[t('library.crumbWorkspace'), showAllLink ? { label: t('analytics.title'), href: '/analytics/' } : t('analytics.title'), title]}
        title={title}
        subtitle={
          <>
            <p className="break-all text-sm">{location.locationKey}</p>
            {tenure && <p className="mt-1 text-xs text-gray-500">{tenure}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span>{t('analytics.updatesHourly')}</span>
              {s && <Badge>{t('analytics.verifiedWalletsPct', { pct: Math.round(s.verifiedShare * 100) })}</Badge>}
            </div>
          </>
        }
        actions={
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <Toggle
              label={t('analytics.dateRangeAria')}
              value={rangeKey}
              onChange={setRangeKey}
              options={[['24h', t('analytics.range24h')], ['7d', t('analytics.range7d')], ['30d', t('analytics.range30d')], ['custom', t('analytics.rangeCustom')]]}
            />
            {rangeKey === 'custom' && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <label className="sr-only" htmlFor="range-from">{t('analytics.startDate')}</label>
                <input
                  id="range-from" type="date" value={custom.from} max={custom.to || undefined}
                  onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                  className="rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-white outline-none [color-scheme:dark] focus:border-blue-400"
                />
                <span className="text-gray-500" aria-hidden="true">{t('analytics.dateTo')}</span>
                <label className="sr-only" htmlFor="range-to">{t('analytics.endDate')}</label>
                <input
                  id="range-to" type="date" value={custom.to} min={custom.from || undefined}
                  onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                  className="rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-white outline-none [color-scheme:dark] focus:border-blue-400"
                />
              </div>
            )}
            {'error' in range && <p className="text-sm text-red-400" role="alert">{range.error}</p>}
          </div>
        }
      />

      {/* 2. Summary cards */}
      {summary.status === 'error' ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm text-gray-400" role="alert">
          {t('analytics.summaryError')}{' '}
          <button type="button" onClick={retrySummary} className="text-blue-400 hover:text-blue-300 underline underline-offset-2">{t('analytics.retry')}</button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5" aria-busy={summary.status === 'loading'}>
          <StatCard label={t('analytics.statVisitors')} value={s ? full(s.uniqueVisitors) : '…'} />
          <StatCard label={t('analytics.statNewReturning')} value={s ? `${full(s.newVisitors)} / ${full(s.returningVisitors)}` : '…'} />
          <StatCard label={t('analytics.statSessions')} value={s ? full(s.sessions) : '…'} />
          <StatCard label={t('analytics.statPeak')} value={s ? full(s.peakConcurrency) : '…'} />
          <StatCard label={t('analytics.statAvgTime')} value={s ? formatDuration(s.dwellAvgSec) : '…'} />
        </div>
      )}

      {/* 2b. Monetization nudge (C -> D): shown only on manageable live scenes with real traffic and no Ad Spaces */}
      <AdSpacePrompt
        virviSceneId={location.virviSceneId}
        canManage={location.canManage}
        ended={ended}
        uniqueVisitors={s?.uniqueVisitors}
        layoutStatus={layout.status}
        layout={layout.data}
      />

      {/* 3. Visitors over time */}
      <Section
        title={t('analytics.visitorsOverTime')}
        state={series.status}
        onRetry={retrySeries}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Toggle
              label={t('analytics.seriesAria')}
              value={chartSeries}
              onChange={setChartSeries}
              options={[['uniqueVisitors', t('analytics.statVisitors')], ['sessions', t('analytics.statSessions')], ['peakConcurrency', t('analytics.statPeak')]]}
            />
            {series.data && series.data.points.length > 0 && (
              <button
                type="button"
                onClick={() => downloadText(timeseriesCsv(series.data!.points, series.data!.q.bucket), csvFileName(title, series.data!.q.from, series.data!.q.to))}
                className="rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-300 hover:border-gray-500 hover:text-white"
              >
                {t('analytics.downloadCsv')}
              </button>
            )}
          </div>
        }
      >
        {series.data && (
          <>
            {series.data.points.length === 0 && <Note>{t('analytics.emptyNote')}</Note>}
            <TimeSeriesChart
              points={series.data.points}
              series={chartSeries}
              bucket={series.data.q.bucket}
              from={series.data.q.from}
              to={series.data.q.to}
            />
          </>
        )}
      </Section>

      {/* 4. Here now (current tenure only) */}
      {!ended && (
        <Section title={t('analytics.hereNow')} state={live.state} onRetry={live.retry}>
          {live.data && (
            <>
              <p className="mb-3 text-sm text-gray-300">
                <span className="text-2xl font-semibold text-white tabular-nums">{full(live.data.count)}</span> {t('analytics.hereNowSuffix')}
                {live.failed && <span className="ml-2 text-xs text-gray-500">{t('analytics.liveRefreshFailed')}</span>}
              </p>
              <div className="mx-auto max-w-xl">
                <ParcelMap parcels={location.parcels} baseParcel={location.baseParcel} live={live.data.positions} />
              </div>
            </>
          )}
        </Section>
      )}

      {/* 5. Heatmap */}
      <Section
        title={t('analytics.heatmap')}
        state={heat.status}
        onRetry={retryHeat}
        action={<Toggle label={t('analytics.heatmapMetricAria')} value={heatMetric} onChange={setHeatMetric} options={[['dwell', t('analytics.metricDwell')], ['visits', t('analytics.metricVisits')]]} />}
      >
        {heat.data && (
          <>
            {heat.data.cells.length === 0 && <Note>{t('analytics.emptyNote')}</Note>}
            <HeatmapPanel
              parcels={location.parcels}
              baseParcel={location.baseParcel}
              kind={location.kind}
              data={heat.data}
              metric={heatMetric}
              live={live.data?.positions}
              layout={layout.status === 'ready' ? (layout.data ?? null) : null}
            />
          </>
        )}
      </Section>

      {/* 6. Breakdowns */}
      <Section title={t('analytics.breakdowns')} state={sumState} onRetry={retrySummary}>
        {s && (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            <BarList title={t('analytics.interactions')} counts={s.interactions} />
            <BarList title={t('analytics.emotes')} counts={s.emotes} labels={s.emoteLabels} />
            <BarList title={t('analytics.countries')} counts={s.countries} />
            <BarList title={t('analytics.platforms')} counts={s.platforms} />
          </div>
        )}
      </Section>

      {/* 6b. Screens: plays and watch time per video screen (LIV-38) */}
      <Section title={t('analytics.screensAndSounds')} state={sumState} onRetry={retrySummary}>
        {s && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2"><Screens rows={screenRows(s.videos)} /></div>
            <BarList title={t('analytics.soundsPlayed')} counts={s.sounds ?? {}} />
          </div>
        )}
      </Section>

      {/* 7. Sessions (most recent first; not range-bound) */}
      <Sessions apiRef={apiRef} id={id} onNoAccess={denied} />

      {/* 8. Settings (hosts / co-hosts) */}
      {location.canManage && (
        <WalletSetting apiRef={apiRef} id={id} initial={location.walletVisibility} onSaved={onWalletVisibility} />
      )}
    </div>
  )
}

function Sessions({ apiRef, id, onNoAccess }: { apiRef: { current: Api }; id: string; onNoAccess: () => void }) {
  const { t, locale } = useI18n()
  const [first, retry] = useRequest(id, () => apiRef.current.getAnalyticsSessions(id), onNoAccess)
  const [more, setMore] = useState<AnalyticsSession[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)

  useEffect(() => {
    setMore([])
    setCursor(first.data?.nextCursor ?? null)
  }, [first.data])

  const loadMore = async () => {
    if (!cursor) return
    setLoadingMore(true)
    setMoreFailed(false)
    try {
      const r = await apiRef.current.getAnalyticsSessions(id, cursor)
      setMore((m) => [...m, ...r.sessions])
      setCursor(r.nextCursor)
    } catch (err) {
      if (isNoAccess(err)) onNoAccess()
      else setMoreFailed(true)
    } finally {
      setLoadingMore(false)
    }
  }

  const rows = first.data ? [...first.data.sessions, ...more] : []
  const state: SectionState = first.status === 'ready' ? (rows.length ? 'ready' : 'empty') : first.status

  return (
    <Section title={t('analytics.recentVisits')} state={state} onRetry={retry}>
      <TableScroll label={t('analytics.recentVisits')}>
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className={tableHead}>
            <tr className="border-b border-gray-800">
              <th scope="col" className="py-2 pr-4">{t('analytics.colStarted')}</th>
              <th scope="col" className="py-2 pr-4">{t('analytics.colDuration')}</th>
              <th scope="col" className="py-2 pr-4">{t('analytics.colVisitor')}</th>
              <th scope="col" className="py-2 pr-4">{t('analytics.colPlatform')}</th>
              <th scope="col" className="py-2 pr-4">{t('analytics.colCountry')}</th>
              <th scope="col" className="py-2">{t('analytics.colReturning')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-gray-800/60 last:border-0">
                <td className="whitespace-nowrap py-2 pr-4 text-gray-300">
                  {new Date(r.startedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}
                </td>
                <td className="whitespace-nowrap py-2 pr-4 tabular-nums text-gray-300">{formatDuration(r.durationSec)}</td>
                <td className="py-2 pr-4 text-gray-100">
                  <span className={r.walletAddress && !r.displayName ? 'font-mono text-xs' : undefined} title={r.walletAddress ?? undefined}>
                    {visitorLabel(r)}
                  </span>
                  {r.verified && <span className="ml-2 rounded bg-gray-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-gray-400">{t('analytics.verifiedBadge')}</span>}
                </td>
                <td className="py-2 pr-4 text-gray-300">{r.platform ?? '—'}</td>
                <td className="py-2 pr-4 text-gray-300">{r.country ?? '—'}</td>
                <td className="py-2 text-gray-300">{r.isReturning ? t('analytics.yes') : t('analytics.no')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      {cursor && (
        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-white hover:bg-gray-700 disabled:opacity-50"
          >
            {loadingMore ? t('analytics.loading') : t('analytics.loadMore')}
          </button>
          {moreFailed && <span className="text-sm text-gray-400" role="alert">{t('analytics.loadMoreFailed')}</span>}
        </div>
      )}
    </Section>
  )
}

function WalletSetting({ apiRef, id, initial, onSaved }: {
  apiRef: { current: Api }; id: string; initial: boolean; onSaved?: (on: boolean) => void
}) {
  const { t } = useI18n()
  const [on, setOn] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const change = async (next: boolean) => {
    setOn(next) // optimistic
    setSaving(true)
    setFailed(false)
    try {
      const r = await apiRef.current.setAnalyticsWalletVisibility(id, next)
      setOn(r.scene.walletVisibility)
      onSaved?.(r.scene.walletVisibility)
    } catch {
      setOn(!next)
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section title={t('analytics.settings')} state="ready" onRetry={() => {}}>
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={on}
          disabled={saving}
          onChange={(e) => change(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600"
        />
        <span>
          <span className="block text-sm text-white">{t('analytics.recordWalletsTitle')}</span>
          <span className="mt-1 block text-sm text-gray-400">
            {t('analytics.recordWalletsBody')}
          </span>
        </span>
      </label>
      {failed && <p className="mt-2 text-sm text-red-400" role="alert">{t('analytics.settingSaveError')}</p>}
    </Section>
  )
}

/** Saves text as a .csv in the browser's downloads. */

function Screens({ rows }: { rows: ScreenRow[] }) {
  const { t } = useI18n()
  if (!rows.length) return <p className="text-sm text-gray-400">{t('analytics.noVideoPlays')}</p>
  return (
    <TableScroll label={t('analytics.videoPlaysLabel')}>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-gray-400"><th className="py-2 font-normal">{t('analytics.colScreen')}</th><th className="py-2 text-right font-normal">{t('analytics.colPlays')}</th><th className="py-2 text-right font-normal">{t('analytics.colWatched')}</th><th className="py-2 text-right font-normal">{t('analytics.colPerPlay')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-t border-gray-800">
              <td className="max-w-[16rem] truncate py-2 text-gray-100">{r.name}</td>
              <td className="py-2 text-right tabular-nums text-gray-300">{full(r.plays)}</td>
              <td className="py-2 text-right tabular-nums text-gray-300">{formatDuration(r.watchSec)}</td>
              <td className="py-2 text-right tabular-nums text-gray-400">{r.plays ? formatDuration(r.avgSec) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  )
}

