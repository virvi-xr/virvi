/**
 * Deterministic Multiplayer Tabletop Game Engines for `dcl-boardgame-kit` (LIV-304).
 *
 * Pure, immutable, server-authoritative rulesets for:
 * - Chess (standard rules: legal moves, castling, en passant, promotion, check/checkmate/stalemate/insufficient material)
 * - Checkers (8x8 dark squares, mandatory captures, multi-jump chains, kinging, win detection)
 * - Battleship (10x10 classic 5-ship fleet, bounds/overlap validation, hit/miss/sunk/victory, server-side fog-of-war redaction)
 */

// ═══════════════════════════════════════════════════════════════════════════
// Shared Match Types
// ═══════════════════════════════════════════════════════════════════════════

export type GameResult<T> = { ok: true; state: T } | { ok: false; error: string }

export interface GridCoord {
  row: number
  col: number
}

const inBounds = (row: number, col: number, size: number) => row >= 0 && row < size && col >= 0 && col < size

// ═══════════════════════════════════════════════════════════════════════════
// 1. CHESS
// ═══════════════════════════════════════════════════════════════════════════

export type ChessColor = 'white' | 'black'
export type ChessPieceKind = 'p' | 'n' | 'b' | 'r' | 'q' | 'k'

export interface ChessPiece {
  color: ChessColor
  kind: ChessPieceKind
}

export interface ChessMove {
  from: GridCoord
  to: GridCoord
  promotion?: Exclude<ChessPieceKind, 'p' | 'k'>
}

export interface ChessCastlingRights {
  whiteKingSide: boolean
  whiteQueenSide: boolean
  blackKingSide: boolean
  blackQueenSide: boolean
}

export interface ChessMatchState {
  game: 'chess'
  /** 8x8 board indexed `[row][col]`, where row 0 = rank 8 (black back rank), row 7 = rank 1 (white back rank). */
  board: Array<Array<ChessPiece | null>>
  players: { white: string | null; black: string | null }
  turn: ChessColor
  status: 'waiting' | 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned'
  winner: ChessColor | null
  inCheck: boolean
  castling: ChessCastlingRights
  enPassantTarget: GridCoord | null
  halfMoveClock: number
  moveCount: number
  lastMove: { from: GridCoord; to: GridCoord } | null
}

function emptyChessBoard(): Array<Array<ChessPiece | null>> {
  return Array.from({ length: 8 }, () => Array.from({ length: 8 }, () => null))
}

function cloneChessBoard(board: Array<Array<ChessPiece | null>>): Array<Array<ChessPiece | null>> {
  return board.map((row) => row.map((cell) => (cell ? { ...cell } : null)))
}

const BACK_RANK: ReadonlyArray<ChessPieceKind> = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r']

export function createChessMatch(players: { white?: string | null; black?: string | null } = {}): ChessMatchState {
  const board = emptyChessBoard()
  for (let c = 0; c < 8; c++) {
    board[0][c] = { color: 'black', kind: BACK_RANK[c] }
    board[1][c] = { color: 'black', kind: 'p' }
    board[6][c] = { color: 'white', kind: 'p' }
    board[7][c] = { color: 'white', kind: BACK_RANK[c] }
  }
  const white = players.white ?? null
  const black = players.black ?? null
  return {
    game: 'chess',
    board,
    players: { white, black },
    turn: 'white',
    status: white && black ? 'active' : 'waiting',
    winner: null,
    inCheck: false,
    castling: {
      whiteKingSide: true,
      whiteQueenSide: true,
      blackKingSide: true,
      blackQueenSide: true,
    },
    enPassantTarget: null,
    halfMoveClock: 0,
    moveCount: 0,
    lastMove: null,
  }
}

function oppositeChessColor(color: ChessColor): ChessColor {
  return color === 'white' ? 'black' : 'white'
}

function findKing(board: Array<Array<ChessPiece | null>>, color: ChessColor): GridCoord | null {
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c]
      if (p && p.color === color && p.kind === 'k') return { row: r, col: c }
    }
  }
  return null
}

