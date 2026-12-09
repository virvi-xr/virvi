'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { GIVEAWAY_CHAINS, type GiveawayChain } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { newBeatHref } from '@/lib/beats'
import { dropsError } from '@/lib/drops'
import { REWARD_TYPES, type RewardKind } from '@/lib/rewards'
import { ArrowUpRightIcon, GiftIcon, MedalIcon, SparkleIcon } from '@/components/icons'
import { Badge, SelectField } from '@/components/ui'

const CHAIN_LABELS: Record<GiveawayChain, string> = { polygon: 'Polygon', 'polygon-amoy': 'Amoy (test)' }
const INPUT = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

/**
 * Unified 3-type Reward creation picker (IA-5 / LIV-264):
 *  - Attendance Proof (BEAT) -> `/beats/new`
 *  - Wearable Drop (Direct / Kiosk) -> inline create with optional Space & Event attach
 *  - Live Raffle -> pick Space and open live Raffle workspace
 */
const REWARD_TYPE_KEYS: Record<RewardKind, { brand: MessageKey; title: MessageKey; desc: MessageKey; elig: MessageKey[]; cta: MessageKey }> = {
  beat: {
    brand: 'rewards.typeBeatBrand',
    title: 'rewards.typeBeatTitle',
    desc: 'rewards.typeBeatDesc',
    elig: ['rewards.typeBeatElig1', 'rewards.typeBeatElig2', 'rewards.typeBeatElig3'],
    cta: 'rewards.typeBeatCta',
  },
  drop: {
    brand: 'rewards.typeDropBrand',
    title: 'rewards.typeDropTitle',
    desc: 'rewards.typeDropDesc',
    elig: ['rewards.typeDropElig1', 'rewards.typeDropElig2', 'rewards.typeDropElig3'],
    cta: 'rewards.typeDropCta',
  },
  raffle: {
    brand: 'rewards.typeRaffleBrand',
    title: 'rewards.typeRaffleTitle',
    desc: 'rewards.typeRaffleDesc',
    elig: ['rewards.typeRaffleElig1', 'rewards.typeRaffleElig2', 'rewards.typeRaffleElig3'],
    cta: 'rewards.typeRaffleCta',
  },
}

