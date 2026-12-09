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

// ── Phase 2: Manual vertex edits (move / rotate / scale, soft falloff, mirror symmetry) ──

export const STUDIO_VERTEX_EDIT_MAX_DELTAS = 50_000;
export const STUDIO_VERTEX_EDIT_MAX_DELTA_METERS = 5.0;

export type StudioTransformMode = 'translate' | 'rotate' | 'scale';

export interface StudioVertexDelta {
  index: number;
  delta: StudioVec3;
}

export interface StudioVertexEdit {
  category: StudioSelectionWearableCategory;
  bodyShape: StudioSelectionBodyShape;
  revision?: number;
  object: string;
  mirrorX?: boolean;
  deltas: StudioVertexDelta[];
}

export type StudioVertexEditValidationResult =
  | { ok: true; value: StudioVertexEdit }
  | { ok: false; error: string };

/**
 * Validates and normalizes a manual vertex edit payload (LIV-179 Phase 2).
 * Rejects duplicate indices, out-of-range coordinates, or empty/zero-only edits.
 */
export function validateStudioVertexEdit(raw: unknown): StudioVertexEditValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'vertex edit must be an object' };
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.category !== 'string' || !STUDIO_SELECTION_CATEGORY_RE.test(obj.category) || !WEARABLE_CATEGORY_SET.has(obj.category)) {
    return { ok: false, error: 'category must be a wearable category' };
  }
  if (obj.bodyShape !== 'male' && obj.bodyShape !== 'female') {
    return { ok: false, error: 'bodyShape must be male or female' };
  }
  let revision: number | undefined;
  if (obj.revision !== undefined && obj.revision !== null) {
    if (typeof obj.revision !== 'number' || !Number.isInteger(obj.revision) || obj.revision < 1 || obj.revision > 100_000) {
      return { ok: false, error: 'revision must be a positive integer' };
    }
    revision = obj.revision;
  }
  if (typeof obj.object !== 'string' || !STUDIO_SELECTION_OBJECT_RE.test(obj.object)) {
    return { ok: false, error: 'object must be a valid mesh object name (1-80 safe characters)' };
  }
  let mirrorX: boolean | undefined;
  if (obj.mirrorX !== undefined && obj.mirrorX !== null) {
    if (typeof obj.mirrorX !== 'boolean') {
      return { ok: false, error: 'mirrorX must be a boolean' };
    }
    mirrorX = obj.mirrorX;
  }
  if (!Array.isArray(obj.deltas) || obj.deltas.length === 0) {
    return { ok: false, error: 'deltas must be a non-empty array' };
  }
  if (obj.deltas.length > STUDIO_VERTEX_EDIT_MAX_DELTAS) {
    return { ok: false, error: `deltas must contain at most ${STUDIO_VERTEX_EDIT_MAX_DELTAS} vertex changes` };
  }

  const seen = new Set<number>();
  const cleaned: StudioVertexDelta[] = [];
  for (let i = 0; i < obj.deltas.length; i++) {
    const entry = obj.deltas[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `deltas[${i}] must be an object` };
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.index !== 'number' || !Number.isInteger(rec.index) || rec.index < 0 || rec.index > STUDIO_SELECTION_MAX_VERTEX_INDEX) {
      return { ok: false, error: `deltas[${i}].index must be a non-negative integer` };
    }
    if (seen.has(rec.index)) {
      return { ok: false, error: `duplicate vertex index ${rec.index} in deltas` };
    }
    seen.add(rec.index);

    const delta = parseVec3(rec.delta, `deltas[${i}].delta`, STUDIO_VERTEX_EDIT_MAX_DELTA_METERS);
    if (typeof delta === 'string') return { ok: false, error: delta };
    if (Math.hypot(delta[0], delta[1], delta[2]) >= 1e-6) {
      cleaned.push({ index: rec.index, delta });
    }
  }

  if (cleaned.length === 0) {
    return { ok: false, error: 'deltas must move at least one vertex' };
  }

  cleaned.sort((a, b) => a.index - b.index);
  return {
    ok: true,
    value: {
      category: obj.category as StudioSelectionWearableCategory,
      bodyShape: obj.bodyShape,
      object: obj.object,
      deltas: cleaned,
      ...(revision !== undefined ? { revision } : {}),
      ...(mirrorX !== undefined ? { mirrorX } : {}),
    },
  };
}

/** Smooth cosine proportional-editing falloff weight in [0, 1]. */
export function smoothFalloffWeight(distance: number, radius: number): number {
  if (!(radius > 0)) return distance <= 0 ? 1 : 0;
  if (distance <= 0) return 1;
  if (distance >= radius) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * distance) / radius));
}

function rotateVec3EulerXYZ(v: StudioVec3, euler: StudioVec3): StudioVec3 {
  const [rx, ry, rz] = euler;
  // Rotate around X
  let y1 = v[1] * Math.cos(rx) - v[2] * Math.sin(rx);
  let z1 = v[1] * Math.sin(rx) + v[2] * Math.cos(rx);
  let x1 = v[0];
  // Rotate around Y
  const x2 = x1 * Math.cos(ry) + z1 * Math.sin(ry);
  const z2 = -x1 * Math.sin(ry) + z1 * Math.cos(ry);
  const y2 = y1;
  // Rotate around Z
  const x3 = x2 * Math.cos(rz) - y2 * Math.sin(rz);
  const y3 = x2 * Math.sin(rz) + y2 * Math.cos(rz);
  return [x3, y3, z2];
}

