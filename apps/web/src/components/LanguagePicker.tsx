'use client'

import { LOCALE_INFO, LOCALE_LIST, type VirviLocale } from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'

interface LanguagePickerProps {
  compact?: boolean
  id?: string
  onSaved?: () => void
}

/** Accessible 9-language selector using native script names so any user can recognize their language immediately. */
export function LanguagePicker({ compact = false, id = 'virvi-language-select', onSaved }: LanguagePickerProps) {
  const { preference, browserLocale, setLocale, t } = useI18n()
  const autoName = LOCALE_INFO[browserLocale].nativeName

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const raw = e.target.value
    const next = raw === 'auto' ? null : (raw as VirviLocale)
    setLocale(next)
      .then(() => onSaved?.())
      .catch(() => {})
  }

  return (
    <div className={compact ? 'flex items-center gap-2' : 'flex flex-col gap-1.5'}>
      <label
        htmlFor={id}
        className={compact ? 'sr-only' : 'text-xs font-medium text-gray-400'}
      >
        {t('language.label')}
      </label>
      <select
        id={id}
        aria-label={t('language.label')}
        value={preference ?? 'auto'}
        onChange={handleChange}
        className={
          compact
            ? 'w-full max-w-[11rem] truncate rounded-md border border-gray-800 bg-gray-900 px-2 py-1 text-xs text-gray-200 outline-none transition-colors hover:border-gray-700 focus:border-blue-400'
            : 'w-full max-w-sm rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none transition-colors hover:border-gray-700 focus:border-blue-400'
        }
      >
        <option value="auto">
          {compact ? t('language.autoActive', { name: autoName }) : `${t('language.auto')} — ${autoName}`}
        </option>
        {LOCALE_LIST.map((info) => (
          <option key={info.code} value={info.code}>
            {info.nativeName === info.englishName ? info.nativeName : `${info.nativeName} (${info.englishName})`}
          </option>
        ))}
      </select>
    </div>
  )
}
