'use client'

import { useCallback, useEffect, useState } from 'react'
import { useApi, type CityZone, type SceneCityBuildingRecord } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { Badge, ConfirmAction, Skeleton } from '@/components/ui'

const ZONES: CityZone[] = ['storefront', 'music_venue', 'club', 'gallery', 'studio', 'office']
const DEFAULT_AUDIO_BY_ZONE: Record<CityZone, boolean> = {
  storefront: false,
  gallery: false,
  music_venue: true,
  club: true,
  studio: true,
  office: false,
}
const DEFAULT_MAX_BY_ZONE: Record<CityZone, number> = {
  storefront: 40,
  gallery: 50,
  music_venue: 80,
  club: 80,
  studio: 40,
  office: 30,
}

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export function SceneCityBuildingsPanel({ sceneId }: { sceneId: string }) {
  const { t } = useI18n()
  const api = useApi()

  const [buildings, setBuildings] = useState<SceneCityBuildingRecord[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [zone, setZone] = useState<CityZone>('storefront')
  const [description, setDescription] = useState('')
  const [priceDollars, setPriceDollars] = useState('')
  const [leaseTermDays, setLeaseTermDays] = useState('30')
  const [minX, setMinX] = useState('0')
  const [maxX, setMaxX] = useState('12')
  const [minZ, setMinZ] = useState('0')
  const [maxZ, setMaxZ] = useState('12')
  const [allowAudio, setAllowAudio] = useState(false)
  const [maxItems, setMaxItems] = useState('40')
  const [isListed, setIsListed] = useState(true)
  const [submitting, setSubmitting] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await api.listSceneCityBuildings(sceneId)
      setBuildings(res.buildings)
    } catch {
      setBuildings([])
    }
  }, [api, sceneId])

  useEffect(() => {
    void load()
  }, [load])

  const handleZoneChange = (next: CityZone) => {
    setZone(next)
    setAllowAudio(DEFAULT_AUDIO_BY_ZONE[next])
    setMaxItems(String(DEFAULT_MAX_BY_ZONE[next]))
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      const parsedPrice = priceDollars.trim() ? Math.round(Number(priceDollars) * 100) : null
      await api.createSceneCityBuilding(sceneId, {
        name: name.trim(),
        description: description.trim() || undefined,
        zone,
        area: {
          minX: Number(minX),
          maxX: Number(maxX),
          minZ: Number(minZ),
          maxZ: Number(maxZ),
        },
        zoneRules: {
          allowAudio,
          allowVideo: true,
          allowModels: true,
          allowImages: true,
          maxItems: Number(maxItems) || 40,
        },
        monthlyPriceCents: parsedPrice,
        leaseTermDays: Number(leaseTermDays) || 30,
        isListed,
      })
      setName('')
      setDescription('')
      setPriceDollars('')
      setCreating(false)
      await load()
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setSubmitting(false)
    }
  }

  const toggleListed = async (b: SceneCityBuildingRecord) => {
    setBusyId(b.id)
    setError(null)
    try {
      await api.updateCityBuilding(b.id, { isListed: !b.isListed })
      await load()
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (id: string) => {
    setBusyId(id)
    setError(null)
    try {
      await api.deleteCityBuilding(id)
      await load()
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">{t('virviCities.ownerHeading')}</h2>
          <p className="mt-1 text-xs text-gray-400">{t('virviCities.ownerSubtitle')}</p>
        </div>
        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
        >
          {creating ? t('common.cancel') : t('virviCities.ownerAddBtn')}
        </button>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}

      {creating && (
        <form onSubmit={handleCreate} className="space-y-4 rounded-lg border border-gray-800 bg-gray-950/70 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="cb-name" className="mb-1 block text-xs text-gray-300">
                {t('virviCities.ownerFieldName')}
              </label>
              <input
                id="cb-name"
                type="text"
                required
                maxLength={100}
                placeholder={t('virviCities.ownerFieldNamePlaceholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={INPUT}
              />
            </div>
            <div>
              <label htmlFor="cb-zone" className="mb-1 block text-xs text-gray-300">
                {t('virviCities.ownerFieldZone')}
              </label>
              <select
                id="cb-zone"
                value={zone}
                onChange={(e) => handleZoneChange(e.target.value as CityZone)}
                className={INPUT}
              >
                {ZONES.map((z) => (
                  <option key={z} value={z}>
                    {t(`virviCities.zone.${z}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="cb-desc" className="mb-1 block text-xs text-gray-300">
              {t('virviCities.ownerFieldDesc')}
            </label>
            <input
              id="cb-desc"
              type="text"
              maxLength={600}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className={INPUT}
            />
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-gray-300">{t('virviCities.ownerBoundsLabel')}</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label htmlFor="cb-minx" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMinX')}
                </label>
                <input id="cb-minx" type="number" step="0.5" required value={minX} onChange={(e) => setMinX(e.target.value)} className={INPUT} />
              </div>
              <div>
                <label htmlFor="cb-maxx" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMaxX')}
                </label>
                <input id="cb-maxx" type="number" step="0.5" required value={maxX} onChange={(e) => setMaxX(e.target.value)} className={INPUT} />
              </div>
              <div>
                <label htmlFor="cb-minz" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMinZ')}
                </label>
                <input id="cb-minz" type="number" step="0.5" required value={minZ} onChange={(e) => setMinZ(e.target.value)} className={INPUT} />
              </div>
              <div>
                <label htmlFor="cb-maxz" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMaxZ')}
                </label>
                <input id="cb-maxz" type="number" step="0.5" required value={maxZ} onChange={(e) => setMaxZ(e.target.value)} className={INPUT} />
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="cb-price" className="mb-1 block text-xs text-gray-300">
                {t('virviCities.ownerFieldPrice')}
              </label>
              <input
                id="cb-price"
                type="number"
                min="0"
                step="1"
                placeholder="0"
                value={priceDollars}
                onChange={(e) => setPriceDollars(e.target.value)}
                className={INPUT}
              />
            </div>
            <div>
              <label htmlFor="cb-term" className="mb-1 block text-xs text-gray-300">
                {t('virviCities.ownerFieldTerm')}
              </label>
              <input
                id="cb-term"
                type="number"
                min="7"
                max="365"
                value={leaseTermDays}
                onChange={(e) => setLeaseTermDays(e.target.value)}
                className={INPUT}
              />
            </div>
            <div>
              <label htmlFor="cb-maxitems" className="mb-1 block text-xs text-gray-300">
                {t('virviCities.ownerFieldMaxItems')}
              </label>
              <input
                id="cb-maxitems"
                type="number"
                min="5"
                max="250"
                value={maxItems}
                onChange={(e) => setMaxItems(e.target.value)}
                className={INPUT}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-5 text-xs text-gray-300">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={allowAudio}
                onChange={(e) => setAllowAudio(e.target.checked)}
                className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
              />
              <span>{t('virviCities.ownerFieldAllowAudio')}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={isListed}
                onChange={(e) => setIsListed(e.target.checked)}
                className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
              />
              <span>{t('virviCities.ownerFieldListed')}</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
          >
            {submitting ? t('common.saving') : t('virviCities.ownerCreateSubmit')}
          </button>
        </form>
      )}

      {buildings === null ? (
        <Skeleton rows={1} className="h-14" />
      ) : buildings.length === 0 ? (
        <p className="text-xs text-gray-400">{t('virviCities.ownerEmpty')}</p>
      ) : (
        <ul className="divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
          {buildings.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-sm">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-white">{b.name}</span>
                  <Badge tone="info">{t(`virviCities.zone.${b.zone}`)}</Badge>
                  <Badge tone={b.status === 'available' ? 'success' : b.status === 'leased' ? 'warning' : 'neutral'}>
                    {b.status === 'available'
                      ? t('virviCities.statusAvailable')
                      : b.status === 'leased'
                        ? t('virviCities.statusLeased')
                        : t('virviCities.statusMaintenance')}
                  </Badge>
                  {!b.isListed && <Badge tone="neutral">{t('virviCities.ownerUnlistedBadge')}</Badge>}
                </div>
                <p className="text-xs text-gray-400">
                  x {b.area.minX}..{b.area.maxX}, z {b.area.minZ}..{b.area.maxZ} ·{' '}
                  {b.zoneRules.allowAudio ? t('virviCities.ruleAudioAllowed') : t('virviCities.ruleNoAudio')} ·{' '}
                  {b.monthlyPriceCents
                    ? `$${(b.monthlyPriceCents / 100).toFixed(0)}/${b.leaseTermDays}d`
                    : t('virviCities.priceFree')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyId === b.id}
                  onClick={() => toggleListed(b)}
                  className="rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-800 disabled:opacity-50"
                >
                  {b.isListed ? t('virviCities.ownerUnlistBtn') : t('virviCities.ownerListBtn')}
                </button>
                {b.status !== 'leased' && (
                  <ConfirmAction
                    prompt={t('virviCities.ownerDeletePrompt')}
                    confirmLabel={t('virviCities.ownerDeleteConfirm')}
                    onConfirm={() => handleDelete(b.id)}
                    className="rounded-md bg-red-900/30 px-2.5 py-1 text-xs text-red-300 hover:bg-red-900/50"
                  >
                    {t('common.remove')}
                  </ConfirmAction>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
