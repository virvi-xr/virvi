/**
 * Pure 3D Tabletop Layout, Theme Palettes, & Entity-Budget Helpers for `dcl-boardgame-kit` (LIV-304).
 *
 * Kept free of `@dcl/sdk` runtime imports so geometry math, Battleship auto-fleets, and HUD status
 * formatting are 100% unit-testable in Vitest and reusable across Decentraland & other runtimes.
 */

import type {
  BattleshipMatchState,
  BattleshipPlacement,
  CheckersMatchState,
  ChessMatchState,
  ChessPieceKind,
  GridCoord,
} from '@virvixr/shared'

export type BoardgameKind = 'chess' | 'checkers' | 'battleship'
export type BoardgameState = ChessMatchState | CheckersMatchState | BattleshipMatchState

export interface RgbaColor {
  r: number
  g: number
  b: number
  a: number
}

export interface BoardgameThemePalette {
  table: RgbaColor
  lightSquare: RgbaColor
  darkSquare: RgbaColor
  p1: RgbaColor
  p2: RgbaColor
  highlight: RgbaColor
  hit: RgbaColor
  miss: RgbaColor
}

const rgb = (r: number, g: number, b: number, a = 1): RgbaColor => ({ r, g, b, a })

export const BOARDGAME_THEMES: Record<string, BoardgameThemePalette> = {
  classic_wood: {
    table: rgb(0.28, 0.17, 0.1),
    lightSquare: rgb(0.92, 0.85, 0.72),
    darkSquare: rgb(0.45, 0.29, 0.18),
    p1: rgb(0.96, 0.94, 0.88),
    p2: rgb(0.14, 0.14, 0.16),
    highlight: rgb(0.22, 0.78, 0.45),
    hit: rgb(0.9, 0.2, 0.2),
    miss: rgb(0.85, 0.88, 0.92),
  },
  obsidian_neon: {
    table: rgb(0.08, 0.08, 0.12),
    lightSquare: rgb(0.18, 0.22, 0.3),
    darkSquare: rgb(0.06, 0.08, 0.14),
    p1: rgb(0.2, 0.9, 1.0),
    p2: rgb(0.95, 0.25, 0.75),
    highlight: rgb(0.98, 0.85, 0.2),
    hit: rgb(1.0, 0.25, 0.35),
    miss: rgb(0.35, 0.45, 0.6),
  },
  marble_ivory: {
    table: rgb(0.86, 0.86, 0.88),
    lightSquare: rgb(0.96, 0.96, 0.94),
    darkSquare: rgb(0.35, 0.42, 0.48),
    p1: rgb(0.95, 0.82, 0.45),
    p2: rgb(0.16, 0.2, 0.25),
    highlight: rgb(0.25, 0.65, 0.95),
    hit: rgb(0.88, 0.22, 0.22),
    miss: rgb(0.75, 0.78, 0.82),
  },
  radar_green: {
    table: rgb(0.06, 0.12, 0.09),
    lightSquare: rgb(0.09, 0.22, 0.16),
    darkSquare: rgb(0.05, 0.15, 0.11),
    p1: rgb(0.25, 0.95, 0.55),
    p2: rgb(0.95, 0.35, 0.25),
    highlight: rgb(0.95, 0.9, 0.25),
    hit: rgb(1.0, 0.22, 0.2),
    miss: rgb(0.72, 0.85, 0.78),
  },
  ocean_slate: {
    table: rgb(0.1, 0.16, 0.24),
    lightSquare: rgb(0.15, 0.32, 0.48),
    darkSquare: rgb(0.1, 0.24, 0.38),
    p1: rgb(0.82, 0.88, 0.94),
    p2: rgb(0.95, 0.42, 0.28),
    highlight: rgb(0.3, 0.85, 0.95),
    hit: rgb(0.95, 0.24, 0.22),
    miss: rgb(0.85, 0.9, 0.95),
  },
  neon_arcade: {
    table: rgb(0.12, 0.06, 0.18),
    lightSquare: rgb(0.22, 0.12, 0.36),
    darkSquare: rgb(0.14, 0.08, 0.24),
    p1: rgb(0.25, 0.92, 1.0),
    p2: rgb(1.0, 0.3, 0.65),
    highlight: rgb(1.0, 0.88, 0.2),
    hit: rgb(1.0, 0.2, 0.4),
    miss: rgb(0.6, 0.65, 0.85),
  },
}

export function resolveBoardgameTheme(theme?: string): BoardgameThemePalette {
  return (theme && BOARDGAME_THEMES[theme]) || BOARDGAME_THEMES.classic_wood
}

export const TABLE_SURFACE_Y = 0.86

/** Local `(x, y, z)` center of an 8x8 Chess or Checkers square on a 1.12m board surface. */
export function board8x8SquarePosition(coord: GridCoord, boardSize = 1.12, yOffset = 0.01): { x: number; y: number; z: number } {
  const cell = boardSize / 8
  const half = boardSize / 2
  return {
    x: -half + cell * (coord.col + 0.5),
    y: TABLE_SURFACE_Y + yOffset,
    z: half - cell * (coord.row + 0.5),
  }
}

