'use client'
// World & Build Size panel in Scene Settings: resize connected Decentraland plots in any direction
// (North/South/East/West) or shift a standalone build's layout by parcel rows.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { DCL_PARCEL_M, plotBounds } from '@virvixr/shared'
import { useApi, type DclDestination } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { ResizePlotPanel } from '@/components/dcl/ResizePlotPanel'

export function ScenePlotSizePanel({
  sceneId,
  onLayoutShifted,
}: {
  sceneId: string
  onLayoutShifted?: () => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [destinations, setDestinations] = useState<DclDestination[] | null>(null)
  const [openDestId, setOpenDestId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showShift, setShowShift] = useState(false)
  const [eastParcels, setEastParcels] = useState(0)
  const [northParcels, setNorthParcels] = useState(0)
  const [shiftBusy, setShiftBusy] = useState(false)
  const [shiftError, setShiftError] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    api.getSceneDclDestinations(sceneId)
      .then((res) => { if (!stale) setDestinations(res.destinations ?? []) })
      .catch(() => { if (!stale) setDestinations([]) })
    return () => { stale = true }
  }, [sceneId])

  const submitShift = async () => {
    const dx = eastParcels * DCL_PARCEL_M
    const dz = northParcels * DCL_PARCEL_M
    if (dx === 0 && dz === 0) return
    setShiftBusy(true)
    setShiftError(null)
    setNotice(null)
    try {
      const { shifted } = await api.shiftSceneLayout(sceneId, { dx, dz })
      setEastParcels(0)
      setNorthParcels(0)
      setNotice(t('resizePlot.shiftDone', {
        instances: shifted.instancesShifted,
        buildings: shifted.buildingsShifted,
        dx: shifted.dx,
        dz: shifted.dz,
      }))
      onLayoutShifted?.()
    } catch (err: any) {
      setShiftError(String(err?.body?.message || err?.message || 'Could not shift build layout.'))
    } finally {
      setShiftBusy(false)
    }
  }

  return (
    <section className="space-y-4 rounded-lg border border-gray-800 bg-gray-900 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-white">{t('resizePlot.settingsHeading')}</h3>
          <p className="mt-0.5 text-xs text-gray-400">{t('resizePlot.settingsSub')}</p>
        </div>
        {destinations && destinations.length > 0 && (
          <Link href={`/sync?scene=${sceneId}`} className="text-xs font-medium text-blue-400 hover:text-blue-300">
            {t('resizePlot.goToSync')}
          </Link>
        )}
      </div>

      {notice && (
        <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-xs text-blue-200" role="status">
          {notice}
        </p>
      )}

      {destinations && destinations.length > 0 && (
        <div className="space-y-3">
          {destinations.map((dest) => {
            const bounds = plotBounds(dest.parcels, dest.base)
            const label = dest.kind === 'world' && dest.worldName ? dest.worldName : `Genesis City (${dest.base})`
            const isOpen = openDestId === dest.id
            return (
              <div key={dest.id} className="space-y-3 rounded-md border border-gray-800 bg-gray-950/50 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium text-white">{label}</p>
                    {bounds && (
                      <p className="text-xs text-gray-400">
                        {t('resizePlot.plotSummary', {
                          w: bounds.width,
                          d: bounds.depth,
                          xm: bounds.width * DCL_PARCEL_M,
                          zm: bounds.depth * DCL_PARCEL_M,
                        })}
                        {dest.kind === 'parcels' ? ` · Base ${dest.base}` : ''}
                      </p>
                    )}
                  </div>
                  {!dest.adopted && (
                    <button
                      type="button"
                      onClick={() => setOpenDestId(isOpen ? null : dest.id)}
                      className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700"
                    >
                      {isOpen ? t('resizePlot.closeBtn') : t('resizePlot.openBtn')}
                    </button>
                  )}
                </div>

                {dest.adopted && (
                  <p className="text-xs text-gray-400">{t('resizePlot.adoptedNote')}</p>
                )}

                {isOpen && !dest.adopted && (
                  <ResizePlotPanel
                    destination={dest}
                    onResized={(result, msg) => {
                      setDestinations((prev) =>
                        prev ? prev.map((d) => (d.id === dest.id ? result.destination : d)) : prev,
                      )
                      setNotice(msg)
                      setOpenDestId(null)
                      onLayoutShifted?.()
                    }}
                    onClose={() => setOpenDestId(null)}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Standalone build / layout offset tool */}
      <div className="border-t border-gray-800 pt-3">
        <button
          type="button"
          onClick={() => setShowShift((v) => !v)}
          className="text-xs font-medium text-gray-300 hover:text-white"
        >
          {showShift ? '▾' : '▸'} {t('resizePlot.shiftBuildTitle')}
        </button>

        {showShift && (
          <div className="mt-3 space-y-3 rounded-md border border-gray-800 bg-gray-950/60 p-3.5">
            <p className="text-xs text-gray-400">{t('resizePlot.shiftBuildSub')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-gray-300">
                <span className="block">{t('resizePlot.shiftEastLabel')}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={-20}
                    max={20}
                    value={eastParcels}
                    disabled={shiftBusy}
                    onChange={(e) => setEastParcels(Number.parseInt(e.target.value, 10) || 0)}
                    className="w-24 rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-sm text-white outline-none focus:border-blue-400"
                  />
                  <span className="text-gray-500">({eastParcels * DCL_PARCEL_M} m)</span>
                </div>
              </label>
              <label className="space-y-1 text-xs text-gray-300">
                <span className="block">{t('resizePlot.shiftNorthLabel')}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={-20}
                    max={20}
                    value={northParcels}
                    disabled={shiftBusy}
                    onChange={(e) => setNorthParcels(Number.parseInt(e.target.value, 10) || 0)}
                    className="w-24 rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-sm text-white outline-none focus:border-blue-400"
                  />
                  <span className="text-gray-500">({northParcels * DCL_PARCEL_M} m)</span>
                </div>
              </label>
            </div>
            {shiftError && (
              <p className="text-xs text-red-300" role="alert">{shiftError}</p>
            )}
            <button
              type="button"
              onClick={submitShift}
              disabled={shiftBusy || (eastParcels === 0 && northParcels === 0)}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {shiftBusy ? t('resizePlot.shiftApplying') : t('resizePlot.shiftApplyBtn')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
