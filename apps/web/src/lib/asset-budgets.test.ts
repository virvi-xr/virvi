import { describe, expect, it } from 'vitest'
import { assetBudgetBadge, budgetFilterParams, evaluateAssetBudgets } from './asset-budgets'

const MB = 1024 * 1024

describe('asset-budgets (LIV-21)', () => {
  it('classifies lightweight, 1-parcel, multi-parcel, and heavy assets accurately', () => {
    expect(assetBudgetBadge({})).toBeNull()
    expect(assetBudgetBadge({ triangleCount: 2_500, fileSizeBytes: 2 * MB })?.label).toBe('Lightweight')
    expect(assetBudgetBadge({ triangleCount: 8_000, fileSizeBytes: 4 * MB })?.label).toBe('1-Parcel Ready')
    expect(assetBudgetBadge({ triangleCount: 2_000, fileSizeBytes: 12 * MB })?.label).toBe('1-Parcel Ready')
    expect(assetBudgetBadge({ triangleCount: 25_000, fileSizeBytes: 20 * MB })?.label).toBe('Multi-Parcel')
    expect(assetBudgetBadge({ triangleCount: 55_000, fileSizeBytes: 20 * MB })?.label).toBe('Heavy')
    expect(assetBudgetBadge({ triangleCount: 4_000, fileSizeBytes: 75 * MB })?.label).toBe('Heavy')
  })

  it('produces server query params for each filter preset', () => {
    expect(budgetFilterParams('')).toEqual({})
    expect(budgetFilterParams('mobile')).toEqual({ maxTriangles: '5000', maxFileSize: String(5 * MB) })
    expect(budgetFilterParams('parcel1')).toEqual({ maxTriangles: '10000', maxFileSize: String(15 * MB) })
    expect(budgetFilterParams('parcel4')).toEqual({ maxTriangles: '40000', maxFileSize: String(60 * MB) })
  })

  it('computes per-platform budget percentages cleanly', () => {
    const checks = evaluateAssetBudgets({ triangleCount: 5_000, fileSizeBytes: 10 * MB })
    expect(checks).toHaveLength(3)
    expect(checks[0]).toMatchObject({ id: 'mobile', fits: false, trianglePct: 100, fileSizePct: 200 })
    expect(checks[1]).toMatchObject({ id: 'parcel1', fits: true, trianglePct: 50, fileSizePct: 67 })
    expect(checks[2]).toMatchObject({ id: 'parcel4', fits: true, trianglePct: 13, fileSizePct: 17 })
  })
})