export function isSquareAttacked(
  board: Array<Array<ChessPiece | null>>,
  target: GridCoord,
  byColor: ChessColor,
): boolean {
  // Pawn attacks
  const pawnRow = target.row + (byColor === 'white' ? 1 : -1)
  for (const dc of [-1, 1]) {
    const pc = target.col + dc
    if (inBounds(pawnRow, pc, 8)) {
      const p = board[pawnRow][pc]
      if (p && p.color === byColor && p.kind === 'p') return true
    }
  }

  // Knight attacks
  const knightDeltas = [
    [-2, -1], [-2, 1], [-1, -2], [-1, 2],
    [1, -2], [1, 2], [2, -1], [2, 1],
  ]
  for (const [dr, dc] of knightDeltas) {
    const r = target.row + dr
    const c = target.col + dc
    if (inBounds(r, c, 8)) {
      const p = board[r][c]
      if (p && p.color === byColor && p.kind === 'n') return true
    }
  }

  // King attacks
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue
      const r = target.row + dr
      const c = target.col + dc
      if (inBounds(r, c, 8)) {
        const p = board[r][c]
        if (p && p.color === byColor && p.kind === 'k') return true
      }
    }
  }

  // Sliding rook/queen attacks (orthogonal)
  const ortho = [[-1, 0], [1, 0], [0, -1], [0, 1]]
  for (const [dr, dc] of ortho) {
    let r = target.row + dr
    let c = target.col + dc
    while (inBounds(r, c, 8)) {
      const p = board[r][c]
      if (p) {
        if (p.color === byColor && (p.kind === 'r' || p.kind === 'q')) return true
        break
      }
      r += dr
      c += dc
    }
  }

  // Sliding bishop/queen attacks (diagonal)
  const diag = [[-1, -1], [-1, 1], [1, -1], [1, 1]]
  for (const [dr, dc] of diag) {
    let r = target.row + dr
    let c = target.col + dc
    while (inBounds(r, c, 8)) {
      const p = board[r][c]
      if (p) {
        if (p.color === byColor && (p.kind === 'b' || p.kind === 'q')) return true
        break
      }
      r += dr
      c += dc
    }
  }

  return false
}

function isKingInCheck(board: Array<Array<ChessPiece | null>>, color: ChessColor): boolean {
  const king = findKing(board, color)
  if (!king) return false
  return isSquareAttacked(board, king, oppositeChessColor(color))
}