/**
 * Computes per-Blender-vertex displacement deltas for a translate/rotate/scale gizmo
 * transform with optional smooth proportional falloff and X-axis mirror symmetry.
 */
export function computeSoftTransformDeltas(params: {
  positions: ArrayLike<number>;
  blenderIndexAttr: ArrayLike<number>;
  selectedBlenderIndices: ReadonlySet<number>;
  pivot: StudioVec3;
  mode: StudioTransformMode;
  translation?: StudioVec3;
  rotationEuler?: StudioVec3;
  scale?: StudioVec3;
  falloffRadius?: number;
  mirrorX?: boolean;
  mirrorTolerance?: number;
}): StudioVertexDelta[] {
  const {
    positions,
    blenderIndexAttr,
    selectedBlenderIndices,
    pivot,
    mode,
    translation = [0, 0, 0],
    rotationEuler = [0, 0, 0],
    scale = [1, 1, 1],
    falloffRadius = 0,
    mirrorX = false,
    mirrorTolerance = 0.015,
  } = params;

  if (selectedBlenderIndices.size === 0) return [];
  const count = Math.min(Math.floor(positions.length / 3), blenderIndexAttr.length);
  if (count <= 0) return [];

  // Deduplicate to one canonical position per Blender vertex index
  const uniqueVerts = new Map<number, StudioVec3>();
  for (let i = 0; i < count; i++) {
    const raw = blenderIndexAttr[i];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const bIdx = Math.round(raw);
    if (bIdx < 0 || uniqueVerts.has(bIdx)) continue;
    uniqueVerts.set(bIdx, [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]);
  }

  const selectedCoords: StudioVec3[] = [];
  for (const idx of selectedBlenderIndices) {
    const pos = uniqueVerts.get(idx);
    if (pos) selectedCoords.push(pos);
  }
  if (selectedCoords.length === 0) return [];

  const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const deltaFor = (pos: StudioVec3, weight: number): StudioVec3 => {
    const rel: StudioVec3 = [pos[0] - pivot[0], pos[1] - pivot[1], pos[2] - pivot[2]];
    let targetRel: StudioVec3 = rel;
    if (mode === 'translate') {
      targetRel = [rel[0] + translation[0], rel[1] + translation[1], rel[2] + translation[2]];
    } else if (mode === 'rotate') {
      targetRel = rotateVec3EulerXYZ(rel, rotationEuler);
    } else if (mode === 'scale') {
      targetRel = [rel[0] * scale[0], rel[1] * scale[1], rel[2] * scale[2]];
    }
    return [
      round6((targetRel[0] - rel[0]) * weight),
      round6((targetRel[1] - rel[1]) * weight),
      round6((targetRel[2] - rel[2]) * weight),
    ];
  };

  const outMap = new Map<number, StudioVec3>();
  const rSq = falloffRadius > 0 ? falloffRadius * falloffRadius : 0;

  for (const [bIdx, pos] of uniqueVerts) {
    let weight = 0;
    if (selectedBlenderIndices.has(bIdx)) {
      weight = 1;
    } else if (falloffRadius > 0) {
      let minDistSq = rSq;
      for (let j = 0; j < selectedCoords.length; j++) {
        const sc = selectedCoords[j];
        const dx = pos[0] - sc[0];
        const dy = pos[1] - sc[1];
        const dz = pos[2] - sc[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < minDistSq) minDistSq = d2;
      }
      if (minDistSq < rSq) {
        weight = smoothFalloffWeight(Math.sqrt(minDistSq), falloffRadius);
      }
    }
    if (weight <= 0) continue;
    const d = deltaFor(pos, weight);
    if (Math.hypot(d[0], d[1], d[2]) >= 1e-6) {
      outMap.set(bIdx, d);
    }
  }

  // Optional X-axis mirror symmetry: mirror deltas onto opposing (-x, y, z) vertices not already directly edited
  if (mirrorX && outMap.size > 0) {
    const tolSq = mirrorTolerance * mirrorTolerance;
    const directEntries = Array.from(outMap.entries());
    for (const [srcIdx, srcDelta] of directEntries) {
      const srcPos = uniqueVerts.get(srcIdx);
      if (!srcPos) continue;
      // Skip centerline vertices sitting on X = 0
      if (Math.abs(srcPos[0]) < mirrorTolerance * 0.5) continue;
      const targetX = -srcPos[0];
      const targetY = srcPos[1];
      const targetZ = srcPos[2];
      let bestIdx = -1;
      let bestDistSq = tolSq;
      for (const [candIdx, candPos] of uniqueVerts) {
        if (candIdx === srcIdx || outMap.has(candIdx)) continue;
        const dx = candPos[0] - targetX;
        const dy = candPos[1] - targetY;
        const dz = candPos[2] - targetZ;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 <= bestDistSq) {
          bestDistSq = d2;
          bestIdx = candIdx;
        }
      }
      if (bestIdx >= 0) {
        outMap.set(bestIdx, [round6(-srcDelta[0]), srcDelta[1], srcDelta[2]]);
      }
    }
  }

  return Array.from(outMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([index, delta]) => ({ index, delta }));
}
