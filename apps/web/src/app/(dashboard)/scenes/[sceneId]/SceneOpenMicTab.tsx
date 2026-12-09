'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  DEFAULT_OPEN_MIC_CONFIG,
  OPEN_MIC_CUES,
  type OpenMicControlMode,
  type OpenMicFrequency,
} from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from '@/components/icons'
import { Badge, ConfirmAction } from '@/components/ui'

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

const CUE_KEYS: Record<string, MessageKey> = {
  audio_good: 'sceneEd.omCue.audio_good',
  mic_hot: 'sceneEd.omCue.mic_hot',
  audio_low: 'sceneEd.omCue.audio_low',
  up_next: 'sceneEd.omCue.up_next',
  two_min_left: 'sceneEd.omCue.two_min_left',
  wrap_up: 'sceneEd.omCue.wrap_up',
}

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
  const { t } = useI18n()
  const api = useApi()
  const [series, setSeries] = useState<any[]>([])
  const [sessions, setSessions] = useState<any[]>([])
  const [videoScreens, setVideoScreens] = useState<Array<{ id: string; name: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [deletingSeriesId, setDeletingSeriesId] = useState<string | null>(null)
  const [updatingSeriesId, setUpdatingSeriesId] = useState<string | null>(null)

  // Create form state
  const [title, setTitle] = useState(`${sceneName} Open Mic`)
  const [description, setDescription] = useState('')
  const [frequency, setFrequency] = useState<OpenMicFrequency>('weekly')
  const [controlMode, setControlMode] = useState<OpenMicControlMode>(DEFAULT_OPEN_MIC_CONFIG.controlMode)
  const [autoAdvanceGraceSeconds, setAutoAdvanceGraceSeconds] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.autoAdvanceGraceSeconds)
  const [startsAt, setStartsAt] = useState(defaultStartLocal)
  const [timezone, setTimezone] = useState(browserTimeZone)
  const [durationMinutes, setDurationMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.durationMinutes)
  const [signupOpensHoursBefore, setSignupOpensHoursBefore] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.signupOpensHoursBefore)
  const [signupClosesAtStart, setSignupClosesAtStart] = useState(false)
  const [createEvents, setCreateEvents] = useState(true)
  const [minSetMinutes, setMinSetMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.minSetMinutes)
  const [maxSetMinutes, setMaxSetMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.maxSetMinutes)
  const [bufferMinutes] = useState<number>(DEFAULT_OPEN_MIC_CONFIG.bufferMinutes)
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
      const nextSessions = data.sessions ?? []
      setSeries(data.series ?? [])
      setSessions(nextSessions)
      setVideoScreens(data.videoScreens ?? [])
      setActiveSessionId((prev) => {
        if (prev && nextSessions.some((s: any) => s.id === prev)) return prev
        const next = nextSessions.find((s: any) => s.status === 'live' || s.status === 'soundcheck') ?? nextSessions[0]
        return next ? next.id : null
      })
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('sceneEd.omErrLoad'))
    } finally {
      setLoading(false)
    }
  }, [api, sceneId, t])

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
      setConsoleError(err?.body?.message || err?.message || t('sceneEd.omErrConsole'))
    }
  }, [api, t])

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
        controlMode,
        autoAdvanceGraceSeconds,
        targetElementId: targetElementId || undefined,
        createEvents,
      })
      setShowCreate(false)
      if (res.sessions?.[0]?.id) setActiveSessionId(res.sessions[0].id)
      await loadList()
    } catch (err: any) {
      setCreateError(err?.body?.message || err?.message || t('sceneEd.omErrCreate'))
    } finally {
      setCreating(false)
    }
  }

  const handleToggleSeriesMode = async (ser: any) => {
    if (updatingSeriesId) return
    const nextMode: OpenMicControlMode = ser.controlMode === 'self_service' ? 'host_marshalled' : 'self_service'
    setUpdatingSeriesId(ser.id)
    setError(null)
    try {
      await api.updateOpenMicSeries(ser.id, { controlMode: nextMode })
      await loadList()
      if (activeSessionId) await loadConsole(activeSessionId)
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('sceneEd.omErrUpdateSeries'))
    } finally {
      setUpdatingSeriesId(null)
    }
  }

  const handleDeleteSeries = async (seriesId: string) => {
    if (deletingSeriesId) return
    setDeletingSeriesId(seriesId)
    setError(null)
    try {
      await api.deleteOpenMicSeries(seriesId)
      if (consoleData?.session?.seriesId === seriesId) {
        setConsoleData(null)
      }
      await loadList()
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('sceneEd.omErrDeleteSeries'))
    } finally {
      setDeletingSeriesId(null)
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
      setConsoleError(err?.body?.message || err?.message || t('sceneEd.omErrAction'))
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

  if (loading) return <p className="py-6 text-sm text-gray-400">{t('sceneEd.omLoading')}</p>

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-800 bg-gray-900 p-5">
        <div>
          <h2 className="text-base font-semibold text-white">{t('sceneEd.omHeading')}</h2>
          <p className="mt-1 text-xs text-gray-400">
            {t('sceneEd.omDesc')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="rounded-md bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover"
        >
          {showCreate ? t('sceneEd.omCloseForm') : t('sceneEd.omScheduleBtn')}
        </button>
      </div>

      {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}

      {showCreate && (
        <form onSubmit={handleCreate} className="space-y-4 rounded-lg border border-accent/30 bg-gray-900 p-5">
          <h3 className="text-sm font-semibold text-white">{t('sceneEd.omNewHeading')}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.showTitleLabel')}</span>
              <input type="text" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omRecurrence')}</span>
              <select value={frequency} onChange={(e) => setFrequency(e.target.value as OpenMicFrequency)} className={INPUT}>
                <option value="once">{t('sceneEd.omFreqOnce')}</option>
                <option value="weekly">{t('sceneEd.omFreqWeekly')}</option>
                <option value="biweekly">{t('sceneEd.omFreqBiweekly')}</option>
                <option value="monthly">{t('sceneEd.omFreqMonthly')}</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omFirstStarts', { tz: timezone })}</span>
              <input type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omShowDuration')}</span>
              <input type="number" min={15} max={720} value={durationMinutes} onChange={(e) => setDurationMinutes(Number(e.target.value))} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omSignupWindow')}</span>
              <select value={signupOpensHoursBefore} onChange={(e) => setSignupOpensHoursBefore(Number(e.target.value))} className={INPUT}>
                <option value={0}>{t('sceneEd.omSignupImmediate')}</option>
                <option value={1}>{t('sceneEd.omSignup1h')}</option>
                <option value={6}>{t('sceneEd.omSignup6h')}</option>
                <option value={24}>{t('sceneEd.omSignup24h')}</option>
                <option value={72}>{t('sceneEd.omSignup3d')}</option>
                <option value={168}>{t('sceneEd.omSignup7d')}</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omStageScreen')}</span>
              <select value={targetElementId} onChange={(e) => setTargetElementId(e.target.value)} className={INPUT}>
                <option value="">{t('sceneEd.omStageManual')}</option>
                {videoScreens.map((s) => (
                  <option key={s.id} value={s.id}>{s.name || t('sceneEd.omUnnamedScreen')}</option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-3 gap-2 sm:col-span-2">
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omMinSet')}</span>
                <input type="number" min={1} max={60} value={minSetMinutes} onChange={(e) => setMinSetMinutes(Number(e.target.value))} className={INPUT} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omMaxSet')}</span>
                <input type="number" min={3} max={60} value={maxSetMinutes} onChange={(e) => setMaxSetMinutes(Number(e.target.value))} className={INPUT} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omMaxPerformers')}</span>
                <input type="number" min={1} max={100} value={maxSlots} onChange={(e) => setMaxSlots(Number(e.target.value))} className={INPUT} />
              </label>
            </div>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omControlModeLabel')}</span>
              <select value={controlMode} onChange={(e) => setControlMode(e.target.value as OpenMicControlMode)} className={INPUT}>
                <option value="host_marshalled">{t('sceneEd.omModeHost')}</option>
                <option value="self_service">{t('sceneEd.omModeSelf')}</option>
              </select>
            </label>
            {controlMode === 'self_service' && (
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omGraceLabel')}</span>
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={autoAdvanceGraceSeconds}
                  onChange={(e) => setAutoAdvanceGraceSeconds(Number(e.target.value))}
                  className={INPUT}
                />
              </label>
            )}
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">{t('sceneEd.omDescOpt')}</span>
              <input type="text" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('sceneEd.omDescPlaceholder')} className={INPUT} />
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-300 sm:col-span-2">
              <input type="checkbox" checked={signupClosesAtStart} onChange={(e) => setSignupClosesAtStart(e.target.checked)} className="rounded border-gray-600" />
              {t('sceneEd.omLockSignups')}
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-300 sm:col-span-2">
              <input type="checkbox" checked={createEvents} onChange={(e) => setCreateEvents(e.target.checked)} className="rounded border-gray-600" />
              {t('sceneEd.omCreateEvents')}
            </label>
          </div>
          {createError && <p role="alert" className="text-sm text-amber-300">{createError}</p>}
          <button type="submit" disabled={creating} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50">
            {creating ? t('sceneEd.omCreating') : t('sceneEd.omCreateBtn')}
          </button>
        </form>
      )}

      {/* Scheduled series management */}
      {series.length > 0 && (
        <div className="space-y-2 rounded-lg border border-gray-800 bg-gray-900/70 p-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            {t('sceneEd.omSeriesHeading', { count: series.length })}
          </h3>
          <div className="divide-y divide-gray-800">
            {series.map((ser) => {
              const serSessionCount = sessions.filter((s) => s.seriesId === ser.id).length
              const freqLabel =
                ser.frequency === 'once'
                  ? t('sceneEd.omFreqOnce')
                  : ser.frequency === 'biweekly'
                    ? t('sceneEd.omFreqBiweekly')
                    : ser.frequency === 'monthly'
                      ? t('sceneEd.omFreqMonthly')
                      : t('sceneEd.omFreqWeekly')
              return (
                <div key={ser.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium text-white">{ser.title}</p>
                      <Badge tone={ser.controlMode === 'self_service' ? 'info' : 'neutral'}>
                        {ser.controlMode === 'self_service' ? t('sceneEd.omModeBadgeSelf') : t('sceneEd.omModeBadgeHost')}
                      </Badge>
                    </div>
                    <p className="text-xs text-gray-400">
                      {freqLabel} · {t('sceneEd.omSeriesSessionsCount', { count: serSessionCount })}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={updatingSeriesId === ser.id}
                      onClick={() => void handleToggleSeriesMode(ser)}
                      className="rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-200 hover:border-gray-500 disabled:opacity-40"
                    >
                      {ser.controlMode === 'self_service' ? t('sceneEd.omSwitchToHost') : t('sceneEd.omSwitchToSelf')}
                    </button>
                    <ConfirmAction
                      prompt={t('sceneEd.omDeleteSeriesPrompt', { title: ser.title, count: serSessionCount })}
                      confirmLabel={t('sceneEd.omDeleteSeries')}
                      disabled={deletingSeriesId === ser.id}
                      onConfirm={() => void handleDeleteSeries(ser.id)}
                    >
                      {t('sceneEd.omDeleteSeries')}
                    </ConfirmAction>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Session selector */}
      {sessions.length === 0 ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-6 text-center text-sm text-gray-400">
          {t('sceneEd.omEmpty')}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {sessions.slice(0, 24).map((s) => {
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
                        {new Date(s.startsAt).toLocaleString()} · {t('sceneEd.omSignedUp', { queued: s.queuedCount ?? 0, max: s.maxSlots })}
                        {(s.waitlistCount ?? 0) > 0 ? t('sceneEd.omWaitlist', { count: s.waitlistCount }) : ''}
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
                      {copiedId === s.id ? t('sceneEd.omCopiedLink') : t('sceneEd.omCopyLink')}
                    </button>
                    <Link
                      href={`/open-mic/${s.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                    >
                      {t('sceneEd.omOpenBackstage')} <ArrowUpRightIcon size={12} />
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
                    {t('sceneEd.omConsoleTitle', { title: consoleData.session.title })}
                  </h3>
                  <p className="text-xs text-gray-400">
                    {t('sceneEd.omYourRole')} <span className="font-medium text-gray-200 uppercase">{consoleData.crewRole}</span> {t('sceneEd.omSetLength', { min: consoleData.session.minSetMinutes, max: consoleData.session.maxSetMinutes })}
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
                      {st === 'soundcheck' ? t('sceneEd.omOpenSoundcheck') : st === 'live' ? t('sceneEd.omMarkLive') : t('sceneEd.omEndShow')}
                    </button>
                  ))}
                  {consoleData.session.status !== 'ended' && consoleData.session.status !== 'cancelled' && (
                    <ConfirmAction
                      prompt={t('sceneEd.omCancelShowPrompt', { title: consoleData.session.title })}
                      confirmLabel={t('sceneEd.omCancelShow')}
                      disabled={busyAction !== null}
                      onConfirm={() => runCrewAction('status:cancelled', () => api.setOpenMicSessionStatus(activeSessionId, 'cancelled'))}
                      className="rounded-md border border-red-900/70 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:border-red-700"
                    >
                      {t('sceneEd.omCancelShow')}
                    </ConfirmAction>
                  )}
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
                    <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">{t('sceneEd.omLiveOnStage')}</p>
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
                        <button type="button" onClick={() => runCrewAction('resume', () => api.controlOpenMicTimer(activeSessionId, { action: 'resume' }))} className="rounded bg-blue-600 px-2.5 py-1 text-xs text-white hover:bg-blue-500">{t('sceneEd.schedResume')}</button>
                      ) : (
                        <button type="button" onClick={() => runCrewAction('pause', () => api.controlOpenMicTimer(activeSessionId, { action: 'pause' }))} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-white hover:bg-gray-700">{t('sceneEd.schedPause')}</button>
                      )}
                      <button type="button" onClick={() => runCrewAction('end', () => api.controlOpenMicTimer(activeSessionId, { action: 'end_set' }))} className="rounded bg-red-600/80 px-2.5 py-1 text-xs text-white hover:bg-red-600">{t('sceneEd.omEndSet')}</button>
                    </div>
                  </div>
                </div>
              )}

              {/* Lineup queue */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('sceneEd.omLineupHeading', { count: consoleData.slots.length })}</h3>
                {consoleData.slots.length === 0 ? (
                  <p className="text-xs text-gray-500">{t('sceneEd.omLineupEmpty')}</p>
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
                              <Badge tone="success">{t('sceneEd.omStreamBadge', { status: slot.ingestStatus })}</Badge>
                            )}
                            {slot.soundcheckPassed && <Badge tone="success">{t('sceneEd.omSoundcheckBadge')}</Badge>}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button type="button" disabled={idx === 0} onClick={() => moveSlot(slot.id, -1)} className="rounded border border-gray-800 px-2 py-1 text-xs text-gray-300 hover:border-gray-600 disabled:opacity-30">↑</button>
                          <button type="button" disabled={idx === consoleData.slots.length - 1} onClick={() => moveSlot(slot.id, 1)} className="rounded border border-gray-800 px-2 py-1 text-xs text-gray-300 hover:border-gray-600 disabled:opacity-30">↓</button>
                          {slot.status === 'queued' && (
                            <button type="button" onClick={() => runCrewAction(`deck:${slot.id}`, () => api.markOpenMicSoundcheck(activeSessionId, slot.id, { moveOnDeck: true }))} className="rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-700">
                              {t('sceneEd.omOnDeckMint')}
                            </button>
                          )}
                          {(slot.status === 'queued' || slot.status === 'on_deck') && (
                            <button type="button" onClick={() => runCrewAction(`sc:${slot.id}`, () => api.markOpenMicSoundcheck(activeSessionId, slot.id, { passed: !slot.soundcheckPassed }))} className="rounded border border-emerald-700/60 bg-emerald-950/30 px-2.5 py-1 text-xs text-emerald-200 hover:bg-emerald-900/40">
                              {slot.soundcheckPassed ? t('sceneEd.omUnmarkSc') : t('sceneEd.omPassSc')}
                            </button>
                          )}
                          {slot.status !== 'live' && slot.status !== 'cancelled' && (
                            <button type="button" onClick={() => runCrewAction(`live:${slot.id}`, () => api.goLiveOpenMicSlot(activeSessionId, slot.id))} className="rounded bg-accent px-2.5 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover">
                              {t('sceneEd.omCutStage')}
                            </button>
                          )}
                          {slot.status !== 'live' && slot.status !== 'skipped' && slot.status !== 'completed' && (
                            <button type="button" onClick={() => runCrewAction(`skip:${slot.id}`, () => api.setOpenMicSlotStatus(activeSessionId, slot.id, { status: 'skipped' }))} className="rounded border border-gray-800 px-2 py-1 text-xs text-gray-400 hover:text-white">
                              {t('sceneEd.schedSkip')}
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
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('sceneEd.omBackstageHeading')}</h3>
                  <select aria-label={t('sceneEd.omRecipientAria')} value={chatTargetSlotId} onChange={(e) => setChatTargetSlotId(e.target.value)} className="rounded border border-gray-800 bg-gray-950 px-2.5 py-1 text-xs text-gray-200">
                    <option value="">{t('sceneEd.omBroadcastAll')}</option>
                    {consoleData.slots
                      .filter((s: any) => ['queued', 'on_deck', 'live'].includes(s.status))
                      .map((s: any) => (
                        <option key={s.id} value={s.id}>{t('sceneEd.omDirectTo', { name: s.stageName, status: s.status })}</option>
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
                      {CUE_KEYS[cue.code] ? t(CUE_KEYS[cue.code]) : cue.label}
                    </button>
                  ))}
                </div>

                <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-gray-800 bg-gray-950/70 p-3 text-xs">
                  {consoleData.messages.length === 0 ? (
                    <p className="text-gray-500">{t('sceneEd.omNoMessages')}</p>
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
                    aria-label={t('sceneEd.omChatAria')}
                    maxLength={500}
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    placeholder={t('sceneEd.omChatPlaceholder')}
                    className={INPUT}
                  />
                  <button type="submit" disabled={!chatText.trim()} className="shrink-0 rounded-md bg-gray-800 px-4 py-2 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40">
                    {t('sceneEd.omSend')}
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
