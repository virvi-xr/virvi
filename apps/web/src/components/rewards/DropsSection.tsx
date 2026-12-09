'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { GIVEAWAY_CHAINS, type GiveawayChain } from '@virvixr/shared'
import { useApi, useDemoPrefix } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { countLabel } from '@/lib/format'
import { GIVEAWAYS_OFF, TEST_BADGE, dropsError, giveawayStatus, type GiveawayAvailability, type GiveawaySummary } from '@/lib/drops'
import { rewardsHref } from '@/lib/rewards'
import { Badge, EmptyState, PageHeader, PrimaryButton, SelectField, Skeleton } from '@/components/ui'
import { GiftIcon, PlusIcon } from '@/components/icons'
import { GiveawayDetail } from '@/components/drops/GiveawayDetail'

const CHAIN_LABELS: Record<GiveawayChain, string> = { polygon: 'Polygon', 'polygon-amoy': 'Amoy (test)' }

/**
 * Drops list + detail view shared by `/rewards?tab=drops` and `/demo/drops` (IA-5 / LIV-264).
 */
export function DropsSection({
  selectedId,
  standalone = false,
}: {
  selectedId?: string | null
  /** True when rendered at `/demo/drops` (shows its own PageHeader). */
  standalone?: boolean
}) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [availability, setAvailability] = useState<GiveawayAvailability | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    api.getGiveawayAvailability().then(setAvailability).catch((err) => setError(dropsError(err)))
  }, [token, api])

  if (error) return <p role="alert" className="text-red-400">{error}</p>
  if (!availability) return <Skeleton />
  if (!availability.enabled) {
    return (
      <div>
        {standalone && <PageHeader crumbs={[t('library.crumbWorkspace'), { label: t('rewards.title'), href: '/rewards' }, t('rewards.tabDrops')]} title={t('rewards.tabDrops')} subtitle={t('rewards.dropsSubtitleShort')} />}
        <p role="note" className="rounded-lg border border-gray-800 bg-gray-900 px-4 py-3 text-sm text-gray-300">{GIVEAWAYS_OFF}</p>
      </div>
    )
  }
  if (selectedId) return <GiveawayDetail id={selectedId} />
  return <DropsList standalone={standalone} />
}

function DropsList({ standalone }: { standalone: boolean }) {
  const { t } = useI18n()
  const { token, user } = useAuth()
  const api = useApi()
  const prefix = useDemoPrefix()
  const router = useRouter()
  const admin = user?.role === 'admin'
  const [drops, setDrops] = useState<GiveawaySummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [name, setName] = useState('')
  const [chain, setChain] = useState<GiveawayChain>('polygon')
  const [creating, setCreating] = useState(false)
  const now = Date.now()
  const chainLabel = (c: GiveawayChain) => (c === 'polygon-amoy' ? t('rewards.chainAmoyTest') : CHAIN_LABELS[c])

  useEffect(() => {
    if (!token) return
    api.getGiveaways().then((d) => setDrops(d.giveaways)).catch((err) => setError(dropsError(err)))
  }, [token, api])

  const open = (id: string) => {
    if (prefix) router.push(`${prefix}/drops?id=${encodeURIComponent(id)}`)
    else router.push(rewardsHref({ tab: 'drops', id }))
  }

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || creating) return
    setCreating(true)
    setError(null)
    try {
      const { giveaway } = await api.createGiveaway({ name: name.trim(), ...(admin ? { chain } : {}) })
      open(giveaway.id)
    } catch (err) {
      setError(dropsError(err))
      setCreating(false)
    }
  }

  return (
    <div className="space-y-4">
      {standalone ? (
        <PageHeader
          crumbs={[t('library.crumbWorkspace'), { label: t('rewards.title'), href: '/rewards' }, t('rewards.tabDrops')]}
          title={t('rewards.tabDrops')}
          count={drops ? countLabel(drops.length) : undefined}
          subtitle={t('rewards.dropsSubtitleLong')}
          actions={<PrimaryButton onClick={() => setShowCreate(!showCreate)}><PlusIcon size={16} /> {t('rewards.createDropLower')}</PrimaryButton>}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-400">
            {t('rewards.dropsSectionSubtitle')}
          </p>
          <PrimaryButton onClick={() => setShowCreate(!showCreate)}>
            <PlusIcon size={16} /> {t('rewards.createDrop')}
          </PrimaryButton>
        </div>
      )}

      {showCreate && (
        <form onSubmit={create} className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-800 bg-gray-900 p-4">
          <input aria-label={t('rewards.dropNameLabel')} type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('rewards.dropNameLabel')}
            maxLength={80} autoFocus
            className="min-w-56 flex-1 rounded-md border border-gray-800 bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400" />
          {admin && (
            <SelectField label={t('rewards.chainLabel')} value={chain} onChange={(v) => setChain(v as GiveawayChain)} className="w-44">
              {GIVEAWAY_CHAINS.map((c) => <option key={c} value={c}>{chainLabel(c)}</option>)}
            </SelectField>
          )}
          <button type="submit" disabled={!name.trim() || creating} className="rounded-md bg-blue-600 px-4 py-2 text-sm hover:bg-blue-700 disabled:opacity-50">
            {creating ? t('studio.creating') : t('studio.create')}
          </button>
          <button type="button" onClick={() => setShowCreate(false)} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">{t('studio.cancel')}</button>
        </form>
      )}

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

      {!drops ? (
        error ? null : <Skeleton />
      ) : drops.length === 0 ? (
        <EmptyState icon={<GiftIcon size={40} />} title={t('rewards.noDropsTitle')} body={t('rewards.noDropsBody')} />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {drops.map((g) => {
            const status = giveawayStatus(g, now)
            return (
              <button key={g.id} type="button" onClick={() => open(g.id)}
                className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-left transition-colors hover:border-gray-600">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="min-w-0 break-words font-semibold text-white">{g.name}</h3>
                  {g.chain === 'polygon-amoy' && <Badge tone="violet">{TEST_BADGE}</Badge>}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-gray-400">
                  <Badge tone={status.tone}>{status.label}</Badge>
                  {g.counts?.sent !== undefined && <span>{t('rewards.sentCount', { count: g.counts.sent.toLocaleString('en-US') })}</span>}
                </div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
