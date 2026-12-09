'use client'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import type { HeatmapData, LayoutItem, LiveData } from '@/lib/analytics/types'
import { cellsFor3d, flattenCells, floorLabel, floorsOf, floorSummary, heatView, mergeGround, type HeatMetric } from '@/lib/analytics/heat'
import { placeLayout } from '@/lib/analytics/layout'
import { formatDuration } from '@/lib/analytics/labels'
import { hasWebGL } from '@/lib/webgl'
import { ParcelMap } from './ParcelMap'
import { useBirdsEyeLayers } from './BirdsEyeLayers'
import { full } from './format'
import { useI18n } from '@/lib/i18n/context'

function Heatmap3DLoading() {
  const { t } = useI18n()
  return <div className="h-[420px] w-full animate-pulse rounded-lg border border-gray-800 bg-gray-950" aria-label={t('analytics.loadingHeatmap3d')} />
}

// three.js loads only when someone opens 3D, so the analytics page's first load doesn't grow.
const Heatmap3D = dynamic(() => import('./Heatmap3D'), {
  ssr: false,
  loading: () => <Heatmap3DLoading />,
})

const segment = (on: boolean) =>
  `rounded-md px-3 py-1 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${on ? 'bg-blue-600 text-white' : 'text-gray-300 hover:text-white'}`

/** The Heatmap section's body (LIV-85): the 2D bird's-eye map for every plan, and the 3D view for paid plans. */
export function HeatmapPanel({ parcels, baseParcel, kind, data, metric, live, layout }: {
  parcels: string[]; baseParcel: string | null; kind: string
  data: HeatmapData; metric: HeatMetric; live?: LiveData['positions']; layout: LayoutItem[] | null
}) {
  const { t } = useI18n()
  const fmt = (val: number, m: HeatMetric) =>
    m === 'dwell' ? formatDuration(val) : (val === 1 ? t('analytics.visitOne', { count: full(val) }) : t('analytics.visitMany', { count: full(val) }))
  const [chosen, setChosen] = useState<'2d' | '3d' | null>(null)
  // Unknown until mounted (the server render has no WebGL to ask): 2D meanwhile, without the no-WebGL note.
  const [webgl, setWebgl] = useState<boolean | null>(null)
  useEffect(() => setWebgl(hasWebGL()), [])
  const [failed, setFailed] = useState(false)
  const [lockNote, setLockNote] = useState(false)
  const [floor, setFloor] = useState<number | 'all'>('all')
  const placed = useMemo(() => (layout ? placeLayout(layout) : null), [layout])
  const flat = useMemo(() => flattenCells(data.cells), [data.cells])
  const layers = useBirdsEyeLayers(placed)
  const v = heatView({ heatmap3d: data.heatmap3d, webgl: !!webgl && !failed, cells: data.cells, chosen })
  const note = webgl === null ? null : failed && v.view === '2d' && chosen !== '2d' ? t('analytics.webglFallback') : v.note
  const floors = useMemo(() => floorsOf(data.cells), [data.cells])
  // 3D: height-less cells join the ground cell at the same spot (one box, summed value).
  const cells3d = useMemo(() => mergeGround(data.cells), [data.cells])
  const drawn = useMemo(() => cellsFor3d(cells3d, metric), [cells3d, metric])
  const summary = useMemo(() => floorSummary(cells3d.filter((c) => (metric === 'dwell' ? c.dwellSec : c.visits) > 0), metric), [cells3d, metric])
  const shownFloor = floor !== 'all' && !floors.includes(floor) ? 'all' : floor
  const metricLower = metric === 'dwell' ? t('analytics.metricTimeSpentLower') : t('analytics.metricVisitsLower')

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t('analytics.heatmapViewAria')} className="inline-flex rounded-lg bg-gray-800 p-1">
          <button type="button" aria-pressed={v.view === '2d'} onClick={() => { setChosen('2d'); setLockNote(false) }} className={segment(v.view === '2d')}>2D</button>
          {v.locked ? (
            <button
              type="button"
              aria-pressed={false}
              aria-describedby={lockNote ? 'heatmap-3d-locked' : undefined}
              title={t('analytics.heatmap3dLockedTitle')}
              onClick={() => setLockNote((n) => !n)}
              className={`${segment(false)} inline-flex items-center gap-1`}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="currentColor">
                <path d="M5 7V5a3 3 0 1 1 6 0v2h.5A1.5 1.5 0 0 1 13 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-5A1.5 1.5 0 0 1 4.5 7H5Zm1.5 0h3V5a1.5 1.5 0 0 0-3 0v2Z" />
              </svg>
              3D<span className="sr-only">{t('analytics.heatmap3dLockedSr')}</span>
            </button>
          ) : (
            <button type="button" aria-pressed={v.view === '3d'} onClick={() => { setChosen('3d'); setFailed(false) }} className={segment(v.view === '3d')}>3D</button>
          )}
        </div>
        {v.view === '3d' && floors.length > 1 && (
          <label className="flex items-center gap-2 text-sm text-gray-300">
            {t('analytics.floorLabel')}
            <select
              value={String(shownFloor)}
              onChange={(e) => setFloor(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              className="rounded-md border border-gray-700 bg-gray-950 px-2 py-1 text-sm text-white outline-none [color-scheme:dark] focus:border-blue-400"
            >
              <option value="all">{t('analytics.allFloors')}</option>
              {floors.map((f) => <option key={f} value={f}>{floorLabel(f)}</option>)}
            </select>
          </label>
        )}
      </div>
      {v.locked && lockNote && (
        <p id="heatmap-3d-locked" className="mb-3 text-sm text-gray-400" role="status">
          {t('analytics.heatmap3dLockedBody')}{' '}
          <Link href="/settings" className="text-blue-400 hover:text-blue-300 underline underline-offset-2">{t('analytics.upgrade')}</Link>
        </p>
      )}
      {note && <p className="mb-3 text-sm text-gray-400" role="status">{note}</p>}

      {v.view === '3d' ? (
        <>
          <Heatmap3D
            parcels={parcels}
            baseParcel={baseParcel}
            kind={kind}
            cells={drawn.cells}
            max={drawn.max}
            metric={metric}
            floor={shownFloor}
            live={live}
            models={placed?.models ?? []}
            onFailed={() => setFailed(true)}
          />
          <p className="mt-2 text-xs text-gray-400">
            {summary.cells === 1
              ? t('analytics.heatCellOne', { count: full(summary.cells), metric: metricLower })
              : t('analytics.heatCellMany', { count: full(summary.cells), metric: metricLower })}
            {summary.max > 0 && t('analytics.maxPrefix', { value: fmt(summary.max, metric) })}
            {summary.floors.length > 0 && t('analytics.busiestFloors', { list: summary.floors.slice(0, 3).map((f) => `${floorLabel(f.level)} (${fmt(f.total, metric)})`).join(', ') })}.
            {drawn.hidden > 0 && t('analytics.hiddenCellsNote', { count: full(drawn.hidden) })}
            {summary.heightless > 0 && t('analytics.heightlessNote')}
          </p>
        </>
      ) : (
        <div className="mx-auto max-w-xl">
          <ParcelMap parcels={parcels} baseParcel={baseParcel} cells={flat} metric={metric} layers={layers} />
        </div>
      )}
    </div>
  )
}
