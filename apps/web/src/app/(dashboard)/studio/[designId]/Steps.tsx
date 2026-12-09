'use client'
import type { Step } from '@/lib/studio'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const STEP_KEYS: Record<Step, MessageKey> = {
  design: 'studioWs.stepDesign',
  inspect: 'studioWs.stepInspect',
  avatar: 'studioWs.stepAvatar',
  emotes: 'studioWs.stepEmotes',
  tour: 'studioWs.stepTour',
  scale: 'studioWs.stepScale',
  finalize: 'studioWs.stepFinalize',
}

/** The preview's steps: any can be opened at any time, and none has to be. */
export default function Steps({ steps, current, onPick }: { steps: Step[]; current: Step; onPick: (step: Step) => void }) {
  const { t } = useI18n()
  return (
    <div role="tablist" aria-label={t('studioWs.stepsAria')} onKeyDown={rovingKeys} className="flex flex-wrap gap-1 border-b border-gray-800 p-2">
      {steps.map((s, i) => (
        <button key={s} type="button" role="tab" aria-selected={current === s} tabIndex={rovingTabIndex(current === s, i, steps.includes(current))} onClick={() => onPick(s)}
          className={`flex shrink-0 items-center gap-1.5 rounded px-3 py-1.5 text-sm ${current === s ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}>
          <span className="font-mono text-xs text-gray-500">{i + 1}</span>
          {t(STEP_KEYS[s])}
        </button>
      ))}
    </div>
  )
}
