/**
 * Shared contract, validation, and seam-safe vertex index mapping for
 * Design Studio hybrid editor selections (LIV-179 Phase 1).
 *
 * When a Blender mesh is exported to glTF/GLB for the browser, vertices along
 * UV seams and hard normals are duplicated. The worker stamps each exported
 * vertex with `_BLENDER_VERTEX_INDEX` so browser picks map cleanly back to
 * `mesh.vertices[i].index` inside the `.blend`.
 */

export const STUDIO_BLENDER_VERTEX_INDEX_ATTR = '_BLENDER_VERTEX_INDEX' as const;
export const STUDIO_SELECTION_MAX_INDICES = 50_000;
export const STUDIO_SELECTION_MAX_VERTEX_INDEX = 10_000_000;
export const STUDIO_SELECTION_MAX_COORD = 1_000;

export const STUDIO_SELECTION_OBJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/;
export const STUDIO_SELECTION_CATEGORY_RE = /^[a-z_]{1,32}$/;

export const STUDIO_SELECTION_WEARABLE_CATEGORIES = [
  'eyebrows',
  'eyes',
  'facial_hair',
  'hair',
  'mouth',
  'upper_body',
  'lower_body',
  'feet',
  'earring',
  'eyewear',
  'hat',
  'helmet',
  'mask',
  'tiara',
  'top_head',
  'hands_wear',
  'skin',
] as const;

export type StudioSelectionWearableCategory = (typeof STUDIO_SELECTION_WEARABLE_CATEGORIES)[number];
export type StudioSelectionBodyShape = 'male' | 'female';
export type StudioVec3 = [number, number, number];

export interface StudioSelectionBounds {
  min: StudioVec3;
  max: StudioVec3;
}

export interface StudioVertexSelection {
  category: StudioSelectionWearableCategory;
  bodyShape: StudioSelectionBodyShape;
  revision?: number;
  object: string;
  blenderIndices: number[];
  bounds?: StudioSelectionBounds;
  centroid?: StudioVec3;
  normal?: StudioVec3;
}

export type StudioSelectionValidationResult =
  | { ok: true; value: StudioVertexSelection }
  | { ok: false; error: string };

const WEARABLE_CATEGORY_SET: ReadonlySet<string> = new Set(STUDIO_SELECTION_WEARABLE_CATEGORIES);

function parseVec3(raw: unknown, field: string, maxAbs = STUDIO_SELECTION_MAX_COORD): StudioVec3 | string {
  if (!Array.isArray(raw) || raw.length !== 3) {
    return `${field} must be a 3-number vector`;
  }
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const v = raw[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > maxAbs) {
      return `${field}[${i}] must be a finite number within [-${maxAbs}, ${maxAbs}]`;
    }
    out.push(Math.round(v * 1e6) / 1e6);
  }
  return [out[0], out[1], out[2]];
}

/**
 * Validates and normalizes a browser-submitted vertex selection payload.
 * Deduplicates and sorts `blenderIndices` ascending, and normalizes `normal` to unit length.
 */
