'use client'
// One row of the board (LIV-244): time flap, the event, its platform and Go there.
import { boardTime, isOn, woPlatform, type PublicEvent } from '@/lib/whats-on'
import { ArrowUpRightIcon } from '@/components/icons'

export function BoardRow({ e, now, i }: { e: PublicEvent; now: number; i: number }) {
  const t = boardTime(e, now)
  const on = isOn(e, now)
  const p = woPlatform(e.platform)
  const meta = [e.location, e.organiser && `by ${e.organiser}`, e.attendees ? `${e.attendees} going` : null].filter(Boolean).join(', ')
  return (
    <li className="wo-row grid grid-cols-[5.5rem_1fr] items-start gap-3 border-b border-[var(--wo-rule)] py-4 sm:grid-cols-[6.5rem_1fr_auto] sm:items-center sm:gap-5" style={{ ['--i' as string]: i }}>
      <div className="wo-flap px-2 py-2 text-center">
        <span className={`wo-display block text-3xl font-bold leading-none ${on ? 'text-[var(--wo-amber)]' : 'text-[var(--wo-paper)]'}`}>{t.big}</span>
        {t.small && <span className="mt-1 block text-[11px] leading-tight text-[var(--wo-mist)]">{t.small}</span>}
      </div>
      <div className="min-w-0">
        <a href={`/whats-on/${e.id}/`} className="group block">
          <span className="flex items-center gap-2 text-xs font-medium" style={{ color: p.tone }}>
            <span aria-hidden="true" className="inline-block h-2 w-5 rounded-full" style={{ background: p.tone }} />
            {p.name}
          </span>
          <span className="mt-1 block break-words text-lg font-semibold leading-snug text-[var(--wo-paper)] group-hover:underline group-hover:underline-offset-4">{e.title}</span>
          {meta && <span className="mt-0.5 block truncate text-sm text-[var(--wo-mist)]">{meta}</span>}
        </a>
        {e.url && (
          <a href={e.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-[var(--wo-amber)] sm:hidden">
            Go there <ArrowUpRightIcon size={13} />
          </a>
        )}
      </div>
      {e.url ? (
        <a href={e.url} target="_blank" rel="noreferrer" aria-label={`Go to ${e.title} in ${p.name}`}
          className="hidden items-center gap-1 rounded-full border border-[var(--wo-amber)] px-4 py-2 text-sm font-semibold text-[var(--wo-amber)] hover:bg-[var(--wo-amber)] hover:text-[var(--wo-ink)] sm:inline-flex">
          Go there <ArrowUpRightIcon size={13} />
        </a>
      ) : <span className="hidden sm:block" />}
    </li>
  )
}
