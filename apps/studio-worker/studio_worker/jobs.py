"""The worker's job loop: restore the design's workspace, take jobs from Virvi's API until it has been idle for
STUDIO_IDLE_EXIT_SEC, then exit so the machine stops. See CONTRACT.md for the API.

A prompt job runs the agent, checks and renders what changed, uploads it, saves the workspace, and only then posts
its result. A render job renders a view of the workspace's current pieces (one piece's, or every piece worn together
for an emote view) and saves nothing. A finalize job builds
paid packages from Virvi's copies of the paid files (finalize.py) and saves nothing either.
"""
import copy
import dataclasses
import json
import mimetypes
import os
import re
import shutil
import sys
import tempfile
import time
import traceback
from dataclasses import asdict
from pathlib import Path
from typing import Callable, Mapping

from . import render as renderer
from . import scope
from .agent import Usage, run_agent, then
from . import emote_legs, restore, scene
from .api import Api, ApiError
from .config import AGENT_USER, DESIGN, skills_sha
from .finalize import Tools, finalize_job
from .instructions import closing, uploads_text
from .pieces import Piece, UnsafeFile, collect, glbs_by_shape, glbs_exported, glbs_outside, new_hashes, read_declined, read_regular, read_switch
from .preview_mesh import PreviewMeshError, build_clay_preview_glb
from .selection import write_selection
from .vertex_edit import VertexEditError, apply_vertex_deltas_to_glb, sanitize_vertex_edit
from .workspace import load_state, pack, prompt_with_context, save_state, state_dir, unpack

SOUND_TYPES = {'.mp3': 'audio/mpeg', '.ogg': 'audio/ogg'}

IDLE_EXIT_SEC = 600
# When this process started, as near as Python can tell: the boot event counts from here
STARTED = time.monotonic()
POLL_SEC = 2.0
DEFAULT_LIMITS = {'timeoutSec': 1500, 'maxTurns': 80, 'costCeilingUsd': 3.0}
TOUR_WATCHDOG_SEC = 900  # a walk-through is up to 480 frames: more than a spin's 36
# Sent to a Grok run that changed a piece without opening a single render (the reply goes to the user as usual)
LOOK_AGAIN = ('You changed a piece without looking at it. Run `studio-preview out/<category>` for each piece you '
              'changed and read every PNG it prints with read_file to see it. Fix whatever looks wrong: shape, size, '
              'where it sits on the head or body, clipping. Then reply to the user again in a few plain sentences.')
# Sent once to an emote run whose exported legs pass through each other (emote_legs); the reply goes to the user
LEGS_AGAIN_START = 'The legs in the emote you exported pass through each other'
MB = 1024 * 1024
# Decentraland's cap on an emote item, its model and sound together (check_emote.py's "GLB + audio"; Virvi checks it too)
EMOTE_ALLOWANCE_BYTES = 3 * MB
LEGS_PROGRESS = 'Fixing the legs: they pass through each other in the emote.'


def run_job(job: dict, client: Api, design: Path, render_fn: Callable = renderer.render,
            command: list[str] | None = None, as_user: str | None = AGENT_USER, tools: Tools | None = None,
            checker: Callable | None = None) -> dict:
    """Runs one job and posts its Result, which it also returns."""
    start = time.monotonic()
    result = {'jobId': job['jobId'], 'outcome': 'error', 'agent': job.get('agent'), 'model': job.get('model'),
              'skillsSha': skills_sha(), 'wallSec': None, 'tokens': None, 'costUsd': None, 'reply': '',
              'proposal': None, 'pieces': [], 'error': None, 'scope': None}
    try:
        if job.get('type') == 'render':
            _render_job(job, client, Path(design), render_fn, result)
        elif job.get('type') == 'edit':
            _edit_job(job, client, Path(design), render_fn, result)
        elif job.get('type') == 'finalize':
            with tempfile.TemporaryDirectory(prefix='studio-final-') as stage:
                finalize_job(job, client, render_fn, tools or Tools.real(), result, Path(stage))
        else:
            _prompt_job(job, client, Path(design), render_fn, command, as_user, result, checker or scope.check)
    except Exception as e:  # the result still goes out, so the design isn't left waiting
        result.update(outcome='error', error=f'worker: {type(e).__name__}: {e}')
        traceback.print_exc(file=sys.stderr)
    result['wallSec'] = round(time.monotonic() - start, 1)
    client.post_result(job['jobId'], result)
    return result


UPLOAD_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,80}')


