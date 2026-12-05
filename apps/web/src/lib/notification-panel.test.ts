import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { panelPosition, PANEL_WIDTH } from './notification-panel'

/** LIV-276: the bell's panel sits on its own layer, under the bell, and never off screen. */
describe('panelPosition', () => {
  const bell = { top: 20, bottom: 52, left: 200, right: 232 }

  it('opens under the bell, lined up with its left edge, on a wide screen', () => {
    expect(panelPosition(bell, { width: 1440, height: 900 }, 'left')).toEqual({ top: 60, left: 200, width: PANEL_WIDTH, maxHeight: 630 })
  })

  it('lines up with the right edge when asked', () => {
    expect(panelPosition({ ...bell, left: 600, right: 632 }, { width: 1440, height: 900 }, 'right')).toEqual({ top: 60, left: 632 - PANEL_WIDTH, width: PANEL_WIDTH, maxHeight: 630 })
  })

  it('is pulled back inside a screen it would run off', () => {
    expect(panelPosition({ top: 20, bottom: 52, left: 900, right: 932 }, { width: 1000, height: 900 }, 'left').left).toBe(1000 - 12 - PANEL_WIDTH)
    expect(panelPosition({ top: 20, bottom: 52, left: 4, right: 36 }, { width: 1000, height: 900 }, 'right').left).toBe(12)
  })

  it('fills the width of a phone, under its top bar', () => {
    expect(panelPosition(bell, { width: 390, height: 800 }, 'left')).toEqual({ top: 64, left: 12, width: 366, maxHeight: 560 })
  })
})

describe('the bell', () => {
  const src = readFileSync(fileURLToPath(new URL('../components/NotificationBell.tsx', import.meta.url)), 'utf8')

  it('draws its panel straight into the page body, so no part of the page can cover it', () => {
    expect(src).toMatch(/createPortal\([\s\S]*document\.body\)/)
    expect(src).not.toMatch(/md:absolute/)
  })

  it('takes keyboard focus into the panel when it opens and gives it back to the bell on Escape', () => {
    expect(src).toMatch(/panel\.current\?\.focus\(\)/)
    expect(src).toMatch(/tabIndex=\{-1\}/)
    expect(src).toMatch(/aria-controls=/)
    expect(src).toMatch(/Escape[\s\S]{0,120}button\.current\?\.focus\(\)/)
  })

  it('gives the panel the dark scroll bar', () => {
    expect(src).toContain('panel-scroll')
    const css = readFileSync(fileURLToPath(new URL('../styles/globals.css', import.meta.url)), 'utf8')
    expect(css).toMatch(/\.panel-scroll\s*{[^}]*color-scheme:\s*dark/)
  })
})
