'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { useApi, type CityZone, type SceneCityBuildingRecord } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import {
  CITY_ZONE_DEFAULTS,
  CITY_ZONE_VISUALS,
  computeCityMapProjection,
  extractScene3DPreviews,
  findOverlappingBuildings,
  formatAreaDimensions,
  parseDraftArea,
  shiftArea,
  type Scene3DElementPreview,
} from '@/lib/city-zoning'
import { Badge, ConfirmAction, Skeleton } from '@/components/ui'

const CityZoning3DView = dynamic(() => import('./CityZoning3DView'), { ssr: false })

const ZONES: CityZone[] = ['storefront', 'music_venue', 'club', 'gallery', 'studio', 'office']

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

interface BuildingDraft {
  name: string
  zone: CityZone
  description: string
  priceDollars: string
  leaseTermDays: string
  minX: string
  maxX: string
  minZ: string
  maxZ: string
  minY: string
  maxY: string
  allowAudio: boolean
  allowVideo: boolean
  allowModels: boolean
  allowImages: boolean
  maxItems: string
  isListed: boolean
  status: 'available' | 'maintenance'
}

function emptyDraft(): BuildingDraft {
  const defaults = CITY_ZONE_DEFAULTS.storefront
  return {
    name: '',
    zone: 'storefront',
    description: '',
    priceDollars: '',
    leaseTermDays: '30',
    minX: '0',
    maxX: '12',
    minZ: '0',
    maxZ: '12',
    minY: '0',
    maxY: '8',
    allowAudio: defaults.allowAudio,
    allowVideo: defaults.allowVideo,
    allowModels: defaults.allowModels,
    allowImages: defaults.allowImages,
    maxItems: String(defaults.maxItems),
    isListed: true,
    status: 'available',
  }
}

function draftFromBuilding(b: SceneCityBuildingRecord): BuildingDraft {
  return {
    name: b.name,
    zone: b.zone,
    description: b.description ?? '',
    priceDollars: b.monthlyPriceCents ? String(b.monthlyPriceCents / 100) : '',
    leaseTermDays: String(b.leaseTermDays),
    minX: String(b.area.minX),
    maxX: String(b.area.maxX),
    minZ: String(b.area.minZ),
    maxZ: String(b.area.maxZ),
    minY: typeof b.area.minY === 'number' ? String(b.area.minY) : '',
    maxY: typeof b.area.maxY === 'number' ? String(b.area.maxY) : '',
    allowAudio: b.zoneRules.allowAudio,
    allowVideo: b.zoneRules.allowVideo,
    allowModels: b.zoneRules.allowModels,
    allowImages: b.zoneRules.allowImages,
    maxItems: String(b.zoneRules.maxItems),
    isListed: b.isListed,
    status: b.status === 'maintenance' ? 'maintenance' : 'available',
  }
}

const MAP_W = 560
const MAP_H = 300

