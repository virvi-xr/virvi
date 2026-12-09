'use client'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const POINTS: ReadonlyArray<{ titleKey: MessageKey; textKey: MessageKey }> = [
  { titleKey: 'landing.earn.p1.title', textKey: 'landing.earn.p1.text' },
  { titleKey: 'landing.earn.p2.title', textKey: 'landing.earn.p2.text' },
  { titleKey: 'landing.earn.p3.title', textKey: 'landing.earn.p3.text' },
]

export function EarnBand() {
  const { t } = useI18n()
  return (
    <section className="border-y border-blue-800 bg-blue-950/60">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1fr_1.4fr]">
        <div>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium text-blue-300">{t('landing.earn.eyebrow')}</p>
            <span className="rounded-full bg-blue-400/15 px-2.5 py-0.5 text-xs font-medium text-blue-300">{t('landing.earn.badge')}</span>
          </div>
          <h2 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">{t('landing.earn.title')}</h2>
          <p className="mt-4 max-w-md leading-relaxed text-gray-300">
            {t('landing.earn.body')}
          </p>
        </div>
        <ul className="grid gap-6 sm:grid-cols-3">
          {POINTS.map((p) => (
            <li key={p.titleKey} className="border-t-2 border-accent pt-4">
              <h3 className="font-semibold text-white">{t(p.titleKey)}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-400">{t(p.textKey)}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
