# Studio worker contract

How a studio worker machine talks to Virvi's API. This file is the source of truth: `studio_worker/api.py` is the
worker's side, `tests/fake_api.py` implements Virvi's side for tests, and the server routes (Plan 3) implement it for
real.

One machine works on one design. It restores the design's workspace, takes that design's jobs one at a time, and
exits after `STUDIO_IDLE_EXIT_SEC` with no job, which stops the machine. The worker always pulls; Virvi never calls
the machine. Virvi may start the machine before there is a job (when someone starts typing a prompt), so a worker can
boot, restore, and poll for a while before its first job, or exit idle without one.

## Machine environment

| Variable | Meaning |
|---|---|
| `VIRVI_API_URL` | Virvi's API origin, such as `https://api.virvi.io`. Its host is added to the proxy allowlist. |
| `STUDIO_WORKER_TOKEN` | Bearer token scoped to this one design. Never handed to an agent, never logged. |
| `STUDIO_DESIGN_ID` | The design this machine works on. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY` | Fly secrets, held by the key proxy alone. The agents get a placeholder and talk to it on loopback. |
| `STUDIO_IDLE_EXIT_SEC` | Seconds with no job before the worker exits. Default 600. |

## Endpoints

All under `$VIRVI_API_URL/api/studio/worker`, with `Authorization: Bearer $STUDIO_WORKER_TOKEN`. A token for another
design gets 403. Path segments are URL-encoded.

| Call | Body | Answers |
|---|---|---|
| `GET /designs/{designId}/workspace` | | 200 with the workspace tar.gz, or 404 for a new design |
| `PUT /designs/{designId}/workspace` | the workspace tar.gz (`application/gzip`) | 2xx |
| `GET /designs/{designId}/jobs/next` | | 200 with a Job, or 204 when there is none. Handing out a job marks it taken. |
| `POST /jobs/{jobId}/events` | an Event (JSON) | 2xx |
| `PUT /jobs/{jobId}/files/{path}` | the file's raw bytes, with its content type | 2xx |
| `GET /jobs/{jobId}/inputs/{path}` | | 200 with the file's bytes. Only for a taken job, and only for the paths it lists: a finalize job's piece files, a prompt job's `uploads`. |
| `POST /jobs/{jobId}/result` | a Result (JSON) | 2xx; the job is finished |

The worker retries a call 3 times on a 5xx or connection error. It retries the result `POST` until it succeeds or
10 minutes pass. A 4xx is never retried. Virvi should time out a taken job that has no result after the job's
`limits.timeoutSec` plus 15 minutes.

### Workspace

A gzip tar with two top-level folders:

- `design/`: the agent's working files, `out/`, and the agents' session homes (`.claude-home/`, `.codex-home/`, `.grok-home/`). The
  agent owns this folder and can write anything in it.
- `state/`: the worker's own records, `state.json` (the conversation, sessions, running usage and the hashes of the
  pieces Virvi has). It lives outside the agent's reach, so an agent can't change what it's charged or what counts as
  changed.

Only regular files and folders are stored: a symlink the agent made is left out, and the worker refuses a workspace
holding links, absolute paths or `..`. The skills come from the image, never from a workspace. Virvi stores the
workspace as an opaque blob, privately.

### Files

| Path | What | Who may see it |
|---|---|---|
| `pieces/<category>/<name>_male.glb`, `_female.glb` or `<name>.glb` | a piece's GLBs | paid downloads only |
| `pieces/<category>/piece.json` | the piece's settings, as below | Virvi only |
| `pieces/emote/<name>.ogg` or `.mp3` | an emote's sound (at most one; GLB and sound 3 MB at most) | the previews, through a signed link; paid downloads |
| `checks/<category>.txt` | the skills checker's full report | Virvi only |
| `checks/<category>/<viewKey>-blank-<nnn>.png` | the frame a render stopped on as blank (that view has no frames) | Virvi only |
| `renders/<category>/<viewKey>/<nnn>.webp` | render frames, `000` up | the browser |
| `renders/set/<viewKey>/<nnn>.webp` | an emote view's frames, every piece worn together | the browser |
| `previews/<category>/<bodyShape>.glb` | untextured clay preview mesh (UVs/materials/textures/skins stripped, positions quantized, `_BLENDER_VERTEX_INDEX` per vertex) | design members only, via short-lived signed leak-traced URLs |
| `final/<category>/package.zip` | a paid revision's package (finalize jobs only, and the only file they upload) | paid downloads only |

Render frames are the only files the browser ever receives. A `viewKey` is `<mode>-<bodyShape>-<outfit>`, plus
`-<emote>` when the view plays a base emote: `spin-male-default`, `spin-female-outfit-2-dance`,
`emote-male-default`. An `emote-…` view (an emote design's On avatar) steps the emote once through at 12 frames a
second, the camera still, at most 72 frames (a longer emote's `fps` is lower), and reports its `fps`. Two modes differ:

- `orbit-<bodyShape>` (Inspect): the item alone, no avatar, from every angle. Frame `r * 24 + c` is column `c` (15°
  steps round from the front) of row `r`, the rows being camera elevations 90°, 60°, 120°, 30° and 150° (90° is eye
  level, 0° straight down). Frame 120 looks straight down and 121 straight up: 122 frames. A ring is frames 0–23
  only.
- `walk-<bodyShape>-<outfit>-<emote>` (an emote view, under `renders/set/`): the emote stepped through its timeline
  at 24 frames a second while the camera turns once round, over at least 4 s (a short emote loops) and at most 120
  frames. `<emote>` is `own` for an emote design's own animation.
- `play-<bodyShape>-<outfit>-own-<angle>` (an emote design's play view, under `renders/set/`): the emote stepped once
  through its timeline with the camera still, from the `front`, `side` (turned a quarter, as a look's `right`) or
  `back`, at 12 frames a second and at most 72 frames (a longer emote's `fps` is lower).

## Job

```json
{
  "jobId": "job_123",
  "type": "prompt",
  "kind": "wearable",
  "agent": "claude",
  "model": "claude-opus-5-5",
  "prompt": "a neon cap with a glowing visor",
  "selectedSlots": ["hat"],
  "limits": {"timeoutSec": 1500, "maxTurns": 80, "costCeilingUsd": 3.0},
  "render": null
}
```

- `type`: `"prompt"` runs the agent; `"edit"` applies a free manual vertex edit (`vertexEdit`) to a wearable piece's
  GLB in rest pose, checks, renders, and saves a normal revision (no agent runs, `costUsd: 0`); `"render"` renders a
  view of the current pieces; `"finalize"` builds the package of a paid revision of each listed piece, from that
  revision's own files (read with `inputs`, never the workspace), and saves no workspace.
- `kind`: `"wearable"` or `"emote"`.
- `agent`: `"claude"`, `"codex"` or `"grok"`; `model`: the model id the agent runs (`claude-opus-5-5`, `gpt-6.1-sol`,
  `grok-4.7`). Both are null on a render or finalize job.
- `selectedSlots`: the categories to build, or null when the user hasn't chosen yet. With null, the agent may answer
  with a slot proposal instead of building.
- `limits`: defaults `timeoutSec` 1500, `maxTurns` 80 (Virvi sends 150 for Grok, which counts each tool call as a
  turn), `costCeilingUsd` 3.0. Every agent is stopped once its running cost passes the ceiling: the key proxy prices
  each response that passes through it (calls the agent makes outside its CLI included), refuses requests once the run
  reaches its ceiling, and the run is charged the larger of that and its CLI's own figure. Claude and Grok are also
  stopped on their CLI's streamed cost. A follow-up run within the prompt (Grok's look again, the leg retry) spends
  from what is left of the ceiling. Codex has no turn limit.
- `uploads`, on a prompt job: the files the owner uploaded for the design, `[{"path": "uploads/<id>/<name>", "name":
  str, "kind": "image" | "model" | "audio"}]` (empty when there are none). Images are PNG, JPEG or WebP (Virvi turns
  other formats into PNG); models are GLB, VRM, FBX, OBJ, STL or .blend; sounds are MP3, OGG, WAV or M4A as uploaded
  (up to 15 MB: the agent re-encodes one it ships with an emote). The worker reads each through `inputs` into the
  workspace's `uploads/<name>` before the agent runs, replacing what was there, and the prompt names them. The folder
  is never saved with the workspace.
- `check`, on a prompt job: true when `prompt` is the user's own words. The worker then runs the scope check (Claude
  Haiku, `studio_worker/scope.py`) before anything else, and an off-topic message ends the job as `off_topic` without
  running the agent. False or missing for the server's own text (Continue, fixing the checks), which is never checked.
- `render`, on a render job: `{"categories": ["hat"], "bodyShape": "male"|"female", "outfit": "default"|"outfit-2"|
  "outfit-3", "emote": null|"idle"|"wave"|"dance"|"clap"|"walk"|"run"|"jump"}`. A wearable view is a 36-frame spin;
  an emote design's view is 36 frames through its animation. An outfit is a base avatar made for the body shape
  being rendered (`config.OUTFITS`), so each body keeps its own hair, face and clothes. Two more shapes:
  - `{"categories": ["hat"], "bodyShape", "mode": "orbit", "ring": bool}`: a wearable's Inspect view, `orbit-<shape>`,
    122 frames (24 with `ring`).
  - `{"set": true, "bodyShape", "outfit", "emote": <base emote>|"own"}`: every current piece worn together in a
    walk-around, uploaded to `renders/set/<viewKey>/`. The result carries `set` and an empty `pieces`. With
    `"categories": [...]` (Finalize checking some of the pieces) only those pieces are worn.
    With `"angle": "front"|"side"|"back"` it is a play view instead of a walk-around.
- `fixClipping`, on a prompt job: `{"emote": <base emote>|"own", "bodyShape", "outfit"}` when the prompt is the
  server's free clipping fix (with `categories`, the pieces worn in the view the person saw: only those are worn in the
  frames and named to studio-preview). Before the agent runs, the worker writes 16 frames of that emote, every piece worn, to
  `review/clipping/<emote>/NN.png`, and the prompt tells the agent to open them first and to check its fix with
  `studio-preview <pieces> --emote <emote> --body <shape> --outfit <outfit>`. If the frames can't be rendered, the
  job ends `error` without running the agent.
- `lessons`, on a prompt job: `[str]`, the lessons Virvi admins approved for the design's kind (LIV-142), present only
  when there are some (at most 4,000 characters together). The worker adds them to the studio instructions after the
  user's words, never to the conversation history. A worker that predates them ignores the field.
- `pricing`, on a prompt job: `str`, the design kind's prices, how paying works and what the buyer may do with a
  finalized package (Virvi's `pricingFacts`, from its price settings). The worker adds it to the studio instructions
  with what a package holds, so the agent answers questions about prices and the files instead of declining them.
  Never part of the conversation history. A worker that predates it ignores the field.
- `teamContext`, on a prompt job: `[{"sender": str, "text": str}]`, teammates' discussion in team chat since the
  agent's last completed reply (LIV-159, at most 3,000 words, keeping the most recent messages in chronological
  order). Present only when there are team messages. The worker adds it to the studio instructions as background
  context only — never as the user's request, never passed to the scope check, and never stored in conversation
  history. A worker that predates it ignores the field.
- `selection`, on a wearable prompt job (LIV-179): `{"category": str, "bodyShape": "male"|"female", "revision"?: int,
  "object": str, "blenderIndices": [int], "bounds"?: {"min": [x, y, z], "max": [x, y, z]}, "centroid"?: [x, y, z],
  "normal"?: [x, y, z]}`. Selected vertices picked in the browser hybrid editor, already mapped back from glTF vertices
  to Blender `mesh.vertices[i].index` values via the untextured preview mesh's `_BLENDER_VERTEX_INDEX` per-vertex
  attribute (deduplicated across UV seams and hard-normal splits, sorted ascending, at most 50,000 indices). Before the
  agent runs, the worker clears any previous `selection/` folder, writes the sanitized JSON to
  `selection/selection.json`, and appends a selection summary to the studio instructions instructing the agent to
  modify only that region in rest pose while preserving skinning weights. Never passed to the scope check, never stored
  in conversation history, and never saved in the workspace archive (`selection` is excluded like `uploads`). A worker
  that predates it ignores the field.

- `finalize`, on a finalize job: `{"designName": str, "pieces": [{"category", "name", "revision": n, "files":
  [contract paths]}]}`. `files` are the paid revision's files (its GLBs, `piece.json` and checker report). Virvi may add
  fields of its own (such as `sourceJobId`); the worker ignores them. `limits` is `{"timeoutSec": 1800, "maxTurns": 0,
  "costCeilingUsd": 0}`: no agent runs.
- `vertexEdit`, on an edit job (`"type": "edit"`, wearables only, LIV-179 Phase 2): `{"category": str, "bodyShape":
  "male"|"female", "revision"?: int, "object": str, "mirrorX"?: bool, "deltas": [{"index": int, "delta": [dx, dy, dz]}]}`.
  Applies the vertex displacements in rest pose directly to the piece's GLB (preserving all original textures, UVs,
  materials, skins, and weights while keeping seam/hard-normal split copies aligned), runs the wearable checker,
  renders, uploads the new revision + clay preview, and saves the workspace with `costUsd: 0`. No agent runs.

Switching agent between prompts is allowed: the new agent is given the conversation it missed.

### Scene designs

A job with `"kind": "scene"` builds buildings and furniture. Its pieces live in `out/building/` (at most one) and
`out/furniture_<name>/` (at most 12; `<name>` in lowercase letters and underscores), one GLB each. `piece.json` holds
`name`, `description`, `kind` (`building` | `furniture` | `decor`), `type`, `changeKind`, and a building's `footprint`
(`0.5x0.5` | `1x1` | `1x2` | `2x2` | `4x4`). These upload with the piece as `pieces/<category>/<file>.json` and count
toward its change: a building's `route.json` (`{"waypoints": [[x, z], [x, z, y], ...]}`) and `layout.json`
(`{"furniture": [{"category", "x", "z", "yaw"}]}`), and a sittable piece's `<glb name>.sittables.json`. The checker is
the scene skills' `check_scene_model.py`, and `check_walk.py` for a building (with its furniture placed, which only
warns); `checker.triangles` is `{"count", "limit"}` when a piece is over its recommended triangles (a warning).

Views, rendered in the worker's own Babylon page:

- `orbit-scene`: the piece alone from every angle, the same 24 / 122 frame grid as a wearable's `orbit-<bodyShape>`.
  A prompt renders the ring; a render job `{"categories", "mode": "orbit", "ring": false}` renders the sphere.
- `scale`: 36 frames turning once round a furniture piece beside a 1.8 m mannequin. A prompt renders it for furniture;
  a render job `{"categories"}` without a mode renders it again.
- `tour`: the building's walk-through, a set render (`{"set": true, "tour": true}`) to `renders/set/tour/NNN.webp` at
  24 fps, along the path the skills' walker takes through `route.json`, with the furniture placed from `layout.json`.
  Its result is `set: {"viewKey": "tour", "frames", "fps"}`, plus `warnings` naming layout entries that aren't pieces.

## Event

```json
{"type": "phase", "phase": "building"}
{"type": "progress", "text": "Running: blender -b /opt/assets/AvatarShape_A.blend --python build_cap.py"}
```

A prompt job's phases come in order: `screening` (only when the job has `check`: the off-topic check, before the
agent), `building`, `checking` (the pieces' checks), `rendering` (only when a piece changed), `saving`. A render job
sends `rendering`. Progress texts are the agent's messages and the commands it runs.

```json
{"type": "boot", "seconds": 9.4, "restored": true}
```

The first job a worker process takes, of any type, starts with a `boot` event: the seconds from the process starting
to its first poll for a job (booting and restoring the workspace), and whether there was a workspace to restore. Later
jobs of the same process get none. Virvi records it for prompt jobs only (`studio_jobs.timings`).

Events are best effort: one that fails to send is dropped, and the job goes on. A server older than the `boot` event
answers it 400.

## Result

```json
{
  "jobId": "job_123",
  "outcome": "ok",
  "agent": "claude",
  "model": "claude-opus-5-5",
  "skillsSha": "3430ce2ef5b7f9d388fcb7c923f50e0dcb505420",
  "wallSec": 412.3,
  "tokens": {"input": 2100, "cachedInput": 820000, "cacheWrite": 61000, "output": 18000},
  "costUsd": 0.74,
  "reply": "I built a rounded cap with a neon visor strip...",
  "proposal": null,
  "pieces": [
    {
      "category": "hat",
      "changed": true,
      "changeKind": "new",
      "meta": {"name": "Neon Cap", "description": "...", "category": "hat", "hides": [], "replaces": [],
               "tags": ["cyberpunk"], "changeKind": "new"},
      "checker": {"pass": true, "failures": 0, "warnings": 1},
      "files": ["pieces/hat/neon_cap_male.glb", "pieces/hat/neon_cap_female.glb", "pieces/hat/piece.json",
                "checks/hat.txt"],
      "renders": {"spin-male-default": 36}
    }
  ],
  "error": null,
  "scope": null
}
```

`outcome`:

| Outcome | When |
|---|---|
| `ok` | at least one piece changed, and every changed piece rendered |
| `needs_input` | the agent wrote a slot proposal (`proposal` is set); nothing was rendered |
| `no_change` | the agent finished without changing any piece's GLBs |
| `off_topic` | the scope check turned the message down: the agent didn't run and nothing was saved. `scope` is set; `costUsd` is the check's |
| `declined` | the agent wrote `out/declined.json` and changed no piece: it stopped on a request that isn't design work. `scope` is set |
| `ceiling` | The agent was stopped at the cost ceiling |
| `timeout` | the agent was stopped at the time limit |
| `turns` | the agent reached the prompt's turn limit (`limits.maxTurns`); Continue resumes it |
| `error` | anything else; `error` says what. Includes a wrong output layout (GLBs outside `out/<category>/`, a piece file that is a link), a failed render, and a workspace that couldn't be saved. |

- **Pieces are keyed by category.** A design holds at most one piece per category, and an emote design has the one
  category `emote`. `pieces` lists every piece in the design (none on `ceiling`, `timeout`, `turns`, a wrong layout or a failed save).
- **A piece's `files` and `renders` are set only when this job uploaded it.** An unchanged piece has empty lists, and
  the files Virvi already has for it stand. A changed piece is uploaded only once it has rendered and no proposal is
  pending; until then it stays "changed", so a later prompt uploads it. Files are never uploaded by a job whose
  result is not `ok`, apart from a render failure on another piece of the same job.
- `scope`: `{"by": "check" | "agent", "category": "coding" | "writing" | "research" | "chat" | "other", "note": str}`
  on `off_topic` and `declined`, null otherwise. `note` (at most 120 characters) is for the owner's log only, never
  shown to the user. `costUsd` on any checked prompt includes the check's cost.
- `switchKind` (LIV-183): `"wearable"` or `"emote"`, set only on a `no_change` prompt in an empty wearable or emote
  design, when the person asked for the other kind and the agent wrote `out/switch.json` instead of building. Virvi
  switches the design's kind if that is still safe and runs the same request again as the new kind. A wearable design
  never holds an `emote` piece, and an emote design holds only `emote`: either is a wrong layout (`error`).
- `changeKind`, from the agent: `"new"`, `"fix"` (a fix to a published piece) or `"design"` (a design change).
- `checker.pass` false means the skills checker found a FAIL. The piece is still reported.
- **An emote over 3 MB is refused.** Virvi adds up the emote's biggest GLB and its sound as uploaded; over 3 MB
  (Decentraland's item cap), the result becomes an `error` without the emote piece, the prompt isn't counted, and the
  note gives the size. The agent's checker FAILs the same thing, so this only catches what slipped past it.
- An emote's checker report ends with the studio's own leg check: a `WARN` (counted in `checker.warnings`, never a
  FAIL) when its thighs or shins pass through each other. A prompt whose emote export has crossing legs sends the agent
  back once, in the same session and with half the prompt's limits (time, turns, cost ceiling, and no more than is
  left of the ceiling), to fix them;
  `costUsd` and `tokens` cover both runs. If that retry doesn't finish (time, steps, ceiling, an error), the first
  run's emote, reply and outcome stand and it saves with the WARN.
- `costUsd` and `tokens` are this prompt's share only, even when the agent resumed a session. They are null for a
  render job.
- **The workspace is saved before the result is posted.** If the save fails, the outcome is `error` and `pieces` is
  empty: nothing claims the revision is saved.
- On a render job, `pieces` holds `{"category", "renders": {viewKey: frames}}` for each requested category, plus
  `"fps": {viewKey: fps}` for a view that plays at its own rate (an `emote-…` view; a prompt's pieces carry it too). On a
  set render job `pieces` is empty and `set` is `{"viewKey", "frames", "fps"}` (absent unless the outcome is `ok`).
- `worn`: on a set render or clipping fix whose job named `categories`, those categories, sorted: the worker
  confirms it wore only them. Virvi doesn't keep a selection's view without it (an older worker wears every piece).
- On a wearable prompt, each uploaded piece's `renders` holds `spin-male-default` (36) and the Inspect ring
  `orbit-male` (24). A ring that fails to render is left out and doesn't hold the piece back; only the spin does.

### Finalize result

On a finalize job `costUsd` and `tokens` are null, and `pieces` holds, for each piece that was packaged:

```json
{"category": "hat", "files": ["final/hat/package.zip"],
 "finalize": {"thumbnail": {"pass": true}, "listing": {"pass": true}, "clipping": {"pass": false, "failed": ["Dance"]},
              "emoteCheck": null}}
