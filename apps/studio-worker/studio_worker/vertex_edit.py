"""Pure-Python manual vertex edit applier for Design Studio hybrid editor (LIV-179 Phase 2).

Applies `{index, delta: [dx, dy, dz]}` displacements in rest pose directly to a wearable GLB's
`POSITION` buffer while preserving ALL original textures, UVs, materials, skins, bone weights,
and animations. Vertices split along UV seams or hard normals share their `_BLENDER_VERTEX_INDEX`
(or spatial weld key) so every split copy moves identically with zero seam cracking.
"""
import json
import math
import struct

from .preview_mesh import (
    CHUNK_BIN,
    CHUNK_JSON,
    COMP_FLOAT,
    GLB_MAGIC,
    GLB_VERSION,
    MAX_GLB_BYTES,
    PreviewMeshError,
    _pad4,
    _read_accessor,
)
from .selection import (
    BLENDER_VERTEX_INDEX_ATTR,
    CATEGORY_RE,
    MAX_INDICES,
    MAX_VERTEX_INDEX,
    OBJECT_RE,
    WEARABLE_CATEGORIES,
)

MAX_DELTA_METERS = 5.0


class VertexEditError(ValueError):
    pass


def sanitize_vertex_edit(raw: object) -> dict | None:
    """Validates and normalizes a job's `vertexEdit` payload; returns None if invalid."""
    if not isinstance(raw, dict):
        return None
    category = raw.get('category')
    if not isinstance(category, str) or not CATEGORY_RE.fullmatch(category) or category not in WEARABLE_CATEGORIES:
        return None
    body_shape = raw.get('bodyShape')
    if body_shape not in ('male', 'female'):
        return None
    obj_name = raw.get('object')
    if not isinstance(obj_name, str) or not OBJECT_RE.fullmatch(obj_name):
        return None
    raw_deltas = raw.get('deltas')
    if not isinstance(raw_deltas, list) or not raw_deltas or len(raw_deltas) > MAX_INDICES:
        return None

    seen: set[int] = set()
    cleaned: list[dict] = []
    for entry in raw_deltas:
        if not isinstance(entry, dict):
            return None
        idx = entry.get('index')
        if isinstance(idx, bool) or not isinstance(idx, int) or idx < 0 or idx > MAX_VERTEX_INDEX or idx in seen:
            return None
        seen.add(idx)
        delta = entry.get('delta')
        if not isinstance(delta, (list, tuple)) or len(delta) != 3:
            return None
        vec: list[float] = []
        for c in delta:
            if isinstance(c, bool) or not isinstance(c, (int, float)):
                return None
            fc = float(c)
            if not math.isfinite(fc) or abs(fc) > MAX_DELTA_METERS:
                return None
            vec.append(round(fc, 6))
        if math.sqrt(vec[0] * vec[0] + vec[1] * vec[1] + vec[2] * vec[2]) >= 1e-6:
            cleaned.append({'index': idx, 'delta': vec})

    if not cleaned:
        return None
    cleaned.sort(key=lambda d: d['index'])

    out: dict = {
        'category': category,
        'bodyShape': body_shape,
        'object': obj_name,
        'deltas': cleaned,
    }
    revision = raw.get('revision')
    if revision is not None:
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1 or revision > 100_000:
            return None
        out['revision'] = revision
    mirror_x = raw.get('mirrorX')
    if mirror_x is not None:
        if not isinstance(mirror_x, bool):
            return None
        out['mirrorX'] = mirror_x
    return out


