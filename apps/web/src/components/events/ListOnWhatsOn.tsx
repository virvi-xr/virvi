'use client'
// List on What's on (LIV-244): put a Virvi event on the public board, with where it is and a Go there link.
import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { safeHttpUrl } from '@/lib/safe-url'
import { listingWhere, type EventListing } from '@/lib/whats-on'
import { ArrowUpRightIcon } from '@/components/icons'

const field = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export function ListOnWhatsOn({ eventId, refreshKey = 0 }: { eventId: string; refreshKey?: number }) {
  const api = useApi()
  const [state, setState] = useState<EventListing | null>(null)
  const [goUrl, setGoUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      const s = await api.getEventListing(eventId)
      setState(s)
      setGoUrl(s.goUrl ?? '')
    } catch { setState(null) }
  }, [api, eventId])
  useEffect(() => { void load() }, [load, refreshKey])

  const save = async (body: { listed?: boolean; goUrl?: string }) => {
    setBusy(true)
    setError(null)
    const before = state
    // The box shows the change at once; it goes back if saving fails
    if (body.listed !== undefined && state) setState({ ...state, listed: body.listed })
    try {
      const s = await api.setEventListing(eventId, body)
      setState(s)
      setGoUrl(s.goUrl ?? '')
    } catch (err: any) {
      if (before) setState(before)
      setError(err?.body?.message ?? "Couldn't save that.")
    } finally {
      setBusy(false)
    }
  }

  if (!state) return null
  const where = listingWhere(state.place)
  return (
    <section aria-labelledby="whats-on-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
      <h2 id="whats-on-heading" className="mb-1 text-lg font-semibold">List on What's on</h2>
      <p className="mb-3 text-gray-400">
        Show this event on <a href="/whats-on/" className="text-blue-300 underline underline-offset-2">What's on</a>, Virvi's public board of events across virtual worlds.
        Anyone can see its name, description, times, where it is and your display name.
      </p>
      <label className="flex items-center gap-2 text-gray-200">
        <input type="checkbox" checked={state.listed} disabled={busy} onChange={(e) => void save({ listed: e.target.checked })} />
        List this event publicly
      </label>
      <p className="mt-3 text-gray-300">{where}</p>
      <form className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void save({ goUrl }) }}>
        <label className="block flex-1">
          <span className="mb-1 block text-gray-400">Where people go (optional)</span>
          <input type="url" value={goUrl} onChange={(e) => setGoUrl(e.target.value)} placeholder="https://myworld.example.com" className={field} />
        </label>
        <button type="submit" disabled={busy || goUrl === (state.goUrl ?? '')} className="rounded-md border border-gray-700 px-3 py-2 text-gray-200 hover:border-gray-500 disabled:opacity-50">Save address</button>
      </form>
      <p className="mt-1 text-xs text-gray-400">For a Hyperfy world you run yourself, or anywhere Virvi can't tell from the event's scenes. It replaces Go there.</p>
      {state.listed && state.problems.length > 0 && (
        <div className="mt-3 text-amber-300">
          <p>Not on the board yet:</p>
          <ul className="list-disc space-y-1 pl-5">{state.problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}
      {(() => {
        const publicHref = safeHttpUrl(state.publicUrl)
        return publicHref ? (
          <p className="mt-3 text-green-300">
            On What's on (it can take a minute to appear).{' '}
            <a href={publicHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2">See it <ArrowUpRightIcon size={12} /></a>
          </p>
        ) : null
      })()}
      {error && <p role="alert" className="mt-2 text-red-300">{error}</p>}
    </section>
  )
}
