'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { API_URL } from '@/lib/config'
import { signinPath } from '@/lib/landing-route'
import { useI18n } from '@/lib/i18n/context'
import { CheckIcon, CopyIcon } from '@/components/icons'
import { Badge } from '@/components/ui'

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

function formatCountdown(remainingSec: number): string {
  const neg = remainingSec < 0
  const abs = Math.abs(Math.floor(remainingSec))
  const m = Math.floor(abs / 60)
  const s = abs % 60
  return `${neg ? '-' : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Shareable Open Mic Sign-Up & Performer Backstage Page (`/open-mic/<sessionId>`, LIV-288).
 * - Publicly readable lineup, sign-up rules, and live on-stage act
 * - Signed-in users add themselves to the lineup and choose their own set length up to the organizer's max
 * - Performers receive their private RTMP ingest URL + stream key + soundcheck preview link, live server-synced
 *   countdown timer (with amber/red wrap-up warnings), and real-time stage cues/chat from sound & lighting crew.
 */
export default function OpenMicBackstageClient() {
  const { t, locale } = useI18n()
  const params = useParams()
  const { user, loading: authLoading } = useAuth()
  const api = useApi()

  const statusLabel = (s: string): string => {
    switch (s) {
      case 'scheduled': return t('openMic.status.scheduled')
      case 'soundcheck': return t('openMic.status.soundcheck')
      case 'live': return t('openMic.status.live')
      case 'ended': return t('openMic.status.ended')
      case 'queued': return t('openMic.status.queued')
      case 'waitlist': return t('openMic.status.waitlist')
      case 'on_deck': return t('openMic.status.on_deck')
      case 'completed': return t('openMic.status.completed')
      case 'skipped': return t('openMic.status.skipped')
      case 'done': return t('openMic.status.done')
      case 'cancelled': return t('openMic.status.cancelled')
      default: return s
    }
  }

  // Static export renders `/open-mic/_`, so read the real UUID from window.location.pathname
  const [sessionId, setSessionId] = useState<string>('')
  useEffect(() => {
    const segs = window.location.pathname.split('/').filter(Boolean)
    const fromPath = segs[1] && segs[1] !== '_' ? segs[1] : String(params.sessionId ?? '')
    setSessionId(fromPath)
  }, [params.sessionId])

  const [data, setData] = useState<any | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [clockOffsetMs, setClockOffsetMs] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())

  // Sign-up form
  const [stageName, setStageName] = useState('')
  const [setTitle, setSetTitle] = useState('')
  const [requestedMinutes, setRequestedMinutes] = useState(10)
  const [signingUp, setSigningUp] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmDrop, setConfirmDrop] = useState(false)

  // Backstage controls
  const [showKey, setShowKey] = useState(false)
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [sendingMsg, setSendingMsg] = useState(false)
  const [selfBusy, setSelfBusy] = useState<'start' | 'end' | null>(null)
  const [confirmEndSet, setConfirmEndSet] = useState(false)
  const [selfError, setSelfError] = useState<string | null>(null)

  const signedInAccount = Boolean(user && !user.trial)

  const load = useCallback(async () => {
    if (!sessionId || sessionId === '_') return
    try {
      const payload = signedInAccount
        ? await api.getOpenMicBackstage(sessionId)
        : await fetch(`${API_URL}/api/open-mic/sessions/${encodeURIComponent(sessionId)}/public`).then(async (r) => {
            if (!r.ok) throw new Error(t('openMic.notFound'))
            return r.json()
          })
      setData(payload)
      setError(null)
      if (payload.serverNow) setClockOffsetMs(Date.parse(payload.serverNow) - Date.now())
      if (payload.session?.defaultSetMinutes) {
        setRequestedMinutes((prev) =>
          Math.min(payload.session.maxSetMinutes, Math.max(payload.session.minSetMinutes, prev || payload.session.defaultSetMinutes)),
        )
      }
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('openMic.notFound'))
    }
  }, [api, sessionId, signedInAccount, t])

  useEffect(() => {
    if (authLoading || !sessionId || sessionId === '_') return
    void load()
    const poll = setInterval(() => void load(), 5000)
    return () => clearInterval(poll)
  }, [authLoading, load, sessionId])

  useEffect(() => {
    if (user?.displayName && !stageName) setStageName(user.displayName)
  }, [stageName, user?.displayName])

  useEffect(() => {
    const tmr = setInterval(() => setNowMs(Date.now()), 500)
    return () => clearInterval(tmr)
  }, [])

  const copyValue = (key: string, val: string) => {
    void navigator.clipboard?.writeText(val)
    setCopiedField(key)
    setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 2000)
  }

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!sessionId || signingUp) return
    setFormError(null)
    setSigningUp(true)
    try {
      await api.signUpOpenMic(sessionId, {
        stageName: stageName.trim(),
        setTitle: setTitle.trim() || undefined,
        requestedMinutes,
      })
      await load()
    } catch (err: any) {
      setFormError(err?.body?.message || err?.message || t('openMic.signUpError'))
    } finally {
      setSigningUp(false)
    }
  }

  const handleDropSlot = async () => {
    if (!sessionId) return
    setConfirmDrop(false)
    try {
      await api.cancelOpenMicSlot(sessionId)
      await load()
    } catch (err: any) {
      setFormError(err?.body?.message || err?.message || t('openMic.dropError'))
    }
  }

  const handleReply = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!sessionId || !replyText.trim() || sendingMsg) return
    setSendingMsg(true)
    try {
      await api.sendOpenMicMessage(sessionId, { kind: 'chat', body: replyText.trim() })
      setReplyText('')
      await load()
    } catch {
      // handled on next poll
    } finally {
      setSendingMsg(false)
    }
  }

  const handleSelfStart = async () => {
    if (!sessionId || selfBusy) return
    setSelfError(null)
    setSelfBusy('start')
    try {
      await api.startOwnOpenMicSlot(sessionId)
      await load()
    } catch (err: any) {
      setSelfError(err?.body?.message || err?.message || t('openMic.selfActionError'))
    } finally {
      setSelfBusy(null)
    }
  }

  const handleSelfEnd = async () => {
    if (!sessionId || selfBusy) return
    setSelfError(null)
    setConfirmEndSet(false)
    setSelfBusy('end')
    try {
      await api.endOwnOpenMicSlot(sessionId)
      await load()
    } catch (err: any) {
      setSelfError(err?.body?.message || err?.message || t('openMic.selfActionError'))
    } finally {
      setSelfBusy(null)
    }
  }

  if (error) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl items-center justify-center px-4 py-12">
        <div className="w-full rounded-xl border border-gray-800 bg-gray-900 p-6 text-center">
          <h1 className="text-lg font-semibold text-white">{t('openMic.title')}</h1>
          <p className="mt-2 text-sm text-gray-400">{error}</p>
          <Link href="/" className="mt-4 inline-block text-sm text-blue-400 hover:text-blue-300">{t('openMic.backToVirvi')}</Link>
        </div>
      </main>
    )
  }

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <p className="text-sm text-gray-400">{t('openMic.loading')}</p>
      </main>
    )
  }

  const { session, activeSlot, lineup, mySlot, messages = [] } = data
  const syncedNow = nowMs + clockOffsetMs
  const activeRemainingSec = activeSlot
    ? activeSlot.pausedRemainingSeconds !== null && activeSlot.pausedRemainingSeconds !== undefined
      ? activeSlot.pausedRemainingSeconds
      : activeSlot.liveEndsAt
        ? Math.ceil((Date.parse(activeSlot.liveEndsAt) - syncedNow) / 1000)
        : 0
    : null
  const isMeLive = Boolean(mySlot && activeSlot && mySlot.id === activeSlot.id)

  return (
    <main className="mx-auto min-h-screen max-w-3xl space-y-6 px-4 py-10">
      <header className="space-y-2 rounded-xl border border-gray-800 bg-gray-900 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-accent">{session.sceneName} · {t('openMic.title')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={session.controlMode === 'self_service' ? 'info' : 'neutral'}>
              {session.controlMode === 'self_service' ? t('openMic.modeSelfBadge') : t('openMic.modeHostBadge')}
            </Badge>
            <Badge tone={session.status === 'live' ? 'warning' : session.status === 'soundcheck' ? 'info' : 'neutral'}>
              {statusLabel(session.status)}
            </Badge>
          </div>
        </div>
        <h1 className="text-2xl font-bold text-white">{session.title}</h1>
        {session.description && <p className="text-sm text-gray-300">{session.description}</p>}
        <p className="text-xs text-gray-400">
          {t('openMic.headerMeta', {
            date: new Date(session.startsAt).toLocaleString(locale),
            tz: session.timezone,
            min: session.minSetMinutes,
            max: session.maxSetMinutes,
          })}
        </p>
      </header>

      {/* Live Performer Confidence Monitor / Countdown */}
      {activeSlot && activeRemainingSec !== null && (
        <section
          aria-live="polite"
          className={`rounded-xl border p-6 text-center ${
            activeRemainingSec <= 30
              ? 'border-red-500/70 bg-red-950/40'
              : activeRemainingSec <= 120
                ? 'border-amber-500/60 bg-amber-950/30'
                : 'border-emerald-500/50 bg-emerald-950/25'
          }`}
        >
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-300">
            {isMeLive ? t('openMic.youAreLive') : t('openMic.liveOnStage')}
          </p>
          <p className="mt-1 text-xl font-bold text-white">
            {activeSlot.stageName}
            {activeSlot.setTitle ? <span className="ml-2 text-base font-normal text-gray-300">— {activeSlot.setTitle}</span> : null}
          </p>
          <p className={`mt-3 font-mono text-6xl font-bold tracking-tight ${
            activeRemainingSec <= 30 ? 'text-red-300' : activeRemainingSec <= 120 ? 'text-amber-200' : 'text-white'
          }`}>
            {formatCountdown(activeRemainingSec)}
          </p>
          {activeSlot.pausedRemainingSeconds !== null && (
            <p className="mt-1 text-xs font-medium uppercase tracking-wider text-amber-300">{t('openMic.pausedByCrew')}</p>
          )}
          {activeRemainingSec < 0 && (
            <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-300">{t('openMic.overtime')}</p>
          )}
        </section>
      )}

      {/* Performer Backstage & Stream Test Panel */}
      {signedInAccount && mySlot ? (
        <section className="space-y-4 rounded-xl border border-accent/40 bg-gray-900 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">{t('openMic.backstageTitle', { name: mySlot.stageName })}</h2>
              <p className="text-xs text-gray-400">
                {t('openMic.backstageMeta', { pos: mySlot.position, minutes: mySlot.requestedMinutes })}
                <span className="font-medium text-white">{statusLabel(mySlot.status)}</span>
              </p>
            </div>
            <div className="flex items-center gap-2">
              {mySlot.soundcheckPassed && <Badge tone="success">{t('openMic.soundcheckPassed')}</Badge>}
              {['queued', 'waitlist', 'on_deck'].includes(mySlot.status) && (
                confirmDrop ? (
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={handleDropSlot} className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white">{t('openMic.confirmDrop')}</button>
                    <button type="button" onClick={() => setConfirmDrop(false)} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-300">{t('openMic.keepSlot')}</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmDrop(true)} className="rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-red-500 hover:text-red-300">
                    {t('openMic.dropSlot')}
                  </button>
                )
              )}
            </div>
          </div>

          {/* Self-service performer stage start / stop controls (LIV-305) */}
          {session.controlMode === 'self_service' && ['queued', 'on_deck', 'live'].includes(mySlot.status) && (
            <div className="space-y-2.5 rounded-lg border border-blue-500/30 bg-blue-950/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">{t('openMic.selfControlsTitle')}</p>
                  <p className="text-xs text-gray-300">
                    {mySlot.canSelfEnd
                      ? t('openMic.youAreLive')
                      : mySlot.canSelfStart
                        ? t('openMic.selfReadyHint')
                        : mySlot.selfStartBlockedReason === 'stage_occupied'
                          ? t('openMic.selfWaitOccupied')
                          : mySlot.selfStartBlockedReason === 'show_not_open'
                            ? t('openMic.selfWaitWindow')
                            : mySlot.selfStartBlockedReason === 'pending_approval'
                              ? t('openMic.selfWaitApproval')
                              : t('openMic.selfWaitTurn')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {mySlot.canSelfStart && (
                    <button
                      type="button"
                      disabled={selfBusy !== null}
                      onClick={() => void handleSelfStart()}
                      className="rounded-md bg-emerald-500 px-4 py-2 text-xs font-semibold text-gray-950 hover:bg-emerald-400 disabled:opacity-50"
                    >
                      {selfBusy === 'start' ? t('openMic.selfStarting') : t('openMic.selfStartBtn')}
                    </button>
                  )}
                  {mySlot.canSelfEnd && (
                    confirmEndSet ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={selfBusy !== null}
                          onClick={() => void handleSelfEnd()}
                          className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                        >
                          {selfBusy === 'end' ? t('openMic.selfEnding') : t('openMic.selfConfirmEnd')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmEndSet(false)}
                          className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                        >
                          {t('openMic.selfKeepPlaying')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={selfBusy !== null}
                        onClick={() => setConfirmEndSet(true)}
                        className="rounded-md bg-red-600/90 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                      >
                        {t('openMic.selfEndBtn')}
                      </button>
                    )
                  )}
                </div>
              </div>
              {selfError && <p role="alert" className="text-xs text-amber-300">{selfError}</p>}
            </div>
          )}

          {mySlot.streaming ? (
            <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-950/70 p-4 text-xs">
              <div className="flex items-center justify-between">
                <p className="font-semibold text-white">{t('openMic.privateKeyTitle')}</p>
                <Badge tone={mySlot.ingestStatus === 'offline' ? 'neutral' : 'success'}>
                  {t('openMic.ingestStatus', { status: mySlot.ingestStatus })}
                </Badge>
              </div>
              <p className="text-gray-400">
                {t('openMic.obsHint')}
              </p>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 rounded bg-gray-900 px-3 py-2">
                  <span className="truncate font-mono text-gray-200">{t('openMic.rtmpLabel')} {mySlot.streaming.rtmpServerUrl}</span>
                  <button type="button" onClick={() => copyValue('rtmp', mySlot.streaming.rtmpServerUrl)} className="inline-flex shrink-0 items-center gap-1 text-blue-400 hover:text-blue-300">
                    {copiedField === 'rtmp' ? <CheckIcon size={12} /> : <CopyIcon size={12} />} {t('openMic.copy')}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 rounded bg-gray-900 px-3 py-2">
                  <span className="truncate font-mono text-gray-200">
                    {t('openMic.keyLabel')} {showKey ? mySlot.streaming.streamKey : '••••••••••••••••••••••••'}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <button type="button" onClick={() => setShowKey((v) => !v)} className="text-gray-400 hover:text-white">
                      {showKey ? t('openMic.hide') : t('openMic.reveal')}
                    </button>
                    <button type="button" onClick={() => copyValue('key', mySlot.streaming.streamKey)} className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300">
                      {copiedField === 'key' ? <CheckIcon size={12} /> : <CopyIcon size={12} />} {t('openMic.copy')}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 rounded bg-gray-900 px-3 py-2">
                  <span className="truncate font-mono text-gray-300">{t('openMic.hlsLabel')} {mySlot.streaming.previewPlaylistUrl}</span>
                  <button type="button" onClick={() => copyValue('hls', mySlot.streaming.previewPlaylistUrl)} className="inline-flex shrink-0 items-center gap-1 text-blue-400 hover:text-blue-300">
                    {copiedField === 'hls' ? <CheckIcon size={12} /> : <CopyIcon size={12} />} {t('openMic.copy')}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-gray-800 bg-gray-950/60 p-3.5 text-xs text-gray-400">
              {t('openMic.pendingKeyHint')}
            </p>
          )}

          {/* Backstage Crew Cues & Chat */}
          <div className="space-y-2 border-t border-gray-800 pt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('openMic.commsTitle')}</h3>
            <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-gray-800 bg-gray-950/70 p-3 text-xs">
              {messages.length === 0 ? (
                <p className="text-gray-500">{t('openMic.commsEmpty')}</p>
              ) : (
                messages.map((m: any) => (
                  <div
                    key={m.id}
                    className={m.kind === 'cue' ? 'rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 font-medium text-amber-100' : 'text-gray-300'}
                  >
                    <span className="font-semibold text-white">{m.senderName}</span>{' '}
                    <span className="text-[10px] uppercase text-gray-500">[{m.senderRole}]</span>: {m.body}
                  </div>
                ))
              )}
            </div>
            <form onSubmit={handleReply} className="flex gap-2">
              <input
                type="text"
                aria-label={t('openMic.commsAria')}
                maxLength={500}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder={t('openMic.commsPlaceholder')}
                className={INPUT}
              />
              <button type="submit" disabled={sendingMsg || !replyText.trim()} className="shrink-0 rounded-md bg-gray-800 px-4 py-2 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40">
                {t('openMic.send')}
              </button>
            </form>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
          <h2 className="text-base font-semibold text-white">{t('openMic.signUpTitle')}</h2>
          {!session.signupOpen ? (
            <p className="mt-2 text-sm text-amber-300">{session.signupReason || t('openMic.signUpsClosed')}</p>
          ) : !signedInAccount ? (
            <div className="mt-3 space-y-3">
              <p className="text-sm text-gray-400">{t('openMic.signInHint')}</p>
              <Link
                href={signinPath(`/open-mic/${sessionId}`)}
                className="inline-block rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover"
              >
                {t('openMic.signInCta')}
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSignUp} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('openMic.stageNameLabel')}</span>
                  <input type="text" required maxLength={80} value={stageName} onChange={(e) => setStageName(e.target.value)} placeholder={t('openMic.stageNamePlaceholder')} className={INPUT} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('openMic.setLengthLabel', { min: session.minSetMinutes, max: session.maxSetMinutes })}</span>
                  <input
                    type="number"
                    min={session.minSetMinutes}
                    max={session.maxSetMinutes}
                    value={requestedMinutes}
                    onChange={(e) => setRequestedMinutes(Number(e.target.value))}
                    className={INPUT}
                  />
                </label>
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-xs text-gray-400">{t('openMic.setTitleLabel')}</span>
                  <input type="text" maxLength={120} value={setTitle} onChange={(e) => setSetTitle(e.target.value)} placeholder={t('openMic.setTitlePlaceholder')} className={INPUT} />
                </label>
              </div>
              {formError && <p role="alert" className="text-sm text-amber-300">{formError}</p>}
              <button type="submit" disabled={signingUp} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50">
                {signingUp ? t('openMic.joiningBtn') : t('openMic.joinBtn')}
              </button>
            </form>
          )}
        </section>
      )}

      {/* Public Lineup */}
      <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
        <h2 className="text-base font-semibold text-white">{t('openMic.lineupTitle', { count: lineup.length })}</h2>
        {lineup.length === 0 ? (
          <p className="mt-2 text-sm text-gray-400">{t('openMic.lineupEmpty')}</p>
        ) : (
          <ol className="mt-3 divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
            {lineup.map((slot: any, idx: number) => (
              <li key={slot.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                <div>
                  <span className="mr-2 font-mono text-xs text-gray-500">#{idx + 1}</span>
                  <span className="font-medium text-white">{slot.stageName}</span>
                  {slot.setTitle && <span className="ml-2 text-xs text-gray-400">“{slot.setTitle}”</span>}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500">{slot.requestedMinutes} min</span>
                  <Badge tone={slot.status === 'live' ? 'warning' : slot.status === 'on_deck' ? 'info' : 'neutral'}>
                    {statusLabel(slot.status)}
                  </Badge>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  )
}
