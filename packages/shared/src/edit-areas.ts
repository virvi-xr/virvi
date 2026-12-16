/**
 * Area-limited editing (LIV-32, "tenants"): an editor wallet role or Virvi City building can be limited to a box
 * of the scene in metres (scene coordinates, as copy positions are stored). Horizontal bounds (minX..maxX, minZ..maxZ)
 * are always required; vertical bounds (minY..maxY) are optional (omitted = unlimited height). The server enforces
 * it; the dashboard and the HUDs use the same checks to explain a refusal. No URL or enum: the Decentraland runtime
 * and the Hyperfy bundle can import this.
 */

export interface EditArea {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  minY?: number
  maxY?: number
}

/** Generous bound on any coordinate, in metres: far past any Decentraland or Hyperfy scene. */
export const EDIT_AREA_LIMIT = 100_000

export type EditAreaCheck = { ok: true; value: EditArea } | { ok: false; error: string }

const coord = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= EDIT_AREA_LIMIT ? Math.round(v * 100) / 100 : null

/** An area as sent, checked and rounded to the centimetre. Optional minY/maxY bound vertical height. */
export function checkEditArea(raw: unknown): EditAreaCheck {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'An area needs minX, maxX, minZ and maxZ in metres.' }
  const r = raw as Record<string, unknown>
  const [minX, maxX, minZ, maxZ] = [coord(r.minX), coord(r.maxX), coord(r.minZ), coord(r.maxZ)]
  if (minX === null || maxX === null || minZ === null || maxZ === null) return { ok: false, error: 'An area needs minX, maxX, minZ and maxZ in metres.' }
  if (minX >= maxX || minZ >= maxZ) return { ok: false, error: 'Each minimum must be smaller than its maximum.' }

  const hasMinY = r.minY !== undefined && r.minY !== null && r.minY !== ''
  const hasMaxY = r.maxY !== undefined && r.maxY !== null && r.maxY !== ''
  if (!hasMinY && !hasMaxY) {
    return { ok: true, value: { minX, maxX, minZ, maxZ } }
  }
  const minY = hasMinY ? coord(r.minY) : 0
  const maxY = hasMaxY ? coord(r.maxY) : null
  if (minY === null || maxY === null) {
    return { ok: false, error: 'Height bounds need valid minY and maxY values in metres.' }
  }
  if (minY >= maxY) {
    return { ok: false, error: 'Each minimum must be smaller than its maximum.' }
  }
  return { ok: true, value: { minX, maxX, minZ, maxZ, minY, maxY } }
}

/** Whether a position (x, y, z) is inside the area, edges included. Height is checked when minY/maxY are set. */
export function insideEditArea(area: EditArea, p: { x?: unknown; y?: unknown; z?: unknown } | null | undefined): boolean {
  if (!p || typeof p.x !== 'number' || typeof p.z !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return false
  if (p.x < area.minX || p.x > area.maxX || p.z < area.minZ || p.z > area.maxZ) return false
  if (typeof area.minY === 'number' && typeof area.maxY === 'number') {
    const y = typeof p.y === 'number' && Number.isFinite(p.y) ? p.y : 0
    if (y < area.minY || y > area.maxY) return false
  }
  return true
}

/** Inside any of the areas (one person can hold an area through two wallets). */
export function insideEditAreas(areas: readonly EditArea[], p: { x?: unknown; y?: unknown; z?: unknown } | null | undefined): boolean {
  return areas.some((a) => insideEditArea(a, p))
}

const m = (n: number) => String(n)

/** "x 0 to 16, z -8 to 8" (or "x 0 to 16, y 0 to 8, z -8 to 8" when vertical bounds are set). */
export function describeEditArea(a: EditArea): string {
  if (typeof a.minY === 'number' && typeof a.maxY === 'number') {
    return `x ${m(a.minX)} to ${m(a.maxX)}, y ${m(a.minY)} to ${m(a.maxY)}, z ${m(a.minZ)} to ${m(a.maxZ)}`
  }
  return `x ${m(a.minX)} to ${m(a.maxX)}, z ${m(a.minZ)} to ${m(a.maxZ)}`
}

/** Why a tenant's edit was refused. */
export function outsideAreaMessage(areas: readonly EditArea[]): string {
  return areas.length === 1
    ? `You can only edit inside your area: ${describeEditArea(areas[0])}.`
    : `You can only edit inside your areas: ${areas.map(describeEditArea).join('; ')}.`
}

export const OUTSIDE_AREA = 'outside_area'
