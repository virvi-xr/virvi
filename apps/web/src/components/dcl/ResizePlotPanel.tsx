'use client'
// Directional plot resizer (North / South / East / West whole-parcel deltas) with a live visual grid preview.
import { useMemo, useState } from 'react'
import { computePlotResize, DCL_PARCEL_M, MAX_PLOT_SIDE, plotBounds, type PlotResizeDelta } from '@virvixr/shared'
import { useApi, type DclDestination, type ResizeDclDestinationResult } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'

const ZERO_DELTA: PlotResizeDelta = { north: 0, south: 0, east: 0, west: 0 }

function formatShift(dx: number, dz: number): string {
  const parts: string[] = []
  if (dx > 0) parts.push(`+${dx} m East`)
  else if (dx < 0) parts.push(`${dx} m West`)
  if (dz > 0) parts.push(`+${dz} m North`)
  else if (dz < 0) parts.push(`${dz} m South`)
  return parts.join(', ')
}

function DirectionStepper({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: number
  disabled?: boolean
  onChange: (next: number) => void
}) {
  return (
    <div className="flex flex-col items-center gap-1">
      <span className="text-[11px] font-medium uppercase tracking-wide text-gray-400">{label}</span>
      <div className="inline-flex items-center rounded-md border border-gray-700 bg-gray-950">
        <button
          type="button"
          disabled={disabled || value <= -MAX_PLOT_SIDE}
          onClick={() => onChange(value - 1)}
          aria-label={`Decrease ${label}`}
          className="px-2.5 py-1 text-sm font-medium text-gray-300 hover:bg-gray-800 hover:text-white disabled:opacity-40"
        >
          −
        </button>
        <input
          type="number"
          value={value}
          disabled={disabled}
          aria-label={label}
          min={-MAX_PLOT_SIDE}
          max={MAX_PLOT_SIDE}
          onChange={(e) => {
            const parsed = Number.parseInt(e.target.value, 10)
            onChange(Number.isFinite(parsed) ? Math.max(-MAX_PLOT_SIDE, Math.min(MAX_PLOT_SIDE, parsed)) : 0)
          }}
          className="w-12 bg-transparent py-1 text-center text-sm font-medium text-white outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button
          type="button"
          disabled={disabled || value >= MAX_PLOT_SIDE}
          onClick={() => onChange(value + 1)}
          aria-label={`Increase ${label}`}
          className="px-2.5 py-1 text-sm font-medium text-gray-300 hover:bg-gray-800 hover:text-white disabled:opacity-40"
        >
          +
        </button>
      </div>
    </div>
  )
}

function ParcelPreviewGrid({
  width,
  depth,
  delta,
}: {
  width: number
  depth: number
  delta: PlotResizeDelta
}) {
  const minGx = Math.min(0, -delta.west)
  const maxGx = Math.max(width - 1, width - 1 + delta.east)
  const minGy = Math.min(0, -delta.south)
  const maxGy = Math.max(depth - 1, depth - 1 + delta.north)

  const cols = Math.max(1, maxGx - minGx + 1)
  const rows = Math.max(1, maxGy - minGy + 1)
  const afterMinX = -delta.west
  const afterMaxX = width - 1 + delta.east
  const afterMinY = -delta.south
  const afterMaxY = depth - 1 + delta.north

  const cells: Array<{ key: string; state: 'existing' | 'added' | 'removed' | 'empty' }> = []
  // Render top-to-bottom (North = maxGy down to South = minGy)
  for (let gy = maxGy; gy >= minGy; gy--) {
    for (let gx = minGx; gx <= maxGx; gx++) {
      const inBefore = gx >= 0 && gx <= width - 1 && gy >= 0 && gy <= depth - 1
      const inAfter = afterMinX <= afterMaxX && afterMinY <= afterMaxY && gx >= afterMinX && gx <= afterMaxX && gy >= afterMinY && gy <= afterMaxY
      const state = inBefore && inAfter ? 'existing' : inAfter ? 'added' : inBefore ? 'removed' : 'empty'
      cells.push({ key: `${gx},${gy}`, state })
    }
  }

  const maxDim = Math.max(cols, rows)
  const cellPx = maxDim <= 6 ? 18 : maxDim <= 12 ? 12 : 8

  return (
    <div className="flex flex-col items-center justify-center rounded-md border border-gray-800 bg-gray-950/80 p-3">
      <div
        className="grid gap-0.5"
        style={{ gridTemplateColumns: `repeat(${cols}, ${cellPx}px)` }}
        aria-hidden="true"
      >
        {cells.map((c) => (
          <div
            key={c.key}
            style={{ width: cellPx, height: cellPx }}
            className={
              c.state === 'existing'
                ? 'rounded-[2px] bg-blue-500/75'
                : c.state === 'added'
                  ? 'rounded-[2px] bg-emerald-400/80'
                  : c.state === 'removed'
                    ? 'rounded-[2px] bg-red-500/60'
                    : 'rounded-[2px] bg-transparent'
            }
          />
        ))}
      </div>
    </div>
  )
}

