'use client'
import { ShieldIcon } from '@/components/icons'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const PILLARS: ReadonlyArray<{ titleKey: MessageKey; textKey: MessageKey }> = [
  { titleKey: 'landing.trust.p1.title', textKey: 'landing.trust.p1.text' },
  { titleKey: 'landing.trust.p2.title', textKey: 'landing.trust.p2.text' },
  { titleKey: 'landing.trust.p3.title', textKey: 'landing.trust.p3.text' },
  { titleKey: 'landing.trust.p4.title', textKey: 'landing.trust.p4.text' },
]

/**
 * Concise "Never get locked out again" trust strip on the landing page (IA-7 / LIV-266).
 * Directly addresses creator ownership and platform independence.
 */
export function TrustStrip() {
  const { t } = useI18n()
  return (
    <section aria-labelledby="trust-strip-heading" className="border-y border-gray-800 bg-gray-900/50">
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-2 text-xs font-medium uppercase tracking-[0.2em] text-accent">
              <ShieldIcon size={15} /> {t('landing.trust.eyebrow')}
            </p>
            <h2 id="trust-strip-heading" className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              {t('landing.trust.title')}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-gray-300">
              {t('landing.trust.body')}
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            <a href="/trust/" className="rounded-md border border-accent/60 bg-accent/10 px-3.5 py-2 font-medium text-white hover:border-accent hover:bg-accent/20">
              {t('landing.trust.linkHub')}
            </a>
            <a href="/proof/" className="rounded-md border border-gray-700 px-3.5 py-2 font-medium text-gray-200 hover:border-accent hover:text-white">
              {t('landing.trust.linkProof')}
            </a>
            <a href="/transparency/" className="rounded-md border border-gray-700 px-3.5 py-2 font-medium text-gray-200 hover:border-accent hover:text-white">
              {t('landing.trust.linkTransparency')}
            </a>
            <a href="/continuity/" className="rounded-md border border-gray-700 px-3.5 py-2 font-medium text-gray-200 hover:border-accent hover:text-white">
              {t('landing.trust.linkContinuity')}
            </a>
          </div>
        </div>

        <ul className="mt-8 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((p) => (
            <li key={p.titleKey} className="rounded-lg border border-gray-800 bg-gray-950/70 p-5">
              <h3 className="text-sm font-semibold text-white">{t(p.titleKey)}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-400">{t(p.textKey)}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