function pseudoLegalMovesFrom(state: ChessMatchState, from: GridCoord): ChessMove[] {
  const piece = state.board[from.row]?.[from.col]
  if (!piece || piece.color !== state.turn) return []
  const moves: ChessMove[] = []
  const enemy = oppositeChessColor(piece.color)

  if (piece.kind === 'p') {
    const dir = piece.color === 'white' ? -1 : 1
    const startRow = piece.color === 'white' ? 6 : 1
    const promoRow = piece.color === 'white' ? 0 : 7

    const pushPawn = (to: GridCoord) => {
      if (to.row === promoRow) {
        moves.push({ from, to, promotion: 'q' })
        moves.push({ from, to, promotion: 'r' })
        moves.push({ from, to, promotion: 'b' })
        moves.push({ from, to, promotion: 'n' })
      } else {
        moves.push({ from, to })
      }
    }

    // 1-step forward
    const r1 = from.row + dir
    if (inBounds(r1, from.col, 8) && !state.board[r1][from.col]) {
      pushPawn({ row: r1, col: from.col })
      // 2-step from starting rank
      const r2 = from.row + dir * 2
      if (from.row === startRow && !state.board[r2][from.col]) {
        moves.push({ from, to: { row: r2, col: from.col } })
      }
    }

    // Captures & en passant
    for (const dc of [-1, 1]) {
      const c = from.col + dc
      if (!inBounds(r1, c, 8)) continue
      const target = state.board[r1][c]
      if (target && target.color === enemy) {
        pushPawn({ row: r1, col: c })
      } else if (
        state.enPassantTarget &&
        state.enPassantTarget.row === r1 &&
        state.enPassantTarget.col === c
      ) {
        moves.push({ from, to: { row: r1, col: c } })
      }
    }
    return moves
  }

  if (piece.kind === 'n') {
    const deltas = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]]
    for (const [dr, dc] of deltas) {
      const r = from.row + dr
      const c = from.col + dc
      if (!inBounds(r, c, 8)) continue
      const target = state.board[r][c]
      if (!target || target.color === enemy) moves.push({ from, to: { row: r, col: c } })
    }
    return moves
  }

  if (piece.kind === 'b' || piece.kind === 'r' || piece.kind === 'q') {
    const dirs: Array<[number, number]> = []
    if (piece.kind === 'b' || piece.kind === 'q') dirs.push([-1, -1], [-1, 1], [1, -1], [1, 1])
    if (piece.kind === 'r' || piece.kind === 'q') dirs.push([-1, 0], [1, 0], [0, -1], [0, 1])
    for (const [dr, dc] of dirs) {
      let r = from.row + dr
      let c = from.col + dc
      while (inBounds(r, c, 8)) {
        const target = state.board[r][c]
        if (!target) {
          moves.push({ from, to: { row: r, col: c } })
        } else {
          if (target.color === enemy) moves.push({ from, to: { row: r, col: c } })
          break
        }
        r += dr
        c += dc
      }
    }
    return moves
  }

  // King + castling
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue
      const r = from.row + dr
      const c = from.col + dc
      if (!inBounds(r, c, 8)) continue
      const target = state.board[r][c]
      if (!target || target.color === enemy) moves.push({ from, to: { row: r, col: c } })
    }
  }

  const homeRow = piece.color === 'white' ? 7 : 0
  if (from.row === homeRow && from.col === 4 && !isSquareAttacked(state.board, from, enemy)) {
    const canKingSide = piece.color === 'white' ? state.castling.whiteKingSide : state.castling.blackKingSide
    if (
      canKingSide &&
      !state.board[homeRow][5] &&
      !state.board[homeRow][6] &&
      state.board[homeRow][7]?.kind === 'r' &&
      state.board[homeRow][7]?.color === piece.color &&
      !isSquareAttacked(state.board, { row: homeRow, col: 5 }, enemy) &&
      !isSquareAttacked(state.board, { row: homeRow, col: 6 }, enemy)
    ) {
      moves.push({ from, to: { row: homeRow, col: 6 } })
    }
    const canQueenSide = piece.color === 'white' ? state.castling.whiteQueenSide : state.castling.blackQueenSide
    if (
      canQueenSide &&
      !state.board[homeRow][1] &&
      !state.board[homeRow][2] &&
      !state.board[homeRow][3] &&
      state.board[homeRow][0]?.kind === 'r' &&
      state.board[homeRow][0]?.color === piece.color &&
      !isSquareAttacked(state.board, { row: homeRow, col: 3 }, enemy) &&
      !isSquareAttacked(state.board, { row: homeRow, col: 2 }, enemy)
    ) {
      moves.push({ from, to: { row: homeRow, col: 2 } })
    }
  }

  return moves
}

function applyUncheckedChessBoardMove(
  board: Array<Array<ChessPiece | null>>,
  move: ChessMove,
  enPassantTarget: GridCoord | null,
): Array<Array<ChessPiece | null>> {
  const next = cloneChessBoard(board)
  const piece = next[move.from.row][move.from.col]!
  next[move.from.row][move.from.col] = null

  // En passant capture removes the passed pawn on the origin rank
  if (
    piece.kind === 'p' &&
    enPassantTarget &&
    move.to.row === enPassantTarget.row &&
    move.to.col === enPassantTarget.col &&
    move.from.col !== move.to.col
  ) {
    next[move.from.row][move.to.col] = null
  }

  // Castling slides the rook across the king
  if (piece.kind === 'k' && Math.abs(move.to.col - move.from.col) === 2) {
    const row = move.from.row
    if (move.to.col === 6) {
      next[row][5] = next[row][7]
      next[row][7] = null
    } else if (move.to.col === 2) {
      next[row][3] = next[row][0]
      next[row][0] = null
    }
  }

  const promotedKind = piece.kind === 'p' && (move.to.row === 0 || move.to.row === 7)
    ? (move.promotion ?? 'q')
    : piece.kind
  next[move.to.row][move.to.col] = { color: piece.color, kind: promotedKind }
  return next
}

export function legalChessMoves(state: ChessMatchState, from?: GridCoord): ChessMove[] {
  if (state.status !== 'active') return []
  const candidates: ChessMove[] = []
  if (from) {
    candidates.push(...pseudoLegalMovesFrom(state, from))
  } else {
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        if (state.board[r][c]?.color === state.turn) {
          candidates.push(...pseudoLegalMovesFrom(state, { row: r, col: c }))
        }
      }
    }
  }
  return candidates.filter((m) => {
    const nextBoard = applyUncheckedChessBoardMove(state.board, m, state.enPassantTarget)
    return !isKingInCheck(nextBoard, state.turn)
  })
}

