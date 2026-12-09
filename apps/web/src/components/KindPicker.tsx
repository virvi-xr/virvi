'use client'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { DESIGN_CHOICES, type DesignChoice } from '@/lib/studio'

const KIND_KEYS: Record<DesignChoice, MessageKey> = {
  wearable: 'kind.wearable',
  emote: 'kind.emote',
  building: 'kind.building',
  decor: 'kind.decor',
}

/** What are you making? The Studio's choice chips (Wearable, Emote, Building, Decor), shared by the new-design form and the public try page. */
export function KindPicker({ value, onChange, name = 'kind' }: { value: DesignChoice; onChange: (c: DesignChoice) => void; name?: string }) {
  const { t } = useI18n()
  return (
    <div role="radiogroup" className="inline-flex flex-wrap rounded-md border border-gray-800 p-0.5 text-sm">
      {DESIGN_CHOICES.map(([c]) => (
        <label key={c} className={`cursor-pointer rounded px-3 py-1.5 ${value === c ? 'bg-white/[0.06] text-white' : 'text-gray-400 hover:text-white'}`}>
          <input type="radio" name={name} className="sr-only" value={c} checked={value === c} onChange={() => onChange(c)} />
          {t(KIND_KEYS[c])}
        </label>
      ))}
    </div>
  )
}
