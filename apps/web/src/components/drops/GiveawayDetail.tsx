'use client'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useApi, useDemoPrefix } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { fromLocalInput, toLocalInput } from '@/lib/beats'
import {
  TEST_BADGE, dropsError, giveawayAddressUrl, giveawayStatus, mintStep, notReadyLines, rulesPatch, type HostGiveaway,
} from '@/lib/drops'
import { Badge, ConfirmAction, PageHeader, Skeleton } from '@/components/ui'
import { ItemPicker } from './ItemPicker'
import { FundingCard } from './FundingCard'
import { ClaimsTable } from './ClaimsTable'

const card = 'rounded-lg border border-gray-800 bg-gray-900 p-4'
const input = 'rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

/** One giveaway, in the order a host sets it up: status, wallet, items, funding, rules, scenes, claims, delete. */
export function GiveawayDetail({ id }: { id: string }) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const prefix = useDemoPrefix()
  const router = useRouter()
  const [g, setG] = useState<HostGiveaway | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<{ message: string; items: string[] } | null>(null)
  const [switching, setSwitching] = useState(false)
  const [checking, setChecking] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const load = useCallback(() => api.getGiveaway(id).then(setG), [api, id])
  useEffect(() => {
    if (!token) return
    load().catch((err) => setLoadError(dropsError(err)))
  }, [token, load])

  if (loadError && !g) return <p role="alert" className="text-red-400">{loadError}</p>
  if (!g) return <Skeleton />

  const deleting = g.deleteState === 'returning'
  const status = giveawayStatus(g, Date.now())

  const toggle = async () => {
    setSwitching(true)
    setStatusError(null)
    try {
      setG(await api.updateGiveaway(id, { enabled: !g.enabled }))
    } catch (err) {
      setStatusError({ message: dropsError(err), items: notReadyLines(err, g.items, g.walletAddress) })
    }
    setSwitching(false)
  }

  const checkAgain = async () => {
    setChecking(true)
    try {
      await load()
    } catch (err) {
      setStatusError({ message: dropsError(err), items: [] })
    }
    setChecking(false)
  }

  const remove = async () => {
    setDeleteError(null)
    try {
      await api.deleteGiveaway(id)
      router.push(prefix ? `${prefix}/drops` : '/rewards?tab=drops')
    } catch (err) {
      setDeleteError(dropsError(err))
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[t('library.crumbWorkspace'), { label: t('rewards.title'), href: prefix ? `${prefix}/drops` : '/rewards' }, { label: t('rewards.tabDrops'), href: prefix ? `${prefix}/drops` : '/rewards?tab=drops' }, g.name]}
        title={g.name}
        subtitle={g.chain === 'polygon-amoy' ? <Badge tone="violet">{TEST_BADGE}</Badge> : undefined}
      />

      {/* 1. Status */}
      <section aria-label={t('rewards.statusAria')} className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <div className="flex items-center gap-3">
          <Badge tone={status.tone}>{status.label}</Badge>
          {deleting && <span className="text-sm text-gray-400">{t('rewards.dropDeleting')}</span>}
        </div>
        <label className="inline-flex items-center gap-2 text-sm text-gray-300">
          <span>{g.enabled ? t('rewards.onLabel') : t('rewards.offLabel')}</span>
          <button type="button" role="switch" aria-checked={g.enabled} aria-label={t('rewards.dropOnAria')} disabled={switching || deleting} onClick={toggle}
            className={`relative h-6 w-11 rounded-full transition-colors disabled:opacity-50 ${g.enabled ? 'bg-green-500' : 'bg-gray-700'}`}>
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${g.enabled ? 'left-[22px]' : 'left-0.5'}`} />
          </button>
        </label>
        {statusError && (
          <div role="alert" className="w-full text-sm text-red-400">
            <p>{statusError.message}</p>
            {statusError.items.length > 0 && <ul className="mt-1 list-disc pl-5">{statusError.items.map((l) => <li key={l}>{l}</li>)}</ul>}
          </div>
        )}
      </section>

      {/* 2. Wallet */}
      <section className={card}>
        <h2 className="mb-2 text-lg font-semibold">{t('rewards.walletTitle')}</h2>
        <p className="mb-2 text-sm text-gray-400">{t('rewards.walletDesc')}</p>
        {g.walletAddress ? <WalletLine chain={g.chain} address={g.walletAddress} /> : <p className="text-sm text-gray-500">{t('rewards.noWalletYet')}</p>}
      </section>

      {/* 3. Items */}
      <section className={card}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{t('rewards.itemsTitle')}</h2>
          <div className="flex gap-2">
            <button type="button" onClick={checkAgain} disabled={checking} className="rounded-md bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700 disabled:opacity-50">
              {checking ? t('rewards.checking') : t('rewards.checkAgain')}
            </button>
            {!deleting && <ItemPicker giveaway={g} onSaved={setG} />}
          </div>
        </div>
        {g.items.length === 0 ? (
          <p className="text-sm text-gray-500">{t('rewards.noItemsYet')}</p>
        ) : (
          <ul className="space-y-2">
            {g.items.map((item) => {
              const step = mintStep(item.mintState, g.walletAddress)
              return (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-gray-800/50 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-3">
                    {item.thumbnail
                      ? <img src={item.thumbnail} alt="" className="h-10 w-10 rounded object-cover" />
                      : <span aria-hidden="true" className="h-10 w-10 rounded bg-gray-800" />}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{item.name || t('rewards.itemFallback', { id: item.itemId ?? '' })}</p>
                      <p className="text-xs text-gray-500">
                        {[item.rarity, item.remaining !== null && item.mintState !== 'sold_out' ? t('rewards.leftCount', { count: item.remaining.toLocaleString('en-US') }) : null].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge tone={step.tone}>{step.text}</Badge>
                    {step.builder && (
                      <a href={g.builderUrl} target="_blank" rel="noopener noreferrer" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('rewards.openBuilder')}</a>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* 4. Funding */}
      <FundingCard giveaway={g} disabled={deleting} onSent={() => { load().catch(() => {}) }} />

      {/* 5. Rules */}
      <RulesCard giveaway={g} disabled={deleting} onSaved={setG} />

      {/* 6. Spaces & Events */}
      <ScenesCard giveaway={g} disabled={deleting} onSaved={setG} />
      {!prefix && <DropEventsCard dropId={g.id} disabled={deleting} />}

      {/* 7. Claims */}
      <ClaimsTable giveaway={g} />

      {/* 8. Delete */}
      {!deleting && (
        <section className="rounded-lg border border-red-900/50 bg-gray-900 p-4">
          <h2 className="mb-2 text-lg font-semibold text-red-400">{t('rewards.deleteTitle')}</h2>
          <ConfirmAction prompt={t('rewards.deleteDropPrompt')} confirmLabel={t('rewards.deleteConfirm')} onConfirm={remove}
            className="rounded-md bg-red-900/30 px-4 py-2 text-sm text-red-400 hover:bg-red-900/50">
            {t('rewards.deleteDropBtn')}
          </ConfirmAction>
          {deleteError && <p role="alert" className="mt-2 text-sm text-red-400">{deleteError}</p>}
        </section>
      )}
    </div>
  )
}

function WalletLine({ chain, address }: { chain: HostGiveaway['chain']; address: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard?.writeText(address).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})
  }
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <code className="break-all font-mono text-gray-200">{address}</code>
      <button type="button" onClick={copy} className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{copied ? t('studioTools.copied') : t('rewards.copyBtn')}</button>
      <a href={giveawayAddressUrl(chain, address)} target="_blank" rel="noopener noreferrer" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('rewards.viewOnPolygonscan')}</a>
    </div>
  )
}

function RulesCard({ giveaway: g, disabled, onSaved }: { giveaway: HostGiveaway; disabled: boolean; onSaved: (g: HostGiveaway) => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [startsAt, setStartsAt] = useState(g.startsAt ? toLocalInput(g.startsAt) : '')
  const [endsAt, setEndsAt] = useState(g.endsAt ? toLocalInput(g.endsAt) : '')
  const [cap, setCap] = useState(g.claimCap === null ? '' : String(g.claimCap))
  const [minutes, setMinutes] = useState(String(Math.round(g.minPresentSeconds / 60)))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setMessage(null)
    try {
      // Only what changed: an untouched past end time or lost seconds never block another field's edit
      const patch = rulesPatch(g, { startsAt, endsAt, cap, minutes }, toLocalInput, fromLocalInput)
      if (Object.keys(patch).length) onSaved(await api.updateGiveaway(g.id, patch))
      setMessage({ ok: true, text: t('rewards.savedStatus') })
    } catch (err) {
      setMessage({ ok: false, text: dropsError(err) })
    }
    setSaving(false)
  }

  return (
    <form onSubmit={save} className={card}>
      <h2 className="mb-3 text-lg font-semibold">{t('rewards.rulesTitle')}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm text-gray-300">
          {t('rewards.startsLabel')}
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={input} />
          <span className="text-xs text-gray-500">{t('rewards.startsHint')}</span>
        </label>
        <label className="flex flex-col gap-1 text-sm text-gray-300">
          {t('rewards.endsLabel')}
          <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={input} />
          <span className="text-xs text-gray-500">{t('rewards.endsHint')}</span>
        </label>
        <label className="flex flex-col gap-1 text-sm text-gray-300">
          {t('rewards.claimLimitLabel')}
          <input type="number" min={1} step={1} value={cap} onChange={(e) => setCap(e.target.value)} placeholder={t('rewards.noLimitPlaceholder')} className={input} />
          <span className="text-xs text-gray-500">{t('rewards.claimLimitHint')}</span>
        </label>
        <label className="flex flex-col gap-1 text-sm text-gray-300">
          {t('rewards.minMinutesLabel')}
          <input type="number" min={0} max={120} step={1} value={minutes} onChange={(e) => setMinutes(e.target.value)} className={input} />
          <span className="text-xs text-gray-500">{t('rewards.minMinutesHint')}</span>
        </label>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button type="submit" disabled={saving || disabled} className="rounded-md bg-blue-600 px-4 py-2 text-sm hover:bg-blue-700 disabled:opacity-50">
          {saving ? t('rewards.savingEllipsis') : t('rewards.saveRules')}
        </button>
        {message && <p role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-green-400' : 'text-red-400'}`}>{message.text}</p>}
      </div>
    </form>
  )
}

