'use client'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { useSearchParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { useEffect, useState, Suspense } from 'react'
import { Badge, PageHeader, PrimaryButton, Skeleton, StatusDot, tableHead, TableScroll } from '@/components/ui'
import { PlusIcon } from '@/components/icons'
import { countLabel } from '@/lib/format'
import { CommunityStreams } from '@/components/streaming/CommunityStreams'

export default function StreamingPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <StreamingContent />
    </Suspense>
  )
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const statusColors: Record<string, string> = {
  ready: 'bg-green-500',
  live: 'bg-green-400 animate-pulse',
  provisioning: 'bg-yellow-500',
  error: 'bg-red-500',
  terminated: 'bg-red-500',
  offline: 'bg-gray-500',
}

function StatusBadge({ status }: { status: string }) {
  const { t } = useI18n()
  const known = ['ready', 'live', 'provisioning', 'error', 'terminated', 'offline']
  const label = known.includes(status) ? t(`streaming.status.${status}` as MessageKey) : status
  return <StatusDot dot={statusColors[status] || 'bg-gray-500'} label={label} />
}

function formatDateTime(iso: string | null, locale?: string) {
  if (!iso) return '--'
  return new Date(iso).toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function formatDuration(seconds: number | null) {
  if (!seconds) return '--'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

/** rtmpUrl is "<ingest>/<streamKey>"; OBS wants the server and the key separately (the key stays masked). */
function obsServerUrl(server: { rtmpUrl?: string | null; streamKey?: string | null }): string | null {
  const url = server.rtmpUrl || null
  const key = server.streamKey
  return url && key && url.endsWith(`/${key}`) ? url.slice(0, -(key.length + 1)) : url
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <button
      onClick={handleCopy}
      className="rounded bg-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
    >
      {copied ? t('streaming.copied') : label || t('streaming.copy')}
    </button>
  )
}

function RevealableField({ value, label }: { value: string; label: string }) {
  const { t } = useI18n()
  const [revealed, setRevealed] = useState(false)

  return (
    <div>
      <p className="text-xs text-gray-400 mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded bg-gray-800 px-3 py-1.5 text-sm font-mono text-gray-300 truncate">
          {revealed ? value : '\u2022'.repeat(Math.min(value.length, 32))}
        </code>
        <button
          onClick={() => setRevealed(!revealed)}
          className="rounded bg-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-600 hover:text-white"
        >
          {revealed ? t('streaming.hide') : t('streaming.reveal')}
        </button>
        <CopyButton text={value} />
      </div>
    </div>
  )
}

// ── Main Content ─────────────────────────────────────────────────────────────

function StreamingContent() {
  const { t, locale } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const searchParams = useSearchParams()
  const router = useRouter()
  const selectedServerId = searchParams.get('id')

  const [servers, setServers] = useState<any[]>([])
  const [quota, setQuota] = useState<{
    unlimited: boolean
    streamingAllowed: boolean
    limitMinutes: number | null
    usedMinutes: number
    packMinutes: number
    remainingMinutes: number | null
    pctUsed: number
    liveConcurrent: number
    maxConcurrent: number
    periodStart: string
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [showProvision, setShowProvision] = useState(false)

  // provision form
  const [newName, setNewName] = useState('')
  const [newRegion, setNewRegion] = useState('us-east-1')
  const [provisioning, setProvisioning] = useState(false)
  const [provisionError, setProvisionError] = useState('')

  useEffect(() => {
    if (!token) return
    Promise.allSettled([api.getStreamingServers(), api.getStreamingQuota()]).then(([srvRes, qRes]) => {
      if (srvRes.status === 'fulfilled') setServers(srvRes.value.servers)
      if (qRes.status === 'fulfilled') setQuota(qRes.value)
      setLoading(false)
    })
  }, [token])

  const handleProvision = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newName.trim()) return
    setProvisioning(true)
    setProvisionError('')
    try {
      const { server } = await api.provisionStreamingServer({
        name: newName.trim(),
        type: 'shared',
        region: newRegion.trim() || undefined,
      })
      setServers((prev) => [server, ...prev])
      setNewName('')
      setNewRegion('us-east-1')
      setShowProvision(false)
    } catch (err: any) {
      setProvisionError(err.message || t('streaming.provisionError'))
    }
    setProvisioning(false)
  }

  // ── Detail view ────────────────────────────────────────────────────────────
  if (selectedServerId) {
    return (
      <div className="mx-auto max-w-7xl">
        <ServerDetail
          serverId={selectedServerId}
          onDeleted={() => {
            setServers((prev) => prev.filter((s) => s.id !== selectedServerId))
            router.push('/streaming')
          }}
        />
      </div>
    )
  }

  // ── List view ──────────────────────────────────────────────────────────────

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={[t('dash.crumb.workspace'), { label: t('dash.crumb.events'), href: '/events' }, t('dash.crumb.streaming')]}
        title={t('streaming.title')}
        count={loading ? undefined : countLabel(servers.length)}
        subtitle={t('streaming.subtitle')}
        actions={<PrimaryButton onClick={() => setShowProvision(!showProvision)}><PlusIcon size={16} /> {t('streaming.provisionBtn')}</PrimaryButton>}
      />

      {quota && !quota.unlimited && (
        <div className="mb-6 rounded-lg border border-gray-800 bg-gray-900 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <div className="flex items-center gap-2">
              <span className="font-medium text-white">{t('streaming.allowanceTitle')}</span>
              {!quota.streamingAllowed ? (
                <Badge tone="warning">{t('streaming.badgeAddOnRequired')}</Badge>
              ) : quota.pctUsed >= 100 ? (
                <Badge tone="danger">{t('streaming.badgeLimitReached')}</Badge>
              ) : quota.pctUsed >= 80 ? (
                <Badge tone="warning">{t('streaming.badgePctUsed', { pct: quota.pctUsed })}</Badge>
              ) : (
                <Badge tone="info">{t('streaming.badgePctUsed', { pct: quota.pctUsed })}</Badge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-gray-400">
              <span>
                {t('streaming.minutesUsed', {
                  used: quota.usedMinutes.toLocaleString(locale),
                  limit: (quota.limitMinutes ?? 0).toLocaleString(locale),
                })}
              </span>
              {quota.packMinutes > 0 && (
                <Badge tone="success">{t('streaming.packMinutes', { pack: quota.packMinutes.toLocaleString(locale) })}</Badge>
              )}
              <span>
                {t('streaming.liveCapacity', { live: quota.liveConcurrent, max: quota.maxConcurrent })}
              </span>
            </div>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-800">
            <div
              className={`h-full rounded-full transition-all ${quota.pctUsed >= 95 ? 'bg-red-500' : quota.pctUsed >= 80 ? 'bg-yellow-500' : 'bg-blue-500'}`}
              style={{ width: `${Math.min(100, quota.pctUsed)}%` }}
            />
          </div>
          {(!quota.streamingAllowed || quota.pctUsed >= 80) && (
            <p className="mt-2 text-xs text-gray-300">
              {!quota.streamingAllowed
                ? t('streaming.addOnHint')
                : quota.pctUsed >= 100
                  ? t('streaming.limitReachedHint')
                  : t('streaming.minutesLeftHint', { remaining: (quota.remainingMinutes ?? 0).toLocaleString(locale) })}{' '}
              <Link href="/settings" className="text-blue-300 underline">{t('streaming.managePlanLink')}</Link>
            </p>
          )}
        </div>
      )}

      {showProvision && (
        <form onSubmit={handleProvision} className="mb-6 space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-4">
          <input aria-label={t('streaming.serverNamePlaceholder')}
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t('streaming.serverNamePlaceholder')}
            autoFocus
            className="w-full rounded-md bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400 border border-gray-800"
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs text-gray-400 mb-1">{t('streaming.regionLabel')}</label>
              <input aria-label={t('streaming.regionLabel')}
                type="text"
                value={newRegion}
                onChange={(e) => setNewRegion(e.target.value)}
                placeholder="us-east-1"
                className="w-full rounded-md bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400 border border-gray-800"
              />
            </div>
          </div>
          {provisionError && <p className="text-sm text-red-400">{provisionError}</p>}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={provisioning}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm hover:bg-blue-700 disabled:opacity-50"
            >
              {provisioning ? t('streaming.provisioning') : t('streaming.provisionSubmit')}
            </button>
            <button
              type="button"
              onClick={() => setShowProvision(false)}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700"
            >
              {t('streaming.cancel')}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <Skeleton />
      ) : servers.length === 0 ? (
        <div className="text-center py-12">
          <p className="text-gray-500 mb-2">{t('streaming.emptyTitle')}</p>
          <p className="text-sm text-gray-500">{t('streaming.emptySub')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {servers.map((srv) => (
            <ServerCard key={srv.id} server={srv} onClick={() => router.push(`/streaming?id=${srv.id}`)} />
          ))}
        </div>
      )}
      {!loading && <CommunityStreams servers={servers} />}
    </div>
  )
}

// ── Server Card ──────────────────────────────────────────────────────────────

function ServerCard({ server, onClick }: { server: any; onClick: () => void }) {
  const { t } = useI18n()
  const [keyRevealed, setKeyRevealed] = useState(false)

  return (
    <button
      onClick={onClick}
      className="rounded-lg border border-gray-800 bg-gray-900 p-4 hover:border-gray-600 transition-colors text-left w-full"
    >
      <div className="flex items-start justify-between mb-2">
        <h3 className="font-semibold truncate mr-2">{server.name}</h3>
        <StatusBadge status={server.status} />
      </div>

      <div className="space-y-1.5 text-sm">
        <div className="flex items-center gap-2">
          <span className="text-gray-500 text-xs w-14 shrink-0">{t('streaming.fieldType')}</span>
          <span className="text-gray-300 capitalize">{server.type}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-gray-500 text-xs w-14 shrink-0">{t('streaming.fieldRegion')}</span>
          <span className="text-gray-300">{server.region || '--'}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-gray-500 text-xs w-14 shrink-0">{t('streaming.fieldRtmp')}</span>
          <span className="text-gray-300 font-mono text-xs truncate">{obsServerUrl(server) || '--'}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-gray-500 text-xs w-14 shrink-0">{t('streaming.fieldKey')}</span>
          <span
            className="text-gray-300 font-mono text-xs truncate cursor-pointer"
            onClick={(e) => {
              e.stopPropagation()
              setKeyRevealed(!keyRevealed)
            }}
          >
            {keyRevealed ? server.streamKey : t('streaming.clickToReveal')}
          </span>
        </div>
      </div>
    </button>
  )
}

// ── Server Detail ────────────────────────────────────────────────────────────

function ServerDetail({ serverId, onDeleted }: { serverId: string; onDeleted: () => void }) {
  const { t, locale } = useI18n()
  const { token } = useAuth()
  const api = useApi()

  const [server, setServer] = useState<any>(null)
  const [sessions, setSessions] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (!token) return
    loadData()
  }, [token, serverId])

  async function loadData() {
    setLoading(true)
    try {
      const [serverRes, sessionsRes] = await Promise.all([
        api.getStreamingServer(serverId),
        api.getStreamingSessions(serverId),
      ])
      setServer(serverRes.server)
      setSessions(sessionsRes.sessions)
    } catch {
      setError(t('streaming.loadError'))
    }
    setLoading(false)
  }

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await api.deleteStreamingServer(serverId)
      onDeleted()
    } catch {
      setError(t('streaming.deleteError'))
      setDeleting(false)
    }
  }

  if (loading) return <Skeleton />
  if (error && !server) return <p className="text-red-400">{error}</p>
  if (!server) return <p className="text-gray-400">{t('streaming.notFound')}</p>

  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[t('dash.crumb.workspace'), { label: t('dash.crumb.events'), href: '/events' }, { label: t('dash.crumb.streaming'), href: '/streaming' }, server.name]}
        title={server.name}
        subtitle={<span className="capitalize">{t('streaming.serverSubtitle', { type: server.type })}</span>}
        actions={<StatusBadge status={server.status} />}
      />

      {error && <p className="text-sm text-red-400">{error}</p>}

      {/* Server Info */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">

        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs text-gray-400 mb-1">{t('streaming.regionLabel')}</p>
              <p className="text-sm text-gray-200">{server.region || '--'}</p>
            </div>
            <div>
              <p className="text-xs text-gray-400 mb-1">{t('streaming.createdLabel')}</p>
              <p className="text-sm text-gray-200">{formatDateTime(server.createdAt, locale)}</p>
            </div>
            {server.sceneId && (
              <div>
                <p className="text-xs text-gray-400 mb-1">{t('streaming.linkedSceneLabel')}</p>
                <p className="text-sm text-gray-200 font-mono">{server.sceneId}</p>
              </div>
            )}
            {server.infrastructureId && (
              <div>
                <p className="text-xs text-gray-400 mb-1">{t('streaming.infraIdLabel')}</p>
                <p className="text-sm text-gray-200 font-mono truncate">{server.infrastructureId}</p>
              </div>
            )}
          </div>

          <div>
            <p className="text-xs text-gray-400 mb-1">{t('streaming.obsServerLabel')}</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded bg-gray-800 px-3 py-1.5 text-sm font-mono text-gray-300 truncate">
                {obsServerUrl(server) || '--'}
              </code>
              {obsServerUrl(server) && <CopyButton text={obsServerUrl(server)!} />}
            </div>
          </div>

          {server.streamKey && (
            <RevealableField value={server.streamKey} label={t('streaming.streamKeyLabel')} />
          )}

          {server.hlsPlaylistUrl && (
            <div>
              <p className="text-xs text-gray-400 mb-1">{t('streaming.playbackUrlLabel')}</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-gray-800 px-3 py-1.5 text-sm font-mono text-gray-300 truncate">
                  {server.hlsPlaylistUrl}
                </code>
                <CopyButton text={server.hlsPlaylistUrl} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sessions History */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 className="text-lg font-semibold mb-3">{t('streaming.sessionsTitle')}</h2>
        {sessions.length === 0 ? (
          <p className="text-sm text-gray-500">{t('streaming.sessionsEmpty')}</p>
        ) : (
          <TableScroll label={t('streaming.sessionsAria')}>
            <table className="w-full text-sm">
              <thead className={tableHead}>
                <tr className="border-b border-gray-800">
                  <th className="pb-2 pr-4">{t('streaming.colStarted')}</th>
                  <th className="pb-2 pr-4">{t('streaming.colEnded')}</th>
                  <th className="pb-2 pr-4">{t('streaming.colDuration')}</th>
                  <th className="pb-2 pr-4">{t('streaming.colPeakBitrate')}</th>
                  <th className="pb-2 pr-4">{t('streaming.colPeakViewers')}</th>
                  <th className="pb-2">{t('streaming.colRecorded')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/50">
                {sessions.map((session) => (
                  <tr key={session.id} className="text-gray-300">
                    <td className="py-2 pr-4 whitespace-nowrap">{formatDateTime(session.startedAt, locale)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{formatDateTime(session.endedAt, locale)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{formatDuration(session.durationSeconds)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">
                      {session.peakBitrate ? `${session.peakBitrate} kbps` : '--'}
                    </td>
                    <td className="py-2 pr-4 whitespace-nowrap">{session.peakViewers ?? '--'}</td>
                    <td className="py-2 whitespace-nowrap">
                      {session.recorded ? (
                        <Badge tone="info">{t('streaming.recordedBadge')}</Badge>
                      ) : (
                        <span className="text-gray-500">--</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </div>

      {/* Delete */}
      <div className="rounded-lg border border-red-900/50 bg-gray-900 p-4">
        <h2 className="text-lg font-semibold text-red-400 mb-2">{t('streaming.dangerTitle')}</h2>
        <p className="text-sm text-gray-400 mb-3">
          {t('streaming.dangerBody')}
        </p>
        {!confirmDelete ? (
          <button
            onClick={() => setConfirmDelete(true)}
            className="rounded-md bg-red-600/20 px-4 py-2 text-sm text-red-400 hover:bg-red-600/30"
          >
            {t('streaming.terminateBtn')}
          </button>
        ) : (
          <div className="flex items-center gap-3">
            <p className="text-sm text-gray-400">{t('streaming.confirmPrompt')}</p>
            <button
              onClick={handleDelete}
              disabled={deleting}
              className="rounded-md bg-red-600 px-4 py-2 text-sm text-white hover:bg-red-700 disabled:opacity-50"
            >
              {deleting ? t('streaming.terminating') : t('streaming.confirmTerminate')}
            </button>
            <button
              onClick={() => setConfirmDelete(false)}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700"
            >
              {t('streaming.cancel')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
