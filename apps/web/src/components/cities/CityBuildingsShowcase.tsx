'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi, type CityZone, type MyCityArchive, type MyCityLease, type PublicCityBuilding } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { signinPath } from '@/lib/landing-route'
import { Badge, ConfirmAction, Skeleton } from '@/components/ui'

const ZONES: CityZone[] = ['storefront', 'music_venue', 'club', 'gallery', 'studio', 'office']

function fmtDollars(cents: number): string {
  return (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })
}

export function CityBuildingsShowcase({ mode }: { mode: 'public' | 'dashboard' }) {
  const { t } = useI18n()
  const { user, token } = useAuth()
  const api = useApi()
  const isFullAccount = Boolean(token && user && !user.trial)

  const [zoneFilter, setZoneFilter] = useState<CityZone | 'all'>('all')
  const [buildings, setBuildings] = useState<PublicCityBuilding[] | null>(null)
  const [leases, setLeases] = useState<MyCityLease[]>([])
  const [archives, setArchives] = useState<MyCityArchive[]>([])
  const [restoreTargetLeaseId, setRestoreTargetLeaseId] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadBuildings = useCallback(async () => {
    try {
      const res = await api.listPublicCityBuildings(zoneFilter === 'all' ? undefined : zoneFilter)
      setBuildings(res.buildings)
    } catch {
      setBuildings([])
    }
  }, [api, zoneFilter])

  const loadMyLeases = useCallback(async () => {
    if (!isFullAccount) {
      setLeases([])
      setArchives([])
      return
    }
    try {
      const res = await api.getMyCityLeases()
      setLeases(res.leases)
      setArchives(res.archives)
      const firstActive = res.leases.find((l) => l.status === 'active')
      setRestoreTargetLeaseId((prev) => prev || firstActive?.id || '')
    } catch {
      // keep existing state
    }
  }, [api, isFullAccount])

  useEffect(() => {
    void loadBuildings()
  }, [loadBuildings])

  useEffect(() => {
    void loadMyLeases()
  }, [loadMyLeases])

  const activeLeases = leases.filter((l) => l.status === 'active')

  const handleLease = async (b: PublicCityBuilding) => {
    setBusyId(b.id)
    setError(null)
    setNotice(null)
    try {
      const res = await api.leaseCityBuilding(b.id)
      if (res.mode === 'checkout') {
        window.location.assign(res.url)
        return
      }
      setNotice(t('virviCities.claimedNotice'))
      await Promise.all([loadBuildings(), loadMyLeases()])
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyId(null)
    }
  }

  const handleRenew = async (l: MyCityLease) => {
    setBusyId(l.id)
    setError(null)
    setNotice(null)
    try {
      const res = await api.renewCityLease(l.id)
      if (res.mode === 'checkout') {
        window.location.assign(res.url)
        return
      }
      setNotice(t('virviCities.renewedNotice'))
      await loadMyLeases()
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyId(null)
    }
  }

  const handleRelease = async (l: MyCityLease) => {
    setBusyId(l.id)
    setError(null)
    setNotice(null)
    try {
      const res = await api.releaseCityLease(l.id)
      setNotice(t('virviCities.releasedNotice', { count: String(res.archivedItems) }))
      await Promise.all([loadBuildings(), loadMyLeases()])
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyId(null)
    }
  }

  const handleRestore = async (archiveId: string) => {
    const targetId = restoreTargetLeaseId || activeLeases[0]?.id
    if (!targetId) return
    setBusyId(archiveId)
    setError(null)
    setNotice(null)
    try {
      const res = await api.restoreCityArchive(targetId, archiveId)
      setNotice(
        t('virviCities.restoredNotice', {
          restored: String(res.restoredCount),
          skipped: String(res.skippedCount),
        }),
      )
      await loadMyLeases()
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyId(null)
    }
  }

  // On the public page, hide the whole section if no buildings are listed yet so /cities stays clean
  if (mode === 'public' && buildings !== null && buildings.length === 0 && zoneFilter === 'all') {
    return null
  }

  return (
    <section aria-label={t('virviCities.buildingsTitle')} className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl space-y-1">
          <h2 className="text-xl font-bold text-white">{t('virviCities.buildingsTitle')}</h2>
          <p className="text-sm text-gray-400">{t('virviCities.buildingsSubtitle')}</p>
        </div>

        {/* Zone Filter Chips */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={zoneFilter === 'all'}
            onClick={() => setZoneFilter('all')}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              zoneFilter === 'all'
                ? 'border-blue-500 bg-blue-600/20 text-blue-200'
                : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700'
            }`}
          >
            {t('virviCities.filterAllZones')}
          </button>
          {ZONES.map((z) => (
            <button
              key={z}
              type="button"
              aria-pressed={zoneFilter === z}
              onClick={() => setZoneFilter(z)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                zoneFilter === z
                  ? 'border-blue-500 bg-blue-600/20 text-blue-200'
                  : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700'
              }`}
            >
              {t(`virviCities.zone.${z}`)}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div role="status" className="rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      {/* Available & Occupied Buildings Grid */}
      {buildings === null ? (
        <Skeleton rows={2} className="h-32" />
      ) : buildings.length === 0 ? (
        <p className="rounded-lg border border-gray-800 bg-gray-900/50 px-4 py-4 text-sm text-gray-400">
          {t('virviCities.buildingsEmpty')}
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {buildings.map((b) => {
            const available = b.status === 'available'
            const priceLabel =
              b.monthlyPriceCents && b.monthlyPriceCents > 0
                ? t('virviCities.pricePerTerm', {
                    price: fmtDollars(b.monthlyPriceCents),
                    days: String(b.leaseTermDays),
                  })
                : t('virviCities.priceFree')

            return (
              <div
                key={b.id}
                className="flex flex-col justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900/70 p-5"
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge tone="info">{t(`virviCities.zone.${b.zone}`)}</Badge>
                    <Badge tone={available ? 'success' : b.status === 'leased' ? 'warning' : 'neutral'}>
                      {available
                        ? t('virviCities.statusAvailable')
                        : b.status === 'leased'
                          ? t('virviCities.statusLeased')
                          : t('virviCities.statusMaintenance')}
                    </Badge>
                  </div>

                  <div>
                    <h3 className="text-base font-semibold text-white">{b.name}</h3>
                    <p className="text-xs text-gray-400">
                      {b.sceneName} · {t('virviCities.footprint', { w: String(b.widthM), d: String(b.depthM) })}
                    </p>
                  </div>

                  {b.description && <p className="text-xs leading-relaxed text-gray-300">{b.description}</p>}

                  {/* Per-Zone Rules Chips */}
                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    <span
                      className={`rounded-md border px-2 py-0.5 ${
                        b.zoneRules.allowAudio
                          ? 'border-emerald-800/70 bg-emerald-950/30 text-emerald-300'
                          : 'border-gray-700 bg-gray-950 text-gray-400'
                      }`}
                    >
                      {b.zoneRules.allowAudio
                        ? t('virviCities.ruleAudioAllowed')
                        : t('virviCities.ruleNoAudio')}
                    </span>
                    <span className="rounded-md border border-gray-700 bg-gray-950 px-2 py-0.5 text-gray-300">
                      {t('virviCities.ruleMaxItems', { max: String(b.zoneRules.maxItems) })}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-gray-800 pt-3">
                  <span className="text-sm font-semibold text-white">{priceLabel}</span>
                  {available ? (
                    isFullAccount ? (
                      <button
                        type="button"
                        disabled={busyId === b.id}
                        onClick={() => handleLease(b)}
                        className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {b.monthlyPriceCents && b.monthlyPriceCents > 0
                          ? t('virviCities.rentBtn', { price: fmtDollars(b.monthlyPriceCents) })
                          : t('virviCities.claimBtn')}
                      </button>
                    ) : (
                      <Link
                        href={signinPath('/virvi-cities')}
                        className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800"
                      >
                        {t('virviCities.signInToClaim')}
                      </Link>
                    )
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Dashboard-only: My Active Leases & Saved Furnishings Archives */}
      {mode === 'dashboard' && isFullAccount && (activeLeases.length > 0 || archives.length > 0) && (
        <div className="space-y-6 border-t border-gray-800 pt-6">
          {activeLeases.length > 0 && (
            <div className="space-y-3">
              <h3 className="text-base font-semibold text-white">{t('virviCities.myLeasesTitle')}</h3>
              <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-gray-900">
                {activeLeases.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white">{l.buildingName}</span>
                        <Badge tone="info">{t(`virviCities.zone.${l.zone}`)}</Badge>
                        <Badge tone="success">{t('virviCities.statusAvailable') === 'Available' ? 'Active' : 'Activo'}</Badge>
                      </div>
                      <p className="text-xs text-gray-400">
                        {l.sceneName} · {t('virviCities.leaseEnds', { date: new Date(l.endsAt).toLocaleDateString() })}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/scenes?id=${encodeURIComponent(l.sceneId)}`}
                        className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                      >
                        {t('virviCities.openSpace')}
                      </Link>
                      <button
                        type="button"
                        disabled={busyId === l.id}
                        onClick={() => handleRenew(l)}
                        className="rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800 disabled:opacity-50"
                      >
                        {t('virviCities.renewBtn', { days: String(l.leaseTermDays) })}
                      </button>
                      <ConfirmAction
                        prompt={t('virviCities.releasePrompt')}
                        confirmLabel={t('virviCities.releaseConfirm')}
                        onConfirm={() => handleRelease(l)}
                        className="rounded-md bg-red-900/30 px-3 py-1.5 text-xs text-red-300 hover:bg-red-900/50"
                      >
                        {t('virviCities.releaseBtn')}
                      </ConfirmAction>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {archives.length > 0 && (
            <div className="space-y-3">
              <div>
                <h3 className="text-base font-semibold text-white">{t('virviCities.archivesTitle')}</h3>
                <p className="text-xs text-gray-400">{t('virviCities.archivesSubtitle')}</p>
              </div>
              <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-gray-900">
                {archives.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div>
                      <p className="text-sm font-medium text-white">{a.buildingName}</p>
                      <p className="text-xs text-gray-400">
                        {t('virviCities.archiveItems', { count: String(a.itemCount) })} ·{' '}
                        {new Date(a.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                    {activeLeases.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        {activeLeases.length > 1 && (
                          <select
                            aria-label={t('virviCities.restoreIntoLabel')}
                            value={restoreTargetLeaseId || activeLeases[0].id}
                            onChange={(e) => setRestoreTargetLeaseId(e.target.value)}
                            className="rounded-md border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-xs text-gray-200"
                          >
                            {activeLeases.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.buildingName}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          disabled={busyId === a.id}
                          onClick={() => handleRestore(a.id)}
                          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {t('virviCities.restoreBtn')}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
