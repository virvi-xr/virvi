'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { WhatsOnShell } from '@/components/whats-on/WhatsOnShell'
import { CreateEventForm } from '@/components/events/CreateEventForm'
import { useI18n } from '@/lib/i18n/context'

function SubmitEventInner() {
  const { t } = useI18n()
  const searchParams = useSearchParams()
  const resume = searchParams.get('resume') === '1'

  return (
    <WhatsOnShell>
      <div className="mx-auto max-w-3xl px-4 pb-16 pt-8 sm:px-6 sm:pt-10">
        <div className="mb-6">
          <Link href="/whats-on/" className="text-sm text-blue-300 hover:text-blue-200 underline underline-offset-4">
            {t('wo.submit.back')}
          </Link>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
            {t('wo.submitEvent')}
          </h1>
          <p className="mt-2 text-sm text-gray-300">
            {t('wo.submit.intro')}
          </p>
        </div>

        <CreateEventForm mode="public" resumeFromDraft={resume} />
      </div>
    </WhatsOnShell>
  )
}

export default function SubmitEventClient() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-950" />}>
      <SubmitEventInner />
    </Suspense>
  )
}