function hasInsufficientMaterial(board: Array<Array<ChessPiece | null>>): boolean {
  const nonKings: ChessPiece[] = []
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c]
      if (p && p.kind !== 'k') nonKings.push(p)
    }
  }
  if (nonKings.length === 0) return true
  if (nonKings.length === 1 && (nonKings[0].kind === 'b' || nonKings[0].kind === 'n')) return true
  return false
}

export function applyChessMove(
  state: ChessMatchState,
  playerId: string,
  move: ChessMove,
): GameResult<ChessMatchState> {
  if (state.status !== 'active') return { ok: false, error: 'match_not_active' }
  if (state.players[state.turn] !== playerId) return { ok: false, error: 'not_your_turn' }
  if (!inBounds(move.from.row, move.from.col, 8) || !inBounds(move.to.row, move.to.col, 8)) {
    return { ok: false, error: 'out_of_bounds' }
  }

  const legal = legalChessMoves(state, move.from)
  const matched = legal.find(
    (m) =>
      m.to.row === move.to.row &&
      m.to.col === move.to.col &&
      (m.promotion === undefined || m.promotion === (move.promotion ?? 'q')),
  )
  if (!matched) return { ok: false, error: 'illegal_move' }

  const movingPiece = state.board[move.from.row][move.from.col]!
  const captured = state.board[move.to.row][move.to.col]
  const nextBoard = applyUncheckedChessBoardMove(state.board, matched, state.enPassantTarget)

  // Update castling rights if king or rook moved or was captured on its corner square
  const castling: ChessCastlingRights = { ...state.castling }
  if (movingPiece.kind === 'k') {
    if (movingPiece.color === 'white') {
      castling.whiteKingSide = false
      castling.whiteQueenSide = false
    } else {
      castling.blackKingSide = false
      castling.blackQueenSide = false
    }
  }
  if ((move.from.row === 7 && move.from.col === 7) || (move.to.row === 7 && move.to.col === 7)) castling.whiteKingSide = false
  if ((move.from.row === 7 && move.from.col === 0) || (move.to.row === 7 && move.to.col === 0)) castling.whiteQueenSide = false
  if ((move.from.row === 0 && move.from.col === 7) || (move.to.row === 0 && move.to.col === 7)) castling.blackKingSide = false
  if ((move.from.row === 0 && move.from.col === 0) || (move.to.row === 0 && move.to.col === 0)) castling.blackQueenSide = false

  const enPassantTarget =
    movingPiece.kind === 'p' && Math.abs(move.to.row - move.from.row) === 2
      ? { row: (move.from.row + move.to.row) / 2, col: move.from.col }
      : null

  const nextTurn = oppositeChessColor(state.turn)
  const nextInCheck = isKingInCheck(nextBoard, nextTurn)
  const halfMoveClock = movingPiece.kind === 'p' || captured ? 0 : state.halfMoveClock + 1

  const provisional: ChessMatchState = {
    ...state,
    board: nextBoard,
    turn: nextTurn,
    inCheck: nextInCheck,
    castling,
    enPassantTarget,
    halfMoveClock,
    moveCount: state.moveCount + 1,
    lastMove: { from: matched.from, to: matched.to },
  }

  const replies = legalChessMoves(provisional)
  if (replies.length === 0) {
    return {
      ok: true,
      state: {
        ...provisional,
        status: nextInCheck ? 'checkmate' : 'stalemate',
        winner: nextInCheck ? state.turn : null,
      },
    }
  }

  if (halfMoveClock >= 100 || hasInsufficientMaterial(nextBoard)) {
    return { ok: true, state: { ...provisional, status: 'draw', winner: null } }
  }

  return { ok: true, state: provisional }
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. CHECKERS
// ═══════════════════════════════════════════════════════════════════════════

export type CheckersColor = 'red' | 'black'

export interface CheckersPiece {
  color: CheckersColor
  king: boolean
}

export interface CheckersMove {
  from: GridCoord
  to: GridCoord
  capture?: GridCoord
}

export interface CheckersMatchState {
  game: 'checkers'
  /** 8x8 board where dark squares have `(row + col) % 2 === 1`. Black starts rows 0–2 (moves down), Red starts rows 5–7 (moves up). */
  board: Array<Array<CheckersPiece | null>>
  players: { red: string | null; black: string | null }
  turn: CheckersColor
  forcedJumps: boolean
  /** When set, the current player must continue jumping with this exact piece. */
  mustContinueFrom: GridCoord | null
  status: 'waiting' | 'active' | 'won' | 'resigned'
  winner: CheckersColor | null
  moveCount: number
}

function cloneCheckersBoard(board: Array<Array<CheckersPiece | null>>): Array<Array<CheckersPiece | null>> {
  return board.map((row) => row.map((cell) => (cell ? { ...cell } : null)))
}

export function createCheckersMatch(
  players: { red?: string | null; black?: string | null } = {},
  opts: { forcedJumps?: boolean } = {},
): CheckersMatchState {
  const board: Array<Array<CheckersPiece | null>> = Array.from({ length: 8 }, () =>
    Array.from({ length: 8 }, () => null),
  )
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if ((r + c) % 2 !== 1) continue
      if (r < 3) board[r][c] = { color: 'black', king: false }
      else if (r > 4) board[r][c] = { color: 'red', king: false }
    }
  }
  const red = players.red ?? null
  const black = players.black ?? null
  return {
    game: 'checkers',
    board,
    players: { red, black },
    turn: 'red',
    forcedJumps: opts.forcedJumps ?? true,
    mustContinueFrom: null,
    status: red && black ? 'active' : 'waiting',
    winner: null,
    moveCount: 0,
  }
}

