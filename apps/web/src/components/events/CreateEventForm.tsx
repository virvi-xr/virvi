'use client'
/**
 * Unified Create Event & Public Event Submission Form (LIV-292).
 * Brings 2:1 Decentraland-sized cover picture upload/crop + Media Library picker,
 * extensible World/Metaverse dropdown + multi-location builder, optional Virvi space linking,
 * local timezone selection, and What's On listing directly onto the Create flow.
 *
 * In `mode="public"` (/whats-on/submit), signed-out visitors can fill out the entire form;
 * submitting saves their draft (including cropped cover & locations) in sessionStorage and
 * sends them through free account creation / sign-in before publishing.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { fileToBase64, useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { API_URL } from '@/lib/config'
import { signinPath } from '@/lib/landing-route'
import { Badge } from '@/components/ui'
import { MediaPicker } from '@/components/MediaPicker'
import { PlusIcon } from '@/components/icons'
import {
  COVER_CENTRED,
  EVENT_COVER_MAX_BYTES,
  EVENT_COVER_MIN,
  EVENT_COVER_RECOMMENDED,
  coverCropRect,
  coverErrorMessage,
  coverMaxZoom,
  coverOutputSize,
  coverOutputType,
  coverPickedFileError,
  coverSourceTooSmall,
  type CoverCropPosition,
} from '@/lib/event-cover'
import {
  PLATFORM_CATEGORY_LABELS,
  PLATFORM_CATEGORY_ORDER,
  buildDclPlayUrlFromInput,
  groupPlatformsByCategory,
  type ExplicitLocationDraft,
  type MetaversePlatform,
  type MetaversePlatformCategory,
} from '@/lib/event-locations'
import {
  addHoursLocal,
  clearEventSubmitDraft,
  defaultLocalTimezone,
  loadEventSubmitDraft,
  saveEventSubmitDraft,
  timezoneOptions,
  type PendingCustomPlatform,
} from '@/lib/event-draft'

const fieldClass = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3.5 py-2 text-sm text-white placeholder-gray-500 outline-none focus:border-blue-400'
const PREVIEW = { width: 480, height: 240 }

interface PickedImage {
  img: HTMLImageElement
  type: string
  objectUrl: string
}

type PendingCover =
  | { kind: 'dataUrl'; dataUrl: string; previewUrl: string }
  | { kind: 'library'; mediaAssetId: string; previewUrl: string }

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('unreadable'))
    img.src = url
  })
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

async function renderCroppedDataUrl(p: PickedImage, pos: CoverCropPosition): Promise<string> {
  const type = coverOutputType(p.type)
  const r = coverCropRect(p.img.naturalWidth, p.img.naturalHeight, pos)
  const size = coverOutputSize(r)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no_canvas')
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#090d16'
    ctx.fillRect(0, 0, size.width, size.height)
  }
  ctx.drawImage(p.img, r.sx, r.sy, r.sw, r.sh, 0, 0, size.width, size.height)
  let blob = await toBlob(canvas, type, type === 'image/jpeg' ? 0.9 : undefined)
  if (blob && blob.size > EVENT_COVER_MAX_BYTES && type === 'image/png') {
    blob = await toBlob(canvas, 'image/jpeg', 0.9)
  }
  if (!blob) throw new Error('no_canvas')
  if (blob.size > EVENT_COVER_MAX_BYTES) throw Object.assign(new Error('too_large'), { status: 413 })
  const ext = (blob.type || 'image/jpeg').includes('png') ? 'png' : 'jpg'
  const b64 = await fileToBase64(new File([blob], `cover.${ext}`, { type: blob.type || 'image/jpeg' }))
  return `data:${blob.type || 'image/jpeg'};base64,${b64}`
}

function slugFromName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'custom-world'
}

export interface CreateEventFormProps {
  mode: 'dashboard' | 'public'
  initialName?: string
  initialDescription?: string
  resumeFromDraft?: boolean
  onCreated?: (event: any) => void
  onCancel?: () => void
}

export function CreateEventForm({
  mode,
  initialName = '',
  initialDescription = '',
  resumeFromDraft = false,
  onCreated,
  onCancel,
}: CreateEventFormProps) {
  const router = useRouter()
  const { t } = useI18n()
  const { user, scenePass, loading: authLoading } = useAuth()
  const api = useApi()
  const signedIn = !!user && !user.trial && !scenePass

  // Core fields
  const [name, setName] = useState(initialName)
  const [description, setDescription] = useState(initialDescription)
  const [startTime, setStartTime] = useState('')
  const [endTime, setEndTime] = useState('')
  const [timezone, setTimezone] = useState(() => defaultLocalTimezone())
  const [listOnWhatsOn, setListOnWhatsOn] = useState(mode === 'public')

  // Cover picture state
  const fileRef = useRef<HTMLInputElement>(null)
  const [picked, setPicked] = useState<PickedImage | null>(null)
  const [cropPos, setCropPos] = useState<CoverCropPosition>(COVER_CENTRED)
  const [cover, setCover] = useState<PendingCover | null>(null)
  const [showLibrary, setShowLibrary] = useState(false)
  const [cropping, setCropping] = useState(false)
  const [coverError, setCoverError] = useState('')

  // Linked Virvi scenes (dashboard / signed-in users)
  const [scenes, setScenes] = useState<Array<{ id: string; name: string }>>([])
  const [selectedSceneIds, setSelectedSceneIds] = useState<string[]>([])

  // Extensible World / Metaverse platforms & multi-locations
  const [platforms, setPlatforms] = useState<MetaversePlatform[]>([])
  const [loadingPlatforms, setLoadingPlatforms] = useState(true)
  const [locations, setLocations] = useState<ExplicitLocationDraft[]>([])
  const [worldQuery, setWorldQuery] = useState('')
  const [selectedSlug, setSelectedSlug] = useState('decentraland')
  const [dclMode, setDclMode] = useState<'parcels' | 'world'>('parcels')
  const [dclValue, setDclValue] = useState('')
  const [locLabel, setLocLabel] = useState('')
  const [locUrl, setLocUrl] = useState('')
  const [locError, setLocError] = useState('')

  // "+ Add a world / metaverse" self-service sub-form
  const [showNewWorld, setShowNewWorld] = useState(false)
  const [newWorldName, setNewWorldName] = useState('')
  const [newWorldUrl, setNewWorldUrl] = useState('')
  const [newWorldCategory, setNewWorldCategory] = useState<MetaversePlatformCategory>('webxr')
  const [newWorldHint, setNewWorldHint] = useState('')
  const [creatingWorld, setCreatingWorld] = useState(false)
  const [pendingPlatforms, setPendingPlatforms] = useState<PendingCustomPlatform[]>([])

  // Submission & resume banners
  const [resumedBanner, setResumedBanner] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  // Sync external prefills (e.g. conversion bridges on /events)
  useEffect(() => {
    if (initialName && !name) setName(initialName)
    if (initialDescription && !description) setDescription(initialDescription)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialName, initialDescription])

  // Restore saved draft when returning from /signin on /whats-on/submit?resume=1
  useEffect(() => {
    if (mode !== 'public') return
    const draft = loadEventSubmitDraft()
    if (!draft) return
    if (draft.name) setName(draft.name)
    if (draft.description) setDescription(draft.description)
    if (draft.startTime) setStartTime(draft.startTime)
    if (draft.endTime) setEndTime(draft.endTime)
    if (draft.timezone) setTimezone(draft.timezone)
    setListOnWhatsOn(draft.listOnWhatsOn)
    if (draft.locations.length) setLocations(draft.locations)
    if (draft.coverDataUrl) {
      setCover({ kind: 'dataUrl', dataUrl: draft.coverDataUrl, previewUrl: draft.coverDataUrl })
    }
    if (draft.pendingPlatforms?.length) {
      setPendingPlatforms(draft.pendingPlatforms)
    }
    if (resumeFromDraft) setResumedBanner(true)
  }, [mode, resumeFromDraft])

  // Load verified (+ user's own) platforms
  useEffect(() => {
    let live = true
    setLoadingPlatforms(true)
    const load = signedIn
      ? api.getPlatforms().then((d) => d.platforms ?? [])
      : fetch(`${API_URL}/api/public/platforms`).then((r) => (r.ok ? r.json() : { platforms: [] })).then((d) => (d.platforms ?? []) as MetaversePlatform[])
    load
      .then((list) => {
        if (!live) return
        setPlatforms(list)
        setLoadingPlatforms(false)
      })
      .catch(() => {
        if (live) setLoadingPlatforms(false)
      })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, user?.id])

  // Load user's Virvi spaces when signed in
  useEffect(() => {
    if (!signedIn) {
      setScenes([])
      return
    }
    let live = true
    api.getScenes()
      .then((d) => {
        if (!live) return
        setScenes((d.scenes ?? []).map((s: any) => ({ id: s.id, name: s.name })))
      })
      .catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, user?.id])

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      if (picked?.objectUrl) URL.revokeObjectURL(picked.objectUrl)
    }
  }, [picked])

  const allPlatforms = useMemo(() => {
    const existing = new Set(platforms.map((p) => p.slug))
    const extras: MetaversePlatform[] = pendingPlatforms
      .filter((p) => !existing.has(slugFromName(p.name)))
      .map((p) => ({
        id: `pending:${slugFromName(p.name)}`,
        slug: slugFromName(p.name),
        name: p.name,
        category: p.category,
        homepageUrl: p.homepageUrl,
        iconUrl: null,
        accentColor: '#60a5fa',
        joinUrlTemplate: null,
        joinHint: p.joinHint || null,
        verified: false,
        createdByUserId: null,
        createdAt: '',
      }))
    return [...platforms, ...extras]
  }, [platforms, pendingPlatforms])

  const selectedPlatform = useMemo(
    () => allPlatforms.find((p) => p.slug === selectedSlug) ?? null,
    [allPlatforms, selectedSlug],
  )
  const groupedPlatforms = useMemo(
    () => groupPlatformsByCategory(allPlatforms, worldQuery),
    [allPlatforms, worldQuery],
  )
  const dclPreview = useMemo(
    () => (selectedSlug === 'decentraland' ? buildDclPlayUrlFromInput(dclMode, dclValue) : null),
    [selectedSlug, dclMode, dclValue],
  )
  const tzOptions = useMemo(() => timezoneOptions(timezone), [timezone])

  // ── Cover handlers ────────────────────────────────────────────────────────

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setCoverError('')
    const errCode = coverPickedFileError(file)
    if (errCode) {
      setCoverError(coverErrorMessage(errCode))
      return
    }
    const objectUrl = URL.createObjectURL(file)
    try {
      const img = await loadImage(objectUrl)
      if (coverSourceTooSmall(img.naturalWidth, img.naturalHeight)) {
        URL.revokeObjectURL(objectUrl)
        setCoverError(coverErrorMessage('too_small'))
        return
      }
      if (picked?.objectUrl) URL.revokeObjectURL(picked.objectUrl)
      setPicked({ img, type: file.type, objectUrl })
      setCropPos(COVER_CENTRED)
    } catch {
      URL.revokeObjectURL(objectUrl)
      setCoverError(coverErrorMessage('unreadable'))
    }
  }

  const applyCrop = async () => {
    if (!picked) return
    setCropping(true)
    setCoverError('')
    try {
      const dataUrl = await renderCroppedDataUrl(picked, cropPos)
      setCover({ kind: 'dataUrl', dataUrl, previewUrl: dataUrl })
      URL.revokeObjectURL(picked.objectUrl)
      setPicked(null)
    } catch (err) {
      setCoverError(coverErrorMessage(err))
    } finally {
      setCropping(false)
    }
  }

  const cancelCrop = () => {
    if (picked?.objectUrl) URL.revokeObjectURL(picked.objectUrl)
    setPicked(null)
  }

  // ── Location builder helpers ──────────────────────────────────────────────

  const buildDraftFromComposer = (): ExplicitLocationDraft | null => {
    const isDcl = selectedSlug === 'decentraland'
    const isPhysical = selectedSlug === 'virvi-ar'

    if (isDcl) {
      if (!dclValue.trim()) return null
      const built = buildDclPlayUrlFromInput(dclMode, dclValue)
      if (!built.joinUrl || built.error) {
        setLocError(
          built.error ||
            (dclMode === 'parcels'
              ? t('createEvent.errDclParcels')
              : t('createEvent.errDclWorld')),
        )
        return null
      }
      return {
        platformId: selectedPlatform && !selectedPlatform.id.startsWith('pending:') ? selectedPlatform.id : null,
        platformSlug: 'decentraland',
        platformName: 'Decentraland',
        accentColor: selectedPlatform?.accentColor ?? '#ff2d55',
        customPlatformName: null,
        label: locLabel.trim() || built.label || '',
        joinUrl: built.joinUrl,
        metadata: built.metadata,
        isPrimary: locations.length === 0,
      }
    }

    const trimmedUrl = locUrl.trim()
    const trimmedLabel = locLabel.trim()
    if (!trimmedUrl && !trimmedLabel) return null

    if (!isPhysical) {
      if (!trimmedUrl || !/^https:\/\/[^\s/]+\.[^\s/]+/i.test(trimmedUrl)) {
        setLocError(t('createEvent.errValidHttps'))
        return null
      }
    } else if (!trimmedLabel) {
      setLocError(t('createEvent.errPhysicalVenue'))
      return null
    }

    const isPendingCustom = selectedPlatform?.id.startsWith('pending:')
    return {
      platformId: selectedPlatform && !isPendingCustom ? selectedPlatform.id : null,
      platformSlug: isPendingCustom ? 'custom-web' : selectedSlug,
      platformName: selectedPlatform?.name ?? selectedSlug,
      accentColor: selectedPlatform?.accentColor ?? null,
      customPlatformName: isPendingCustom ? (selectedPlatform?.name ?? null) : null,
      label: trimmedLabel || selectedPlatform?.name || selectedSlug,
      joinUrl: trimmedUrl,
      metadata: null,
      isPrimary: locations.length === 0,
    }
  }

  const addLocationFromComposer = () => {
    setLocError('')
    const draft = buildDraftFromComposer()
    if (!draft) {
      if (!locError) setLocError(t('createEvent.errFillLoc'))
      return
    }
    setLocations((prev) => [...prev, draft])
    setDclValue('')
    setLocLabel('')
    setLocUrl('')
  }

  const removeLocation = (idx: number) => {
    setLocations((prev) => {
      const next = prev.filter((_, i) => i !== idx)
      if (next.length && !next.some((l) => l.isPrimary)) {
        next[0] = { ...next[0], isPrimary: true }
      }
      return next
    })
  }

  const makePrimary = (idx: number) => {
    setLocations((prev) => prev.map((l, i) => ({ ...l, isPrimary: i === idx })))
  }

  const handleCreateCustomWorld = async () => {
    setLocError('')
    const trimmedName = newWorldName.trim()
    const trimmedHome = newWorldUrl.trim()
    if (!trimmedName) {
      setLocError(t('createEvent.errWorldName'))
      return
    }
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/i.test(trimmedHome)) {
      setLocError(t('createEvent.errWorldHomepage'))
      return
    }

    if (signedIn) {
      setCreatingWorld(true)
      try {
        const { platform } = await api.createPlatform({
          name: trimmedName,
          homepageUrl: trimmedHome,
          category: newWorldCategory,
          joinHint: newWorldHint.trim() || undefined,
        })
        setPlatforms((prev) => [...prev.filter((p) => p.slug !== platform.slug), platform])
        setSelectedSlug(platform.slug)
        setShowNewWorld(false)
        setNewWorldName('')
        setNewWorldUrl('')
        setNewWorldHint('')
      } catch (err: any) {
        setLocError(err?.message ?? t('createEvent.errAddWorld'))
      } finally {
        setCreatingWorld(false)
      }
    } else {
      const slug = slugFromName(trimmedName)
      setPendingPlatforms((prev) => [
        ...prev.filter((p) => slugFromName(p.name) !== slug),
        { name: trimmedName, homepageUrl: trimmedHome, category: newWorldCategory, joinHint: newWorldHint.trim() },
      ])
      setSelectedSlug(slug)
      setShowNewWorld(false)
      setNewWorldName('')
      setNewWorldUrl('')
      setNewWorldHint('')
    }
  }

  // ── Submit / Handoff to Sign-Up ───────────────────────────────────────────

  const collectFinalLocations = (): ExplicitLocationDraft[] | null => {
    setLocError('')
    const hasComposerInput =
      (selectedSlug === 'decentraland' && !!dclValue.trim()) ||
      (selectedSlug !== 'decentraland' && (!!locUrl.trim() || !!locLabel.trim()))
    if (!hasComposerInput) return locations
    const extra = buildDraftFromComposer()
    if (!extra) return null
    return [...locations, extra]
  }

  const handleStartAuthHandoff = async (authMode: 'register' | 'signin') => {
    setError('')
    if (!name.trim()) {
      setError(t('createEvent.errNameFirst'))
      return
    }
    if (picked) {
      setError(t('createEvent.errCropFirst'))
      return
    }
    const finalLocations = collectFinalLocations()
    if (finalLocations === null) return

    saveEventSubmitDraft({
      name: name.trim(),
      description: description.trim(),
      startTime,
      endTime,
      timezone,
      listOnWhatsOn,
      locations: finalLocations,
      coverDataUrl: cover?.kind === 'dataUrl' ? cover.dataUrl : null,
      pendingPlatforms,
    })
    router.push(signinPath('/whats-on/submit/?resume=1', authMode === 'register' ? 'register' : undefined))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!signedIn) {
      await handleStartAuthHandoff('register')
      return
    }
    setError('')
    if (!name.trim()) {
      setError(t('createEvent.errName'))
      return
    }
    if (picked) {
      setError(t('createEvent.errCropBeforeCreate'))
      return
    }
    const finalLocations = collectFinalLocations()
    if (finalLocations === null) return

    setSubmitting(true)
    try {
      // 1. Register any custom worlds drafted before sign-in
      const slugMap = new Map<string, string>()
      for (const p of pendingPlatforms) {
        try {
          const { platform } = await api.createPlatform({
            name: p.name,
            homepageUrl: p.homepageUrl,
            category: p.category,
            joinHint: p.joinHint || undefined,
          })
          slugMap.set(p.name, platform.slug)
        } catch {
          // Fallback cleanly to customPlatformName if platform creation fails
        }
      }

      const resolvedLocations = finalLocations.map((l) => {
        if (l.customPlatformName && slugMap.has(l.customPlatformName)) {
          return { ...l, platformSlug: slugMap.get(l.customPlatformName)!, customPlatformName: undefined }
        }
        return l
      })

      // 2. Create event with explicit locations
      const { event } = await api.createEvent({
        name: name.trim(),
        description: description.trim() || undefined,
        startTime: startTime ? new Date(startTime).toISOString() : undefined,
        endTime: endTime ? new Date(endTime).toISOString() : undefined,
        timezone: timezone || 'UTC',
        ...(resolvedLocations.length ? { locations: resolvedLocations as unknown as Array<Record<string, unknown>> } : {}),
      })

      // 3. Link any selected Virvi spaces
      for (const sceneId of selectedSceneIds) {
        await api.linkSceneToEvent(event.id, sceneId).catch(() => {})
      }

      // 4. Attach cover picture (cropped upload or My Library asset)
      if (cover) {
        try {
          if (cover.kind === 'library') {
            await api.uploadEventImage(event.id, { mediaAssetId: cover.mediaAssetId, variant: 'primary' })
          } else {
            await api.uploadEventImage(event.id, { data: cover.dataUrl, variant: 'primary' })
          }
        } catch (imgErr) {
          // Event is created; keep going so user lands on event detail where they can retry
          console.warn('[CreateEventForm] cover upload warning:', imgErr)
        }
      }

      // 5. Turn on What's On public listing if requested
      if (listOnWhatsOn) {
        await api.setEventListing(event.id, { listed: true }).catch(() => {})
      }

      clearEventSubmitDraft()
      if (onCreated) {
        onCreated(event)
      } else {
        router.push(`/events?id=${encodeURIComponent(event.id)}`)
      }
    } catch (err: any) {
      setError(err?.message ?? t('createEvent.errCreate'))
    } finally {
      setSubmitting(false)
    }
  }

  // Cropper preview dimensions
  const cropZoomMax = picked ? coverMaxZoom(picked.img.naturalWidth, picked.img.naturalHeight) : 1
  const cropRect = picked ? coverCropRect(picked.img.naturalWidth, picked.img.naturalHeight, cropPos) : null
  const previewScale = picked && cropRect ? PREVIEW.width / cropRect.sw : 1

  return (
    <form onSubmit={handleSubmit} className="space-y-6 rounded-xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
      {resumedBanner && signedIn && (
        <div role="status" className="rounded-lg border border-emerald-700/60 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200">
          {t('createEvent.resumedBefore')}<strong>{t('createEvent.publishEventBtn')}</strong>{t('createEvent.resumedAfter')}
        </div>
      )}

      {/* 1. Core Event Details */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">{t('createEvent.step1Title')}</h2>
        <div>
          <label htmlFor="create-event-name" className="mb-1 block text-xs text-gray-400">
            {t('createEvent.nameLabel')} <span className="text-red-400">*</span>
          </label>
          <input
            id="create-event-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('createEvent.namePlaceholder')}
            maxLength={200}
            required
            className={fieldClass}
          />
        </div>
        <div>
          <label htmlFor="create-event-desc" className="mb-1 block text-xs text-gray-400">
            {t('createEvent.descLabel')}
          </label>
          <textarea
            id="create-event-desc"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('createEvent.descPlaceholder')}
            maxLength={10000}
            className={fieldClass}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">{t('createEvent.startTime')}</span>
            <input
              type="datetime-local"
              value={startTime}
              onChange={(e) => {
                const next = e.target.value
                setStartTime(next)
                if (next && !endTime) setEndTime(addHoursLocal(next, 2))
              }}
              className={fieldClass}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">{t('createEvent.endTime')}</span>
            <input
              type="datetime-local"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className={fieldClass}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">{t('createEvent.timezone')}</span>
            <select
              aria-label={t('createEvent.timezone')}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className={fieldClass}
            >
              {tzOptions.map((tz) => (
                <option key={tz} value={tz}>{tz}</option>
              ))}
            </select>
          </label>
        </div>
      </section>

      {/* 2. Cover Picture (2:1 Decentraland-sized) */}
      <section className="space-y-3 border-t border-gray-800 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">{t('createEvent.step2Title')}</h2>
            <p className="mt-0.5 text-xs text-gray-400">
              {t('createEvent.step2Hint', {
                recW: EVENT_COVER_RECOMMENDED.width,
                recH: EVENT_COVER_RECOMMENDED.height,
                minW: EVENT_COVER_MIN.width,
                minH: EVENT_COVER_MIN.height,
              })}
            </p>
          </div>
          {cover && <Badge tone="success">{t('createEvent.coverReady')}</Badge>}
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={handleFilePicked}
        />

        {picked && cropRect ? (
          <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-950 p-4">
            <div
              className="relative mx-auto overflow-hidden rounded-md border border-blue-500/60 bg-black"
              style={{ width: '100%', maxWidth: PREVIEW.width, aspectRatio: '2 / 1' }}
            >
              <img
                src={picked.objectUrl}
                alt={t('createEvent.cropPreviewAlt')}
                draggable={false}
                style={{
                  position: 'absolute',
                  maxWidth: 'none',
                  width: picked.img.naturalWidth * previewScale,
                  height: picked.img.naturalHeight * previewScale,
                  left: -cropRect.sx * previewScale,
                  top: -cropRect.sy * previewScale,
                }}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block text-xs text-gray-400">
                {t('createEvent.zoomLabel', { zoom: cropPos.zoom.toFixed(2) })}
                <input
                  type="range"
                  min={1}
                  max={Math.max(1, cropZoomMax)}
                  step={0.05}
                  value={cropPos.zoom}
                  onChange={(e) => setCropPos((p) => ({ ...p, zoom: Number(e.target.value) }))}
                  className="mt-1 w-full accent-blue-500"
                />
              </label>
              <label className="block text-xs text-gray-400">
                {t('createEvent.panX')}
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={cropPos.x}
                  onChange={(e) => setCropPos((p) => ({ ...p, x: Number(e.target.value) }))}
                  className="mt-1 w-full accent-blue-500"
                />
              </label>
              <label className="block text-xs text-gray-400">
                {t('createEvent.panY')}
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={cropPos.y}
                  onChange={(e) => setCropPos((p) => ({ ...p, y: Number(e.target.value) }))}
                  className="mt-1 w-full accent-blue-500"
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={cropping}
                onClick={applyCrop}
                className="rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {cropping ? t('createEvent.cropping') : t('createEvent.useCoverBtn')}
              </button>
              <button
                type="button"
                disabled={cropping}
                onClick={cancelCrop}
                className="rounded-md border border-gray-700 px-3.5 py-1.5 text-sm text-gray-300 hover:border-gray-500"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {cover && (
              <div className="overflow-hidden rounded-lg border border-gray-800 bg-gray-950" style={{ maxWidth: 480 }}>
                <img src={cover.previewUrl} alt={t('createEvent.coverPreviewAlt')} className="aspect-[2/1] w-full object-cover" />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="rounded-md border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-gray-200 hover:border-gray-500 hover:text-white"
              >
                {cover ? t('createEvent.replaceCoverBtn') : t('createEvent.uploadCoverBtn')}
              </button>
              {signedIn && (
                <button
                  type="button"
                  onClick={() => setShowLibrary(true)}
                  className="rounded-md border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-gray-200 hover:border-gray-500 hover:text-white"
                >
                  {t('createEvent.pickLibraryBtn')}
                </button>
              )}
              {cover && (
                <button
                  type="button"
                  onClick={() => setCover(null)}
                  className="rounded-md border border-red-800/60 px-3 py-2 text-sm text-red-300 hover:bg-red-950/40"
                >
                  {t('eventLoc.remove')}
                </button>
              )}
            </div>
          </div>
        )}
        {coverError && <p role="alert" className="text-sm text-red-400">{coverError}</p>}
      </section>

      {/* 3. Where It Happens — Linked Virvi Spaces & Extensible World / Metaverse Locations */}
      <section className="space-y-4 border-t border-gray-800 pt-5">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">{t('createEvent.step3Title')}</h2>
          <p className="mt-0.5 text-xs text-gray-400">
            {t('createEvent.step3Hint')}
          </p>
        </div>

        {/* Optional: link your Virvi spaces */}
        {signedIn && scenes.length > 0 && (
          <div className="space-y-2 rounded-lg border border-gray-800 bg-gray-950/60 p-3.5">
            <p className="text-xs font-medium text-gray-300">{t('createEvent.linkSpacesLabel')}</p>
            <div className="flex flex-wrap gap-2">
              {scenes.map((sc) => {
                const checked = selectedSceneIds.includes(sc.id)
                return (
                  <label
                    key={sc.id}
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-xs ${
                      checked ? 'border-blue-500 bg-blue-950/50 text-white' : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSelectedSceneIds((prev) =>
                          e.target.checked ? [...prev, sc.id] : prev.filter((id) => id !== sc.id),
                        )
                      }}
                      className="accent-blue-500"
                    />
                    {sc.name}
                  </label>
                )
              })}
            </div>
          </div>
        )}

        {/* Added locations list */}
        {locations.length > 0 && (
          <ul className="space-y-2">
            {locations.map((loc, idx) => {
              const p = allPlatforms.find((x) => x.slug === loc.platformSlug)
              const platName = loc.customPlatformName || p?.name || loc.platformSlug
              return (
                <li key={`${loc.platformSlug}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950 px-3.5 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">{platName}</span>
                      {loc.isPrimary && <Badge tone="info">{t('eventLoc.primaryBadge')}</Badge>}
                      {loc.label && <span className="text-gray-300">· {loc.label}</span>}
                    </div>
                    {loc.joinUrl && <p className="truncate text-xs text-gray-500">{loc.joinUrl}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    {!loc.isPrimary && (
                      <button
                        type="button"
                        onClick={() => makePrimary(idx)}
                        className="text-xs text-blue-400 hover:text-blue-300"
                      >
                        {t('eventLoc.makePrimary')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => removeLocation(idx)}
                      className="text-xs text-red-400 hover:text-red-300"
                    >
                      {t('eventLoc.remove')}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {/* World / Metaverse Location Composer */}
        <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-950/70 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('createEvent.filterWorldsLabel')}</span>
              <input
                type="search"
                value={worldQuery}
                onChange={(e) => setWorldQuery(e.target.value)}
                placeholder={t('createEvent.filterWorldsPlaceholder')}
                className={fieldClass}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.worldSelectLabel')}</span>
              <select
                aria-label={t('eventLoc.worldSelectAria')}
                value={selectedSlug}
                onChange={(e) => {
                  setSelectedSlug(e.target.value)
                  setLocError('')
                }}
                disabled={loadingPlatforms}
                className={fieldClass}
              >
                {groupedPlatforms.map((group) => (
                  <optgroup key={group.category} label={group.label}>
                    {group.items.map((p) => (
                      <option key={p.slug} value={p.slug}>
                        {p.name}{!p.verified ? t('eventLoc.customSuffix') : ''}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          </div>

          {selectedSlug === 'decentraland' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setDclMode('parcels')}
                  className={`rounded-md border px-3 py-1 text-xs font-medium ${dclMode === 'parcels' ? 'border-blue-500 bg-blue-950/50 text-white' : 'border-gray-800 text-gray-400 hover:text-white'}`}
                >
                  {t('createEvent.dclParcelsBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => setDclMode('world')}
                  className={`rounded-md border px-3 py-1 text-xs font-medium ${dclMode === 'world' ? 'border-blue-500 bg-blue-950/50 text-white' : 'border-gray-800 text-gray-400 hover:text-white'}`}
                >
                  {t('createEvent.dclWorldBtn')}
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">
                    {dclMode === 'parcels' ? t('createEvent.parcelCoords') : t('createEvent.worldName')}
                  </span>
                  <input
                    type="text"
                    value={dclValue}
                    onChange={(e) => setDclValue(e.target.value)}
                    placeholder={dclMode === 'parcels' ? t('createEvent.parcelPlaceholder') : t('createEvent.worldPlaceholder')}
                    className={fieldClass}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('createEvent.venueLabelOpt')}</span>
                  <input
                    type="text"
                    value={locLabel}
                    onChange={(e) => setLocLabel(e.target.value)}
                    placeholder={t('eventLoc.placeLabelPlaceholder')}
                    className={fieldClass}
                  />
                </label>
              </div>
              {dclPreview?.joinUrl && (
                <p className="text-xs text-emerald-300">
                  {t('createEvent.joinLinkPreview')} <code className="text-emerald-200">{dclPreview.joinUrl}</code>
                </p>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">
                  {selectedSlug === 'virvi-ar' ? t('createEvent.venueNameCity') : t('createEvent.placeRoomOpt')}
                </span>
                <input
                  type="text"
                  value={locLabel}
                  onChange={(e) => setLocLabel(e.target.value)}
                  placeholder={selectedSlug === 'virvi-ar' ? t('createEvent.arPlaceholder') : t('createEvent.roomPlaceholder')}
                  className={fieldClass}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">
                  {t('createEvent.joinWatchUrl')}{selectedSlug === 'virvi-ar' ? t('createEvent.optMapLink') : ''}
                </span>
                <input
                  type="url"
                  value={locUrl}
                  onChange={(e) => setLocUrl(e.target.value)}
                  placeholder={selectedPlatform?.joinHint || 'https://...'}
                  className={fieldClass}
                />
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={addLocationFromComposer}
              className="inline-flex items-center gap-1.5 rounded-md border border-blue-700 bg-blue-950/50 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-900/60"
            >
              <PlusIcon size={14} /> {t('createEvent.addLocationToEvent')}
            </button>
            <button
              type="button"
              onClick={() => setShowNewWorld((v) => !v)}
              className="text-xs text-gray-400 underline underline-offset-2 hover:text-white"
            >
              {showNewWorld ? t('createEvent.hideNewWorld') : t('createEvent.addWorldNotListed')}
            </button>
          </div>

          {showNewWorld && (
            <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-3.5">
              <p className="text-xs font-medium text-white">{t('createEvent.addWorldHeading')}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  aria-label={t('createEvent.newWorldNameAria')}
                  type="text"
                  value={newWorldName}
                  onChange={(e) => setNewWorldName(e.target.value)}
                  placeholder={t('createEvent.newWorldNamePlaceholder')}
                  className={fieldClass}
                />
                <input
                  aria-label={t('createEvent.newWorldHomeAria')}
                  type="url"
                  value={newWorldUrl}
                  onChange={(e) => setNewWorldUrl(e.target.value)}
                  placeholder="https://platform-website.com"
                  className={fieldClass}
                />
                <select
                  aria-label={t('createEvent.newWorldCatAria')}
                  value={newWorldCategory}
                  onChange={(e) => setNewWorldCategory(e.target.value as MetaversePlatformCategory)}
                  className={fieldClass}
                >
                  {PLATFORM_CATEGORY_ORDER.filter((c) => c !== 'virvi').map((c) => (
                    <option key={c} value={c}>{PLATFORM_CATEGORY_LABELS[c]}</option>
                  ))}
                </select>
                <input
                  aria-label={t('createEvent.joinHintPlaceholder')}
                  type="text"
                  value={newWorldHint}
                  onChange={(e) => setNewWorldHint(e.target.value)}
                  placeholder={t('createEvent.joinHintPlaceholder')}
                  className={fieldClass}
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={creatingWorld}
                  onClick={handleCreateCustomWorld}
                  className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {creatingWorld ? t('createEvent.adding') : t('createEvent.addWorldBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewWorld(false)}
                  className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          )}

          {locError && <p role="alert" className="text-xs text-red-400">{locError}</p>}
        </div>
      </section>

      {/* 4. What's On visibility & submit */}
      <section className="space-y-4 border-t border-gray-800 pt-5">
        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-gray-200">
          <input
            type="checkbox"
            checked={listOnWhatsOn}
            onChange={(e) => setListOnWhatsOn(e.target.checked)}
            className="mt-1 accent-blue-500"
          />
          <span>
            <strong className="text-white">{t('createEvent.listWhatsOnTitle')}</strong>
            <span className="block text-xs text-gray-400">
              {t('createEvent.listWhatsOnSub')}
            </span>
          </span>
        </label>

        {error && <p role="alert" className="rounded-md border border-red-800/60 bg-red-950/40 px-3.5 py-2.5 text-sm text-red-200">{error}</p>}

        {!authLoading && !signedIn ? (
          <div className="space-y-3 rounded-lg border border-blue-800/60 bg-blue-950/30 p-4">
            <p className="text-sm text-blue-100">
              <strong>{t('createEvent.authPromptBold')}</strong>{t('createEvent.authPromptRest')}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="rounded-md bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
              >
                {t('createEvent.createAccountPublish')}
              </button>
              <button
                type="button"
                onClick={() => void handleStartAuthHandoff('signin')}
                className="rounded-md border border-gray-700 bg-gray-900 px-4 py-2.5 text-sm text-gray-200 hover:border-gray-500 hover:text-white"
              >
                {t('createEvent.signInPublish')}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={submitting || authLoading}
                className="rounded-md bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {submitting ? t('createEvent.creating') : mode === 'public' ? t('createEvent.publishEventBtn') : t('createEvent.createEventBtn')}
              </button>
              {onCancel && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onCancel}
                  className="rounded-md bg-gray-800 px-4 py-2.5 text-sm text-gray-200 hover:bg-gray-700"
                >
                  {t('common.cancel')}
                </button>
              )}
            </div>
            <p className="text-xs text-gray-400">
              {t('createEvent.afterCreateHint')}
            </p>
          </div>
        )}
      </section>

      {showLibrary && signedIn && (
        <MediaPicker
          api={api}
          accept="image/png,image/jpeg,image/webp,image/*"
          onSelect={(url, asset) => {
            if (asset?.id) {
              setCover({ kind: 'library', mediaAssetId: asset.id, previewUrl: url })
            }
            setShowLibrary(false)
          }}
          onClose={() => setShowLibrary(false)}
        />
      )}
    </form>
  )
}
