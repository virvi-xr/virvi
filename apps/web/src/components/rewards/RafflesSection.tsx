'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { Raffles } from '@/app/(dashboard)/scenes/[sceneId]/Raffles'
import { ArrowUpRightIcon, SparkleIcon } from '@/components/icons'
import { EmptyState, Skeleton } from '@/components/ui'

/**
 * Unified Live Raffles workspace inside `/rewards?tab=raffles` (IA-5 / LIV-264).
 * Lets hosts switch between any of their spaces and create, open, snapshot, and spin raffles
 * directly from Rewards without hunting for a space's internal Raffles tab.
 */
export function RafflesSection({
  selectedSceneId,
  onSelectScene,
}: {
  selectedSceneId?: string | null
  onSelectScene: (sceneId: string) => void
}) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [spaces, setSpaces] = useState<Array<{ id: string; name: string }> | null>(null)

  useEffect(() => {
    if (!token) return
    api.getScenes()
      .then((d) => {
        const list = (d.scenes ?? []).map((s: any) => ({ id: s.id, name: s.name }))
        setSpaces(list)
        if (!selectedSceneId && list[0]) onSelectScene(list[0].id)
      })
      .catch(() => setSpaces([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  if (!spaces) return <Skeleton />

  if (spaces.length === 0) {
    return (
      <EmptyState
        icon={<SparkleIcon size={36} />}
        title={t('rewards.noSpacesYet')}
        body={t('rewards.noSpacesRafflesBody')}
        action={
          <Link
            href="/scenes/new"
            className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-hover"
          >
            {t('rewards.createASpace')}
          </Link>
        }
      />
    )
  }

  const active = spaces.find((s) => s.id === selectedSceneId) ?? spaces[0]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-800 bg-gray-900 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-gray-400">
            <span>{t('rewards.spaceLabel')}</span>
            <select
              aria-label={t('rewards.spaceForRafflesAria')}
              value={active.id}
              onChange={(e) => onSelectScene(e.target.value)}
              className="rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400"
            >
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
        </div>
        <Link
          href={`/scenes?id=${encodeURIComponent(active.id)}&tab=raffles`}
          className="inline-flex items-center gap-1 text-xs text-gray-300 underline underline-offset-2 hover:text-white"
        >
          {t('rewards.openInSpaceEditor')} <ArrowUpRightIcon size={12} />
        </Link>
      </div>

      <Raffles key={active.id} sceneId={active.id} sceneName={active.name} />
    </div>
  )
}
