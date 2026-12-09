'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { eventLiveHref, liveConsoleBannerEvent, type PickableEvent } from '@/lib/command-center'
import { ArrowUpRightIcon } from '@/components/icons'

/**
 * Compact header shortcut (IA-4 / LIV-263):
 * Appears whenever the signed-in host has an event live now or starting within 2 hours,
 * linking directly into that event's unified Live Console (`/events?id=<id>&tab=live`).
 */
export function LiveEventPill() {
  const { t } = useI18n()
  const { token, user, scenePass } = useAuth()
  const api = useApi()
  const pathname = usePathname()
  const [events, setEvents] = useState<Array<PickableEvent & { name?: string }>>([])
  const [now, setNow] = useState(() => Date.now())

  const enabled = !!token && !!user && !user.trial && !scenePass

  useEffect(() => {
    if (!enabled) return
    let live = true
    const load = () => {
      api.getEvents()
        .then((d) => { if (live) setEvents(d.events ?? []) })
        .catch(() => {})
    }
    load()
    const tick = setInterval(() => { setNow(Date.now()); load() }, 60_000)
    return () => { live = false; clearInterval(tick) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])

  if (!enabled) return null
  const active = liveConsoleBannerEvent(events, now)
  if (!active) return null

  // Don't show the shortcut if the host is already on this event's Live Console
  if (typeof window !== 'undefined' && pathname.startsWith('/events')) {
    const params = new URLSearchParams(window.location.search)
    if (params.get('id') === active.event.id && params.get('tab') === 'live') return null
  }

  const isLive = active.state === 'live'
  return (
    <div
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-100 print:hidden"
      role="status"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className={`h-2 w-2 shrink-0 rounded-full ${isLive ? 'animate-pulse bg-emerald-400' : 'bg-amber-400'}`} />
        <span className="font-mono text-xs uppercase tracking-wider text-emerald-300">
          {isLive ? t('livePill.liveNow') : t('livePill.startingSoon')}
        </span>
        <span className="truncate font-medium text-white">{active.event.name || t('livePill.scheduledFallback')}</span>
      </div>
      <Link
        href={eventLiveHref(active.event.id)}
        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600/25 px-3 py-1 text-xs font-medium text-emerald-100 ring-1 ring-emerald-400/40 transition-colors hover:bg-emerald-600/40"
      >
        {t('livePill.openConsole')} <ArrowUpRightIcon size={13} />
      </Link>
    </div>
  )
}
