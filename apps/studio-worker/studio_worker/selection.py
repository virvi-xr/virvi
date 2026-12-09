"""Hybrid editor vertex selection handoff and seam-safe Blender vertex index mapping (LIV-179).

When a wearable mesh is exported to glTF/GLB for the browser, vertices along UV seams and hard
normals are duplicated. Stamping each exported vertex with `_BLENDER_VERTEX_INDEX` lets browser
selections map cleanly back to `mesh.vertices[i].index` inside the `.blend`.
"""
import json
import math
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Iterable

from .config import AGENT_USER

SELECTION_DIR = 'selection'
SELECTION_FILE = f'{SELECTION_DIR}/selection.json'
BLENDER_VERTEX_INDEX_ATTR = '_BLENDER_VERTEX_INDEX'
MAX_INDICES = 50_000
MAX_VERTEX_INDEX = 10_000_000
MAX_COORD = 1_000.0

CATEGORY_RE = re.compile(r'^[a-z_]{1,32}$')
OBJECT_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$')
WEARABLE_CATEGORIES = frozenset({
    'eyebrows', 'eyes', 'facial_hair', 'hair', 'mouth', 'upper_body', 'lower_body', 'feet',
    'earring', 'eyewear', 'hat', 'helmet', 'mask', 'tiara', 'top_head', 'hands_wear', 'skin',
})


def _parse_vec3(raw: object, max_abs: float = MAX_COORD) -> list[float] | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 3:
        return None
    out: list[float] = []
    for v in raw:
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            return None
        fv = float(v)
        if not math.isfinite(fv) or abs(fv) > max_abs:
            return None
        out.append(round(fv, 6))
    return out


def sanitize_selection(raw: object) -> dict | None:
    """Validates and normalizes a job's `selection` payload; returns None if absent or invalid."""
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

    raw_indices = raw.get('blenderIndices')
    if not isinstance(raw_indices, list) or not raw_indices or len(raw_indices) > MAX_INDICES:
        return None
    unique_indices: set[int] = set()
    for idx in raw_indices:
        if isinstance(idx, bool) or not isinstance(idx, int) or idx < 0 or idx > MAX_VERTEX_INDEX:
            return None
        unique_indices.add(idx)
    indices = sorted(unique_indices)

    out: dict = {
        'category': category,
        'bodyShape': body_shape,
        'object': obj_name,
        'blenderIndices': indices,
    }

    revision = raw.get('revision')
    if revision is not None:
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1 or revision > 100_000:
            return None
        out['revision'] = revision

    bounds = raw.get('bounds')
    if bounds is not None:
        if not isinstance(bounds, dict):
            return None
        bmin = _parse_vec3(bounds.get('min'))
        bmax = _parse_vec3(bounds.get('max'))
        if bmin is None or bmax is None or any(bmin[i] > bmax[i] for i in range(3)):
            return None
        out['bounds'] = {'min': bmin, 'max': bmax}

    centroid = raw.get('centroid')
    if centroid is not None:
        c = _parse_vec3(centroid)
        if c is None:
            return None
        out['centroid'] = c

    normal = raw.get('normal')
    if normal is not None:
        n = _parse_vec3(normal, max_abs=10.0)
        if n is None:
            return None
        length = math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
        if length < 1e-6:
            return None
        out['normal'] = [round(v / length, 6) for v in n]

    return out


def _clear_selection_dir(design: Path) -> None:
    """Removes design/selection/ without ever following an agent-planted symlink."""
    folder = Path(design) / SELECTION_DIR
    if os.path.lexists(folder):
        if folder.is_symlink() or not folder.is_dir():
            os.unlink(folder)
        else:
            shutil.rmtree(folder)


def write_selection(design: Path, raw_selection: object, as_user: str | None = AGENT_USER) -> dict | None:
    """Clears any prior selection folder, then writes sanitized selection to design/selection/selection.json."""
    _clear_selection_dir(design)
    sel = sanitize_selection(raw_selection)
    if sel is None:
        return None
    folder = Path(design) / SELECTION_DIR
    folder.mkdir(exist_ok=True)
    target = folder / 'selection.json'
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(sel, f, indent=2)
    if as_user and os.geteuid() == 0:
        subprocess.run(['chown', '-R', '-h', as_user, '--', str(folder)], check=False)
    return sel


