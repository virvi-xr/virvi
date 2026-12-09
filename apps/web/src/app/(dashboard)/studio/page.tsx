'use client'
import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Badge, EmptyState, PageHeader, PrimaryButton, Skeleton } from '@/components/ui'
import { PlusIcon, SparkleIcon } from '@/components/icons'
import { countLabel } from '@/lib/format'
import { AgentPicker } from './AgentPicker'
import { startingAgent } from '@/lib/studio-ratings'
import { KindPicker } from '@/components/KindPicker'
import { StudioTabs } from '@/components/studio/StudioTabs'
import { acceptRefusal, peopleRefusal, roleLabel, splitDesigns, type MyInvite, type PastPackage } from '@/lib/studio-people'
import { saveBlob } from './[designId]/PaidRevisions'
import {
  DEFAULT_AGENT, agentLabel, pieceLabel, choiceBody, choiceKind, designBadge, designKindLabel, designTabFor,
  filterDesigns, giftRedeemMessage, giftRedeemSuccess, refusalMessage, relativeTime, usageLine,
  type DesignChoice, type DesignTab, type Refusal, type StudioDesign, type StudioKind, type StudioUsage,
} from '@/lib/studio'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const TAB_TITLE_KEYS: Record<DesignTab, MessageKey> = {
  all: 'studio.titleAll',
  wearable: 'studio.titleWearable',
  emote: 'studio.titleEmote',
  building: 'studio.titleBuilding',
  decor: 'studio.titleDecor',
}

const NO_ARCHIVED_KEYS: Record<DesignTab, MessageKey> = {
  all: 'studio.noArchivedAll',
  wearable: 'studio.noArchivedWearable',
  emote: 'studio.noArchivedEmote',
  building: 'studio.noArchivedBuilding',
  decor: 'studio.noArchivedDecor',
}

const EMPTY_TITLE_KEYS: Record<DesignTab, MessageKey> = {
  all: 'studio.emptyTitleAll',
  wearable: 'studio.emptyTitleWearable',
  emote: 'studio.emptyTitleEmote',
  building: 'studio.emptyTitleBuilding',
  decor: 'studio.emptyTitleDecor',
}

const EMPTY_BODY_KEYS: Record<DesignTab, MessageKey> = {
  all: 'studio.emptyBodyAll',
  wearable: 'studio.emptyBodyWearable',
  emote: 'studio.emptyBodyEmote',
  building: 'studio.emptyBodyBuilding',
  decor: 'studio.emptyBodyDecor',
}

const NONE_OWN_ARCHIVED_KEYS: Record<DesignTab, MessageKey> = {
  all: 'studio.noneOwnArchivedAll',
  wearable: 'studio.noneOwnArchivedWearable',
  emote: 'studio.noneOwnArchivedEmote',
  building: 'studio.noneOwnArchivedBuilding',
  decor: 'studio.noneOwnArchivedDecor',
}

const NONE_OWN_KEYS: Record<DesignTab, MessageKey> = {
  all: 'studio.noneOwnAll',
  wearable: 'studio.noneOwnWearable',
  emote: 'studio.noneOwnEmote',
  building: 'studio.noneOwnBuilding',
  decor: 'studio.noneOwnDecor',
}

// A design page is /studio/<id>: the static export has one page for every design, which the server serves for any id,
// so these links load it in full rather than through the client router.
const designHref = (id: string) => `/studio/${id}/`

export default function StudioPage() {
  // The tab comes from ?kind= (LIV-200): useSearchParams, so switching tabs on this page re-renders it
  return (
    <Suspense fallback={<Skeleton />}>
      <StudioContent />
    </Suspense>
  )
}

