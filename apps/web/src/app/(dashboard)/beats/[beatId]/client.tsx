'use client'
// One BEAT's page (LIV-11): status, window, place, counts against the cap, attendees and the host's actions. Reached as
// /beats?id=<id> (the static export has one page for every id), which is where Stripe sends the host back.
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useSearchParams } from 'next/navigation'
import { BEAT_RETIRED_NOTE, BEAT_SUPPLY_CAP_MAX } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import {
  ACTION_LABELS, ART_FAILED, ART_PENDING, CLAIM_STATUS_LABELS, COUNT_LABELS, COUNTS_NOTE, PAYMENT_POLL_MS, PAYMENT_SLOW_MS, STATUS_HELP,
  beatActions, beatsPayable, beatCounts, beatEditBody, beatFieldError, beatLocked, beatToInput, beatWindow, arcDownloadError, cancelledNote, claimRemovedNote, claimUntil, confirmBeatAction,
  formatWhen, locationLine, paymentNote, pollPayment, reviewSummary, topupKey,
  type BeatAction, type BeatAvailability, type BeatClaimant, type BeatIndependentReconcileResult, type BeatInput, type FieldError, type PublicBeat,
} from '@/lib/beats'
import { ConfirmDialog, PageHeader, Skeleton } from '@/components/ui'
import { MediaPicker } from '@/components/MediaPicker'
import { BeatBadges, BeatsGate, FrozenNote } from '@/components/beats/BeatBits'
import { BeatForm } from '@/components/beats/BeatForm'
import { BeatReview } from '@/components/beats/BeatReview'
import { Claimants } from '@/components/beats/Claimants'
import { saveBlob } from '../../studio/[designId]/PaidRevisions'
import { ARC_PRINT_COPY, ARC_STYLES, arcAvailable, type ArcStyle } from '@/lib/venue-pin'
import { claimAllowed } from '@virvixr/shared'
import { allowedClaimsLabel, trackingGapsNotice } from '@/lib/beats'
import { safeHttpUrl } from '@/lib/safe-url'

const SLOW_POLL_MS = 30_000
const ALERT = 'rounded-md border border-red-700 bg-red-900/50 px-4 py-2 text-sm text-red-300'
const BTN = 'rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700 disabled:opacity-50'

export default function BeatDetailPage() {
  return <Suspense fallback={<Skeleton />}><BeatsGate>{(a) => <BeatDetail availability={a} />}</BeatsGate></Suspense>
}

type Mode = { kind: 'view' } | { kind: 'edit' } | { kind: 'image' } | { kind: 'pay' } | { kind: 'raise'; cap: number | null }

function readTopup(beatId: string): number | null {
  try {
    const v = Number(sessionStorage.getItem(topupKey(beatId)))
    return Number.isInteger(v) && v > 0 ? v : null
  } catch { return null }
}

