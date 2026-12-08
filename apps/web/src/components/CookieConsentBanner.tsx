'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useI18n } from '@/lib/i18n/context'
import {
  COOKIE_BANNER_COPY,
  readCookieConsent,
  writeCookieConsent,
  type CookieConsentChoice,
} from '@/lib/cookie-consent'

/**
 * Accessible EU/UK & global cookie and browser-storage consent banner (LIV-36 + LIV-28).
 * Shown once until the visitor chooses "Essential only" or "Accept all".
 */
export function CookieConsentBanner() {
  const { locale } = useI18n()
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    setVisible(readCookieConsent() === null)
  }, [])

  if (!visible) return null

  const copy = COOKIE_BANNER_COPY[locale] ?? COOKIE_BANNER_COPY.en

  const choose = (choice: CookieConsentChoice) => {
    writeCookieConsent(choice)
    setVisible(false)
  }

  return (
    <aside
      role="region"
      aria-label={copy.ariaLabel}
      className="fixed bottom-4 left-4 right-4 z-40 mx-auto max-w-3xl rounded-xl border border-gray-800 bg-gray-900/95 p-4 shadow-2xl backdrop-blur"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 text-xs text-gray-300">
          <p className="font-semibold text-white">{copy.title}</p>
          <p className="mt-1 leading-relaxed text-gray-400">
            {copy.body}{' '}
            <Link href="/privacy/#cookies" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">
              {copy.privacyLink}
            </Link>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => choose('essential')}
            className="rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white"
          >
            {copy.essentialOnly}
          </button>
          <button
            type="button"
            onClick={() => choose('all')}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
          >
            {copy.acceptAll}
          </button>
        </div>
      </div>
    </aside>
  )
}
