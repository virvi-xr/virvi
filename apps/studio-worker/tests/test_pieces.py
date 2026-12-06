import hashlib
import json
import os
import shutil
import subprocess

from conftest import FIXTURES
from studio_worker.instructions import closing
from studio_worker.pieces import check, collect, glbs_by_shape, new_hashes, read_switch

HAT = {'name': 'Neon Cap', 'description': 'A cap with a glowing visor', 'category': 'hat', 'hides': [],
       'replaces': [], 'tags': ['cyberpunk'], 'changeKind': 'new'}


def lay_out(design, category, glbs, meta):
    d = design / 'out' / category
    d.mkdir(parents=True)
    for g in glbs:
        shutil.copy(g, d / g.name)
    (d / 'piece.json').write_text(json.dumps(meta))
    return d


def cap(design):
    return lay_out(design, 'hat', sorted((FIXTURES / 'cap').glob('*.glb')), HAT)


def test_collects_pieces_and_runs_checker(tmp_path, skills):
    cap(tmp_path)
    pieces, proposal, error = collect(tmp_path, 'wearable', {})
    assert error is None and proposal is None
    assert [p.category for p in pieces] == ['hat']
    assert pieces[0].changed is True and pieces[0].meta['name'] == 'Neon Cap'
    assert pieces[0].checker['ran'] is True and pieces[0].checker['pass'] is True
    assert set(glbs_by_shape(pieces[0])) == {'male', 'female'}


def test_unchanged_piece_not_reported_changed(tmp_path, skills):
    d = cap(tmp_path)
    hashes = {'hat': {g.name: hashlib.sha256(g.read_bytes()).hexdigest() for g in d.glob('*.glb')}}
    pieces, _, error = collect(tmp_path, 'wearable', hashes)
    assert error is None and pieces[0].changed is False
    assert new_hashes(pieces) == hashes


def test_glb_outside_pieces_is_an_error(tmp_path):
    (tmp_path / 'out').mkdir()
    shutil.copy(FIXTURES / 'cap/neon_cap_male.glb', tmp_path / 'out/cap.glb')
    pieces, proposal, error = collect(tmp_path, 'wearable', {})
    assert pieces == [] and proposal is None
    assert 'out/cap.glb' in error


def test_proposal_is_read(tmp_path):
    (tmp_path / 'out').mkdir()
    slots = {'slots': [{'category': 'hat', 'recommended': True, 'reason': 'the visor is the idea'},
                       {'category': 'eyewear', 'recommended': False, 'reason': 'goggles would match'}]}
    (tmp_path / 'out/proposal.json').write_text(json.dumps(slots))
    pieces, proposal, error = collect(tmp_path, 'wearable', {})
    assert proposal == slots and pieces == [] and error is None


def test_checker_fail_is_recorded(tmp_path, skills):
    # 1346 triangles: fine for the jacket it is, over an earring's 500
    lay_out(tmp_path, 'earring', [FIXTURES / 'jacket.glb'], {**HAT, 'category': 'earring'})
    pieces, _, error = collect(tmp_path, 'wearable', {})
    assert error is None
    assert pieces[0].checker['pass'] is False and pieces[0].checker['failures'] >= 1


