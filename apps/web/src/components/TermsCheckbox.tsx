'use client'
import { useI18n } from '@/lib/i18n/context'

/** The sign-up forms' required "I agree to the Terms" box. The links open in a new tab so the form keeps what was typed. */
export function TermsCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const { t } = useI18n()
  const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'
  return (
    <label className="flex items-start gap-2 text-sm text-gray-400">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} required
        aria-label={t('terms.checkboxAria')} className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600" />
      <span>
        {t('terms.checkboxPrefix')}{' '}
        <a href="/terms/" target="_blank" rel="noopener" className={link}>{t('terms.serviceLink')}</a>{' '}
        {t('terms.checkboxAnd')}{' '}
        <a href="/privacy/" target="_blank" rel="noopener" className={link}>{t('terms.privacyLink')}</a>.
      </span>
    </label>
  )
}
