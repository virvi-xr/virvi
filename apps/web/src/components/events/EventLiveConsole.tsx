'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useCommandCenterRoom, type CommandCenterStatus, type CommandCenterWorld } from '@/lib/colyseus'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { ArrowUpRightIcon } from '@/components/icons'
import { Badge, PlatformBadge, Skeleton } from '@/components/ui'
import { VerifyCollaboratorModal } from '@/components/proof/VerifyCollaboratorModal'
import { formatHostVerificationLine } from '@/lib/proof-host-check'

type ActionTab = 'message' | 'preset' | 'element'

/**
 * Unified Live Production Console mounted inside `/events?id=<eventId>&tab=live` (IA-4 / LIV-263).
 * Broadcasts in-world notices, preset switches, and element toggles to live Decentraland, Hyperfy,
 * and Virvi AR rooms via Colyseus + Second Life hooks, using pickers populated from linked spaces.
 */
export function EventLiveConsole({
  eventId,
  onLinkSpace,
}: {
  eventId: string
  onLinkSpace?: () => void
}) {
  const { token } = useAuth()
  const api = useApi()
  const [restStatus, setRestStatus] = useState<{
    event?: any
    worlds: CommandCenterWorld[]
    aggregate?: { totalVisitors?: number; worldCount: number; deployedCount: number }
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [verifyOpen, setVerifyOpen] = useState(false)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const { connected: wsConnected, status: wsStatus, activityLog, setActivityLog, sendBroadcast } =
    useCommandCenterRoom(eventId, token)

  const fetchStatus = useCallback(async () => {
    if (!eventId || !token) return
    try {
      const data = await api.getCommandCenterStatus(eventId)
      setRestStatus(data)
    } catch {
      // Keep last known status
    }
  }, [api, eventId, token])

  useEffect(() => {
    setLoading(true)
    fetchStatus().finally(() => setLoading(false))
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = setInterval(() => {
      if (!wsConnected) fetchStatus()
    }, 10_000)
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [fetchStatus, wsConnected])

  const liveStatus: CommandCenterStatus | null = wsStatus || (restStatus ? {
    eventId: restStatus.event?.id || eventId,
    worlds: (restStatus.worlds || []).map((w) => ({ ...w, visitorCount: w.visitorCount ?? 0 })),
    aggregate: {
      totalVisitors: restStatus.aggregate?.totalVisitors ?? (restStatus.worlds || []).reduce((s, w) => s + (w.visitorCount ?? 0), 0),
      worldCount: restStatus.aggregate?.worldCount ?? (restStatus.worlds || []).length,
      deployedCount: restStatus.aggregate?.deployedCount ?? 0,
    },
    timestamp: Date.now(),
  } : null)

  const appendActivity = useCallback((message: string) => {
    setActivityLog((prev) => [{ time: Date.now(), message }, ...prev.slice(0, 99)])
  }, [setActivityLog])

  if (loading && !liveStatus) return <Skeleton rows={3} className="h-24" />

  const worlds = liveStatus?.worlds ?? []
  const aggregate = liveStatus?.aggregate ?? { totalVisitors: 0, worldCount: 0, deployedCount: 0 }

  return (
    <div className="space-y-6">
      {/* Live status summary bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-800 bg-gray-900 px-4 py-3">
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <span className="flex items-center gap-1.5 text-xs font-medium">
            <span className={`inline-block h-2 w-2 rounded-full ${wsConnected ? 'animate-pulse bg-emerald-400' : 'bg-gray-500'}`} />
            <span className={wsConnected ? 'text-emerald-300' : 'text-gray-400'}>
              {wsConnected ? 'Live connection' : 'REST polling'}
            </span>
          </span>
          <span className="text-gray-300">
            <strong className="font-semibold text-white tabular-nums">{aggregate.totalVisitors}</strong> live visitor{aggregate.totalVisitors === 1 ? '' : 's'}
          </span>
          <span className="text-gray-400">
            {aggregate.worldCount} space{aggregate.worldCount === 1 ? '' : 's'} · {aggregate.deployedCount} deployed
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <button
            type="button"
            onClick={() => setVerifyOpen(true)}
            className="rounded-md border border-blue-700 bg-blue-950/60 px-2.5 py-1 font-medium text-blue-200 hover:bg-blue-900/70 hover:text-white"
          >
            Verify Host / VIP
          </button>
          <button
            type="button"
            onClick={() => void fetchStatus()}
            className="rounded-md border border-gray-700 px-2.5 py-1 text-gray-300 hover:border-gray-500 hover:text-white"
          >
            Refresh
          </button>
          <Link
            href="/streaming"
            className="inline-flex items-center gap-1 rounded-md border border-gray-700 px-2.5 py-1 text-gray-200 hover:border-gray-500 hover:text-white"
          >
            Streams &amp; Fallbacks <ArrowUpRightIcon size={12} />
          </Link>
        </div>
      </div>

      <VerifyCollaboratorModal
        open={verifyOpen}
        onClose={() => setVerifyOpen(false)}
        contextLabel={restStatus?.event?.name ? `Event Live Stage: ${restStatus.event.name}` : `Event Live Stage (${eventId})`}
        platform="virvi-events"
        defaultDescription="Confirming DJ, speaker, or VIP identity before granting live stage or stream access"
        onVerified={(summary) => appendActivity(formatHostVerificationLine(summary))}
      />

      {/* Linked spaces grid */}
      {worlds.length === 0 ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 text-center">
          <p className="text-sm text-gray-400">No spaces linked to this event yet.</p>
          <p className="mt-1 text-xs text-gray-500">Link one or more spaces in the Overview tab to monitor live visitors and broadcast across Decentraland, Hyperfy, and Virvi AR.</p>
          {onLinkSpace && (
            <button
              type="button"
              onClick={onLinkSpace}
              className="mt-3 rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
            >
              Link a space in Overview
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {worlds.map((world) => (
            <WorldCard key={world.sceneId} world={world} />
          ))}
        </div>
      )}

      {/* Picker-backed broadcast controls */}
      <BroadcastControls
        eventId={eventId}
        worlds={worlds}
        wsConnected={wsConnected}
        sendBroadcast={sendBroadcast}
        onActivity={appendActivity}
        onDispatched={() => { void fetchStatus() }}
      />

      {/* Activity feed */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
        <h2 className="mb-3 text-sm font-semibold text-white">Activity Feed</h2>
        {activityLog.length === 0 ? (
          <p className="text-xs text-gray-500">No live actions sent yet. Notices, preset switches, and element toggles appear here.</p>
        ) : (
          <div className="max-h-60 space-y-1 overflow-y-auto">
            {activityLog.map((entry, i) => (
              <div key={`${entry.time}-${i}`} className="flex items-start gap-3 py-1 text-xs">
                <span className="whitespace-nowrap font-mono text-gray-500">
                  {new Date(entry.time).toLocaleTimeString()}
                </span>
                <span className="text-gray-300">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function WorldCard({ world }: { world: CommandCenterWorld }) {
  const isDeployed = world.deploymentStatus === 'deployed'
  return (
    <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-4">
      {world.sceneThumbnailUrl && (
        <img src={world.sceneThumbnailUrl} alt="" className="aspect-video w-full rounded-md border border-gray-800 object-cover" />
      )}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/scenes?id=${encodeURIComponent(world.sceneId)}`} className="block truncate text-sm font-semibold text-white hover:text-accent">
            {world.sceneName}
          </Link>
          <PlatformBadge platform={world.platform} className="mt-1" />
        </div>
        <Badge tone={isDeployed ? 'success' : 'neutral'}>{world.deploymentStatus || 'Unpublished'}</Badge>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-md bg-gray-950/80 px-3 py-2">
          <span className="block text-gray-500">Live visitors</span>
          <span className="text-lg font-bold text-white tabular-nums">{world.visitorCount}</span>
        </div>
        <div className="rounded-md bg-gray-950/80 px-3 py-2">
          <span className="block text-gray-500">Active preset</span>
          <span className="mt-1 block truncate font-medium text-gray-200">
            {world.activePresetName || (world.activePreset ? 'Active' : 'None')}
          </span>
        </div>
      </div>
    </div>
  )
}

function BroadcastControls({
  eventId,
  worlds,
  wsConnected,
  sendBroadcast,
  onActivity,
  onDispatched,
}: {
  eventId: string
  worlds: CommandCenterWorld[]
  wsConnected: boolean
  sendBroadcast: (action: Record<string, unknown>, targetScenes?: string[] | 'all') => void
  onActivity: (msg: string) => void
  onDispatched: () => void
}) {
  const api = useApi()
  const [activeTab, setActiveTab] = useState<ActionTab>('message')
  const [targetScope, setTargetScope] = useState<string>('all')

  // Notice form
  const [msgText, setMsgText] = useState('')
  const [msgColor, setMsgColor] = useState('#ffffff')
  const [msgFontSize, setMsgFontSize] = useState('24')

  // Preset picker: value is either `id:<uuid>` (single scene) or `name:<presetName>` (across all matching spaces)
  const [presetPick, setPresetPick] = useState('')

  // Element picker: value is `id:<uuid>` or `name:<elementName>`
  const [elementPick, setElementPick] = useState('')
  const [elementEnabled, setElementEnabled] = useState(true)

  const [sending, setSending] = useState(false)

  const scopedWorlds = useMemo(
    () => (targetScope === 'all' ? worlds : worlds.filter((w) => w.sceneId === targetScope)),
    [worlds, targetScope],
  )

  // Build preset choices: unique shared names when targeting multiple worlds + per-space choices
  const presetChoices = useMemo(() => {
    const out: Array<{ value: string; label: string; sceneId?: string }> = []
    if (scopedWorlds.length > 1) {
      const names = new Map<string, number>()
      for (const w of scopedWorlds) {
        for (const p of w.presets ?? []) {
          names.set(p.name, (names.get(p.name) ?? 0) + 1)
        }
      }
      for (const [name, count] of names.entries()) {
        if (count > 1) out.push({ value: `name:${name}`, label: `${name} (all ${count} matching spaces)` })
      }
    }
    for (const w of scopedWorlds) {
      for (const p of w.presets ?? []) {
        const activeMark = w.activePreset === p.id ? ' · active' : ''
        out.push({
          value: `id:${p.id}`,
          label: scopedWorlds.length > 1 ? `${w.sceneName} — ${p.name}${activeMark}` : `${p.name}${activeMark}`,
          sceneId: w.sceneId,
        })
      }
    }
    return out
  }, [scopedWorlds])

  // Build element choices from active presets of scoped spaces
  const elementChoices = useMemo(() => {
    const out: Array<{ value: string; label: string; enabled: boolean; sceneId?: string }> = []
    for (const w of scopedWorlds) {
      for (const el of w.elements ?? []) {
        const state = el.enabled ? 'On' : 'Off'
        out.push({
          value: `id:${el.id}`,
          label: scopedWorlds.length > 1
            ? `${w.sceneName} — [${el.type}] ${el.name} (${state})`
            : `[${el.type}] ${el.name} (${state})`,
          enabled: el.enabled,
          sceneId: w.sceneId,
        })
      }
    }
    return out
  }, [scopedWorlds])

  const dispatch = useCallback(async (action: Record<string, unknown>, description: string, target: string[] | 'all') => {
    setSending(true)
    try {
      if (wsConnected && target === 'all') {
        sendBroadcast(action)
      } else {
        await api.broadcastToEvent(eventId, { action, targetScenes: target })
      }
      onActivity(`Sent: ${description}`)
      onDispatched()
    } catch {
      onActivity(`Failed: ${description}`)
    } finally {
      setSending(false)
    }
  }, [wsConnected, sendBroadcast, api, eventId, onActivity, onDispatched])

  const targetScenes: string[] | 'all' = targetScope === 'all' ? 'all' : [targetScope]

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!msgText.trim()) return
    await dispatch(
      { type: 'show_message', text: msgText.trim(), color: msgColor, fontSize: parseInt(msgFontSize, 10) || 24 },
      `Notice: "${msgText.trim()}"`,
      targetScenes,
    )
    setMsgText('')
  }

  const handleSwitchPreset = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!presetPick) return
    const choice = presetChoices.find((c) => c.value === presetPick)
    if (presetPick.startsWith('name:')) {
      const presetName = presetPick.slice(5)
      await dispatch({ type: 'switch_preset', presetName }, `Switch preset "${presetName}"`, targetScenes)
    } else if (presetPick.startsWith('id:')) {
      const presetId = presetPick.slice(3)
      const target = choice?.sceneId ? [choice.sceneId] : targetScenes
      await dispatch({ type: 'switch_preset', presetId }, `Switch preset: ${choice?.label ?? presetId}`, target)
    }
  }

  const handleToggleElement = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!elementPick) return
    const choice = elementChoices.find((c) => c.value === elementPick)
    const elementId = elementPick.startsWith('id:') ? elementPick.slice(3) : elementPick
    const target = choice?.sceneId ? [choice.sceneId] : targetScenes
    await dispatch(
      { type: 'toggle_element', elementId, enabled: elementEnabled },
      `${elementEnabled ? 'Enable' : 'Disable'} ${choice?.label ?? elementId}`,
      target,
    )
  }

  const tabs: Array<{ key: ActionTab; label: string }> = [
    { key: 'message', label: 'In-World Notice' },
    { key: 'preset', label: 'Switch Preset' },
    { key: 'element', label: 'Toggle Element' },
  ]

  const inputClass = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">Live Broadcast Controls</h2>
          <p className="text-xs text-gray-400">Reaches Decentraland, Hyperfy, and Virvi AR rooms live (plus connected HTTP webhooks).</p>
        </div>
        {worlds.length > 1 && (
          <select
            aria-label="Target spaces"
            value={targetScope}
            onChange={(e) => { setTargetScope(e.target.value); setPresetPick(''); setElementPick('') }}
            className="rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-xs text-gray-200 outline-none focus:border-blue-400"
          >
            <option value="all">All linked spaces ({worlds.length})</option>
            {worlds.map((w) => (
              <option key={w.sceneId} value={w.sceneId}>{w.sceneName}</option>
            ))}
          </select>
        )}
      </div>

      <div className="mb-4 flex gap-1 border-b border-gray-800 pb-2" role="tablist" aria-label="Broadcast action" onKeyDown={rovingKeys}>
        {tabs.map((tab, i) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            tabIndex={rovingTabIndex(activeTab === tab.key, i, true)}
            onClick={() => setActiveTab(tab.key)}
            className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
              activeTab === tab.key ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'message' && (
        <form onSubmit={handleSendMessage} className="space-y-3">
          <input
            aria-label="Announcement message"
            type="text"
            maxLength={500}
            value={msgText}
            onChange={(e) => setMsgText(e.target.value)}
            placeholder="Announce something to everyone in-world..."
            className={inputClass}
          />
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="live-msg-color">Color</label>
              <input
                id="live-msg-color"
                type="color"
                value={msgColor}
                onChange={(e) => setMsgColor(e.target.value)}
                className="h-9 w-14 cursor-pointer rounded border border-gray-700 bg-gray-800"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-gray-400" htmlFor="live-msg-size">Font size</label>
              <input
                id="live-msg-size"
                type="number"
                value={msgFontSize}
                onChange={(e) => setMsgFontSize(e.target.value)}
                min={8}
                max={128}
                className="w-20 rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400"
              />
            </div>
            <button
              type="submit"
              disabled={sending || !msgText.trim() || worlds.length === 0}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {sending ? 'Sending…' : 'Send Notice'}
            </button>
          </div>
        </form>
      )}

      {activeTab === 'preset' && (
        <form onSubmit={handleSwitchPreset} className="space-y-3">
          {presetChoices.length === 0 ? (
            <p className="text-sm text-gray-500">No presets found on this event&apos;s linked spaces yet.</p>
          ) : (
            <>
              <select
                aria-label="Select preset to activate"
                value={presetPick}
                onChange={(e) => setPresetPick(e.target.value)}
                className={inputClass}
              >
                <option value="">Choose a preset…</option>
                {presetChoices.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
              <button
                type="submit"
                disabled={sending || !presetPick}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {sending ? 'Switching…' : 'Switch Preset Live'}
              </button>
            </>
          )}
        </form>
      )}

      {activeTab === 'element' && (
        <form onSubmit={handleToggleElement} className="space-y-3">
          {elementChoices.length === 0 ? (
            <p className="text-sm text-gray-500">No elements found on the active preset of your linked spaces.</p>
          ) : (
            <>
              <select
                aria-label="Select element to toggle"
                value={elementPick}
                onChange={(e) => {
                  setElementPick(e.target.value)
                  const picked = elementChoices.find((c) => c.value === e.target.value)
                  if (picked) setElementEnabled(!picked.enabled)
                }}
                className={inputClass}
              >
                <option value="">Choose an element…</option>
                {elementChoices.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-300">
                <input
                  type="checkbox"
                  checked={elementEnabled}
                  onChange={(e) => setElementEnabled(e.target.checked)}
                  className="rounded border-gray-600"
                />
                <span>{elementEnabled ? 'Turn element ON' : 'Turn element OFF'}</span>
              </label>
              <button
                type="submit"
                disabled={sending || !elementPick}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {sending ? 'Updating…' : `${elementEnabled ? 'Enable' : 'Disable'} Element Live`}
              </button>
            </>
          )}
        </form>
      )}
    </div>
  )
}
