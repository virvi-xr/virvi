'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { CREATE_CLOSED, beatCounts, beatFieldError, beatWindow, newBeatHref, type BeatAvailability, type PublicBeat } from '@/lib/beats'
import { rewardsHref } from '@/lib/rewards'
import { EmptyState, Skeleton } from '@/components/ui'
import { MedalIcon, PlusIcon } from '@/components/icons'
import { BeatBadges, BeatsGate } from '@/components/beats/BeatBits'
import { CollectedBeats } from '@/components/beats/CollectedBeats'
import { CustomContractsSection } from '@/components/beats/CustomContractsSection'
import BeatDetailPage from '@/app/(dashboard)/beats/[beatId]/client'

const NEW_BEAT_CLASS = 'clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hover'

/**
 * BEATs section mounted inside `/rewards?tab=beats` (IA-5 / LIV-264).
 * Defaults to Hosting inside the Creator Workspace while keeping Collected and Custom Contracts one click away.
 */
export function BeatsSection({
  selectedId,
  subTab,
  onSubTabChange,
}: {
  selectedId?: string | null
  subTab: 'hosting' | 'collected' | 'contracts'
  onSubTabChange: (sub: 'hosting' | 'collected' | 'contracts') => void
}) {
  const { t } = useI18n()
  if (selectedId) return <BeatDetailPage />

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('rewards.beatsViewAria')}>
          {([[t('rewards.subHosting'), 'hosting'], [t('rewards.subCollected'), 'collected'], [t('rewards.subCustomContracts'), 'contracts']] as const).map(([label, value]) => {
            const on = subTab === value
            return (
              <button
                key={value}
                type="button"
                aria-pressed={on}
                onClick={() => onSubTabChange(value)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${on ? 'border-accent bg-accent/15 text-accent' : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700 hover:text-white'}`}
              >
                {label}
              </button>
            )
          })}
        </div>
        {subTab === 'collected' && (
          <Link href="/beats/pass" className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700">
            {t('rewards.showMyBeatPass')}
          </Link>
        )}
      </div>

      {subTab === 'collected' ? (
        <BeatsGate>{() => <CollectedBeats />}</BeatsGate>
      ) : subTab === 'contracts' ? (
        <CustomContractsSection />
      ) : (
        <BeatsGate>{(a) => <HostedBeatList availability={a} />}</BeatsGate>
      )}
    </div>
  )
}

function HostedBeatList({ availability }: { availability: BeatAvailability }) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [beats, setBeats] = useState<PublicBeat[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    setError(null)
    api.listBeats().then(setBeats).catch((err) => setError(beatFieldError(err).message))
  }
  useEffect(() => {
    if (!token) return
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const newLink = availability.canCreate ? <Link href={newBeatHref()} className={NEW_BEAT_CLASS}><PlusIcon size={16} /> {t('rewards.newBeatBtn')}</Link> : undefined

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-400">{t('rewards.hostedBeatsSubtitle')}</p>
        {newLink}
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-red-700 bg-red-900/50 px-4 py-2 text-sm text-red-300">
          <span>{error}</span>
          <button type="button" onClick={load} className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700">{t('studioWs.tryAgain')}</button>
        </div>
      ) : !beats ? (
        <Skeleton />
      ) : beats.length === 0 ? (
        <EmptyState
          icon={<MedalIcon size={28} />}
          title={t('rewards.noBeatsYet')}
          body={availability.canCreate ? t('rewards.noBeatsBody') : CREATE_CLOSED}
          action={newLink}
        />
      ) : (
        <ul className="space-y-2">
          {beats.map((b) => {
            const c = beatCounts(b)
            return (
              <li key={b.id}>
                <Link
                  href={rewardsHref({ tab: 'beats', id: b.id })}
                  className="flex items-center gap-4 rounded-lg border border-gray-800 bg-gray-900 px-4 py-3 hover:border-gray-700"
                >
                  {b.imageUrl ? (
                    <img src={b.imageUrl} alt="" className="h-12 w-12 rounded-md object-cover" />
                  ) : (
                    <div className="h-12 w-12 rounded-md border border-dashed border-gray-700" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-white">{b.name}</div>
                    <div className="truncate text-xs text-gray-400">{beatWindow(b)}</div>
                  </div>
                  <span className="hidden font-mono text-xs text-gray-400 sm:inline">{c.used} / {c.cap}</span>
                  <BeatBadges status={b.status} test={b.test} />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
