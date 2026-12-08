'use client'

import { useState } from 'react'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { LanguagePicker } from '@/components/LanguagePicker'

const SAMPLE_DATE = new Date('2026-08-15T18:30:00Z')

export function LanguageSetting() {
  const { user, scenePass } = useAuth()
  const { t, formatDateTime, formatNumber, formatCurrencyCents } = useI18n()
  const [savedNotice, setSavedNotice] = useState(false)

  const canPersistAccount = !!user && !user.trial && !scenePass

  const handleSaved = () => {
    setSavedNotice(true)
    setTimeout(() => setSavedNotice(false), 2500)
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-gray-200">{t('language.cardTitle')}</h3>
          <p className="mt-1 text-xs text-gray-400">{t('language.cardDescription')}</p>
        </div>
        {savedNotice && (
          <span role="status" className="text-xs text-emerald-400">
            {canPersistAccount ? t('language.savedNote') : t('language.savedBrowserNote')}
          </span>
        )}
      </div>

      <LanguagePicker id="settings-language-select" onSaved={handleSaved} />

      <div className="rounded-md border border-gray-800/80 bg-gray-950/70 px-4 py-3">
        <p className="text-[11px] font-medium uppercase tracking-wider text-gray-500">
          {t('language.previewHeading')}
        </p>
        <dl className="mt-2 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
          <div>
            <dt className="text-gray-500">{t('language.previewDate')}</dt>
            <dd className="mt-0.5 font-medium text-gray-200">{formatDateTime(SAMPLE_DATE)}</dd>
          </div>
          <div>
            <dt className="text-gray-500">{t('language.previewNumber')}</dt>
            <dd className="mt-0.5 font-medium text-gray-200">{formatNumber(1234567.89)}</dd>
          </div>
          <div>
            <dt className="text-gray-500">{t('language.previewCurrency')}</dt>
            <dd className="mt-0.5 font-medium text-gray-200">{formatCurrencyCents(4999, 'USD')}</dd>
          </div>
        </dl>
      </div>
    </div>
  )
}
