'use client'

import { useI18n } from '@/lib/i18n/context'
import type { DuressRecipientAlertDto } from '@/lib/proof'
import { safeHttpUrl } from '@/lib/safe-url'

interface Props {
  alert: DuressRecipientAlertDto
}

export default function DuressRecipientBanner({ alert }: Props) {
  const { t, formatDateTime } = useI18n()
  const safeMapUrl = safeHttpUrl(alert.mapsUrl)

  if (alert.status === 'resolved') {
    return (
      <section
        role="status"
        aria-label={t('proof.duress.resolvedTitle')}
        className="rounded-2xl border border-emerald-700/70 bg-emerald-950/50 p-5 text-emerald-100"
      >
        <h2 className="text-sm font-bold text-emerald-200">{t('proof.duress.resolvedTitle')}</h2>
        <p className="mt-1 text-xs leading-relaxed text-emerald-100/90">
          {t('proof.duress.resolvedBody', {
            name: alert.displayName,
            handle: alert.handle,
            time: formatDateTime(alert.resolvedAt ?? alert.triggeredAt),
          })}
        </p>
      </section>
    )
  }

  return (
    <section
      role="alert"
      aria-label={t('proof.duress.bannerTitle')}
      className="rounded-2xl border-2 border-red-500 bg-red-950/80 p-5 text-red-50 shadow-lg shadow-red-950/40"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex rounded-full bg-red-600 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">
          {t('proof.duress.bannerTitle')}
        </span>
      </div>

      <p className="mt-2.5 text-sm font-semibold leading-relaxed text-white">
        {t('proof.duress.bannerWarning', {
          name: alert.displayName,
          handle: alert.handle,
          time: formatDateTime(alert.triggeredAt),
        })}
      </p>

      {alert.customInstructions && (
        <div className="mt-3 rounded-xl border border-red-400/50 bg-red-900/50 p-3.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-red-200">
            {t('proof.duress.instructionsHeading', { name: alert.displayName })}
          </p>
          <p className="mt-1 whitespace-pre-wrap text-sm text-white">{alert.customInstructions}</p>
        </div>
      )}

      {alert.locationSummary && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-red-100">
          <span className="font-semibold text-red-200">{t('proof.duress.locationLabel')}:</span>
          <span>{alert.locationSummary}</span>
          {safeMapUrl && (
            <a
              href={safeMapUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-white underline hover:text-red-200"
            >
              {t('proof.duress.openMap')}
            </a>
          )}
        </div>
      )}

      <p className="mt-3 text-xs text-red-200/90">{t('proof.duress.visibilityNote')}</p>
    </section>
  )
}