```

`listing` and `clipping` are null for an emote, `emoteCheck` (`{"pass"}`) is null for a wearable. `outcome` is `ok`
when every listed piece was packaged, else `error` (with `error` saying which and why); the pieces that did package are
still listed. A check that fails (thumbnail, listing, clipping) is reported in the package, never fatal: the customer
has paid. A tool that crashes, a failed render or a missing input fails that piece.

### Package

`package.zip` holds, at its top level:

| File | What |
|---|---|
| `<name>_male.glb`, `<name>_female.glb` or `<name>.glb` | the GLBs, as built |
| `thumbnail.png` | 256 px, transparent background (wearables: the item alone, rendered in Blender; emotes: the avatar mid-emote) |
| `builder.json` | `{"name", "category", "hides", "replaces", "tags"}`: the Builder's settings |
| `listing.json` | `{"name", "rarity", "description", "tags"}` (wearables) |
| `item.zip` | the Builder upload, from the skills' `package_item.py` (wearables) |
| `renders/<bodyShape>-<front|right|back|left>.png` | 1024 px renders in Decentraland's own renderer |
| `promo.mp4` | a 3-second clip: a wearable spins on the dancing avatar; an emote plays |
| `REPORT.md` | the curation report |

`REPORT.md` has a section per check: the wearable checker (or the emote checker), the thumbnail, the listing and
clipping through Decentraland's animations (wearables). It ends with "Not run here", saying what the customer does for
each gate the studio can't run: upload `item.zip` in the Builder, check the Builder's preview, self-preview in-world
in the desktop explorer, and Decentraland's `wearable-validator`.

`piece.json` (written by the agent while building) also carries, for a wearable, `"rarity"`: one of the Builder's
rarities. Its `description` is at most 64 characters, and `name`, `description`, `tags` and `rarity` follow the
`listing-dcl-wearables` skill.

### Proposal

```json
{"slots": [{"category": "hat", "recommended": true, "reason": "the visor is the idea"},
           {"category": "eyewear", "recommended": false, "reason": "goggles would match"}]}
```

These become the tick-boxes. The user's choice comes back as the next prompt job's `selectedSlots`.
