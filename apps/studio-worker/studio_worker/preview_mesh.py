"""Pure-Python glTF 2.0 binary (.glb) clay preview builder for LIV-179 Phase 1.

Strips all textures, images, samplers, materials, UVs, vertex colors, tangents, skinning data,
animations, cameras, extensions, and extras from a wearable GLB, quantizes positions to 0.1 mm,
and preserves or welds `_BLENDER_VERTEX_INDEX` (FLOAT SCALAR) on every vertex.
"""
import json
import math
import re
import struct

from .selection import BLENDER_VERTEX_INDEX_ATTR, OBJECT_RE

GLB_MAGIC = 0x46546C67  # b'glTF'
GLB_VERSION = 2
CHUNK_JSON = 0x4E4F534A  # b'JSON'
CHUNK_BIN = 0x004E4942   # b'BIN\0'
MAX_GLB_BYTES = 64 * 1024 * 1024

COMP_BYTE = 5120
COMP_UBYTE = 5121
COMP_SHORT = 5122
COMP_USHORT = 5123
COMP_UINT = 5125
COMP_FLOAT = 5126

COMP_FMT = {
    COMP_BYTE: ('b', 1),
    COMP_UBYTE: ('B', 1),
    COMP_SHORT: ('h', 2),
    COMP_USHORT: ('H', 2),
    COMP_UINT: ('I', 4),
    COMP_FLOAT: ('f', 4),
}

TYPE_COMPS = {
    'SCALAR': 1,
    'VEC2': 2,
    'VEC3': 3,
    'VEC4': 4,
    'MAT2': 4,
    'MAT3': 9,
    'MAT4': 16,
}


class PreviewMeshError(ValueError):
    pass


def _read_accessor(gltf: dict, bin_chunk: bytes, acc_idx: int) -> list[float]:
    accessors = gltf.get('accessors') or []
    if acc_idx < 0 or acc_idx >= len(accessors):
        raise PreviewMeshError(f'Missing accessor {acc_idx}')
    acc = accessors[acc_idx]
    comps = TYPE_COMPS.get(acc.get('type', ''))
    fmt_info = COMP_FMT.get(acc.get('componentType'))
    if not comps or not fmt_info:
        raise PreviewMeshError('Unsupported accessor type')
    count = acc.get('count', 0)
    if not isinstance(count, int) or count < 0 or count > 2_000_000:
        raise PreviewMeshError('Invalid accessor count')
    if 'bufferView' not in acc:
        return [0.0] * (count * comps)
    views = gltf.get('bufferViews') or []
    bv_idx = acc['bufferView']
    if bv_idx < 0 or bv_idx >= len(views):
        raise PreviewMeshError(f'Missing bufferView {bv_idx}')
    bv = views[bv_idx]
    fmt_char, comp_size = fmt_info
    elem_bytes = comps * comp_size
    stride = bv.get('byteStride') or elem_bytes
    if stride < elem_bytes:
        raise PreviewMeshError('Invalid byteStride')
    base = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
    end = base if count == 0 else base + (count - 1) * stride + elem_bytes
    if base < 0 or end > len(bin_chunk):
        raise PreviewMeshError('Accessor exceeds BIN chunk')
    row_fmt = f'<{comps}{fmt_char}'
    out: list[float] = []
    for i in range(count):
        row = struct.unpack_from(row_fmt, bin_chunk, base + i * stride)
        out.extend(float(v) for v in row)
    return out


def _sanitize_name(raw: object, fallback: str) -> str:
    if isinstance(raw, str):
        cleaned = re.sub(r'[^A-Za-z0-9._ -]+', '_', raw.strip())[:80]
        if cleaned and OBJECT_RE.fullmatch(cleaned):
            return cleaned
    return fallback


def _pad4(data: bytes, pad: bytes) -> bytes:
    rem = len(data) % 4
    return data if rem == 0 else data + pad * (4 - rem)


