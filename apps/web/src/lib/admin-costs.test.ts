import { describe, expect, it } from 'vitest'
import {
  COST_CADENCE_LABELS,
  COST_CATEGORY_OPTIONS,
  VIRVI_COST_PRESETS,
  currentMonthStr,
  formatSignedUsd,
  formatUsd,
  shiftMonthStr,
} from './admin-costs'

describe('admin-costs helpers & Virvi stack presets', () => {
  it('formats USD and signed USD cleanly', () => {
    expect(formatUsd(0)).toBe('$0.00')
    expect(formatUsd(12345)).toBe('$123.45')
    expect(formatUsd(-2500)).toBe('-$25.00')
    expect(formatSignedUsd(0)).toBe('$0.00')
    expect(formatSignedUsd(500)).toBe('+$5.00')
    expect(formatSignedUsd(-500)).toBe('-$5.00')
  })

  it('shifts YYYY-MM strings accurately across year boundaries', () => {
    expect(shiftMonthStr('2026-01', -1)).toBe('2025-12')
    expect(shiftMonthStr('2026-12', 1)).toBe('2027-01')
    expect(shiftMonthStr('2026-08', -5)).toBe('2026-03')
    expect(currentMonthStr(new Date('2026-09-05T00:00:00Z'))).toBe('2026-09')
  })

  it('provides valid Virvi stack presets with clean branding', () => {
    const validCategories = new Set(COST_CATEGORY_OPTIONS.map((c) => c.value))
    const validCadences = new Set(Object.keys(COST_CADENCE_LABELS))
    expect(VIRVI_COST_PRESETS.length).toBeGreaterThanOrEqual(8)
    for (const preset of VIRVI_COST_PRESETS) {
      expect(validCategories.has(preset.category)).toBe(true)
      expect(validCadences.has(preset.cadence)).toBe(true)
      expect(Number(preset.defaultUsd)).toBeGreaterThan(0)
      expect(preset.name.toLowerCase()).not.toContain('vlm') // virvi-rename: keep
    }
  })
})
