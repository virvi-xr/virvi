'use client'

import { useEffect, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { Skeleton } from '@/components/ui'
import { adminActionMessage } from '@/lib/studio'
import { secondsLabel, type FirstReplyStats } from '@/lib/studio-wait'
import { useI18n } from '@/lib/i18n/context'

/** How long prompts wait for the agent's first progress line, over the last 50 timed prompts. */
export default function FirstReply() {
  const api = useApi()
  const { t } = useI18n()
  const apiRef = useRef(api)
  apiRef.current = api
  const [d, setD] = useState<FirstReplyStats | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    apiRef.current.getAdminStudioFirstReply().then(setD).catch((e) => setError(adminActionMessage(e)))
  }, [])

  const machines = [
    { key: 'created', label: t('adminStudio.mCreated') },
    { key: 'started', label: t('adminStudio.mStarted') },
    { key: 'running', label: t('adminStudio.mRunning') },
  ] as const
  const steps = [
    { key: 'taken', label: t('adminStudio.sTaken') },
    { key: 'boot', label: t('adminStudio.sBoot') },
    { key: 'screening', label: t('adminStudio.sScreening') },
    { key: 'building', label: t('adminStudio.sBuilding') },
    { key: 'firstProgress', label: t('adminStudio.sFirstProgress') },
    { key: 'done', label: t('adminStudio.sDone') },
  ] as const

  return (
    <section aria-labelledby="first-reply-title" className="mt-10">
      <h2 id="first-reply-title" className="mb-1 text-lg font-semibold">{t('adminStudio.firstReplyHeading')}</h2>
      <p className="mb-3 text-sm text-gray-400">
        {t('adminStudio.firstReplyDesc', { jobs: d ? t('adminStudio.firstReplyJobs', { count: d.jobs }) : '' })}
      </p>
      {error && <p className="mb-3 text-sm text-red-400" role="alert">{error}</p>}
      {!d ? (error ? null : <Skeleton rows={1} className="h-16" />) : d.jobs === 0 ? (
        <p className="text-sm text-gray-500">{t('adminStudio.noTimedPrompts')}</p>
      ) : (
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
          <p className="text-gray-200">
            {t('adminStudio.medianP90', { median: secondsLabel(d.firstReply.median), p90: secondsLabel(d.firstReply.p90) })}
            <span className="text-gray-500">{t('adminStudio.promptsParen', { count: d.firstReply.jobs })}</span>
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[20rem] text-left text-xs">
              <thead className="text-gray-500">
                <tr><th className="py-1 pr-3 font-normal">{t('adminStudio.colMachine')}</th><th className="py-1 pr-3 font-normal">{t('adminStudio.gcPrompts')}</th><th className="py-1 pr-3 font-normal">{t('adminStudio.colMedian')}</th><th className="py-1 font-normal">{t('adminStudio.colP90')}</th></tr>
              </thead>
              <tbody className="text-gray-300">
                {machines.map((m) => (
                  <tr key={m.key} className="border-t border-gray-800">
                    <td className="py-1 pr-3">{m.label}</td>
                    <td className="py-1 pr-3 tabular-nums">{d.byMachine[m.key].jobs}</td>
                    <td className="py-1 pr-3 tabular-nums">{secondsLabel(d.byMachine[m.key].median)}</td>
                    <td className="py-1 tabular-nums">{secondsLabel(d.byMachine[m.key].p90)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-gray-500">{t('adminStudio.medianStepsLabel')}</p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-300">
            {steps.map((s) => <li key={s.key}>{s.label}: <span className="tabular-nums">{secondsLabel(d.steps[s.key])}</span></li>)}
          </ul>
        </div>
      )}
    </section>
  )
}
