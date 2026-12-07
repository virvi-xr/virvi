'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  DEFAULT_OPEN_MIC_CONFIG,
  OPEN_MIC_CUES,
  type OpenMicFrequency,
} from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from '@/components/icons'
import { Badge } from '@/components/ui'

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function defaultStartLocal(): string {
  const d = new Date(Date.now() + 2 * 3_600_000)
  d.setMinutes(0, 0, 0)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatCountdown(remainingSec: number): string {
  const neg = remainingSec < 0
  const abs = Math.abs(Math.floor(remainingSec))
  const m = Math.floor(abs / 60)
  const s = abs % 60
  return `${neg ? '-' : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Open Mic tab on the scene page (LIV-288):
 * - Schedule one-off or recurring Open Mic nights with configurable advance sign-up windows & set lengths
 * - Copy shareable performer sign-up / backstage link (`/open-mic/<sessionId>`)
 * - Live Stage & Sound/Lighting Crew Console: monitor soundcheck streams, cut performers live,
 *   manage server-synced countdown (+2/+5 min, pause, end), and send 1-click backstage cues & chat
 */
export function SceneOpenMicTab({ sceneId, sceneName }: { sceneId: string; sceneName: string }) {
  const api = useApi()
  const [sessions, setSessions] = useState<any[]>([])
  const [videoScreens, setVideoScreens] = useState<Array<{ id: string; name: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  // Create form state
  const [title, setTitle] = useState(`${sceneName} Open Mic`)
  const [description, setDescription] = useState('')
  const [frequency, setFrequency] = useState<OpenMicFrequency>('weekly')
  const [startsAt, setStartsAt] = useState(defaultStartLocal)
  const [timezone, setTimezone] = useState(browserTimeZone)
  const [durationMinutes, setDurationMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.durationMinutes)
  const [signupOpensHoursBefore, setSignupOpensHoursBefore] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.signupOpensHoursBefore)
  const [signupClosesAtStart, setSignupClosesAtStart] = useState(false)
  const [minSetMinutes, setMinSetMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.minSetMinutes)
  const [maxSetMinutes, setMaxSetMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.maxSetMinutes)
  const [bufferMinutes, setBufferMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.bufferMinutes)
  const [maxSlots, setMaxSlots] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.maxSlots)
  const [targetElementId, setTargetElementId] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  // Crew console state
  const [consoleData, setConsoleData] = useState<any | null>(null)
  const [consoleError, setConsoleError] = useState<string | null>(null)
  const [clockOffsetMs, setClockOffsetMs] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [chatTargetSlotId, setChatTargetSlotId] = useState<string>('')
  const [chatText, setChatText] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const loadList = useCallback(async () => {
    setError(null)
    try {
      const data = await api.listSceneOpenMic(sceneId)
      setSessions(data.sessions ?? [])
      setVideoScreens(data.videoScreens ?? [])
      if (!activeSessionId && data.sessions?.length > 0) {
        const next = data.sessions.find((s: any) => s.status === 'live' || s.status === 'soundcheck') ?? data.sessions[0]
        if (next) setActiveSessionId(next.id)
      }
    } catch (err: any) {
      setError(err?.body?.message || err?.message || "Couldn't load Open Mic sessions.")
    } finally {
      setLoading(false)
    }
  }, [activeSessionId, api, sceneId])

  useEffect(() => {
    void loadList()
  }, [loadList])

  const loadConsole = useCallback(async (sessionId: string) => {
    try {
      const data = await api.getOpenMicConsole(sessionId)
      setConsoleData(data)
      setConsoleError(null)
      if (data.serverNow) {
        setClockOffsetMs(Date.parse(data.serverNow) - Date.now())
      }
    } catch (err: any) {
      setConsoleError(err?.body?.message || err?.message || "Couldn't load crew console.")
    }
  }, [api])

  useEffect(() => {
    if (!activeSessionId) return
    void loadConsole(activeSessionId)
    const poll = setInterval(() => void loadConsole(activeSessionId), 5000)
    return () => clearInterval(poll)
  }, [activeSessionId, loadConsole])

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 500)
    return () => clearInterval(tick)
  }, [])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (creating) return
    setCreateError(null)
    setCreating(true)
    try {
      const res = await api.createOpenMicSeries(sceneId, {
        title: title.trim(),
        description: description.trim(),
        frequency,
        startsAt: new Date(startsAt).toISOString(),
        timezone: timezone.trim() || 'UTC',
        durationMinutes,
        signupOpensHoursBefore,
        signupClosesAtStart,
        minSetMinutes,
        maxSetMinutes,
        defaultSetMinutes: Math.min(maxSetMinutes, Math.max(minSetMinutes, 10)),
        bufferMinutes,
        maxSlots,
        targetElementId: targetElementId || undefined,
      })
      setShowCreate(false)
      if (res.sessions?.[0]?.id) setActiveSessionId(res.sessions[0].id)
      await loadList()
    } catch (err: any) {
      setCreateError(err?.body?.message || err?.message || "Couldn't create Open Mic.")
    } finally {
      setCreating(false)
    }
  }

  const copySignupLink = (sessionId: string) => {
    const url = `${window.location.origin}/open-mic/${sessionId}`
    void navigator.clipboard?.writeText(url)
    setCopiedId(sessionId)
    setTimeout(() => setCopiedId((prev) => (prev === sessionId ? null : prev)), 2000)
  }

  const runCrewAction = async (key: string, fn: () => Promise<unknown>) => {
    if (!activeSessionId || busyAction) return
    setBusyAction(key)
    setConsoleError(null)
    try {
      await fn()
      await Promise.all([loadConsole(activeSessionId), loadList()])
    } catch (err: any) {
      setConsoleError(err?.body?.message || err?.message || 'Action failed.')
    } finally {
      setBusyAction(null)
    }
  }

  const moveSlot = async (slotId: string, dir: -1 | 1) => {
    if (!consoleData?.slots) return
    const ids: string[] = consoleData.slots.map((s: any) => s.id)
    const idx = ids.indexOf(slotId)
    const nextIdx = idx + dir
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return
    const copy = [...ids]
    ;[copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]]
    await runCrewAction(`move:${slotId}`, () => api.reorderOpenMicSlots(activeSessionId!, copy))
  }

  const sendChat = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeSessionId || !chatText.trim()) return
    const body = chatText.trim()
    setChatText('')
    await runCrewAction('chat', () =>
      api.sendOpenMicMessage(activeSessionId, {
        slotId: chatTargetSlotId || null,
        kind: 'chat',
        body,
      }),
    )
  }

  const sendCue = async (cueCode: string) => {
    if (!activeSessionId) return
    await runCrewAction(`cue:${cueCode}`, () =>
      api.sendOpenMicMessage(activeSessionId, {
        slotId: chatTargetSlotId || null,
        kind: 'cue',
        cueCode,
      }),
    )
  }

  const activeLive = consoleData?.activeSlot ?? null
  const syncedNow = nowMs + clockOffsetMs
  const liveRemainingSec = activeLive
    ? activeLive.pausedRemainingSeconds !== null && activeLive.pausedRemainingSeconds !== undefined
      ? activeLive.pausedRemainingSeconds
      : activeLive.liveEndsAt
        ? Math.ceil((Date.parse(activeLive.liveEndsAt) - syncedNow) / 1000)
        : 0
    : null

  if (loading) return <p className="py-6 text-sm text-gray-400">Loading Open Mic…</p>

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-800 bg-gray-900 p-5">
        <div>
          <h2 className="text-base font-semibold text-white">Open Mic Nights</h2>
          <p className="mt-1 text-xs text-gray-400">
            Let performers sign themselves up, test their own isolated stream keys in the greenroom, coordinate with sound &amp; lighting crew, and perform against a live synced countdown.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="rounded-md bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover"
        >
          {showCreate ? 'Close form' : '+ Schedule Open Mic'}
        </button>
      </div>

      {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}

      {showCreate && (
        <form onSubmit={handleCreate} className="space-y-4 rounded-lg border border-accent/30 bg-gray-900 p-5">
          <h3 className="text-sm font-semibold text-white">New Open Mic Event or Recurring Series</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Title</span>
              <input type="text" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Recurrence</span>
              <select value={frequency} onChange={(e) => setFrequency(e.target.value as OpenMicFrequency)} className={INPUT}>
                <option value="once">One-off event</option>
                <option value="weekly">Weekly (generates next 4 shows)</option>
                <option value="biweekly">Every 2 weeks</option>
                <option value="monthly">Monthly</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">First show starts ({timezone})</span>
              <input type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Show duration (minutes)</span>
              <input type="number" min={15} max={720} value={durationMinutes} onChange={(e) => setDurationMinutes(Number(e.target.value))} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Sign-ups open how far ahead?</span>
              <select value={signupOpensHoursBefore} onChange={(e) => setSignupOpensHoursBefore(Number(e.target.value))} className={INPUT}>
                <option value={0}>Always open immediately</option>
                <option value={1}>1 hour before start</option>
                <option value={6}>6 hours before start</option>
                <option value={24}>24 hours before start</option>
                <option value={72}>3 days before start</option>
                <option value={168}>7 days before start</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Stage video screen (optional auto-switch)</span>
              <select value={targetElementId} onChange={(e) => setTargetElementId(e.target.value)} className={INPUT}>
                <option value="">Manual / select later</option>
                {videoScreens.map((s) => (
                  <option key={s.id} value={s.id}>{s.name || 'Unnamed screen'}</option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-3 gap-2 sm:col-span-2">
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">Min set (min)</span>
                <input type="number" min={1} max={60} value={minSetMinutes} onChange={(e) => setMinSetMinutes(Number(e.target.value))} className={INPUT} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">Max set (min)</span>
                <input type="number" min={3} max={60} value={maxSetMinutes} onChange={(e) => setMaxSetMinutes(Number(e.target.value))} className={INPUT} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">Max performers</span>
                <input type="number" min={1} max={100} value={maxSlots} onChange={(e) => setMaxSlots(Number(e.target.value))} className={INPUT} />
              </label>
            </div>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">Description (optional)</span>
              <input type="text" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Rules, genres welcome, or vibe for performers" className={INPUT} />
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-300 sm:col-span-2">
              <input type="checkbox" checked={signupClosesAtStart} onChange={(e) => setSignupClosesAtStart(e.target.checked)} className="rounded border-gray-600" />
              Lock sign-ups once the show starts (uncheck to allow walk-ups during the show)
            </label>
          </div>
          {createError && <p role="alert" className="text-sm text-amber-300">{createError}</p>}
          <button type="submit" disabled={creating} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50">
            {creating ? 'Creating…' : 'Create Open Mic'}
          </button>
        </form>
      )}

      {/* Session selector */}
      {sessions.length === 0 ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-6 text-center text-sm text-gray-400">
          No Open Mic nights scheduled on this scene yet.
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {sessions.slice(0, 6).map((s) => {
              const selected = activeSessionId === s.id
              return (
                <div
                  key={s.id}
                  className={`rounded-lg border p-4 transition-colors ${
                    selected ? 'border-accent bg-gray-900' : 'border-gray-800 bg-gray-900/70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" onClick={() => setActiveSessionId(s.id)} className="text-left">
                      <p className="text-sm font-semibold text-white">{s.title}</p>
                      <p className="mt-0.5 text-xs text-gray-400">
                        {new Date(s.startsAt).toLocaleString()} · {s.queuedCount ?? 0}/{s.maxSlots} signed up
                        {(s.waitlistCount ?? 0) > 0 ? ` (+${s.waitlistCount} waitlist)` : ''}
                      </p>
                    </button>
                    <Badge tone={s.status === 'live' ? 'warning' : s.status === 'soundcheck' ? 'info' : 'neutral'}>
                      {s.status}
                    </Badge>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copySignupLink(s.id)}
                      className="inline-flex items-center gap-1 rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-200 hover:border-gray-500"
                    >
                      {copiedId === s.id ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                      {copiedId === s.id ? 'Copied link' : 'Copy sign-up link'}
                    </button>
                    <Link
                      href={`/open-mic/${s.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                    >
                      Open Backstage Page <ArrowUpRightIcon size={12} />
                    </Link>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Live Stage & Crew Console */}
          {consoleData && activeSessionId && (
            <div className="space-y-4 rounded-lg border border-gray-800 bg-gray-900 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 pb-4">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    Stage &amp; Crew Console — {consoleData.session.title}
                  </h3>
                  <p className="text-xs text-gray-400">
                    Your role: <span className="font-medium text-gray-200 uppercase">{consoleData.crewRole}</span> · Set length {consoleData.session.minSetMinutes}–{consoleData.session.maxSetMinutes} min
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(['soundcheck', 'live', 'ended'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={busyAction !== null || consoleData.session.status === st}
                      onClick={() => runCrewAction(`status:${st}`, () => api.setOpenMicSessionStatus(activeSessionId, st))}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize ${
                        consoleData.session.status === st
                          ? 'bg-accent text-accent-ink'
                          : 'border border-gray-700 bg-gray-950 text-gray-200 hover:border-gray-500'
                      }`}
                    >
                      {st === 'soundcheck' ? 'Open Soundcheck' : st === 'live' ? 'Mark Live' : 'End Show'}
                    </button>
                  ))}
                </div>
              </div>

              {consoleError && <p role="alert" className="text-sm text-amber-300">{consoleError}</p>}

              {/* On-stage live countdown banner */}
              {activeLive && liveRemainingSec !== null && (
                <div className={`flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4 ${
                  liveRemainingSec <= 30
                    ? 'border-red-500/60 bg-red-950/30'
                    : liveRemainingSec <= 120
                      ? 'border-amber-500/50 bg-amber-950/20'
                      : 'border-emerald-500/40 bg-emerald-950/20'
                }`}>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">Live on Stage</p>
                    <p className="text-lg font-bold text-white">
                      {activeLive.stageName}
                      {activeLive.setTitle ? <span className="ml-2 text-sm font-normal text-gray-300">— {activeLive.setTitle}</span> : null}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-mono text-3xl font-bold text-white">
                      {formatCountdown(liveRemainingSec)}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" onClick={() => runCrewAction('ext2', () => api.controlOpenMicTimer(activeSessionId, { action: 'extend', minutes: 2 }))} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-white hover:bg-gray-700">+2m</button>
                      <button type="button" onClick={() => runCrewAction('ext5', () => api.controlOpenMicTimer(activeSessionId, { action: 'extend', minutes: 5 }))} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-white hover:bg-gray-700">+5m</button>
                      {activeLive.pausedRemainingSeconds !== null ? (
                        <button type="button" onClick={() => runCrewAction('resume', () => api.controlOpenMicTimer(activeSessionId, { action: 'resume' }))} className="rounded bg-blue-600 px-2.5 py-1 text-xs text-white hover:bg-blue-500">Resume</button>
                      ) : (
                        <button type="button" onClick={() => runCrewAction('pause', () => api.controlOpenMicTimer(activeSessionId, { action: 'pause' }))} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-white hover:bg-gray-700">Pause</button>
                      )}
                      <button type="button" onClick={() => runCrewAction('end', () => api.controlOpenMicTimer(activeSessionId, { action: 'end_set' }))} className="rounded bg-red-600/80 px-2.5 py-1 text-xs text-white hover:bg-red-600">End Set</button>
                    </div>
                  </div>
                </div>
              )}

              {/* Lineup queue */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Lineup &amp; Soundcheck Queue ({consoleData.slots.length})</h3>
                {consoleData.slots.length === 0 ? (
                  <p className="text-xs text-gray-500">No performers signed up yet. Share the sign-up link above.</p>
                ) : (
                  <ul className="divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
                    {consoleData.slots.map((slot: any, idx: number) => (
                      <li key={slot.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs text-gray-500">#{idx + 1}</span>
                            <span className="font-semibold text-white">{slot.stageName}</span>
                            {slot.setTitle && <span className="text-xs text-gray-400">“{slot.setTitle}”</span>}
                            <span className="text-xs text-gray-500">{slot.requestedMinutes}m</span>
                            <Badge tone={slot.status === 'live' ? 'warning' : slot.status === 'on_deck' ? 'info' : slot.status === 'completed' ? 'success' : 'neutral'}>
                              {slot.status}
                            </Badge>
                            {slot.ingestStatus !== 'offline' && (
                              <Badge tone="success">Stream {slot.ingestStatus}</Badge>
                            )}
                            {slot.soundcheckPassed && <Badge tone="success">Soundcheck ✓</Badge>}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button type="button" disabled={idx === 0} onClick={() => moveSlot(slot.id, -1)} className="rounded border border-gray-800 px-2 py-1 text-xs text-gray-300 hover:border-gray-600 disabled:opacity-30">↑</button>
                          <button type="button" disabled={idx === consoleData.slots.length - 1} onClick={() => moveSlot(slot.id, 1)} className="rounded border border-gray-800 px-2 py-1 text-xs text-gray-300 hover:border-gray-600 disabled:opacity-30">↓</button>
                          {slot.status === 'queued' && (
                            <button type="button" onClick={() => runCrewAction(`deck:${slot.id}`, () => api.markOpenMicSoundcheck(activeSessionId, slot.id, { moveOnDeck: true }))} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-700">
                              On Deck / Mint Key
                            </button>
                          )}
                          {(slot.status === 'queued' || slot.status === 'on_deck') && (
                            <button type="button" onClick={() => runCrewAction(`sc:${slot.id}`, () => api.markOpenMicSoundcheck(activeSessionId, slot.id, { passed: !slot.soundcheckPassed }))} className="rounded border border-emerald-700/60 bg-emerald-950/30 px-2.5 py-1 text-xs text-emerald-200 hover:bg-emerald-900/40">
                              {slot.soundcheckPassed ? 'Unmark SC' : 'Pass Soundcheck'}
                            </button>
                          )}
                          {slot.status !== 'live' && slot.status !== 'cancelled' && (
                            <button type="button" onClick={() => runCrewAction(`live:${slot.id}`, () => api.goLiveOpenMicSlot(activeSessionId, slot.id))} className="rounded bg-accent px-2.5 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover">
                              Cut to Stage
                            </button>
                          )}
                          {slot.status !== 'live' && slot.status !== 'skipped' && slot.status !== 'completed' && (
                            <button type="button" onClick={() => runCrewAction(`skip:${slot.id}`, () => api.setOpenMicSlotStatus(activeSessionId, slot.id, { status: 'skipped' }))} className="rounded border border-gray-800 px-2 py-1 text-xs text-gray-400 hover:text-white">
                              Skip
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Backstage Comms & 1-Click Cues */}
              <div className="space-y-3 border-t border-gray-800 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Backstage Comms &amp; 1-Click Stage Cues</h3>
                  <select aria-label="Backstage message recipient" value={chatTargetSlotId} onChange={(e) => setChatTargetSlotId(e.target.value)} className="rounded border border-gray-800 bg-gray-950 px-2.5 py-1 text-xs text-gray-200">
                    <option value="">Broadcast to all performers</option>
                    {consoleData.slots
                      .filter((s: any) => ['queued', 'on_deck', 'live'].includes(s.status))
                      .map((s: any) => (
                        <option key={s.id} value={s.id}>Direct to {s.stageName} ({s.status})</option>
                      ))}
                  </select>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {OPEN_MIC_CUES.map((cue) => (
                    <button
                      key={cue.code}
                      type="button"
                      onClick={() => sendCue(cue.code)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                        cue.severity === 'urgent'
                          ? 'border-red-500/40 bg-red-950/30 text-red-200 hover:bg-red-900/40'
                          : cue.severity === 'warning'
                            ? 'border-amber-500/40 bg-amber-950/30 text-amber-200 hover:bg-amber-900/40'
                            : 'border-blue-500/40 bg-blue-950/30 text-blue-200 hover:bg-blue-900/40'
                      }`}
                    >
                      {cue.label}
                    </button>
                  ))}
                </div>

                <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-gray-800 bg-gray-950/70 p-3 text-xs">
                  {consoleData.messages.length === 0 ? (
                    <p className="text-gray-500">No backstage messages yet.</p>
                  ) : (
                    consoleData.messages.map((m: any) => (
                      <div key={m.id} className={m.kind === 'cue' ? 'rounded bg-amber-500/10 px-2 py-1 text-amber-200' : 'text-gray-300'}>
                        <span className="font-semibold text-white">{m.senderName}</span>{' '}
                        <span className="text-[10px] uppercase text-gray-500">[{m.senderRole}]</span>:{' '}
                        <span>{m.body}</span>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={sendChat} className="flex gap-2">
                  <input
                    type="text"
                    aria-label="Backstage chat message"
                    maxLength={500}
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    placeholder="Message performer or backstage…"
                    className={INPUT}
                  />
                  <button type="submit" disabled={!chatText.trim()} className="shrink-0 rounded-md bg-gray-800 px-4 py-2 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40">
                    Send
                  </button>
                </form>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
