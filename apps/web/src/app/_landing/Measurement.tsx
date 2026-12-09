'use client'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const LEVELS: ReadonlyArray<{ titleKey: MessageKey; textKey: MessageKey; key?: boolean }> = [
  { titleKey: 'landing.measure.l1.title', textKey: 'landing.measure.l1.text' },
  { titleKey: 'landing.measure.l2.title', textKey: 'landing.measure.l2.text', key: true },
  { titleKey: 'landing.measure.l3.title', textKey: 'landing.measure.l3.text' },
  { titleKey: 'landing.measure.l4.title', textKey: 'landing.measure.l4.text' },
]

export function Measurement({ onAdvertise }: { onAdvertise: () => void }) {
  const { t } = useI18n()
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
      <h2 className="max-w-2xl text-3xl font-semibold tracking-tight text-white sm:text-4xl">{t('landing.measure.title')}</h2>
      <p className="mt-3 max-w-xl text-gray-400">{t('landing.measure.subtitle')}</p>
      <ol className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {LEVELS.map((l, i) => (
          <li
            key={l.titleKey}
            className={`rounded-lg border p-5 ${l.key ? 'border-accent bg-blue-950/60' : 'border-gray-800 bg-gray-900'}`}
          >
            <span className={`text-sm font-medium ${l.key ? 'text-blue-300' : 'text-gray-500'}`}>{t('landing.measure.levelLabel', { n: i + 1 })}</span>
            <h3 className="mt-1 text-lg font-semibold text-white">{t(l.titleKey)}</h3>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">{t(l.textKey)}</p>
          </li>
        ))}
      </ol>
      <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-3">
        <button type="button" onClick={onAdvertise} className="clip-corner bg-accent px-6 py-3 font-semibold text-accent-ink hover:bg-accent-hover">
          {t('landing.hero.advertiseCta')}
        </button>
        <p className="text-sm text-gray-500">{t('landing.measure.walletNote')}</p>
      </div>
    </section>
  )
}
