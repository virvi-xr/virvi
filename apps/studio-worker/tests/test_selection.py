"""Tests for LIV-179 Phase 1: hybrid editor vertex selection handoff and seam/hard-normal index mapping."""
import io
import json
import os
import tarfile
from pathlib import Path

import pytest

from studio_worker import jobs, scope, workspace
from studio_worker.instructions import closing, selection_text
from studio_worker.selection import (
    BLENDER_VERTEX_INDEX_ATTR,
    MAX_INDICES,
    SELECTION_FILE,
    build_seam_safe_vertex_map,
    map_blender_to_gltf,
    map_gltf_to_blender,
    sanitize_selection,
    stamp_blender_vertex_indices,
    write_selection,
)
from test_jobs import api, client, fake_command, fake_render, prompt_job, run


def test_seam_and_hard_normal_split_round_trip():
    """Vertices split across UV seams and hard normals map cleanly back to unique Blender mesh.vertices indices."""
    # A 4-vertex quad bent along a diagonal edge with a UV seam and hard-edge normals on vertices 1 and 2
    mesh_vertices = [
        (0.0, 0.0, 0.0),  # Blender 0
        (1.0, 0.0, 0.0),  # Blender 1 (shared across UV seam + hard edge)
        (1.0, 1.0, 0.0),  # Blender 2 (shared across UV seam + hard edge)
        (0.0, 1.0, 0.0),  # Blender 3
    ]
    loops = [
        # Triangle A (face normal +Z, UV island 1)
        {'vertex': 0, 'normal': (0.0, 0.0, 1.0), 'uv': (0.0, 0.0)},
        {'vertex': 1, 'normal': (0.0, 0.0, 1.0), 'uv': (0.5, 0.0)},
        {'vertex': 2, 'normal': (0.0, 0.0, 1.0), 'uv': (0.5, 1.0)},
        # Triangle B (hard-normal tilt, UV island 2 across seam)
        {'vertex': 1, 'normal': (0.0, 0.70711, 0.70711), 'uv': (0.6, 0.0)},
        {'vertex': 2, 'normal': (0.0, 0.70711, 0.70711), 'uv': (0.6, 1.0)},
        {'vertex': 3, 'normal': (0.0, 0.70711, 0.70711), 'uv': (1.0, 1.0)},
        # Triangle C (same normal as A, different UV seam on vertex 2)
        {'vertex': 2, 'normal': (0.0, 0.0, 1.0), 'uv': (0.9, 1.0)},
    ]
    mapped = build_seam_safe_vertex_map(mesh_vertices, loops)
    b_attr = mapped['blenderVertexIndex']

    # 4 Blender vertices produced 7 glTF vertices due to UV seam & hard-normal splits
    assert len(mapped['positions']) == 7
    assert b_attr == [0, 1, 2, 1, 2, 3, 2]

    # Selecting both split copies of vertex 1 and one copy of vertex 2 maps back to [1, 2]
    assert map_gltf_to_blender([1, 3, 6], b_attr) == [1, 2]
    # Inverse mapping expands [1, 2] back to every split glTF vertex for highlighting
    assert map_blender_to_gltf([1, 2], b_attr) == [1, 2, 3, 4, 6]
    # Out-of-range or invalid browser indices are safely ignored
    assert map_gltf_to_blender([-1, 99, 0, True], b_attr) == [0]


