'use client'
import { SUMMIT_TRACKS, type SummitOffering, type SummitTrack } from '@/lib/summit'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const eyebrow = 'text-sm font-medium uppercase tracking-wider text-accent'
const h2 = 'text-3xl font-semibold tracking-tight text-white sm:text-4xl'

function agendaTitleKey(trackId: SummitTrack['id'], time: string): MessageKey | null {
  const digits = time.replace(':', '')
  if (trackId === 'creator') {
    if (digits === '1130') return 'summit.agenda.creator.1130'
    if (digits === '1200') return 'summit.agenda.creator.1200'
    if (digits === '1700') return 'summit.agenda.creator.1700'
  } else {
    if (digits === '1130') return 'summit.agenda.community.1130'
    if (digits === '1600') return 'summit.agenda.community.1600'
    if (digits === '1700') return 'summit.agenda.community.1700'
  }
  return null
}

/** The Summit page's content, top to bottom, before the sign-up form. */
export function SummitSections() {
  const { t } = useI18n()

  const ways = [
    { title: t('summit.wayOnlineTitle'), text: t('summit.wayOnlineText') },
    { title: t('summit.wayInPersonTitle'), text: t('summit.wayInPersonText') },
    { title: t('summit.wayWatchPartyTitle'), text: t('summit.wayWatchPartyText') },
  ]

  const trackName = (id: SummitTrack['id']) => t(`summit.track.${id}.name` as MessageKey)
  const trackShortDay = (id: SummitTrack['id']) => t(`summit.track.${id}.shortDay` as MessageKey)
  const trackDay = (id: SummitTrack['id']) => t(`summit.track.${id}.day` as MessageKey)
  const trackDesc = (id: SummitTrack['id']) => t(`summit.track.${id}.desc` as MessageKey)
  const offeringSession = (id: SummitOffering['id']) => t(`summit.offering.${id}.session` as MessageKey)
  const offeringBlurb = (id: SummitOffering['id']) => t(`summit.offering.${id}.blurb` as MessageKey)

  return (
    <>
      <section className="mx-auto max-w-6xl px-4 pb-12 pt-10 sm:px-6 md:pt-16">
        <div className="relative corner-notch overflow-hidden rounded-xl border border-blue-700 bg-gradient-to-br from-blue-950 via-gray-900 to-gray-900 p-6 sm:p-10">
          <p className={eyebrow}>{t('summit.dates')}</p>
          <h1 className="mt-4 max-w-3xl text-4xl font-semibold leading-[1.05] tracking-tight text-white sm:text-6xl">{t('summit.title')}</h1>
          <p className="mt-4 text-2xl font-medium text-blue-200 sm:text-3xl">{t('summit.tagline')}</p>
          <p className="mt-3 font-medium text-white">{t('summit.tracksIntro')}</p>
          <p className="mt-6 max-w-xl leading-relaxed text-gray-300">
            {t('summit.heroBody')}
          </p>
          <a href="#sign-up" className="clip-corner mt-8 inline-block bg-accent px-6 py-3 font-semibold text-accent-ink hover:bg-accent-hover">{t('summit.signUp')}</a>
        </div>
      </section>

      <section aria-labelledby="summit-offerings" className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <p className={eyebrow}>{t('summit.offeringsEyebrow')}</p>
        <h2 id="summit-offerings" className={`mt-2 ${h2}`}>{t('summit.offeringsTitle')}</h2>
        <div className="mt-8 grid gap-10 md:grid-cols-2 md:gap-12">
          {SUMMIT_TRACKS.map((tr) => (
            <div key={tr.id}>
              <h3 className="text-xl font-semibold text-white">
                {trackName(tr.id)} <span className="font-normal text-accent">· {trackShortDay(tr.id)}</span>
              </h3>
              <p className="mt-1 text-gray-300">{trackDesc(tr.id)}</p>
              <ul className="mt-4 border-t border-gray-800">
                {tr.offerings.map((o) => (
                  <li key={o.id} className="border-b border-gray-800 py-5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <h4 className="font-semibold text-white">{o.name}</h4>
                      <span className="text-sm text-gray-400">{offeringSession(o.id)} EST</span>
                    </div>
                    <p className="mt-1 max-w-md text-gray-400">{offeringBlurb(o.id)}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="summit-ways" className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <p className={eyebrow}>{t('summit.waysEyebrow')}</p>
        <h2 id="summit-ways" className={`mt-2 ${h2}`}>{t('summit.waysTitle')}</h2>
        <div className="mt-8 grid gap-5 md:grid-cols-3">
          {ways.map((w) => (
            <div key={w.title} className="rounded-xl border border-gray-800 bg-gray-900 p-6">
              <h3 className="text-lg font-semibold text-white">{w.title}</h3>
              <p className="mt-2 leading-relaxed text-gray-400">{w.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="summit-agenda" className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <p className={eyebrow}>{t('summit.agendaEyebrow')}</p>
        <h2 id="summit-agenda" className={`mt-2 ${h2}`}>{t('summit.agendaTitle')}</h2>
        <p className="mt-2 text-sm text-gray-400">{t('summit.agendaNote')}</p>
        <div className="mt-8 grid gap-8 md:grid-cols-2">
          {SUMMIT_TRACKS.map((tr) => (
            <div key={tr.id}>
              <h3 className="font-semibold text-white">{`${trackDay(tr.id)} · ${trackName(tr.id)}`}</h3>
              <ol className="mt-3 border-t border-gray-800">
                {tr.agenda.map((i) => {
                  const key = agendaTitleKey(tr.id, i.time)
                  return (
                    <li key={i.time} className="flex gap-4 border-b border-gray-800 py-3">
                      <span className="w-12 shrink-0 font-mono text-sm leading-6 text-accent">{i.time}</span>
                      <span className="min-w-0 text-gray-300">{key ? t(key) : i.title}</span>
                    </li>
                  )
                })}
              </ol>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}
