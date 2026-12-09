/**
 * Automatic in-world connector for `dcl-boardgame-kit` tables inside Decentraland scenes (LIV-304).
 * Subscribes to preset `interactivePacks` updates and live `boardgame_state` / `boardgame_snapshot`
 * broadcasts from `VirviSceneRoom`, spawning and syncing 3D Chess, Checkers, and Battleship tables.
 */

import type { Virvi } from '@virvixr/core'
import type { BoardgameKind, BoardgameState } from './layout.js'
import { BoardgameTablesManager, type BoardgamePackPlacement } from './renderer.js'

const VALID_GAMES = new Set<BoardgameKind>(['chess', 'checkers', 'battleship'])

const started = new WeakSet<Virvi>()

function vec3Or(raw: unknown, fallback: { x: number; y: number; z: number }) {
  if (!raw || typeof raw !== 'object') return fallback
  const r = raw as Record<string, unknown>
  return {
    x: typeof r.x === 'number' && Number.isFinite(r.x) ? r.x : fallback.x,
    y: typeof r.y === 'number' && Number.isFinite(r.y) ? r.y : fallback.y,
    z: typeof r.z === 'number' && Number.isFinite(r.z) ? r.z : fallback.z,
  }
}

export function extractBoardgamePlacements(rawPacks: unknown[]): BoardgamePackPlacement[] {
  const out: BoardgamePackPlacement[] = []
  for (const item of rawPacks) {
    if (!item || typeof item !== 'object') continue
    const el = item as Record<string, unknown>
    if (el.enabled === false) continue
    if (el.interactivePackId !== 'dcl-boardgame-kit') continue
    const variantId = typeof el.variantId === 'string' ? el.variantId : ''
    if (!VALID_GAMES.has(variantId as BoardgameKind)) continue
    const elementId = typeof el.sk === 'string' ? el.sk : ''
    if (!elementId) continue

    const instances = Array.isArray(el.instances) ? (el.instances as Array<Record<string, unknown>>) : []
    const primary = instances.find((i) => i && i.enabled !== false) ?? instances[0]
    const cfg = el.config && typeof el.config === 'object' ? (el.config as Record<string, unknown>) : {}
    out.push({
      elementId,
      name: typeof el.name === 'string' && el.name ? el.name : variantId,
      game: variantId as BoardgameKind,
      theme: typeof cfg.tableTheme === 'string' ? cfg.tableTheme : undefined,
      position: vec3Or(primary?.position, { x: 8, y: 0, z: 8 }),
      rotation: vec3Or(primary?.rotation, { x: 0, y: 0, z: 0 }),
      scale: vec3Or(primary?.scale, { x: 1, y: 1, z: 1 }),
    })
  }
  return out
}

export function startSceneBoardgames(virvi: Virvi): void {
  if (started.has(virvi)) return
  started.add(virvi)

  const manager = new BoardgameTablesManager({
    send: (type, payload) => virvi.sendBoardgameMessage(type, payload),
    getSessionId: () => virvi.getRoomSessionId(),
  })

  virvi.onInteractivePacksChanged((rawPacks) => {
    manager.syncTables(extractBoardgamePlacements(rawPacks))
  })

  virvi.onBoardgameState((msg) => {
    if (typeof msg?.elementId !== 'string') return
    const t = msg.table as { state: BoardgameState; playerNames: Record<string, string> } | null | undefined
    manager.applyServerState(msg.elementId, t ? { state: t.state, playerNames: t.playerNames ?? {} } : null)
  })

  virvi.onBoardgameSnapshot((msg) => {
    if (!Array.isArray(msg?.tables)) return
    for (const raw of msg.tables) {
      if (!raw || typeof raw !== 'object') continue
      const t = raw as { elementId?: string; state?: BoardgameState; playerNames?: Record<string, string> }
      if (typeof t.elementId === 'string' && t.state) {
        manager.applyServerState(t.elementId, { state: t.state, playerNames: t.playerNames ?? {} })
      }
    }
  })

  virvi.onStateChange((state) => {
    if (state === 'connected') virvi.sendBoardgameMessage('boardgame_sync', {})
  })
}
