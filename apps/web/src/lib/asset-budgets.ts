/**
 * 3D Asset Platform Performance Budget Evaluation (LIV-21).
 *
 * Compares a model's triangle count and file size against real world/device budgets so scene
 * owners know before placing whether a model fits Mobile/AR, a single Decentraland parcel, or
 * a multi-parcel build.
 */

import type { Tone } from '@/components/ui'

const MB = 1024 * 1024

export type BudgetPresetId = '' | 'mobile' | 'parcel1' | 'parcel4'

export interface BudgetPreset {
  id: Exclude<BudgetPresetId, ''>
  label: string
  shortLabel: string
  maxTriangles: number
  maxFileSizeBytes: number
}

export const BUDGET_PRESETS: readonly BudgetPreset[] = [
  { id: 'mobile', label: 'Mobile / AR ready (≤ 5K tris, ≤ 5 MB)', shortLabel: 'Mobile / AR', maxTriangles: 5_000, maxFileSizeBytes: 5 * MB },
  { id: 'parcel1', label: '1-parcel ready (≤ 10K tris, ≤ 15 MB)', shortLabel: 'DCL 1-Parcel', maxTriangles: 10_000, maxFileSizeBytes: 15 * MB },
  { id: 'parcel4', label: '4-parcel ready (≤ 40K tris, ≤ 60 MB)', shortLabel: 'DCL 4-Parcel', maxTriangles: 40_000, maxFileSizeBytes: 60 * MB },
] as const

export interface AssetMetrics {
  triangleCount?: number | null
  fileSizeBytes?: number | null
}

export interface BudgetSummaryBadge {
  label: string
  tone: Tone
  hint: string
}

export interface PlatformBudgetCheck {
  id: BudgetPreset['id']
  label: string
  fits: boolean
  trianglePct: number | null
  fileSizePct: number | null
  maxTriangles: number
  maxFileSizeBytes: number
}

/** Query parameters (`maxTriangles`, `maxFileSize`) for a selected Catalog budget preset. */
export function budgetFilterParams(preset: BudgetPresetId): { maxTriangles?: string; maxFileSize?: string } {
  const found = BUDGET_PRESETS.find((p) => p.id === preset)
  if (!found) return {}
  return {
    maxTriangles: String(found.maxTriangles),
    maxFileSize: String(found.maxFileSizeBytes),
  }
}

/** Concise badge summarizing the tightest platform budget this asset satisfies. */
export function assetBudgetBadge(metrics: AssetMetrics): BudgetSummaryBadge | null {
  const tris = typeof metrics.triangleCount === 'number' && metrics.triangleCount >= 0 ? metrics.triangleCount : null
  const bytes = typeof metrics.fileSizeBytes === 'number' && metrics.fileSizeBytes > 0 ? metrics.fileSizeBytes : null
  if (tris === null && bytes === null) return null

  const fits = (p: BudgetPreset) =>
    (tris === null || tris <= p.maxTriangles) && (bytes === null || bytes <= p.maxFileSizeBytes)

  if (fits(BUDGET_PRESETS[0])) {
    return { label: 'Lightweight', tone: 'success', hint: 'Fits Mobile, AR headsets, and single-parcel scenes.' }
  }
  if (fits(BUDGET_PRESETS[1])) {
    return { label: '1-Parcel Ready', tone: 'info', hint: 'Fits within a single Decentraland parcel budget (10K tris / 15 MB).' }
  }
  if (fits(BUDGET_PRESETS[2])) {
    return { label: 'Multi-Parcel', tone: 'warning', hint: 'Best suited for 2×2+ multi-parcel spaces or Worlds (up to 40K tris / 60 MB).' }
  }
  return { label: 'Heavy', tone: 'danger', hint: 'Exceeds standard 4-parcel budgets — check total scene budget before deploying.' }
}

/** Per-platform budget breakdown for the Asset Detail page. */
export function evaluateAssetBudgets(metrics: AssetMetrics): PlatformBudgetCheck[] {
  const tris = typeof metrics.triangleCount === 'number' && metrics.triangleCount >= 0 ? metrics.triangleCount : null
  const bytes = typeof metrics.fileSizeBytes === 'number' && metrics.fileSizeBytes > 0 ? metrics.fileSizeBytes : null

  return BUDGET_PRESETS.map((p) => {
    const trianglePct = tris === null ? null : Math.round((tris / p.maxTriangles) * 100)
    const fileSizePct = bytes === null ? null : Math.round((bytes / p.maxFileSizeBytes) * 100)
    const fits = (tris === null || tris <= p.maxTriangles) && (bytes === null || bytes <= p.maxFileSizeBytes)
    return {
      id: p.id,
      label: p.shortLabel,
      fits,
      trianglePct,
      fileSizePct,
      maxTriangles: p.maxTriangles,
      maxFileSizeBytes: p.maxFileSizeBytes,
    }
  })
}