function checkersDirections(piece: CheckersPiece): Array<[number, number]> {
  if (piece.king) return [[-1, -1], [-1, 1], [1, -1], [1, 1]]
  return piece.color === 'red' ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]]
}

function jumpsForPiece(board: Array<Array<CheckersPiece | null>>, from: GridCoord): CheckersMove[] {
  const piece = board[from.row]?.[from.col]
  if (!piece) return []
  const enemy: CheckersColor = piece.color === 'red' ? 'black' : 'red'
  const out: CheckersMove[] = []
  for (const [dr, dc] of checkersDirections(piece)) {
    const midR = from.row + dr
    const midC = from.col + dc
    const toR = from.row + dr * 2
    const toC = from.col + dc * 2
    if (!inBounds(toR, toC, 8)) continue
    if (board[midR][midC]?.color === enemy && !board[toR][toC]) {
      out.push({ from, to: { row: toR, col: toC }, capture: { row: midR, col: midC } })
    }
  }
  return out
}

function stepsForPiece(board: Array<Array<CheckersPiece | null>>, from: GridCoord): CheckersMove[] {
  const piece = board[from.row]?.[from.col]
  if (!piece) return []
  const out: CheckersMove[] = []
  for (const [dr, dc] of checkersDirections(piece)) {
    const toR = from.row + dr
    const toC = from.col + dc
    if (inBounds(toR, toC, 8) && !board[toR][toC]) {
      out.push({ from, to: { row: toR, col: toC } })
    }
  }
  return out
}

export function legalCheckersMoves(state: CheckersMatchState): CheckersMove[] {
  if (state.status !== 'active') return []
  if (state.mustContinueFrom) {
    return jumpsForPiece(state.board, state.mustContinueFrom)
  }

  const jumps: CheckersMove[] = []
  const steps: CheckersMove[] = []
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (state.board[r][c]?.color !== state.turn) continue
      const coord = { row: r, col: c }
      jumps.push(...jumpsForPiece(state.board, coord))
      steps.push(...stepsForPiece(state.board, coord))
    }
  }
  if (state.forcedJumps && jumps.length > 0) return jumps
  return [...jumps, ...steps]
}

