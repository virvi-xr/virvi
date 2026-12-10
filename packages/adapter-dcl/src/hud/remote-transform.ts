/**
 * Remote HUD numeric transform helpers (LIV-192):
 * Produces the exact same `{ position?, rotation?, scale? }` payloads that scene-mode
 * `updateInstance` sends to `PATCH /api/instances/:id`, while keeping scale >= 0.01 and
 * rounding cleanly to avoid floating-point drift in UI labels.
 */

export interface Vec3 {
  x: number
  y: number
  z: number
}

export interface RemoteInstanceTransform {
  id: string
  position: Vec3
  rotation: Vec3
  scale: Vec3
}

export type TransformField = 'position' | 'rotation' | 'scale'
export type TransformAxis = 'x' | 'y' | 'z'

export const REMOTE_NUDGE_STEPS: Record<TransformField, number> = {
  position: 0.5,
  rotation: 15,
  scale: 0.1,
}

export const MIN_REMOTE_SCALE = 0.01
export const MAX_REMOTE_COORD = 1e5

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function clampFieldValue(field: TransformField, value: number): number {
  if (!Number.isFinite(value)) return field === 'scale' ? 1 : 0
  if (field === 'scale') {
    return round3(Math.max(MIN_REMOTE_SCALE, Math.min(MAX_REMOTE_COORD, value)))
  }
  if (field === 'rotation') {
    const wrapped = ((value % 360) + 360) % 360
    return round3(wrapped === 360 ? 0 : wrapped)
  }
  return round3(Math.max(-MAX_REMOTE_COORD, Math.min(MAX_REMOTE_COORD, value)))
}

/** Nudge one axis of an instance's position, rotation (degrees), or scale and return the update payload. */
export function nudgeInstanceTransform(
  current: Pick<RemoteInstanceTransform, 'position' | 'rotation' | 'scale'>,
  field: TransformField,
  axis: TransformAxis,
  delta: number,
): Partial<Record<TransformField, Vec3>> {
  const base = current[field]
  const next: Vec3 = {
    x: base.x,
    y: base.y,
    z: base.z,
    [axis]: clampFieldValue(field, base[axis] + delta),
  }
  return { [field]: next }
}

/** Parse a typed numeric axis input and return a validated update payload, or null if invalid. */
export function applyInstanceTransformInput(
  current: Pick<RemoteInstanceTransform, 'position' | 'rotation' | 'scale'>,
  field: TransformField,
  axis: TransformAxis,
  rawValue: string,
): Partial<Record<TransformField, Vec3>> | null {
  const parsed = Number(rawValue.trim())
  if (!rawValue.trim() || !Number.isFinite(parsed)) return null
  const base = current[field]
  const next: Vec3 = {
    x: base.x,
    y: base.y,
    z: base.z,
    [axis]: clampFieldValue(field, parsed),
  }
  return { [field]: next }
}

/** Compact display format for a transform axis value in the HUD. */
export function formatAxisValue(n: number): string {
  const r = round3(Number.isFinite(n) ? n : 0)
  return Object.is(r, -0) ? '0' : String(r)
}
