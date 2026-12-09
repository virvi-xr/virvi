"""Tests for LIV-179 Phase 1B: pure-Python untextured clay preview GLB builder."""
import json
import struct

import pytest

from studio_worker.preview_mesh import (
    CHUNK_BIN,
    CHUNK_JSON,
    GLB_MAGIC,
    GLB_VERSION,
    PreviewMeshError,
    build_clay_preview_glb,
)
from studio_worker.selection import BLENDER_VERTEX_INDEX_ATTR


def _make_textured_glb(include_blender_index: bool = False) -> bytes:
    """Builds a minimal glTF 2.0 binary (.glb) containing UV seams, materials, textures, skinning, and animations."""
    # 4 browser vertices for 2 triangles sharing a seam at (1, 0, 0) (v1 & v3 have identical position, different UVs/normals)
    positions = [
        0.0, 0.0, 0.0,       # v0
        1.00004, 0.0, 0.0,   # v1 (seam copy A)
        0.0, 1.0, 0.0,       # v2
        1.00004, 0.0, 0.0,   # v3 (seam copy B)
    ]
    normals = [
        0.0, 0.0, 1.0,
        0.0, 0.0, 1.0,
        0.0, 0.0, 1.0,
        0.0, 1.0, 0.0,
    ]
    uvs = [0.0, 0.0, 0.5, 0.0, 0.0, 1.0, 0.6, 0.0]
    joints = [0, 0, 0, 0] * 4
    weights = [1.0, 0.0, 0.0, 0.0] * 4
    indices = [0, 1, 2, 3, 2, 0]
    fake_png = b'\x89PNG\r\n\x1a\nFAKE_TEXTURE_DATA'

    parts: list[bytes] = []
    views: list[dict] = []
    cursor = 0

    def push(raw: bytes) -> int:
        nonlocal cursor
        rem = len(raw) % 4
        padded = raw if rem == 0 else raw + b'\x00' * (4 - rem)
        idx = len(views)
        views.append({'buffer': 0, 'byteOffset': cursor, 'byteLength': len(raw)})
        parts.append(padded)
        cursor += len(padded)
        return idx

    v_pos = push(struct.pack(f'<{len(positions)}f', *positions))
    v_norm = push(struct.pack(f'<{len(normals)}f', *normals))
    v_uv = push(struct.pack(f'<{len(uvs)}f', *uvs))
    v_joints = push(struct.pack(f'<{len(joints)}H', *joints))
    v_weights = push(struct.pack(f'<{len(weights)}f', *weights))
    v_ind = push(struct.pack(f'<{len(indices)}H', *indices))
    v_img = push(fake_png)

    accessors = [
        {'bufferView': v_pos, 'componentType': 5126, 'count': 4, 'type': 'VEC3'},
        {'bufferView': v_norm, 'componentType': 5126, 'count': 4, 'type': 'VEC3'},
        {'bufferView': v_uv, 'componentType': 5126, 'count': 4, 'type': 'VEC2'},
        {'bufferView': v_joints, 'componentType': 5123, 'count': 4, 'type': 'VEC4'},
        {'bufferView': v_weights, 'componentType': 5126, 'count': 4, 'type': 'VEC4'},
        {'bufferView': v_ind, 'componentType': 5123, 'count': 6, 'type': 'SCALAR'},
    ]
    attrs = {
        'POSITION': 0,
        'NORMAL': 1,
        'TEXCOORD_0': 2,
        'JOINTS_0': 3,
        'WEIGHTS_0': 4,
    }
    if include_blender_index:
        v_bidx = push(struct.pack('<4f', 10.0, 20.0, 30.0, 20.0))
        accessors.append({'bufferView': v_bidx, 'componentType': 5126, 'count': 4, 'type': 'SCALAR'})
        attrs[BLENDER_VERTEX_INDEX_ATTR] = 6

    gltf = {
        'asset': {'version': '2.0', 'generator': 'Blender 4.4', 'extras': {'secret': 'author'}},
        'scene': 0,
        'scenes': [{'name': 'Scene', 'nodes': [0]}],
        'nodes': [{'name': 'NeonCap_Brim', 'mesh': 0, 'skin': 0}],
        'meshes': [{
            'name': 'NeonCap_Brim',
            'primitives': [{'attributes': attrs, 'indices': 5, 'material': 0}],
        }],
        'materials': [{'name': 'SecretMat', 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
        'textures': [{'source': 0, 'sampler': 0}],
        'samplers': [{}],
        'images': [{'bufferView': v_img, 'mimeType': 'image/png'}],
        'skins': [{'joints': [0]}],
        'animations': [{'name': 'Walk', 'channels': [], 'samplers': []}],
        'accessors': accessors,
        'bufferViews': views,
        'buffers': [{'byteLength': cursor}],
    }
    json_bytes = json.dumps(gltf).encode('utf-8')
    if len(json_bytes) % 4:
        json_bytes += b' ' * (4 - len(json_bytes) % 4)
    bin_bytes = b''.join(parts)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    return (
        struct.pack('<III', GLB_MAGIC, GLB_VERSION, total)
        + struct.pack('<II', len(json_bytes), CHUNK_JSON) + json_bytes
        + struct.pack('<II', len(bin_bytes), CHUNK_BIN) + bin_bytes
    )


def _parse_glb(glb: bytes) -> tuple[dict, bytes]:
    magic, version, _ = struct.unpack_from('<III', glb, 0)
    assert magic == GLB_MAGIC and version == GLB_VERSION
    j_len, j_type = struct.unpack_from('<II', glb, 12)
    assert j_type == CHUNK_JSON
    doc = json.loads(glb[20:20 + j_len].decode('utf-8'))
    b_off = 20 + j_len
    b_len, b_type = struct.unpack_from('<II', glb, b_off)
    assert b_type == CHUNK_BIN
    return doc, glb[b_off + 8:b_off + 8 + b_len]


def test_build_clay_preview_strips_textures_uvs_materials_skins_and_welds_seams():
    src = _make_textured_glb(include_blender_index=False)
    clay = build_clay_preview_glb(src)
    doc, bin_data = _parse_glb(clay)

    # All sensitive/reusable assets stripped
    for forbidden in ('images', 'textures', 'samplers', 'materials', 'skins', 'animations', 'cameras'):
        assert forbidden not in doc
    assert b'FAKE_TEXTURE_DATA' not in clay
    assert 'extras' not in doc['asset']

    prim = doc['meshes'][0]['primitives'][0]
    assert 'material' not in prim
    assert set(prim['attributes'].keys()) == {'POSITION', 'NORMAL', BLENDER_VERTEX_INDEX_ATTR}
    assert doc['nodes'][0]['name'] == 'NeonCap_Brim'

    # Seam vertices v1 and v3 welded to identical _BLENDER_VERTEX_INDEX = 1.0
    b_acc = doc['accessors'][prim['attributes'][BLENDER_VERTEX_INDEX_ATTR]]
    b_view = doc['bufferViews'][b_acc['bufferView']]
    b_vals = list(struct.unpack_from('<4f', bin_data, b_view['byteOffset']))
    assert b_vals == [0.0, 1.0, 2.0, 1.0]


def test_build_clay_preview_preserves_blender_stamped_vertex_indices():
    src = _make_textured_glb(include_blender_index=True)
    clay = build_clay_preview_glb(src)
    doc, bin_data = _parse_glb(clay)
    prim = doc['meshes'][0]['primitives'][0]
    b_acc = doc['accessors'][prim['attributes'][BLENDER_VERTEX_INDEX_ATTR]]
    b_view = doc['bufferViews'][b_acc['bufferView']]
    b_vals = list(struct.unpack_from('<4f', bin_data, b_view['byteOffset']))
    assert b_vals == [10.0, 20.0, 30.0, 20.0]


def test_build_clay_preview_rejects_non_glb():
    with pytest.raises(PreviewMeshError):
        build_clay_preview_glb(b'not a glb')
