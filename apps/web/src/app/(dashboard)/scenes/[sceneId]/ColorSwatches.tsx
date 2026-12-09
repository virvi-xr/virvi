'use client'
import { FRAME_SWATCHES } from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const SWATCH_KEYS: Record<string, MessageKey> = {
  '#1c1c1c': 'sceneEd.swatch.black',
  '#f2f2f2': 'sceneEd.swatch.white',
  '#6b4a2b': 'sceneEd.swatch.wood',
  '#b08850': 'sceneEd.swatch.oak',
  '#c9a227': 'sceneEd.swatch.gold',
  '#a8a9ad': 'sceneEd.swatch.silver',
}

/**
 * A colour picked from the frame swatches or any colour (#rrggbb). Frames (LIV-129) and giveaway kiosks' booth colours
 * use it.
 */
export function ColorSwatches({ value, onChange, label }: { value: string; onChange: (hex: string) => void; label?: string }) {
  const { t } = useI18n()
  const resolvedLabel = label ?? t('sceneEd.colorLabel')
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={resolvedLabel}>
      <span className="text-xs text-gray-500">{resolvedLabel}</span>
      {FRAME_SWATCHES.map((s) => {
        const swatchLabel = SWATCH_KEYS[s.color] ? t(SWATCH_KEYS[s.color]) : s.label
        return (
          <button key={s.color} type="button" title={swatchLabel} aria-label={swatchLabel} aria-pressed={value === s.color}
            onClick={() => onChange(s.color)}
            className={`h-6 w-6 rounded border ${value === s.color ? 'border-blue-400 ring-2 ring-blue-500' : 'border-gray-600'}`}
            style={{ backgroundColor: s.color }} />
        )
      })}
      <label className="flex items-center gap-1 text-xs text-gray-500">{t('sceneEd.anyColor')}
        <input type="color" value={value} onChange={(e) => onChange(e.target.value.toLowerCase())} aria-label={t('sceneEd.anyColorAria', { label: resolvedLabel })}
          className="h-6 w-8 cursor-pointer rounded border border-gray-700 bg-gray-950" />
      </label>
    </div>
  )
}
