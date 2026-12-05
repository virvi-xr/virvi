/**
 * Where the bell's panel goes (LIV-276). The panel is drawn straight into the page body so the sidebar can't trap it
 * under the page, which means it's placed by hand: under the bell on a wide screen, across a phone under its top bar,
 * and never past the edge of the screen.
 */

export const PANEL_WIDTH = 320
const MARGIN = 12
const GAP = 8
const WIDE = 768 // Tailwind's md: where the sidebar (and its bell) shows
const PHONE_TOP = 64

type Box = { top: number; bottom: number; left: number; right: number }
export type PanelPlace = { top: number; left: number; width: number; maxHeight: number }

export function panelPosition(bell: Box, screen: { width: number; height: number }, align: 'left' | 'right'): PanelPlace {
  const tall = (top: number) => Math.max(120, Math.min(Math.round(screen.height * 0.7), screen.height - top - MARGIN))
  if (screen.width < WIDE) return { top: PHONE_TOP, left: MARGIN, width: screen.width - 2 * MARGIN, maxHeight: tall(PHONE_TOP) }
  const width = Math.min(PANEL_WIDTH, screen.width - 2 * MARGIN)
  const want = align === 'right' ? bell.right - width : bell.left
  const left = Math.max(MARGIN, Math.min(want, screen.width - MARGIN - width))
  const top = bell.bottom + GAP
  return { top, left, width, maxHeight: tall(top) }
}
