'use client'
import { eventPresetLabel, eventPresetsFor, eventShowingLabel, eventShowingsFor, type EventPresetSchedule, type EventShowing, type ScenePresetOption } from '@/lib/event-presets'
import { presetDisplayName } from '@/lib/presets'
import { useApi, useDemoPrefix } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { useSearchParams, useRouter } from 'next/navigation'
import { useEffect, useRef, useState, Suspense } from 'react'
import Link from 'next/link'
import { EventShowChecklist } from '@/components/assistant/ShowChecklist'
import { ArrowUpRightIcon, CalendarIcon, ChevronDownIcon, PlusIcon } from '@/components/icons'
import { Badge, EmptyState, InlineDescription, PageHeader, PrimaryButton, RowMenu, SearchField, SelectField, Skeleton, type Tone } from '@/components/ui'
import { countLabel } from '@/lib/format'
import { dateParts, eventTiming, listEvents, type EventFilter, type EventSort, type EventTiming } from '@/lib/events'
import { parseEventCreatePrefill } from '@/lib/conversion-bridges'
import { Discover } from '@/components/events/Discover'
import { EventLiveConsole } from '@/components/events/EventLiveConsole'
import { EventReportView } from '@/components/events/EventReportView'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { LinkedListings } from '@/components/events/LinkedListings'
import { PublishToDecentraland } from '@/components/events/PublishToDecentraland'
import { SubmitElsewhere } from '@/components/events/SubmitElsewhere'
import { ListOnWhatsOn } from '@/components/events/ListOnWhatsOn'
import { EventCoverCard } from '@/components/events/EventCoverCard'
import { EventLocationsCard } from '@/components/events/EventLocationsCard'
import { CreateEventForm } from '@/components/events/CreateEventForm'
import type { EventLocationsBundle } from '@/lib/event-locations'
import {
  eventLiveHref,
  eventOverviewHref,
  eventReportHref,
  isOngoing,
  isStartingSoon,
  parseEventDetailTab,
  type EventDetailTab,
} from '@/lib/command-center'

export default function EventsPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <EventsContent />
    </Suspense>
  )
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** An event's page; `prefix` is `/demo` inside the demo. */
const eventHref = (id: string, prefix = '') => `${prefix}/events?id=${id}`

// ── Main Content ─────────────────────────────────────────────────────────────