export function ResizePlotPanel({
  destination,
  onResized,
  onClose,
}: {
  destination: DclDestination
  onResized: (result: ResizeDclDestinationResult, notice: string) => void
  onClose?: () => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [delta, setDelta] = useState<PlotResizeDelta>(ZERO_DELTA)
  const [shiftContent, setShiftContent] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const currentBounds = useMemo(
    () => plotBounds(destination.parcels, destination.base),
    [destination.parcels, destination.base],
  )

  const preview = useMemo(
    () => computePlotResize(destination.parcels, destination.base, delta, { kind: destination.kind ?? 'world' }),
    [destination.parcels, destination.base, destination.kind, delta],
  )

  const hasChange = delta.north !== 0 || delta.south !== 0 || delta.east !== 0 || delta.west !== 0
  const isShrinking = delta.north < 0 || delta.south < 0 || delta.east < 0 || delta.west < 0
  const plan = preview.ok ? preview.plan : null
  const willShift = !!plan && (plan.shiftM.x !== 0 || plan.shiftM.z !== 0)
  const willNeedRegrant =
    !!plan &&
    plan.addedParcels.length > 0 &&
    destination.mode === 'virvi' &&
    !!destination.grantedAt

  const applyPreset = (add: Partial<PlotResizeDelta>) => {
    setError(null)
    setDelta((d) => ({
      north: Math.max(-MAX_PLOT_SIDE, Math.min(MAX_PLOT_SIDE, d.north + (add.north ?? 0))),
      south: Math.max(-MAX_PLOT_SIDE, Math.min(MAX_PLOT_SIDE, d.south + (add.south ?? 0))),
      east: Math.max(-MAX_PLOT_SIDE, Math.min(MAX_PLOT_SIDE, d.east + (add.east ?? 0))),
      west: Math.max(-MAX_PLOT_SIDE, Math.min(MAX_PLOT_SIDE, d.west + (add.west ?? 0))),
    }))
  }

  const submit = async () => {
    if (!preview.ok || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.resizeDclDestination(destination.id, {
        ...delta,
        shiftContent,
      })
      const size = `${result.plan.after.width}×${result.plan.after.depth}`
      const baseMsg = result.needsRegrant
        ? t('resizePlot.doneRegrantNotice', { size, count: result.plan.parcels.length })
        : t('resizePlot.doneNotice', { size, count: result.plan.parcels.length })
      const shiftMsg =
        result.shifted.instancesShifted > 0 || result.shifted.buildingsShifted > 0
          ? ` ${t('resizePlot.shiftedCounts', { instances: result.shifted.instancesShifted, buildings: result.shifted.buildingsShifted })}`
          : ''
      setDelta(ZERO_DELTA)
      onResized(result, `${baseMsg}${shiftMsg}`)
    } catch (err: any) {
      const msg = err?.body?.message || err?.message || 'Could not resize this plot.'
      setError(String(msg))
    } finally {
      setBusy(false)
    }
  }

  if (!currentBounds) return null

  const presetBtn = 'rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs font-medium text-gray-200 hover:border-gray-500 hover:bg-gray-800 disabled:opacity-40'

  return (
    <div className="space-y-4 rounded-lg border border-gray-700 bg-gray-950/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-white">{t('resizePlot.title')}</h4>
          <p className="mt-0.5 text-xs text-gray-400">{t('resizePlot.subtitle')}</p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-gray-400 hover:text-white"
          >
            {t('resizePlot.closeBtn')}
          </button>
        )}
      </div>

      {/* Quick directional presets */}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => applyPreset({ north: 1, south: 1, east: 1, west: 1 })} className={presetBtn}>
          {t('resizePlot.presetCenter')}
        </button>
        <button type="button" disabled={busy} onClick={() => applyPreset({ east: 1, west: 1 })} className={presetBtn}>
          {t('resizePlot.presetEW')}
        </button>
        <button type="button" disabled={busy} onClick={() => applyPreset({ north: 1, south: 1 })} className={presetBtn}>
          {t('resizePlot.presetNS')}
        </button>
        {hasChange && (
          <button type="button" disabled={busy} onClick={() => { setDelta(ZERO_DELTA); setError(null) }} className="text-xs text-gray-400 hover:text-white">
            {t('resizePlot.presetReset')}
          </button>
        )}
      </div>

      {/* Compass layout with live parcel preview grid in the center */}
      <div className="flex flex-col items-center gap-3 py-1">
        <DirectionStepper
          label={t('resizePlot.north')}
          value={delta.north}
          disabled={busy}
          onChange={(north) => { setError(null); setDelta((d) => ({ ...d, north })) }}
        />

        <div className="flex flex-wrap items-center justify-center gap-4">
          <DirectionStepper
            label={t('resizePlot.west')}
            value={delta.west}
            disabled={busy}
            onChange={(west) => { setError(null); setDelta((d) => ({ ...d, west })) }}
          />

          <ParcelPreviewGrid width={currentBounds.width} depth={currentBounds.depth} delta={delta} />

          <DirectionStepper
            label={t('resizePlot.east')}
            value={delta.east}
            disabled={busy}
            onChange={(east) => { setError(null); setDelta((d) => ({ ...d, east })) }}
          />
        </div>

        <DirectionStepper
          label={t('resizePlot.south')}
          value={delta.south}
          disabled={busy}
          onChange={(south) => { setError(null); setDelta((d) => ({ ...d, south })) }}
        />

        <div className="flex flex-wrap items-center justify-center gap-4 text-[11px] text-gray-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px] bg-blue-500/75" />
            {t('resizePlot.legendExisting')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px] bg-emerald-400/80" />
            {t('resizePlot.legendAdded')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px] bg-red-500/60" />
            {t('resizePlot.legendRemoved')}
          </span>
        </div>
      </div>

      {/* Summary & coordinate shift preview */}
      <div className="space-y-2 rounded-md border border-gray-800 bg-gray-900/70 p-3 text-xs">
        {plan ? (
          <>
            <p className="font-medium text-white">
              {t('resizePlot.beforeAfter', {
                before: `${plan.before.width}×${plan.before.depth} (${plan.before.width * DCL_PARCEL_M}×${plan.before.depth * DCL_PARCEL_M} m)`,
                after: `${plan.after.width}×${plan.after.depth} (${plan.after.width * DCL_PARCEL_M}×${plan.after.depth * DCL_PARCEL_M} m)`,
                count: plan.parcels.length,
              })}
            </p>
            {willShift ? (
              <p className="text-blue-200">
                {t('resizePlot.shiftSummary', { shift: formatShift(plan.shiftM.x, plan.shiftM.z) })}
              </p>
            ) : (
              <p className="text-gray-400">{t('resizePlot.noShiftSummary')}</p>
            )}
            {destination.kind === 'parcels' && (
              <p className="text-gray-400">
                Base parcel: <span className="font-mono text-gray-200">{plan.before.base.x},{plan.before.base.y}</span> → <span className="font-mono text-gray-200">{plan.base}</span>
              </p>
            )}
          </>
        ) : (
          <p className={hasChange ? 'text-red-300' : 'text-gray-400'}>
            {hasChange && !preview.ok ? preview.message : t('resizePlot.plotSummary', {
              w: currentBounds.width,
              d: currentBounds.depth,
              xm: currentBounds.width * DCL_PARCEL_M,
              zm: currentBounds.depth * DCL_PARCEL_M,
            })}
          </p>
        )}

        {willShift && (
          <label className="flex items-center gap-2 pt-1 text-gray-200">
            <input
              type="checkbox"
              checked={shiftContent}
              onChange={(e) => setShiftContent(e.target.checked)}
              disabled={busy}
              className="rounded border-gray-600 bg-gray-900 text-blue-500"
            />
            <span>{t('resizePlot.shiftToggle')}</span>
          </label>
        )}
      </div>

      {isShrinking && plan && (
        <p className="rounded-md border border-yellow-700/50 bg-yellow-950/30 px-3 py-2 text-xs text-yellow-200">
          {t('resizePlot.shrinkWarn')}
        </p>
      )}

      {willNeedRegrant && (
        <p className="rounded-md border border-blue-800/50 bg-blue-950/30 px-3 py-2 text-xs text-blue-200">
          {t('resizePlot.regrantNotice')}
        </p>
      )}

      {error && (
        <p className="rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300" role="alert">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={!plan || busy}
          className="rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? t('resizePlot.applying') : t('resizePlot.applyBtn')}
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  )
}