export function RewardCreatePicker({
  beatsEnabled,
  beatsCanCreate,
  dropsEnabled,
  onClose,
  onDropCreated,
  onStartRaffle,
}: {
  beatsEnabled: boolean
  beatsCanCreate: boolean
  dropsEnabled: boolean
  onClose: () => void
  onDropCreated: (dropId: string) => void
  onStartRaffle: (sceneId: string) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const { user } = useAuth()
  const admin = user?.role === 'admin'
  const chainLabel = (c: GiveawayChain) => (c === 'polygon-amoy' ? t('rewards.chainAmoyTest') : CHAIN_LABELS[c])
  const [selected, setSelected] = useState<RewardKind | null>(null)
  const [spaces, setSpaces] = useState<Array<{ id: string; name: string }>>([])
  const [events, setEvents] = useState<Array<{ id: string; name: string }>>([])

  // Drop create state
  const [dropName, setDropName] = useState('')
  const [chain, setChain] = useState<GiveawayChain>('polygon')
  const [attachSpaceId, setAttachSpaceId] = useState('')
  const [attachEventId, setAttachEventId] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Raffle space picker state
  const [raffleSpaceId, setRaffleSpaceId] = useState('')

  useEffect(() => {
    api.getScenes()
      .then((d) => {
        const list = (d.scenes ?? []).map((s: any) => ({ id: s.id, name: s.name }))
        setSpaces(list)
        if (list[0]) setRaffleSpaceId((prev) => prev || list[0].id)
      })
      .catch(() => {})
    api.getEvents()
      .then((d) => setEvents((d.events ?? []).map((e: any) => ({ id: e.id, name: e.name }))))
      .catch(() => {})
  }, [api])

  const createDrop = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!dropName.trim() || creating) return
    setCreating(true)
    setError(null)
    try {
      const { giveaway } = await api.createGiveaway({ name: dropName.trim(), ...(admin ? { chain } : {}) })
      if (attachSpaceId) {
        await api.setGiveawayScenes(giveaway.id, [attachSpaceId]).catch(() => {})
      }
      if (attachEventId) {
        await api.linkGiveawayToEvent(attachEventId, giveaway.id).catch(() => {})
      }
      onDropCreated(giveaway.id)
    } catch (err) {
      setError(dropsError(err))
      setCreating(false)
    }
  }

  const iconFor = (kind: RewardKind) => {
    if (kind === 'beat') return <MedalIcon size={18} />
    if (kind === 'drop') return <GiftIcon size={18} />
    return <SparkleIcon size={18} />
  }

  return (
    <section
      aria-label={t('rewards.createRewardAria')}
      className="mb-6 rounded-lg border border-accent/30 bg-gray-900 p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">{t('rewards.chooseRewardType')}</h2>
          <p className="text-xs text-gray-400">{t('rewards.chooseRewardTypeDesc')}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2.5 py-1 text-xs text-gray-400 hover:bg-gray-800 hover:text-white"
        >
          {t('studio.close')}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {REWARD_TYPES.map((opt) => {
          const keys = REWARD_TYPE_KEYS[opt.kind]
          const isSelected = selected === opt.kind
          const beatDisabled = opt.kind === 'beat' && (!beatsEnabled || !beatsCanCreate)
          const dropDisabled = opt.kind === 'drop' && !dropsEnabled
          const disabled = beatDisabled || dropDisabled

          return (
            <div
              key={opt.kind}
              className={`flex flex-col justify-between gap-3 rounded-md border p-4 transition-colors ${
                isSelected ? 'border-accent bg-gray-950' : 'border-gray-800 bg-gray-950/60'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-accent">
                    {iconFor(opt.kind)}
                    <Badge tone="neutral">{t(keys.brand)}</Badge>
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-white">{t(keys.title)}</h3>
                <p className="text-xs leading-relaxed text-gray-400">{t(keys.desc)}</p>
                <ul className="space-y-1 pt-1 text-[11px] text-gray-500">
                  {keys.elig.map((lineKey) => (
                    <li key={lineKey}>· {t(lineKey)}</li>
                  ))}
                </ul>
              </div>

              <div className="pt-2">
                {opt.kind === 'beat' ? (
                  disabled ? (
                    <span className="text-xs text-gray-500">{t('rewards.beatCreateUnavailable')}</span>
                  ) : (
                    <Link
                      href={newBeatHref()}
                      className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                    >
                      {t(keys.cta)} <ArrowUpRightIcon size={13} />
                    </Link>
                  )
                ) : (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => { setSelected(isSelected ? null : opt.kind); setError(null) }}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                      isSelected ? 'bg-accent text-accent-ink' : 'bg-gray-800 text-white hover:bg-gray-700'
                    }`}
                  >
                    {disabled ? t('rewards.unavailable') : t(keys.cta)}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {/* Inline Drop creation form */}
      {selected === 'drop' && dropsEnabled && (
        <form onSubmit={createDrop} className="mt-4 space-y-3 rounded-md border border-gray-800 bg-gray-950/70 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-gray-400">{t('rewards.newWearableDrop')}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">{t('rewards.dropNameLabel')}</span>
              <input
                type="text"
                value={dropName}
                onChange={(e) => setDropName(e.target.value)}
                placeholder={t('rewards.dropNameExample')}
                maxLength={80}
                autoFocus
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('rewards.attachSpaceOpt')}</span>
              <select value={attachSpaceId} onChange={(e) => setAttachSpaceId(e.target.value)} className={INPUT}>
                <option value="">{t('rewards.attachLater')}</option>
                {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('rewards.attachEventOpt')}</span>
              <select value={attachEventId} onChange={(e) => setAttachEventId(e.target.value)} className={INPUT}>
                <option value="">{t('rewards.attachLater')}</option>
                {events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name}</option>)}
              </select>
            </label>
          </div>
          {admin && (
            <div className="max-w-xs">
              <SelectField label={t('rewards.chainLabel')} value={chain} onChange={(v) => setChain(v as GiveawayChain)}>
                {GIVEAWAY_CHAINS.map((c) => <option key={c} value={c}>{chainLabel(c)}</option>)}
              </SelectField>
            </div>
          )}
          {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={!dropName.trim() || creating}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {creating ? t('studio.creating') : t('rewards.createDrop')}
            </button>
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="rounded-md bg-gray-800 px-3 py-2 text-sm text-gray-300 hover:bg-gray-700"
            >
              {t('studio.cancel')}
            </button>
          </div>
        </form>
      )}

      {/* Inline Raffle space picker */}
      {selected === 'raffle' && (
        <div className="mt-4 space-y-3 rounded-md border border-gray-800 bg-gray-950/70 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-gray-400">{t('rewards.pickSpaceForRaffle')}</p>
          {spaces.length === 0 ? (
            <p className="text-sm text-gray-400">
              {t('rewards.needSpaceBeforeRaffle')}{' '}
              <Link href="/scenes/new" className="text-blue-300 underline">{t('rewards.createASpaceLower')}</Link>.
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-56 flex-1">
                <span className="mb-1 block text-xs text-gray-400">{t('rewards.spaceLabel')}</span>
                <select value={raffleSpaceId} onChange={(e) => setRaffleSpaceId(e.target.value)} className={INPUT}>
                  {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <button
                type="button"
                disabled={!raffleSpaceId}
                onClick={() => { if (raffleSpaceId) onStartRaffle(raffleSpaceId) }}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {t('rewards.openRaffleWorkspace')}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