def apply_vertex_deltas_to_glb(
    glb_bytes: bytes,
    deltas: list[dict],
    target_object: str | None = None,
) -> tuple[bytes, int]:
    """Applies vertex deltas to a wearable GLB in-place, preserving all textures, UVs, materials, and skinning.

    Returns `(updated_glb_bytes, unique_blender_vertices_moved)`.
    """
    if not isinstance(glb_bytes, (bytes, bytearray)) or len(glb_bytes) < 20 or len(glb_bytes) > MAX_GLB_BYTES:
        raise VertexEditError('Invalid GLB size')
    magic, version, declared_len = struct.unpack_from('<III', glb_bytes, 0)
    if magic != GLB_MAGIC or version != GLB_VERSION or declared_len < 20 or declared_len > len(glb_bytes):
        raise VertexEditError('Not a valid glTF 2.0 binary (.glb)')

    offset = 12
    json_chunk = None
    bin_chunk = b''
    while offset + 8 <= declared_len:
        chunk_len, chunk_type = struct.unpack_from('<II', glb_bytes, offset)
        offset += 8
        if offset + chunk_len > declared_len:
            raise VertexEditError('Truncated GLB chunk')
        data = glb_bytes[offset:offset + chunk_len]
        if chunk_type == CHUNK_JSON and json_chunk is None:
            json_chunk = data
        elif chunk_type == CHUNK_BIN and not bin_chunk:
            bin_chunk = data
        offset += chunk_len
    if json_chunk is None or not bin_chunk:
        raise VertexEditError('GLB missing JSON or BIN chunk')

    try:
        doc = json.loads(json_chunk.decode('utf-8'))
    except Exception as e:
        raise VertexEditError(f'Invalid GLB JSON: {e}') from e

    delta_map: dict[int, tuple[float, float, float]] = {
        int(d['index']): (float(d['delta'][0]), float(d['delta'][1]), float(d['delta'][2]))
        for d in deltas
    }
    if not delta_map:
        raise VertexEditError('No deltas provided')

    meshes = doc.get('meshes') or []
    if not meshes:
        raise VertexEditError('GLB has no meshes')

    # Pick matching mesh by object/node name, else primary mesh with most vertices
    target_indices: list[int] = []
    if target_object:
        for i, m in enumerate(meshes):
            if m.get('name') == target_object:
                target_indices.append(i)
        if not target_indices:
            for node in doc.get('nodes') or []:
                if node.get('name') == target_object and isinstance(node.get('mesh'), int):
                    m_idx = node['mesh']
                    if 0 <= m_idx < len(meshes) and m_idx not in target_indices:
                        target_indices.append(m_idx)
    if not target_indices:
        target_indices = [0]

    mut_bin = bytearray(bin_chunk)
    accessors = doc.get('accessors') or []
    views = doc.get('bufferViews') or []
    moved_blender_indices: set[int] = set()

    for m_idx in target_indices:
        mesh = meshes[m_idx]
        for prim in mesh.get('primitives') or []:
            attrs = prim.get('attributes') or {}
            pos_acc_idx = attrs.get('POSITION')
            if not isinstance(pos_acc_idx, int) or not (0 <= pos_acc_idx < len(accessors)):
                continue
            pos_acc = accessors[pos_acc_idx]
            if pos_acc.get('componentType') != COMP_FLOAT or pos_acc.get('type') != 'VEC3' or 'bufferView' not in pos_acc:
                raise VertexEditError('POSITION accessor must be FLOAT VEC3 backed by a bufferView')
            bv_idx = pos_acc['bufferView']
            if not (0 <= bv_idx < len(views)):
                raise VertexEditError('Missing POSITION bufferView')
            bv = views[bv_idx]
            v_count = int(pos_acc.get('count', 0))
            if v_count <= 0:
                continue
            stride = int(bv.get('byteStride') or 12)
            base = int(bv.get('byteOffset', 0)) + int(pos_acc.get('byteOffset', 0))
            if stride < 12 or base < 0 or base + (v_count - 1) * stride + 12 > len(mut_bin):
                raise VertexEditError('POSITION bufferView exceeds BIN bounds')

            # Resolve canonical Blender vertex index for each glTF vertex
            existing_b = attrs.get(BLENDER_VERTEX_INDEX_ATTR)
            if existing_b is None:
                existing_b = attrs.get(BLENDER_VERTEX_INDEX_ATTR.lower())
            if isinstance(existing_b, int):
                try:
                    raw_b = _read_accessor(doc, bytes(mut_bin), existing_b)
                except PreviewMeshError as e:
                    raise VertexEditError(str(e)) from e
                vertex_to_blender = [max(0, round(raw_b[i])) if i < len(raw_b) else i for i in range(v_count)]
            else:
                welded: dict[tuple[int, int, int], int] = {}
                next_id = 0
                vertex_to_blender = []
                for i in range(v_count):
                    px, py, pz = struct.unpack_from('<3f', mut_bin, base + i * stride)
                    key = (round(px * 10_000), round(py * 10_000), round(pz * 10_000))
                    wid = welded.get(key)
                    if wid is None:
                        wid = next_id
                        welded[key] = wid
                        next_id += 1
                    vertex_to_blender.append(wid)

            min_p = [math.inf, math.inf, math.inf]
            max_p = [-math.inf, -math.inf, -math.inf]
            for i in range(v_count):
                off = base + i * stride
                px, py, pz = struct.unpack_from('<3f', mut_bin, off)
                b_idx = vertex_to_blender[i]
                d = delta_map.get(b_idx)
                if d is not None:
                    px += d[0]
                    py += d[1]
                    pz += d[2]
                    struct.pack_into('<3f', mut_bin, off, px, py, pz)
                    moved_blender_indices.add(b_idx)
                if px < min_p[0]: min_p[0] = px
                if py < min_p[1]: min_p[1] = py
                if pz < min_p[2]: min_p[2] = pz
                if px > max_p[0]: max_p[0] = px
                if py > max_p[1]: max_p[1] = py
                if pz > max_p[2]: max_p[2] = pz
            pos_acc['min'] = [round(v, 6) for v in min_p]
            pos_acc['max'] = [round(v, 6) for v in max_p]

    if not moved_blender_indices:
        raise VertexEditError('None of the requested vertex indices matched the target mesh')

    json_bytes = _pad4(json.dumps(doc, separators=(',', ':')).encode('utf-8'), b' ')
    bin_bytes = _pad4(bytes(mut_bin), b'\x00')
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    updated = (
        struct.pack('<III', GLB_MAGIC, GLB_VERSION, total_len)
        + struct.pack('<II', len(json_bytes), CHUNK_JSON) + json_bytes
        + struct.pack('<II', len(bin_bytes), CHUNK_BIN) + bin_bytes
    )
    return updated, len(moved_blender_indices)
