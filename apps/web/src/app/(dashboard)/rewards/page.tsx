'use client'
import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { beatCounts, beatWindow, type BeatAvailability, type PublicBeat } from '@/lib/beats'
import { giveawayStatus, type GiveawaySummary } from '@/lib/drops'
import { parseRewardTab, rewardsHref, type RewardTab } from '@/lib/rewards'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { ArrowUpRightIcon, GiftIcon, MedalIcon, PlusIcon, SparkleIcon } from '@/components/icons'
import { Badge, PageHeader, PrimaryButton, Skeleton } from '@/components/ui'
import { BeatBadges } from '@/components/beats/BeatBits'
import { RewardCreatePicker } from '@/components/rewards/RewardCreatePicker'
import { DropsSection } from '@/components/rewards/DropsSection'
import { BeatsSection } from '@/components/rewards/BeatsSection'
import { RafflesSection } from '@/components/rewards/RafflesSection'

export default function RewardsPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <RewardsHub />
    </Suspense>
  )
}

function RewardsHub() {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const router = useRouter()
  const searchParams = useSearchParams()

  const tab = parseRewardTab(searchParams.get('tab'))
  const selectedId = searchParams.get('id')
  const rawBeatSub = searchParams.get('sub')
  const beatSub: 'hosting' | 'collected' | 'contracts' =
    rawBeatSub === 'collected' ? 'collected' : rawBeatSub === 'contracts' ? 'contracts' : 'hosting'
  const raffleScene = searchParams.get('scene')
  const [showCreate, setShowCreate] = useState(() => searchParams.get('create') === '1')

  const [beatAvail, setBeatAvail] = useState<BeatAvailability | null>(null)
  const [dropsEnabled, setDropsEnabled] = useState(true)

  useEffect(() => {
    if (!token) return
    api.getBeatAvailability().then(setBeatAvail).catch(() => setBeatAvail({ enabled: false, canCreate: false, chains: [], defaultChain: 'polygon' } as unknown as BeatAvailability))
    api.getGiveawayAvailability().then((a) => setDropsEnabled(!!a.enabled)).catch(() => setDropsEnabled(false))
  }, [token, api])

  const beatsEnabled = !!beatAvail?.enabled
  const beatsCanCreate = !!beatAvail?.canCreate

  // Direct detail views (e.g. /rewards?tab=drops&id=... or /rewards?tab=beats&id=...)
  if (selectedId && tab === 'drops') {
    return (
      <div className="mx-auto max-w-7xl">
        <DropsSection selectedId={selectedId} />
      </div>
    )
  }
  if (selectedId && tab === 'beats') {
    return (
      <div className="mx-auto max-w-7xl">
        <BeatsSection
          selectedId={selectedId}
          subTab={beatSub}
          onSubTabChange={(sub) => router.replace(rewardsHref({ tab: 'beats', sub }))}
        />
      </div>
    )
  }

  const tabs: Array<{ key: RewardTab; label: string }> = [
    { key: 'all', label: t('rewards.tabAll') },
    { key: 'drops', label: t('rewards.tabDrops') },
    ...(beatsEnabled || tab === 'beats' ? [{ key: 'beats' as const, label: t('rewards.tabBeats') }] : []),
    { key: 'raffles', label: t('rewards.tabRaffles') },
  ]

  const switchTab = (next: RewardTab) => {
    setShowCreate(false)
    router.replace(rewardsHref({ tab: next, scene: next === 'raffles' ? raffleScene : null }))
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        crumbs={[t('library.crumbWorkspace'), t('rewards.title')]}
        title={t('rewards.title')}
        subtitle={t('rewards.subtitle')}
        actions={
          <PrimaryButton type="button" onClick={() => setShowCreate((v) => !v)}>
            <PlusIcon size={16} /> {t('rewards.newReward')}
          </PrimaryButton>
        }
      />

      {showCreate && (
        <RewardCreatePicker
          beatsEnabled={beatsEnabled}
          beatsCanCreate={beatsCanCreate}
          dropsEnabled={dropsEnabled}
          onClose={() => setShowCreate(false)}
          onDropCreated={(id) => {
            setShowCreate(false)
            router.push(rewardsHref({ tab: 'drops', id }))
          }}
          onStartRaffle={(sceneId) => {
            setShowCreate(false)
            router.push(rewardsHref({ tab: 'raffles', scene: sceneId }))
          }}
        />
      )}

      <div className="inline-flex rounded-md border border-gray-800 p-0.5 text-sm" role="tablist" aria-label={t('rewards.rewardTypesAria')} onKeyDown={rovingKeys}>
        {tabs.map((tabItem, i) => (
          <button
            key={tabItem.key}
            id={`rewards-tab-${tabItem.key}`}
            type="button"
            role="tab"
            aria-selected={tab === tabItem.key}
            tabIndex={rovingTabIndex(tab === tabItem.key, i, true)}
            onClick={() => switchTab(tabItem.key)}
            className={`rounded px-3 py-1.5 transition-colors ${tab === tabItem.key ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}
          >
            {tabItem.label}
          </button>
        ))}
      </div>

      {tab === 'all' && (
        <AllRewardsOverview
          beatsEnabled={beatsEnabled}
          dropsEnabled={dropsEnabled}
          onSelectTab={switchTab}
          onOpenRaffleSpace={(sceneId) => router.push(rewardsHref({ tab: 'raffles', scene: sceneId }))}
          onOpenCreate={() => setShowCreate(true)}
        />
      )}

      {tab === 'drops' && <DropsSection />}

      {tab === 'beats' && (
        <BeatsSection
          subTab={beatSub}
          onSubTabChange={(sub) => router.replace(rewardsHref({ tab: 'beats', sub }))}
        />
      )}

      {tab === 'raffles' && (
        <RafflesSection
          selectedSceneId={raffleScene}
          onSelectScene={(scene) => router.replace(rewardsHref({ tab: 'raffles', scene }))}
        />
      )}
    </div>
  )
}

function AllRewardsOverview({
  beatsEnabled,
  dropsEnabled,
  onSelectTab,
  onOpenRaffleSpace,
  onOpenCreate,
}: {
  beatsEnabled: boolean
  dropsEnabled: boolean
  onSelectTab: (tab: RewardTab) => void
  onOpenRaffleSpace: (sceneId: string) => void
  onOpenCreate: () => void
}) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [drops, setDrops] = useState<GiveawaySummary[] | null>(null)
  const [beats, setBeats] = useState<PublicBeat[] | null>(null)
  const [spaces, setSpaces] = useState<Array<{ id: string; name: string }> | null>(null)
  const now = Date.now()

  useEffect(() => {
    if (!token) return
    if (dropsEnabled) api.getGiveaways().then((d) => setDrops(d.giveaways ?? [])).catch(() => setDrops([]))
    else setDrops([])
    if (beatsEnabled) api.listBeats().then((b) => setBeats(b ?? [])).catch(() => setBeats([]))
    else setBeats([])
    api.getScenes().then((d) => setSpaces((d.scenes ?? []).map((s: any) => ({ id: s.id, name: s.name })))).catch(() => setSpaces([]))
  }, [token, api, beatsEnabled, dropsEnabled])

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Drops summary card */}
        <section className="flex flex-col justify-between rounded-lg border border-gray-800 bg-gray-900 p-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-accent"><GiftIcon size={18} /></span>
                <h2 className="text-sm font-semibold text-white">{t('rewards.wearableDrops')}</h2>
              </div>
              {drops && <Badge tone="neutral">{drops.length}</Badge>}
            </div>
            <p className="text-xs text-gray-400">{t('rewards.wearableDropsDesc')}</p>
            {!drops ? (
              <Skeleton rows={2} className="h-10" />
            ) : drops.length === 0 ? (
              <p className="text-xs text-gray-500">{t('rewards.noDropsYet')}</p>
            ) : (
              <ul className="space-y-1.5">
                {drops.slice(0, 3).map((d) => {
                  const st = giveawayStatus(d, now)
                  return (
                    <li key={d.id}>
                      <Link
                        href={rewardsHref({ tab: 'drops', id: d.id })}
                        className="flex items-center justify-between gap-2 rounded-md bg-gray-950/70 px-3 py-2 text-xs hover:bg-gray-800"
                      >
                        <span className="truncate font-medium text-gray-100">{d.name}</span>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-gray-800 pt-3 text-xs">
            <button type="button" onClick={() => onSelectTab('drops')} className="text-gray-300 underline underline-offset-2 hover:text-white">
              {t('rewards.manageDrops')}
            </button>
            <button type="button" onClick={onOpenCreate} className="text-accent hover:underline">
              {t('rewards.newDropLink')}
            </button>
          </div>
        </section>

        {/* BEATs summary card */}
        <section className="flex flex-col justify-between rounded-lg border border-gray-800 bg-gray-900 p-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-accent"><MedalIcon size={18} /></span>
                <h2 className="text-sm font-semibold text-white">{t('rewards.attendanceProofs')}</h2>
              </div>
              {beats && <Badge tone="neutral">{beats.length}</Badge>}
            </div>
            <p className="text-xs text-gray-400">{t('rewards.attendanceProofsDesc')}</p>
            {!beatsEnabled ? (
              <p className="text-xs text-gray-500">{t('rewards.beatsOff')}</p>
            ) : !beats ? (
              <Skeleton rows={2} className="h-10" />
            ) : beats.length === 0 ? (
              <p className="text-xs text-gray-500">{t('rewards.noHostedBeats')}</p>
            ) : (
              <ul className="space-y-1.5">
                {beats.slice(0, 3).map((b) => {
                  const c = beatCounts(b)
                  return (
                    <li key={b.id}>
                      <Link
                        href={rewardsHref({ tab: 'beats', id: b.id })}
                        className="flex items-center justify-between gap-2 rounded-md bg-gray-950/70 px-3 py-2 text-xs hover:bg-gray-800"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-gray-100">{b.name}</p>
                          <p className="truncate text-[11px] text-gray-500">{beatWindow(b)}</p>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-gray-400">{c.used}/{c.cap}</span>
                        <BeatBadges status={b.status} test={b.test} />
                      </Link>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-gray-800 pt-3 text-xs">
            {beatsEnabled ? (
              <>
                <button type="button" onClick={() => onSelectTab('beats')} className="text-gray-300 underline underline-offset-2 hover:text-white">
                  {t('rewards.manageBeats')}
                </button>
                <Link href="/beats/new" className="inline-flex items-center gap-1 text-accent hover:underline">
                  {t('rewards.newBeatLink')} <ArrowUpRightIcon size={12} />
                </Link>
              </>
            ) : (
              <span className="text-gray-500">{t('rewards.unavailable')}</span>
            )}
          </div>
        </section>

        {/* Live Raffles summary card */}
        <section className="flex flex-col justify-between rounded-lg border border-gray-800 bg-gray-900 p-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-accent"><SparkleIcon size={18} /></span>
                <h2 className="text-sm font-semibold text-white">{t('rewards.liveRaffles')}</h2>
              </div>
              {spaces && <Badge tone="neutral">{spaces.length === 1 ? t('rewards.spaceCountOne') : t('rewards.spaceCountMany', { count: spaces.length })}</Badge>}
            </div>
            <p className="text-xs text-gray-400">{t('rewards.liveRafflesDesc')}</p>
            {!spaces ? (
              <Skeleton rows={2} className="h-10" />
            ) : spaces.length === 0 ? (
              <p className="text-xs text-gray-500">{t('rewards.createSpaceFirstRaffles')}</p>
            ) : (
              <ul className="space-y-1.5">
                {spaces.slice(0, 3).map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => onOpenRaffleSpace(s.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-md bg-gray-950/70 px-3 py-2 text-left text-xs hover:bg-gray-800"
                    >
                      <span className="truncate font-medium text-gray-100">{s.name}</span>
                      <span className="shrink-0 text-gray-400">{t('rewards.openRafflesArrow')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-gray-800 pt-3 text-xs">
            <button type="button" onClick={() => onSelectTab('raffles')} className="text-gray-300 underline underline-offset-2 hover:text-white">
              {t('rewards.openRaffleWorkspace')}
            </button>
            <button type="button" onClick={onOpenCreate} className="text-accent hover:underline">
              {t('rewards.newRaffleLink')}
            </button>
          </div>
        </section>
      </div>

      {/* Shared eligibility & attachment mental model */}
      <div className="rounded-lg border border-gray-800 bg-gray-900/60 px-4 py-3 text-xs text-gray-400">
        <strong className="text-gray-200">{t('rewards.eligibilityBannerTitle')}</strong>{' '}
        {t('rewards.eligibilityBannerBody')}
      </div>
    </div>
  )
}
