'use client'

import {
  PRIVACY_BUTTON_ANCHORS,
  PRIVACY_BUTTON_PCT_LIMIT,
  PRIVACY_BUTTON_PX_LIMIT_X,
  PRIVACY_BUTTON_PX_LIMIT_Y,
  privacyButtonPlacement,
  type PrivacyButtonAnchor,
  type PrivacyButtonConfig,
  type PrivacyButtonOffsetUnit,
} from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const ANCHOR_KEYS: Record<PrivacyButtonAnchor, MessageKey> = {
  column: 'sceneEd.privAnchor.column',
  'top-left': 'sceneEd.privAnchor.top-left',
  'top-center': 'sceneEd.privAnchor.top-center',
  'top-right': 'sceneEd.privAnchor.top-right',
  'bottom-left': 'sceneEd.privAnchor.bottom-left',
  'bottom-center': 'sceneEd.privAnchor.bottom-center',
  'bottom-right': 'sceneEd.privAnchor.bottom-right',
}

interface Props {
  idPrefix: string
  value: PrivacyButtonConfig
  onChange: (next: PrivacyButtonConfig) => void
  disabled?: boolean
}

const VIRTUAL_W = 1920
const VIRTUAL_H = 1080

/** Compute preview percentage coordinates (0..100%) on the 16:9 viewport box. */
function previewStyle(cfg: PrivacyButtonConfig): React.CSSProperties {
  const placement = privacyButtonPlacement(cfg, VIRTUAL_W, VIRTUAL_H)
  if (placement.mode === 'column') {
    const rightPct = Math.max(0, Math.min(92, ((12 - placement.dx) / VIRTUAL_W) * 100))
    const bottomPct = Math.max(0, Math.min(90, ((160 - placement.dy) / VIRTUAL_H) * 100))
    return { right: `${rightPct}%`, bottom: `${bottomPct}%` }
  }
  const pos = placement.position ?? {}
  const style: React.CSSProperties = {}
  if (pos.left !== undefined) style.left = `${Math.max(0, Math.min(90, (pos.left / VIRTUAL_W) * 100))}%`
  if (pos.right !== undefined) style.right = `${Math.max(0, Math.min(90, (pos.right / VIRTUAL_W) * 100))}%`
  if (pos.top !== undefined) style.top = `${Math.max(0, Math.min(88, (pos.top / VIRTUAL_H) * 100))}%`
  if (pos.bottom !== undefined) style.bottom = `${Math.max(0, Math.min(88, (pos.bottom / VIRTUAL_H) * 100))}%`
  return style
}

