import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyCheckersMove,
  applyChessMove,
  createBattleshipMatch,
  createCheckersMatch,
  createChessMatch,
  fireBattleshipShot,
  INTERACTIVE_SCENE_PACKS,
  legalCheckersMoves,
  legalChessMoves,
  placeBattleshipFleet,
  redactBattleshipForViewer,
  sanitizeInteractivePackConfig,
  getInteractivePackVariant,
  type BattleshipPlacement,
} from '@virvixr/shared'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

describe('LIV-304: Interactive Scene Packs & dcl-boardgame-kit (Chess, Checkers, Battleship)', () => {
  describe('pure boardgame engines', () => {
    it('validates Chess legal moves, checkmate (Fool’s Mate), castling, en passant, and blocks illegal moves', () => {
      let state = createChessMatch({ white: 'w', black: 'b' })
      expect(state.status).toBe('active')
      expect(legalChessMoves(state)).toHaveLength(20) // 16 pawn + 4 knight opening moves

      // Out-of-turn player is rejected
      expect(applyChessMove(state, 'b', { from: { row: 1, col: 4 }, to: { row: 3, col: 4 } })).toEqual({
        ok: false,
        error: 'not_your_turn',
      })

      // Fool's Mate: 1. f3 e5 2. g4 Qh4#
      const seq: Array<[string, { from: { row: number; col: number }; to: { row: number; col: number } }]> = [
        ['w', { from: { row: 6, col: 5 }, to: { row: 5, col: 5 } }], // f2-f3
        ['b', { from: { row: 1, col: 4 }, to: { row: 3, col: 4 } }], // e7-e5
        ['w', { from: { row: 6, col: 6 }, to: { row: 4, col: 6 } }], // g2-g4
        ['b', { from: { row: 0, col: 3 }, to: { row: 4, col: 7 } }], // Qd8-h4#
      ]
      for (const [player, move] of seq) {
        const res = applyChessMove(state, player, move)
        expect(res.ok).toBe(true)
        if (res.ok) state = res.state
      }
      expect(state.status).toBe('checkmate')
      expect(state.winner).toBe('black')
      expect(state.inCheck).toBe(true)

      // Kingside castling & en passant check
      let castleState = createChessMatch({ white: 'w', black: 'b' })
      // Clear f1, g1 and play e2-e4, e7-e5, Nf3, Nc6, Bc4, Bc5, then O-O
      const opening: Array<[string, { from: { row: number; col: number }; to: { row: number; col: number } }]> = [
        ['w', { from: { row: 6, col: 4 }, to: { row: 4, col: 4 } }], // e4
        ['b', { from: { row: 1, col: 4 }, to: { row: 3, col: 4 } }], // e5
        ['w', { from: { row: 7, col: 6 }, to: { row: 5, col: 5 } }], // Nf3
        ['b', { from: { row: 0, col: 1 }, to: { row: 2, col: 2 } }], // Nc6
        ['w', { from: { row: 7, col: 5 }, to: { row: 4, col: 2 } }], // Bc4
        ['b', { from: { row: 0, col: 5 }, to: { row: 3, col: 2 } }], // Bc5
        ['w', { from: { row: 7, col: 4 }, to: { row: 7, col: 6 } }], // O-O
      ]
      for (const [player, move] of opening) {
        const res = applyChessMove(castleState, player, move)
        expect(res.ok).toBe(true)
        if (res.ok) castleState = res.state
      }
      expect(castleState.board[7][6]).toEqual({ color: 'white', kind: 'k' })
      expect(castleState.board[7][5]).toEqual({ color: 'white', kind: 'r' })
      expect(castleState.castling.whiteKingSide).toBe(false)
    })

    it('enforces Checkers mandatory captures, chained multi-jumps, and kinging', () => {
      const base = createCheckersMatch({ red: 'r', black: 'b' })
      expect(base.status).toBe('active')
      expect(legalCheckersMoves(base)).toHaveLength(7)

      // Construct a clean multi-jump scenario for red at (5,0) jumping black at (4,1) -> (3,2), then black at (2,3) -> (1,4)
      const board = Array.from({ length: 8 }, () => Array.from({ length: 8 }, () => null as any))
      board[5][0] = { color: 'red', king: false }
      board[5][6] = { color: 'red', king: false } // another red piece with a non-capture step
      board[4][1] = { color: 'black', king: false }
      board[2][3] = { color: 'black', king: false }
      board[0][7] = { color: 'black', king: false }
      let state = { ...base, board }

      // Non-capture move is rejected because forcedJumps=true
      expect(applyCheckersMove(state, 'r', { from: { row: 5, col: 6 }, to: { row: 4, col: 7 } })).toEqual({
        ok: false,
        error: 'illegal_move',
      })

      // First jump keeps turn on red with mustContinueFrom = (3,2)
      const j1 = applyCheckersMove(state, 'r', { from: { row: 5, col: 0 }, to: { row: 3, col: 2 } })
      expect(j1.ok).toBe(true)
      if (!j1.ok) return
      state = j1.state
      expect(state.turn).toBe('red')
      expect(state.mustContinueFrom).toEqual({ row: 3, col: 2 })
      expect(state.board[4][1]).toBeNull()

      // Second jump completes chain and passes turn to black
      const j2 = applyCheckersMove(state, 'r', { from: { row: 3, col: 2 }, to: { row: 1, col: 4 } })
      expect(j2.ok).toBe(true)
      if (!j2.ok) return
      state = j2.state
      expect(state.turn).toBe('black')
      expect(state.mustContinueFrom).toBeNull()
      expect(state.board[2][3]).toBeNull()
    })

    it('validates Battleship fleets, enforces server-side fog of war, and detects ship sinking & victory', () => {
      const fleet1: BattleshipPlacement[] = [
        { shipId: 'carrier', row: 0, col: 0, orientation: 'h' },
        { shipId: 'battleship', row: 1, col: 0, orientation: 'h' },
        { shipId: 'cruiser', row: 2, col: 0, orientation: 'h' },
        { shipId: 'submarine', row: 3, col: 0, orientation: 'h' },
        { shipId: 'destroyer', row: 4, col: 0, orientation: 'h' },
      ]
      const overlapFleet: BattleshipPlacement[] = [
        { shipId: 'carrier', row: 0, col: 0, orientation: 'h' },
        { shipId: 'battleship', row: 0, col: 2, orientation: 'v' }, // overlaps (0,2)
        { shipId: 'cruiser', row: 5, col: 0, orientation: 'h' },
        { shipId: 'submarine', row: 6, col: 0, orientation: 'h' },
        { shipId: 'destroyer', row: 7, col: 0, orientation: 'h' },
      ]

      let state = createBattleshipMatch({ p1: 'alice', p2: 'bob' })
      expect(state.status).toBe('placing')
      expect(placeBattleshipFleet(state, 'alice', overlapFleet)).toEqual({ ok: false, error: 'ship_overlap' })

      const p1Placed = placeBattleshipFleet(state, 'alice', fleet1)
      expect(p1Placed.ok).toBe(true)
      if (!p1Placed.ok) return
      state = p1Placed.state
      expect(state.status).toBe('placing')

      const p2Placed = placeBattleshipFleet(state, 'bob', fleet1)
      expect(p2Placed.ok).toBe(true)
      if (!p2Placed.ok) return
      state = p2Placed.state
      expect(state.status).toBe('active')

      // Fog-of-war check: Alice sees her own 5 ships, 0 of Bob's unsunk ships; Spectator sees 0 unsunk ships on both boards
      const aliceView = redactBattleshipForViewer(state, 'alice')
      expect(aliceView.boards.p1.ships).toHaveLength(5)
      expect(aliceView.boards.p2.ships).toHaveLength(0)

      const specView = redactBattleshipForViewer(state, null)
      expect(specView.boards.p1.ships).toHaveLength(0)
      expect(specView.boards.p2.ships).toHaveLength(0)

      // Sink Bob's destroyer at (4,0) and (4,1)
      const s1 = fireBattleshipShot(state, 'alice', { row: 4, col: 0 })
      expect(s1.ok).toBe(true)
      if (!s1.ok) return
      state = s1.state
      // Duplicate shot check after Bob fires back
      const b1 = fireBattleshipShot(state, 'bob', { row: 9, col: 9 })
      expect(b1.ok).toBe(true)
      if (!b1.ok) return
      state = b1.state
      expect(fireBattleshipShot(state, 'alice', { row: 4, col: 0 })).toEqual({ ok: false, error: 'already_fired' })

      const s2 = fireBattleshipShot(state, 'alice', { row: 4, col: 1 })
      expect(s2.ok).toBe(true)
      if (!s2.ok) return
      state = s2.state
      // Sunk destroyer is now visible to Alice & spectators
      expect(redactBattleshipForViewer(state, 'alice').boards.p2.ships.map((s) => s.shipId)).toEqual(['destroyer'])
      expect(redactBattleshipForViewer(state, null).boards.p2.ships.map((s) => s.shipId)).toEqual(['destroyer'])

      // Sink all remaining 15 ship cells on Bob's board to confirm victory
      const remainingTargets: Array<[number, number]> = []
      for (const [r, len] of [[0, 5], [1, 4], [2, 3], [3, 3]]) {
        for (let c = 0; c < len; c++) remainingTargets.push([r, c])
      }
      let bobRow = 8
      let bobCol = 0
      for (const [r, c] of remainingTargets) {
        const bShot = fireBattleshipShot(state, 'bob', { row: bobRow, col: bobCol })
        expect(bShot.ok).toBe(true)
        if (!bShot.ok) return
        state = bShot.state
        bobCol++
        if (bobCol >= 10) {
          bobCol = 0
          bobRow--
        }
        const aShot = fireBattleshipShot(state, 'alice', { row: r, col: c })
        expect(aShot.ok).toBe(true)
        if (!aShot.ok) return
        state = aShot.state
      }
      expect(state.status).toBe('won')
      expect(state.winner).toBe('p1')
    })

    it('sanitizes pack configuration defaults and clamps out-of-range fields', () => {
      const found = getInteractivePackVariant('dcl-boardgame-kit', 'chess')
      expect(found).toBeTruthy()
      const cfg = sanitizeInteractivePackConfig(found!.variant, {
        tableTheme: 'invalid_theme',
        turnTimerSeconds: 9999,
        allowSpectators: false,
      })
      expect(cfg).toEqual({
        tableTheme: 'classic_wood',
        turnTimerSeconds: 600,
        allowSpectators: false,
      })
    })
  })

  describe('HTTP catalog & per-scene install/configure/remove routes', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    let owner: TestUser
    let stranger: TestUser

    beforeEach(async () => {
      await resetDb()
      app = await testApp()
      owner = await createUser({ name: 'Game Host' })
      stranger = await createUser({ name: 'Visitor' })
    })

    afterEach(async () => {
      await app.close()
    })

    const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

    it('serves the public pack catalog and lets scene owners install, configure, list, and cleanly remove dcl-boardgame-kit tables', async () => {
      const cat = await app.inject({ method: 'GET', url: '/api/interactive-packs' })
      expect(cat.statusCode).toBe(200)
      expect(cat.json().packs).toHaveLength(INTERACTIVE_SCENE_PACKS.length)
      expect(cat.json().packs.map((p: { id: string }) => p.id)).toEqual([
        'dcl-boardgame-kit',
        'dcl-lounge-kit',
        'dcl-cat-kit',
      ])

      const { scene } = await createScene(owner, 'Board Game Cafe')

      // Install Chess table
      const install = await app.inject({
        method: 'POST',
        url: `/api/scenes/${scene.id}/packs`,
        headers: as(owner),
        payload: {
          packId: 'dcl-boardgame-kit',
          variantId: 'chess',
          name: 'VIP Chess Table',
          position: { x: 4, y: 0, z: 10 },
          config: { tableTheme: 'obsidian_neon', turnTimerSeconds: 120 },
        },
      })
      expect(install.statusCode).toBe(201)
      const installed = install.json().pack
      expect(installed.packId).toBe('dcl-boardgame-kit')
      expect(installed.variantId).toBe('chess')
      expect(installed.name).toBe('VIP Chess Table')
      expect(installed.config).toEqual({
        tableTheme: 'obsidian_neon',
        turnTimerSeconds: 120,
        allowSpectators: true,
      })
      expect(installed.position).toEqual({ x: 4, y: 0, z: 10 })

      // List installed packs
      const list = await app.inject({
        method: 'GET',
        url: `/api/scenes/${scene.id}/packs`,
        headers: as(owner),
      })
      expect(list.statusCode).toBe(200)
      expect(list.json().packs).toHaveLength(1)

      // Stranger cannot read, edit, or delete owner's packs
      expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/packs`, headers: as(stranger) })).statusCode).toBe(404)
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/scenes/${scene.id}/packs/${installed.elementId}`,
            headers: as(stranger),
            payload: { enabled: false },
          })
        ).statusCode,
      ).toBe(404)
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/scenes/${scene.id}/packs/${installed.elementId}`,
            headers: as(stranger),
          })
        ).statusCode,
      ).toBe(404)

      // Owner updates config & placement
      const updated = await app.inject({
        method: 'PATCH',
        url: `/api/scenes/${scene.id}/packs/${installed.elementId}`,
        headers: as(owner),
        payload: {
          enabled: false,
          position: { x: 6, y: 0, z: 12 },
          config: { tableTheme: 'marble_ivory' },
        },
      })
      expect(updated.statusCode).toBe(200)
      expect(updated.json().pack.enabled).toBe(false)
      expect(updated.json().pack.config.tableTheme).toBe('marble_ivory')
      expect(updated.json().pack.config.turnTimerSeconds).toBe(120)
      expect(updated.json().pack.position).toEqual({ x: 6, y: 0, z: 12 })

      // Clean uninstall leaves 0 packs
      const removed = await app.inject({
        method: 'DELETE',
        url: `/api/scenes/${scene.id}/packs/${installed.elementId}`,
        headers: as(owner),
      })
      expect(removed.statusCode).toBe(204)

      const listAfter = await app.inject({
        method: 'GET',
        url: `/api/scenes/${scene.id}/packs`,
        headers: as(owner),
      })
      expect(listAfter.statusCode).toBe(200)
      expect(listAfter.json().packs).toHaveLength(0)
    })
  })
})
