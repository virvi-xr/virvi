/**
 * Server-authoritative real-time multiplayer board game manager for `VirviSceneRoom` (LIV-304).
 *
 * Manages live `dcl-boardgame-kit` tables (Chess, Checkers, Battleship) per room:
 * - Seats up to 2 players per table, tracks display names, and handles clean leave/disconnect forfeits
 * - Validates every move/placement/shot through `@virvixr/shared` pure engines
 * - Redacts Battleship hidden fleets per viewer (`viewFor`) so neither opponents nor spectators
 *   ever receive unsunk enemy ship coordinates over the WebSocket
 */

import {
  applyCheckersMove,
  applyChessMove,
  createBattleshipMatch,
  createCheckersMatch,
  createChessMatch,
  fireBattleshipShot,
  placeBattleshipFleet,
  redactBattleshipForViewer,
  type BattleshipMatchState,
  type BattleshipPlacement,
  type CheckersMatchState,
  type ChessMatchState,
  type ChessMove,
  type GridCoord,
} from '@virvixr/shared'

export type BoardgameKind = 'chess' | 'checkers' | 'battleship'
export type BoardgameMatchState = ChessMatchState | CheckersMatchState | BattleshipMatchState

export const MAX_BOARDGAME_TABLES_PER_ROOM = 32

export interface BoardgameTableRecord {
  elementId: string
  game: BoardgameKind
  forcedJumps: boolean
  state: BoardgameMatchState
  playerNames: Record<string, string>
  updatedAt: number
}

export interface BoardgameClientView {
  elementId: string
  game: BoardgameKind
  state: BoardgameMatchState
  playerNames: Record<string, string>
  updatedAt: number
}

export type TableActionResult =
  | { ok: true; elementId: string }
  | { ok: false; error: string }

function sanitizeName(name: string | null | undefined): string {
  const s = typeof name === 'string' ? name.replace(/[\x00-\x1f\x7f]/g, '').trim() : ''
  return s ? s.slice(0, 48) : 'Player'
}

function createInitialState(
  game: BoardgameKind,
  p1: string | null,
  p2: string | null,
  forcedJumps: boolean,
): BoardgameMatchState {
  if (game === 'chess') return createChessMatch({ white: p1, black: p2 })
  if (game === 'checkers') return createCheckersMatch({ red: p1, black: p2 }, { forcedJumps })
  return createBattleshipMatch({ p1, p2 })
}

function seatedPlayersOf(state: BoardgameMatchState): [string | null, string | null] {
  if (state.game === 'chess') return [state.players.white, state.players.black]
  if (state.game === 'checkers') return [state.players.red, state.players.black]
  return [state.players.p1, state.players.p2]
}

function isFinished(state: BoardgameMatchState): boolean {
  return (
    state.status === 'checkmate' ||
    state.status === 'stalemate' ||
    state.status === 'draw' ||
    state.status === 'won' ||
    state.status === 'resigned'
  )
}

export class BoardgameTableRegistry {
  private tables = new Map<string, BoardgameTableRecord>()

  constructor(private readonly now: () => number = Date.now) {}

  get(elementId: string): BoardgameTableRecord | undefined {
    return this.tables.get(elementId)
  }

  clear(): void {
    this.tables.clear()
  }

  /** Seats a player at a table (creating or restarting it when needed). */
  joinTable(
    elementId: string,
    game: BoardgameKind,
    player: { sessionId: string; displayName?: string | null },
    opts: { forcedJumps?: boolean } = {},
  ): TableActionResult {
    const existing = this.tables.get(elementId)
    const displayName = sanitizeName(player.displayName)
    const forcedJumps = opts.forcedJumps ?? existing?.forcedJumps ?? true

    if (!existing) {
      if (this.tables.size >= MAX_BOARDGAME_TABLES_PER_ROOM) {
        return { ok: false, error: 'too_many_tables' }
      }
      const state = createInitialState(game, player.sessionId, null, forcedJumps)
      this.tables.set(elementId, {
        elementId,
        game,
        forcedJumps,
        state,
        playerNames: { [player.sessionId]: displayName },
        updatedAt: this.now(),
      })
      return { ok: true, elementId }
    }

    if (existing.game !== game) {
      return { ok: false, error: 'game_mismatch' }
    }

    const [p1, p2] = seatedPlayersOf(existing.state)
    if (p1 === player.sessionId || p2 === player.sessionId) {
      existing.playerNames[player.sessionId] = displayName
      existing.updatedAt = this.now()
      return { ok: true, elementId }
    }

    // If the prior match already ended and a new player joins, start a fresh lobby with them in seat 1
    if (isFinished(existing.state)) {
      existing.state = createInitialState(game, player.sessionId, null, existing.forcedJumps)
      existing.playerNames = { [player.sessionId]: displayName }
      existing.updatedAt = this.now()
      return { ok: true, elementId }
    }

    if (!p1) {
      existing.state = createInitialState(game, player.sessionId, p2, existing.forcedJumps)
      existing.playerNames[player.sessionId] = displayName
      existing.updatedAt = this.now()
      return { ok: true, elementId }
    }

    if (!p2) {
      existing.state = createInitialState(game, p1, player.sessionId, existing.forcedJumps)
      existing.playerNames[player.sessionId] = displayName
      existing.updatedAt = this.now()
      return { ok: true, elementId }
    }

    return { ok: false, error: 'table_full' }
  }

