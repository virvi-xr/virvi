'use client'
// One row of the timetable (LIV-244): the time, the event's picture, what and where, and Go there.
import { useI18n } from '@/lib/i18n/context'
import { boardTime, eventMeta, isOn, woPlatform, type PublicEvent } from '@/lib/whats-on'
import { safeHttpUrl } from '@/lib/safe-url'
import { ArrowUpRightIcon } from '@/components/icons'
import { Poster, WorldTag } from './Poster'

export function BoardRow({ e, now }: { e: PublicEvent; now: number }) {
  const { locale, t } = useI18n()
  const bt = boardTime(e, now, locale)
  const on = isOn(e, now)
  const p = woPlatform(e.platform, e.platformName)
  const meta = eventMeta(e, locale)
  const eventHref = safeHttpUrl(e.url)
  return (
    <li className="group relative grid grid-cols-[4.25rem_6.5rem_1fr] items-center gap-3 border-b border-gray-800/80 py-3 sm:grid-cols-[5rem_11rem_1fr_auto] sm:gap-5 sm:py-4">
      <div className="tabular-nums">
        <span className={`block text-xl font-semibold leading-none sm:text-2xl ${on ? 'text-accent' : 'text-white'}`}>{bt.big}</span>
        {bt.small && <span className="mt-1 block text-xs leading-tight text-gray-400">{bt.small}</span>}
      </div>
      <Poster e={e} className="aspect-[2/1] w-full rounded-md border border-white/5" />
      <div className="min-w-0">
        <WorldTag platform={e.platform} platformName={e.platformName} locations={e.locations} />
        {/* The whole row opens the event; Go there stays its own link above it */}
        <a href={`/whats-on/${e.id}/`} className="mt-0.5 block break-words font-semibold leading-snug text-gray-100 after:absolute after:inset-0 group-hover:text-white sm:text-lg">
          {e.title}
        </a>
        {meta && <span className="mt-0.5 block truncate text-sm text-gray-400">{meta}</span>}
      </div>
      {eventHref ? (
        <a href={eventHref} target="_blank" rel="noreferrer" aria-label={t('wo.goToAria', { title: e.title, world: p.name })}
          className="relative z-10 col-span-3 inline-flex w-max items-center gap-1 justify-self-end rounded-lg border border-blue-500/60 px-3 py-1.5 text-sm font-semibold text-blue-200 hover:bg-blue-950 hover:text-white sm:col-span-1">
          {t('wo.goThere')} <ArrowUpRightIcon size={13} />
        </a>
      ) : <span className="hidden sm:block" />}
    </li>
  )
}