def fetch_uploads(job, client, design: Path) -> list[dict]:
    """The owner's uploads the job lists, written fresh into design/uploads/ (what was there before goes, so a
    deleted upload leaves and nothing the agent left in the folder is followed). Returns the ones written."""
    folder = Path(design) / 'uploads'
    if os.path.lexists(folder):
        if folder.is_symlink() or not folder.is_dir():
            os.unlink(folder)
        else:
            shutil.rmtree(folder)
    got = []
    for u in job.get('uploads') or []:
        name = u.get('name') or ''
        if not UPLOAD_NAME.fullmatch(name) or '..' in name:
            print(f'[worker] skipped an upload with an odd name: {name!r}', file=sys.stderr)
            continue
        try:
            data = client.get_input(job['jobId'], u['path'])
        except ApiError as e:
            print(f'[worker] could not read upload {name}: {e}', file=sys.stderr)
            continue
        folder.mkdir(exist_ok=True)
        fd = os.open(folder / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
        got.append(u)
    return got


def _prompt_job(job, client, design, render_fn, command, as_user, result, checker):
    job_id, agent, kind = job['jobId'], job['agent'], job.get('kind', 'wearable')
    state_path = state_dir(design)
    state = load_state(state_path)
    check_cost = None
    if job.get('check'):  # only the user's own words are checked; the server's (Continue, fix the checks) never are
        _phase(client, job_id, 'screening')  # the off-topic check, before the agent
        v = checker(job['prompt'], kind, state.messages, [u.get('name') or '' for u in job.get('uploads') or []])
        check_cost = v.cost_usd
        if v.verdict == 'off_topic':  # the agent never runs, and nothing about the design changes
            result.update(outcome='off_topic', costUsd=v.cost_usd,
                          scope={'by': 'check', 'category': v.category, 'note': v.note})
            return
    fix = job.get('fixClipping')
    if fix:  # the agent starts from frames of the clipping, before it changes anything
        frames_error = _clipping_frames(design, kind, fix, render_fn, as_user)
        if frames_error:
            result['error'] = f'could not render the clipping frames: {frames_error}'
            return
        if fix.get('categories') is not None:  # confirms the frames wore only the selection
            result['worn'] = sorted(fix['categories'])
    saved = copy.deepcopy(state)
    try:
        out_fd = os.open(design / 'out', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        out_fd = None
    if out_fd is not None:
        try:
            for answered in ('proposal.json', 'declined.json', 'switch.json'):  # an earlier prompt's; don't read it as this one's
                try:
                    os.unlink(answered, dir_fd=out_fd)
                except FileNotFoundError:
                    pass
        finally:
            os.close(out_fd)
    totals = state.totals.get(agent)
    before = Usage(**totals) if totals else None
    uploads = fetch_uploads(job, client, design)
    selection = write_selection(design, job.get('selection') if kind == 'wearable' else None, as_user=as_user)
    words = job['prompt'] + (_clipping_text(design, kind, agent, fix) if fix else '')
    prompt = prompt_with_context(state, agent, words) + uploads_text(uploads) + \
        closing(kind, job.get('selectedSlots'), agent, job.get('lessons'), job.get('pricing'),
                has_pieces=bool(state.hashes), team_context=job.get('teamContext'), selection=selection)
    limits = {**DEFAULT_LIMITS, **{k: v for k, v in (job.get('limits') or {}).items() if v is not None}}

    _phase(client, job_id, 'building')
    started = time.time()
    run = run_agent(agent, job['model'], prompt, state.sessions.get(agent), before, limits,
                    lambda text: _send(client, job_id, {'type': 'progress', 'text': text}),
                    command=command, as_user=as_user, cwd=design)
    if agent == 'grok' and run.outcome == 'ok' and not run.images_viewed and glbs_exported(design, started) \
            and _left(limits, run):
        # It changed a piece without ever opening a render: send it back once to look, in the same session
        again = run_agent(agent, job['model'], LOOK_AGAIN, run.session, run.session_total, _left(limits, run),
                          lambda text: _send(client, job_id, {'type': 'progress', 'text': text}),
                          command=command, as_user=as_user, cwd=design)
        run = then(run, again)
    crossing = _crossing_legs(design, started) if kind == 'emote' and run.outcome == 'ok' and _left(limits, run) else None
    if crossing:  # once only: if the legs still cross, the emote saves with a WARN in its checker report
        _send(client, job_id, {'type': 'progress', 'text': LEGS_PROGRESS})
        kept = restore.snapshot(design)  # all of out/: collect reads every folder in it
        again = run_agent(agent, job['model'], _legs_again(crossing, agent), run.session, run.session_total,
                          _retry_limits(limits, _left(limits, run)), lambda text: _send(client, job_id, {'type': 'progress', 'text': text}),
                          command=command, as_user=as_user, cwd=design)
        if again.outcome == 'ok':
            run = then(run, again)
        else:  # the first run's emote stands, as if there had been no retry; the retry's usage still counts
            print(f'[worker] leg retry ended {again.outcome}: {again.error}; keeping the first export', file=sys.stderr)
            outcome, error = run.outcome, run.error
            if kept is not None:  # None: out/ wasn't a real folder, and collect rejects it anyway
                try:
                    restore.restore(design, kept, as_user)
                except Exception as e:  # out/ may be half put back: save nothing, but keep the cost
                    print(f'[worker] leg retry restore failed: {e!r}', file=sys.stderr)
                    outcome, error = 'error', f'could not put the emote back after the leg fix failed: {e}'
            run = dataclasses.replace(then(run, again), outcome=outcome, error=error, reply=run.reply)
    usage = run.usage
    cost = None if run.cost_usd is None and check_cost is None else round((run.cost_usd or 0) + (check_cost or 0), 6)
    result.update(reply=run.reply, costUsd=cost, tokens=usage and {
        'input': usage.input, 'cachedInput': usage.cached_input, 'cacheWrite': usage.cache_write,
        'output': usage.output})

    _phase(client, job_id, 'checking')
    with tempfile.TemporaryDirectory(prefix='studio-stage-') as stage:
        pieces, proposal, error = collect(design, kind, state.hashes, stage=Path(stage)) \
            if run.outcome == 'ok' else ([], None, None)
        changed = [p for p in pieces if p.changed]
        # LIV-183: the agent asked for the other kind of design and built nothing; Virvi switches it and asks again
        switch = read_switch(design, kind) if run.outcome == 'ok' and not changed and not proposal and not state.hashes else None
        declined = read_declined(design) if run.outcome == 'ok' and not changed and not proposal and not switch else None
        if run.outcome == 'ok' and not error and not changed and not proposal:
            elsewhere = glbs_outside(design, started)
            if elsewhere:
                error = 'GLBs exported outside out/<category>/: ' + ', '.join(
                    g.relative_to(design).as_posix() for g in elsewhere)
        if not error and not proposal:
            error = next((e for e in map(_emote_too_big, changed) if e), None)
        renders, fps, render_errors, uploaded = {}, {}, [], set()
        if changed and not proposal and not error:
            _phase(client, job_id, 'rendering')
            for p in changed:
                counts, rates, problem = {}, {}, None
                for view in _prompt_views(kind, p):
                    count, rate, problem = _render_and_upload(client, job_id, p, view, render_fn)
                    if problem and view['mode'] in ('orbit', 'scene-orbit'):
                        # Inspect is extra: the piece still saves, and Inspect asks for its ring when opened
                        print(f'[worker] {p.category}: Inspect ring not rendered: {problem[-300:]}', file=sys.stderr)
                        problem = None
                        continue
                    if problem:
                        break
                    counts.update(count)
                    rates.update(rate)
                if problem:  # not uploaded and not recorded: the next prompt sees it as changed and tries again
                    render_errors.append(f'{p.category}: {problem}')
                    continue
                _upload_piece(client, job_id, p)
                renders[p.category] = counts
                fps[p.category] = rates
                uploaded.add(p.category)

        _phase(client, job_id, 'saving')
        state.messages += [{'role': 'user', 'agent': agent, 'text': job['prompt']}]
        if run.reply:
            state.messages += [{'role': 'agent', 'agent': agent, 'text': run.reply}]
        if run.session:
            state.sessions[agent] = run.session
        if run.session_total:
            state.totals[agent] = asdict(run.session_total)
        state.last_agent = agent
        # only what reached Virvi counts as the design's current pieces
        state.hashes.update({c: h for c, h in new_hashes(pieces).items() if c in uploaded})
        save_state(state_path, state)
        try:
            client.put_workspace(pack(design, state_path))
        except ApiError as e:  # nothing may claim this revision is saved, here or in the next prompt
            save_state(state_path, saved)
            result.update(outcome='error', error=f'workspace save failed: {e}')
            return

        result['proposal'] = proposal
        result['pieces'] = [_piece_result(p, renders.get(p.category), p.category in uploaded, fps.get(p.category))
                            for p in pieces]
    if run.outcome != 'ok':
        result.update(outcome=run.outcome, error=run.error)
    elif error:
        result.update(outcome='error', error=error)
    elif switch:
        result.update(outcome='no_change', switchKind=switch)
    elif declined is not None:  # the agent stopped on a request that isn't design work
        result.update(outcome='declined', scope={'by': 'agent', 'category': 'other', 'note': declined})
    elif proposal:
        result['outcome'] = 'needs_input'
    elif render_errors:
        result.update(outcome='error', error='render failed: ' + '; '.join(render_errors))
    else:
        result['outcome'] = 'ok' if uploaded else 'no_change'


def _crossing_legs(design: Path, since: float) -> list[tuple[str, str]]:
    """[(out/emote/<name>.glb, what crosses)] for the emote GLBs this run exported whose legs pass through each other.
    The agent's files are read as regular files only, as collect reads them."""
    found = []
    for g in glbs_exported(design, since):
        if g.parent != design / 'out' / 'emote':
            continue
        try:
            r = emote_legs.check_bytes(read_regular(g, emote_legs.MAX_BYTES))
        except UnsafeFile:
            continue
        if r is not None and r.crossing:
            found.append((g.relative_to(design).as_posix(), r.describe()))
    return found


def _left(limits: dict, run) -> dict | None:
    """The prompt's limits with its cost ceiling cut to what the runs so far left of it; None when nothing is left.
    A follow-up run (Grok's look again, the leg retry) spends from the prompt's ceiling, not a fresh one."""
    ceiling = limits.get('costCeilingUsd') or DEFAULT_LIMITS['costCeilingUsd']
    left = ceiling - (run.cost_usd or 0)
    return {**limits, 'costCeilingUsd': left} if left > 0.01 else None


def _retry_limits(limits: dict, left: dict | None = None) -> dict:
    """The leg retry's own budget: half the prompt's time, turns and cost ceiling, and no more than is left of it."""
    half = {'timeoutSec': lambda v: v / 2, 'maxTurns': lambda v: max(1, int(v) // 2), 'costCeilingUsd': lambda v: v / 2}
    out = {k: half[k](v) if k in half and v else v for k, v in limits.items()}
    if left and out.get('costCeilingUsd'):
        out['costCeilingUsd'] = min(out['costCeilingUsd'], left['costCeilingUsd'])
    return out


def _legs_again(crossing: list[tuple[str, str]], agent: str) -> str:
    where = '; '.join(f'in {path}, {what}' for path, what in crossing)
    opener = 'read every PNG it prints with read_file' if agent == 'grok' else 'open the images it prints'
    return (f'{LEGS_AGAIN_START}: {where}. Fix the legs: pose them with emotelib\'s `leg` IK instead of rotating the '
            'leg bones by hand, and run `limb_overlaps` on every frame, left leg against right leg, until nothing '
            'overlaps (legs that touch on purpose rest against each other). Export over the same file, then run '
            f'`studio-preview out/emote` again and {opener} to look. Then reply to the user again in a few plain '
            'sentences.')


def _prompt_views(kind: str, piece: Piece | None = None) -> list[dict]:
    """What a prompt renders for each changed piece: the on-avatar spin, and for a wearable the Inspect ring (the rest
    of the sphere is a render job Virvi queues behind it). A scene piece: the Inspect ring, after the Scale turn for
    furniture; a building's walk-through is a set render Virvi queues."""
    if kind == 'scene':
        ring = {'mode': 'scene-orbit', 'ring': True}
        return [ring] if piece is not None and piece.meta.get('kind') == 'building' else [{'mode': 'scale'}, ring]
    if kind == 'emote':
        return [{'bodyShape': 'male', 'outfit': 'default', 'emote': None, 'mode': 'emote'}]
    return [{'bodyShape': 'male', 'outfit': 'default', 'emote': None, 'mode': 'spin'},
            {'bodyShape': 'male', 'outfit': 'default', 'emote': None, 'mode': 'orbit', 'ring': True}]


def _worn(pieces: list[Piece]) -> list[dict]:
    return [{'category': p.category, 'glbs': glbs_by_shape(p), 'meta': p.meta} for p in pieces]


def _chosen(pieces: list[Piece], categories) -> list[Piece]:
    """Finalize's selection (`categories`): only those pieces are worn. None wears every piece."""
    return pieces if categories is None else [p for p in pieces if p.category in categories]


EMOTE_NAME = re.compile(r'[A-Za-z0-9_-]{1,64}')


def _clipping_frames(design, kind, fix, render_fn, as_user) -> str | None:
    """Writes 16 frames of the reported emote, every piece worn, to review/clipping/<emote>/. Returns an error."""
    emote = fix.get('emote') if isinstance(fix, dict) else None
    if not isinstance(emote, str) or not EMOTE_NAME.fullmatch(emote):
        return f'invalid emote name: {emote!r}'
    review_dir = design / 'review'
    clipping_dir = review_dir / 'clipping'
    for parent in (review_dir, clipping_dir):
        if os.path.lexists(parent) and (parent.is_symlink() or not parent.is_dir()):
            os.unlink(parent)
    out = clipping_dir / emote
    if os.path.lexists(out):
        if out.is_symlink() or not out.is_dir():
            os.unlink(out)
        else:
            shutil.rmtree(out)
    with tempfile.TemporaryDirectory(prefix='studio-stage-') as stage:
        pieces, _, error = collect(design, kind, {}, run_checker=False, stage=Path(stage))
        pieces = _chosen(pieces, fix.get('categories'))
        if error or not pieces:
            return error or 'the design has no pieces'
        r = render_fn(_worn(pieces), {'bodyShape': fix['bodyShape'], 'outfit': fix['outfit'],
                                      'emote': emote, 'mode': 'walk', 'sample': renderer.EMOTE_SAMPLE}, out)
    if not r['ok']:
        return r['error']
    if as_user:
        import subprocess
        subprocess.run(['chown', '-R', '-h', as_user, '--', str(review_dir)], check=False)
    return None


def _clipping_text(design, kind, agent, fix) -> str:
    chosen = fix.get('categories')
    folders = ' '.join(f'out/{d.name}' for d in sorted((design / 'out').iterdir()) if d.is_dir() and
                       (d / 'piece.json').exists() and (chosen is None or d.name in chosen)) \
        if (design / 'out').is_dir() else 'out/<category>'
    opener = 'open every one with read_file' if agent == 'grok' else 'open every one'
    return (f"\nFrames of the clipping are in review/clipping/{fix['emote']}/: {opener} before you change anything, "
            f"and after your fix run studio-preview {folders} --emote {fix['emote']} --body {fix['bodyShape']} "
            f"--outfit {fix['outfit']} and open those frames to check it.")


def _edit_job(job, client, design, render_fn, result):
    """Applies a free manual vertex edit (LIV-179 Phase 2) directly to a wearable piece's GLB in rest pose,
    runs the wearable checker, renders views, uploads piece + clay preview, and saves the workspace."""
    job_id = job['jobId']
    kind = job.get('kind', 'wearable')
    if kind != 'wearable':
        result['error'] = 'manual vertex edits are only supported on wearable designs'
        return
    edit = sanitize_vertex_edit(job.get('vertexEdit'))
    if not edit:
        result['error'] = 'invalid vertexEdit payload'
        return
    category, body_shape = edit['category'], edit['bodyShape']
    piece_dir = design / 'out' / category
    if os.path.islink(design / 'out') or os.path.islink(piece_dir) or not piece_dir.is_dir():
        result['error'] = f'no piece folder out/{category}/'
        return
    glbs = sorted(g for g in piece_dir.iterdir() if g.suffix.lower() == '.glb' and not g.is_symlink())
    if not glbs:
        result['error'] = f'no GLB in out/{category}/'
        return
    exact = next((g for g in glbs if g.name.lower().endswith(f'_{body_shape}.glb')), None)
    unisex = next((g for g in glbs if not re.search(r'_(male|female)\.glb$', g.name, re.I)), None)
    target_glb = exact or unisex
    if target_glb is None:
        result['error'] = f'no {body_shape} GLB in out/{category}/'
        return

    _phase(client, job_id, 'building')
    _send(client, job_id, {'type': 'progress', 'text': f'Applying manual vertex edit to {category} ({body_shape})...'})
    state_path = state_dir(design)
    state = load_state(state_path)
    saved = copy.deepcopy(state)
    original_glb = target_glb.read_bytes()
    piece_json_path = piece_dir / 'piece.json'
    original_piece_json = piece_json_path.read_bytes() if piece_json_path.is_file() and not piece_json_path.is_symlink() else None
    try:
        updated_glb, moved = apply_vertex_deltas_to_glb(original_glb, edit['deltas'], target_object=edit['object'])
    except VertexEditError as e:
        result['error'] = f'vertex edit failed: {e}'
        return

    target_glb.write_bytes(updated_glb)
    if original_piece_json is not None:
        try:
            meta = json.loads(original_piece_json.decode('utf-8'))
            if isinstance(meta, dict):
                meta['changeKind'] = 'design'
                piece_json_path.write_text(json.dumps(meta, indent=2))
        except Exception:
            pass

    _phase(client, job_id, 'checking')
    with tempfile.TemporaryDirectory(prefix='studio-stage-') as stage:
        pieces, _, error = collect(design, 'wearable', state.hashes, stage=Path(stage))
        changed = [p for p in pieces if p.changed]
        if error or not changed:
            target_glb.write_bytes(original_glb)
            if original_piece_json is not None:
                piece_json_path.write_bytes(original_piece_json)
            result['error'] = error or 'manual vertex edit produced no change'
            return

        _phase(client, job_id, 'rendering')
        renders, fps, render_errors, uploaded = {}, {}, [], set()
        for p in changed:
            counts, rates, problem = {}, {}, None
            for view in _prompt_views('wearable', p):
                count, rate, problem = _render_and_upload(client, job_id, p, view, render_fn)
                if problem and view['mode'] == 'orbit':
                    print(f'[worker] {p.category}: Inspect ring not rendered: {problem[-300:]}', file=sys.stderr)
                    problem = None
                    continue
                if problem:
                    break
                counts.update(count)
                rates.update(rate)
            if problem:
                render_errors.append(f'{p.category}: {problem}')
                continue
            _upload_piece(client, job_id, p)
            renders[p.category] = counts
            fps[p.category] = rates
            uploaded.add(p.category)

        if render_errors or not uploaded:
            target_glb.write_bytes(original_glb)
            if original_piece_json is not None:
                piece_json_path.write_bytes(original_piece_json)
            result['error'] = '; '.join(render_errors) or 'render failed after manual edit'
            return

        _phase(client, job_id, 'saving')
        reply = f'Applied manual vertex edit to {category} ({moved} vertices updated).'
        state.messages += [{'role': 'agent', 'agent': 'studio', 'text': reply}]
        state.hashes.update({c: h for c, h in new_hashes(pieces).items() if c in uploaded})
        save_state(state_path, state)
        try:
            client.put_workspace(pack(design, state_path))
        except ApiError as e:
            save_state(state_path, saved)
            target_glb.write_bytes(original_glb)
            if original_piece_json is not None:
                piece_json_path.write_bytes(original_piece_json)
            result.update(outcome='error', error=f'workspace save failed: {e}')
            return

        result.update(
            outcome='ok',
            costUsd=0.0,
            reply=reply,
            pieces=[_piece_result(p, renders.get(p.category), p.category in uploaded, fps.get(p.category)) for p in pieces],
        )


def _render_job(job, client, design, render_fn, result):
    spec, kind = job['render'], job.get('kind', 'wearable')
    with tempfile.TemporaryDirectory(prefix='studio-stage-') as stage:
        pieces, _, error = collect(design, kind, {}, run_checker=False, stage=Path(stage))
        if error:
            result['error'] = error
            return
        if spec.get('set') and spec.get('tour'):
            _tour_render(job, client, pieces, render_fn, result)
            return
        if spec.get('set'):
            _set_render(job, client, pieces, spec, render_fn, result)
            return
        wanted = {p.category: p for p in pieces}
        missing = [c for c in spec['categories'] if c not in wanted]
        if missing:
            result['error'] = f'no piece for {", ".join(missing)}'
            return
        view = {'bodyShape': spec.get('bodyShape') or 'male', 'outfit': spec.get('outfit') or 'default',
                'emote': spec.get('emote'), 'mode': 'emote' if kind == 'emote' else 'spin'}
        if kind == 'scene':
            view = {'mode': 'scene-orbit', 'ring': bool(spec.get('ring'))} if spec.get('mode') == 'orbit' else {'mode': 'scale'}
        elif spec.get('mode') == 'orbit' and kind != 'emote':
            view = {**view, 'outfit': 'default', 'emote': None, 'mode': 'orbit', 'ring': bool(spec.get('ring'))}
        _phase(client, job['jobId'], 'rendering')
        problems = []
        for category in spec['categories']:
            count, rate, problem = _render_and_upload(client, job['jobId'], wanted[category], view, render_fn)
            result['pieces'].append({'category': category, 'renders': count, **({'fps': rate} if rate else {})})
            if problem:
                problems.append(f'{category}: {problem}')
    result.update(outcome='error' if problems else 'ok', error='; '.join(problems) or None)


def _tour_render(job, client, pieces, render_fn, result):
    """A building's walk-through with its furniture placed from layout.json: renders/set/tour/."""
    building = next((p for p in pieces if p.category == 'building'), None)
    if building is None:
        result['error'] = 'a walk-through needs the building (out/building/)'
        return
    extras = {e.name: e for e in building.extras}
    if 'route.json' not in extras:
        result['error'] = 'out/building/route.json is missing: there is no walk-through to follow'
        return
    placed, warnings = scene.layout_items(extras['layout.json'], {p.category: p for p in pieces}) \
        if 'layout.json' in extras else ([], [])
    worn = [{'category': 'building', 'glbs': glbs_by_shape(building), 'meta': building.meta, 'at': None}]
    worn += [{'category': i['piece'].category, 'glbs': glbs_by_shape(i['piece']), 'meta': i['piece'].meta,
              'at': {'x': i['x'], 'z': i['z'], 'yaw': i['yaw']}} for i in placed]
    from . import scene_render
    place = [(next(iter(w['glbs'].values())), w['at']['x'], w['at']['z'], w['at']['yaw']) for w in worn[1:]]
    path = scene_render.tour_path(building.glbs[0], json.loads(extras['route.json'].read_text()), place)
    _phase(client, job['jobId'], 'rendering')
    with tempfile.TemporaryDirectory() as tmp:
        r = render_fn(worn, {'mode': 'tour', 'path': path}, Path(tmp) / 'tour', watchdog_sec=TOUR_WATCHDOG_SEC)
        if not r['ok']:
            result['error'] = r['error']
            return
        for i, frame in enumerate(r['frames']):
            client.put_file(job['jobId'], f'renders/set/tour/{i:03d}{frame.suffix}', frame.read_bytes(),
                            mimetypes.guess_type(frame.name)[0] or 'image/webp')
    result.update(outcome='ok', set={'viewKey': 'tour', 'frames': len(r['frames']), 'fps': r.get('fps')},
                  **({'warnings': warnings} if warnings else {}))


def _set_render(job, client, pieces, spec, render_fn, result):
    """Every piece (or Finalize's selection) worn together, walking round once through the emote (or, with an `angle`,
    playing it from that side): renders/set/<viewKey>/."""
    pieces = _chosen(pieces, spec.get('categories'))
    if not pieces:
        result['error'] = 'the design has no pieces'
        return
    view = {'bodyShape': spec.get('bodyShape') or 'male', 'outfit': spec.get('outfit') or 'default',
            'emote': spec.get('emote') or 'own', 'mode': 'walk'}
    if spec.get('angle') is not None:  # the emote from one side, the camera still
        if spec['angle'] not in renderer.PLAY_ANGLES:
            result['error'] = f"unknown angle {spec['angle']!r}"
            return
        view = {**view, 'mode': 'play', 'angle': spec['angle']}
    key = view_key(view)
    _phase(client, job['jobId'], 'rendering')
    with tempfile.TemporaryDirectory() as tmp:
        r = render_fn(_worn(pieces), view, Path(tmp) / key)
        if not r['ok']:
            result['error'] = r['error']
            return
        for i, frame in enumerate(r['frames']):
            client.put_file(job['jobId'], f'renders/set/{key}/{i:03d}{frame.suffix}', frame.read_bytes(),
                            mimetypes.guess_type(frame.name)[0] or 'image/webp')
    result.update(outcome='ok', set={'viewKey': key, 'frames': len(r['frames']), 'fps': r.get('fps')})
    if spec.get('categories') is not None:  # confirms only the selection was worn
        result['worn'] = sorted(spec['categories'])


def view_key(view: dict) -> str:
    if view['mode'] == 'scene-orbit':
        return 'orbit-scene'
    if view['mode'] in ('scale', 'tour'):
        return view['mode']
    if view['mode'] == 'orbit':
        return f"orbit-{view['bodyShape']}"
    return '-'.join([view['mode'], view['bodyShape'], view['outfit']] + ([view['emote']] if view.get('emote') else [])
                    + ([view['angle']] if view['mode'] == 'play' else []))


def _emote_too_big(piece: Piece) -> str | None:
    """Why a changed emote can't ship: its biggest GLB and its sound over the allowance. Never uploaded, it stays
    changed, so the next prompt checks it again."""
    if piece.category != 'emote':
        return None
    sound = sum(e.stat().st_size for e in piece.extras if e.suffix.lower() in SOUND_TYPES)
    total = max((g.stat().st_size for g in piece.glbs), default=0) + sound
    if total <= EMOTE_ALLOWANCE_BYTES:
        return None
    return f"the emote and its sound came to {total / MB:.1f} MB, over Decentraland's 3 MB limit for an emote"


def _render_and_upload(client, job_id, piece: Piece, view, render_fn) -> tuple[dict, dict, str | None]:
    """Renders one piece's view and uploads its frames: ({view key: frames}, {view key: fps} when it has one, error)."""
    key = view_key(view)
    with tempfile.TemporaryDirectory() as tmp:
        r = render_fn([{'category': piece.category, 'glbs': glbs_by_shape(piece), 'meta': piece.meta}], view,
                      Path(tmp) / key)
        if not r['ok']:
            blank = r.get('blankFrame')
            if blank and Path(blank['path']).is_file():
                # kept privately (only render frames reach the browser) so a blank view can be looked into
                path = f"checks/{piece.category}/{key}-blank-{blank['index']:03d}.png"
                try:
                    client.put_file(job_id, path, Path(blank['path']).read_bytes(), 'image/png')
                except ApiError as e:  # a clue for later, never worth failing the prompt over
                    return {key: 0}, {}, f"{r['error']} (frame {blank['index']}, not kept: {e})"
                return {key: 0}, {}, f"{r['error']} (frame {blank['index']}, kept as {path})"
            return {key: 0}, {}, r['error']
        for i, frame in enumerate(r['frames']):
            client.put_file(job_id, f'renders/{piece.category}/{key}/{i:03d}{frame.suffix}', frame.read_bytes(),
                            mimetypes.guess_type(frame.name)[0] or 'image/webp')
    return {key: len(r['frames'])}, ({key: r['fps']} if r.get('fps') else {}), None


def _upload_piece(client, job_id, piece: Piece) -> None:
    for f in piece.glbs + [piece.glbs[0].parent / 'piece.json']:
        client.put_file(job_id, f'pieces/{piece.category}/{f.name}', f.read_bytes(),
                        'model/gltf-binary' if f.suffix == '.glb' else 'application/json')
    for e in piece.extras:  # a scene piece's JSON, an emote's sound
        client.put_file(job_id, f'pieces/{piece.category}/{e.name}', e.read_bytes(),
                        SOUND_TYPES.get(e.suffix.lower(), 'application/json'))
    # LIV-179: untextured clay preview meshes for wearable vertex selection (best effort on synthetic test fixtures
    # or servers that predate previews/ upload support — the server can also strip pieces/ on the fly)
    if piece.category != 'emote' and piece.category != 'building' and not piece.category.startswith('furniture_'):
        for shape, glb_path in glbs_by_shape(piece).items():
            try:
                clay = build_clay_preview_glb(Path(glb_path).read_bytes())
                client.put_file(job_id, f'previews/{piece.category}/{shape}.glb', clay, 'model/gltf-binary')
            except (PreviewMeshError, OSError, ApiError) as e:
                print(f'[worker] {piece.category}/{shape} clay preview skipped: {e}', file=sys.stderr)
    client.put_file(job_id, f'checks/{piece.category}.txt', piece.checker.get('report', '').encode(), 'text/plain')


def _piece_result(p: Piece, renders: dict | None, uploaded: bool, fps: dict | None = None) -> dict:
    files = [f'pieces/{p.category}/{f.name}' for f in p.glbs + p.extras] + [f'pieces/{p.category}/piece.json',
                                                                            f'checks/{p.category}.txt']
    return {'category': p.category, 'changed': p.changed, 'changeKind': p.meta.get('changeKind'), 'meta': p.meta,
            'checker': {k: p.checker.get(k) for k in ('pass', 'failures', 'warnings', 'triangles')},
            'files': files if uploaded else [], 'renders': renders or {}, **({'fps': fps} if fps else {})}


def _phase(client, job_id, phase):
    _send(client, job_id, {'type': 'phase', 'phase': phase})


def _send(client, job_id, event):
    """Progress is best effort: a dropped event never fails the job."""
    try:
        client.event(job_id, event)
    except ApiError as e:
        print(f'event not sent: {e}', file=sys.stderr)


def _boot_seconds(env: Mapping[str, str], started: float | None, now: float) -> float:
    if started is None:
        try:
            return round(max(0.0, time.time() - float(env['STUDIO_BOOT_AT'])), 1)
        except (KeyError, ValueError):
            started = STARTED
    return round(max(0.0, now - started), 1)


def main(env: Mapping[str, str] | None = None, design: Path | None = None, poll_sec: float = POLL_SEC,
         started: float | None = None, **run_kwargs) -> int:
    """`started`: when the worker started (monotonic), for the boot event. By default, when the image's entrypoint
    began (STUDIO_BOOT_AT, epoch seconds), else when this module was imported."""
    env = os.environ if env is None else env
    design = Path(design or DESIGN)
    client = Api(env['VIRVI_API_URL'], env['STUDIO_WORKER_TOKEN'], env['STUDIO_DESIGN_ID'])
    idle_exit = float(env.get('STUDIO_IDLE_EXIT_SEC', IDLE_EXIT_SEC))
    data = client.get_workspace()
    if data:
        unpack(data, design, state_dir(design))
    design.mkdir(parents=True, exist_ok=True)
    print(f'studio worker: design {client.design}, workspace {"restored" if data else "new"}', file=sys.stderr)
    idle_since = time.monotonic()
    # Start to first poll (boot and workspace restore), sent once, with the first job this process takes
    boot = {'type': 'boot', 'seconds': _boot_seconds(env, started, idle_since), 'restored': bool(data)}
    while True:
        try:
            job = client.next_job()
        except ApiError as e:
            print(f'polling failed: {e}', file=sys.stderr)
            job = None
        if job:
            print(f"job {job['jobId']} ({job.get('type')}) started", file=sys.stderr)
            if boot:
                _send(client, job['jobId'], boot)
                boot = None
            try:
                result = run_job(job, client, design, **run_kwargs)
            except ApiError as e:  # the result itself couldn't be posted; the API times the job out
                print(f"job {job['jobId']}: result not posted: {e}", file=sys.stderr)
                idle_since = time.monotonic()
                continue
            print(f"job {job['jobId']} -> {result['outcome']}" + (f": {result['error']}" if result['error'] else ''),
                  file=sys.stderr)
            idle_since = time.monotonic()
            continue
        if time.monotonic() - idle_since >= idle_exit:
            print(f'idle for {idle_exit:.0f}s, exiting', file=sys.stderr)
            return 0
        time.sleep(poll_sec)