  /** Vacates a seat (forfeiting to the opponent if a match is actively underway). */
  leaveTable(elementId: string, sessionId: string): TableActionResult {
    const table = this.tables.get(elementId)
    if (!table) return { ok: false, error: 'table_not_found' }
    const [p1, p2] = seatedPlayersOf(table.state)
    if (p1 !== sessionId && p2 !== sessionId) return { ok: false, error: 'not_seated' }

    if (table.state.status === 'active') {
      return this.resign(elementId, sessionId)
    }

    const nextP1 = p1 === sessionId ? null : p1
    const nextP2 = p2 === sessionId ? null : p2
    delete table.playerNames[sessionId]

    if (!nextP1 && !nextP2) {
      this.tables.delete(elementId)
      return { ok: true, elementId }
    }

    table.state = createInitialState(table.game, nextP1, nextP2, table.forcedJumps)
    table.updatedAt = this.now()
    return { ok: true, elementId }
  }

  /** Cleans up all seats held by a disconnecting WebSocket session. */
  handleDisconnect(sessionId: string): string[] {
    const changed: string[] = []
    for (const [elementId, table] of [...this.tables.entries()]) {
      const [p1, p2] = seatedPlayersOf(table.state)
      if (p1 === sessionId || p2 === sessionId) {
        const res = this.leaveTable(elementId, sessionId)
        if (res.ok) changed.push(elementId)
      }
    }
    return changed
  }

  /** Applies a Chess or Checkers move. */
  applyMove(elementId: string, sessionId: string, move: ChessMove): TableActionResult {
    const table = this.tables.get(elementId)
    if (!table) return { ok: false, error: 'table_not_found' }

    if (table.state.game === 'chess') {
      const res = applyChessMove(table.state, sessionId, move)
      if (!res.ok) return res
      table.state = res.state
      table.updatedAt = this.now()
      return { ok: true, elementId }
    }

    if (table.state.game === 'checkers') {
      const res = applyCheckersMove(table.state, sessionId, { from: move.from, to: move.to })
      if (!res.ok) return res
      table.state = res.state
      table.updatedAt = this.now()
      return { ok: true, elementId }
    }

    return { ok: false, error: 'wrong_action_for_game' }
  }

  /** Places a player's hidden Battleship fleet. */
  placeFleet(
    elementId: string,
    sessionId: string,
    placements: ReadonlyArray<BattleshipPlacement>,
  ): TableActionResult {
    const table = this.tables.get(elementId)
    if (!table) return { ok: false, error: 'table_not_found' }
    if (table.state.game !== 'battleship') return { ok: false, error: 'wrong_action_for_game' }

    const res = placeBattleshipFleet(table.state, sessionId, placements)
    if (!res.ok) return res
    table.state = res.state
    table.updatedAt = this.now()
    return { ok: true, elementId }
  }

  /** Fires a shot in Battleship. */
  fireShot(elementId: string, sessionId: string, target: GridCoord): TableActionResult {
    const table = this.tables.get(elementId)
    if (!table) return { ok: false, error: 'table_not_found' }
    if (table.state.game !== 'battleship') return { ok: false, error: 'wrong_action_for_game' }

    const res = fireBattleshipShot(table.state, sessionId, target)
    if (!res.ok) return res
    table.state = res.state
    table.updatedAt = this.now()
    return { ok: true, elementId }
  }

  /** Resigns an active or placing match in favor of the opponent. */
  resign(elementId: string, sessionId: string): TableActionResult {
    const table = this.tables.get(elementId)
    if (!table) return { ok: false, error: 'table_not_found' }
    const [p1, p2] = seatedPlayersOf(table.state)
    if (p1 !== sessionId && p2 !== sessionId) return { ok: false, error: 'not_seated' }
    if (isFinished(table.state) || table.state.status === 'waiting') {
      return { ok: false, error: 'match_not_active' }
    }

    const p1Resigned = p1 === sessionId
    if (table.state.game === 'chess') {
      table.state = { ...table.state, status: 'resigned', winner: p1Resigned ? 'black' : 'white' }
    } else if (table.state.game === 'checkers') {
      table.state = { ...table.state, status: 'resigned', winner: p1Resigned ? 'black' : 'red', mustContinueFrom: null }
    } else {
      table.state = { ...table.state, status: 'resigned', winner: p1Resigned ? 'p2' : 'p1' }
    }
    table.updatedAt = this.now()
    return { ok: true, elementId }
  }

  /** Resets a table for a rematch (keeping seated players) — permitted for seated players or scene staff. */
  resetTable(elementId: string, sessionId: string, isStaff: boolean): TableActionResult {
    const table = this.tables.get(elementId)
    if (!table) return { ok: false, error: 'table_not_found' }
    const [p1, p2] = seatedPlayersOf(table.state)
    if (!isStaff && p1 !== sessionId && p2 !== sessionId) {
      return { ok: false, error: 'not_authorized' }
    }
    // Swap seat order on rematch so both players alternate going first
    const nextP1 = p1 && p2 ? p2 : p1
    const nextP2 = p1 && p2 ? p1 : p2
    table.state = createInitialState(table.game, nextP1, nextP2, table.forcedJumps)
    table.updatedAt = this.now()
    return { ok: true, elementId }
  }

  /** Returns a viewer-safe representation of one table (enforcing Battleship fog of war). */
  viewFor(elementId: string, viewerSessionId: string | null): BoardgameClientView | null {
    const table = this.tables.get(elementId)
    if (!table) return null
    const safeState =
      table.state.game === 'battleship' ? redactBattleshipForViewer(table.state, viewerSessionId) : table.state
    return {
      elementId: table.elementId,
      game: table.game,
      state: safeState,
      playerNames: { ...table.playerNames },
      updatedAt: table.updatedAt,
    }
  }

  /** Returns viewer-safe snapshots of all live tables in the room. */
  snapshotFor(viewerSessionId: string | null): BoardgameClientView[] {
    const out: BoardgameClientView[] = []
    for (const elementId of this.tables.keys()) {
      const view = this.viewFor(elementId, viewerSessionId)
      if (view) out.push(view)
    }
    return out
  }
}
