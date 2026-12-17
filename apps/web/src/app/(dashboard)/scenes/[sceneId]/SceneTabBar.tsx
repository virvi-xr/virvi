'use client'
import { LockIcon } from '@/components/icons'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { sceneTabLocked } from '@/lib/trial-scene'

export type SceneTabKey =
  | 'video' | 'image' | 'sound' | 'model' | 'library' | 'widget' | 'packs' | 'ad_space' | 'claim_point'
  | 'moderation' | 'open_mic' | 'roles' | 'raffles' | 'ar' | 'performance' | 'activity' | 'code' | 'venue' | 'settings'

export type SceneTabGroupId = 'content' | 'interactive' | 'rewards' | 'publishing' | 'access'

export interface SceneTabDef {
  key: SceneTabKey
  label: string
  group: SceneTabGroupId
}

export const SCENE_TAB_GROUPS: readonly { id: SceneTabGroupId; label: string }[] = [
  { id: 'content', label: 'Content' },
  { id: 'interactive', label: 'Interactive' },
  { id: 'rewards', label: 'Rewards & Ads' },
  { id: 'publishing', label: 'Publishing & Code' },
  { id: 'access', label: 'Access & Settings' },
] as const

export const SCENE_TABS: readonly SceneTabDef[] = [
  { key: 'video', label: 'Videos', group: 'content' },
  { key: 'image', label: 'Images', group: 'content' },
  { key: 'model', label: 'Models', group: 'content' },
  { key: 'library', label: '3D Library', group: 'content' },
  { key: 'sound', label: 'Sounds', group: 'content' },
  { key: 'widget', label: 'Widgets', group: 'interactive' },
  { key: 'packs', label: 'Interactive Packs', group: 'interactive' },
  { key: 'open_mic', label: 'Open Mic', group: 'interactive' },
  { key: 'moderation', label: 'Moderation', group: 'interactive' },
  { key: 'ad_space', label: 'Ad spaces', group: 'rewards' },
  { key: 'claim_point', label: 'Kiosks', group: 'rewards' },
  { key: 'raffles', label: 'Raffles', group: 'rewards' },
  { key: 'ar', label: 'AR spaces', group: 'publishing' },
  { key: 'performance', label: 'Performance', group: 'publishing' },
  { key: 'code', label: 'Code', group: 'publishing' },
  { key: 'roles', label: 'Roles', group: 'access' },
  { key: 'activity', label: 'Activity', group: 'access' },
  { key: 'venue', label: 'Venue', group: 'access' },
  { key: 'settings', label: 'Settings', group: 'access' },
] as const

const GROUP_KEYS: Record<SceneTabGroupId, MessageKey> = {
  content: 'sceneEd.tabGroup.content',
  interactive: 'sceneEd.tabGroup.interactive',
  rewards: 'sceneEd.tabGroup.rewards',
  publishing: 'sceneEd.tabGroup.publishing',
  access: 'sceneEd.tabGroup.access',
}

const TAB_KEYS: Record<SceneTabKey, MessageKey> = {
  video: 'sceneEd.tab.video',
  image: 'sceneEd.tab.image',
  model: 'sceneEd.tab.model',
  library: 'sceneEd.tab.library',
  sound: 'sceneEd.tab.sound',
  widget: 'sceneEd.tab.widget',
  packs: 'sceneEd.tab.packs',
  open_mic: 'sceneEd.tab.open_mic',
  moderation: 'sceneEd.tab.moderation',
  ad_space: 'sceneEd.tab.ad_space',
  claim_point: 'sceneEd.tab.claim_point',
  raffles: 'sceneEd.tab.raffles',
  ar: 'sceneEd.tab.ar',
  performance: 'sceneEd.tab.performance',
  code: 'sceneEd.tab.code',
  roles: 'sceneEd.tab.roles',
  activity: 'sceneEd.tab.activity',
  venue: 'sceneEd.tab.venue',
  settings: 'sceneEd.tab.settings',
}

/**
 * 2-tier grouped Space Editor navigation (IA-7 / LIV-266):
 * Organizes the scene tabs into 5 clear workflow groups while preserving every direct tab key.
 */
export function SceneTabBar({
  activeTab,
  onSelect,
  counts,
  codeOpen,
  venueOpen = false,
  trial,
  onLocked,
}: {
  activeTab: SceneTabKey
  onSelect: (tab: SceneTabKey) => void
  counts: Partial<Record<SceneTabKey, number>>
  codeOpen: boolean
  venueOpen?: boolean
  trial: boolean
  onLocked: (tab: SceneTabKey, label: string) => void
}) {
  const { t } = useI18n()
  const visible = SCENE_TABS.filter((tab) => (tab.key !== 'code' || codeOpen) && (tab.key !== 'venue' || venueOpen))
  const activeGroup: SceneTabGroupId = visible.find((tab) => tab.key === activeTab)?.group ?? 'content'
  const groupTabs = visible.filter((tab) => tab.group === activeGroup)

  const selectGroup = (groupId: SceneTabGroupId) => {
    const members = visible.filter((tab) => tab.group === groupId)
    const firstUnlocked = members.find((tab) => !sceneTabLocked(tab.key, trial))
    if (firstUnlocked) {
      onSelect(firstUnlocked.key)
    } else if (members[0]) {
      onLocked(members[0].key, t(TAB_KEYS[members[0].key]))
    }
  }

  return (
    <div className="space-y-2 border-b border-gray-800 pb-3">
      {/* Tier 1: 5 workflow sections */}
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto" role="tablist" aria-label={t('sceneEd.tabSectionsAria')} onKeyDown={rovingKeys}>
        {SCENE_TAB_GROUPS.map((g, i) => {
          const members = visible.filter((tab) => tab.group === g.id)
          const groupCount = members.reduce((sum, m) => sum + (counts[m.key] ?? 0), 0)
          const selected = g.id === activeGroup
          return (
            <button
              key={g.id}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={rovingTabIndex(selected, i, true)}
              onClick={() => selectGroup(g.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                selected
                  ? 'bg-white/[0.08] text-white'
                  : 'text-gray-400 hover:bg-white/[0.03] hover:text-gray-200'
              }`}
            >
              {t(GROUP_KEYS[g.id])}
              {groupCount > 0 && (
                <span className="rounded bg-gray-800 px-1.5 py-px font-mono text-[11px] text-gray-300">{groupCount}</span>
              )}
            </button>
          )
        })}
      </div>

      {/* Tier 2: sub-tabs inside the selected section */}
      <div className="flex flex-wrap items-center gap-1.5">
        {groupTabs.map((tab) => {
          const count = counts[tab.key] ?? 0
          const tabLabel = t(TAB_KEYS[tab.key])
          if (sceneTabLocked(tab.key, trial)) {
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onLocked(tab.key, tabLabel)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-transparent px-3 py-1.5 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-800/50 hover:text-gray-300"
              >
                {tabLabel} <LockIcon size={12} />
                <span className="sr-only">{t('nav.needsAccountSr')}</span>
              </button>
            )
          }
          const isCurrent = activeTab === tab.key
          return (
            <button
              key={tab.key}
              type="button"
              aria-pressed={isCurrent}
              onClick={() => onSelect(tab.key)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                isCurrent
                  ? 'border-accent/50 bg-accent/15 text-accent'
                  : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700 hover:text-white'
              }`}
            >
              {tabLabel}
              {count > 0 && <span className="font-mono text-[11px] opacity-80">({count})</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