def build_clay_preview_glb(glb_bytes: bytes) -> bytes:
    """Strips a wearable GLB into an untextured clay preview GLB with `_BLENDER_VERTEX_INDEX`."""
    if not isinstance(glb_bytes, (bytes, bytearray)) or len(glb_bytes) < 20 or len(glb_bytes) > MAX_GLB_BYTES:
        raise PreviewMeshError('Invalid GLB size')
    magic, version, declared_len = struct.unpack_from('<III', glb_bytes, 0)
    if magic != GLB_MAGIC or version != GLB_VERSION:
        raise PreviewMeshError('Not a glTF 2.0 binary (.glb)')
    if declared_len < 20 or declared_len > len(glb_bytes):
        raise PreviewMeshError('Truncated GLB header')

    offset = 12
    json_chunk = None
    bin_chunk = b''
    while offset + 8 <= declared_len:
        chunk_len, chunk_type = struct.unpack_from('<II', glb_bytes, offset)
        offset += 8
        if offset + chunk_len > declared_len:
            raise PreviewMeshError('Truncated GLB chunk')
        data = glb_bytes[offset:offset + chunk_len]
        if chunk_type == CHUNK_JSON and json_chunk is None:
            json_chunk = data
        elif chunk_type == CHUNK_BIN and not bin_chunk:
            bin_chunk = data
        offset += chunk_len
    if json_chunk is None:
        raise PreviewMeshError('GLB missing JSON chunk')
    try:
        src = json.loads(json_chunk.decode('utf-8'))
    except Exception as e:
        raise PreviewMeshError(f'Invalid GLB JSON: {e}') from e

    bin_parts: list[bytes] = []
    bin_cursor = 0
    out_views: list[dict] = []
    out_accessors: list[dict] = []

    def append_buf(raw: bytes, target: int | None = None) -> int:
        nonlocal bin_cursor
        padded = _pad4(raw, b'\x00')
        idx = len(out_views)
        view: dict = {'buffer': 0, 'byteOffset': bin_cursor, 'byteLength': len(raw)}
        if target is not None:
            view['target'] = target
        out_views.append(view)
        bin_parts.append(padded)
        bin_cursor += len(padded)
        return idx

    src_meshes = src.get('meshes') or []
    if not src_meshes:
        raise PreviewMeshError('GLB has no meshes')

    out_meshes: list[dict] = []
    for m_idx, mesh in enumerate(src_meshes):
        out_prims: list[dict] = []
        for prim in mesh.get('primitives') or []:
            attrs = prim.get('attributes') or {}
            if 'POSITION' not in attrs:
                continue
            raw_pos = _read_accessor(src, bin_chunk, attrs['POSITION'])
            v_count = len(raw_pos) // 3
            if v_count <= 0:
                continue

            pos_floats: list[float] = []
            keys: list[tuple[int, int, int]] = []
            min_p = [math.inf, math.inf, math.inf]
            max_p = [-math.inf, -math.inf, -math.inf]
            for i in range(v_count):
                ix = round(raw_pos[i * 3] * 10_000)
                iy = round(raw_pos[i * 3 + 1] * 10_000)
                iz = round(raw_pos[i * 3 + 2] * 10_000)
                qx, qy, qz = ix / 10_000.0, iy / 10_000.0, iz / 10_000.0
                pos_floats.extend((qx, qy, qz))
                keys.append((ix, iy, iz))
                if qx < min_p[0]: min_p[0] = qx
                if qy < min_p[1]: min_p[1] = qy
                if qz < min_p[2]: min_p[2] = qz
                if qx > max_p[0]: max_p[0] = qx
                if qy > max_p[1]: max_p[1] = qy
                if qz > max_p[2]: max_p[2] = qz

            pos_view = append_buf(struct.pack(f'<{len(pos_floats)}f', *pos_floats), 34962)
            pos_acc = len(out_accessors)
            out_accessors.append({
                'bufferView': pos_view, 'componentType': COMP_FLOAT, 'count': v_count, 'type': 'VEC3',
                'min': min_p, 'max': max_p,
            })
            out_attrs = {'POSITION': pos_acc}

            if 'NORMAL' in attrs:
                raw_norm = _read_accessor(src, bin_chunk, attrs['NORMAL'])
                if len(raw_norm) // 3 == v_count:
                    norm_floats: list[float] = []
                    for i in range(v_count):
                        nx, ny, nz = raw_norm[i * 3], raw_norm[i * 3 + 1], raw_norm[i * 3 + 2]
                        ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                        norm_floats.extend((nx / ln, ny / ln, nz / ln))
                    norm_view = append_buf(struct.pack(f'<{len(norm_floats)}f', *norm_floats), 34962)
                    norm_acc = len(out_accessors)
                    out_accessors.append({
                        'bufferView': norm_view, 'componentType': COMP_FLOAT, 'count': v_count, 'type': 'VEC3',
                    })
                    out_attrs['NORMAL'] = norm_acc

            existing_attr = attrs.get(BLENDER_VERTEX_INDEX_ATTR)
            if existing_attr is None:
                existing_attr = attrs.get(BLENDER_VERTEX_INDEX_ATTR.lower())
            b_indices: list[float] = []
            if isinstance(existing_attr, int):
                raw_b = _read_accessor(src, bin_chunk, existing_attr)
                for i in range(v_count):
                    val = max(0, round(raw_b[i])) if i < len(raw_b) and math.isfinite(raw_b[i]) else i
                    b_indices.append(float(val))
            else:
                welded: dict[tuple[int, int, int], int] = {}
                next_id = 0
                for key in keys:
                    wid = welded.get(key)
                    if wid is None:
                        wid = next_id
                        welded[key] = wid
                        next_id += 1
                    b_indices.append(float(wid))

            b_view = append_buf(struct.pack(f'<{v_count}f', *b_indices), 34962)
            b_acc = len(out_accessors)
            out_accessors.append({
                'bufferView': b_view, 'componentType': COMP_FLOAT, 'count': v_count, 'type': 'SCALAR',
                'min': [min(b_indices)], 'max': [max(b_indices)],
            })
            out_attrs[BLENDER_VERTEX_INDEX_ATTR] = b_acc

            out_prim: dict = {'attributes': out_attrs}
            if 'indices' in prim:
                raw_ind = _read_accessor(src, bin_chunk, prim['indices'])
                clamped = [max(0, min(v_count - 1, round(v))) for v in raw_ind]
                use_u32 = v_count > 65535
                ind_bytes = struct.pack(f'<{len(clamped)}{"I" if use_u32 else "H"}', *clamped)
                ind_view = append_buf(ind_bytes, 34963)
                ind_acc = len(out_accessors)
                out_accessors.append({
                    'bufferView': ind_view,
                    'componentType': COMP_UINT if use_u32 else COMP_USHORT,
                    'count': len(clamped),
                    'type': 'SCALAR',
                })
                out_prim['indices'] = ind_acc
            if isinstance(prim.get('mode'), int):
                out_prim['mode'] = prim['mode']
            out_prims.append(out_prim)

        out_meshes.append({'name': _sanitize_name(mesh.get('name'), f'Mesh_{m_idx}'), 'primitives': out_prims})

    if not any(m['primitives'] for m in out_meshes):
        raise PreviewMeshError('GLB has no valid mesh primitives')

    out_nodes: list[dict] = []
    for i, node in enumerate(src.get('nodes') or []):
        clean: dict = {'name': _sanitize_name(node.get('name'), f'Node_{i}')}
        if isinstance(node.get('mesh'), int) and 0 <= node['mesh'] < len(out_meshes):
            clean['mesh'] = node['mesh']
        if isinstance(node.get('children'), list):
            kids = [c for c in node['children'] if isinstance(c, int) and c >= 0]
            if kids:
                clean['children'] = kids
        for k, n_len in (('translation', 3), ('rotation', 4), ('scale', 3), ('matrix', 16)):
            val = node.get(k)
            if isinstance(val, list) and len(val) == n_len and all(isinstance(x, (int, float)) and math.isfinite(x) for x in val):
                clean[k] = val
        out_nodes.append(clean)
    if not out_nodes:
        out_nodes = [{'name': m['name'], 'mesh': i} for i, m in enumerate(out_meshes)]

    src_scenes = src.get('scenes') or []
    out_scenes = [
        {
            'name': _sanitize_name(s.get('name'), f'Scene_{i}'),
            'nodes': [n for n in (s.get('nodes') or []) if isinstance(n, int) and 0 <= n < len(out_nodes)],
        }
        for i, s in enumerate(src_scenes)
    ] or [{'name': 'Scene', 'nodes': list(range(len(out_nodes)))}]

    out_bin = b''.join(bin_parts)
    out_json_obj = {
        'asset': {'version': '2.0', 'generator': 'virvi-studio-clay-preview'},
        'scene': src.get('scene') if isinstance(src.get('scene'), int) and 0 <= src['scene'] < len(out_scenes) else 0,
        'scenes': out_scenes,
        'nodes': out_nodes,
        'meshes': out_meshes,
        'accessors': out_accessors,
        'bufferViews': out_views,
        'buffers': [{'byteLength': len(out_bin)}],
    }
    json_bytes = _pad4(json.dumps(out_json_obj, separators=(',', ':')).encode('utf-8'), b' ')
    bin_bytes = _pad4(out_bin, b'\x00')
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    return (
        struct.pack('<III', GLB_MAGIC, GLB_VERSION, total_len)
        + struct.pack('<II', len(json_bytes), CHUNK_JSON) + json_bytes
        + struct.pack('<II', len(bin_bytes), CHUNK_BIN) + bin_bytes
    )
