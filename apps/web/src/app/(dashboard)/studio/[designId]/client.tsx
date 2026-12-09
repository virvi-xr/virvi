'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import type { StudioVertexSelection } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useStudioRoom } from '@/lib/colyseus'
import { Badge, PageHeader, RowMenu, Skeleton } from '@/components/ui'
import {
  designBadge, designChoice, designIdFromPath, designKindLabel, designTabTitle, nextPoll, paidSummary, paymentBanner, refreshDue, refusalMessage, reloadsOn, selectionCategories, wornState,
  type Quote, type Refusal, type Step, type StudioDetail, type StudioEvent, type StudioSet, type StudioUsage, type WornState,
} from '@/lib/studio'
import { designControls, supportBanner } from '@/lib/studio-support'
import { PostFinalizeNextSteps } from '@/components/studio/PostFinalizeNextSteps'
import { useI18n } from '@/lib/i18n/context'
import Conversation from './Conversation'
import Preview from './Preview'
import Finalize, { EmoteChecklist } from './Finalize'
import type { EmoteTarget } from './EmotesStep'
import PaidRevisions from './PaidRevisions'
import People from './People'
import Pool from './Pool'

/** The events kept for progress lines: enough for any one job's latest note. */
const MAX_EVENTS = 200
/** Back from Stripe: poll this often until the webhook's grant shows. */
const PAYMENT_POLL_MS = 5000