function StudioContent() {
  const { t } = useI18n()
  const tab = designTabFor(useSearchParams().get('kind'))
  const { token, user } = useAuth()
  const api = useApi()
  const [archived, setArchived] = useState(false)
  const [designs, setDesigns] = useState<StudioDesign[] | null>(null)
  const [usage, setUsage] = useState<StudioUsage | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [showRedeem, setShowRedeem] = useState(false)

  // Back from buying prompts (?payment=): the webhook adds them, so re-read usage a few times
  const [toppedUp, setToppedUp] = useState(false)
  useEffect(() => {
    if (!token) return
    api.getStudioUsage().then(setUsage).catch(() => {})
    if (!new URLSearchParams(window.location.search).get('payment')) return
    setToppedUp(true)
    const timers = [5000, 15000, 45000].map((ms) => setTimeout(() => api.getStudioUsage().then(setUsage).catch(() => {}), ms))
    return () => timers.forEach(clearTimeout)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  useEffect(() => {
    if (!token) return
    let cancelled = false
    setDesigns(null)
    api.getStudioDesigns(archived)
      .then((d) => { if (!cancelled) setDesigns(d) })
      .catch(() => { if (!cancelled) setDesigns([]) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, archived])

  const lists = designs ? splitDesigns(filterDesigns(designs, tab)) : null
  const title = t(TAB_TITLE_KEYS[tab])
  // A trial can't be invited or leave a design, and these routes are an account's: asking would open the sign-up sheet
  const account = !!token && !user?.trial
  return (
    <div className="mx-auto max-w-7xl">
      <StudioTabs active={tab} />
      <PageHeader
        crumbs={[t('library.crumbWorkspace'), t('studio.navAria')]}
        title={title}
        count={lists ? countLabel(lists.mine.length) : undefined}
        subtitle={usage ? usageLine(usage) : t('studio.subtitleDefault')}
        actions={
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setShowRedeem((v) => !v)} aria-expanded={showRedeem}
              className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('studio.haveCode')}</button>
            <PrimaryButton onClick={() => setShowCreate((v) => !v)}><PlusIcon size={16} /> {t('studio.newDesign')}</PrimaryButton>
          </div>
        }
      />

      {toppedUp && (
        <p className="mb-4 rounded-md border border-emerald-500/40 px-4 py-3 text-sm text-emerald-200" role="status">
          {t('studio.paymentReceived')}
        </p>
      )}

      {showRedeem && <RedeemCode onRedeemed={() => api.getStudioUsage().then(setUsage).catch(() => {})} onClose={() => setShowRedeem(false)} />}

      {showCreate && <NewDesign key={tab} initial={tab === 'all' ? 'wearable' : tab} onCancel={() => setShowCreate(false)} />}

      {account && <Invites />}

      <div className="mb-4 inline-flex rounded-md border border-gray-800 p-0.5 text-sm" role="tablist" aria-label={t('studio.whichDesignsAria')} onKeyDown={rovingKeys}>
        {([[t('studio.filterOpen'), false], [t('studio.filterArchived'), true]] as const).map(([label, value], i) => (
          <button key={String(value)} type="button" role="tab" aria-selected={archived === value} tabIndex={rovingTabIndex(archived === value, i, true)} onClick={() => setArchived(value)}
            className={`rounded px-3 py-1.5 ${archived === value ? 'bg-white/[0.06] text-white' : 'text-gray-400 hover:text-white'}`}>
            {label}
          </button>
        ))}
      </div>

      {!lists ? (
        <Skeleton />
      ) : lists.mine.length === 0 && lists.shared.length === 0 ? (
        archived ? (
          <p className="text-gray-500">{t(NO_ARCHIVED_KEYS[tab])}</p>
        ) : (
          <EmptyState icon={<SparkleIcon size={32} />} title={t(EMPTY_TITLE_KEYS[tab])}
            body={t(EMPTY_BODY_KEYS[tab])}
            action={<PrimaryButton onClick={() => setShowCreate(true)}><PlusIcon size={16} /> {t('studio.newDesign')}</PrimaryButton>} />
        )
      ) : (
        <>
          {lists.mine.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {lists.mine.map((d) => <DesignCard key={d.id} d={d} />)}
            </div>
          ) : (
            <p className="text-gray-500">{archived ? t(NONE_OWN_ARCHIVED_KEYS[tab]) : t(NONE_OWN_KEYS[tab])}</p>
          )}
          {lists.shared.length > 0 && (
            <section aria-labelledby="shared-heading" className="mt-8">
              <h2 id="shared-heading" className="mb-3 text-lg font-semibold">{t('studio.sharedWithMe')}</h2>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {lists.shared.map((d) => <DesignCard key={d.id} d={d} />)}
              </div>
            </section>
          )}
        </>
      )}

      {account && !archived && <PastPackages />}
    </div>
  )
}

function DesignCard({ d }: { d: StudioDesign }) {
  const { t } = useI18n()
  const badge = designBadge(d)
  const shared = !!d.role && d.role !== 'owner'
  return (
    <a href={designHref(d.id)} className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-left transition-colors hover:border-gray-600">
      <div className="flex items-center justify-between gap-3">
        <h3 className="truncate font-semibold">{d.name}</h3>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <p className="mt-2 text-sm text-gray-400">{designKindLabel(d)} · {agentLabel(d.agent)}</p>
      {shared && <p className="mt-1 truncate text-sm text-gray-400">{d.ownerName?.trim() ? t('studio.ownersDesign', { owner: d.ownerName.trim() }) : t('studio.sharedWithYou')} · {roleLabel(d.role!)}</p>}
      <p className="mt-1 text-xs text-gray-500">{d.lastJobAt ? t('studio.lastWorkedOn', { when: relativeTime(d.lastJobAt, new Date()) }) : t('studio.started', { when: relativeTime(d.createdAt, new Date()) })}</p>
    </a>
  )
}

/** "Invited to a design": the invites matched to my account, with Accept and Decline. Nothing shows without any. */
function Invites() {
  const { t } = useI18n()
  const api = useApi()
  const [invites, setInvites] = useState<MyInvite[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ id: string; text: string; openDesign?: boolean } | null>(null)
  useEffect(() => {
    let cancelled = false
    api.getMyStudioInvites().then((r) => { if (!cancelled) setInvites(r) }).catch(() => {})
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const answer = async (i: MyInvite, accept: boolean) => {
    setBusy(i.id)
    setError(null)
    try {
      if (accept) {
        const r = await api.acceptStudioInvite(i.id)
        window.location.assign(designHref(r.designId))
        return
      }
      await api.declineStudioInvite(i.id)
      setInvites((prev) => prev.filter((x) => x.id !== i.id))
    } catch (err) {
      setError({ id: i.id, ...(accept ? acceptRefusal(err as never) : { text: peopleRefusal(err as never) }) })
    }
    setBusy(null)
  }

  if (invites.length === 0) return null
  return (
    <section aria-labelledby="invites-heading" className="mb-6 rounded-lg border border-blue-500/30 bg-blue-500/5 p-4">
      <h2 id="invites-heading" className="mb-3 font-semibold">{t('studio.invitedHeading')}</h2>
      <ul className="space-y-3">
        {invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate font-medium">{i.designName}</p>
              <p className="text-sm text-gray-400">
                {i.inviterName?.trim()
                  ? t('studio.inviterInvitedAs', { inviter: i.inviterName.trim(), role: roleLabel(i.role).toLowerCase() })
                  : t('studio.youreInvitedAs', { role: roleLabel(i.role).toLowerCase() })}
              </p>
              {error?.id === i.id && (
                <p className="mt-1 text-sm text-amber-300" role="alert">
                  {error.text}{' '}
                  {error.openDesign && <a href={designHref(i.designId)} className="text-blue-300 underline">{t('studio.openDesign')}</a>}
                </p>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <PrimaryButton type="button" disabled={busy === i.id} onClick={() => answer(i, true)}>{t('studio.accept')}</PrimaryButton>
              <button type="button" disabled={busy === i.id} onClick={() => answer(i, false)}
                className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700 disabled:opacity-50">{t('studio.decline')}</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** "Finalized while you were on it": packages kept from designs I've left or was removed from. Nothing shows without any. */
function PastPackages() {
  const { t, locale } = useI18n()
  const api = useApi()
  const [packages, setPackages] = useState<PastPackage[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    api.getStudioPastPackages().then((r) => { if (!cancelled) setPackages(r) }).catch(() => {})
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const download = async (p: PastPackage) => {
    setBusy(p.entitlementId)
    setError(null)
    try {
      const { blob, filename } = await api.downloadStudioPastPackage(p.entitlementId)
      saveBlob(blob, filename)
    } catch (err) {
      setError(refusalMessage(err as never, new Date()).text)
    } finally {
      setBusy(null)
    }
  }

  if (packages.length === 0) return null
  return (
    <section aria-labelledby="past-heading" className="mt-8">
      <h2 id="past-heading" className="text-lg font-semibold">{t('studio.pastHeading')}</h2>
      <p className="mb-3 text-sm text-gray-400">{t('studio.pastSubtitle')}</p>
      {error && <p className="mb-2 text-sm text-amber-300" role="alert">{error}</p>}
      <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-gray-900">
        {packages.map((p) => (
          <li key={p.entitlementId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <div className="min-w-0">
              <p className="truncate font-medium">{p.designName}</p>
              <p className="text-xs text-gray-500"><span>{pieceLabel(p.category)}</span> · {t('studio.pastRevisionMeta', { rev: p.revisionNumber, date: new Date(p.finalizedAt).toLocaleDateString(locale) })}</p>
            </div>
            <PrimaryButton type="button" disabled={busy === p.entitlementId} onClick={() => download(p)}>{t('studio.download')}</PrimaryButton>
          </li>
        ))}
      </ul>
    </section>
  )
}

function RedeemCode({ onRedeemed, onClose }: { onRedeemed: () => void; onClose: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const redeem = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!code.trim()) return
    setBusy(true)
    setResult(null)
    try {
      const r = await api.redeemGiftCode(code.trim())
      setResult({ ok: true, text: giftRedeemSuccess(r) })
      setCode('')
      onRedeemed()
    } catch (err) {
      setResult({ ok: false, text: giftRedeemMessage(err as never) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={redeem} className="mb-6 space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-4">
      <label className="block">
        <span className="mb-2 block text-sm text-gray-400">{t('studio.giftCode')}</span>
        <input type="text" value={code} onChange={(e) => setCode(e.target.value)} maxLength={64} autoComplete="off" spellCheck={false}
          className="w-full max-w-md rounded-md border border-gray-800 bg-gray-950 px-4 py-2 font-mono text-white outline-none focus:border-blue-400" />
      </label>
      {result && <p className={`text-sm ${result.ok ? 'text-emerald-300' : 'text-amber-300'}`} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}
      <div className="flex gap-2">
        <PrimaryButton type="submit" disabled={busy || !code.trim()}>{busy ? t('studio.redeeming') : t('studio.redeem')}</PrimaryButton>
        <button type="button" onClick={onClose} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">{t('studio.close')}</button>
      </div>
    </form>
  )
}

const NAME_PLACEHOLDER_KEYS: Record<DesignChoice, MessageKey> = {
  wearable: 'studio.placeholderWearable',
  emote: 'studio.placeholderEmote',
  building: 'studio.placeholderBuilding',
  decor: 'studio.placeholderDecor',
}

function NewDesign({ initial, onCancel }: { initial: DesignChoice; onCancel: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [choice, setChoice] = useState<DesignChoice>(initial)
  const kind = choiceKind(choice)
  const [agent, setAgent] = useState<string>(DEFAULT_AGENT)
  // The admin's default agent for each kind (LIV-142), until the person picks one themselves
  const [defaults, setDefaults] = useState<Partial<Record<StudioKind, string | null>> | null>(null)
  const [picked, setPicked] = useState(false)
  useEffect(() => {
    let cancelled = false
    api.getStudioDefaults().then((r) => { if (!cancelled) setDefaults(r.agents) }).catch(() => {})
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!picked) setAgent(startingAgent(kind, defaults, DEFAULT_AGENT))
  }, [kind, defaults, picked])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<Refusal | null>(null)

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setRefusal(null)
    try {
      const d = await api.createStudioDesign({ ...choiceBody(choice), agent, ...(name.trim() ? { name: name.trim() } : {}) })
      window.location.assign(designHref(d.id))
    } catch (err) {
      setRefusal(refusalMessage(err as never, new Date()))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={create} className="mb-6 space-y-4 rounded-lg border border-gray-800 bg-gray-900 p-4">
      <fieldset>
        <legend className="mb-2 text-sm text-gray-400">{t('studio.whatMaking')}</legend>
        <KindPicker value={choice} onChange={setChoice} />
      </fieldset>
      <fieldset>
        <legend className="mb-2 text-sm text-gray-400">{t('studio.whoBuilds')}</legend>
        <AgentPicker name="new-agent" value={agent} onChange={(a) => { setPicked(true); setAgent(a) }} />
      </fieldset>
      <label className="block">
        <span className="mb-2 block text-sm text-gray-400">{t('studio.nameOptional')}</span>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={120}
          placeholder={t(NAME_PLACEHOLDER_KEYS[choice])}
          className="w-full max-w-md rounded-md border border-gray-800 bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400" />
      </label>
      {refusal && (
        <p className="text-sm text-amber-300" role="alert">
          {refusal.text}{' '}
          {refusal.action === 'settings' && <Link href="/settings" className="underline">{t('studio.settings')}</Link>}
        </p>
      )}
      <div className="flex gap-2">
        <PrimaryButton type="submit" disabled={busy}>{busy ? t('studio.creating') : t('studio.create')}</PrimaryButton>
        <button type="button" onClick={onCancel} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">{t('studio.cancel')}</button>
      </div>
    </form>
  )
}
