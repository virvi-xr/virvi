'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import type { BeatChain } from '@virvixr/shared'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { PageHeader, Skeleton } from '@/components/ui'
import { AdminBeatsView } from '@/components/beats/AdminBeats'
import { BEATS_OFF, adminError, clearPause, giveUp, loadAdminBeats, retryFailed, type AdminBeatsOverview } from '@/lib/admin-beats'
import { useI18n } from '@/lib/i18n/context'

/** Admin: the BEAT minters, claims and transactions (LIV-11). */
export default function AdminBeatsPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t } = useI18n()
  const [data, setData] = useState<AdminBeatsOverview | 'off' | null>(null)
  const [error, setError] = useState<{ message: string; code: string | null } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => { loadAdminBeats(api).then(setData, (e) => setError(adminError(e))) }, [api])
  useEffect(() => { if (user?.role === 'admin') load() }, [user?.role, load])

  if (user?.role !== 'admin') return <p className="text-gray-400">{t('admin.accessRequired')}</p>

  const run = async (act: () => Promise<string | void>) => {
    setBusy(true); setError(null); setNote(null)
    try { const msg = await act(); if (msg) setNote(msg); load() } catch (e) { setError(adminError(e)) }
    setBusy(false)
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader crumbs={[t('admin.crumbSystem'), { label: t('admin.crumbAdmin'), href: '/admin' }, t('admin.linkBeats')]} title={t('admin.linkBeats')}
        subtitle={<p className="max-w-2xl">{t('admin.beatsSubtitle')}</p>}
        actions={<Link href="/admin/beats/reissue" className="rounded-md border border-gray-700 px-3 py-1.5 text-sm hover:border-gray-500">{t('admin.beatsReissueLink')}</Link>} />
      {error && (
        <div role="alert" className="text-sm text-red-400">
          <p>{error.message}</p>
          {error.code && <p className="text-xs text-gray-400">{t('admin.codeLabel', { code: error.code })}</p>}
        </div>
      )}
      {note && <p role="status" className="text-sm text-gray-300">{note}</p>}
      {data === null ? (!error && <Skeleton rows={3} />)
        : data === 'off' ? <p className="text-sm text-gray-400">{BEATS_OFF}</p>
        : <AdminBeatsView data={data} busy={busy}
            onRetry={(beatId) => run(() => retryFailed(api, beatId))}
            onClearPause={(chain: BeatChain) => run(() => clearPause(api, chain))}
            onGiveUp={(beatId) => run(() => giveUp(api, beatId))} />}
    </div>
  )
}
