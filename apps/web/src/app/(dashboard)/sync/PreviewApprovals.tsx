'use client'
import { useCallback, useEffect, useState } from 'react'
import { useApi, type PreviewApproval } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { hoursLeft, shortWallet } from '@/lib/preview-editing'

/** Local previews the owner allowed to edit this scene (24 hours each), each with a way to turn it off. Hidden when there are none. */
export function PreviewApprovals({ sceneId }: { sceneId: string }) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [approvals, setApprovals] = useState<PreviewApproval[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.preview.list(sceneId)
      setApprovals(res.approvals)
      setError(null)
    } catch (err: any) {
      // Someone who can't edit the scene sees no section at all
      setApprovals([])
      setError(err?.status === 403 ? null : t('sceneEd.preview.loadFailed'))
    }
    // useApi() returns new functions every render; reload when the scene or session changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId, token])
  useEffect(() => { load() }, [load])

  const turnOff = async (id: string) => {
    setBusyId(id)
    setError(null)
    try {
      await api.preview.revoke(sceneId, id)
      await load()
    } catch {
      setError(t('sceneEd.preview.turnOffFailed'))
    } finally {
      setBusyId(null)
    }
  }

  if (approvals.length === 0 && !error) return null
  const now = new Date()
  return (
    <section className="mt-8 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <h2 className="text-sm font-medium text-gray-300">{t('sceneEd.preview.title')}</h2>
      <p className="mb-3 text-xs text-gray-400">{t('sceneEd.preview.desc')}</p>
      {error && <p role="alert" className="mb-3 rounded-md border border-red-700 bg-red-900/50 px-4 py-2 text-sm text-red-300">{error}</p>}
      <ul className="divide-y divide-gray-800">
        {approvals.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
            <span className="min-w-0 text-gray-200">
              {/* The label is text the preview reported: plain text only */}
              <span className="block break-words">{t('sceneEd.preview.reportedBy', { label: a.label })}</span>
              <span className="text-xs text-gray-400">
                <span className="font-mono" title={a.wallet}>{shortWallet(a.wallet)}</span>
                {' · '}
                {t('sceneEd.preview.endsIn', { hours: hoursLeft(a.expiresAt, now) })}
              </span>
            </span>
            <button type="button" disabled={busyId === a.id} onClick={() => turnOff(a.id)}
              className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-50">
              {busyId === a.id ? t('sceneEd.preview.turningOff') : t('sceneEd.preview.turnOff')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
