'use client'
import { Suspense } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { pillarTabsFor, under } from '@/lib/nav'
import { trialNav } from '@/lib/trial'
import { useI18n } from '@/lib/i18n/context'
import { LockIcon } from './icons'

type Props = {
  pathname: string
  beatsOn: boolean
  trial: boolean
  onLocked: (href: string, label: string) => void
}

function PillarTabsInner({ pathname, beatsOn, trial, onLocked }: Props) {
  const { t } = useI18n()
  const searchParams = useSearchParams()
  // Detail views rendered inline via `?id=` (scenes, events, drops, assets) don't need top-level pillar sub-tabs
  if (searchParams.get('id')) return null
  const group = pillarTabsFor(pathname, { beatsOn })
  if (!group) return null

  return (
    <div className="mx-auto max-w-7xl">
      <nav aria-label={t(group.labelKey)} className="no-scrollbar -mx-1 mb-5 flex gap-1 overflow-x-auto border-b border-gray-800 px-1">
        {group.tabs.map((tab) => {
          const tabLabel = t(tab.labelKey)
          const [tPath, tQuery] = tab.href.split('?')
          const baseOpen = trial ? trialNav(tPath) : { href: tPath, demo: false }
          const open = baseOpen ? { ...baseOpen, href: tQuery ? `${baseOpen.href}?${tQuery}` : baseOpen.href } : null
          if (!open) {
            return (
              <button
                key={tab.href}
                type="button"
                onClick={() => onLocked(tab.href, tabLabel)}
                className="-mb-px inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-gray-500 transition-colors hover:text-gray-300"
              >
                {tabLabel}
                <LockIcon size={13} />
                <span className="sr-only">{t('nav.needsAccountSr')}</span>
              </button>
            )
          }
          const [openPath, openQuery] = open.href.split('?')
          const expectedTab = openQuery ? new URLSearchParams(openQuery).get('tab') : null
          const currentTab = searchParams.get('tab')
          const active = expectedTab
            ? under(pathname, openPath) && currentTab === expectedTab
            : under(pathname, openPath) && (!group.tabs.some((other) => other.href.startsWith(`${tPath}?tab=${currentTab}`)))
          return (
            <Link
              key={tab.href}
              href={open.href}
              aria-current={active ? 'page' : undefined}
              className={`-mb-px inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${active ? 'border-accent text-white' : 'border-transparent text-gray-400 hover:text-white'}`}
            >
              {tabLabel}
              {open.demo && (
                <span className="rounded border border-gray-700 px-1.5 py-px text-[10px] font-medium uppercase tracking-wider text-gray-400">
                  {t('nav.demo')}
                </span>
              )}
            </Link>
          )
        })}
      </nav>
    </div>
  )
}

/** Pillar-level sub-navigation rendered at the top of grouped workspace pages (LIV-260). */
export function PillarTabs(props: Props) {
  return (
    <Suspense fallback={null}>
      <PillarTabsInner {...props} />
    </Suspense>
  )
}
