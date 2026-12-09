'use client'
// What's on's spotlight (LIV-244): the event on now with the most people (or, with nothing on, the next to start), its
// poster lighting the page behind it, and every other live event in a row below to switch to.
import { useState, type ReactNode } from 'react'
import { useI18n } from '@/lib/i18n/context'
import { eventMeta, progressOf, spotlightTime, woPlatform, type PublicEvent } from '@/lib/whats-on'
import { safeHttpUrl } from '@/lib/safe-url'
import { ArrowUpRightIcon } from '@/components/icons'
import { Poster, WorldTag } from './Poster'

/** `heading`: the page's title, drawn inside the spotlight so its light runs from under the header down. */
export function Spotlight({ live, events, now, heading }: { live: boolean; events: PublicEvent[]; now: number; heading?: ReactNode }) {
  const { locale, t } = useI18n()
  const [pickedId, setPickedId] = useState<string | null>(null)
  const lead = events.find((e) => e.id === pickedId) ?? events[0]
  if (!lead) return null
  const p = woPlatform(lead.platform, lead.platformName)
  const meta = eventMeta(lead, locale)
  const others = events.filter((e) => e.id !== lead.id)
  const progress = progressOf(lead, now)
  const leadHref = safeHttpUrl(lead.url)

  return (
    <section aria-labelledby="spotlight-title" className="relative isolate">
      {lead.imageUrl && (
        <div className="wo-spill" aria-hidden="true">
          <img key={lead.id} src={lead.imageUrl} alt="" referrerPolicy="no-referrer" className="wo-swap" />
        </div>
      )}
      <div className="relative z-10 mx-auto max-w-6xl px-4 pb-6 pt-8 sm:px-6 sm:pt-10">
        {heading}
        <div key={lead.id} className={`wo-swap grid ${heading ? 'mt-8 sm:mt-10' : ''} items-center gap-6 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:gap-10`}>
          <a href={`/whats-on/${lead.id}/`} className="group relative block overflow-hidden rounded-xl border border-white/10 bg-gray-900 shadow-[0_30px_80px_-30px_rgb(0_0_0/0.8)]">
            <Poster e={lead} eager className="aspect-[2/1] w-full transition-transform duration-500 group-hover:scale-[1.02]" />
            {live && (
              <span className="absolute left-3 top-3 inline-flex items-center gap-2 rounded-full bg-gray-950/80 px-3 py-1 text-xs font-semibold text-white backdrop-blur">
                <span className="wo-live" aria-hidden="true" />{t('wo.liveNow')}
              </span>
            )}
          </a>
          <div className="min-w-0">
            <WorldTag platform={lead.platform} platformName={lead.platformName} locations={lead.locations} />
            <h2 id="spotlight-title" className="mt-3 break-words text-3xl font-semibold leading-[1.05] tracking-tight text-white sm:text-5xl">
              <a href={`/whats-on/${lead.id}/`} className="hover:underline hover:decoration-2 hover:underline-offset-4">{lead.title}</a>
            </h2>
            {meta && <p className="mt-3 text-gray-300">{meta}</p>}
            <p className="mt-4 text-sm font-medium text-blue-200">{spotlightTime(lead, now, locale)}</p>
            {live && (
              <div className="mt-2 h-1 max-w-sm overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label={t('wo.progressAria')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                <div className="h-full rounded-full bg-accent" style={{ width: `${progress * 100}%` }} />
              </div>
            )}
            <div className="mt-6 flex flex-wrap gap-3">
              {leadHref && (
                <a href={leadHref} target="_blank" rel="noreferrer" aria-label={t('wo.goToAria', { title: lead.title, world: p.name })}
                  className="clip-corner inline-flex items-center gap-2 bg-accent px-6 py-3 font-semibold text-accent-ink hover:bg-accent-hover">
                  {live ? t('wo.goThereNow') : t('wo.goThere')} <ArrowUpRightIcon size={15} />
                </a>
              )}
              <a href={`/whats-on/${lead.id}/`} className="rounded-lg border border-gray-700 px-5 py-3 text-sm font-semibold text-gray-200 hover:border-gray-500 hover:text-white">{t('wo.details')}</a>
            </div>
          </div>
        </div>

        {others.length > 0 && (
          <div className="mt-8">
            <h3 className="text-sm font-medium text-gray-400">{t('wo.alsoLiveCount', { count: others.length })}</h3>
            <ul className="no-scrollbar -mx-4 mt-3 flex snap-x gap-3 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6">
              {others.map((e) => (
                <li key={e.id} className="w-56 shrink-0 snap-start">
                  <button type="button" onClick={() => setPickedId(e.id)} aria-label={t('wo.spotlightAria', { title: e.title })}
                    className="group block w-full overflow-hidden rounded-lg border border-gray-800 bg-gray-900/80 text-left hover:border-gray-600">
                    <Poster e={e} className="aspect-[2/1] w-full" />
                    <div className="h-0.5 bg-white/10"><div className="h-full bg-accent" style={{ width: `${progressOf(e, now) * 100}%` }} /></div>
                    <span className="block px-3 pb-3 pt-2">
                      <WorldTag platform={e.platform} platformName={e.platformName} locations={e.locations} />
                      <span className="mt-1 line-clamp-2 block text-sm font-medium leading-snug text-gray-100 group-hover:text-white">{e.title}</span>
                      <span className="mt-1 block text-xs text-gray-400">{spotlightTime(e, now, locale)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  )
}
