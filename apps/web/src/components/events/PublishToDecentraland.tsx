'use client'
// Publish to Decentraland (LIV-90 part 3): what would be listed, what stops it, and a wallet-signed publish.
import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { getBrowserWallet } from '@/lib/auth'
import { dclChangedSummary, dclListingLine, dclModerationNotice, dclPublishedLine, dclSignedHeaders, dclSignedPatchHeaders, type DclPublishPrep } from '@/lib/dcl-events'
import { wizardErrorMessage } from '@/lib/wizard/run'
import { safeHttpUrl } from '@/lib/safe-url'
import { ArrowUpRightIcon } from '@/components/icons'

export function PublishToDecentraland({ eventId, refreshKey = 0, onPublished }: { eventId: string; refreshKey?: number; onPublished: () => void }) {
  const api = useApi()
  const [prep, setPrep] = useState<DclPublishPrep | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const load = useCallback(async () => {
    try { setPrep(await api.getDclPublish(eventId)) } catch { setPrep(null) }
  }, [api, eventId])
  useEffect(() => { void load() }, [load, refreshKey])

  const publish = async () => {
    setError(null)
    setNotice(null)
    const wallet = getBrowserWallet()
    if (!wallet) return setError('No browser wallet found. Install MetaMask or another Ethereum wallet, then try again.')
    setBusy(true)
    try {
      const { startSignSession } = await import('@/lib/dcl-sign')
      const session = await startSignSession(wallet)
      await api.publishToDcl(eventId, dclSignedHeaders((p) => session.sign(p)))
      await load()
      onPublished()
    } catch (err: any) {
      setError(err?.body?.message ?? wizardErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const pushUpdate = async () => {
    if (!prep?.published) return
    setError(null)
    setNotice(null)
    const wallet = getBrowserWallet()
    if (!wallet) return setError('No browser wallet found. Install MetaMask or another Ethereum wallet, then try again.')
    setBusy(true)
    try {
      const { startSignSession } = await import('@/lib/dcl-sign')
      const session = await startSignSession(wallet)
      const res = await api.updateDclEvent(eventId, dclSignedPatchHeaders(prep.published.externalId, (p) => session.sign(p)))
      setNotice(res.published.needsModeration ? 'Update pushed to Decentraland. Moderators will review it again.' : 'Update pushed to Decentraland.')
      await load()
      onPublished()
    } catch (err: any) {
      setError(err?.body?.message ?? wizardErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (!prep) return null
  const line = dclListingLine(prep)
  const publishedHref = safeHttpUrl(prep.published?.url)
  const update = prep.update ?? null
  const changedLine = dclChangedSummary(update)
  return (
    <section aria-labelledby="dcl-publish-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
      <h2 id="dcl-publish-heading" className="mb-1 text-lg font-semibold">Publish to Decentraland</h2>
      {prep.published ? (
        <div className="space-y-2">
          <p className="text-gray-300">
            {dclPublishedLine(prep.published)}{' '}
            {publishedHref && <a href={publishedHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2">See it <ArrowUpRightIcon size={12} /></a>}
          </p>
          {update && changedLine && (
            <div className="rounded-md border border-gray-800 bg-gray-950 p-3 space-y-2">
              <p className="text-gray-200">{changedLine}</p>
              <p className="text-xs text-gray-400">{dclModerationNotice(update)}</p>
              {update.problems.length > 0 ? (
                <ul className="list-disc space-y-1 pl-5 text-amber-300">{update.problems.map((p) => <li key={p}>{p}</li>)}</ul>
              ) : (
                <button type="button" disabled={busy} onClick={pushUpdate} className="rounded-md bg-blue-600 px-3 py-1.5 text-white hover:bg-blue-700 disabled:opacity-50">
                  {busy ? 'Waiting for your wallet…' : 'Sign and push update'}
                </button>
              )}
            </div>
          )}
          {notice && <p role="status" className="text-emerald-300">{notice}</p>}
          {error && <p role="alert" className="text-red-300">{error}</p>}
        </div>
      ) : (
        <>
          <p className="mb-2 text-gray-400">List this event on Decentraland's events calendar, signed with your own wallet. Decentraland's moderators approve new events; your wallet needs a Decentraland profile.</p>
          {line && <p className="mb-2 text-gray-200">{line}</p>}
          {prep.problems.length > 0 ? (
            <ul className="mb-2 list-disc space-y-1 pl-5 text-amber-300">{prep.problems.map((p) => <li key={p}>{p}</li>)}</ul>
          ) : (
            <button type="button" disabled={busy} onClick={publish} className="rounded-md bg-blue-600 px-3 py-1.5 text-white hover:bg-blue-700 disabled:opacity-50">{busy ? 'Waiting for your wallet…' : 'Sign and publish'}</button>
          )}
          {error && <p role="alert" className="mt-2 text-red-300">{error}</p>}
        </>
      )}
    </section>
  )
}
