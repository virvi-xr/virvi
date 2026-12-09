'use client'
// Community streams (LIV-163): share a stream for other venues to show when their screen is off air, see where yours
// stand, and browse the approved ones.
import { useCallback, useEffect, useState } from 'react'
import { COMMUNITY_CONSENT_TEXT, COMMUNITY_CONSENT_VERSION, COMMUNITY_LIMITS, COMMUNITY_RATINGS, outsideStreamProblem, type CommunityRating, type CommunityStreamListing } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { pendingFields, type MyCommunityStream } from '@/lib/community-streams'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { Badge } from '@/components/ui'

const field = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export function CommunityStreams({ servers }: { servers: Array<{ id: string; name: string; status?: string }> }) {
  const { t } = useI18n()
  const api = useApi()
  const [mine, setMine] = useState<MyCommunityStream[] | null>(null)
  const [all, setAll] = useState<CommunityStreamListing[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)

  const localizedRating = (r: CommunityRating) => t(`communityStreams.rating.${r}` as MessageKey)
  const localizedStatus = (s: MyCommunityStream['status']) => t(`communityStreams.status.${s}` as MessageKey)
  const localizedStatusLine = (s: Pick<MyCommunityStream, 'status' | 'pendingChanges' | 'reviewNote'>) => {
    const note = s.reviewNote ? `: ${s.reviewNote}` : '.'
    switch (s.status) {
      case 'pending': return t('communityStreams.linePending')
      case 'approved': return s.pendingChanges ? t('communityStreams.lineApprovedPendingEdit') : t('communityStreams.lineApproved')
      case 'changes_requested': return t('communityStreams.lineChangesRequested', { note })
      case 'rejected': return t('communityStreams.lineRejected', { note })
      case 'suspended': return t('communityStreams.lineSuspended', { note })
      case 'withdrawn': return t('communityStreams.lineWithdrawn')
    }
  }
  const localizedShownIn = (s: Pick<MyCommunityStream, 'status' | 'shownIn'>): string | null => {
    if (s.status !== 'approved') return null
    const names = s.shownIn ?? []
    if (!names.length) return t('communityStreams.noVenueLists')
    const shown = names.slice(0, 3)
    const more = names.length - shown.length
    const list = more
      ? t('communityStreams.andMore', { shown: shown.join(', '), more })
      : shown.join(', ')
    return t('communityStreams.listedByScreens', { list })
  }
  const localizedWatching = (s: Pick<MyCommunityStream, 'watching'>): string | null => {
    const w = s.watching
    if (!w || !w.venues) return null
    const people = w.people === 1 ? t('communityStreams.watchingOnePerson') : t('communityStreams.watchingManyPeople', { count: w.people })
    const venues = w.venues === 1 ? t('communityStreams.watchingOneVenue') : t('communityStreams.watchingManyVenues', { count: w.venues })
    return t('communityStreams.watchingLine', { people, venues })
  }

  const load = useCallback(async () => {
    try {
      const [m, a] = await Promise.all([api.myCommunityStreams(), api.listCommunityStreams()])
      setMine(m.streams)
      setAll(a.streams)
      setError(null)
    } catch (e: any) {
      setError(e?.body?.message ?? t('communityStreams.loadError'))
    }
  }, [api, t])
  useEffect(() => { void load() }, [load])

  const withdraw = async (id: string) => {
    try { await api.withdrawCommunityStream(id); await load() } catch (e: any) { setError(e?.body?.message ?? t('communityStreams.genericError')) }
  }

  return (
    <section aria-labelledby="community-heading" className="mt-10 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="community-heading" className="text-lg font-semibold">{t('communityStreams.title')}</h2>
          <p className="text-sm text-gray-400">{t('communityStreams.subtitle')}</p>
        </div>
        <button type="button" onClick={() => setSharing((s) => !s)} aria-expanded={sharing} className="rounded-md bg-gray-800 px-3 py-2 text-sm text-gray-100 hover:bg-gray-700">
          {sharing ? t('streaming.cancel') : t('communityStreams.shareBtn')}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {sharing && <ShareForm servers={servers} onDone={() => { setSharing(false); void load() }} />}

      {mine && mine.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-medium text-gray-200">{t('communityStreams.yoursTitle')}</h3>
          <ul className="space-y-2">
            {mine.map((s) => {
              const shown = localizedShownIn(s)
              const watching = localizedWatching(s)
              return (
              <li key={s.id} className="rounded-lg border border-gray-800 bg-gray-900 px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-white">{s.name}</span>
                  <Badge tone={s.status === 'approved' ? 'success' : s.status === 'pending' || s.status === 'changes_requested' ? 'warning' : 'neutral'}>{localizedStatus(s.status)}</Badge>
                  {s.live && <Badge tone="danger">{t('communityStreams.liveBadge')}</Badge>}
                  <span className="text-gray-400">{localizedRating(s.rating)}</span>
                </div>
                <p className="mt-1 text-gray-300">{localizedStatusLine(s)}</p>
                {s.pendingChanges && <p className="mt-1 text-xs text-gray-400">{t('communityStreams.waitingFields', { fields: pendingFields(s.pendingChanges) })}</p>}
                {shown && <p className="mt-1 text-xs text-gray-400">{shown}</p>}
                {watching && <p className="mt-1 text-xs text-gray-300">{watching}</p>}
                {s.status !== 'withdrawn' && s.status !== 'suspended' && (
                  <div className="mt-2 flex gap-2">
                    <EditButton stream={s} onDone={load} />
                    <button type="button" onClick={() => withdraw(s.id)} className="rounded-md px-2 py-1 text-red-400 hover:bg-red-500/10">{t('communityStreams.withdrawBtn')}</button>
                  </div>
                )}
              </li>
              )
            })}
          </ul>
        </div>
      )}

      <div>
        <h3 className="mb-2 text-sm font-medium text-gray-200">{t('communityStreams.browseTitle')}</h3>
        {all && all.length === 0 && <p className="text-sm text-gray-400">{t('communityStreams.browseEmpty')}</p>}
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {all?.map((s) => (
            <li key={s.id} className="flex gap-3 rounded-lg border border-gray-800 bg-gray-900 p-3 text-sm">
              {s.thumbnailUrl ? <img src={s.thumbnailUrl} alt="" className="h-16 w-28 shrink-0 rounded object-cover" /> : <div className="h-16 w-28 shrink-0 rounded border border-dashed border-gray-700" aria-hidden="true" />}
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2"><span className="font-medium text-white">{s.name}</span>{s.live && <Badge tone="danger">{t('communityStreams.liveBadge')}</Badge>}</p>
                <p className="text-gray-400">{[s.creator, localizedRating(s.rating), s.schedule].filter(Boolean).join(' · ')}</p>
                {s.description && <p className="mt-1 text-gray-300">{s.description}</p>}
              </div>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-gray-400">{t('communityStreams.browseHint')}</p>
      </div>
    </section>
  )
}

function ShareForm({ servers, onDone }: { servers: Array<{ id: string; name: string; status?: string }>; onDone: () => void }) {
  const { t } = useI18n()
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
  const localizedRating = (r: CommunityRating) => t(`communityStreams.rating.${r}` as MessageKey)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (kind === 'outside') {
      const problem = outsideStreamProblem(url)
      if (problem) return setError(problem)
    }
    if (!agreed) return setError(t('communityStreams.errAgree'))
    setBusy(true)
    try {
      await api.submitCommunityStream({
        kind, ...(kind === 'virvi' ? { streamingServerId: serverId } : { url }),
        name, description, thumbnailUrl: thumbnailUrl || null, rating, schedule, consentVersion: COMMUNITY_CONSENT_VERSION,
      })
      onDone()
    } catch (err: any) {
      setError(err?.body?.message ?? t('communityStreams.errShare'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
      <fieldset>
        <legend className="mb-1 text-gray-300">{t('communityStreams.whichStream')}</legend>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2"><input type="radio" name="community-kind" checked={kind === 'virvi'} disabled={!usable.length} onChange={() => setKind('virvi')} /> {t('communityStreams.kindVirvi')}</label>
          <label className="flex items-center gap-2"><input type="radio" name="community-kind" checked={kind === 'outside'} onChange={() => setKind('outside')} /> {t('communityStreams.kindOutside')}</label>
        </div>
      </fieldset>
      {kind === 'virvi' ? (
        <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.streamLabel')}</span>
          <select value={serverId} onChange={(e) => setServerId(e.target.value)} className={field}>
            {usable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      ) : (
        <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.streamLinkLabel')}</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/index.m3u8" className={field} />
        </label>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.nameVenuesSee')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={COMMUNITY_LIMITS.name} required className={field} />
        </label>
        <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.contentRating')}</span>
          <select value={rating} onChange={(e) => setRating(e.target.value as CommunityRating)} className={field}>
            {COMMUNITY_RATINGS.map((r) => <option key={r} value={r}>{localizedRating(r)}</option>)}
          </select>
        </label>
        <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.scheduleLabel')}</span>
          <input value={schedule} onChange={(e) => setSchedule(e.target.value)} maxLength={COMMUNITY_LIMITS.schedule} placeholder={t('communityStreams.schedulePlaceholder')} className={field} />
        </label>
        <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.thumbOptional')}</span>
          <input value={thumbnailUrl} onChange={(e) => setThumbnailUrl(e.target.value)} placeholder="https://…" className={field} />
        </label>
      </div>
      <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.shortDesc')}</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={COMMUNITY_LIMITS.description} rows={2} className={field} />
      </label>
      <label className="flex items-start gap-2 text-gray-300">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1" />
        <span>{COMMUNITY_CONSENT_TEXT}</span>
      </label>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <button type="submit" disabled={busy} className="rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-50">{busy ? t('communityStreams.sending') : t('communityStreams.sendForReview')}</button>
    </form>
  )
}

function EditButton({ stream, onDone }: { stream: MyCommunityStream; onDone: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(stream.name)
  const [description, setDescription] = useState(stream.description)
  const [schedule, setSchedule] = useState(stream.schedule)
  const [thumbnailUrl, setThumbnailUrl] = useState(stream.thumbnailUrl ?? '')
  const [rating, setRating] = useState<CommunityRating>(stream.rating)
  const [error, setError] = useState<string | null>(null)
  const localizedRating = (r: CommunityRating) => t(`communityStreams.rating.${r}` as MessageKey)
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="rounded-md bg-gray-800 px-2 py-1 text-gray-100 hover:bg-gray-700">{t('communityStreams.editBtn')}</button>
  const save = async () => {
    setError(null)
    try {
      await api.editCommunityStream(stream.id, { name, description, schedule, thumbnailUrl: thumbnailUrl || null, rating })
      setOpen(false)
      onDone()
    } catch (e: any) {
      setError(e?.body?.message ?? t('communityStreams.saveError'))
    }
  }
  return (
    <div className="w-full space-y-2 rounded-md border border-gray-800 p-3">
      <p className="text-xs text-gray-400">{stream.status === 'approved' ? t('communityStreams.editReviewNoteApproved') : t('communityStreams.editReviewNote')}</p>
      <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.nameLabel')}</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={COMMUNITY_LIMITS.name} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.descLabel')}</span><input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={COMMUNITY_LIMITS.description} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.scheduleLabel')}</span><input value={schedule} onChange={(e) => setSchedule(e.target.value)} maxLength={COMMUNITY_LIMITS.schedule} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.thumbLabel')}</span><input value={thumbnailUrl} onChange={(e) => setThumbnailUrl(e.target.value)} className={field} /></label>
      <label className="block"><span className="mb-1 block text-gray-400">{t('communityStreams.contentRating')}</span>
        <select value={rating} onChange={(e) => setRating(e.target.value as CommunityRating)} className={field}>
          {COMMUNITY_RATINGS.map((r) => <option key={r} value={r}>{localizedRating(r)}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={save} className="rounded-md bg-blue-600 px-3 py-1 text-white hover:bg-blue-700">{t('communityStreams.sendForReview')}</button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-md px-3 py-1 text-gray-300 hover:text-white">{t('streaming.cancel')}</button>
      </div>
    </div>
  )
}
