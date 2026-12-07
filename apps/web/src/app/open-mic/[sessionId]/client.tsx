'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { API_URL } from '@/lib/config'
import { signinPath } from '@/lib/landing-route'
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
  const params = useParams()
  const { user, loading: authLoading } = useAuth()
  const api = useApi()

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

  const signedInAccount = Boolean(user && !user.trial)

  const load = useCallback(async () => {
    if (!sessionId || sessionId === '_') return
    try {
      const payload = signedInAccount
        ? await api.getOpenMicBackstage(sessionId)
        : await fetch(`${API_URL}/api/open-mic/sessions/${encodeURIComponent(sessionId)}/public`).then(async (r) => {
            if (!r.ok) throw new Error('Open Mic session not found.')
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
      setError(err?.body?.message || err?.message || 'Open Mic session not found.')
    }
  }, [api, sessionId, signedInAccount])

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
    const t = setInterval(() => setNowMs(Date.now()), 500)
    return () => clearInterval(t)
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
      setFormError(err?.body?.message || err?.message || "Couldn't sign up right now.")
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
      setFormError(err?.body?.message || err?.message || "Couldn't cancel your slot.")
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

  if (error) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl items-center justify-center px-4 py-12">
        <div className="w-full rounded-xl border border-gray-800 bg-gray-900 p-6 text-center">
          <h1 className="text-lg font-semibold text-white">Open Mic</h1>
          <p className="mt-2 text-sm text-gray-400">{error}</p>
          <Link href="/" className="mt-4 inline-block text-sm text-blue-400 hover:text-blue-300">Back to Virvi</Link>
        </div>
      </main>
    )
  }

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <p className="text-sm text-gray-400">Loading Open Mic…</p>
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
          <p className="text-xs font-semibold uppercase tracking-wider text-accent">{session.sceneName} · Open Mic</p>
          <Badge tone={session.status === 'live' ? 'warning' : session.status === 'soundcheck' ? 'info' : 'neutral'}>
            {session.status}
          </Badge>
        </div>
        <h1 className="text-2xl font-bold text-white">{session.title}</h1>
        {session.description && <p className="text-sm text-gray-300">{session.description}</p>}
        <p className="text-xs text-gray-400">
          {new Date(session.startsAt).toLocaleString()} ({session.timezone}) · Sets: {session.minSetMinutes}–{session.maxSetMinutes} min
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
            {isMeLive ? "YOU'RE LIVE ON STAGE" : 'LIVE ON STAGE NOW'}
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
            <p className="mt-1 text-xs font-medium uppercase tracking-wider text-amber-300">Timer paused by crew</p>
          )}
          {activeRemainingSec < 0 && (
            <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-300">Overtime — please wrap up</p>
          )}
        </section>
      )}

      {/* Performer Backstage & Stream Test Panel */}
      {signedInAccount && mySlot ? (
        <section className="space-y-4 rounded-xl border border-accent/40 bg-gray-900 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">Your Backstage Pass — {mySlot.stageName}</h2>
              <p className="text-xs text-gray-400">
                Position #{mySlot.position} · Requested set: {mySlot.requestedMinutes} min · Status: <span className="font-medium text-white">{mySlot.status}</span>
              </p>
            </div>
            <div className="flex items-center gap-2">
              {mySlot.soundcheckPassed && <Badge tone="success">Soundcheck Passed ✓</Badge>}
              {['queued', 'waitlist', 'on_deck'].includes(mySlot.status) && (
                confirmDrop ? (
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={handleDropSlot} className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white">Confirm drop</button>
                    <button type="button" onClick={() => setConfirmDrop(false)} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-300">Keep slot</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmDrop(true)} className="rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-red-500 hover:text-red-300">
                    Drop slot
                  </button>
                )
              )}
            </div>
          </div>

          {mySlot.streaming ? (
            <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-950/70 p-4 text-xs">
              <div className="flex items-center justify-between">
                <p className="font-semibold text-white">Private Soundcheck &amp; Stream Key</p>
                <Badge tone={mySlot.ingestStatus === 'offline' ? 'neutral' : 'success'}>
                  Ingest: {mySlot.ingestStatus}
                </Badge>
              </div>
              <p className="text-gray-400">
                Connect OBS or your streaming app now to test audio &amp; video privately before going live on stage.
              </p>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 rounded bg-gray-900 px-3 py-2">
                  <span className="truncate font-mono text-gray-200">RTMP: {mySlot.streaming.rtmpServerUrl}</span>
                  <button type="button" onClick={() => copyValue('rtmp', mySlot.streaming.rtmpServerUrl)} className="inline-flex shrink-0 items-center gap-1 text-blue-400 hover:text-blue-300">
                    {copiedField === 'rtmp' ? <CheckIcon size={12} /> : <CopyIcon size={12} />} Copy
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 rounded bg-gray-900 px-3 py-2">
                  <span className="truncate font-mono text-gray-200">
                    Key: {showKey ? mySlot.streaming.streamKey : '••••••••••••••••••••••••'}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <button type="button" onClick={() => setShowKey((v) => !v)} className="text-gray-400 hover:text-white">
                      {showKey ? 'Hide' : 'Reveal'}
                    </button>
                    <button type="button" onClick={() => copyValue('key', mySlot.streaming.streamKey)} className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300">
                      {copiedField === 'key' ? <CheckIcon size={12} /> : <CopyIcon size={12} />} Copy
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 rounded bg-gray-900 px-3 py-2">
                  <span className="truncate font-mono text-gray-300">Soundcheck HLS: {mySlot.streaming.previewPlaylistUrl}</span>
                  <button type="button" onClick={() => copyValue('hls', mySlot.streaming.previewPlaylistUrl)} className="inline-flex shrink-0 items-center gap-1 text-blue-400 hover:text-blue-300">
                    {copiedField === 'hls' ? <CheckIcon size={12} /> : <CopyIcon size={12} />} Copy
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-gray-800 bg-gray-950/60 p-3.5 text-xs text-gray-400">
              Your private RTMP stream key and soundcheck preview link will appear here automatically once the pre-show soundcheck window opens or crew moves you on deck.
            </p>
          )}

          {/* Backstage Crew Cues & Chat */}
          <div className="space-y-2 border-t border-gray-800 pt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Backstage Sound &amp; Stage Crew Comms</h3>
            <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-gray-800 bg-gray-950/70 p-3 text-xs">
              {messages.length === 0 ? (
                <p className="text-gray-500">Crew cues and soundcheck messages will appear here.</p>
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
                aria-label="Message to sound and lighting crew"
                maxLength={500}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder="Message sound / lighting crew…"
                className={INPUT}
              />
              <button type="submit" disabled={sendingMsg || !replyText.trim()} className="shrink-0 rounded-md bg-gray-800 px-4 py-2 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40">
                Send
              </button>
            </form>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
          <h2 className="text-base font-semibold text-white">Sign up to perform</h2>
          {!session.signupOpen ? (
            <p className="mt-2 text-sm text-amber-300">{session.signupReason || 'Sign-ups are currently closed.'}</p>
          ) : !signedInAccount ? (
            <div className="mt-3 space-y-3">
              <p className="text-sm text-gray-400">Sign in with your Virvi account to claim a slot and receive your private soundcheck stream key.</p>
              <Link
                href={signinPath(`/open-mic/${sessionId}`)}
                className="inline-block rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover"
              >
                Sign in to join lineup
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSignUp} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">Stage name</span>
                  <input type="text" required maxLength={80} value={stageName} onChange={(e) => setStageName(e.target.value)} placeholder="Your artist / performer name" className={INPUT} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">Set length ({session.minSetMinutes}–{session.maxSetMinutes} min)</span>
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
                  <span className="mb-1 block text-xs text-gray-400">Set title / genre (optional)</span>
                  <input type="text" maxLength={120} value={setTitle} onChange={(e) => setSetTitle(e.target.value)} placeholder="e.g. Live Synth Improv" className={INPUT} />
                </label>
              </div>
              {formError && <p role="alert" className="text-sm text-amber-300">{formError}</p>}
              <button type="submit" disabled={signingUp} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50">
                {signingUp ? 'Joining lineup…' : 'Join Open Mic Lineup'}
              </button>
            </form>
          )}
        </section>
      )}

      {/* Public Lineup */}
      <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
        <h2 className="text-base font-semibold text-white">Lineup ({lineup.length})</h2>
        {lineup.length === 0 ? (
          <p className="mt-2 text-sm text-gray-400">No performers in the lineup yet — be the first to sign up!</p>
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
                    {slot.status}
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
