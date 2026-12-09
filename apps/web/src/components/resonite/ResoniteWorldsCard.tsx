'use client'

import { useEffect, useState } from 'react'
import type { ResoniteWorldSummary } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { API_URL } from '@/lib/config'
import { ConfirmAction, Skeleton } from '@/components/ui'

function formatLastSeen(
  iso: string | null,
  t: (key: MessageKey, vars?: Record<string, string | number>) => string,
): string {
  if (!iso) return t('resonite.notConnected')
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return t('resonite.notConnected')
  const mins = Math.round((Date.now() - d.getTime()) / 60_000)
  if (mins < 2) return t('resonite.activeNow')
  if (mins < 60) return t('resonite.seenMins', { mins })
  const hrs = Math.round(mins / 60)
  if (hrs < 48) return t('resonite.seenHrs', { hrs })
  return t('resonite.seenDate', { date: d.toLocaleDateString() })
}

/** Resonite worlds card on Sync page (LIV-210): connect a world, copy key & ProtoFlux feed URL, monitor status & version. */
export function ResoniteWorldsCard({ sceneId }: { sceneId: string }) {
  const { token } = useAuth()
  const { t } = useI18n()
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
          setError(err?.message ?? t('resonite.errLoad'))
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
      setError(err?.message ?? t('resonite.errConnect'))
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
      setError(err?.message ?? t('resonite.errRotate'))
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
      setNotice(t('resonite.disconnectedNotice', { name: world.name }))
    } catch (err: any) {
      setError(err?.message ?? t('resonite.errDisconnect'))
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
          <h2 className="text-lg font-semibold text-white">{t('resonite.title')}</h2>
          <p className="text-sm text-gray-400">
            {t('resonite.subtitle')}
          </p>
        </div>
        <a
          href="/docs/sdk/resonite/install/"
          className="text-sm text-blue-400 hover:text-blue-300 underline underline-offset-2"
        >
          {t('resonite.setupGuide')}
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
            <p className="text-sm font-semibold text-white">{t('resonite.worldKeyOnce', { name: shownKey.worldName })}</p>
            <button
              type="button"
              onClick={() => setShownKey(null)}
              className="text-xs text-gray-400 hover:text-white"
            >
              {t('resonite.dismiss')}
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
              {copiedKey ? t('syncHyperfy.copied') : t('resonite.copyKey')}
            </button>
          </div>
          <p className="text-xs text-gray-300">
            {t('resonite.pollBefore')}<code className="text-white">{stateEndpoint}</code>{t('resonite.pollHeader')}
            <code className="text-white">Authorization: Bearer &lt;key&gt;</code>{t('resonite.pollOr')}<code className="text-white">X-Virvi-World-Key</code>{t('resonite.pollAnd')}
            <code className="text-white">X-Virvi-App-Version: {latestVersion}</code>.
          </p>
        </div>
      )}

      <div className="rounded-xl border border-gray-800 bg-gray-900 p-5 space-y-4">
        <form onSubmit={connect} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor="resonite-world-name" className="block text-xs text-gray-400 mb-1">
              {t('resonite.connectLabel')}
            </label>
            <input
              id="resonite-world-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('resonite.connectPlaceholder')}
              maxLength={100}
              className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500 outline-none focus:border-blue-400"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {t('resonite.connectBtn')}
          </button>
        </form>

        {loading ? (
          <Skeleton rows={1} className="h-20" />
        ) : worlds.length === 0 ? (
          <p className="text-sm text-gray-400">
            {t('resonite.empty')}
          </p>
        ) : (
          <ul className="divide-y divide-gray-800">
            {worlds.map((w) => (
              <li key={w.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-white">{w.name}</p>
                  <p className="text-xs text-gray-400">
                    {t('resonite.keyLabel')}<code className="text-gray-300">{w.keyPrefix}…</code> · {formatLastSeen(w.lastSeenAt, t)} ·{' '}
                    {w.appVersion ? t('resonite.connectorVer', { version: w.appVersion }) : t('resonite.noVersion')}
                    {w.appVersion && w.appVersion !== latestVersion ? t('resonite.latestVer', { version: latestVersion }) : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <ConfirmAction
                    confirmLabel={t('resonite.confirmRotate')}
                    prompt={t('resonite.rotatePrompt', { name: w.name })}
                    onConfirm={() => { void rotate(w) }}
                    disabled={busy}
                  >
                    {t('resonite.rotateKey')}
                  </ConfirmAction>
                  <ConfirmAction
                    confirmLabel={t('resonite.confirmDisconnect')}
                    prompt={t('resonite.disconnectPrompt', { name: w.name })}
                    onConfirm={() => { void remove(w) }}
                    disabled={busy}
                    danger
                  >
                    {t('resonite.disconnect')}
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