/** Local `(x, y, z)` center of a 10x10 Battleship cell on either `'p1'` (west) or `'p2'` (east) console board. */
export function battleshipCellPosition(
  side: 'p1' | 'p2',
  coord: GridCoord,
  gridSize = 0.8,
  yOffset = 0.01,
): { x: number; y: number; z: number } {
  const cell = gridSize / 10
  const half = gridSize / 2
  const boardCenterX = side === 'p1' ? -0.48 : 0.48
  return {
    x: boardCenterX - half + cell * (coord.col + 0.5),
    y: TABLE_SURFACE_Y + yOffset,
    z: half - cell * (coord.row + 0.5),
  }
}

/** Distinct 3D silhouette scale `(width, height, depth)` per Chess piece so pieces read clearly without heavy GLBs. */
export function chessPieceScale(kind: ChessPieceKind): { x: number; y: number; z: number } {
  switch (kind) {
    case 'p': return { x: 0.06, y: 0.08, z: 0.06 }
    case 'r': return { x: 0.08, y: 0.11, z: 0.08 }
    case 'n': return { x: 0.075, y: 0.125, z: 0.075 }
    case 'b': return { x: 0.07, y: 0.14, z: 0.07 }
    case 'q': return { x: 0.085, y: 0.17, z: 0.085 }
    case 'k': return { x: 0.09, y: 0.2, z: 0.09 }
  }
}

/** Deterministic valid 5-ship Battleship fleet preset for quick 1-click in-world deployment. */
export function defaultBattleshipFleet(seed = 0): BattleshipPlacement[] {
  const flip = Math.abs(seed) % 2 === 1
  if (!flip) {
    return [
      { shipId: 'carrier', row: 1, col: 1, orientation: 'h' },
      { shipId: 'battleship', row: 3, col: 2, orientation: 'v' },
      { shipId: 'cruiser', row: 5, col: 5, orientation: 'h' },
      { shipId: 'submarine', row: 8, col: 4, orientation: 'h' },
      { shipId: 'destroyer', row: 2, col: 8, orientation: 'v' },
    ]
  }
  return [
    { shipId: 'carrier', row: 8, col: 4, orientation: 'h' },
    { shipId: 'battleship', row: 1, col: 7, orientation: 'v' },
    { shipId: 'cruiser', row: 2, col: 1, orientation: 'h' },
    { shipId: 'submarine', row: 4, col: 3, orientation: 'v' },
    { shipId: 'destroyer', row: 6, col: 6, orientation: 'h' },
  ]
}

/** Conservative Decentraland SDK7 entity estimate for one placed boardgame table (parcel cap is 200). */
export function estimateBoardgameEntities(game: BoardgameKind): number {
  if (game === 'chess') return 3 + 64 + 32 // plinth + table + banner + 64 tiles + up to 32 pieces = 99
  if (game === 'checkers') return 3 + 32 + 24 // plinth + table + banner + 32 dark tiles + up to 24 pieces = 59
  return 4 + 100 + 20 // plinth + table + banner + divider + 100 interactive radar tiles + ship/shot markers = 124
}

/** Concise status string rendered above the 3D table in-world. */
export function formatBoardgameBanner(
  game: BoardgameKind,
  state: BoardgameState | null,
  playerNames: Record<string, string> = {},
): string {
  const title = game === 'chess' ? 'CHESS' : game === 'checkers' ? 'CHECKERS' : 'BATTLESHIP'
  if (!state) return `${title} — Click to Sit & Play`
  if (state.status === 'waiting') return `${title} — Waiting for opponent (Click to Join)`
  if (state.status === 'placing') return `${title} — Click console to deploy fleet`
  if (state.status === 'checkmate' || state.status === 'won' || state.status === 'resigned') {
    const winSide = state.winner
    const winId =
      winSide && state.game === 'chess'
        ? state.players[winSide as 'white' | 'black']
        : winSide && state.game === 'checkers'
          ? state.players[winSide as 'red' | 'black']
          : winSide && state.game === 'battleship'
            ? state.players[winSide as 'p1' | 'p2']
            : null
    const winnerName = (winId && playerNames[winId]) || (winSide ? String(winSide).toUpperCase() : 'Draw')
    return `${title} — ${winnerName} wins! (Click for Rematch)`
  }
  if (state.status === 'stalemate' || state.status === 'draw') {
    return `${title} — Draw (Click for Rematch)`
  }
  const turnId =
    state.game === 'chess'
      ? state.players[state.turn]
      : state.game === 'checkers'
        ? state.players[state.turn]
        : state.players[state.turn]
  const turnLabel = (turnId && playerNames[turnId]) || String(state.turn).toUpperCase()
  const checkNote = state.game === 'chess' && state.inCheck ? ' · CHECK!' : ''
  return `${title} — ${turnLabel}'s turn${checkNote}`
}