function EventsContent() {
  const { token } = useAuth()
  const { t } = useI18n()
  const api = useApi()
  const prefix = useDemoPrefix()
  const searchParams = useSearchParams()
  const router = useRouter()
  const selectedEventId = searchParams.get('id')

  const [events, setEvents] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [showCreate, setShowCreate] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<EventFilter>('all')
  const [sort, setSort] = useState<EventSort>('start')
  const [error, setError] = useState<string | null>(null)

  // create form prefill
  const [prefillName, setPrefillName] = useState('')
  const [prefillDesc, setPrefillDesc] = useState('')
  const appliedPrefill = useRef(false)

  useEffect(() => {
    if (appliedPrefill.current) return
    const prefill = parseEventCreatePrefill(searchParams)
    if (!prefill) return
    appliedPrefill.current = true
    setShowCreate(true)
    if (prefill.name) setPrefillName(prefill.name)
    if (prefill.description) setPrefillDesc(prefill.description)
  }, [searchParams])

  useEffect(() => {
    if (!token) return
    api
      .getEvents()
      .then((data) => {
        setEvents(data.events)
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [token])

  const handleCreated = (event: any) => {
    setEvents((prev) => [event, ...prev])
    setPrefillName('')
    setPrefillDesc('')
    setShowCreate(false)
    router.push(eventHref(event.id, prefix))
  }

  const saveDescription = async (id: string, description: string) => {
    const { event } = await api.updateEvent(id, { description })
    setEvents((prev) => prev.map((e) => (e.id === id ? { ...e, description: event.description } : e)))
  }

  const deleteEvent = async (id: string) => {
    setError(null)
    try {
      await api.deleteEvent(id)
      setEvents((prev) => prev.filter((e) => e.id !== id))
    } catch {
      setError(t('eventsPage.errDelete'))
    }
  }

  // ── Detail view ────────────────────────────────────────────────────────────
  if (selectedEventId) {
    return (
      <div className="mx-auto max-w-7xl">
        <EventDetail
          eventId={selectedEventId}
          activeTab={parseEventDetailTab(searchParams.get('tab'))}
          onTabChange={(next) => {
            const href =
              next === 'live'
                ? eventLiveHref(selectedEventId, prefix)
                : next === 'report'
                  ? eventReportHref(selectedEventId, prefix)
                  : eventOverviewHref(selectedEventId, prefix)
            router.replace(href)
          }}
          onDeleted={() => {
            setEvents((prev) => prev.filter((e) => e.id !== selectedEventId))
            router.push(`${prefix}/events`)
          }}
        />
      </div>
    )
  }

  // ── List view ──────────────────────────────────────────────────────────────
  const shown = listEvents(events, query, filter, sort)

  // Your events, or Discover (LIV-90): what's on in other worlds; switched from the top Events pillar bar (?tab=discover)
  const discover = searchParams.get('tab') === 'discover'
  if (discover) {
    return (
      <div className="mx-auto max-w-7xl">
        <PageHeader
          crumbs={[t('eventsPage.crumbWorkspace'), { label: t('eventsPage.crumbEvents'), href: `${prefix}/events` }, t('eventsPage.crumbDiscover')]}
          title={t('eventsPage.crumbDiscover')}
          subtitle={t('eventsPage.discoverSubtitle')}
        />
        <Discover />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={[t('eventsPage.crumbWorkspace'), t('eventsPage.crumbEvents')]}
        title={t('eventsPage.crumbEvents')}
        count={loading ? undefined : countLabel(events.length)}
        subtitle={t('eventsPage.subtitle')}
        actions={<PrimaryButton onClick={() => setShowCreate(!showCreate)}><PlusIcon size={16} /> {t('eventsPage.createBtn')}</PrimaryButton>}
      />

      {showCreate && (
        <div className="mb-6">
          <CreateEventForm
            mode="dashboard"
            initialName={prefillName}
            initialDescription={prefillDesc}
            onCreated={handleCreated}
            onCancel={() => setShowCreate(false)}
          />
        </div>
      )}

      {!loading && events.length > 0 && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <SearchField value={query} onChange={setQuery} placeholder={t('eventsPage.searchPlaceholder')} label={t('eventsPage.searchLabel')} />
            <SelectField value={filter} onChange={(v) => setFilter(v as EventFilter)} label={t('eventsPage.showLabel')} className="w-full sm:w-56">
              <option value="all">{t('eventsPage.filterAll')}</option>
              <option value="upcoming">{t('eventsPage.filterUpcoming')}</option>
              <option value="live">{t('eventsPage.filterLive')}</option>
              <option value="past">{t('eventsPage.filterPast')}</option>
            </SelectField>
          </div>
          <div className="mb-3 flex items-center justify-between gap-3 text-sm">
            <span className="text-gray-400">
              {shown.length === 1
                ? t('eventsPage.countOne', { count: shown.length })
                : t('eventsPage.countMany', { count: shown.length })}
            </span>
            <label className="relative flex items-center text-gray-400">
              {t('eventsPage.sortLabel')}
              <select value={sort} onChange={(e) => setSort(e.target.value as EventSort)}
                className="appearance-none bg-transparent py-1 pl-1 pr-6 text-gray-200 outline-none">
                <option value="start">{t('eventsPage.sortStart')}</option>
                <option value="name">{t('eventsPage.sortName')}</option>
              </select>
              <span className="pointer-events-none absolute right-0 text-gray-400"><ChevronDownIcon size={16} /></span>
            </label>
          </div>
        </>
      )}

      {error && <p className="mb-3 text-sm text-red-400">{error}</p>}

      {loading ? (
        <div className="space-y-px overflow-hidden rounded-lg border border-gray-800" aria-hidden="true">
          {[0, 1, 2].map((i) => <div key={i} className="h-24 animate-pulse bg-gray-900" />)}
        </div>
      ) : events.length === 0 ? (
        <EmptyState icon={<CalendarIcon size={40} />} title={t('eventsPage.emptyTitle')}
          body={t('eventsPage.emptyBody')}
          action={<PrimaryButton onClick={() => setShowCreate(true)}><PlusIcon size={16} /> {t('eventsPage.createBtn')}</PrimaryButton>} />
      ) : shown.length === 0 ? (
        <p className="py-12 text-center text-gray-500">{t('eventsPage.noMatch')}</p>
      ) : (
        <div className="corner-notch relative rounded-lg border border-gray-800 bg-gray-900">
          <div className="hidden grid-cols-[minmax(0,1fr)_11rem_11rem_6rem] gap-4 rounded-t-lg border-b border-gray-800 bg-gray-950/40 px-6 py-3 font-mono text-xs uppercase tracking-wider text-gray-400 md:grid">
            <span>{t('eventsPage.colEvent')}</span><span>{t('eventsPage.colStarts')}</span><span>{t('eventsPage.colEnds')}</span><span className="sr-only">{t('eventsPage.colActions')}</span>
          </div>
          {shown.map((evt, i) => (
            <EventRow key={evt.id} event={evt} first={i === 0}
              onDescribe={(d) => saveDescription(evt.id, d)}
              onOpen={() => router.push(eventHref(evt.id, prefix))}
              onDelete={() => deleteEvent(evt.id)} />
          ))}
        </div>
      )}
    </div>
  )
}

function DateCell({ iso, label }: { iso?: string | null; label: string }) {
  const { t } = useI18n()
  const parts = dateParts(iso)
  return (
    <div className="text-sm">
      <span className="text-xs text-gray-500 md:hidden">{label} </span>
      {parts ? (
        <>
          <span className="font-medium text-gray-100 md:block">{parts.date}</span>{' '}
          <span className="text-gray-400 md:mt-1 md:block">{parts.time}</span>
        </>
      ) : <span className="text-gray-500">{t('eventsPage.notSet')}</span>}
    </div>
  )
}

function EventRow({ event, first, onDescribe, onOpen, onDelete }: { event: any; first: boolean; onDescribe: (d: string) => Promise<void>; onOpen: () => void; onDelete: () => void }) {
  const { t } = useI18n()
  const prefix = useDemoPrefix()
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-4 md:grid-cols-[minmax(0,1fr)_11rem_11rem_6rem] md:px-6 ${first ? '' : 'border-t border-gray-800'}`}>
      <div className="flex min-w-0 items-start gap-4">
        <Link href={eventHref(event.id, prefix)} tabIndex={-1} aria-hidden="true"
          className="hidden h-14 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border border-gray-800 bg-gray-950/40 text-gray-400 sm:flex">
          {event.imageUrl ? (
            <img src={event.imageUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <CalendarIcon size={22} />
          )}
        </Link>
        <div className="min-w-0">
          <Link href={eventHref(event.id, prefix)} className="block truncate text-lg font-semibold hover:text-blue-300">{event.name}</Link>
          <InlineDescription value={event.description} canEdit onSave={onDescribe} label={t('eventsPage.descAria')} placeholder={t('eventsPage.descPlaceholder')} spacing="mt-1.5" />
        </div>
      </div>
      <div className="col-start-1 flex gap-4 md:col-start-auto md:contents">
        <DateCell iso={event.startTime} label={t('eventsPage.colStarts')} />
        <DateCell iso={event.endTime} label={t('eventsPage.colEnds')} />
      </div>
      <div className="col-start-2 row-span-2 row-start-1 flex items-center justify-end gap-1 md:col-start-auto md:row-span-1 md:row-start-auto">
        <Link href={eventHref(event.id, prefix)} aria-label={t('eventsPage.openAria', { name: event.name })} className="rounded p-2 text-gray-400 hover:bg-white/[0.05] hover:text-blue-300">
          <ArrowUpRightIcon size={20} />
        </Link>
        <RowMenu label={t('eventsPage.actionsAria', { name: event.name })} items={[
          { label: t('eventsPage.openEvent'), onSelect: onOpen },
          { label: t('eventsPage.deleteEvent'), onSelect: onDelete, danger: true, confirm: t('eventsPage.deleteConfirm') },
        ]} />
      </div>
    </div>
  )
}

// ── Event Detail ─────────────────────────────────────────────────────────────

const TIMING_BADGE: Record<EventTiming, [MessageKey, Tone]> = {
  live: ['eventsPage.timingLive', 'success'],
  upcoming: ['eventsPage.timingUpcoming', 'warning'],
  past: ['eventsPage.timingPast', 'neutral'],
  unscheduled: ['eventsPage.timingUnscheduled', 'info'],
}

function EventDetail({
  eventId,
  activeTab,
  onTabChange,
  onDeleted,
}: {
  eventId: string
  activeTab: EventDetailTab
  onTabChange: (tab: EventDetailTab) => void
  onDeleted: () => void
}) {
  const { token } = useAuth()
  const { t } = useI18n()
  const api = useApi()
  const prefix = useDemoPrefix()

  const [event, setEvent] = useState<any>(null)

  const [eventPresets, setEventPresets] = useState<{ eventId: string; schedules: EventPresetSchedule[]; presets: ScenePresetOption[]; showings: EventShowing[] }>({ eventId, schedules: [], presets: [], showings: [] })
  const [locationsBundle, setLocationsBundle] = useState<EventLocationsBundle | null>(null)
  const [publishRefreshKey, setPublishRefreshKey] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // edit form
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editStart, setEditStart] = useState('')
  const [editEnd, setEditEnd] = useState('')
  const [editTz, setEditTz] = useState('')
  const [saving, setSaving] = useState(false)

  // scenes
  const [allScenes, setAllScenes] = useState<any[]>([])
  const [linkSceneId, setLinkSceneId] = useState('')
  const [linking, setLinking] = useState(false)

  // giveaways
  const [allGiveaways, setAllGiveaways] = useState<any[]>([])
  const [linkGiveawayId, setLinkGiveawayId] = useState('')
  const [linkingGiveaway, setLinkingGiveaway] = useState(false)

  // delete
  const [confirmDelete, setConfirmDelete] = useState(false)

  const apiRef = useRef(api)
  apiRef.current = api
  const loadedEventIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!token) {
      loadedEventIdRef.current = null
      return
    }
    // Only run the full initial load when opening a new event; background token rotations must not
    // unmount EventCoverCard / MediaPicker or wipe unsaved form edits (LIV-352).
    if (loadedEventIdRef.current === eventId) return
    loadedEventIdRef.current = eventId
    loadEvent({ showSkeleton: true })
    apiRef.current.getScenes().then((d) => setAllScenes(d.scenes)).catch(() => {})
    apiRef.current.getGiveaways().then((d) => setAllGiveaways(d.giveaways)).catch(() => {})
  }, [token, eventId])

  async function loadEvent(opts?: { showSkeleton?: boolean }) {
    if (opts?.showSkeleton) setLoading(true)
    try {
      const { event: ev, presetSchedules, scenePresets, showings, locations } = await apiRef.current.getEvent(eventId)
      setEvent(ev)
      setEventPresets({ eventId, schedules: presetSchedules ?? [], presets: scenePresets ?? [], showings: showings ?? [] })
      setLocationsBundle(locations ?? null)
      setEditName(ev.name)
      setEditDesc(ev.description || '')
      setEditStart(ev.startTime ? toLocalInput(ev.startTime) : '')
      setEditEnd(ev.endTime ? toLocalInput(ev.endTime) : '')
      setEditTz(ev.timezone || 'UTC')
    } catch {
      setError(t('eventsPage.errLoad'))
    }
    setLoading(false)
  }

  function toLocalInput(iso: string) {
    const d = new Date(iso)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      const { event: updated } = await api.updateEvent(eventId, {
        name: editName.trim(),
        description: editDesc.trim(),
        startTime: editStart ? new Date(editStart).toISOString() : undefined,
        endTime: editEnd ? new Date(editEnd).toISOString() : undefined,
        timezone: editTz,
      })
      setEvent((prev: any) => ({ ...prev, ...updated }))
      setPublishRefreshKey((k) => k + 1)
    } catch {
      setError(t('eventsPage.errSave'))
    }
    setSaving(false)
  }

  const handleDelete = async () => {
    await api.deleteEvent(eventId)
    onDeleted()
  }

  const handleLinkScene = async () => {
    if (!linkSceneId) return
    setLinking(true)
    try {
      await api.linkSceneToEvent(eventId, linkSceneId)
      await loadEvent()
      setLinkSceneId('')
    } catch {
      setError(t('eventsPage.errLinkScene'))
    }
    setLinking(false)
  }

  const handleUnlinkScene = async (sceneId: string) => {
    try {
      await api.unlinkSceneFromEvent(eventId, sceneId)
      await loadEvent()
    } catch {
      setError(t('eventsPage.errUnlinkScene'))
    }
  }

  const handleLinkGiveaway = async () => {
    if (!linkGiveawayId) return
    setLinkingGiveaway(true)
    try {
      await api.linkGiveawayToEvent(eventId, linkGiveawayId)
      await loadEvent()
      setLinkGiveawayId('')
    } catch {
      setError(t('eventsPage.errLinkDrop'))
    }
    setLinkingGiveaway(false)
  }

  const handleUnlinkGiveaway = async (giveawayId: string) => {
    try {
      await api.unlinkGiveawayFromEvent(eventId, giveawayId)
      await loadEvent()
    } catch {
      setError(t('eventsPage.errUnlinkDrop'))
    }
  }

  if (loading) return <Skeleton />
  if (error && !event) return <p className="text-red-400">{error}</p>
  if (!event) return <p className="text-gray-400">{t('eventsPage.notFound')}</p>

  const linkedSceneIds = new Set(
    (event.sceneLinks || []).map((l: any) => l.sceneId)
  )
  const availableScenes = allScenes.filter((s) => !linkedSceneIds.has(s.id))

  const linkedGiveawayIds = new Set(
    (event.giveawayLinks || []).map((l: any) => l.giveawayId)
  )
  const availableGiveaways = allGiveaways.filter((g) => !linkedGiveawayIds.has(g.id))

  const [timingKey, timingTone] = TIMING_BADGE[eventTiming(event)]
  const liveHot = isOngoing(event) || isStartingSoon(event)
  const detailTabs: Array<{ key: EventDetailTab; label: string; dot?: boolean }> = [
    { key: 'overview', label: t('eventsPage.tabOverview') },
    { key: 'live', label: t('eventsPage.tabLive'), dot: liveHot },
    { key: 'report', label: t('eventsPage.tabReport') },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[t('eventsPage.crumbWorkspace'), { label: t('eventsPage.crumbEvents'), href: `${prefix}/events` }, event.name]}
        title={event.name}
        subtitle={event.description || undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={timingTone}>{t(timingKey)}</Badge>
            {activeTab !== 'live' && liveHot && (
              <button
                type="button"
                onClick={() => onTabChange('live')}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600/20 px-3 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-600/30"
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                {t('eventsPage.openLiveConsole')}
              </button>
            )}
          </div>
        }
      />

      <div className="inline-flex rounded-md border border-gray-800 p-0.5 text-sm print:hidden" role="tablist" aria-label={t('eventsPage.workspaceAria')} onKeyDown={rovingKeys}>
        {detailTabs.map((tab, i) => (
          <button
            key={tab.key}
            id={`event-detail-tab-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            tabIndex={rovingTabIndex(activeTab === tab.key, i, true)}
            onClick={() => onTabChange(tab.key)}
            className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition-colors ${activeTab === tab.key ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}
          >
            {tab.dot && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />}
            {tab.label}
          </button>
        ))}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      {activeTab === 'live' && (
        <EventLiveConsole eventId={eventId} onLinkSpace={() => onTabChange('overview')} />
      )}

      {activeTab === 'report' && (
        <EventReportView event={event} />
      )}

      {activeTab === 'overview' && (
        <div className="space-y-6">
          {/* Assistant Shows prep checklist surfaced at the top of Event Overview */}
          <EventShowChecklist eventId={eventId} />

          {/* Cover picture (LIV-289: 2:1, 1340 x 670 Decentraland-compatible) */}
          <EventCoverCard
            eventId={eventId}
            imageUrl={event.imageUrl ?? null}
            imageWidth={event.imageWidth ?? null}
            imageHeight={event.imageHeight ?? null}
            imageVerticalUrl={event.imageVerticalUrl ?? null}
            api={api}
            onUpdated={(updated) => {
              setEvent((prev: any) => ({ ...prev, ...updated }))
              setPublishRefreshKey((k) => k + 1)
            }}
          />

          {/* Where it takes place (LIV-289: extensible worlds + multi-location + derived from linked scenes) */}
          <EventLocationsCard
            eventId={eventId}
            initialBundle={locationsBundle}
            api={api}
            onChanged={() => {
              setPublishRefreshKey((k) => k + 1)
            }}
          />

          {/* Edit form */}
      <form onSubmit={handleUpdate} className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-4">
        <h2 className="text-lg font-semibold">{t('eventsPage.editTitle')}</h2>
        <input aria-label={t('createEvent.nameLabel')}
          type="text"
          value={editName}
          onChange={(e) => setEditName(e.target.value)}
          placeholder={t('createEvent.nameLabel')}
          className="w-full rounded-md bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400 border border-gray-800"
        />
        <input aria-label={t('createEvent.descLabel')}
          type="text"
          value={editDesc}
          onChange={(e) => setEditDesc(e.target.value)}
          placeholder={t('createEvent.descLabel')}
          className="w-full rounded-md bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400 border border-gray-800"
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="block text-xs text-gray-400 mb-1">{t('createEvent.startTime')}</label>
            <input aria-label={t('createEvent.startTime')}
              type="datetime-local"
              value={editStart}
              onChange={(e) => setEditStart(e.target.value)}
              className="w-full rounded-md bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400 border border-gray-800"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">{t('createEvent.endTime')}</label>
            <input aria-label={t('createEvent.endTime')}
              type="datetime-local"
              value={editEnd}
              onChange={(e) => setEditEnd(e.target.value)}
              className="w-full rounded-md bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400 border border-gray-800"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">{t('createEvent.timezone')}</label>
            <input aria-label={t('createEvent.timezone')}
              type="text"
              value={editTz}
              onChange={(e) => setEditTz(e.target.value)}
              className="w-full rounded-md bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400 border border-gray-800"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm hover:bg-blue-700 disabled:opacity-50"
        >
          {saving ? t('eventsPage.saving') : t('eventsPage.saveChanges')}
        </button>
      </form>

      {/* Linked scenes */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
        <h2 className="text-lg font-semibold mb-3">{t('eventsPage.linkedScenesTitle')}</h2>
        {(event.sceneLinks || []).length === 0 ? (
          <p className="text-sm text-gray-500">{t('eventsPage.noScenesLinked')}</p>
        ) : (
          <ul className="space-y-2 mb-4">
            {(event.sceneLinks || []).map((link: any) => (
              <li key={link.sceneId} className="rounded-md bg-gray-800 px-3 py-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm">{link.scene?.name || link.sceneId}</span>
                  <button
                    onClick={() => handleUnlinkScene(link.sceneId)}
                    className="text-xs text-red-400 hover:text-red-300"
                  >
                    {t('eventsPage.unlink')}
                  </button>
                </div>
                <EventPresets sceneId={link.sceneId} data={eventPresets} onChanged={loadEvent} />
                <EventShowings sceneId={link.sceneId} showings={eventPresets.showings} />
              </li>
            ))}
          </ul>
        )}

        {availableScenes.length > 0 && (
          <div className="flex gap-2">
            <select aria-label={t('eventsPage.sceneToLinkAria')}
              value={linkSceneId}
              onChange={(e) => setLinkSceneId(e.target.value)}
              className="flex-1 rounded-md bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400 border border-gray-800"
            >
              <option value="">{t('eventsPage.selectScene')}</option>
              {availableScenes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button
              onClick={handleLinkScene}
              disabled={!linkSceneId || linking}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm hover:bg-blue-700 disabled:opacity-50"
            >
              {linking ? t('eventsPage.linking') : t('eventsPage.linkScene')}
            </button>
          </div>
        )}
      </div>

      <LinkedListings eventId={eventId} refreshKey={publishRefreshKey} onEventChanged={() => void loadEvent()} />

      <PublishToDecentraland eventId={eventId} refreshKey={publishRefreshKey} onPublished={() => { setPublishRefreshKey((k) => k + 1); void loadEvent() }} />

      <SubmitElsewhere eventId={eventId} event={event} locationsBundle={locationsBundle} onLinked={() => setPublishRefreshKey((k) => k + 1)} />

      <ListOnWhatsOn eventId={eventId} refreshKey={publishRefreshKey} />

      {/* Linked rewards */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
        <h2 className="text-lg font-semibold mb-3">{t('eventsPage.linkedRewardsTitle')}</h2>
        {(event.giveawayLinks || []).length === 0 ? (
          <p className="text-sm text-gray-500">{t('eventsPage.noRewardsLinked')}</p>
        ) : (
          <ul className="space-y-2 mb-4">
            {(event.giveawayLinks || []).map((link: any) => (
              <li key={link.giveawayId} className="flex items-center justify-between rounded-md bg-gray-800 px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm">{link.giveaway?.name || link.giveawayId}</span>
                  <Badge tone={link.giveaway?.enabled ? 'success' : 'neutral'}>{link.giveaway?.enabled ? t('eventsPage.enabled') : t('eventsPage.disabled')}</Badge>
                </div>
                <button
                  onClick={() => handleUnlinkGiveaway(link.giveawayId)}
                  className="text-xs text-red-400 hover:text-red-300"
                >
                  {t('eventsPage.unlink')}
                </button>
              </li>
            ))}
          </ul>
        )}

        {availableGiveaways.length > 0 && (
          <div className="flex gap-2">
            <select aria-label={t('eventsPage.rewardToLinkAria')}
              value={linkGiveawayId}
              onChange={(e) => setLinkGiveawayId(e.target.value)}
              className="flex-1 rounded-md bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400 border border-gray-800"
            >
              <option value="">{t('eventsPage.selectReward')}</option>
              {availableGiveaways.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <button
              onClick={handleLinkGiveaway}
              disabled={!linkGiveawayId || linkingGiveaway}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm hover:bg-blue-700 disabled:opacity-50"
            >
              {linkingGiveaway ? t('eventsPage.linking') : t('eventsPage.linkReward')}
            </button>
          </div>
        )}
      </div>

      {/* Delete */}
      <div className="rounded-lg border border-red-900/50 bg-gray-900 p-4">
        <h2 className="text-lg font-semibold text-red-400 mb-2">{t('eventsPage.dangerZone')}</h2>
        {!confirmDelete ? (
          <button
            onClick={() => setConfirmDelete(true)}
            className="rounded-md bg-red-600/20 px-4 py-2 text-sm text-red-400 hover:bg-red-600/30"
          >
            {t('eventsPage.deleteEventBtn')}
          </button>
        ) : (
          <div className="flex items-center gap-3">
            <p className="text-sm text-gray-400">{t('eventsPage.deleteSure')}</p>
            <button
              onClick={handleDelete}
              className="rounded-md bg-red-600 px-4 py-2 text-sm text-white hover:bg-red-700"
            >
              {t('eventsPage.confirmDelete')}
            </button>
            <button
              onClick={() => setConfirmDelete(false)}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700"
            >
              {t('common.cancel')}
            </button>
          </div>
        )}
      </div>
        </div>
      )}
    </div>
  )
}

/** Scheduled showings that play when this event starts in one linked scene (LIV-87); they're set up on the scene's screens. */
function EventShowings({ sceneId, showings }: { sceneId: string; showings: EventShowing[] }) {
  const { t } = useI18n()
  const mine = eventShowingsFor(sceneId, showings)
  if (mine.length === 0) return null
  return (
    <div className="mt-2 space-y-1 border-t border-gray-700 pt-2 text-xs text-gray-300">
      {mine.map((s) => (
        <div key={s.id} className="flex items-center justify-between">
          <span>{t('eventsPage.showingWhenStarts', { label: eventShowingLabel(s) })}</span>
          <Link href={`/scenes/${sceneId}`} className="text-gray-400 hover:text-white">{t('eventsPage.editOnScene')}</Link>
        </div>
      ))}
    </div>
  )
}

/** Presets that go live during this event in one linked scene (LIV-86); they follow the event's times. */
function EventPresets({ sceneId, data, onChanged }: { sceneId: string; data: { eventId: string; schedules: EventPresetSchedule[]; presets: ScenePresetOption[] }; onChanged: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const { scheduled, choices } = eventPresetsFor(sceneId, data.schedules, data.presets)
  const [pick, setPick] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try { await work(); setPick(''); onChanged() } catch (e: any) { setError(e?.body?.message || e?.message || t('eventsPage.somethingWrong')) } finally { setBusy(false) }
  }
  if (scheduled.length === 0 && choices.length === 0) return null
  return (
    <div className="mt-2 space-y-1 border-t border-gray-700 pt-2 text-xs text-gray-300">
      {scheduled.map((s) => (
        <div key={s.id} className="flex items-center justify-between">
          <span>{t('eventsPage.liveDuringEvent', { label: eventPresetLabel(s, presetDisplayName) })}</span>
          <button type="button" disabled={busy} className="text-gray-400 hover:text-red-300" onClick={() => run(() => api.deletePresetSchedule(s.id))}>{t('eventLoc.remove')}</button>
        </div>
      ))}
      {choices.length > 0 && (
        <div className="flex items-center gap-2">
          <select aria-label={t('eventsPage.presetAria')} value={pick} onChange={(e) => setPick(e.target.value)} className="rounded-md border border-gray-700 bg-gray-950 px-2 py-1 text-xs text-white">
            <option value="">{t('eventsPage.usePresetOpt')}</option>
            {choices.map((p) => <option key={p.id} value={p.id}>{presetDisplayName(p.name)}</option>)}
          </select>
          <button type="button" disabled={!pick || busy} className="rounded-md border border-gray-700 px-2 py-1 hover:border-gray-500 disabled:opacity-50"
            onClick={() => run(() => api.createPresetSchedule(sceneId, { presetId: pick, eventId: data.eventId }))}>{t('eventsPage.add')}</button>
        </div>
      )}
      {error && <p role="alert" className="text-red-400">{error}</p>}
    </div>
  )
}