def test_emote_checker_runs(tmp_path, skills):
    lay_out(tmp_path, 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    pieces, _, error = collect(tmp_path, 'emote', {})
    assert error is None and pieces[0].checker['pass'] is True
    assert list(glbs_by_shape(pieces[0])) == ['unisex'] and glbs_by_shape(pieces[0])['unisex'].name == 'wave.glb'


OGG = b'OggS' + bytes(200)


def test_an_emote_keeps_its_sound(tmp_path):
    d = lay_out(tmp_path, 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    (d / 'fart.ogg').write_bytes(OGG)
    pieces, _, error = collect(tmp_path, 'emote', {}, run_checker=False)
    assert error is None
    assert [e.name for e in pieces[0].extras] == ['fart.ogg']
    assert 'fart.ogg' in new_hashes(pieces)['emote']


def test_a_new_sound_changes_the_emote(tmp_path):
    d = lay_out(tmp_path, 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    before = new_hashes(collect(tmp_path, 'emote', {}, run_checker=False)[0])
    (d / 'fart.ogg').write_bytes(OGG)
    assert collect(tmp_path, 'emote', before, run_checker=False)[0][0].changed is True


def test_an_emote_sound_is_checked(tmp_path):
    d = lay_out(tmp_path, 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    for files, words in (({'a.ogg': OGG, 'b.mp3': b'ID3' + bytes(9)}, '2 sound files'),
                         ({'a.wav': b'RIFF'}, '.mp3 or .ogg'),
                         ({'a.ogg': b'not audio'}, 'not ogg audio'),
                         ({'a.mp3': b'ID3' + bytes(3 * 1024 * 1024)}, '3 MB')):
        for f in d.iterdir():
            if f.suffix in ('.ogg', '.mp3', '.wav'):
                f.unlink()
        for name, data in files.items():
            (d / name).write_bytes(data)
        pieces, _, error = collect(tmp_path, 'emote', {}, run_checker=False)
        assert pieces == [] and words in error, (files.keys(), error)


def test_a_wearable_ignores_sound_files(tmp_path):
    d = cap(tmp_path)
    (d / 'x.ogg').write_bytes(OGG)
    pieces, _, error = collect(tmp_path, 'wearable', {}, run_checker=False)
    assert error is None and pieces[0].extras == []


def test_closing_asks_for_an_emote_sound_only_when_wanted():
    emote = closing('emote', None)
    assert 'out/emote/' in emote and '.ogg or .mp3' in emote and '--audio' in emote
    assert '.ogg or .mp3' not in closing('wearable', None)


def test_emote_checker_adds_the_leg_check(tmp_path, skills):
    lay_out(tmp_path, 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    fine = collect(tmp_path, 'emote', {})[0][0].checker
    assert '  PASS  legs apart' in fine['report']
    shutil.copy(FIXTURES / 'emote_legs/crossed_thighs.glb', tmp_path / 'out/emote/wave.glb')
    crossed = collect(tmp_path, 'emote', {})[0][0].checker
    line = next(l for l in crossed['report'].splitlines() if 'legs pass through each other' in l)
    assert line.startswith('  WARN  ') and 'wave.glb' in line and 'the thighs pass through each other at' in line
    warns = [l for l in crossed['report'].splitlines() if l.startswith('  WARN')]
    assert line in warns and crossed['warnings'] == len(warns)
    assert crossed['pass'] is True and crossed['failures'] == 0  # a warning: it still saves


def test_wearable_checker_has_no_leg_check(tmp_path, skills):
    cap(tmp_path)
    assert 'legs' not in collect(tmp_path, 'wearable', {})[0][0].checker['report']


def test_closing_names_the_slots_and_forbids_renders():
    text = closing('wearable', ['hat', 'eyewear'])
    for words in ('hat', 'eyewear', 'studio-preview', 'never render', '/opt/assets', 'piece.json'):
        assert words in text
    assert 'proposal.json' in closing('wearable', None)


def test_closing_asks_for_listing_fields_on_wearables_only():
    wearable = closing('wearable', ['hat'])
    assert '"rarity": "common" | "uncommon" | "rare" | "epic" | "legendary" | "exotic" | "mythic" | "unique"' in wearable
    assert 'listing-dcl-wearables' in wearable and 'at most 64 characters' in wearable
    emote = closing('emote', None)
    assert '"rarity"' not in emote and '"loop": true | false' in emote


def test_closing_has_emotes_pose_legs_with_ik_and_check_limb_overlaps():
    emote = closing('emote', None)
    for words in ('emotelib', "`leg`", "`reach`", 'limb_overlaps', 'left leg against right leg'):
        assert words in emote
    for other in (closing('wearable', ['hat']), closing('scene', None)):
        assert 'emotelib' not in other and 'limb_overlaps' not in other


def test_pieces_are_read_into_the_stage(tmp_path, skills):
    cap(tmp_path / 'design')
    pieces, _, error = collect(tmp_path / 'design', 'wearable', {}, stage=tmp_path / 'stage')
    assert error is None
    assert all(g.is_relative_to(tmp_path / 'stage') for g in pieces[0].glbs)  # root reads the agent's files once


def test_symlinked_glb_is_an_error(tmp_path):
    secret = tmp_path / 'environ'
    secret.write_text('STUDIO_WORKER_TOKEN=tok')
    d = tmp_path / 'design/out/hat'
    d.mkdir(parents=True)
    (d / 'piece.json').write_text(json.dumps(HAT))
    os.symlink(secret, d / 'hat_male.glb')
    pieces, _, error = collect(tmp_path / 'design', 'wearable', {}, stage=tmp_path / 'stage')
    assert pieces == [] and 'out/hat/hat_male.glb' in error and 'not a regular file' in error
    assert not list((tmp_path / 'stage').rglob('*.glb')) if (tmp_path / 'stage').exists() else True


def test_symlinked_piece_folder_is_an_error(tmp_path):
    real = tmp_path / 'elsewhere'
    lay_out(real, 'hat', sorted((FIXTURES / 'cap').glob('*.glb')), HAT)
    (tmp_path / 'design/out').mkdir(parents=True)
    os.symlink(real / 'out/hat', tmp_path / 'design/out/hat')
    pieces, _, error = collect(tmp_path / 'design', 'wearable', {})
    assert pieces == [] and 'out/hat' in error


def test_uppercase_glb_outside_pieces_is_an_error(tmp_path):
    (tmp_path / 'out').mkdir()
    shutil.copy(FIXTURES / 'cap/neon_cap_male.glb', tmp_path / 'out/CAP.GLB')
    pieces, _, error = collect(tmp_path, 'wearable', {})
    assert pieces == [] and 'out/CAP.GLB' in error


def test_grok_is_told_to_read_its_renders():
    grok, claude = closing('wearable', ['hat'], agent='grok'), closing('wearable', ['hat'], agent='claude')
    assert 'read_file' in grok and 'never from the preview' in grok
    assert 'read_file' not in claude
    assert 'read_file' in closing('emote', None, agent='grok')


def test_closing_for_a_scene_design_names_the_skills_folders_and_checks():
    text = closing('scene', None)
    for words in ('creating-dcl-buildings', 'creating-dcl-furnishings', 'out/building/', 'out/furniture_<name>/',
                  'at most one building and 12 furniture', 'route.json', 'layout.json', 'sittables.json',
                  'check_scene_model.py', 'check_walk.py', 'studio-preview', 'Blender 4.4'):
        assert words in text, words
    for words in ('rarity', 'check_wearable', 'proposal.json'):
        assert words not in text, words
    assert 'a few metres in front of the doorway' in text and 'its floor height' in text
    # its scope is buildings and furniture, so a cafe isn't declined as off-topic
    assert 'buildings, furniture and decor' in text
    assert 'wearables and emotes, and nothing else' not in text


def test_a_fifo_glb_is_an_error_not_a_hang(tmp_path):
    d = tmp_path / 'design/out/hat'
    d.mkdir(parents=True)
    (d / 'piece.json').write_text(json.dumps(HAT))
    os.mkfifo(d / 'hat_male.glb')
    pieces, _, error = collect(tmp_path / 'design', 'wearable', {}, stage=tmp_path / 'stage')
    assert pieces == [] and 'out/hat/hat_male.glb' in error and 'not a regular file' in error


def test_read_regular_caps_the_size(tmp_path):
    import pytest
    from studio_worker.pieces import UnsafeFile, read_regular
    (tmp_path / 'out').mkdir()
    big = tmp_path / 'out/big.glb'
    big.write_bytes(b'x' * 1000)
    assert read_regular(big) == b'x' * 1000 and read_regular(big, max_bytes=1000) == b'x' * 1000
    with pytest.raises(UnsafeFile, match='too large'):
        read_regular(big, max_bytes=999)


def test_glbs_outside_ignores_scratch_copies(tmp_path):
    """Working copies the agent keeps in scratch/ (references, experiments) aren't a misplaced export."""
    import time
    from studio_worker.pieces import glbs_outside
    since = time.time() - 1
    for rel in ('scratch/reference/cap_male.glb', 'models/cap.glb', 'out/hat/cap.glb'):
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b'glTF')
    assert [g.relative_to(tmp_path).as_posix() for g in glbs_outside(tmp_path, since)] == ['models/cap.glb']


def test_a_wearable_design_never_takes_an_emote_piece(tmp_path):
    # LIV-183: an emote built inside a wearable design was checked with the wearable checker and could never pass
    lay_out(tmp_path, 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    pieces, _, error = collect(tmp_path, 'wearable', {}, run_checker=False)
    assert pieces == [] and 'an emote can\'t go in a wearable design' in error


def test_an_emote_design_never_takes_a_wearable_piece(tmp_path):
    cap(tmp_path)
    pieces, _, error = collect(tmp_path, 'emote', {}, run_checker=False)
    assert pieces == [] and 'an emote goes in out/emote/' in error


def test_the_emote_checker_hears_the_sound(tmp_path, skills, monkeypatch):
    d = lay_out(tmp_path, 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    (d / 'fart.ogg').write_bytes(OGG)
    seen = []
    real = subprocess.run

    def spy(cmd, *a, **kw):
        seen.append(cmd)
        return real(cmd, *a, **kw)
    monkeypatch.setattr(subprocess, 'run', spy)
    collect(tmp_path, 'emote', {})
    cmd = next(c for c in seen if 'check_emote.py' in ' '.join(map(str, c)))
    assert cmd[cmd.index('--audio') + 1].endswith('fart.ogg')


def test_read_switch(tmp_path):
    (tmp_path / 'out').mkdir()
    assert read_switch(tmp_path, 'wearable') is None
    (tmp_path / 'out' / 'switch.json').write_text('{"kind": "emote"}')
    assert read_switch(tmp_path, 'wearable') == 'emote'
    assert read_switch(tmp_path, 'emote') is None  # already one
    assert read_switch(tmp_path, 'scene') is None  # scene designs never switch
    (tmp_path / 'out' / 'switch.json').write_text('{"kind": "scene"}')
    assert read_switch(tmp_path, 'wearable') is None
    (tmp_path / 'out' / 'switch.json').write_text('nope')
    assert read_switch(tmp_path, 'wearable') is None


def test_closing_says_how_to_switch_kinds():
    empty = ' '.join(closing('wearable', None).split())
    assert 'out/switch.json' in empty and '{"kind": "emote"}' in empty
    built = ' '.join(closing('wearable', None, has_pieces=True).split())
    assert 'out/switch.json' not in built and 'start a new emote design' in built
    assert '{"kind": "wearable"}' in ' '.join(closing('emote', None).split())
    assert 'switch' not in closing('scene', None).lower()


def test_closing_keeps_an_emotes_sound_on_edits():
    text = ' '.join(closing('emote', None).split())
    assert 'keep its sound' in text and 'With no sound asked for on a new emote, add none.' in text


def test_every_kind_refuses_sexually_explicit_content():
    # The Terms of Service (§2.2) say the Design Studio never makes sexually explicit content
    for kind in ('wearable', 'emote', 'scene'):
        text = closing(kind, None)
        assert 'sexually explicit' in text
        assert 'nudity' in text
        rule = text[text.index('sexually explicit') - 200:text.index('sexually explicit') + 300]
        assert 'out/declined.json' in rule


def test_invalid_category_folder_name_is_rejected(tmp_path):
    for bad in ('--category', 'bad name', 'UPPER'):
        design = tmp_path / bad.replace(' ', '_')
        lay_out(design, bad, [FIXTURES / 'cap/neon_cap_male.glb'], HAT)
        pieces, _, error = collect(design, 'wearable', {}, run_checker=False)
        assert pieces == [] and 'not a valid piece category folder name' in error


def test_read_switch_and_read_declined_ignore_symlinked_out_dir(tmp_path):
    from studio_worker.pieces import read_declined
    outside = tmp_path / 'outside'
    outside.mkdir()
    (outside / 'switch.json').write_text('{"kind": "emote"}')
    (outside / 'declined.json').write_text('{"reason": "off topic"}')
    design = tmp_path / 'design'
    design.mkdir()
    os.symlink(outside, design / 'out')
    assert read_switch(design, 'wearable') is None
    assert read_declined(design) is None


def test_collect_caps_oversized_piece_json(tmp_path, monkeypatch):
    from studio_worker import pieces as pieces_mod
    monkeypatch.setattr(pieces_mod, 'MAX_JSON_BYTES', 32)
    cap(tmp_path)
    pieces, _, error = collect(tmp_path, 'wearable', {}, run_checker=False)
    assert pieces == [] and 'too large' in error


def test_emote_sound_rejects_symlink(tmp_path):
    secret = tmp_path / 'secret.ogg'
    secret.write_bytes(OGG)
    d = lay_out(tmp_path / 'design', 'emote', [FIXTURES / 'wave.glb'], {**HAT, 'category': 'emote', 'loop': False})
    os.symlink(secret, d / 'linked.ogg')
    pieces, _, error = collect(tmp_path / 'design', 'emote', {}, run_checker=False)
    assert pieces == [] and 'not a regular file' in error

