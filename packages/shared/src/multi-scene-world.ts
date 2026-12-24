/** Public topology only. A sceneId optionally pins a relay to a *deployment*
 * (the Decentraland entity CID), never to a Virvi scene UUID or Cast key. */
export interface WorldPart {
  id: string
  name: string
  base: string
  sceneId?: string
}
export interface MultiSceneWorld {
  version: 1
  world: string
  source: string
  scenes: WorldPart[]
}

const worldName = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.eth$/
const parcel = /^(?:0|-?[1-9]\d*),(?:0|-?[1-9]\d*)$/
function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// Rebuild every field from the allowlist. Reject extra properties so a private
// Speaker link cannot silently round-trip through a saved map or a download.
export function parseMultiSceneWorld(v: unknown, expectedWorld: string): MultiSceneWorld | null {
  if (!object(v) || Object.keys(v).length !== 4 || v.version !== 1 || typeof v.world !== 'string' ||
    !worldName.test(v.world) || v.world.length > 253 || v.world !== expectedWorld.toLowerCase() ||
    typeof v.source !== 'string' || !Array.isArray(v.scenes) || v.scenes.length < 2 || v.scenes.length > 16) return null
  const scenes: WorldPart[] = []
  for (const row of v.scenes) {
    if (!object(row) || Object.keys(row).some(k => !['name','id','base','sceneId'].includes(k))) return null
    const { id, name, base, sceneId } = row
    if (typeof id !== 'string' || id.length > 48 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) ||
        typeof name !== 'string' || !name.trim() || name.trim() !== name || [...name].length > 64 ||
        /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]|:\/\//.test(name) ||
        typeof base !== 'string' || !parcel.test(base) || base.split(',').some(n => Math.abs(Number(n)) > 2147483647) ||
        (sceneId !== undefined && (typeof sceneId !== 'string' || !/^[a-zA-Z0-9]{1,128}$/.test(sceneId)))) return null
    if (scenes.some(s => s.id === id || s.name.toLowerCase() === name.toLowerCase() ||
      s.base === base || (sceneId && sceneId === s.sceneId))) return null
    scenes.push({ id, name, base, ...(sceneId ? { sceneId } : {}) })
  }
  return scenes.some(p => p.id === v.source) ? { version: 1, world: v.world, source: v.source, scenes } : null
}

/** Only the saved base parcel is stable across redeploys. The server resolves
 * fresh entity IDs at export time and refuses missing or ambiguous matches. */
export function pinWorldScenes(layout: MultiSceneWorld, live: { base: string; sceneId: string }[]): MultiSceneWorld | null {
  const scenes: WorldPart[] = []
  for (const row of layout.scenes) {
    const matches = live.filter(item => item.base === row.base)
    if (matches.length !== 1) return null
    scenes.push({ ...row, sceneId: matches[0].sceneId })
  }
  return parseMultiSceneWorld({ ...layout, scenes }, layout.world)
}

/** Issued by the server from an authenticated deployment, never from a client hint. */
export type WorldPartBinding = { setupId: string; id: string; source: string }