export default function StudioDesignPage() {
  const { t } = useI18n()
  const params = useParams()
  const { token, user } = useAuth()
  const api = useApi()
  const apiRef = useRef(api)
  apiRef.current = api

  const [designId, setDesignId] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [detail, setDetail] = useState<StudioDetail | null>(null)
  const detailKind = useRef<string | null>(null)
  detailKind.current = detail?.design.kind ?? null
  const [usage, setUsage] = useState<StudioUsage | null>(null)
  const [events, setEvents] = useState<StudioEvent[]>([])
  const [notice, setNotice] = useState<Refusal | null>(null)
  const [category, setCategory] = useState<string | null>(null)
  const [step, setStep] = useState<Step>('avatar')  // shown as Inspect for a scene design (shownStep)
  const [emoteTarget, setEmoteTarget] = useState<EmoteTarget | null>(null)
  // An emote design has no Emotes step: its checks are on On avatar (LIV-182)
  const openEmote = useCallback((t: EmoteTarget) => { setEmoteTarget(t); setStep(detailKind.current === 'emote' ? 'avatar' : 'emotes') }, [])
  const [quote, setQuote] = useState<Quote | null>(null)
  const [payment, setPayment] = useState<{ id: string; startedAt: number } | null>(null)
  const fetchedAt = useRef(0)
  // Finalize's ticked pieces (null: every payable one), and the emote checks of that selection worn together
  const [selected, setSelected] = useState<string[] | null>(null)
  // A 👍's "Finalize this": open Finalize with that revision's pieces ticked
  const [finalizeWith, setFinalizeWith] = useState<{ categories: string[]; n: number } | null>(null)
  // An annotated screenshot's prompt starter, appended into Conversation's box
  const [promptAppend, setPromptAppend] = useState<{ note: string; n: number } | null>(null)
  const onAnnotated = useCallback((note: string) => {
    setPromptAppend((prev) => ({ note, n: (prev?.n ?? 0) + 1 }))
  }, [])
  // A 3D clay vertex selection attached to the next prompt (LIV-179 Phase 1, wearables only)
  const [vertexSelection, setVertexSelection] = useState<StudioVertexSelection | null>(null)
  const onVertexSelection = useCallback((selection: StudioVertexSelection) => {
    setVertexSelection(selection)
    const box = document.getElementById('studio-prompt') as HTMLTextAreaElement | null
    if (box) {
      box.scrollIntoView({ behavior: 'smooth', block: 'center' })
      box.focus({ preventScroll: true })
    }
  }, [])
  const clearVertexSelection = useCallback(() => setVertexSelection(null), [])
  const [wornSet, setWornSet] = useState<{ key: string; set: StudioSet } | null>(null)
  const [showPeople, setShowPeople] = useState(false)
  const [showPool, setShowPool] = useState(false)
  const [poolRefreshKey, setPoolRefreshKey] = useState(0)
  const chosen = quote && selected ? selectionCategories(selected, quote) : null
  const wornKey = chosen?.join(',') ?? ''

  useEffect(() => {
    const id = designIdFromPath(window.location.pathname, params.designId as string | undefined)
    if (id) setDesignId(id)
    else setMissing(true)
    const search = new URLSearchParams(window.location.search)
    const paid = search.get('payment')
    if (paid) setPayment({ id: paid, startedAt: Date.now() })
    // The assistant's Finalize link opens the design on its Finalize step
    if (search.get('step') === 'finalize') setStep('finalize')
  }, [params.designId])

  /** Re-read the design (with fresh frame URLs) and the prompts left. */
  const reload = useCallback(async () => {
    if (!designId) return
    try {
      const [d, u, q] = await Promise.all([
        apiRef.current.getStudioDesign(designId),
        apiRef.current.getStudioUsage().catch(() => null),
        apiRef.current.getStudioQuote(designId).catch(() => null),
      ])
      fetchedAt.current = Date.now()
      setDetail(d)
      if (u) setUsage(u)
      setQuote(q)
    } catch (err) {
      if ((err as { status?: number }).status === 404) setMissing(true)
    }
  }, [designId])

  useEffect(() => {
    if (token && designId) reload()
  }, [token, designId, reload])

  // A selection's emote views and checks, read again whenever the design is
  useEffect(() => {
    if (!designId || !wornKey) return
    let cancelled = false
    apiRef.current.getStudioSet(designId, wornKey.split(','))
      .then((set) => { if (!cancelled) setWornSet({ key: wornKey, set }) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [designId, wornKey, detail])
  const worn: WornState = wornState(chosen, wornSet)

  const meId = user?.id ?? null
  const onEvent = useCallback((e: StudioEvent) => {
    // Someone left or was removed: the People change, and if it was me the design is gone (the re-read says so)
    if (e.type === 'member_removed') { reload(); return }
    if (e.type === 'pool_updated') { setPoolRefreshKey((k) => k + 1); reload(); return }
    setEvents((prev) => [...prev.slice(-(MAX_EVENTS - 1)), e])
    if (reloadsOn(e)) reload()
  }, [reload])
  // A trial token is no Colyseus session: it has no live room, and the poll above carries a running job instead
  const { connected } = useStudioRoom(designId, user?.trial ? null : token, onEvent)

  // A reconnect may have missed a job ending: re-read
  const wasConnected = useRef(false)
  useEffect(() => {
    if (connected && !wasConnected.current && fetchedAt.current) reload()
    wasConnected.current = connected
  }, [connected, reload])

  // While a job runs, poll as a backstop to the room
  useEffect(() => {
    if (!detail) return
    const ms = nextPoll(detail, connected)
    if (ms === null) return
    const t = setTimeout(reload, ms)
    return () => clearTimeout(t)
  }, [detail, connected, reload])

  // Back from Stripe before the webhook: poll until the paid revision shows, then while it is packaged
  const banner = detail && payment ? paymentBanner(payment.id, detail, payment.startedAt, new Date()) : null
  useEffect(() => {
    if (!banner) return
    if (banner.kind === 'ready' || banner.kind === 'failed') {
      // Settled: a reload of this URL later shouldn't claim the payment is still on its way
      const url = new URL(window.location.href)
      url.searchParams.delete('payment')
      window.history.replaceState(window.history.state, '', url.pathname + url.search)
      return
    }
    const t = setTimeout(reload, banner.kind === 'slow' ? 30_000 : PAYMENT_POLL_MS)
    return () => clearTimeout(t)
  }, [banner?.kind, detail, reload])

  // Frame URLs expire: a page left open re-reads before they do
  useEffect(() => {
    const check = () => { if (fetchedAt.current && refreshDue(fetchedAt.current, Date.now())) reload() }
    const t = setInterval(check, 60_000)
    document.addEventListener('visibilitychange', check)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', check) }
  }, [reload])

  const setArchived = async (archived: boolean) => {
    if (!designId) return
    setNotice(null)
    try {
      await api.updateStudioDesign(designId, { archived })
      await reload()
    } catch (err) {
      setNotice(refusalMessage(err as never, new Date()))
    }
  }

  if (missing) {
    return (
      <div className="mx-auto max-w-7xl">
        <PageHeader crumbs={[t('library.crumbWorkspace'), { label: t('studio.navAria'), href: '/studio' }, t('studioWs.notFoundCrumb')]} title={t('studioWs.notFoundTitle')} />
        <p className="text-gray-400">{t('studioWs.notFoundBody')} <Link href="/studio" className="text-blue-300 underline">{t('studioWs.backToDesigns')}</Link></p>
      </div>
    )
  }
  if (!detail || !designId) return <div className="mx-auto max-w-7xl"><Skeleton rows={2} className="h-64" /></div>

  const d = detail.design
  const badge = designBadge(d)
  const controls = designControls(detail)
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={detail.support ? [t('studioWs.crumbSystem'), { label: t('studioWs.crumbAdmin'), href: '/admin' }, { label: t('studioWs.crumbStudioShort'), href: '/admin/studio' }, d.name] : [t('library.crumbWorkspace'), { label: t('studio.navAria'), href: '/studio' }, d.name]}
        title={d.name}
        subtitle={<span className="flex flex-wrap items-center gap-2">{designKindLabel(d)} <Badge tone={badge.tone}>{badge.label}</Badge></span>}
        actions={(controls.people || controls.designMenu) ? (
          <div className="flex items-center gap-2">
            {controls.people && (
              <>
                <button type="button" onClick={() => setShowPool((v) => !v)} aria-expanded={showPool}
                  className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">
                  {t('studioWs.pool')}{detail.poolRemaining ? ` · ${detail.poolRemaining}` : ''}
                </button>
                <button type="button" onClick={() => setShowPeople((v) => !v)} aria-expanded={showPeople}
                  className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">
                  {t('studioWs.people')}{detail.members && detail.members.length > 1 ? ` · ${detail.members.length}` : ''}
                </button>
              </>
            )}
            {controls.designMenu && <RowMenu label={t('studioWs.designActionsAria')} items={[d.archivedAt
              ? { label: t('studioWs.unarchive'), onSelect: () => setArchived(false) }
              : { label: t('studioWs.archive'), onSelect: () => setArchived(true), confirm: t('studioWs.archiveConfirm') }]} />}
          </div>
        ) : undefined}
      />
      {showPool && <Pool designId={designId} detail={detail} meId={meId} refreshKey={poolRefreshKey} onChanged={reload} onClose={() => setShowPool(false)} />}
      {showPeople && <People designId={designId} detail={detail} meId={meId} onChanged={reload} onClose={() => setShowPeople(false)} />}
      {detail.support && (
        <p className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100" role="status">
          {supportBanner(detail.support)}
        </p>
      )}
      {notice && (
        <p className="mb-4 text-sm text-amber-300" role="alert">
          {notice.text} {notice.action === 'settings' && <Link href="/settings" className="underline">{t('studio.settings')}</Link>}
        </p>
      )}
      {banner && (
        <p className={`mb-4 rounded-md border px-4 py-3 text-sm ${banner.kind === 'ready' ? 'border-emerald-500/40 text-emerald-200' : banner.kind === 'failed' ? 'border-amber-500/40 text-amber-200' : 'border-blue-500/40 text-blue-200'}`} role="status">
          {banner.text}
        </p>
      )}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Conversation designId={designId} detail={detail} usage={usage} events={events} onChanged={reload}
          quote={quote} onFinalize={(categories) => setFinalizeWith((prev) => ({ categories, n: (prev?.n ?? 0) + 1 }))}
          promptAppend={promptAppend} vertexSelection={vertexSelection} onClearVertexSelection={clearVertexSelection} />
        <Preview designId={designId} detail={detail} category={category} onSelect={setCategory} onChanged={reload}
          step={step} onStep={setStep} emoteTarget={emoteTarget} worn={worn} viewOnly={!controls.act}
          onAnnotated={onAnnotated} vertexSelection={vertexSelection} onVertexSelection={onVertexSelection}
          finalizeStep={detail.design.kind === 'scene'
            ? <p className="p-4 text-sm text-gray-300">{detail.support
              ? t('studioWs.sceneFinalizeSupport')
              : t('studioWs.sceneFinalizeOwner')}</p>
            : <div className="p-4"><EmoteChecklist designId={designId} detail={detail} worn={worn} onOpen={openEmote} /></div>}>
          {controls.act && (
            <Finalize designId={designId} kind={d.kind} quote={quote} busy={detail.activeJob?.type === 'prompt'}
              detail={detail} onOpenEmote={openEmote} selected={selected} onSelected={setSelected} worn={worn}
              support={detail.support} onChanged={reload} openWith={finalizeWith} />
          )}
          {/* The wall toggle is the owner's alone, like the design menu */}
          <PaidRevisions designId={designId} pieces={detail.pieces} wall={controls.designMenu ? detail.wall : undefined}
            onChanged={reload} kind={detail.design.kind} support={!!detail.support} act={controls.act} />
          <PostFinalizeNextSteps
            kind={d.kind}
            sceneShape={d.sceneShape}
            designName={d.name}
            readyCount={paidSummary(detail.pieces).ready}
            support={!!detail.support}
          />
        </Preview>
      </div>
    </div>
  )
}