export function applyCheckersMove(
  state: CheckersMatchState,
  playerId: string,
  move: { from: GridCoord; to: GridCoord },
): GameResult<CheckersMatchState> {
  if (state.status !== 'active') return { ok: false, error: 'match_not_active' }
  if (state.players[state.turn] !== playerId) return { ok: false, error: 'not_your_turn' }

  const legal = legalCheckersMoves(state)
  const matched = legal.find(
    (m) =>
      m.from.row === move.from.row &&
      m.from.col === move.from.col &&
      m.to.row === move.to.row &&
      m.to.col === move.to.col,
  )
  if (!matched) return { ok: false, error: 'illegal_move' }

  const nextBoard = cloneCheckersBoard(state.board)
  const piece = { ...nextBoard[matched.from.row][matched.from.col]! }
  nextBoard[matched.from.row][matched.from.col] = null
  if (matched.capture) {
    nextBoard[matched.capture.row][matched.capture.col] = null
  }

  const crowned =
    !piece.king && ((piece.color === 'red' && matched.to.row === 0) || (piece.color === 'black' && matched.to.row === 7))
  if (crowned) piece.king = true
  nextBoard[matched.to.row][matched.to.col] = piece

  // Standard rule: if this was a capture and the piece was NOT just crowned, check for chained jumps
  if (matched.capture && !crowned) {
    const followUp = jumpsForPiece(nextBoard, matched.to)
    if (followUp.length > 0) {
      return {
        ok: true,
        state: {
          ...state,
          board: nextBoard,
          mustContinueFrom: matched.to,
          moveCount: state.moveCount + 1,
        },
      }
    }
  }

  const nextTurn: CheckersColor = state.turn === 'red' ? 'black' : 'red'
  const provisional: CheckersMatchState = {
    ...state,
    board: nextBoard,
    turn: nextTurn,
    mustContinueFrom: null,
    moveCount: state.moveCount + 1,
  }

  if (legalCheckersMoves(provisional).length === 0) {
    return { ok: true, state: { ...provisional, status: 'won', winner: state.turn } }
  }
  return { ok: true, state: provisional }
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. BATTLESHIP
// ═══════════════════════════════════════════════════════════════════════════

export type BattleshipSide = 'p1' | 'p2'
export type BattleshipOrientation = 'h' | 'v'

export const BATTLESHIP_FLEET = [
  { id: 'carrier', name: 'Carrier', length: 5 },
  { id: 'battleship', name: 'Battleship', length: 4 },
  { id: 'cruiser', name: 'Cruiser', length: 3 },
  { id: 'submarine', name: 'Submarine', length: 3 },
  { id: 'destroyer', name: 'Destroyer', length: 2 },
] as const

export type BattleshipShipId = (typeof BATTLESHIP_FLEET)[number]['id']

export interface BattleshipPlacement {
  shipId: BattleshipShipId
  row: number
  col: number
  orientation: BattleshipOrientation
}

export interface BattleshipPlacedShip extends BattleshipPlacement {
  cells: GridCoord[]
  hits: number
  sunk: boolean
}

export interface BattleshipShot {
  row: number
  col: number
  hit: boolean
  sunkShipId: BattleshipShipId | null
}

export interface BattleshipBoardState {
  ready: boolean
  ships: BattleshipPlacedShip[]
  incomingShots: BattleshipShot[]
}

export interface BattleshipMatchState {
  game: 'battleship'
  gridSize: 10
  players: { p1: string | null; p2: string | null }
  boards: { p1: BattleshipBoardState; p2: BattleshipBoardState }
  turn: BattleshipSide
  status: 'waiting' | 'placing' | 'active' | 'won' | 'resigned'
  winner: BattleshipSide | null
  moveCount: number
}

export function createBattleshipMatch(
  players: { p1?: string | null; p2?: string | null } = {},
): BattleshipMatchState {
  const p1 = players.p1 ?? null
  const p2 = players.p2 ?? null
  return {
    game: 'battleship',
    gridSize: 10,
    players: { p1, p2 },
    boards: {
      p1: { ready: false, ships: [], incomingShots: [] },
      p2: { ready: false, ships: [], incomingShots: [] },
    },
    turn: 'p1',
    status: p1 && p2 ? 'placing' : 'waiting',
    winner: null,
    moveCount: 0,
  }
}

function battleshipSideForPlayer(state: BattleshipMatchState, playerId: string): BattleshipSide | null {
  if (state.players.p1 === playerId) return 'p1'
  if (state.players.p2 === playerId) return 'p2'
  return null
}

export function placeBattleshipFleet(
  state: BattleshipMatchState,
  playerId: string,
  placements: ReadonlyArray<BattleshipPlacement>,
): GameResult<BattleshipMatchState> {
  if (state.status !== 'placing') return { ok: false, error: 'not_in_placing_phase' }
  const side = battleshipSideForPlayer(state, playerId)
  if (!side) return { ok: false, error: 'not_a_player' }
  if (placements.length !== BATTLESHIP_FLEET.length) return { ok: false, error: 'incomplete_fleet' }

  const seenShips = new Set<string>()
  const occupied = new Set<string>()
  const placed: BattleshipPlacedShip[] = []

  for (const spec of BATTLESHIP_FLEET) {
    const p = placements.find((item) => item.shipId === spec.id)
    if (!p || seenShips.has(spec.id)) return { ok: false, error: `missing_ship_${spec.id}` }
    if (p.orientation !== 'h' && p.orientation !== 'v') return { ok: false, error: 'invalid_orientation' }
    if (!Number.isInteger(p.row) || !Number.isInteger(p.col)) return { ok: false, error: 'invalid_coord' }

    const cells: GridCoord[] = []
    for (let i = 0; i < spec.length; i++) {
      const r = p.orientation === 'v' ? p.row + i : p.row
      const c = p.orientation === 'h' ? p.col + i : p.col
      if (!inBounds(r, c, state.gridSize)) return { ok: false, error: `ship_out_of_bounds_${spec.id}` }
      const key = `${r},${c}`
      if (occupied.has(key)) return { ok: false, error: 'ship_overlap' }
      occupied.add(key)
      cells.push({ row: r, col: c })
    }
    seenShips.add(spec.id)
    placed.push({ ...p, cells, hits: 0, sunk: false })
  }

  const nextBoards = {
    ...state.boards,
    [side]: {
      ready: true,
      ships: placed,
      incomingShots: [],
    },
  }
  const bothReady = nextBoards.p1.ready && nextBoards.p2.ready

  return {
    ok: true,
    state: {
      ...state,
      boards: nextBoards,
      status: bothReady ? 'active' : 'placing',
    },
  }
}

export function fireBattleshipShot(
  state: BattleshipMatchState,
  playerId: string,
  target: GridCoord,
): GameResult<BattleshipMatchState> {
  if (state.status !== 'active') return { ok: false, error: 'match_not_active' }
  const side = battleshipSideForPlayer(state, playerId)
  if (!side || side !== state.turn) return { ok: false, error: 'not_your_turn' }
  if (!Number.isInteger(target.row) || !Number.isInteger(target.col) || !inBounds(target.row, target.col, state.gridSize)) {
    return { ok: false, error: 'out_of_bounds' }
  }

  const enemy: BattleshipSide = side === 'p1' ? 'p2' : 'p1'
  const enemyBoard = state.boards[enemy]
  if (enemyBoard.incomingShots.some((s) => s.row === target.row && s.col === target.col)) {
    return { ok: false, error: 'already_fired' }
  }

  let hit = false
  let sunkShipId: BattleshipShipId | null = null
  const nextShips = enemyBoard.ships.map((ship) => {
    const isHit = ship.cells.some((c) => c.row === target.row && c.col === target.col)
    if (!isHit) return ship
    hit = true
    const nextHits = ship.hits + 1
    const sunk = nextHits >= ship.cells.length
    if (sunk) sunkShipId = ship.shipId
    return { ...ship, hits: nextHits, sunk }
  })

  const nextEnemyBoard: BattleshipBoardState = {
    ...enemyBoard,
    ships: nextShips,
    incomingShots: [...enemyBoard.incomingShots, { row: target.row, col: target.col, hit, sunkShipId }],
  }

  const allSunk = nextShips.every((s) => s.sunk)
  return {
    ok: true,
    state: {
      ...state,
      boards: {
        ...state.boards,
        [enemy]: nextEnemyBoard,
      },
      turn: allSunk ? side : enemy,
      status: allSunk ? 'won' : 'active',
      winner: allSunk ? side : null,
      moveCount: state.moveCount + 1,
    },
  }
}

/**
 * Redacts hidden (unsunk) ship placements before sending Battleship state to any client.
 * - A seated player sees all of their own ships, plus only SUNK ships & shot results on the opponent's board.
 * - A spectator (`viewerPlayerId === null` or not a player) sees only SUNK ships & shot results on both boards,
 *   unless the match has ended (`won` / `resigned`), when full boards are revealed.
 */
export function redactBattleshipForViewer(
  state: BattleshipMatchState,
  viewerPlayerId: string | null,
): BattleshipMatchState {
  if (state.status === 'won' || state.status === 'resigned') return state
  const viewerSide = viewerPlayerId ? battleshipSideForPlayer(state, viewerPlayerId) : null
  const redactBoard = (side: BattleshipSide, board: BattleshipBoardState): BattleshipBoardState => {
    if (viewerSide === side) return board
    return {
      ready: board.ready,
      ships: board.ships.filter((s) => s.sunk),
      incomingShots: board.incomingShots,
    }
  }
  return {
    ...state,
    boards: {
      p1: redactBoard('p1', state.boards.p1),
      p2: redactBoard('p2', state.boards.p2),
    },
  }
}
