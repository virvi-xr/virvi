'use client'

import { useEffect, useState } from 'react'
import type { ResoniteWorldSummary } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { API_URL } from '@/lib/config'
import { ConfirmAction, Skeleton } from '@/components/ui'

function formatLastSeen(iso: string | null): string {
  if (!iso) return 'Not connected yet'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Not connected yet'
  const mins = Math.round((Date.now() - d.getTime()) / 60_000)
  if (mins < 2) return 'Active just now'
  if (mins < 60) return `Seen ${mins}m ago`
  const hrs = Math.round(mins / 60)
  if (hrs < 48) return `Seen ${hrs}h ago`
  return `Seen ${d.toLocaleDateString()}`
}

/** Resonite worlds card on Sync page (LIV-210): connect a world, copy key & ProtoFlux feed URL, monitor status & version. */
export function ResoniteWorldsCard({ sceneId }: { sceneId: string }) {
  const { token } = useAuth()
  const api = useApi()
  const [worlds, setWorlds] = useState<ResoniteWorldSummary[]>([])
  const [latestVersion, setLatestVersion] = useState('1.0.0')
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [shownKey, setShownKey] = useState<{ worldName: string; key: string } | null>(null)
  const [copiedKey, setCopiedKey] = useState(false)

  useEffect(() => {
    if (!token) return
    let stale = false
    setLoading(true)
    setError('')
    setNotice('')
    setShownKey(null)
    api.getResoniteWorlds(sceneId)
      .then((res) => {
        if (!stale) {
          setWorlds(res.worlds)
          setLatestVersion(res.latestConnectorVersion)
        }
      })
      .catch((err: any) => {
        if (!stale) {
          setWorlds([])
          setError(err?.message ?? 'Could not load Resonite worlds.')
        }
      })
      .finally(() => {
        if (!stale) setLoading(false)
      })
    return () => { stale = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, sceneId])

  const stateEndpoint = `${API_URL.replace(/\/+$/, '')}/api/resonite/world/state`

  const connect = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { world, key } = await api.createResoniteWorld({ sceneId, name: name.trim() })
      setWorlds((prev) => [...prev, world])
      setShownKey({ worldName: world.name, key })
      setCopiedKey(false)
      setName('')
    } catch (err: any) {
      setError(err?.message ?? 'Could not connect Resonite world.')
    } finally {
      setBusy(false)
    }
  }

  const rotate = async (world: ResoniteWorldSummary) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { world: updated, key } = await api.rotateResoniteWorldKey(world.id)
      setWorlds((prev) => prev.map((w) => (w.id === updated.id ? updated : w)))
      setShownKey({ worldName: updated.name, key })
      setCopiedKey(false)
    } catch (err: any) {
      setError(err?.message ?? 'Could not rotate world key.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (world: ResoniteWorldSummary) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api.deleteResoniteWorld(world.id)
      setWorlds((prev) => prev.filter((w) => w.id !== world.id))
      setNotice(`Disconnected "${world.name}".`)
    } catch (err: any) {
      setError(err?.message ?? 'Could not disconnect Resonite world.')
    } finally {
      setBusy(false)
    }
  }

  const copyKey = async () => {
    if (!shownKey) return
    try {
      await navigator.clipboard.writeText(shownKey.key)
      setCopiedKey(true)
    } catch {
      setCopiedKey(false)
    }
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Resonite Worlds</h2>
          <p className="text-sm text-gray-400">
            Connect a Resonite world via ProtoFlux to run rotating BEAT attendance claims and pull live screens, images, and models from this scene.
          </p>
        </div>
        <a
          href="/docs/sdk/resonite/install/"
          className="text-sm text-blue-400 hover:text-blue-300 underline underline-offset-2"
        >
          Resonite setup guide
        </a>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg border border-blue-900/60 bg-blue-950/40 px-4 py-3 text-sm text-blue-200">
          {notice}
        </p>
      )}

      {shownKey && (
        <div role="status" className="rounded-xl border border-emerald-700/60 bg-emerald-950/30 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-white">World key for {shownKey.worldName} (shown once)</p>
            <button
              type="button"
              onClick={() => setShownKey(null)}
              className="text-xs text-gray-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 break-all rounded bg-gray-950 px-3 py-2 text-xs text-emerald-300 border border-gray-800">
              {shownKey.key}
            </code>
            <button
              type="button"
              onClick={copyKey}
              className="rounded-md bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-500"
            >
              {copiedKey ? 'Copied' : 'Copy key'}
            </button>
          </div>
          <p className="text-xs text-gray-300">
            Poll <code className="text-white">{stateEndpoint}</code> with header{' '}
            <code className="text-white">Authorization: Bearer &lt;key&gt;</code> (or <code className="text-white">X-Virvi-World-Key</code>) and{' '}
            <code className="text-white">X-Virvi-App-Version: {latestVersion}</code>.
          </p>
        </div>
      )}

      <div className="rounded-xl border border-gray-800 bg-gray-900 p-5 space-y-4">
        <form onSubmit={connect} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor="resonite-world-name" className="block text-xs text-gray-400 mb-1">
              Connect a Resonite world
            </label>
            <input
              id="resonite-world-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Friday VR Club Stage"
              maxLength={100}
              className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500 outline-none focus:border-blue-400"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Connect Resonite world
          </button>
        </form>

        {loading ? (
          <Skeleton rows={1} className="h-20" />
        ) : worlds.length === 0 ? (
          <p className="text-sm text-gray-400">
            No Resonite worlds connected to this scene yet. Connect one to get a world key for your ProtoFlux BEAT &amp; media setup.
          </p>
        ) : (
          <ul className="divide-y divide-gray-800">
            {worlds.map((w) => (
              <li key={w.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-white">{w.name}</p>
                  <p className="text-xs text-gray-400">
                    Key <code className="text-gray-300">{w.keyPrefix}…</code> · {formatLastSeen(w.lastSeenAt)} ·{' '}
                    {w.appVersion ? `Connector v${w.appVersion}` : 'No version reported yet'}
                    {w.appVersion && w.appVersion !== latestVersion ? ` (latest v${latestVersion})` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <ConfirmAction
                    confirmLabel="Confirm rotate"
                    prompt={`Replace the key for "${w.name}"? The current ProtoFlux key will stop working immediately.`}
                    onConfirm={() => { void rotate(w) }}
                    disabled={busy}
                  >
                    Rotate key
                  </ConfirmAction>
                  <ConfirmAction
                    confirmLabel="Confirm disconnect"
                    prompt={`Disconnect "${w.name}" from this Virvi scene?`}
                    onConfirm={() => { void remove(w) }}
                    disabled={busy}
                    danger
                  >
                    Disconnect
                  </ConfirmAction>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
