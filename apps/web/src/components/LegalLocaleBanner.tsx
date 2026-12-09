'use client'

import { useI18n } from '@/lib/i18n/context'
import { LanguagePicker } from '@/components/LanguagePicker'
import { LEGAL_SUMMARY_COPY } from '@/lib/cookie-consent'

/** Localized 9-language plain-language summary + language switcher for /privacy and /terms (LIV-36 + LIV-28). */
export function LegalLocaleBanner({ page }: { page: 'privacy' | 'terms' }) {
  const { locale } = useI18n()
  const copy = LEGAL_SUMMARY_COPY[locale] ?? LEGAL_SUMMARY_COPY.en

  return (
    <section
      aria-label={page === 'privacy' ? copy.privacyTitle : copy.termsTitle}
      className="mt-6 rounded-xl border border-gray-800 bg-gray-900/70 p-4 text-xs text-gray-300"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <strong className="text-sm text-white">{page === 'privacy' ? copy.privacyTitle : copy.termsTitle}</strong>
        <LanguagePicker compact placement="down" align="right" />
      </div>
      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-gray-300">
        <li>{copy.agePoint}</li>
        <li>{copy.cookiesPoint}</li>
        <li>{copy.rightsPoint}</li>
        <li>{copy.subprocessorsPoint}</li>
      </ul>
      {copy.englishControllingNote && (
        <p className="mt-3 text-[11px] text-gray-400">{copy.englishControllingNote}</p>
      )}
    </section>
  )
}