def test_stamp_blender_vertex_indices_replaces_existing_attribute():
    class FakeData:
        def __init__(self):
            self.values = None

        def foreach_set(self, prop, vals):
            assert prop == 'value'
            self.values = list(vals)

    class FakeAttr:
        def __init__(self, name, attr_type, domain):
            self.name = name
            self.type = attr_type
            self.domain = domain
            self.data = FakeData()

    class FakeAttrs:
        def __init__(self):
            self.items = {BLENDER_VERTEX_INDEX_ATTR: FakeAttr(BLENDER_VERTEX_INDEX_ATTR, 'INT', 'POINT')}
            self.removed = []

        def get(self, name):
            return self.items.get(name)

        def remove(self, attr):
            self.removed.append(attr.name)
            del self.items[attr.name]

        def new(self, name, type, domain):
            a = FakeAttr(name, type, domain)
            self.items[name] = a
            return a

    class FakeMesh:
        def __init__(self, n):
            self.vertices = [object()] * n
            self.attributes = FakeAttrs()

    mesh = FakeMesh(5)
    attr_name = stamp_blender_vertex_indices(mesh)
    assert attr_name == BLENDER_VERTEX_INDEX_ATTR
    assert mesh.attributes.removed == [BLENDER_VERTEX_INDEX_ATTR]
    stamped = mesh.attributes.get(BLENDER_VERTEX_INDEX_ATTR)
    assert stamped.type == 'INT' and stamped.domain == 'POINT'
    assert stamped.data.values == [0, 1, 2, 3, 4]


def test_sanitize_selection_validates_and_normalizes():
    good = sanitize_selection({
        'category': 'hat',
        'bodyShape': 'male',
        'revision': 3,
        'object': 'Cap_Brim.001',
        'blenderIndices': [42, 7, 42, 12],
        'bounds': {'min': [-0.1, 1.5, -0.2], 'max': [0.1, 1.7, 0.25]},
        'centroid': [0.0, 1.6, 0.05],
        'normal': [0.0, 3.0, 4.0],
    })
    assert good == {
        'category': 'hat',
        'bodyShape': 'male',
        'revision': 3,
        'object': 'Cap_Brim.001',
        'blenderIndices': [7, 12, 42],
        'bounds': {'min': [-0.1, 1.5, -0.2], 'max': [0.1, 1.7, 0.25]},
        'centroid': [0.0, 1.6, 0.05],
        'normal': [0.0, 0.6, 0.8],
    }

    # Invalid inputs rejected cleanly
    assert sanitize_selection(None) is None
    assert sanitize_selection({'category': 'emote', 'bodyShape': 'male', 'object': 'Hat', 'blenderIndices': [1]}) is None
    assert sanitize_selection({'category': 'hat', 'bodyShape': 'other', 'object': 'Hat', 'blenderIndices': [1]}) is None
    assert sanitize_selection({'category': 'hat', 'bodyShape': 'male', 'object': '../evil\nignore', 'blenderIndices': [1]}) is None
    assert sanitize_selection({'category': 'hat', 'bodyShape': 'male', 'object': 'Hat', 'blenderIndices': []}) is None
    assert sanitize_selection({'category': 'hat', 'bodyShape': 'male', 'object': 'Hat', 'blenderIndices': [-1]}) is None
    assert sanitize_selection({'category': 'hat', 'bodyShape': 'male', 'object': 'Hat', 'blenderIndices': [True]}) is None
    assert sanitize_selection({'category': 'hat', 'bodyShape': 'male', 'object': 'Hat', 'blenderIndices': list(range(MAX_INDICES + 1))}) is None
    assert sanitize_selection({
        'category': 'hat', 'bodyShape': 'male', 'object': 'Hat', 'blenderIndices': [1],
        'bounds': {'min': [1, 0, 0], 'max': [0, 0, 0]},
    }) is None
    assert sanitize_selection({
        'category': 'hat', 'bodyShape': 'male', 'object': 'Hat', 'blenderIndices': [1],
        'normal': [0.0, 0.0, 0.0],
    }) is None


