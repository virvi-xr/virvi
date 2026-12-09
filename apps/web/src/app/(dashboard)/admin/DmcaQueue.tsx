'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { dmcaStatusLabel, type AdminDmcaQueue } from '@/lib/dmca'
import { safeHttpUrl } from '@/lib/safe-url'
import { ConfirmAction } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'

/** Admin moderation queue for DMCA takedown notices, counter-notices & repeat-infringer strikes (LIV-35). */
export default function DmcaQueue() {
  const api = useApi()
  const { t } = useI18n()
  const apiRef = useRef(api)
  apiRef.current = api
  const [data, setData] = useState<AdminDmcaQueue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [targetType, setTargetType] = useState<Record<string, string>>({})
  const [targetId, setTargetId] = useState<Record<string, string>>({})
  const [targetEmail, setTargetEmail] = useState<Record<string, string>>({})
  const [counterNotes, setCounterNotes] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    try {
      setData(await apiRef.current.getAdminDmca())
      setError(null)
    } catch (e: any) {
      setError(e?.message ?? t('admin.dmcaLoadErr'))
    }
  }, [t])
  useEffect(() => { void load() }, [load])

  const decideNotice = async (id: string, decision: 'uphold' | 'dismiss') => {
    setBusy(id)
    setError(null)
    try {
      await api.decideAdminDmcaNotice(id, decision, {
        targetType: targetType[id] || undefined,
        targetId: targetId[id]?.trim() || undefined,
        targetUserEmail: targetEmail[id]?.trim() || undefined,
        adminNotes: notes[id]?.trim() || undefined,
      })
      await load()
    } catch (e: any) {
      setError(e?.body?.message ?? e?.message ?? t('admin.dmcaActionFailed'))
    } finally {
      setBusy(null)
    }
  }

  const decideCounter = async (id: string, decision: 'forward' | 'restore' | 'reject') => {
    setBusy(id)
    setError(null)
    try {
      await api.decideAdminDmcaCounterNotice(id, decision, counterNotes[id]?.trim() || undefined)
      await load()
    } catch (e: any) {
      setError(e?.body?.message ?? e?.message ?? t('admin.dmcaActionFailed'))
    } finally {
      setBusy(null)
    }
  }

  const openNotices = (data?.notices ?? []).filter((n) => n.status === 'open')
  const openCounters = (data?.counterNotices ?? []).filter((c) => c.status === 'pending' || c.status === 'forwarded')

  return (
    <section className="mt-8 rounded-lg border border-gray-800 bg-gray-900 p-5" aria-labelledby="dmca-queue-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="dmca-queue-heading" className="text-sm font-medium text-white">{t('admin.dmcaHeading')}</h2>
        <span className="text-xs text-gray-400">
          {openNotices.length === 1 ? t('admin.dmcaOpenNoticeOne', { count: openNotices.length }) : t('admin.dmcaOpenNoticeMany', { count: openNotices.length })} · {openCounters.length === 1 ? t('admin.dmcaCounterOne', { count: openCounters.length }) : t('admin.dmcaCounterMany', { count: openCounters.length })}
        </span>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}

      {data && openNotices.length === 0 && (
        <p className="mt-2 text-sm text-gray-400">{t('admin.dmcaNoOpen')}</p>
      )}
      {openNotices.length > 0 && (
        <ul className="mt-3 space-y-4">
          {openNotices.map((n) => (
            <li key={n.id} className="rounded-md border border-gray-800 bg-gray-950 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-white">
                  <span className="font-mono text-amber-300">{n.caseNumber}</span> — {n.claimantName}
                  {n.claimantOrganization ? <span className="text-gray-400"> ({n.claimantOrganization})</span> : null}
                </p>
                <span className="text-xs text-gray-400">{new Date(n.createdAt).toLocaleString()}</span>
              </div>
              <p className="mt-1 text-xs text-gray-400">{n.claimantEmail} · {n.claimantAddress}</p>
              <p className="mt-2 whitespace-pre-wrap text-gray-200">{n.workDescription}</p>
              <ul className="mt-2 list-disc pl-5 text-xs text-blue-300">
                {n.infringingUrls.map((u) => {
                  const safe = safeHttpUrl(u)
                  return (
                    <li key={u}>
                      {safe ? <a href={safe} target="_blank" rel="noreferrer" className="underline underline-offset-2">{u}</a> : u}
                    </li>
                  )
                })}
              </ul>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="block text-xs text-gray-400">
                  {t('admin.dmcaTargetType')}
                  <select
                    value={targetType[n.id] ?? ''}
                    onChange={(e) => setTargetType({ ...targetType, [n.id]: e.target.value })}
                    className="mt-1 w-full rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-xs text-white"
                  >
                    <option value="">{t('admin.dmcaTargetOther')}</option>
                    <option value="asset">{t('admin.dmcaTargetAsset')}</option>
                    <option value="event">{t('admin.dmcaTargetEvent')}</option>
                    <option value="scene">{t('admin.dmcaTargetScene')}</option>
                    <option value="media">{t('admin.dmcaTargetMedia')}</option>
                  </select>
                </label>
                <label className="block text-xs text-gray-400">
                  {t('admin.dmcaTargetId')}
                  <input
                    value={targetId[n.id] ?? ''}
                    onChange={(e) => setTargetId({ ...targetId, [n.id]: e.target.value })}
                    className="mt-1 w-full rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-xs text-white"
                  />
                </label>
                <label className="block text-xs text-gray-400">
                  {t('admin.dmcaTargetEmail')}
                  <input
                    type="email"
                    value={targetEmail[n.id] ?? ''}
                    onChange={(e) => setTargetEmail({ ...targetEmail, [n.id]: e.target.value })}
                    className="mt-1 w-full rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-xs text-white"
                  />
                </label>
              </div>
              <label className="mt-2 block text-xs text-gray-400">
                {t('admin.dmcaAdminNotes')}
                <input
                  value={notes[n.id] ?? ''}
                  onChange={(e) => setNotes({ ...notes, [n.id]: e.target.value })}
                  className="mt-1 w-full rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-xs text-white"
                />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <ConfirmAction
                  prompt={t('admin.dmcaUpholdPrompt', { caseNumber: n.caseNumber })}
                  confirmLabel={t('admin.dmcaUpholdBtn')}
                  danger
                  disabled={busy === n.id}
                  onConfirm={() => decideNotice(n.id, 'uphold')}
                >
                  <button type="button" disabled={busy === n.id} className="rounded-md bg-red-600 px-3 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50">
                    {t('admin.dmcaUpholdBtn')}
                  </button>
                </ConfirmAction>
                <button
                  type="button"
                  disabled={busy === n.id}
                  onClick={() => decideNotice(n.id, 'dismiss')}
                  className="rounded-md border border-gray-700 px-3 py-1 text-xs text-gray-200 hover:border-gray-500 disabled:opacity-50"
                >
                  {t('admin.dismiss')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {openCounters.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-medium text-white">{t('admin.dmcaActiveCounters')}</h3>
          <ul className="mt-2 space-y-3">
            {openCounters.map((c) => (
              <li key={c.id} className="rounded-md border border-gray-800 bg-gray-950 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-white">
                    <span className="font-mono text-blue-300">{c.caseNumber ?? c.noticeId}</span> — {c.respondentName} ({c.respondentEmail})
                  </p>
                  <span className="text-xs text-gray-400">{dmcaStatusLabel(c.status)}</span>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-gray-200">{c.goodFaithStatement}</p>
                <label className="mt-2 block text-xs text-gray-400">
                  {t('admin.dmcaAdminNotes')}
                  <input
                    value={counterNotes[c.id] ?? ''}
                    onChange={(e) => setCounterNotes({ ...counterNotes, [c.id]: e.target.value })}
                    className="mt-1 w-full rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-xs text-white"
                  />
                </label>
                <div className="mt-3 flex flex-wrap gap-2">
                  {c.status === 'pending' && (
                    <button
                      type="button"
                      disabled={busy === c.id}
                      onClick={() => decideCounter(c.id, 'forward')}
                      className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      {t('admin.dmcaForwardBtn')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy === c.id}
                    onClick={() => decideCounter(c.id, 'restore')}
                    className="rounded-md bg-emerald-700 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
                  >
                    {t('admin.dmcaRestoreBtn')}
                  </button>
                  <button
                    type="button"
                    disabled={busy === c.id}
                    onClick={() => decideCounter(c.id, 'reject')}
                    className="rounded-md border border-gray-700 px-3 py-1 text-xs text-gray-200 hover:border-gray-500 disabled:opacity-50"
                  >
                    {t('admin.reject')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
