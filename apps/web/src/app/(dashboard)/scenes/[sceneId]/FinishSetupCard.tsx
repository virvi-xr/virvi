'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { FINISH_SETUP_SNIPPET, needsFinishSetup } from '@/lib/finish-setup'

/** Shown while a scene has no Decentraland destination (and isn't linked to Hyperfy or Second Life): link a place, then call createVirvi() with no scene id.
 *  Reads the list itself so that someone who can't see it (or a failed load) gets no card rather than a wrong one. */
export function FinishSetupCard({ sceneId }: { sceneId: string }) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [show, setShow] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    api.getSceneDclDestinations(sceneId)
      .then((r) => { if (live) setShow(needsFinishSetup(r.destinations, r.otherPlatforms ?? [], r.linkedLocations ?? [])) })
      .catch(() => { if (live) setShow(false) })
    return () => { live = false }
    // useApi() returns new functions every render; reload when the scene or session changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId, token])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(FINISH_SETUP_SNIPPET)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard blocked: the snippet is on screen to select
    }
  }
  if (!show) return null
  return (
    <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 p-4 text-sm text-blue-100">
      <h2 className="font-medium text-white">{t('sceneEd.finish.title')}</h2>
      <p className="mt-1 text-blue-100/90">{t('sceneEd.finish.desc')}</p>
      <ol className="mt-3 list-decimal space-y-3 pl-5">
        <li>
          <span>{t('sceneEd.finish.step1')}</span>{' '}
          <Link href={`/sync?scene=${encodeURIComponent(sceneId)}`} className="ml-1 inline-block rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700">
            {t('sceneEd.finish.step1Cta')}
          </Link>
        </li>
        <li>
          <p>{t('sceneEd.finish.step2')}</p>
          <div className="mt-2 flex items-start gap-2">
            <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border border-gray-800 bg-gray-950 p-3 font-mono text-xs text-gray-200">{FINISH_SETUP_SNIPPET}</pre>
            <button type="button" onClick={copy} className="shrink-0 rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700">
              {copied ? t('sceneEd.finish.copied') : t('sceneEd.finish.copy')}
            </button>
          </div>
        </li>
      </ol>
    </div>
  )
}