export function validateStudioSelection(raw: unknown): StudioSelectionValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'selection must be an object' };
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.category !== 'string' || !STUDIO_SELECTION_CATEGORY_RE.test(obj.category) || !WEARABLE_CATEGORY_SET.has(obj.category)) {
    return { ok: false, error: 'selection.category must be a wearable category' };
  }

  if (obj.bodyShape !== 'male' && obj.bodyShape !== 'female') {
    return { ok: false, error: 'selection.bodyShape must be male or female' };
  }

  let revision: number | undefined;
  if (obj.revision !== undefined && obj.revision !== null) {
    if (typeof obj.revision !== 'number' || !Number.isInteger(obj.revision) || obj.revision < 1 || obj.revision > 100_000) {
      return { ok: false, error: 'selection.revision must be a positive integer' };
    }
    revision = obj.revision;
  }

  if (typeof obj.object !== 'string' || !STUDIO_SELECTION_OBJECT_RE.test(obj.object)) {
    return { ok: false, error: 'selection.object must be a valid mesh object name (1-80 safe characters)' };
  }

  if (!Array.isArray(obj.blenderIndices) || obj.blenderIndices.length === 0) {
    return { ok: false, error: 'selection.blenderIndices must be a non-empty array of vertex indices' };
  }
  if (obj.blenderIndices.length > STUDIO_SELECTION_MAX_INDICES) {
    return { ok: false, error: `selection.blenderIndices must contain at most ${STUDIO_SELECTION_MAX_INDICES} vertices` };
  }

  const seen = new Set<number>();
  for (let i = 0; i < obj.blenderIndices.length; i++) {
    const idx = obj.blenderIndices[i];
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx > STUDIO_SELECTION_MAX_VERTEX_INDEX) {
      return { ok: false, error: 'selection.blenderIndices must contain non-negative integer indices' };
    }
    seen.add(idx);
  }
  const blenderIndices = Array.from(seen).sort((a, b) => a - b);

  let bounds: StudioSelectionBounds | undefined;
  if (obj.bounds !== undefined && obj.bounds !== null) {
    if (typeof obj.bounds !== 'object' || Array.isArray(obj.bounds)) {
      return { ok: false, error: 'selection.bounds must be an object with min and max' };
    }
    const b = obj.bounds as Record<string, unknown>;
    const min = parseVec3(b.min, 'selection.bounds.min');
    if (typeof min === 'string') return { ok: false, error: min };
    const max = parseVec3(b.max, 'selection.bounds.max');
    if (typeof max === 'string') return { ok: false, error: max };
    for (let i = 0; i < 3; i++) {
      if (min[i] > max[i]) {
        return { ok: false, error: `selection.bounds.min[${i}] must be <= max[${i}]` };
      }
    }
    bounds = { min, max };
  }

  let centroid: StudioVec3 | undefined;
  if (obj.centroid !== undefined && obj.centroid !== null) {
    const parsed = parseVec3(obj.centroid, 'selection.centroid');
    if (typeof parsed === 'string') return { ok: false, error: parsed };
    centroid = parsed;
  }

  let normal: StudioVec3 | undefined;
  if (obj.normal !== undefined && obj.normal !== null) {
    const parsed = parseVec3(obj.normal, 'selection.normal', 10);
    if (typeof parsed === 'string') return { ok: false, error: parsed };
    const len = Math.hypot(parsed[0], parsed[1], parsed[2]);
    if (len < 1e-6) {
      return { ok: false, error: 'selection.normal must be non-zero' };
    }
    normal = [
      Math.round((parsed[0] / len) * 1e6) / 1e6,
      Math.round((parsed[1] / len) * 1e6) / 1e6,
      Math.round((parsed[2] / len) * 1e6) / 1e6,
    ];
  }

  const value: StudioVertexSelection = {
    category: obj.category as StudioSelectionWearableCategory,
    bodyShape: obj.bodyShape,
    object: obj.object,
    blenderIndices,
    ...(revision !== undefined ? { revision } : {}),
    ...(bounds ? { bounds } : {}),
    ...(centroid ? { centroid } : {}),
    ...(normal ? { normal } : {}),
  };

  return { ok: true, value };
}

/**
 * Maps browser-side glTF vertex indices (which may include split vertices along
 * UV seams or hard normals) back to sorted, unique Blender `mesh.vertices` indices
 * using the exported `_BLENDER_VERTEX_INDEX` per-vertex attribute.
 */
export function mapBrowserVerticesToBlender(
  selectedBrowserVertices: Iterable<number>,
  blenderIndexAttr: ArrayLike<number>,
): number[] {
  const unique = new Set<number>();
  const len = blenderIndexAttr.length;
  for (const browserIdx of selectedBrowserVertices) {
    if (!Number.isInteger(browserIdx) || browserIdx < 0 || browserIdx >= len) continue;
    const raw = blenderIndexAttr[browserIdx];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const blenderIdx = Math.round(raw);
    if (blenderIdx >= 0 && blenderIdx <= STUDIO_SELECTION_MAX_VERTEX_INDEX) {
      unique.add(blenderIdx);
    }
  }
  return Array.from(unique).sort((a, b) => a - b);
}

