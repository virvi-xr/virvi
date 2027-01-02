'use client'
import { useId, useState } from 'react'
import { DCL_PARCEL_M, parseParcel } from '@virvixr/shared'
import type { DclDestination, DclLiveStatus } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'

type Plot = Pick<DclDestination, 'base' | 'parcels'>
type Point = { x: number; z: number }

export function editableSpawn(
  dest: Pick<DclDestination, 'kind' | 'ownerUserId' | 'adopted' | 'pendingImportId' | 'lastEntityId' | 'spawn'>,
  live: Pick<DclLiveStatus, 'codeSource' | 'matchesRecordedEntity' | 'plotOutOfDate' | 'managedSpawn'> | null | undefined,
  userId: string | undefined,
  fullAccess: boolean,
) {
  if (!fullAccess || !userId || userId !== dest.ownerUserId || dest.kind === 'parcels' ||
      dest.adopted || dest.pendingImportId || !dest.lastEntityId || live?.codeSource !== 'virvi_runtime' ||
      !live.matchesRecordedEntity || live.plotOutOfDate || !live.managedSpawn) return null
  const staged = dest.spawn?.editedFor === dest.lastEntityId
  return { live: live.managedSpawn, current: staged && dest.spawn ? dest.spawn : live.managedSpawn, staged }
}

/** Coordinates are relative to the base parcel. A plot can have holes or extend west or south of its base. */
export function parseSpawn(plot: Plot, rawX: string, rawZ: string): Point | null {
  const base = parseParcel(plot.base)
  const x = Number(rawX)
  const z = Number(rawZ)
  if (!base || !rawX.trim() || !rawZ.trim() || !Number.isFinite(x) || !Number.isFinite(z)) return null
  const parcel = `${base.x + Math.floor(x / DCL_PARCEL_M)},${base.y + Math.floor(z / DCL_PARCEL_M)}`
  return plot.parcels.includes(parcel) ? { x, z } : null
}

export function spawnErrorKey(code: string | null) {
  switch (code) {
    case 'invalid_spawn':
    case 'spawn_out_of_bounds': return 'worldSpawn.invalid'
    case 'deploy_in_progress': return 'worldSpawn.busy'
    case 'no_live_scene':
    case 'destination_changed':
    case 'needs_review': return 'worldSpawn.changed'
    case 'unsupported_spawn':
    case 'adopted_scene':
    case 'not_a_world': return 'worldSpawn.unsupported'
    case 'not_world_owner': return 'worldSpawn.owner'
    default: return 'worldSpawn.failed'
  }
}

export function SpawnPointPanel({ plot, current, live, disabled, saving, onSave }: {
  plot: Plot
  current: Point
  live: Point
  disabled: boolean
  saving: boolean
  onSave: (point: Point) => void
}) {
  const { t } = useI18n()
  const description = useId()
  const [x, setX] = useState(String(current.x))
  const [z, setZ] = useState(String(current.z))
  const point = parseSpawn(plot, x, z)
  const changed = point && (point.x !== current.x || point.z !== current.z)
  const input = 'block w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white focus:border-blue-400'

  return (
    <form
      aria-label={t('worldSpawn.title')}
      className="space-y-3 rounded-md border border-gray-700 bg-gray-950/40 p-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (point && changed && !disabled) onSave(point)
      }}
    >
      <p id={description} className="text-sm text-gray-300">{t('worldSpawn.explain')}</p>
      <p className="text-xs text-gray-400">{t('worldSpawn.live', { x: live.x, z: live.z })}</p>
      <fieldset disabled={disabled} className="flex flex-wrap items-end gap-3 disabled:opacity-60">
        <label className="w-32 space-y-1 text-xs text-gray-300">
          <span>{t('worldSpawn.x')}</span>
          <input type="number" step="any" required value={x} onChange={(e) => setX(e.target.value)}
            aria-describedby={description} aria-invalid={!point} className={input} />
        </label>
        <label className="w-32 space-y-1 text-xs text-gray-300">
          <span>{t('worldSpawn.z')}</span>
          <input type="number" step="any" required value={z} onChange={(e) => setZ(e.target.value)}
            aria-describedby={description} aria-invalid={!point} className={input} />
        </label>
        <button type="submit" disabled={!changed} className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
          {saving ? t('worldSpawn.saving') : t('worldSpawn.save')}
        </button>
      </fieldset>
      {!point && <p role="alert" className="text-sm text-red-300">{t('worldSpawn.invalid')}</p>}
    </form>
  )
}
