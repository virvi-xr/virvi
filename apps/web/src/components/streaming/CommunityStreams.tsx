'use client'
// Community streams (LIV-163): share a stream for other venues to show when their screen is off air, see where yours
// stand, and browse the approved ones.
import { useCallback, useEffect, useState } from 'react'
import { COMMUNITY_CONSENT_TEXT, COMMUNITY_CONSENT_VERSION, COMMUNITY_LIMITS, COMMUNITY_RATINGS, outsideStreamProblem, type CommunityRating, type CommunityStreamListing } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { communityStatusLine, pendingFields, ratingLabel, shownInLine, watchingLine, type MyCommunityStream } from '@/lib/community-streams'
import { Badge } from '@/components/ui'

const field = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export function CommunityStreams({ servers }: { servers: Array<{ id: string; name: string; status?: string }> }) {
  const api = useApi()
  const [mine, setMine] = useState<MyCommunityStream[] | null>(null)
  const [all, setAll] = useState<CommunityStreamListing[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)

  const load = useCallback(async () => {
    try {
      const [m, a] = await Promise.all([api.myCommunityStreams(), api.listCommunityStreams()])
      setMine(m.streams)
      setAll(a.streams)
      setError(null)
    } catch (e: any) {
      setError(e?.body?.message ?? "Couldn't load community streams.")
    }
  }, [api])
  useEffect(() => { void load() }, [load])

  const withdraw = async (id: string) => {
    try { await api.withdrawCommunityStream(id); await load() } catch (e: any) { setError(e?.body?.message ?? 'Something went wrong.') }
  }

  return (
    <section aria-labelledby="community-heading" className="mt-10 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="community-heading" className="text-lg font-semibold">Community streams</h2>
          <p className="text-sm text-gray-400">Streams their creators share for other venues to show when their own screen is off air. Virvi reviews each one first.</p>
        </div>
        <button type="button" onClick={() => setSharing((s) => !s)} aria-expanded={sharing} className="rounded-md bg-gray-800 px-3 py-2 text-sm text-gray-100 hover:bg-gray-700">
          {sharing ? 'Cancel' : 'Share a stream'}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {sharing && <ShareForm servers={servers} onDone={() => { setSharing(false); void load() }} />}

      {mine && mine.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-medium text-gray-200">Your shared streams</h3>
          <ul className="space-y-2">
            {mine.map((s) => (
              <li key={s.id} className="rounded-lg border border-gray-800 bg-gray-900 px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-white">{s.name}</span>
                  <Badge tone={s.status === 'approved' ? 'success' : s.status === 'pending' || s.status === 'changes_requested' ? 'warning' : 'neutral'}>{s.status.replace('_', ' ')}</Badge>
                  {s.live && <Badge tone="danger">live</Badge>}
                  <span className="text-gray-400">{ratingLabel(s.rating)}</span>
                </div>
                <p className="mt-1 text-gray-300">{communityStatusLine(s)}</p>
                {s.pendingChanges && <p className="mt-1 text-xs text-gray-400">Waiting: {pendingFields(s.pendingChanges)}</p>}
                {shownInLine(s) && <p className="mt-1 text-xs text-gray-400">{shownInLine(s)}</p>}
                {watchingLine(s) && <p className="mt-1 text-xs text-gray-300">{watchingLine(s)}</p>}
                {s.status !== 'withdrawn' && s.status !== 'suspended' && (
                  <div className="mt-2 flex gap-2">
                    <EditButton stream={s} onDone={load} />
                    <button type="button" onClick={() => withdraw(s.id)} className="rounded-md px-2 py-1 text-red-400 hover:bg-red-500/10">Withdraw</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="mb-2 text-sm font-medium text-gray-200">Browse</h3>
        {all && all.length === 0 && <p className="text-sm text-gray-400">No community streams yet.</p>}
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {all?.map((s) => (
            <li key={s.id} className="flex gap-3 rounded-lg border border-gray-800 bg-gray-900 p-3 text-sm">
              {s.thumbnailUrl ? <img src={s.thumbnailUrl} alt="" className="h-16 w-28 shrink-0 rounded object-cover" /> : <div className="h-16 w-28 shrink-0 rounded border border-dashed border-gray-700" aria-hidden="true" />}
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2"><span className="font-medium text-white">{s.name}</span>{s.live && <Badge tone="danger">live</Badge>}</p>
                <p className="text-gray-400">{[s.creator, ratingLabel(s.rating), s.schedule].filter(Boolean).join(' · ')}</p>
                {s.description && <p className="mt-1 text-gray-300">{s.description}</p>}
              </div>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-gray-400">Soon you'll be able to add these to a screen's off-air list, so it plays the first one that's live.</p>
      </div>
    </section>
  )
}

function ShareForm({ servers, onDone }: { servers: Array<{ id: string; name: string; status?: string }>; onDone: () => void }) {
  const api = useApi()
  const usable = servers.filter((s) => s.status !== 'terminated')
  const [kind, setKind] = useState<'virvi' | 'outside'>(usable.length ? 'virvi' : 'outside')
  const [serverId, setServerId] = useState(usable[0]?.id ?? '')
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [thumbnailUrl, setThumbnailUrl] = useState('')
  const [rating, setRating] = useState<CommunityRating>('all')
  const [schedule, setSchedule] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (kind === 'outside') {
      const problem = outsideStreamProblem(url)
      if (problem) return setError(problem)
    }
    if (!agreed) return setError('Agree to the text below to share the stream.')
    setBusy(true)
    try {
      await api.submitCommunityStream({
        kind, ...(kind === 'virvi' ? { streamingServerId: serverId } : { url }),
        name, description, thumbnailUrl: thumbnailUrl || null, rating, schedule, consentVersion: COMMUNITY_CONSENT_VERSION,
      })
      onDone()
    } catch (err: any) {
      setError(err?.body?.message ?? "Couldn't share the stream. Try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
      <fieldset>
        <legend className="mb-1 text-gray-300">Which stream</legend>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2"><input type="radio" name="community-kind" checked={kind === 'virvi'} disabled={!usable.length} onChange={() => setKind('virvi')} /> One of my Virvi streams</label>
          <label className="flex items-center gap-2"><input type="radio" name="community-kind" checked={kind === 'outside'} onChange={() => setKind('outside')} /> An outside link (HLS, .m3u8)</label>
        </div>
      </fieldset>
      {kind === 'virvi' ? (
        <label className="block"><span className="mb-1 block text-gray-400">Stream</span>
          <select value={serverId} onChange={(e) => setServerId(e.target.value)} className={field}>
            {usable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      ) : (
        <label className="block"><span className="mb-1 block text-gray-400">Stream link</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/index.m3u8" className={field} />
        </label>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block text-gray-400">Name venues see</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={COMMUNITY_LIMITS.name} required className={field} />
        </label>
        <label className="block"><span className="mb-1 block text-gray-400">Content rating</span>
          <select value={rating} onChange={(e) => setRating(e.target.value as CommunityRating)} className={field}>
            {COMMUNITY_RATINGS.map((r) => <option key={r} value={r}>{ratingLabel(r)}</option>)}
          </select>
        </label>
        <label className="block"><span className="mb-1 block text-gray-400">When you usually stream</span>
          <input value={schedule} onChange={(e) => setSchedule(e.target.value)} maxLength={COMMUNITY_LIMITS.schedule} placeholder="Weeknights 9pm UTC" className={field} />
        </label>
        <label className="block"><span className="mb-1 block text-gray-400">Thumbnail link (optional)</span>
          <input value={thumbnailUrl} onChange={(e) => setThumbnailUrl(e.target.value)} placeholder="https://…" className={field} />
        </label>
      </div>
      <label className="block"><span className="mb-1 block text-gray-400">Short description</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={COMMUNITY_LIMITS.description} rows={2} className={field} />
      </label>
      <label className="flex items-start gap-2 text-gray-300">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1" />
        <span>{COMMUNITY_CONSENT_TEXT}</span>
      </label>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <button type="submit" disabled={busy} className="rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-50">{busy ? 'Sending…' : 'Send for review'}</button>
    </form>
  )
}

function EditButton({ stream, onDone }: { stream: MyCommunityStream; onDone: () => void }) {
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(stream.name)
  const [description, setDescription] = useState(stream.description)
  const [schedule, setSchedule] = useState(stream.schedule)
  const [thumbnailUrl, setThumbnailUrl] = useState(stream.thumbnailUrl ?? '')
  const [rating, setRating] = useState<CommunityRating>(stream.rating)
  const [error, setError] = useState<string | null>(null)
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="rounded-md bg-gray-800 px-2 py-1 text-gray-100 hover:bg-gray-700">Edit</button>
  const save = async () => {
    setError(null)
    try {
      await api.editCommunityStream(stream.id, { name, description, schedule, thumbnailUrl: thumbnailUrl || null, rating })
      setOpen(false)
      onDone()
    } catch (e: any) {
      setError(e?.body?.message ?? "Couldn't save.")
    }
  }
  return (
    <div className="w-full space-y-2 rounded-md border border-gray-800 p-3">
      <p className="text-xs text-gray-400">Edits go back to Virvi for review{stream.status === 'approved' ? '; venues keep seeing the approved version until then' : ''}.</p>
      <label className="block"><span className="mb-1 block text-gray-400">Name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={COMMUNITY_LIMITS.name} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">Description</span><input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={COMMUNITY_LIMITS.description} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">When you usually stream</span><input value={schedule} onChange={(e) => setSchedule(e.target.value)} maxLength={COMMUNITY_LIMITS.schedule} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">Thumbnail link</span><input value={thumbnailUrl} onChange={(e) => setThumbnailUrl(e.target.value)} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">Content rating</span>
        <select value={rating} onChange={(e) => setRating(e.target.value as CommunityRating)} className={field}>
          {COMMUNITY_RATINGS.map((r) => <option key={r} value={r}>{ratingLabel(r)}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={save} className="rounded-md bg-blue-600 px-3 py-1 text-white hover:bg-blue-700">Send for review</button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-md px-3 py-1 text-gray-300 hover:text-white">Cancel</button>
      </div>
    </div>
  )
}