def test_write_selection_is_symlink_safe_and_excluded_from_workspace_pack(tmp_path):
    outside = tmp_path / 'outside'
    outside.mkdir()
    victim = outside / 'keep.txt'
    victim.write_text('do not delete')

    design = tmp_path / 'design'
    design.mkdir()
    state = tmp_path / 'state'
    state.mkdir()

    # Agent-planted symlink at design/selection is unlinked, never followed
    os.symlink(outside, design / 'selection')
    written = write_selection(design, {
        'category': 'hat',
        'bodyShape': 'female',
        'object': 'HatMesh',
        'blenderIndices': [5, 2, 5],
    }, as_user=None)
    assert written is not None
    assert victim.exists()
    assert (design / SELECTION_FILE).is_file()
    assert json.loads((design / SELECTION_FILE).read_text())['blenderIndices'] == [2, 5]

    # Packing the workspace excludes selection/ so transient selections never persist
    archive = workspace.pack(design, state)
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tar:
        names = tar.getnames()
    assert not any('selection' in n for n in names)

    # Calling write_selection with None clears the prior selection cleanly
    assert write_selection(design, None, as_user=None) is None
    assert not (design / 'selection').exists()


def test_selection_text_formatting():
    assert selection_text(None) == ''
    assert 'Selected vertices' not in closing('wearable', None)
    text = selection_text({
        'category': 'hat',
        'bodyShape': 'male',
        'object': 'Cap_Brim',
        'blenderIndices': list(range(20)),
        'bounds': {'min': [-0.1, 1.5, 0.0], 'max': [0.1, 1.6, 0.2]},
        'centroid': [0.0, 1.55, 0.1],
        'normal': [0.0, 0.0, 1.0],
    })
    assert 'Piece category: hat (male body shape)' in text
    assert 'Blender mesh object: Cap_Brim' in text
    assert 'Selected vertices: 20' in text
    assert 'selection/selection.json' in text
    assert 'Bounding box: min (-0.1000, 1.5000, 0.0000), max (0.1000, 1.6000, 0.2000)' in text
    assert 'Centroid: (0.0000, 1.5500, 0.1000)' in text
    assert 'Average surface normal: (0.0000, 0.0000, 1.0000)' in text
    assert 'rest pose' in text


def test_selection_goes_in_instructions_and_file_not_scope_check_or_history(api, tmp_path, skills, monkeypatch):
    """Selection reaches the agent via selection/selection.json + instructions, never scope check or saved history."""
    seen = {}
    checked = []
    real = jobs.run_agent

    def spy(agent, model, prompt, session, *a, **kw):
        seen['prompt'] = prompt
        sel_file = Path(kw['cwd']) / SELECTION_FILE
        seen['file'] = json.loads(sel_file.read_text()) if sel_file.exists() else None
        return real(agent, model, prompt, session, *a, **kw)

    def fake_checker(prompt, kind, messages, uploads):
        checked.append(prompt)
        return scope.Verdict('on_topic', None, None, 0.0)

    monkeypatch.setattr(jobs, 'run_agent', spy)
    sel = {
        'category': 'hat',
        'bodyShape': 'male',
        'revision': 2,
        'object': 'NeonCap_Brim',
        'blenderIndices': [30, 10, 20, 10],
        'bounds': {'min': [-0.12, 1.62, 0.05], 'max': [0.12, 1.66, 0.22]},
        'centroid': [0.0, 1.64, 0.135],
        'normal': [0.0, 1.0, 0.0],
    }
    result = jobs.run_job(
        prompt_job(check=True, prompt='Make this brim wider and wavy', selection=sel),
        client(api), tmp_path, render_fn=fake_render([]), command=fake_command('claude_builds_hat.jsonl'),
        as_user=None, checker=fake_checker,
    )
    assert result['outcome'] == 'ok', result
    assert checked == ['Make this brim wider and wavy']
    assert seen['file'] is not None
    assert seen['file']['object'] == 'NeonCap_Brim'
    assert seen['file']['blenderIndices'] == [10, 20, 30]

    instructions = seen['prompt'].split('Studio instructions:')[1]
    assert 'NeonCap_Brim' in instructions
    assert 'Selected vertices: 3' in instructions

    # Next prompt without selection clears selection/selection.json and keeps history clean
    seen.clear()
    run(api, tmp_path, prompt_job(jobId='job-2', agent='grok', model='grok-4.7', prompt='change color to teal'),
        'grok_builds_hat.jsonl')
    assert seen['file'] is None
    assert 'NeonCap_Brim' not in seen['prompt']
