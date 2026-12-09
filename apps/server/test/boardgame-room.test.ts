import { describe, expect, it } from 'vitest'
import type { BattleshipMatchState, BattleshipPlacement, ChessMatchState } from '@virvixr/shared'
import { BoardgameTableRegistry, MAX_BOARDGAME_TABLES_PER_ROOM } from '../src/ws/boardgames.js'

const FLEET: BattleshipPlacement[] = [
  { shipId: 'carrier', row: 0, col: 0, orientation: 'h' },
  { shipId: 'battleship', row: 1, col: 0, orientation: 'h' },
  { shipId: 'cruiser', row: 2, col: 0, orientation: 'h' },
  { shipId: 'submarine', row: 3, col: 0, orientation: 'h' },
  { shipId: 'destroyer', row: 4, col: 0, orientation: 'h' },
]

describe('LIV-304: VirviSceneRoom BoardgameTableRegistry', () => {
  it('runs a full multiplayer Chess table lifecycle with spectator sync, rematch seat-swap, and staff reset', () => {
    let t = 1000
    const reg = new BoardgameTableRegistry(() => ++t)
    const tableId = '11111111-1111-4111-8111-111111111111'

    // Player 1 joins (waiting); same session joining twice does NOT take seat 2
    expect(reg.joinTable(tableId, 'chess', { sessionId: 's1', displayName: 'Alice' })).toEqual({ ok: true, elementId: tableId })
    expect(reg.joinTable(tableId, 'chess', { sessionId: 's1', displayName: 'Alice' })).toEqual({ ok: true, elementId: tableId })
    expect(reg.viewFor(tableId, 's1')?.state.status).toBe('waiting')

    // Player 2 joins -> active; 3rd visitor is refused as table_full
    expect(reg.joinTable(tableId, 'chess', { sessionId: 's2', displayName: 'Bob' })).toEqual({ ok: true, elementId: tableId })
    expect(reg.joinTable(tableId, 'chess', { sessionId: 's3', displayName: 'Charlie' })).toEqual({ ok: false, error: 'table_full' })

    // Play Fool's Mate
    expect(reg.applyMove(tableId, 's1', { from: { row: 6, col: 5 }, to: { row: 5, col: 5 } }).ok).toBe(true)
    expect(reg.applyMove(tableId, 's2', { from: { row: 1, col: 4 }, to: { row: 3, col: 4 } }).ok).toBe(true)
    expect(reg.applyMove(tableId, 's1', { from: { row: 6, col: 6 }, to: { row: 4, col: 6 } }).ok).toBe(true)
    expect(reg.applyMove(tableId, 's2', { from: { row: 0, col: 3 }, to: { row: 4, col: 7 } }).ok).toBe(true)

    const specView = reg.viewFor(tableId, 'spectator')!
    expect(specView.state.status).toBe('checkmate')
    expect(specView.state.winner).toBe('black')

    // Non-seated spectator cannot reset, seated player or staff can reset (swapping seats for rematch!)
    expect(reg.resetTable(tableId, 'spectator', false)).toEqual({ ok: false, error: 'not_authorized' })
    expect(reg.resetTable(tableId, 's1', false)).toEqual({ ok: true, elementId: tableId })
    const rematch = reg.viewFor(tableId, 's1')!.state as ChessMatchState
    expect(rematch.status).toBe('active')
    expect(rematch.players).toEqual({ white: 's2', black: 's1' })
  })

  it('enforces per-viewer Battleship fog of war and handles mid-match disconnect forfeit', () => {
    const reg = new BoardgameTableRegistry()
    const tableId = '22222222-2222-4222-8222-222222222222'

    expect(reg.joinTable(tableId, 'battleship', { sessionId: 'p1', displayName: 'Captain A' }).ok).toBe(true)
    expect(reg.joinTable(tableId, 'battleship', { sessionId: 'p2', displayName: 'Captain B' }).ok).toBe(true)
    expect(reg.placeFleet(tableId, 'p1', FLEET).ok).toBe(true)
    expect(reg.placeFleet(tableId, 'p2', FLEET).ok).toBe(true)

    // Strict per-viewer redaction: p1 sees own ships only; p2 sees own ships only; spectator sees none
    const p1State = reg.viewFor(tableId, 'p1')!.state as BattleshipMatchState
    const p2State = reg.viewFor(tableId, 'p2')!.state as BattleshipMatchState
    const specState = reg.viewFor(tableId, 'spec')!.state as BattleshipMatchState

    expect(p1State.boards.p1.ships).toHaveLength(5)
    expect(p1State.boards.p2.ships).toHaveLength(0)
    expect(p2State.boards.p1.ships).toHaveLength(0)
    expect(p2State.boards.p2.ships).toHaveLength(5)
    expect(specState.boards.p1.ships).toHaveLength(0)
    expect(specState.boards.p2.ships).toHaveLength(0)

    // P1 fires a hit on (0,0) -> still unsunk so hidden from p1's enemy ship list
    expect(reg.fireShot(tableId, 'p1', { row: 0, col: 0 }).ok).toBe(true)
    expect((reg.viewFor(tableId, 'p1')!.state as BattleshipMatchState).boards.p2.ships).toHaveLength(0)

    // P2 disconnects mid-match -> automatically forfeits to P1 and reveals boards!
    const changed = reg.handleDisconnect('p2')
    expect(changed).toEqual([tableId])
    const afterDisconnect = reg.viewFor(tableId, 'spec')!.state as BattleshipMatchState
    expect(afterDisconnect.status).toBe('resigned')
    expect(afterDisconnect.winner).toBe('p1')
    expect(afterDisconnect.boards.p1.ships).toHaveLength(5)
    expect(afterDisconnect.boards.p2.ships).toHaveLength(5)
  })

  it('caps live tables per room and cleans up empty waiting tables when the only player leaves', () => {
    const reg = new BoardgameTableRegistry()
    for (let i = 0; i < MAX_BOARDGAME_TABLES_PER_ROOM; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      expect(reg.joinTable(id, 'checkers', { sessionId: `u${i}` }).ok).toBe(true)
    }
    expect(reg.joinTable('99999999-9999-4999-8999-999999999999', 'checkers', { sessionId: 'extra' })).toEqual({
      ok: false,
      error: 'too_many_tables',
    })

    // Removing u0 frees a table slot cleanly
    const firstId = '00000000-0000-4000-8000-000000000000'
    expect(reg.handleDisconnect('u0')).toEqual([firstId])
    expect(reg.get(firstId)).toBeUndefined()
    expect(reg.joinTable('99999999-9999-4999-8999-999999999999', 'checkers', { sessionId: 'extra' }).ok).toBe(true)
  })
})