function BeatDetail({ availability }: { availability: BeatAvailability }) {
  const { t } = useI18n()
  const params = useParams()
  const searchParams = useSearchParams()
  const beatId = (searchParams.get('id') || params.beatId) as string
  const { token } = useAuth()
  const api = useApi()
  const apiRef = useRef(api)
  apiRef.current = api
  const titleRef = useRef<HTMLSpanElement>(null)
  const [beat, setBeat] = useState<PublicBeat | null>(null)
  const [claimants, setClaimants] = useState<BeatClaimant[]>([])
  const [claimantsError, setClaimantsError] = useState(false)
  const [sceneNames, setSceneNames] = useState<Record<string, string>>({})
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<{ message: string; reload: boolean } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [formError, setFormError] = useState<FieldError | null>(null)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>({ kind: 'view' })
  // Back from Stripe: the payment param, when it came, and the cap a raise waits for
  const [payment, setPayment] = useState<{ param: string; startedAt: number; waitCap: number | null } | null>(null)

  useEffect(() => {
    const param = searchParams.get('payment')
    if (param && beatId) setPayment({ param, startedAt: Date.now(), waitCap: readTopup(beatId) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatId])

  const loadClaimants = useCallback(async () => {
    if (!beatId) return
    try {
      setClaimants(await apiRef.current.getBeatClaimants(beatId))
      setClaimantsError(false)
    } catch { setClaimantsError(true) }
  }, [beatId])

  const load = useCallback(async () => {
    if (!beatId) return
    try {
      setBeat(await apiRef.current.getBeat(beatId))
    } catch (err) {
      if ((err as { status?: number }).status === 404) setMissing(true)
      else setError({ message: beatFieldError(err).message, reload: false })
      return
    }
    await loadClaimants()
  }, [beatId, loadClaimants])

  useEffect(() => { if (token) load() }, [token, load])
  // The scenes' names, for the Scenes line (a scene the host can't open shows as "A scene")
  useEffect(() => {
    if (!token) return
    apiRef.current.getScenes().then((r) => setSceneNames(Object.fromEntries((r.scenes ?? []).map((s: any) => [s.id, s.name])))).catch(() => {})
  }, [token])

  // The webhook may land after the redirect: poll until the BEAT shows paid (or the raised cap), then drop the param.
  // A failed read doesn't end the polling (pollPayment skips it and waits again).
  const note = beat && payment ? paymentNote(payment.param, beat, payment.waitCap, payment.startedAt, new Date()) : null
  const waiting = !!note && !note.settled
  useEffect(() => {
    if (!payment || !beat || waiting) return
    const url = new URL(window.location.href)
    url.searchParams.delete('payment')
    window.history.replaceState(window.history.state, '', url.pathname + url.search)
    try { sessionStorage.removeItem(topupKey(beat.id)) } catch {}
  }, [waiting, beat, payment])
  useEffect(() => {
    if (!payment || !waiting) return
    let stopped = false
    pollPayment({
      load: () => apiRef.current.getBeat(beatId),
      onBeat: (b) => setBeat(b),
      settled: (b) => { const n = paymentNote(payment.param, b, payment.waitCap, payment.startedAt, new Date()); return !n || n.settled },
      delayMs: () => (Date.now() - payment.startedAt > PAYMENT_SLOW_MS ? SLOW_POLL_MS : PAYMENT_POLL_MS),
      stopped: () => stopped,
    })
    return () => { stopped = true }
  }, [waiting, payment, beatId])

  // Focus follows the mode (plain-ux I13): the edit form's heading when it opens, the BEAT's title when back on the page
  const editHeading = useRef<HTMLHeadingElement>(null)
  const firstMode = useRef(true)
  useEffect(() => {
    if (firstMode.current) { firstMode.current = false; return }
    if (mode.kind === 'edit') editHeading.current?.focus()
    else if (mode.kind === 'view') titleRef.current?.focus()
  }, [mode.kind])

  if (missing) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-gray-400">{t('beats.notFound')}</p>
        <Link href="/beats" className="text-sm text-blue-300 underline underline-offset-2">{t('beats.backToBeats')}</Link>
      </div>
    )
  }
  if (!beat) return error ? <div role="alert" className={ALERT}>{error.message}</div> : <Skeleton />

  const fail = (err: unknown) => {
    const e = beatFieldError(err)
    setError({ message: e.message, reload: (err as { body?: { error?: string } })?.body?.error === 'conflict' })
  }

  const [pendingAction, setPendingAction] = useState<{ action: BeatAction; question: string } | null>(null)

  const executeBeatAction = async (a: BeatAction) => {
    setPendingAction(null)
    setBusy(true); setError(null)
    try {
      if (a === 'cancel') {
        const wasPaid = beat.status === 'paid'
        setBeat(await api.cancelBeat(beat.id))
        setNotice(cancelledNote(beat, wasPaid))
      } else if (a === 'send') {
        const n = beat.heldClaims
        setBeat(await api.releaseBeatMints(beat.id))
        setNotice(n === 1 ? t('beats.onTheWayOne') : t('beats.onTheWayMany', { count: n }))
        await loadClaimants()
      } else {
        setBeat(await api.endBeatEarly(beat.id))
      }
    } catch (err) { fail(err) }
    setBusy(false)
  }

  const act = (a: BeatAction) => {
    setNotice(null)
    if (a === 'edit') { setFormError(null); setMode({ kind: 'edit' }); return }
    if (a === 'change_image') { setMode({ kind: 'image' }); return }
    if (a === 'pay') { setMode({ kind: 'pay' }); return }
    if (a === 'raise_cap') { setMode({ kind: 'raise', cap: null }); return }
    const question = confirmBeatAction(a, beat)
    if (question) { setPendingAction({ action: a, question }); return }
    void executeBeatAction(a)
  }

  const remove = async (c: BeatClaimant) => {
    setBusy(true); setError(null); setNotice(null)
    try {
      await api.removeBeatClaim(beat.id, c.id)
      setNotice(claimRemovedNote(c))
      await load()
    } catch (err) { fail(err) }
    setBusy(false)
  }

  const saveEdit = async (f: BeatInput) => {
    setBusy(true); setFormError(null)
    try {
      setBeat(await api.updateBeat(beat.id, beatEditBody(f, beat.status)))
      setMode({ kind: 'view' })
    } catch (err) { setFormError(beatFieldError(err)) }
    setBusy(false)
  }

  const counts = beatCounts(beat)
  const actions = beatActions(beat, new Date(), { payable: beatsPayable(availability) })
  const back = () => { setMode({ kind: 'view' }); load() }
  const after = beat.status === 'live' || beat.status === 'ended'

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader crumbs={[t('library.crumbWorkspace'), { label: t('rewards.title'), href: '/rewards' }, { label: t('rewards.tabBeats'), href: '/rewards?tab=beats' }, beat.name]} title={<span ref={titleRef} tabIndex={-1} className="outline-none">{beat.name}</span>}
        subtitle={<BeatBadges status={beat.status} test={beat.test} />}
        actions={mode.kind === 'view' && actions.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {actions.map((a) => (
              <button key={a} type="button" disabled={busy} onClick={() => act(a)}
                className={`rounded-md px-3 py-1.5 text-sm disabled:opacity-50 ${a === 'pay' || a === 'send' ? 'bg-blue-600 text-white hover:bg-blue-500' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
                {ACTION_LABELS[a]}
              </button>
            ))}
          </div>
        ) : undefined} />

      <p className="-mt-3 text-sm text-gray-400">{STATUS_HELP[beat.status]}</p>
      {(beat.status === 'paid' || beat.status === 'live') && mode.kind === 'view' && (claimAllowed(beat.allowedClaims, 'scan') || claimAllowed(beat.allowedClaims, 'code')) && (
        <p className="text-sm text-gray-300">
          {t('beats.atInPersonEvent')}{' '}
          {claimAllowed(beat.allowedClaims, 'scan') && <><Link href={`/beats/scan/?beat=${encodeURIComponent(beat.id)}`} className="text-blue-300 underline underline-offset-2">{t('beats.scanDoorLink')}</Link>{' '}{t('beats.scanDoorParen')}{claimAllowed(beat.allowedClaims, 'code') ? t('beats.orConnector') : '.'}</>}
          {claimAllowed(beat.allowedClaims, 'code') && <><Link href={`/beats/code/?beat=${encodeURIComponent(beat.id)}`} className="text-blue-300 underline underline-offset-2">{t('beats.showClaimCodeLink')}</Link>{' '}{t('beats.showClaimCodeParen')}</>}
        </p>
      )}
      {note && <div role="status" className="rounded-md border border-gray-700 bg-gray-900 px-4 py-2 text-sm text-gray-200">{note.text}</div>}
      {notice && <div role="status" className="rounded-md border border-gray-700 bg-gray-900 px-4 py-2 text-sm text-gray-200">{notice}</div>}
      {error && (
        <div role="alert" className={`${ALERT} flex flex-wrap items-center gap-3`}>
          <span>{error.message}</span>
          {error.reload && <button type="button" className={BTN} onClick={() => window.location.reload()}>{t('beats.reload')}</button>}
        </div>
      )}
      {beat.artStatus === 'failed' && beat.status !== 'draft' && beat.status !== 'cancelled' && <p role="alert" className={ALERT}>{ART_FAILED}</p>}
      {beat.artStatus === 'pending' && after && <p role="status" className="text-sm text-gray-400">{ART_PENDING}</p>}
      {beat.retired && <p role="note" className="rounded-md border border-gray-700 bg-gray-950 px-4 py-2 text-sm text-gray-300">{BEAT_RETIRED_NOTE}</p>}
      <FrozenNote locked={beatLocked(beat)} />
      <ConfirmDialog
        open={!!pendingAction}
        title={t('beats.confirmActionTitle')}
        message={pendingAction?.question ?? ''}
        confirmLabel={pendingAction ? ACTION_LABELS[pendingAction.action] : t('beats.confirmFallback')}
        danger={pendingAction?.action === 'cancel' || pendingAction?.action === 'end_early'}
        busy={busy}
        onClose={() => setPendingAction(null)}
        onConfirm={() => { if (pendingAction) void executeBeatAction(pendingAction.action) }}
      />

      {mode.kind === 'edit' && (
        <>
          <h2 ref={editHeading} tabIndex={-1} className="text-sm font-medium text-gray-300 outline-none">{t('beats.editBeatTitle')}</h2>
          <BeatForm initial={beatToInput(beat)} editing={beat} error={formError} busy={busy} submitLabel={t('beats.saveChanges')} busyLabel={t('rewards.savingEllipsis')} onSubmit={saveEdit} onCancel={back} />
        </>
      )}
      {mode.kind === 'image' && <ChangeImage beat={beat} onSaved={(b) => { setBeat(b); setMode({ kind: 'view' }) }} onBack={back} />}
      {mode.kind === 'pay' && <BeatReview beatId={beat.id} test={beat.test || availability.test} summary={reviewSummary(beat)} onPaid={back} onBack={back} />}
      {mode.kind === 'raise' && (mode.cap === null
        ? <RaiseCap current={beat.supplyCap} onQuote={(cap) => setMode({ kind: 'raise', cap })} onBack={back} />
        : <BeatReview beatId={beat.id} test={beat.test || availability.test} raiseTo={mode.cap} onPaid={back} onBack={() => setMode({ kind: 'raise', cap: null })} />)}

      {mode.kind === 'view' && (
        <>
          <section className="grid gap-6 rounded-lg border border-gray-800 bg-gray-900 p-6 md:grid-cols-[8rem_1fr]">
            {beat.imageUrl ? <img src={beat.imageUrl} alt={t('beats.artworkAlt', { name: beat.name })} className="h-32 w-32 rounded-md border border-gray-800 object-cover" /> : <div className="h-32 w-32 rounded-md border border-dashed border-gray-700" />}
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              {beat.description && <><dt className="text-gray-400">{t('beats.fieldDescription')}</dt><dd className="whitespace-pre-wrap text-gray-200">{beat.description}</dd></>}
              <dt className="text-gray-400">{t('beats.fieldWhen')}</dt><dd className="text-gray-200">{beatWindow(beat)}</dd>
              {beat.scheduledEndsAt && <><dt className="text-gray-400">{t('beats.fieldScheduledEnd')}</dt><dd className="text-gray-200">{t('beats.endedEarlyParen', { when: formatWhen(beat.scheduledEndsAt, true) })}</dd></>}
              {beat.status !== 'draft' && beat.status !== 'cancelled' && (
                <><dt className="text-gray-400">{t('beats.fieldClaiming')}</dt><dd className="text-gray-200">{t('beats.claimUntilLine', { when: formatWhen(claimUntil(beat), true) })}</dd></>
              )}
              <dt className="text-gray-400">{t('beats.fieldMinTime')}</dt><dd className="text-gray-200">{t('beats.minSuffix', { minutes: Math.round(beat.minPresentSeconds / 60) })}</dd>
              <dt className="text-gray-400">{t('beats.fieldWhere')}</dt>
              <dd className="text-gray-200">
                {locationLine(beat.location)}
                {(() => {
                  const eventHref = safeHttpUrl(beat.location.url)
                  return eventHref ? <> · <a href={eventHref} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline underline-offset-2">{t('beats.eventLink')}</a></> : null
                })()}
                {(() => {
                  const mapHref = safeHttpUrl(beat.location.mapUrl)
                  return mapHref ? <> · <a href={mapHref} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline underline-offset-2">{t('beats.mapLink')}</a></> : null
                })()}
              </dd>
              <dt className="text-gray-400">{t('beats.fieldScenes')}</dt>
              <dd className="flex flex-wrap gap-x-3 text-gray-200">
                {beat.sceneIds.map((id) => <Link key={id} href={`/scenes?id=${encodeURIComponent(id)}`} className="text-blue-300 underline underline-offset-2">{sceneNames[id] ?? t('beats.aScene')}</Link>)}
              </dd>
              <dt className="text-gray-400">{t('beats.fieldTradeable')}</dt><dd className="text-gray-200">{beat.tradeable ? t('beats.yes') : t('beats.no')}</dd>
              <dt className="text-gray-400">{t('beats.fieldWalletRequired')}</dt><dd className="text-gray-200">{beat.walletRequired ? t('beats.yes') : t('beats.no')}</dd>
              <dt className="text-gray-400">{t('beats.fieldWhereClaimed')}</dt><dd className="text-gray-200">{allowedClaimsLabel(beat.allowedClaims)}</dd>
              <dt className="text-gray-400">{t('beats.fieldCheckClaims')}</dt><dd className="text-gray-200">{beat.holdMints ? t('beats.yes') : t('beats.no')}</dd>
              <dt className="text-gray-400">{t('beats.fieldAutoClaim')}</dt><dd className="text-gray-200">{beat.autoClaim ? t('beats.yes') : t('beats.no')}</dd>
              {beat.customContract && (
                <>
                  <dt className="text-gray-400">{t('beats.fieldTokenContract')}</dt>
                  <dd className="flex flex-wrap items-center gap-2 text-gray-200">
                    {(() => {
                      const explorerHref = safeHttpUrl(beat.customContract.explorerUrl)
                      return explorerHref ? (
                        <a
                          href={explorerHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-blue-300 underline underline-offset-2 hover:text-white"
                        >
                          {beat.customContract.name} ({beat.customContract.symbol || beat.customContract.standard.toUpperCase()}) ↗
                        </a>
                      ) : (
                        <span className="font-medium text-gray-200">
                          {beat.customContract.name} ({beat.customContract.symbol || beat.customContract.standard.toUpperCase()})
                        </span>
                      )
                    })()}
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 font-mono text-[10px] uppercase">
                      {beat.customContract.standard} · {beat.customContract.chain}
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px]">
                      {beat.customContract.distributionMode === 'vault_transfer' ? t('beats.distVaultTransfer') : t('beats.distDelegatedMint')}
                    </span>
                    {beat.externalTokenId && (
                      <span className="font-mono text-xs text-gray-400">{t('beats.tokenNumber', { id: beat.externalTokenId })}</span>
                    )}
                    {!beat.customContract.delegationVerified && (
                      <Link
                        href="/rewards?tab=beats&beatsView=contracts"
                        className="rounded-full border border-amber-700 bg-amber-950/60 px-2 py-0.5 text-[10px] font-medium text-amber-200 underline"
                      >
                        {t('beats.pendingPermVerify')}
                      </Link>
                    )}
                  </dd>
                </>
              )}
            </dl>
          </section>

          {beat.mintsHeldUntil && (
            <p role="status" className="rounded-md border border-blue-800 bg-blue-950/40 px-4 py-2 text-sm text-blue-100">
              {beat.heldClaims === 0 ? t('beats.heldNone') : beat.heldClaims === 1 ? t('beats.heldOne') : t('beats.heldMany', { count: beat.heldClaims })}
              {' '}{t('beats.heldTail', { when: formatWhen(beat.mintsHeldUntil, true) })}
            </p>
          )}

          <section aria-label={t('beats.countsAria')} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {([['claimed', counts.claimed], ['minting', counts.minting], ['minted', counts.minted], ['failed', counts.failed], ['cap', counts.cap]] as const).map(([k, n]) => (
              <div key={k} className="rounded-lg border border-gray-800 bg-gray-900 px-4 py-3">
                <div className="font-mono text-xs uppercase tracking-wider text-gray-400">{COUNT_LABELS[k]}</div>
                <div className="mt-1 text-2xl font-semibold text-white">{n}</div>
              </div>
            ))}
          </section>
          <p className="-mt-3 text-xs text-gray-400">{t('beats.usedOfCap', { used: counts.used, cap: counts.cap })} {COUNTS_NOTE}</p>
          {(beat.waitingCount > 0 || beat.location.type === 'in_person') && (
            <div className="rounded-lg border border-gray-800 bg-gray-900 px-4 py-3 sm:w-max sm:min-w-[12rem]">
              <div className="font-mono text-xs uppercase tracking-wider text-gray-400">{CLAIM_STATUS_LABELS.waiting}</div>
              <div className="mt-1 text-2xl font-semibold text-white">{beat.waitingCount}</div>
            </div>
          )}

          {arcAvailable(beat) && <ArcDownload beatId={beat.id} venue={beat.location.venue ?? t('beats.theVenue')} />}

          {(() => {
            // LIV-252: when no Virvi server was watching attendance; never left out, so tracking isn't claimed complete
            const n = trackingGapsNotice(beat.trackingGaps)
            return n && (
              <div role="status" className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-4 py-3 text-sm text-amber-100">
                <p className="font-medium">{n.title}</p>
                <ul className="mt-1 list-disc pl-5 text-amber-200/90">{n.lines.map((l) => <li key={l}>{l}</li>)}</ul>
                <p className="mt-2 text-amber-200/80">
                  {t('beats.trackingGapBody')}{' '}
                  <a href="/docs/dashboard/beats/#if-virvi-goes-down-during-your-event" target="_blank" rel="noopener" className="underline underline-offset-2">{t('beats.whatThisMeans')}</a>
                </p>
              </div>
            )
          })()}

          {beat.customContract && beat.status !== 'draft' && beat.status !== 'cancelled' && (
            <IndependentReconcile beatId={beat.id} onReconciled={load} />
          )}

          <Claimants claimants={claimants} beat={beat} error={claimantsError} busy={busy} onRetry={loadClaimants} onRemove={remove} />
        </>
      )}
    </div>
  )
}

/** The in-person BEAT's printable ARC: the PDF in the chosen colours. */
function ArcDownload({ beatId, venue }: { beatId: string; venue: string }) {
  const { t } = useI18n()
  const api = useApi()
  const [style, setStyle] = useState<ArcStyle>('normal')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const download = async () => {
    setBusy(true); setError(null)
    try {
      const { blob, filename } = await api.downloadBeatArc(beatId, style)
      saveBlob(blob, filename)
    } catch (err) { setError(arcDownloadError(err)) }
    setBusy(false)
  }
  return (
    <section aria-labelledby="beat-arc-heading" className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <h2 id="beat-arc-heading" className="text-sm font-medium text-gray-300">{t('beats.eventArcHeading')}</h2>
      <p className="text-sm text-gray-400">{ARC_PRINT_COPY(venue)}</p>
      {error && <p role="alert" className={ALERT}>{error}</p>}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="beat-arc-style" className="block text-xs text-gray-400">{t('beats.styleLabel')}</label>
          <select id="beat-arc-style" value={style} onChange={(e) => setStyle(e.target.value as ArcStyle)}
            className="mt-1 rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400">
            {ARC_STYLES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <button type="button" disabled={busy} onClick={download} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">
          {busy ? t('beats.preparing') : t('beats.downloadArc')}
        </button>
      </div>
    </section>
  )
}

/** After the start, while the art couldn't be made: pick another image (the only change allowed then). */
function ChangeImage({ beat, onSaved, onBack }: { beat: PublicBeat; onSaved: (b: PublicBeat) => void; onBack: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const heading = useRef<HTMLHeadingElement>(null)
  const [picked, setPicked] = useState<{ id: string; url: string } | null>(null)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { heading.current?.focus() }, [])
  const save = async () => {
    if (!picked) return
    setBusy(true); setError(null)
    try { onSaved(await api.updateBeat(beat.id, { imageMediaId: picked.id })) } catch (err) { setError(beatFieldError(err).message) }
    setBusy(false)
  }
  return (
    <section className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <h2 ref={heading} tabIndex={-1} className="text-sm font-medium text-gray-300 outline-none">{t('beats.changeImageHeading')}</h2>
      <p className="text-sm text-gray-400">{t('beats.changeImageHint')}</p>
      {error && <p role="alert" className={ALERT}>{error}</p>}
      {picked && <img src={picked.url} alt={t('beats.selectedArtworkAlt')} className="h-24 w-24 rounded-md border border-gray-800 object-cover" />}
      <div className="flex gap-2">
        <button type="button" className={BTN} onClick={() => setPicking(true)}>{picked ? t('beats.pickAnother') : t('beats.pickImage')}</button>
        <button type="button" disabled={!picked || busy} onClick={save} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">{busy ? t('rewards.savingEllipsis') : t('beats.saveImage')}</button>
        <button type="button" className={BTN} onClick={onBack}>{t('beats.back')}</button>
      </div>
      {picking && <MediaPicker api={api} accept="image/png,image/jpeg,image/webp" onClose={() => setPicking(false)} onSelect={(url, asset) => { setPicked({ id: asset.id, url }); setPicking(false) }} />}
    </section>
  )
}

function IndependentReconcile({ beatId, onReconciled }: { beatId: string; onReconciled: () => Promise<void> }) {
  const { t } = useI18n()
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [txInput, setTxInput] = useState('')
  const [receiptJson, setReceiptJson] = useState<Record<string, unknown> | null>(null)
  const [receiptFileName, setReceiptFileName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BeatIndependentReconcileResult | null>(null)

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setError(null)
    try {
      const parsed = JSON.parse(await file.text())
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError(t('beats.reconcileBadJson'))
        return
      }
      setReceiptJson(parsed as Record<string, unknown>)
      setReceiptFileName(file.name)
    } catch {
      setError(t('beats.reconcileReadErr'))
    }
  }

  const submit = async (checkOnChainOnly: boolean) => {
    setBusy(true); setError(null); setResult(null)
    try {
      const txHashes = checkOnChainOnly
        ? []
        : txInput.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
      const res = await api.reconcileIndependentBeatMints(beatId, {
        ...(txHashes.length ? { txHashes } : {}),
        ...(!checkOnChainOnly && receiptJson ? { receipt: receiptJson } : {}),
        checkOnChain: true,
      })
      setResult(res)
      await onReconciled()
    } catch (err) {
      setError(beatFieldError(err).message)
    }
    setBusy(false)
  }

  return (
    <section aria-labelledby="beat-reconcile-heading" className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="beat-reconcile-heading" className="text-sm font-medium text-gray-300">{t('beats.reconcileTitle')}</h2>
          <p className="text-xs text-gray-400">
            {t('beats.reconcileDesc')}
          </p>
        </div>
        <button type="button" className={BTN} onClick={() => setOpen((v) => !v)}>
          {open ? t('beats.hide') : t('beats.reconcileMintsBtn')}
        </button>
      </div>
      {open && (
        <div className="space-y-4 border-t border-gray-800 pt-4">
          {error && <p role="alert" className={ALERT}>{error}</p>}
          {result && (
            <div role="status" className="rounded-md border border-green-800/70 bg-green-950/40 px-4 py-2 text-sm text-green-100">
              {result.reconciled === 1
                ? t('beats.reconcileResultOne', { alreadyMinted: result.alreadyMinted, stillPending: result.stillPending })
                : t('beats.reconcileResultMany', { reconciled: result.reconciled, alreadyMinted: result.alreadyMinted, stillPending: result.stillPending })}
              {result.unmatchedTxHashes.length > 0 && (
                <span className="block text-xs text-amber-200">
                  {result.unmatchedTxHashes.length === 1
                    ? t('beats.reconcileUnmatchedOne')
                    : t('beats.reconcileUnmatchedMany', { count: result.unmatchedTxHashes.length })}
                </span>
              )}
            </div>
          )}
          <div>
            <label htmlFor="beat-reconcile-file" className="block text-xs text-gray-400">{t('beats.reconcileFileLabel')}</label>
            <input id="beat-reconcile-file" type="file" accept="application/json,.json" onChange={onFile}
              className="mt-1 block text-xs text-gray-300 file:mr-3 file:rounded-md file:border-0 file:bg-gray-800 file:px-3 file:py-1.5 file:text-xs file:text-gray-200 hover:file:bg-gray-700" />
            {receiptFileName && <p className="mt-1 text-xs text-gray-400">{t('beats.reconcileLoaded', { name: receiptFileName })}</p>}
          </div>
          <div>
            <label htmlFor="beat-reconcile-txs" className="block text-xs text-gray-400">{t('beats.reconcileTxsLabel')}</label>
            <textarea id="beat-reconcile-txs" rows={2} value={txInput} onChange={(e) => setTxInput(e.target.value)}
              placeholder="0x..."
              className="mt-1 block w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-blue-400" />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => submit(false)}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">
              {busy ? t('beats.checkingChain') : t('beats.verifyReconcile')}
            </button>
            <button type="button" disabled={busy} onClick={() => submit(true)} className={BTN}>
              {t('beats.scanContractOnly')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function RaiseCap({ current, onQuote, onBack }: { current: number; onQuote: (cap: number) => void; onBack: () => void }) {
  const { t } = useI18n()
  const [text, setText] = useState(String(current + 1))
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  const cap = Number(text)
  const ok = text !== '' && Number.isInteger(cap) && cap > current && cap <= BEAT_SUPPLY_CAP_MAX
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ok) onQuote(cap) }} className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <h2 ref={heading} tabIndex={-1} className="text-sm font-medium text-gray-300 outline-none">{t('beats.raiseCapTitle')}</h2>
      <label htmlFor="beat-raise-cap" className="block text-xs text-gray-400">{t('beats.newCapLabel', { current })}</label>
      <input id="beat-raise-cap" type="number" min={current + 1} max={BEAT_SUPPLY_CAP_MAX} value={text} onChange={(e) => setText(e.target.value)}
        aria-invalid={!ok} aria-describedby={!ok ? 'beat-raise-cap-error' : undefined}
        className="block w-32 rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400" />
      {!ok && <p id="beat-raise-cap-error" className="text-xs text-red-400">{t('beats.pickCapRange', { min: current + 1, max: BEAT_SUPPLY_CAP_MAX })}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={!ok} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">{t('beats.reviewBtn')}</button>
        <button type="button" onClick={onBack} className={BTN}>{t('beats.back')}</button>
      </div>
    </form>
  )
}