def build_seam_safe_vertex_map(
    mesh_vertices: list[tuple[float, float, float]],
    loops: list[dict],
) -> dict:
    """Simulates glTF export splitting at UV seams and hard-normal discontinuities while stamping
    each emitted glTF vertex with its source Blender vertex index (`_BLENDER_VERTEX_INDEX`).

    Each loop dict has:
      - `vertex`: int (source Blender `mesh.vertices` index)
      - `normal`: tuple[float, float, float] (loop normal, may differ across hard edges)
      - `uv`: tuple[float, float] | None (loop UV, may differ across UV seams)

    Returns a dict with:
      - `positions`: list[tuple[float, float, float]]
      - `normals`: list[tuple[float, float, float]]
      - `blenderVertexIndex`: list[int] (one per emitted glTF vertex)
      - `loopToGltf`: list[int] (glTF vertex index for each input loop)
    """
    positions: list[tuple[float, float, float]] = []
    normals: list[tuple[float, float, float]] = []
    blender_vertex_index: list[int] = []
    loop_to_gltf: list[int] = []
    seen: dict[tuple, int] = {}

    for loop in loops:
        v_idx = int(loop['vertex'])
        if v_idx < 0 or v_idx >= len(mesh_vertices):
            raise IndexError(f'vertex index {v_idx} out of range (0..{len(mesh_vertices) - 1})')
        nx, ny, nz = loop['normal']
        uv = loop.get('uv')
        key = (
            v_idx,
            round(float(nx), 5), round(float(ny), 5), round(float(nz), 5),
            None if uv is None else (round(float(uv[0]), 6), round(float(uv[1]), 6)),
        )
        gltf_idx = seen.get(key)
        if gltf_idx is None:
            gltf_idx = len(positions)
            seen[key] = gltf_idx
            px, py, pz = mesh_vertices[v_idx]
            positions.append((float(px), float(py), float(pz)))
            normals.append((float(nx), float(ny), float(nz)))
            blender_vertex_index.append(v_idx)
        loop_to_gltf.append(gltf_idx)

    return {
        'positions': positions,
        'normals': normals,
        'blenderVertexIndex': blender_vertex_index,
        'loopToGltf': loop_to_gltf,
    }


def map_gltf_to_blender(gltf_indices: Iterable[int], blender_vertex_index: list[int]) -> list[int]:
    """Maps browser/glTF vertex indices (including seam/hard-normal duplicates) back to sorted unique Blender indices."""
    n = len(blender_vertex_index)
    out: set[int] = set()
    for idx in gltf_indices:
        if isinstance(idx, int) and not isinstance(idx, bool) and 0 <= idx < n:
            b_idx = blender_vertex_index[idx]
            if isinstance(b_idx, int) and b_idx >= 0:
                out.add(b_idx)
    return sorted(out)


def map_blender_to_gltf(blender_indices: Iterable[int], blender_vertex_index: list[int]) -> list[int]:
    """Inverse mapping: returns all glTF vertex indices that correspond to the given Blender vertex indices."""
    wanted = {idx for idx in blender_indices if isinstance(idx, int) and not isinstance(idx, bool) and idx >= 0}
    if not wanted:
        return []
    return [i for i, b_idx in enumerate(blender_vertex_index) if b_idx in wanted]


def stamp_blender_vertex_indices(mesh) -> str:
    """Stamps `_BLENDER_VERTEX_INDEX` (POINT domain INT attribute) onto a Blender mesh object's data block
    so glTF export preserves the original `mesh.vertices[i].index` across UV seam and split-normal duplication."""
    attrs = mesh.attributes
    existing = attrs.get(BLENDER_VERTEX_INDEX_ATTR)
    if existing is not None:
        attrs.remove(existing)
    attr = attrs.new(name=BLENDER_VERTEX_INDEX_ATTR, type='INT', domain='POINT')
    count = len(mesh.vertices)
    attr.data.foreach_set('value', list(range(count)))
    return BLENDER_VERTEX_INDEX_ATTR