function ScenesCard({ giveaway: g, disabled, onSaved }: { giveaway: HostGiveaway; disabled: boolean; onSaved: (g: HostGiveaway) => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [scenes, setScenes] = useState<{ id: string; name: string }[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set(g.sceneIds))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api.getScenes().then((d) => setScenes(d.scenes.map((s: { id: string; name: string }) => ({ id: s.id, name: s.name })))).catch(() => setScenes([]))
  }, [api])

  const flip = (sceneId: string) => setPicked((p) => {
    const next = new Set(p)
    if (next.has(sceneId)) next.delete(sceneId)
    else next.add(sceneId)
    return next
  })
  const changed = picked.size !== g.sceneIds.length || g.sceneIds.some((s) => !picked.has(s))

  const save = async () => {
    setSaving(true)
    setMessage(null)
    try {
      const next = await api.setGiveawayScenes(g.id, [...picked])
      onSaved(next)
      setPicked(new Set(next.sceneIds))
      setMessage({ ok: true, text: t('rewards.savedStatus') })
    } catch (err) {
      setMessage({ ok: false, text: dropsError(err) })
    }
    setSaving(false)
  }

  return (
    <section className={card}>
      <h2 className="mb-1 text-lg font-semibold">{t('rewards.spacesTitle')}</h2>
      <p className="mb-3 text-sm text-gray-400">{t('rewards.spacesDesc')}</p>
      {!scenes ? <Skeleton rows={1} className="h-10" /> : scenes.length === 0 ? (
        <p className="text-sm text-gray-500">{t('rewards.noSpacesSimple')}</p>
      ) : (
        <fieldset className="space-y-1" disabled={disabled}>
          <legend className="sr-only">{t('rewards.spacesTitle')}</legend>
          {scenes.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-sm text-gray-200">
              <input type="checkbox" checked={picked.has(s.id)} onChange={() => flip(s.id)} className="rounded" />
              {s.name}
            </label>
          ))}
        </fieldset>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button type="button" onClick={save} disabled={saving || disabled || !changed} className="rounded-md bg-blue-600 px-4 py-2 text-sm hover:bg-blue-700 disabled:opacity-50">
          {saving ? t('rewards.savingEllipsis') : t('rewards.saveSpaces')}
        </button>
        {message && <p role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-green-400' : 'text-red-400'}`}>{message.text}</p>}
      </div>
    </section>
  )
}

