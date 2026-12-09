'use client'
import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { eventLiveHref, initialEventId, isOngoing, isStartingSoon, liveConsoleBannerEvent } from '@/lib/command-center'
import { ArrowUpRightIcon, CalendarIcon } from '@/components/icons'
import { Badge, EmptyState, PageHeader, Skeleton } from '@/components/ui'

/**
 * Legacy `/command-center` route (IA-4 / LIV-263):
 * Command Center now lives inside each Event's Live Console tab (`/events?id=<id>&tab=live`).
 * Redirects immediately when `?event=` is specified or an event is live / starting within 2 hours;
 * otherwise shows an event picker to jump straight into any event's Live Console.
 */
export default function CommandCenterRedirectPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <CommandCenterPicker />
    </Suspense>
  )
}

function CommandCenterPicker() {
  const { token } = useAuth()
  const { t } = useI18n()
  const api = useApi()
  const router = useRouter()
  const linkedEventId = useSearchParams().get('event')
  const [events, setEvents] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [redirecting, setRedirecting] = useState(false)

  useEffect(() => {
    if (!token) return
    let live = true
    api.getEvents()
      .then((data) => {
        if (!live) return
        const list = data.events ?? []
        setEvents(list)
        const direct = initialEventId(list, linkedEventId)
        const active = direct || liveConsoleBannerEvent(list)?.event.id || ''
        if (active) {
          setRedirecting(true)
          router.replace(eventLiveHref(active))
          return
        }
        setLoading(false)
      })
      .catch(() => { if (live) setLoading(false) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, linkedEventId])

  if (loading || redirecting) return <Skeleton />

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        crumbs={[t('eventsPage.crumbWorkspace'), { label: t('eventsPage.crumbEvents'), href: '/events' }, t('cmdCenter.title')]}
        title={t('cmdCenter.title')}
        subtitle={t('cmdCenter.subtitle')}
      />

      {events.length === 0 ? (
        <EmptyState
          icon={<CalendarIcon size={40} />}
          title={t('cmdCenter.emptyTitle')}
          body={t('cmdCenter.emptyBody')}
          action={
            <Link
              href="/events?create=1"
              className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hover"
            >
              {t('cmdCenter.createEvent')}
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-gray-900">
          {events.map((evt) => {
            const live = isOngoing(evt)
            const soon = isStartingSoon(evt)
            return (
              <li key={evt.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-sm font-medium text-white">{evt.name}</p>
                    {live && <Badge tone="success">{t('cmdCenter.liveNow')}</Badge>}
                    {!live && soon && <Badge tone="warning">{t('cmdCenter.startingSoon')}</Badge>}
                  </div>
                  {evt.startTime && (
                    <p className="mt-0.5 text-xs text-gray-400">
                      {new Date(evt.startTime).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    </p>
                  )}
                </div>
                <Link
                  href={eventLiveHref(evt.id)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-gray-700"
                >
                  {t('cmdCenter.openLiveConsole')} <ArrowUpRightIcon size={13} />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
