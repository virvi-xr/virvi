'use client'
import { useState, type Dispatch } from 'react'
import { dclBudget, plotParcels, type Plot } from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'
import { clampSide, MAX_PLOT_SIDE, plotLabel, PLOT_CHOICES, storageLine } from '@/lib/wizard/helpers'
import { GUIDE_PLOT, goesToDcl, stateBudget, type WizardAction, type WizardState } from '@/lib/wizard/state'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'

const n = (v: number) => v.toLocaleString('en-US')
const plotOf = (width: number, depth: number): Plot => ({ width, depth, base: { x: 0, y: 0 } })

export function SizeStep({ state, dispatch }: { state: WizardState; dispatch: Dispatch<WizardAction> }) {
  const { t } = useI18n()
  const dcl = state.destinations.dcl
  // Decentraland's limits apply once it's a destination, even before the World is picked (a trial picks it at Deploy)
  const toDcl = goesToDcl(state)
  const current = state.plot ?? (toDcl ? null : GUIDE_PLOT)
  const isPreset = (p: Plot | null) => !!p && p.width === p.depth && (PLOT_CHOICES as readonly number[]).includes(p.width)
  const [custom, setCustom] = useState(() => !!current && !isPreset(current))
  /** One plot choice is in the Tab order: the chosen one, or the first (LIV-42). */
  const anySize = custom || PLOT_CHOICES.some((s) => current?.width === s && current?.depth === s)
  const [w, setW] = useState(current?.width ?? 4)
  const [d, setD] = useState(current?.depth ?? 4)

  const setCustomSize = (width: number, depth: number) => {
    setW(width)
    setD(depth)
    dispatch({ type: 'setPlot', plot: plotOf(clampSide(width), clampSide(depth)) })
  }
  const choice = 'rounded-md border px-3 py-2.5 text-left text-sm'
  const on = 'border-blue-400 bg-blue-400/10 text-white'
  const off = 'border-gray-800 bg-gray-950 text-gray-300 hover:border-gray-700'

  const budget = current && toDcl ? dclBudget(plotParcels(current).length) : null
  const storage = dcl?.storage
  const room = state.roomSet

  return (
    <div className="space-y-4">
      {!toDcl && !room && <p className="text-sm text-gray-400">{t('wizard.guideHint')}</p>}
      {room ? (
        <div className="rounded-md border border-blue-400 bg-blue-400/10 px-3 py-2.5 text-sm">
          <span className="block font-medium text-white">{plotLabel(room.plot)}</span>
          <span className="block text-gray-400">{t('wizard.sizedToScan')}</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label={t('wizard.plotSizeAria')} onKeyDown={rovingKeys}>
            {PLOT_CHOICES.map((s, i) => {
              const chosen = !custom && current?.width === s && current?.depth === s
              return (
                <button key={s} type="button" role="radio" aria-checked={chosen} tabIndex={rovingTabIndex(chosen, i, anySize)} className={`${choice} ${chosen ? on : off}`}
                  onClick={() => { setCustom(false); dispatch({ type: 'setPlot', plot: plotOf(s, s) }) }}>
                  <span className="block font-medium">{s}×{s}</span>
                  <span className="block text-xs text-gray-500">{s * 16} m</span>
                </button>
              )
            })}
            <button type="button" role="radio" aria-checked={custom} tabIndex={custom ? 0 : -1} className={`${choice} ${custom ? on : off}`}
              onClick={() => { setCustom(true); setCustomSize(w, d) }}>
              <span className="block font-medium">{t('wizard.customPlot')}</span>
              <span className="block text-xs text-gray-500">{t('wizard.upToSize', { max: MAX_PLOT_SIDE })}</span>
            </button>
          </div>
          {custom && (
            <div className="flex items-center gap-2 text-sm text-gray-300">
              <label className="flex items-center gap-1.5">
                {t('wizard.width')}
                <input type="number" min={1} max={MAX_PLOT_SIDE} value={w} onChange={(e) => setCustomSize(Number(e.target.value), d)}
                  className="w-16 rounded-md border border-gray-800 bg-gray-950 px-2 py-1.5 text-white outline-none focus:border-blue-400" />
              </label>
              <span>×</span>
              <label className="flex items-center gap-1.5">
                {t('wizard.depth')}
                <input type="number" min={1} max={MAX_PLOT_SIDE} value={d} onChange={(e) => setCustomSize(w, Number(e.target.value))}
                  className="w-16 rounded-md border border-gray-800 bg-gray-950 px-2 py-1.5 text-white outline-none focus:border-blue-400" />
              </label>
              <span className="text-gray-500">{t('wizard.parcels')}</span>
            </div>
          )}
        </>
      )}
      {budget && current && (
        <div className="space-y-1 rounded-md border border-gray-800 bg-gray-950 px-3 py-2.5 text-sm text-gray-300">
          <p>
            {t('wizard.plotFitsBefore', { w: current.width * 16, d: current.depth * 16 })}
            <span className="text-white">{t('wizard.plotFitsItems', { count: n(budget.entities) })}</span>
            {t('wizard.plotFitsMid')}
            <span className="text-white">{t('wizard.plotFitsTris', { count: n(budget.triangles) })}</span>
            {t('wizard.plotFitsAfter')}
          </p>
          {room?.triangles != null && <p className="text-gray-400">{t('wizard.roomTris', { count: n(room.triangles) })}</p>}
          {storage && <p className="text-gray-400">{storageLine(stateBudget(state).bytes.used, storage)}</p>}
        </div>
      )}
      {state.lastDropped > 0 && (
        <p className="text-sm text-yellow-300" role="status">
          {state.lastDropped === 1
            ? t('wizard.leftOutOne', { count: state.lastDropped })
            : t('wizard.leftOutMany', { count: state.lastDropped })}
        </p>
      )}
    </div>
  )
}