export function PrivacyButtonConfigurator({ idPrefix, value, onChange, disabled }: Props) {
  const { t } = useI18n()
  const maxX = value.unit === '%' ? PRIVACY_BUTTON_PCT_LIMIT : PRIVACY_BUTTON_PX_LIMIT_X
  const maxY = value.unit === '%' ? PRIVACY_BUTTON_PCT_LIMIT : PRIVACY_BUTTON_PX_LIMIT_Y

  const setField = <K extends keyof PrivacyButtonConfig>(key: K, nextVal: PrivacyButtonConfig[K]) => {
    onChange({ ...value, [key]: nextVal })
  }

  const handleUnitChange = (nextUnit: PrivacyButtonOffsetUnit) => {
    if (nextUnit === value.unit) return
    // Convert current offset cleanly when switching between px and %
    const nextX =
      nextUnit === '%'
        ? Math.round((value.offsetX / VIRTUAL_W) * 1000) / 10
        : Math.round((value.offsetX / 100) * VIRTUAL_W)
    const nextY =
      nextUnit === '%'
        ? Math.round((value.offsetY / VIRTUAL_H) * 1000) / 10
        : Math.round((value.offsetY / 100) * VIRTUAL_H)
    onChange({ ...value, unit: nextUnit, offsetX: nextX, offsetY: nextY })
  }

  const clampNum = (raw: string, limit: number): number => {
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return 0
    return Math.max(-limit, Math.min(limit, parsed))
  }

  return (
    <div className="space-y-4">
      <label className="flex items-start gap-2.5 text-sm text-gray-200">
        <input
          type="checkbox"
          checked={value.visible}
          disabled={disabled}
          onChange={(e) => setField('visible', e.target.checked)}
          className="mt-0.5 rounded border-gray-600 bg-gray-950"
        />
        <span>
          <strong className="font-medium text-white">{t('sceneEd.privShowLabel')}</strong>
          <span className="mt-0.5 block text-xs text-gray-400">
            {t('sceneEd.privShowDesc')}
          </span>
        </span>
      </label>

      {value.visible && (
        <div className="grid gap-4 lg:grid-cols-[1fr_240px]">
          <div className="space-y-4">
            {/* Pre-selected anchors */}
            <div>
              <p className="text-xs font-medium text-gray-300">{t('sceneEd.privPositionLabel')}</p>
              <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {PRIVACY_BUTTON_ANCHORS.map((anchor: PrivacyButtonAnchor) => {
                  const selected = value.position === anchor
                  return (
                    <button
                      key={anchor}
                      type="button"
                      disabled={disabled}
                      aria-pressed={selected}
                      onClick={() => setField('position', anchor)}
                      className={`rounded-md border px-2.5 py-2 text-left text-xs transition-colors ${
                        anchor === 'column' ? 'col-span-2 sm:col-span-3' : ''
                      } ${
                        selected
                          ? 'border-accent bg-accent/15 font-medium text-white'
                          : 'border-gray-800 bg-gray-950/70 text-gray-300 hover:border-gray-700 hover:text-white'
                      }`}
                    >
                      {t(ANCHOR_KEYS[anchor])}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Offset controls */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor={`${idPrefix}-unit`} className="block text-xs font-medium text-gray-300">
                  {t('sceneEd.privOffsetUnit')}
                </label>
                <select
                  id={`${idPrefix}-unit`}
                  value={value.unit}
                  disabled={disabled}
                  onChange={(e) => handleUnitChange(e.target.value as PrivacyButtonOffsetUnit)}
                  className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="px">{t('sceneEd.privUnitPx')}</option>
                  <option value="%">{t('sceneEd.privUnitPct')}</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${idPrefix}-offset-x`} className="block text-xs font-medium text-gray-300">
                  {t('sceneEd.privOffsetX', { unit: value.unit })}
                </label>
                <input
                  id={`${idPrefix}-offset-x`}
                  type="number"
                  step={value.unit === '%' ? 0.5 : 4}
                  min={-maxX}
                  max={maxX}
                  disabled={disabled}
                  value={value.offsetX}
                  onChange={(e) => setField('offsetX', clampNum(e.target.value, maxX))}
                  className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-2.5 py-1.5 font-mono text-xs text-white"
                />
              </div>
              <div>
                <label htmlFor={`${idPrefix}-offset-y`} className="block text-xs font-medium text-gray-300">
                  {t('sceneEd.privOffsetY', { unit: value.unit })}
                </label>
                <input
                  id={`${idPrefix}-offset-y`}
                  type="number"
                  step={value.unit === '%' ? 0.5 : 4}
                  min={-maxY}
                  max={maxY}
                  disabled={disabled}
                  value={value.offsetY}
                  onChange={(e) => setField('offsetY', clampNum(e.target.value, maxY))}
                  className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-2.5 py-1.5 font-mono text-xs text-white"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
              <span>
                {t('sceneEd.privOffsetHint')}
              </span>
              {(value.offsetX !== 0 || value.offsetY !== 0) && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange({ ...value, offsetX: 0, offsetY: 0 })}
                  className="text-blue-300 underline underline-offset-2 hover:text-white"
                >
                  {t('sceneEd.privResetOffset')}
                </button>
              )}
            </div>
          </div>

          {/* Mini 16:9 viewport preview */}
          <div>
            <p className="text-xs font-medium text-gray-300">{t('sceneEd.privPreviewLabel')}</p>
            <div
              aria-hidden="true"
              className="relative mt-2 aspect-video w-full overflow-hidden rounded-lg border border-gray-800 bg-gray-950"
            >
              {/* Subtle reference grid & DCL card column guide */}
              <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-gray-800/60" />
              <div className="pointer-events-none absolute inset-y-0 left-1/2 border-l border-dashed border-gray-800/60" />
              <div
                className="pointer-events-none absolute right-[0.6%] bottom-[14.8%] h-[34%] w-[17%] rounded border border-dashed border-gray-700/60 bg-gray-900/40"
                title={t('sceneEd.privCardColumnTitle')}
              />
              {/* Privacy chip preview */}
              <span
                style={previewStyle(value)}
                className="absolute rounded border border-gray-700 bg-gray-900/95 px-1.5 py-0.5 text-[9px] font-medium text-gray-200 shadow"
              >
                {t('sceneEd.privChipLabel')}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-gray-500">
              {t('sceneEd.privPreviewHint')}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
