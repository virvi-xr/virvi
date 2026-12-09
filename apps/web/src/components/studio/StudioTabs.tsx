'use client'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useStudioAvailable } from '@/lib/use-studio'
import { visibleStudioTabs, type StudioTab } from '@/lib/studio'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const TAB_KEYS: Record<string, MessageKey> = {
  all: 'studio.tabAll',
  wearable: 'studio.tabWearable',
  emote: 'studio.tabEmote',
  building: 'studio.tabBuilding',
  decor: 'studio.tabDecor',
}

/**
 * Design Studio tabs (LIV-200, LIV-260): All designs, Wearables, Emotes, Buildings and Decor.
 * The designs list is one static page (/studio/ with ?kind=), so the client router can take these links.
 */
export function StudioTabs({ active }: { active: StudioTab }) {
  const { t } = useI18n()
  const { user } = useAuth()
  const studioOn = useStudioAvailable()
  const tabs = visibleStudioTabs(!!studioOn || !!user?.trial)
  if (tabs.length === 0) return null
  return (
    <nav aria-label={t('studio.navAria')} className="no-scrollbar -mx-1 mb-5 flex gap-1 overflow-x-auto border-b border-gray-800 px-1">
      {tabs.map((tab) => {
        const on = tab.tab === active
        return (
          <Link key={tab.tab} href={tab.href} aria-current={on ? 'page' : undefined}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${on ? 'border-accent text-white' : 'border-transparent text-gray-400 hover:text-white'}`}>
            {TAB_KEYS[tab.tab] ? t(TAB_KEYS[tab.tab]) : tab.label}
          </Link>
        )
      })}
    </nav>
  )
}
