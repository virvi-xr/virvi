/**
 * Decentraland SDK 7 3D Tabletop Renderer & Multiplayer Controller for `dcl-boardgame-kit` (LIV-304).
 *
 * Renders Chess, Checkers, and Battleship tables procedurally within Decentraland's scene limits
 * and syncs moves/placements/shots over VirviSceneRoom (`boardgame_*` messages).
 */

import {
  ColliderLayer,
  Entity,
  InputAction,
  Material,
  MeshCollider,
  MeshRenderer,
  TextShape,
  Transform,
  engine,
  pointerEventsSystem,
} from '@dcl/sdk/ecs'
import { Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import type { BattleshipMatchState, CheckersMatchState, ChessMatchState, GridCoord } from '@virvixr/shared'
import {
  TABLE_SURFACE_Y,
  battleshipCellPosition,
  board8x8SquarePosition,
  chessPieceScale,
  defaultBattleshipFleet,
  formatBoardgameBanner,
  resolveBoardgameTheme,
  type BoardgameKind,
  type BoardgameState,
  type RgbaColor,
} from './layout.js'

export interface BoardgamePackPlacement {
  elementId: string
  name: string
  game: BoardgameKind
  theme?: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
}

export interface BoardgameTransport {
  send(type: string, payload: Record<string, unknown>): void
  getSessionId(): string | null
}

const toColor4 = (c: RgbaColor) => Color4.create(c.r, c.g, c.b, c.a)

interface LiveTableView {
  placement: BoardgamePackPlacement
  root: Entity
  banner: Entity
  staticEntities: Entity[]
  dynamicEntities: Entity[]
  state: BoardgameState | null
  playerNames: Record<string, string>
  selectedFrom: GridCoord | null
}

export class BoardgameTablesManager {
  private tables = new Map<string, LiveTableView>()

  constructor(private readonly transport: BoardgameTransport) {}

  /** Reconciles installed `dcl-boardgame-kit` tables with the active preset. */
  syncTables(placements: ReadonlyArray<BoardgamePackPlacement>): void {
    const wanted = new Set(placements.map((p) => p.elementId))
    for (const id of [...this.tables.keys()]) {
      if (!wanted.has(id)) this.removeTable(id)
    }
    for (const p of placements) {
      if (!this.tables.has(p.elementId)) {
        this.spawnTable(p)
        this.transport.send('boardgame_sync', { elementId: p.elementId })
      }
    }
  }

  /** Applies an authoritative `boardgame_state` broadcast from `VirviSceneRoom`. */
  applyServerState(
    elementId: string,
    payload: { state: BoardgameState; playerNames: Record<string, string> } | null,
  ): void {
    const view = this.tables.get(elementId)
    if (!view) return
    view.state = payload?.state ?? null
    view.playerNames = payload?.playerNames ?? {}
    view.selectedFrom = null
    this.redrawDynamic(view)
  }

  destroy(): void {
    for (const id of [...this.tables.keys()]) this.removeTable(id)
  }

  private removeTable(elementId: string): void {
    const view = this.tables.get(elementId)
    if (!view) return
    for (const e of view.dynamicEntities) engine.removeEntity(e)
    for (const e of view.staticEntities) engine.removeEntity(e)
    engine.removeEntity(view.banner)
    engine.removeEntity(view.root)
    this.tables.delete(elementId)
  }

  private spawnTable(placement: BoardgamePackPlacement): void {
    const palette = resolveBoardgameTheme(placement.theme)
    const root = engine.addEntity()
    Transform.create(root, {
      position: Vector3.create(placement.position.x, placement.position.y, placement.position.z),
      rotation: Quaternion.fromEulerDegrees(placement.rotation.x, placement.rotation.y, placement.rotation.z),
      scale: Vector3.create(placement.scale.x || 1, placement.scale.y || 1, placement.scale.z || 1),
    })

    const staticEntities: Entity[] = []

    // Tabletop base plinth with collision
    const base = engine.addEntity()
    Transform.create(base, {
      parent: root,
      position: Vector3.create(0, TABLE_SURFACE_Y / 2, 0),
      scale: Vector3.create(placement.game === 'battleship' ? 1.85 : 1.32, TABLE_SURFACE_Y, 1.32),
    })
    MeshRenderer.setBox(base)
    MeshCollider.setBox(base, ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER)
    Material.setPbrMaterial(base, { albedoColor: toColor4(palette.table), roughness: 0.7 })
    staticEntities.push(base)

    // Floating status banner & Join / Rematch click target
    const banner = engine.addEntity()
    Transform.create(banner, {
      parent: root,
      position: Vector3.create(0, TABLE_SURFACE_Y + 0.52, 0),
      scale: Vector3.create(0.35, 0.35, 0.35),
    })
    TextShape.create(banner, {
      text: formatBoardgameBanner(placement.game, null),
      fontSize: 3,
      textColor: Color4.White(),
    })

    const view: LiveTableView = {
      placement,
      root,
      banner,
      staticEntities,
      dynamicEntities: [],
      state: null,
      playerNames: {},
      selectedFrom: null,
    }

    pointerEventsSystem.onPointerDown(
      {
        entity: base,
        opts: { button: InputAction.IA_POINTER, hoverText: `Play ${placement.name}` },
      },
      () => this.onTablePrimaryClick(view),
    )

    // Spawn static board tiles
    if (placement.game === 'chess' || placement.game === 'checkers') {
      const tileSize = 1.12 / 8
      for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
          const isDark = (row + col) % 2 === 1
          if (placement.game === 'checkers' && !isDark) continue
          const tile = engine.addEntity()
          const pos = board8x8SquarePosition({ row, col }, 1.12, 0.008)
          Transform.create(tile, {
            parent: root,
            position: Vector3.create(pos.x, pos.y, pos.z),
            scale: Vector3.create(tileSize * 0.96, 0.016, tileSize * 0.96),
          })
          MeshRenderer.setBox(tile)
          MeshCollider.setBox(tile, ColliderLayer.CL_POINTER)
          Material.setPbrMaterial(tile, {
            albedoColor: toColor4(isDark ? palette.darkSquare : palette.lightSquare),
            roughness: 0.6,
          })
          const coord: GridCoord = { row, col }
          pointerEventsSystem.onPointerDown(
            { entity: tile, opts: { button: InputAction.IA_POINTER, hoverText: `Square ${String.fromCharCode(65 + col)}${8 - row}` } },
            () => this.onBoard8x8Click(view, coord),
          )
          staticEntities.push(tile)
        }
      }
    } else {
      // Battleship: single clickable 10x10 tactical radar target grid on the table
      const cellSize = 0.8 / 10
      for (let row = 0; row < 10; row++) {
        for (let col = 0; col < 10; col++) {
          const tile = engine.addEntity()
          const pos = battleshipCellPosition('p2', { row, col }, 0.8, 0.008)
          Transform.create(tile, {
            parent: root,
            position: Vector3.create(pos.x, pos.y, pos.z),
            scale: Vector3.create(cellSize * 0.9, 0.016, cellSize * 0.9),
          })
          MeshRenderer.setBox(tile)
          MeshCollider.setBox(tile, ColliderLayer.CL_POINTER)
          Material.setPbrMaterial(tile, {
            albedoColor: toColor4((row + col) % 2 === 0 ? palette.lightSquare : palette.darkSquare),
            roughness: 0.5,
          })
          const coord: GridCoord = { row, col }
          pointerEventsSystem.onPointerDown(
            { entity: tile, opts: { button: InputAction.IA_POINTER, hoverText: `Fire ${String.fromCharCode(65 + col)}${row + 1}` } },
            () => this.onBattleshipTargetClick(view, coord),
          )
          staticEntities.push(tile)
        }
      }
    }

    this.tables.set(placement.elementId, view)
  }

  private onTablePrimaryClick(view: LiveTableView): void {
    const id = view.placement.elementId
    const s = view.state
    if (!s || s.status === 'waiting') {
      this.transport.send('boardgame_join', { elementId: id })
      return
    }
    if (s.status === 'placing' && s.game === 'battleship') {
      const seed = (this.transport.getSessionId() ?? '').length
      this.transport.send('boardgame_place_fleet', { elementId: id, placements: defaultBattleshipFleet(seed) })
      return
    }
    if (s.status === 'checkmate' || s.status === 'stalemate' || s.status === 'draw' || s.status === 'won' || s.status === 'resigned') {
      this.transport.send('boardgame_reset', { elementId: id })
    }
  }

  private onBoard8x8Click(view: LiveTableView, coord: GridCoord): void {
    const s = view.state
    if (!s || s.status !== 'active') {
      this.onTablePrimaryClick(view)
      return
    }
    if (!view.selectedFrom) {
      view.selectedFrom = coord
      return
    }
    if (view.selectedFrom.row === coord.row && view.selectedFrom.col === coord.col) {
      view.selectedFrom = null
      return
    }
    const move = { from: view.selectedFrom, to: coord }
    view.selectedFrom = null
    this.transport.send('boardgame_move', { elementId: view.placement.elementId, move })
  }

  private onBattleshipTargetClick(view: LiveTableView, coord: GridCoord): void {
    const s = view.state
    if (!s || s.game !== 'battleship') {
      this.onTablePrimaryClick(view)
      return
    }
    if (s.status !== 'active') {
      this.onTablePrimaryClick(view)
      return
    }
    this.transport.send('boardgame_fire', { elementId: view.placement.elementId, target: coord })
  }

  private redrawDynamic(view: LiveTableView): void {
    for (const e of view.dynamicEntities) engine.removeEntity(e)
    view.dynamicEntities = []

    const textShape = TextShape.getMutableOrNull(view.banner)
    if (textShape) {
      textShape.text = formatBoardgameBanner(view.placement.game, view.state, view.playerNames)
    }

    const s = view.state
    if (!s) return
    const palette = resolveBoardgameTheme(view.placement.theme)

    if (s.game === 'chess') {
      this.drawChessPieces(view, s, palette)
    } else if (s.game === 'checkers') {
      this.drawCheckersPieces(view, s, palette)
    } else {
      this.drawBattleshipMarkers(view, s, palette)
    }
  }

  private drawChessPieces(view: LiveTableView, state: ChessMatchState, palette: ReturnType<typeof resolveBoardgameTheme>): void {
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const piece = state.board[row][col]
        if (!piece) continue
        const scale = chessPieceScale(piece.kind)
        const pos = board8x8SquarePosition({ row, col }, 1.12, 0.016 + scale.y / 2)
        const entity = engine.addEntity()
        Transform.create(entity, {
          parent: view.root,
          position: Vector3.create(pos.x, pos.y, pos.z),
          scale: Vector3.create(scale.x, scale.y, scale.z),
        })
        MeshRenderer.setCylinder(entity)
        Material.setPbrMaterial(entity, {
          albedoColor: toColor4(piece.color === 'white' ? palette.p1 : palette.p2),
          metallic: 0.25,
          roughness: 0.35,
        })
        view.dynamicEntities.push(entity)
      }
    }
  }

  private drawCheckersPieces(view: LiveTableView, state: CheckersMatchState, palette: ReturnType<typeof resolveBoardgameTheme>): void {
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const piece = state.board[row][col]
        if (!piece) continue
        const h = piece.king ? 0.06 : 0.03
        const pos = board8x8SquarePosition({ row, col }, 1.12, 0.016 + h / 2)
        const entity = engine.addEntity()
        Transform.create(entity, {
          parent: view.root,
          position: Vector3.create(pos.x, pos.y, pos.z),
          scale: Vector3.create(0.09, h, 0.09),
        })
        MeshRenderer.setCylinder(entity)
        Material.setPbrMaterial(entity, {
          albedoColor: toColor4(piece.color === 'red' ? palette.p1 : palette.p2),
          metallic: piece.king ? 0.6 : 0.1,
          roughness: 0.35,
        })
        view.dynamicEntities.push(entity)
      }
    }
  }

  private drawBattleshipMarkers(view: LiveTableView, state: BattleshipMatchState, palette: ReturnType<typeof resolveBoardgameTheme>): void {
    const myId = this.transport.getSessionId()
    const enemySide = state.players.p1 === myId ? 'p2' : 'p1'
    const shots = state.boards[enemySide].incomingShots
    for (const shot of shots) {
      const pos = battleshipCellPosition('p2', { row: shot.row, col: shot.col }, 0.8, 0.035)
      const peg = engine.addEntity()
      Transform.create(peg, {
        parent: view.root,
        position: Vector3.create(pos.x, pos.y, pos.z),
        scale: Vector3.create(0.045, shot.hit ? 0.07 : 0.035, 0.045),
      })
      MeshRenderer.setCylinder(peg)
      Material.setPbrMaterial(peg, {
        albedoColor: toColor4(shot.hit ? palette.hit : palette.miss),
        emissiveColor: shot.hit ? toColor4(palette.hit) : undefined,
      })
      view.dynamicEntities.push(peg)
    }
  }
}
