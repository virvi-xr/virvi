'use client'
/**
 * Admin review queue for community-submitted worlds / metaverses (LIV-289).
 * Approving a submission sets verified = true so it joins the global dropdown for everyone.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { PLATFORM_CATEGORY_LABELS, type MetaversePlatform } from '@/lib/event-locations'
import { safeHttpUrl } from '@/lib/safe-url'
import { ConfirmAction } from '@/components/ui'

export default function PlatformsReview() {
  const api = useApi()
  const apiRef = useRef(api)
  apiRef.current = api
  const [pending, setPending] = useState<MetaversePlatform[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const { platforms } = await apiRef.current.getPlatforms(true)
      setPending(platforms.filter((p) => !p.verified))
      setError(null)
    } catch (e: any) {
      setError(e?.message ?? 'Could not load world submissions')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const approve = async (id: string) => {
    setBusyId(id)
    setError(null)
    try {
      await api.updatePlatform(id, { verified: true })
      await load()
    } catch (e: any) {
      setError(e?.body?.message ?? 'Could not approve world')
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (id: string) => {
    setBusyId(id)
    setError(null)
    try {
      await api.deletePlatform(id)
      await load()
    } catch (e: any) {
      setError(e?.body?.message ?? 'Could not remove world')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="mt-8 rounded-lg border border-gray-800 bg-gray-900 p-5" aria-labelledby="platforms-review-heading">
      <h2 id="platforms-review-heading" className="text-sm font-medium text-white">Submitted worlds &amp; metaverses</h2>
      <p className="mt-1 text-xs text-gray-400">
        Community-added worlds are usable by their submitter immediately. Approving one promotes it into the global World / Metaverse dropdown for everyone.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      {pending && pending.length === 0 && <p className="mt-3 text-sm text-gray-400">No pending world submissions.</p>}
      <ul className="mt-3 space-y-3">
        {pending?.map((p) => {
          const href = safeHttpUrl(p.homepageUrl)
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/60 p-3 text-sm">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ backgroundColor: p.accentColor || '#60a5fa' }}
                    aria-hidden="true"
                  />
                  <span className="font-medium text-white">{p.name}</span>
                  <span className="text-xs text-gray-400">({PLATFORM_CATEGORY_LABELS[p.category] ?? p.category})</span>
                </div>
                {href && (
                  <a href={href} target="_blank" rel="noreferrer" className="block truncate text-xs text-blue-300 underline underline-offset-2 hover:text-blue-200">
                    {href}
                  </a>
                )}
                {p.joinHint && <p className="text-xs text-gray-500">Hint: {p.joinHint}</p>}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyId === p.id}
                  onClick={() => void approve(p.id)}
                  className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  Approve globally
                </button>
                <ConfirmAction
                  prompt={`Delete "${p.name}" submission?`}
                  confirmLabel="Delete"
                  danger
                  disabled={busyId === p.id}
                  onConfirm={() => void remove(p.id)}
                  className="rounded-md border border-red-800/60 px-3 py-1.5 text-xs text-red-300 hover:bg-red-950/40 disabled:opacity-50"
                >
                  Reject
                </ConfirmAction>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
