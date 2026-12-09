import { describe, expect, it } from 'vitest'
import {
  createBattleshipMatch,
  createChessMatch,
  DCL_ENTITIES_PER_PARCEL,
  placeBattleshipFleet,
} from '@virvixr/shared'
import {
  board8x8SquarePosition,
  battleshipCellPosition,
  chessPieceScale,
  defaultBattleshipFleet,
  estimateBoardgameEntities,
  formatBoardgameBanner,
  resolveBoardgameTheme,
} from './layout.js'

describe('LIV-304: dcl-boardgame-kit SDK7 layout, themes, and scene limits', () => {
  it('keeps every boardgame table well within Decentraland single-parcel entity limits', () => {
    expect(estimateBoardgameEntities('chess')).toBeLessThan(DCL_ENTITIES_PER_PARCEL)
    expect(estimateBoardgameEntities('checkers')).toBeLessThan(DCL_ENTITIES_PER_PARCEL)
    expect(estimateBoardgameEntities('battleship')).toBeLessThan(DCL_ENTITIES_PER_PARCEL)
  })

  it('produces valid 5-ship Battleship quick-deploy fleets accepted by the server engine', () => {
    let state = createBattleshipMatch({ p1: 'a', p2: 'b' })
    const r1 = placeBattleshipFleet(state, 'a', defaultBattleshipFleet(0))
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    state = r1.state
    const r2 = placeBattleshipFleet(state, 'b', defaultBattleshipFleet(1))
    expect(r2.ok).toBe(true)
    if (r2.ok) expect(r2.state.status).toBe('active')
  })

  it('computes symmetric tabletop square coordinates, distinct piece silhouettes, and clear status banners', () => {
    const a8 = board8x8SquarePosition({ row: 0, col: 0 })
    const h1 = board8x8SquarePosition({ row: 7, col: 7 })
    expect(a8.x).toBeCloseTo(-h1.x, 5)
    expect(a8.z).toBeCloseTo(-h1.z, 5)

    const p1Cell = battleshipCellPosition('p1', { row: 0, col: 0 })
    const p2Cell = battleshipCellPosition('p2', { row: 0, col: 0 })
    expect(p1Cell.x).toBeLessThan(0)
    expect(p2Cell.x).toBeGreaterThan(0)

    expect(chessPieceScale('k').y).toBeGreaterThan(chessPieceScale('q').y)
    expect(chessPieceScale('q').y).toBeGreaterThan(chessPieceScale('p').y)
    expect(resolveBoardgameTheme('obsidian_neon').p1.b).toBe(1)
    expect(resolveBoardgameTheme('unknown_fallback').table.r).toBeCloseTo(0.28, 2)

    const chess = createChessMatch({ white: 'w', black: 'b' })
    expect(formatBoardgameBanner('chess', chess, { w: 'Alice', b: 'Bob' })).toBe("CHESS — Alice's turn")
  })
})