/**
 * Inverse mapping: given Blender vertex indices, returns every browser vertex
 * index (including all UV-seam and split-normal duplicates) that maps to them.
 */
export function expandBlenderVerticesToBrowser(
  blenderIndices: Iterable<number>,
  blenderIndexAttr: ArrayLike<number>,
): number[] {
  const wanted = new Set<number>();
  for (const idx of blenderIndices) {
    if (Number.isInteger(idx) && idx >= 0) wanted.add(idx);
  }
  if (wanted.size === 0) return [];
  const out: number[] = [];
  for (let i = 0; i < blenderIndexAttr.length; i++) {
    const raw = blenderIndexAttr[i];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    if (wanted.has(Math.round(raw))) out.push(i);
  }
  return out;
}

/**
 * Computes bounding box, centroid, and optional average unit normal for a browser
 * vertex selection. When `blenderIndexAttr` is supplied, seam-split vertices
 * sharing a Blender vertex index are deduplicated for position/centroid so seam
 * corners are not double-weighted.
 */
export function computeSelectionGeometry(
  positions: ArrayLike<number>,
  selectedBrowserVertices: Iterable<number>,
  options?: {
    normals?: ArrayLike<number>;
    blenderIndexAttr?: ArrayLike<number>;
  },
): { bounds: StudioSelectionBounds; centroid: StudioVec3; normal?: StudioVec3 } | null {
  const vertexCount = Math.floor(positions.length / 3);
  if (vertexCount <= 0) return null;

  const normals = options?.normals;
  const blenderAttr = options?.blenderIndexAttr;
  const seenPosKeys = new Set<number>();
  const seenBrowser = new Set<number>();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let sumX = 0, sumY = 0, sumZ = 0, posCount = 0;
  let nX = 0, nY = 0, nZ = 0;

  for (const vIdx of selectedBrowserVertices) {
    if (!Number.isInteger(vIdx) || vIdx < 0 || vIdx >= vertexCount) continue;
    if (seenBrowser.has(vIdx)) continue;
    seenBrowser.add(vIdx);

    const pBase = vIdx * 3;
    const x = positions[pBase];
    const y = positions[pBase + 1];
    const z = positions[pBase + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    // Average normals across all selected browser corners (smooths hard-edge splits cleanly)
    if (normals && pBase + 2 < normals.length) {
      const nx = normals[pBase];
      const ny = normals[pBase + 1];
      const nz = normals[pBase + 2];
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        nX += nx;
        nY += ny;
        nZ += nz;
      }
    }

    const posKey = blenderAttr && vIdx < blenderAttr.length && Number.isFinite(blenderAttr[vIdx])
      ? Math.round(blenderAttr[vIdx])
      : vIdx;
    if (seenPosKeys.has(posKey)) continue;
    seenPosKeys.add(posKey);

    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    sumX += x;
    sumY += y;
    sumZ += z;
    posCount += 1;
  }

  if (posCount === 0) return null;

  const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const bounds: StudioSelectionBounds = {
    min: [round6(minX), round6(minY), round6(minZ)],
    max: [round6(maxX), round6(maxY), round6(maxZ)],
  };
  const centroid: StudioVec3 = [
    round6(sumX / posCount),
    round6(sumY / posCount),
    round6(sumZ / posCount),
  ];

  const nLen = Math.hypot(nX, nY, nZ);
  const normal: StudioVec3 | undefined = nLen > 1e-6
    ? [round6(nX / nLen), round6(nY / nLen), round6(nZ / nLen)]
    : undefined;

  return { bounds, centroid, ...(normal ? { normal } : {}) };
}