/** Attach this Drop directly to an Event so it shows up on the Event Overview & Post-Event Report (IA-5 / LIV-264). */
function DropEventsCard({ dropId, disabled }: { dropId: string; disabled: boolean }) {
  const { t } = useI18n()
  const api = useApi()
  const [events, setEvents] = useState<Array<{ id: string; name: string }> | null>(null)
  const [selectedEventId, setSelectedEventId] = useState('')
  const [linkedNames, setLinkedNames] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api.getEvents()
      .then((d) => setEvents((d.events ?? []).map((e: any) => ({ id: e.id, name: e.name }))))
      .catch(() => setEvents([]))
  }, [api])

  const attach = async () => {
    if (!selectedEventId || saving) return
    setSaving(true)
    setMessage(null)
    try {
      await api.linkGiveawayToEvent(selectedEventId, dropId)
      const ev = events?.find((e) => e.id === selectedEventId)
      if (ev && !linkedNames.includes(ev.name)) setLinkedNames((prev) => [...prev, ev.name])
      setSelectedEventId('')
      setMessage({ ok: true, text: ev ? t('rewards.attachedToNamed', { name: ev.name }) : t('rewards.attachedToEvent') })
    } catch (err) {
      setMessage({ ok: false, text: dropsError(err) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={card}>
      <h2 className="mb-1 text-lg font-semibold">{t('rewards.attachEventTitle')}</h2>
      <p className="mb-3 text-sm text-gray-400">{t('rewards.attachEventDesc')}</p>
      {!events ? <Skeleton rows={1} className="h-10" /> : events.length === 0 ? (
        <p className="text-sm text-gray-500">{t('rewards.noEventsYet')}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('rewards.eventAttachAria')}
            value={selectedEventId}
            disabled={disabled}
            onChange={(e) => setSelectedEventId(e.target.value)}
            className={`${input} min-w-56 flex-1`}
          >
            <option value="">{t('rewards.chooseEvent')}</option>
            {events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <button
            type="button"
            disabled={disabled || !selectedEventId || saving}
            onClick={attach}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? t('studio.annotateAttaching') : t('rewards.attachToEvent')}
          </button>
        </div>
      )}
      {linkedNames.length > 0 && (
        <p className="mt-2 text-xs text-gray-400">{t('rewards.attachedList', { names: linkedNames.join(', ') })}</p>
      )}
      {message && <p role={message.ok ? 'status' : 'alert'} className={`mt-2 text-sm ${message.ok ? 'text-green-400' : 'text-red-400'}`}>{message.text}</p>}
    </section>
  )
}
