/**
 * State every copy of Virvi in one Decentraland scene shares. A scene can hold more than one copy: its code's npm
 * @virvixr/dcl and the Creator Hub Virvi Manager item, which carries its own bundle. Module variables are per copy,
 * so this lives on globalThis (one per scene runtime): the running Virvi, the Creator Hub manager, and the models
 * placed for the map. Versioned key: a future incompatible shape gets a new one.
 */
export const SCENE_RUNTIME_KEY = '__virviSceneRuntime_v1'

export interface VirviSceneRuntime {
  /** The running (or starting) Virvi: every createVirvi in the scene gets this one. */
  instance: Promise<{ destroy(): Promise<void> }> | null
  /** The Creator Hub manager that owns the scene's Virvi Manager items. */
  active: unknown
  /** Map-model entities placed before the scene connects, waiting to be adopted, by instance id. */
  placed: Map<string, number>
  /** Once live state has arrived, nothing more is placed. */
  released: boolean
  /** Embedded glTF animation clip names by lowercased deployed model path, from `virvi/placements.json`. */
  modelAnims?: Map<string, string[]>
}

export function sceneRuntime(): VirviSceneRuntime {
  const g = globalThis as Record<string, unknown>
  return (g[SCENE_RUNTIME_KEY] ??= { instance: null, active: null, placed: new Map(), released: false, modelAnims: new Map() }) as VirviSceneRuntime
}

/**
 * Starts Virvi once per scene: a call while one is running or starting gets that one. A failed start lets the next
 * call try again, and destroying the running Virvi lets the next call start a new one.
 */
export function shareOne<T extends { destroy(): Promise<void> }>(start: () => Promise<T>): Promise<T> {
  const rt = sceneRuntime()
  if (rt.instance) return rt.instance as Promise<T>
  const p: Promise<T> = start().then((v) => {
    const destroy = v.destroy.bind(v)
    v.destroy = async () => {
      if (rt.instance === p) rt.instance = null
      return destroy()
    }
    return v
  })
  rt.instance = p
  p.catch(() => { if (rt.instance === p) rt.instance = null })
  return p
}
