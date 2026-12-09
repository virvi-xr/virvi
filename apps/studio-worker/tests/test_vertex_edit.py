"""Tests for LIV-179 Phase 2: worker manual vertex edit applier and `type: 'edit'` job."""
import json
import struct

import pytest

from studio_worker import jobs
from studio_worker.vertex_edit import VertexEditError, apply_vertex_deltas_to_glb, sanitize_vertex_edit
from test_jobs import api, client, fake_render
from test_preview_mesh import _make_textured_glb, _parse_glb


def test_sanitize_vertex_edit_validates_and_sorts():
    ok = sanitize_vertex_edit({
        'category': 'hat',
        'bodyShape': 'male',
        'revision': 2,
        'object': 'NeonCap_Brim',
        'mirrorX': True,
        'deltas': [
            {'index': 12, 'delta': [0.0, 0.02, 0.0]},
            {'index': 3, 'delta': [0.01, 0.0, -0.01]},
            {'index': 9, 'delta': [0.0, 0.0, 0.0]},  # zero delta stripped
        ],
    })
    assert ok == {
        'category': 'hat',
        'bodyShape': 'male',
        'revision': 2,
        'object': 'NeonCap_Brim',
        'mirrorX': True,
        'deltas': [
            {'index': 3, 'delta': [0.01, 0.0, -0.01]},
            {'index': 12, 'delta': [0.0, 0.02, 0.0]},
        ],
    }

    assert sanitize_vertex_edit(None) is None
    assert sanitize_vertex_edit({'category': 'emote', 'bodyShape': 'male', 'object': 'Hat', 'deltas': [{'index': 0, 'delta': [0.1, 0, 0]}]}) is None
    # Duplicate index rejected
    assert sanitize_vertex_edit({
        'category': 'hat', 'bodyShape': 'male', 'object': 'Hat',
        'deltas': [{'index': 1, 'delta': [0.1, 0, 0]}, {'index': 1, 'delta': [0.2, 0, 0]}],
    }) is None
    # Out-of-bounds delta (> 5m) rejected
    assert sanitize_vertex_edit({
        'category': 'hat', 'bodyShape': 'male', 'object': 'Hat',
        'deltas': [{'index': 1, 'delta': [10.0, 0, 0]}],
    }) is None
    # All-zero delta rejected
    assert sanitize_vertex_edit({
        'category': 'hat', 'bodyShape': 'male', 'object': 'Hat',
        'deltas': [{'index': 1, 'delta': [0, 0, 0]}],
    }) is None


def test_apply_vertex_deltas_preserves_textures_uvs_skins_and_moves_seam_copies_together():
    src = _make_textured_glb(include_blender_index=False)
    # In _make_textured_glb, browser vertices v1 and v3 share welded Blender index 1 at (1.00004, 0, 0)
    updated, moved = apply_vertex_deltas_to_glb(
        src,
        [{'index': 1, 'delta': [0.0, 0.25, -0.1]}],
        target_object='NeonCap_Brim',
    )
    assert moved == 1
    # Original textures, materials, skins, animations preserved intact!
    assert b'FAKE_TEXTURE_DATA' in updated
    doc, bin_data = _parse_glb(updated)
    assert 'images' in doc and 'materials' in doc and 'skins' in doc and 'animations' in doc

    pos_acc = doc['accessors'][doc['meshes'][0]['primitives'][0]['attributes']['POSITION']]
    pos_view = doc['bufferViews'][pos_acc['bufferView']]
    verts = [struct.unpack_from('<3f', bin_data, pos_view['byteOffset'] + i * 12) for i in range(4)]

    # v0 and v2 unchanged; BOTH seam copies v1 and v3 moved by exact delta (0, +0.25, -0.1)
    assert verts[0] == pytest.approx((0.0, 0.0, 0.0), abs=1e-5)
    assert verts[1] == pytest.approx((1.00004, 0.25, -0.1), abs=1e-5)
    assert verts[2] == pytest.approx((0.0, 1.0, 0.0), abs=1e-5)
    assert verts[3] == pytest.approx((1.00004, 0.25, -0.1), abs=1e-5)
    assert pos_acc['min'] == pytest.approx([0.0, 0.0, -0.1], abs=1e-4)
    assert pos_acc['max'] == pytest.approx([1.00004, 1.0, 0.0], abs=1e-4)


def test_edit_job_applies_deltas_checks_renders_uploads_and_costs_zero(api, tmp_path, monkeypatch):
    from studio_worker import pieces as pieces_mod

    hat_dir = tmp_path / 'out' / 'hat'
    hat_dir.mkdir(parents=True)
    glb_path = hat_dir / 'neon_cap_male.glb'
    glb_path.write_bytes(_make_textured_glb(include_blender_index=True))
    (hat_dir / 'piece.json').write_text(json.dumps({
        'name': 'Neon Cap', 'description': 'A neon cap', 'category': 'hat',
        'hides': [], 'replaces': [], 'tags': ['neon'], 'changeKind': 'new', 'rarity': 'rare',
    }))

    # Stub checker so unit test runs without Blender/skills binary
    monkeypatch.setattr(pieces_mod, 'check', lambda *a, **kw: {'ran': True, 'pass': True, 'failures': 0, 'warnings': 0, 'report': 'PASS'})

    edit_job = {
        'jobId': 'edit-job-1',
        'type': 'edit',
        'kind': 'wearable',
        'agent': None,
        'model': None,
        'prompt': None,
        'selectedSlots': None,
        'limits': {'timeoutSec': 300, 'maxTurns': 0, 'costCeilingUsd': 0},
        'render': None,
        'vertexEdit': {
            'category': 'hat',
            'bodyShape': 'male',
            'object': 'NeonCap_Brim',
            'deltas': [{'index': 20, 'delta': [0.0, 0.15, 0.0]}],
        },
    }
    res = jobs.run_job(edit_job, client(api), tmp_path, render_fn=fake_render([]), as_user=None)
    assert res['outcome'] == 'ok', res
    assert res['costUsd'] == 0.0
    assert '1 vertices updated' in res['reply']
    assert len(res['pieces']) == 1 and res['pieces'][0]['changed'] is True
    assert 'edit-job-1/pieces/hat/neon_cap_male.glb' in api.files
    assert 'edit-job-1/previews/hat/male.glb' in api.files
    assert api.workspace is not None

    # Verify GLB on disk has updated vertex positions (Blender index 20 -> browser v1 & v3)
    doc, bin_data = _parse_glb(glb_path.read_bytes())
    pos_acc = doc['accessors'][doc['meshes'][0]['primitives'][0]['attributes']['POSITION']]
    pos_view = doc['bufferViews'][pos_acc['bufferView']]
    v1 = struct.unpack_from('<3f', bin_data, pos_view['byteOffset'] + 12)
    v3 = struct.unpack_from('<3f', bin_data, pos_view['byteOffset'] + 36)
    assert v1 == pytest.approx((1.00004, 0.15, 0.0), abs=1e-5)
    assert v3 == pytest.approx((1.00004, 0.15, 0.0), abs=1e-5)


def test_apply_vertex_deltas_rejects_unmatched_indices():
    src = _make_textured_glb(include_blender_index=True)
    with pytest.raises(VertexEditError):
        apply_vertex_deltas_to_glb(src, [{'index': 9999, 'delta': [0.1, 0.0, 0.0]}])