export function SceneCityBuildingsPanel({ sceneId }: { sceneId: string }) {
  const { t } = useI18n()
  const api = useApi()
  const apiRef = useRef(api)
  apiRef.current = api

  const [buildings, setBuildings] = useState<SceneCityBuildingRecord[] | null>(null)
  const [sceneItems, setSceneItems] = useState<Scene3DElementPreview[]>([])
  const [mode, setMode] = useState<'idle' | 'create' | 'edit'>('idle')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<BuildingDraft>(emptyDraft)
  const [showMap, setShowMap] = useState(true)
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [res, sceneRes] = await Promise.all([
        apiRef.current.listSceneCityBuildings(sceneId),
        apiRef.current.getScene(sceneId).catch(() => null),
      ])
      setBuildings(res.buildings)
      if (sceneRes?.scene) {
        setSceneItems(extractScene3DPreviews(sceneRes.scene as any))
      }
    } catch {
      setBuildings([])
    }
  }, [sceneId])

  useEffect(() => {
    void load()
  }, [load])

  const editingBuilding = useMemo(
    () => (mode === 'edit' && editingId ? (buildings ?? []).find((b) => b.id === editingId) ?? null : null),
    [mode, editingId, buildings],
  )

  const parsedDraftArea = useMemo(
    () => (mode !== 'idle' ? parseDraftArea(draft) : null),
    [mode, draft],
  )

  const overlaps = useMemo(
    () => findOverlappingBuildings(parsedDraftArea, buildings ?? [], mode === 'edit' ? editingId : null),
    [parsedDraftArea, buildings, mode, editingId],
  )

  const mapAreas = useMemo(() => {
    const list = (buildings ?? []).map((b) => b.area)
    if (parsedDraftArea) list.push(parsedDraftArea)
    return list
  }, [buildings, parsedDraftArea])

  const projection = useMemo(
    () => computeCityMapProjection(mapAreas, MAP_W, MAP_H, 30),
    [mapAreas],
  )

  const startCreate = () => {
    setError(null)
    if (mode === 'create') {
      setMode('idle')
      return
    }
    setEditingId(null)
    setDraft(emptyDraft())
    setMode('create')
    setShowMap(true)
  }

  const startEdit = (b: SceneCityBuildingRecord) => {
    setError(null)
    if (mode === 'edit' && editingId === b.id) {
      setMode('idle')
      setEditingId(null)
      return
    }
    setEditingId(b.id)
    setDraft(draftFromBuilding(b))
    setMode('edit')
    setShowMap(true)
  }

  const cancelForm = () => {
    setMode('idle')
    setEditingId(null)
    setError(null)
  }

  const applyZoneDefaults = (zone: CityZone) => {
    const d = CITY_ZONE_DEFAULTS[zone]
    setDraft((prev) => ({
      ...prev,
      zone,
      allowAudio: d.allowAudio,
      allowVideo: d.allowVideo,
      allowModels: d.allowModels,
      allowImages: d.allowImages,
      maxItems: String(d.maxItems),
    }))
  }

  const handleZoneChange = (next: CityZone) => {
    if (mode === 'create') {
      applyZoneDefaults(next)
    } else {
      setDraft((prev) => ({ ...prev, zone: next }))
    }
  }

  const handleShiftDraft = (dx: number, dz: number, dy = 0) => {
    const cur = parseDraftArea(draft)
    if (!cur) return
    const shifted = shiftArea(cur, dx, dz, dy)
    setDraft((prev) => ({
      ...prev,
      minX: String(shifted.minX),
      maxX: String(shifted.maxX),
      minZ: String(shifted.minZ),
      maxZ: String(shifted.maxZ),
      ...(typeof shifted.minY === 'number' && typeof shifted.maxY === 'number'
        ? { minY: String(shifted.minY), maxY: String(shifted.maxY) }
        : {}),
    }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const area = parseDraftArea(draft)
    if (!area) {
      setError(t('virviCities.ownerInvalidBounds3d'))
      return
    }
    setSubmitting(true)
    try {
      const parsedPrice = draft.priceDollars.trim() ? Math.round(Number(draft.priceDollars) * 100) : null
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        zone: draft.zone,
        area,
        zoneRules: {
          allowAudio: draft.allowAudio,
          allowVideo: draft.allowVideo,
          allowModels: draft.allowModels,
          allowImages: draft.allowImages,
          maxItems: Number(draft.maxItems) || 40,
        },
        monthlyPriceCents: parsedPrice,
        leaseTermDays: Number(draft.leaseTermDays) || 30,
        isListed: draft.isListed,
      }
      if (mode === 'create') {
        await api.createSceneCityBuilding(sceneId, payload)
      } else if (mode === 'edit' && editingId) {
        await api.updateCityBuilding(editingId, {
          ...payload,
          ...(editingBuilding?.status !== 'leased' ? { status: draft.status } : {}),
        })
      }
      setMode('idle')
      setEditingId(null)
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
      if (editingId === id) {
        setMode('idle')
        setEditingId(null)
      }
      await load()
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyId(null)
    }
  }

  const hasBuildings = (buildings?.length ?? 0) > 0

  return (
    <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">{t('virviCities.ownerHeading')}</h2>
          <p className="mt-1 text-xs text-gray-400">{t('virviCities.ownerSubtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(hasBuildings || mode !== 'idle') && (
            <button
              type="button"
              onClick={() => setShowMap((v) => !v)}
              className="rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800"
            >
              {showMap ? t('virviCities.ownerMapToggleHide') : t('virviCities.ownerMapToggleShow')}
            </button>
          )}
          <button
            type="button"
            onClick={startCreate}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
          >
            {mode === 'create' ? t('common.cancel') : t('virviCities.ownerAddBtn')}
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}

      {/* Interactive 3D Building & Rental Volume Viewer / 2D Top-Down Zoning Map */}
      {showMap && (hasBuildings || mode !== 'idle') && (() => {
        const floorplan2D = (
          <div className="w-full">
            <svg
              viewBox={`0 0 ${MAP_W} ${MAP_H}`}
              role="img"
              aria-label={t('virviCities.ownerMapTitle')}
              className="h-auto w-full max-h-[320px] rounded border border-gray-800/80 bg-[#070b14]"
            >
              {/* Grid lines */}
              {projection.xTicks.map((x) => {
                const px = projection.toX(x)
                const isParcel = x % 16 === 0
                return (
                  <g key={`gx-${x}`}>
                    <line
                      x1={px}
                      y1={20}
                      x2={px}
                      y2={MAP_H - 22}
                      stroke={isParcel ? 'rgba(148,163,184,0.22)' : 'rgba(148,163,184,0.09)'}
                      strokeWidth={isParcel ? 1 : 0.75}
                    />
                    <text
                      x={px}
                      y={MAP_H - 7}
                      textAnchor="middle"
                      fontSize="9"
                      fill="#94a3b8"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      {x}m
                    </text>
                  </g>
                )
              })}
              {projection.zTicks.map((z) => {
                const py = projection.toY(z)
                const isParcel = z % 16 === 0
                return (
                  <g key={`gz-${z}`}>
                    <line
                      x1={24}
                      y1={py}
                      x2={MAP_W - 14}
                      y2={py}
                      stroke={isParcel ? 'rgba(148,163,184,0.22)' : 'rgba(148,163,184,0.09)'}
                      strokeWidth={isParcel ? 1 : 0.75}
                    />
                    <text
                      x={4}
                      y={py + 3}
                      textAnchor="start"
                      fontSize="9"
                      fill="#94a3b8"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      {z}
                    </text>
                  </g>
                )
              })}

              {/* Compass cue */}
              <text x={MAP_W - 18} y={15} textAnchor="end" fontSize="9" fill="#64748b" fontWeight="600">
                N (+Z) ↑ · E (+X) →
              </text>

              {/* Existing buildings */}
              {(buildings ?? []).map((b) => {
                const rect = projection.rectOf(b.area)
                const vis = CITY_ZONE_VISUALS[b.zone]
                const isEditingThis = mode === 'edit' && editingId === b.id
                const w = Math.round((b.area.maxX - b.area.minX) * 10) / 10
                const d = Math.round((b.area.maxZ - b.area.minZ) * 10) / 10
                const yTag = typeof b.area.minY === 'number' && typeof b.area.maxY === 'number' ? ` · y ${b.area.minY}..${b.area.maxY}m` : ''
                return (
                  <g
                    key={b.id}
                    onClick={() => startEdit(b)}
                    className="cursor-pointer"
                    opacity={isEditingThis ? 0.4 : 1}
                  >
                    <title>{`${b.name} (${t(`virviCities.zone.${b.zone}`)}) — x ${b.area.minX}..${b.area.maxX}, z ${b.area.minZ}..${b.area.maxZ}${yTag}`}</title>
                    <rect
                      x={rect.x}
                      y={rect.y}
                      width={rect.width}
                      height={rect.height}
                      rx={3}
                      fill={vis.fill}
                      stroke={vis.stroke}
                      strokeWidth={isEditingThis ? 1.5 : b.status === 'leased' ? 2 : 1.5}
                      strokeDasharray={b.isListed ? undefined : '4 3'}
                    />
                    {rect.width >= 38 && rect.height >= 22 && (
                      <>
                        <text
                          x={rect.x + rect.width / 2}
                          y={rect.y + rect.height / 2 - (rect.height >= 34 ? 3 : -3)}
                          textAnchor="middle"
                          fontSize="10"
                          fontWeight="600"
                          fill="#f8fafc"
                        >
                          {b.name.length > 16 ? `${b.name.slice(0, 15)}…` : b.name}
                        </text>
                        {rect.height >= 34 && (
                          <text
                            x={rect.x + rect.width / 2}
                            y={rect.y + rect.height / 2 + 10}
                            textAnchor="middle"
                            fontSize="9"
                            fill="#cbd5e1"
                          >
                            {`${w}×${d}m`}
                          </text>
                        )}
                      </>
                    )}
                  </g>
                )
              })}

              {/* Live draft preview rectangle */}
              {parsedDraftArea && (() => {
                const rect = projection.rectOf(parsedDraftArea)
                const hasOverlap = overlaps.length > 0
                const vis = CITY_ZONE_VISUALS[draft.zone]
                return (
                  <g pointerEvents="none">
                    <rect
                      x={rect.x}
                      y={rect.y}
                      width={rect.width}
                      height={rect.height}
                      rx={3}
                      fill={hasOverlap ? 'rgba(248, 113, 113, 0.24)' : vis.fill}
                      stroke={hasOverlap ? '#f87171' : '#facc15'}
                      strokeWidth={2.25}
                      strokeDasharray="6 3"
                    />
                    {rect.width >= 42 && rect.height >= 20 && (
                      <text
                        x={rect.x + rect.width / 2}
                        y={rect.y + rect.height / 2 + 3}
                        textAnchor="middle"
                        fontSize="10"
                        fontWeight="700"
                        fill={hasOverlap ? '#fecaca' : '#fef08a'}
                      >
                        {(draft.name.trim() || t(`virviCities.zone.${draft.zone}`)).slice(0, 16)}
                      </text>
                    )}
                  </g>
                )
              })()}
            </svg>
          </div>
        )

        return (
          <div className="rounded-lg border border-gray-800 bg-gray-950/80 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-md border border-gray-800 bg-gray-900 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setViewMode('3d')}
                    className={`rounded px-2.5 py-1 font-medium transition-colors ${
                      viewMode === '3d' ? 'bg-blue-600 text-white' : 'text-gray-300 hover:text-white'
                    }`}
                  >
                    {t('virviCities.ownerView3d')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('2d')}
                    className={`rounded px-2.5 py-1 font-medium transition-colors ${
                      viewMode === '2d' ? 'bg-blue-600 text-white' : 'text-gray-300 hover:text-white'
                    }`}
                  >
                    {t('virviCities.ownerView2d')}
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-gray-300">
                {ZONES.map((z) => (
                  <span key={z} className="inline-flex items-center gap-1">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: CITY_ZONE_VISUALS[z].dot }}
                      aria-hidden="true"
                    />
                    <span>{t(`virviCities.zone.${z}`)}</span>
                  </span>
                ))}
              </div>
            </div>

            {viewMode === '3d' ? (
              <CityZoning3DView
                buildings={buildings ?? []}
                sceneItems={sceneItems}
                editingId={mode === 'edit' ? editingId : null}
                draftArea={parsedDraftArea}
                draftZone={draft.zone}
                draftHasOverlap={overlaps.length > 0}
                onSelectBuilding={startEdit}
                fallback2D={floorplan2D}
              />
            ) : (
              <>
                <p className="text-[11px] text-gray-400">{t('virviCities.ownerMapHint')}</p>
                {floorplan2D}
              </>
            )}

            <p className="text-[11px] text-gray-400">{t('virviCities.ownerHudTip')}</p>
          </div>
        )
      })()}

      {/* Create / Reconfigure Form */}
      {mode !== 'idle' && (
        <form onSubmit={handleSubmit} className="space-y-4 rounded-lg border border-blue-500/30 bg-gray-950/75 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">
              {mode === 'edit' && editingBuilding
                ? t('virviCities.ownerEditHeading', { name: editingBuilding.name })
                : t('virviCities.ownerAddBtn')}
            </h3>
            <button
              type="button"
              onClick={cancelForm}
              className="rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:bg-gray-800"
            >
              {t('common.cancel')}
            </button>
          </div>

          {mode === 'edit' && editingBuilding?.status === 'leased' && (
            <p className="rounded-md border border-amber-500/30 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
              {t('virviCities.ownerLeasedAreaNote')}
            </p>
          )}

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
                value={draft.name}
                onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                className={INPUT}
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label htmlFor="cb-zone" className="block text-xs text-gray-300">
                  {t('virviCities.ownerFieldZone')}
                </label>
                {mode === 'edit' && (
                  <button
                    type="button"
                    onClick={() => applyZoneDefaults(draft.zone)}
                    className="text-[11px] text-blue-300 hover:text-blue-200 underline"
                  >
                    {t('virviCities.ownerApplyZoneDefaults')}
                  </button>
                )}
              </div>
              <select
                id="cb-zone"
                value={draft.zone}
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
              value={draft.description}
              onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
              className={INPUT}
            />
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-gray-300">
                {t('virviCities.ownerBoundsLabel')}
                {parsedDraftArea && (
                  <span className="ml-2 font-mono text-[11px] text-blue-300">
                    {formatAreaDimensions(parsedDraftArea)}
                  </span>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                <span className="mr-1 text-gray-400">{t('virviCities.ownerShiftLabel')}:</span>
                <button
                  type="button"
                  onClick={() => handleShiftDraft(-1, 0)}
                  aria-label={t('virviCities.ownerShiftWest')}
                  title={t('virviCities.ownerShiftWest')}
                  className="rounded border border-gray-700 bg-gray-900 px-2 py-0.5 text-gray-200 hover:bg-gray-800"
                >
                  ← X
                </button>
                <button
                  type="button"
                  onClick={() => handleShiftDraft(1, 0)}
                  aria-label={t('virviCities.ownerShiftEast')}
                  title={t('virviCities.ownerShiftEast')}
                  className="rounded border border-gray-700 bg-gray-900 px-2 py-0.5 text-gray-200 hover:bg-gray-800"
                >
                  X →
                </button>
                <button
                  type="button"
                  onClick={() => handleShiftDraft(0, 1)}
                  aria-label={t('virviCities.ownerShiftNorth')}
                  title={t('virviCities.ownerShiftNorth')}
                  className="rounded border border-gray-700 bg-gray-900 px-2 py-0.5 text-gray-200 hover:bg-gray-800"
                >
                  ↑ Z
                </button>
                <button
                  type="button"
                  onClick={() => handleShiftDraft(0, -1)}
                  aria-label={t('virviCities.ownerShiftSouth')}
                  title={t('virviCities.ownerShiftSouth')}
                  className="rounded border border-gray-700 bg-gray-900 px-2 py-0.5 text-gray-200 hover:bg-gray-800"
                >
                  ↓ Z
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label htmlFor="cb-minx" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMinX')}
                </label>
                <input
                  id="cb-minx"
                  type="number"
                  step="0.5"
                  required
                  value={draft.minX}
                  onChange={(e) => setDraft((prev) => ({ ...prev, minX: e.target.value }))}
                  className={INPUT}
                />
              </div>
              <div>
                <label htmlFor="cb-maxx" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMaxX')}
                </label>
                <input
                  id="cb-maxx"
                  type="number"
                  step="0.5"
                  required
                  value={draft.maxX}
                  onChange={(e) => setDraft((prev) => ({ ...prev, maxX: e.target.value }))}
                  className={INPUT}
                />
              </div>
              <div>
                <label htmlFor="cb-minz" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMinZ')}
                </label>
                <input
                  id="cb-minz"
                  type="number"
                  step="0.5"
                  required
                  value={draft.minZ}
                  onChange={(e) => setDraft((prev) => ({ ...prev, minZ: e.target.value }))}
                  className={INPUT}
                />
              </div>
              <div>
                <label htmlFor="cb-maxz" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMaxZ')}
                </label>
                <input
                  id="cb-maxz"
                  type="number"
                  step="0.5"
                  required
                  value={draft.maxZ}
                  onChange={(e) => setDraft((prev) => ({ ...prev, maxZ: e.target.value }))}
                  className={INPUT}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label htmlFor="cb-miny" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMinY')}
                </label>
                <input
                  id="cb-miny"
                  type="number"
                  step="0.5"
                  placeholder="0"
                  value={draft.minY}
                  onChange={(e) => setDraft((prev) => ({ ...prev, minY: e.target.value }))}
                  className={INPUT}
                />
              </div>
              <div>
                <label htmlFor="cb-maxy" className="mb-1 block text-[11px] text-gray-400">
                  {t('virviCities.ownerMaxY')}
                </label>
                <input
                  id="cb-maxy"
                  type="number"
                  step="0.5"
                  placeholder="∞"
                  value={draft.maxY}
                  onChange={(e) => setDraft((prev) => ({ ...prev, maxY: e.target.value }))}
                  className={INPUT}
                />
              </div>
              <div className="col-span-2 flex items-end pb-1">
                <p className="text-[11px] text-gray-400">{t('virviCities.ownerHeightHint')}</p>
              </div>
            </div>

            {!parsedDraftArea && (
              <p className="text-xs text-red-300">{t('virviCities.ownerInvalidBounds3d')}</p>
            )}
            {overlaps.length > 0 && (
              <p className="text-xs text-amber-300">
                {t('virviCities.ownerOverlapWarn', { names: overlaps.map((o) => o.name).join(', ') })}
              </p>
            )}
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
                value={draft.priceDollars}
                onChange={(e) => setDraft((prev) => ({ ...prev, priceDollars: e.target.value }))}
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
                value={draft.leaseTermDays}
                onChange={(e) => setDraft((prev) => ({ ...prev, leaseTermDays: e.target.value }))}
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
                value={draft.maxItems}
                onChange={(e) => setDraft((prev) => ({ ...prev, maxItems: e.target.value }))}
                className={INPUT}
              />
            </div>
          </div>

          {mode === 'edit' && editingBuilding?.status !== 'leased' && (
            <div className="max-w-xs">
              <label htmlFor="cb-status" className="mb-1 block text-xs text-gray-300">
                {t('virviCities.ownerFieldStatus')}
              </label>
              <select
                id="cb-status"
                value={draft.status}
                onChange={(e) => setDraft((prev) => ({ ...prev, status: e.target.value as 'available' | 'maintenance' }))}
                className={INPUT}
              >
                <option value="available">{t('virviCities.statusAvailable')}</option>
                <option value="maintenance">{t('virviCities.statusMaintenance')}</option>
              </select>
            </div>
          )}

          <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-gray-300">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={draft.allowAudio}
                onChange={(e) => setDraft((prev) => ({ ...prev, allowAudio: e.target.checked }))}
                className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
              />
              <span>{t('virviCities.ownerFieldAllowAudio')}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={draft.allowVideo}
                onChange={(e) => setDraft((prev) => ({ ...prev, allowVideo: e.target.checked }))}
                className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
              />
              <span>{t('virviCities.ownerFieldAllowVideo')}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={draft.allowModels}
                onChange={(e) => setDraft((prev) => ({ ...prev, allowModels: e.target.checked }))}
                className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
              />
              <span>{t('virviCities.ownerFieldAllowModels')}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={draft.allowImages}
                onChange={(e) => setDraft((prev) => ({ ...prev, allowImages: e.target.checked }))}
                className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
              />
              <span>{t('virviCities.ownerFieldAllowImages')}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={draft.isListed}
                onChange={(e) => setDraft((prev) => ({ ...prev, isListed: e.target.checked }))}
                className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
              />
              <span>{t('virviCities.ownerFieldListed')}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={submitting || !parsedDraftArea}
              className="rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
            >
              {submitting
                ? t('common.saving')
                : mode === 'edit'
                  ? t('virviCities.ownerSaveChanges')
                  : t('virviCities.ownerCreateSubmit')}
            </button>
            <button
              type="button"
              onClick={cancelForm}
              className="rounded-md border border-gray-700 px-3 py-2 text-xs text-gray-300 hover:bg-gray-800"
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}

      {buildings === null ? (
        <Skeleton rows={1} className="h-14" />
      ) : buildings.length === 0 ? (
        <p className="text-xs text-gray-400">{t('virviCities.ownerEmpty')}</p>
      ) : (
        <ul className="divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
          {buildings.map((b) => {
            const isEditing = mode === 'edit' && editingId === b.id
            return (
              <li
                key={b.id}
                className={`flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-sm ${
                  isEditing ? 'bg-blue-950/25' : ''
                }`}
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: CITY_ZONE_VISUALS[b.zone].dot }}
                      aria-hidden="true"
                    />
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
                    x {b.area.minX}..{b.area.maxX}
                    {typeof b.area.minY === 'number' && typeof b.area.maxY === 'number'
                      ? `, y ${b.area.minY}..${b.area.maxY}`
                      : ''}
                    , z {b.area.minZ}..{b.area.maxZ} ({formatAreaDimensions(b.area)}) ·{' '}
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
                    onClick={() => startEdit(b)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                      isEditing
                        ? 'border-blue-500 bg-blue-600/20 text-blue-200'
                        : 'border-gray-700 text-gray-200 hover:bg-gray-800'
                    }`}
                  >
                    {isEditing ? t('common.cancel') : t('virviCities.ownerEditBtn')}
                  </button>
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
            )
          })}
        </ul>
      )}
    </section>
  )
}
