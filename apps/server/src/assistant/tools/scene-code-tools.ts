// A scene's own code for the Virvi Assistant (LIV-256): read it, and write a new version that's built at once, so the
// assistant sees its own build errors and fixes them. Undo saves the files as they were as a new version.
import { z } from 'zod'
import { id } from './read.js'
import { get, sceneState } from './write.js'
import type { ToolDef } from './types.js'

type Obj = Record<string, any>
const codeUrl = (sceneId: string) => `/api/scenes/${sceneId}/code`
const buildOf = (v: Obj | undefined) => {
  const b = (v?.build ?? {}) as Obj
  return { status: b.status ?? null, problems: Array.isArray(b.problems) ? b.problems.slice(0, 20) : [], bytes: b.bytes ?? null }
}

const files = z.record(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}\.ts$/i, 'name.ts, no folders'), z.string().max(100_000))

export const SCENE_CODE_TOOLS: ToolDef<any>[] = [
  {
    name: 'read_scene_code',
    description:
      "A scene's own code: its files (scene.ts starts it), the version number, and whether the latest version built (with each build problem's file, line and message). `started: false` means the scene has no code yet and `files` is the starter.",
    input: z.object({ sceneId: id() }),
    effect: 'read',
    call: (a) => ({ method: 'GET', url: codeUrl(a.sceneId) }),
    label: () => "Read the scene's code",
    summarize: (res) => {
      const r = (res ?? {}) as Obj
      return { started: !!r.started, version: r.version ?? 0, files: r.files ?? {}, build: r.started ? buildOf(r) : null }
    },
  },
  {
    name: 'write_scene_code',
    description: [
      "Save a new version of a scene's own code, then build it (Decentraland SDK 7 with Virvi's runtime) and return the result. Send every file, not only the changed ones; a file left out is removed.",
      "Contract: scene.ts's default export is `function scene({ virvi }: { virvi: Virvi | null })`, run once after Virvi starts (virvi is null if it couldn't connect). Everything placed in the Virvi dashboard still appears; this code adds to it.",
      "Imports allowed: '@dcl/sdk/ecs', '@dcl/sdk/math', '@dcl/sdk/react-ecs' and other '@dcl/sdk/...' paths, '@virvixr/dcl', and the scene's own files ('./util'). No other packages, no import(). Up to 20 files, 100 KB each.",
      "Use SDK 7 ECS: engine.addEntity, Transform, MeshRenderer, Material, pointerEventsSystem, engine.addSystem. Prefer widgets and rules (create_element, create_rule) for anything they can do; use code for what they can't (animation, game logic, scores).",
      "If the build fails, read `build.problems` (file, line, message), fix the code and write again; after a few failed tries, tell the user what's wrong. If the build status is 'unavailable', builds aren't set up on this server yet: say so. Saving doesn't change the live scene; previews and deploys come separately.",
    ].join(' '),
    input: z.object({ sceneId: id(), files, message: z.string().trim().min(1).max(300) }),
    effect: 'write',
    call: (a) => ({ method: 'POST', url: codeUrl(a.sceneId), body: { files: a.files, message: a.message, wait: true, author: 'assistant' } }),
    before: async (a, ctx) => {
      const now = await get(ctx, codeUrl(a.sceneId))
      const { orgName } = await sceneState(ctx, a.sceneId)
      return {
        // Undo: the files as they were, saved again as a new version
        undo: { method: 'POST', url: codeUrl(a.sceneId), body: { files: now.files, message: `Undo: back to version ${now.version || 'the starter'}` } },
        after: (res: unknown) => ({ version: ((res as Obj)?.version ?? {}).version }),
        current: { version: now.version ?? 0 },
        orgName,
      }
    },
    label: (a) => `Save the scene's code: ${String(a.message).slice(0, 60)}`,
    summarize: (res) => {
      const r = (res ?? {}) as Obj
      return { version: r.version?.version, build: buildOf(r.version), changes: r.changes ?? [] }
    },
  },
]
