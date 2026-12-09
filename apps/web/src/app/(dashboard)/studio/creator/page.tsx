'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { PageHeader, PrimaryButton } from '@/components/ui'
import { SparkleIcon } from '@/components/icons'
import { StudioTabs } from '@/components/studio/StudioTabs'
import { AiMediaGenerateDialog } from '@/components/media/AiMediaGenerateDialog'
import {
  buildAccessibleAltText,
  buildCreatorFilename,
  buildCreatorMetadata,
  CREATOR_PRESETS,
  CREATOR_STYLES,
  DCL_POSTER_MAX_BYTES,
  exportCreatorCanvas,
  getPreset,
  getPresetSize,
  getStyle,
  prefillFromEvent,
  prefillFromScene,
  renderCreatorCanvas,
  SLATE_VARIANTS,
  type CreatorEventInput,
  type CreatorLayoutId,
  type CreatorPresetId,
  type CreatorSceneInput,
  type CreatorSlateVariant,
  type CreatorSpec,
  type CreatorStyleId,
} from '@/lib/studio-creator'

const TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Seoul',
  'America/Sao_Paulo',
] as const

const LAYOUTS: { id: CreatorLayoutId; labelKey: MessageKey }[] = [
  { id: 'spotlight', labelKey: 'creator.layoutSpotlight' },
  { id: 'editorial', labelKey: 'creator.layoutEditorial' },
  { id: 'frame', labelKey: 'creator.layoutFrame' },
]

interface VideoScreenOption {
  id: string
  name: string
  properties: Record<string, unknown>
}

interface MediaBgOption {
  id: string
  filename: string
  publicUrl: string
}

/**
 * Studio Creator (LIV-255): preset-driven flyers, Decentraland event posters, What's on share cards,
 * scene thumbnails, BEAT artwork, stream slates, and billboards that auto-fill from your Virvi events
 * and scenes with live editable Virvi-typeset copy.
 */
export default function StudioCreatorPage() {
  const { t } = useI18n()
  const api = useApi()
  const { token, user } = useAuth()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const [events, setEvents] = useState<CreatorEventInput[]>([])
  const [scenes, setScenes] = useState<CreatorSceneInput[]>([])
  const [mediaImages, setMediaImages] = useState<MediaBgOption[]>([])
  const [screens, setScreens] = useState<VideoScreenOption[]>([])
  const [selectedScreenId, setSelectedScreenId] = useState<string>('')
  const [selectedBgUrl, setSelectedBgUrl] = useState<string>('')
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null)
  const [showAiBg, setShowAiBg] = useState(false)
  const [timeZone, setTimeZone] = useState<string>(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    } catch {
      return 'UTC'
    }
  })

  const [spec, setSpec] = useState<CreatorSpec>({
    presetId: 'event_flyer',
    sizeId: 'square',
    styleId: 'neon_club',
    layoutId: 'spotlight',
    eyebrow: 'LIVE EVENT',
    title: 'Opening Night Live',
    subtitle: 'Music, interactive visuals, and exclusive BEAT collectibles.',
    dateLine: 'Fri, Dec 11 · 8:00 PM EST',
    locationLine: 'Decentraland · Virvi Plaza',
    hostLine: '',
    accentColor: '#22d3ee',
    fontChoice: 'sans',
    aiGenerated: true,
    aiPrompt: '',
    aiModel: 'virvi-creator-typesetter-v1',
    eventId: null,
    sceneId: null,
  })

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [previewBytes, setPreviewBytes] = useState<number>(0)

  const preset = useMemo(() => getPreset(spec.presetId), [spec.presetId])
  const size = useMemo(() => getPresetSize(spec.presetId, spec.sizeId), [spec.presetId, spec.sizeId])
  const altText = useMemo(() => buildAccessibleAltText(spec), [spec])

  // Load user's events, scenes, and Media Library images
  useEffect(() => {
    if (!token) return
    let live = true
    api.getEvents()
      .then((d) => {
        if (!live) return
        setEvents(
          (d.events ?? []).map((e: any) => ({
            id: e.id,
            name: e.name ?? 'Untitled event',
            description: e.description ?? '',
            eventStart: e.eventStart ?? e.event_start ?? null,
            eventEnd: e.eventEnd ?? e.event_end ?? null,
            hostName: e.hostName ?? user?.displayName ?? null,
            sceneName: e.sceneName ?? e.scenes?.[0]?.name ?? null,
            platform: e.platform ?? 'decentraland',
            locationLabel: e.locationLabel ?? null,
          })),
        )
      })
      .catch(() => {})

    api.getScenes()
      .then((d) => {
        if (!live) return
        setScenes(
          (d.scenes ?? []).map((s: any) => ({
            id: s.id,
            name: s.name ?? 'Untitled scene',
            platform: s.platform ?? 'decentraland',
            thumbnailUrl: s.thumbnailUrl ?? s.thumbnail_url ?? null,
            world: s.world ?? null,
            baseParcel: s.baseParcel ?? s.base_parcel ?? null,
          })),
        )
      })
      .catch(() => {})

    api.getMedia()
      .then((d) => {
        if (!live) return
        const imgs = (d.assets ?? [])
          .filter((a: any) => typeof a.contentType === 'string' && a.contentType.startsWith('image/') && a.publicUrl)
          .slice(0, 40)
          .map((a: any) => ({ id: a.id, filename: a.filename, publicUrl: a.publicUrl }))
        setMediaImages(imgs)
      })
      .catch(() => {})

    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // Load video screens whenever a scene is chosen (for 1-click "Set as screen off-image")
  useEffect(() => {
    if (!token || !spec.sceneId) {
      setScreens([])
      setSelectedScreenId('')
      return
    }
    let live = true
    api.getScene(spec.sceneId)
      .then((d: any) => {
        if (!live) return
        const activePresetId = d.scene?.activePresetId ?? d.scene?.active_preset_id
        const presets = d.presets ?? d.scene?.presets ?? []
        const activePreset = presets.find((p: any) => p.id === activePresetId) ?? presets[0]
        const rawElements = activePreset?.elements ?? d.elements ?? []
        const vids: VideoScreenOption[] = rawElements
          .filter((el: any) => el.type === 'video')
          .map((el: any) => ({ id: el.id, name: el.name || 'Video Screen', properties: el.properties ?? {} }))
        setScreens(vids)
        setSelectedScreenId(vids[0]?.id ?? '')
      })
      .catch(() => {
        if (live) {
          setScreens([])
          setSelectedScreenId('')
        }
      })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, spec.sceneId])

  // Load selected Media Library image as optional background layer
  useEffect(() => {
    if (!selectedBgUrl) {
      setBgImage(null)
      return
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => setBgImage(img)
    img.onerror = () => setBgImage(null)
    img.src = selectedBgUrl
  }, [selectedBgUrl])

  // Re-render canvas whenever spec or background changes
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    renderCreatorCanvas(canvas, spec, bgImage)
    try {
      const exported = exportCreatorCanvas(canvas, size)
      setPreviewBytes(exported.bytes)
    } catch {
      setPreviewBytes(0)
    }
  }, [spec, bgImage, size])

  const selectPreset = (presetId: CreatorPresetId) => {
    const nextPreset = getPreset(presetId)
    setSpec((prev) => {
      const base: CreatorSpec = { ...prev, presetId, sizeId: nextPreset.sizes[0].id }
      if (presetId === 'screen_slate') {
        const v = SLATE_VARIANTS.starting_soon
        return { ...base, eyebrow: v.eyebrow, title: v.title, subtitle: v.subtitle }
      }
      if (presetId === 'beat_artwork') {
        return { ...base, eyebrow: 'VIRVI BEAT' }
      }
      return base
    })
    setNotice(null)
    setError(null)
  }

  const selectStyle = (styleId: CreatorStyleId) => {
    const st = getStyle(styleId)
    setSpec((prev) => ({ ...prev, styleId, accentColor: st.accent }))
  }

  const applyEvent = (eventId: string) => {
    if (!eventId) {
      setSpec((prev) => ({ ...prev, eventId: null }))
      return
    }
    const ev = events.find((e) => e.id === eventId)
    if (!ev) return
    setSpec((prev) => ({ ...prev, ...prefillFromEvent(ev, timeZone, user?.displayName) }))
    setNotice(t('creator.filledFromEvent', { name: ev.name }))
  }

  const applyScene = (sceneId: string) => {
    if (!sceneId) {
      setSpec((prev) => ({ ...prev, sceneId: null }))
      return
    }
    const sc = scenes.find((s) => s.id === sceneId)
    if (!sc) return
    setSpec((prev) => ({
      ...prev,
      ...(prev.presetId === 'screen_slate' ? { sceneId: sc.id, locationLine: sc.name } : prefillFromScene(sc, user?.displayName)),
    }))
    if (sc.thumbnailUrl && spec.styleId === 'match_scene') {
      setSelectedBgUrl(sc.thumbnailUrl)
    }
    setNotice(t('creator.connectedScene', { name: sc.name }))
  }

  const applySlateVariant = (variant: CreatorSlateVariant) => {
    const v = SLATE_VARIANTS[variant]
    setSpec((prev) => ({ ...prev, eyebrow: v.eyebrow, title: v.title, subtitle: v.subtitle }))
  }

  const renderForSize = (targetSizeId: string) => {
    const offscreen = document.createElement('canvas')
    const targetSpec: CreatorSpec = { ...spec, sizeId: targetSizeId }
    const targetSize = getPresetSize(targetSpec.presetId, targetSizeId)
    renderCreatorCanvas(offscreen, targetSpec, bgImage)
    return {
      exported: exportCreatorCanvas(offscreen, targetSize),
      filename: buildCreatorFilename(targetSpec),
      metadata: buildCreatorMetadata(targetSpec),
      targetSize,
    }
  }

  const handleSaveToMedia = async () => {
    setBusyAction('save')
    setError(null)
    setNotice(null)
    try {
      const { exported, filename, metadata } = renderForSize(spec.sizeId)
      const res = await api.uploadMedia(filename, exported.contentType, exported.base64, metadata)
      setNotice(t('creator.savedMedia', { filename: res.asset?.filename ?? filename, kb: Math.round(exported.bytes / 1024) }))
    } catch (e: any) {
      setError(e?.message ?? t('creator.errSaveMedia'))
    } finally {
      setBusyAction(null)
    }
  }

  const handleSaveAllFlyerSizes = async () => {
    setBusyAction('save_all')
    setError(null)
    setNotice(null)
    try {
      const flyerPreset = getPreset('event_flyer')
      for (const s of flyerPreset.sizes) {
        const { exported, filename, metadata } = renderForSize(s.id)
        await api.uploadMedia(filename, exported.contentType, exported.base64, metadata)
      }
      setNotice(t('creator.savedAllFlyers'))
    } catch (e: any) {
      setError(e?.message ?? t('creator.errSaveAllFlyers'))
    } finally {
      setBusyAction(null)
    }
  }

  const handleSetSceneThumbnail = async () => {
    if (!spec.sceneId) {
      setError(t('creator.errPickSceneThumb'))
      return
    }
    setBusyAction('thumbnail')
    setError(null)
    setNotice(null)
    try {
      const { exported } = renderForSize('thumb_16_9')
      await api.setSceneThumbnail(spec.sceneId, exported.base64)
      setNotice(t('creator.updatedSceneThumb'))
    } catch (e: any) {
      setError(e?.message ?? t('creator.errUpdateSceneThumb'))
    } finally {
      setBusyAction(null)
    }
  }

  const handleSetScreenOffImage = async () => {
    const screen = screens.find((s) => s.id === selectedScreenId)
    if (!screen) {
      setError(t('creator.errPickScreen'))
      return
    }
    setBusyAction('screen_off')
    setError(null)
    setNotice(null)
    try {
      const { exported, filename, metadata } = renderForSize('slate_hd')
      const uploaded = await api.uploadMedia(filename, exported.contentType, exported.base64, metadata)
      const publicUrl = uploaded.asset?.publicUrl
      if (!publicUrl) throw new Error('Uploaded image returned no URL')
      await api.updateElement(screen.id, {
        properties: { ...screen.properties, offImageSrc: publicUrl, offType: 1 },
      })
      setNotice(t('creator.savedScreenOff', { name: screen.name }))
    } catch (e: any) {
      setError(e?.message ?? t('creator.errScreenOff'))
    } finally {
      setBusyAction(null)
    }
  }

  const handleDownload = () => {
    const { exported, filename } = renderForSize(spec.sizeId)
    const link = document.createElement('a')
    link.href = exported.dataUrl
    link.download = filename
    link.click()
    setNotice(t('creator.downloaded', { filename, kb: Math.round(exported.bytes / 1024) }))
  }

  return (
    <div className="mx-auto max-w-7xl">
      <StudioTabs active="creator" />
      <PageHeader
        crumbs={[t('library.crumbWorkspace'), { label: t('studio.navAria'), href: '/studio' }, t('creator.crumb')]}
        title={t('creator.title')}
        subtitle={t('creator.subtitle')}
      />

      {error && (
        <div role="alert" className="mb-4 rounded-lg border border-red-800 bg-red-950/50 px-4 py-2.5 text-sm text-red-200">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="mb-4 rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Controls Column */}
        <div className="space-y-5 lg:col-span-5">
          {/* 1. Preset & Size */}
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-4 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('creator.step1')}</h2>
            <div className="grid grid-cols-2 gap-2">
              {CREATOR_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => selectPreset(p.id)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                    spec.presetId === p.id
                      ? 'border-blue-500 bg-blue-500/15 text-white'
                      : 'border-gray-800 bg-gray-950 text-gray-300 hover:border-gray-700'
                  }`}
                >
                  <span className="block font-medium">{p.label}</span>
                  <span className="mt-0.5 block text-[11px] text-gray-400">{p.sizes.length === 1 ? t('creator.sizeOne') : t('creator.sizeMany', { count: p.sizes.length })}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-gray-400">{preset.description}</p>
            <label className="block text-xs text-gray-400">
              {t('creator.outputSize')}
              <select
                value={spec.sizeId}
                onChange={(e) => setSpec((prev) => ({ ...prev, sizeId: e.target.value }))}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
              >
                {preset.sizes.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
            </label>
            {spec.presetId === 'screen_slate' && (
              <div className="flex flex-wrap gap-2 pt-1">
                {(['starting_soon', 'be_right_back', 'thanks'] as CreatorSlateVariant[]).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => applySlateVariant(v)}
                    className="rounded border border-gray-700 bg-gray-950 px-2.5 py-1 text-xs text-gray-200 hover:border-blue-500"
                  >
                    {SLATE_VARIANTS[v].title}
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* 2. Auto-fill from Virvi Event or Scene */}
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-4 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('creator.step2')}</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs text-gray-400">
                {t('creator.virviEvent')}
                <select
                  value={spec.eventId ?? ''}
                  onChange={(e) => applyEvent(e.target.value)}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-sm text-white"
                >
                  <option value="">{t('creator.noneManual')}</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>{ev.name}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs text-gray-400">
                {t('creator.virviScene')}
                <select
                  value={spec.sceneId ?? ''}
                  onChange={(e) => applyScene(e.target.value)}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-sm text-white"
                >
                  <option value="">{t('creator.none')}</option>
                  {scenes.map((sc) => (
                    <option key={sc.id} value={sc.id}>{sc.name}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block text-xs text-gray-400">
              {t('creator.eventTimezone')}
              <select
                value={timeZone}
                onChange={(e) => {
                  const tz = e.target.value
                  setTimeZone(tz)
                  if (spec.eventId) {
                    const ev = events.find((item) => item.id === spec.eventId)
                    if (ev) setSpec((prev) => ({ ...prev, ...prefillFromEvent(ev, tz, user?.displayName) }))
                  }
                }}
                className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-sm text-white"
              >
                {!TIMEZONES.includes(timeZone as any) && <option value={timeZone}>{timeZone}</option>}
                {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
              </select>
            </label>
          </section>

          {/* 3. Style, Layout & Typeset Copy */}
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-4 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('creator.step3')}</h2>
            <div className="flex flex-wrap gap-1.5">
              {CREATOR_STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => selectStyle(st.id)}
                  className={`rounded-md border px-2.5 py-1 text-xs ${
                    spec.styleId === st.id
                      ? 'border-blue-500 bg-blue-500/15 text-white'
                      : 'border-gray-800 bg-gray-950 text-gray-300 hover:border-gray-700'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block text-xs text-gray-400">
                {t('creator.layout')}
                <select
                  value={spec.layoutId}
                  onChange={(e) => setSpec((prev) => ({ ...prev, layoutId: e.target.value as CreatorLayoutId }))}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-2 py-1.5 text-xs text-white"
                >
                  {LAYOUTS.map((l) => <option key={l.id} value={l.id}>{t(l.labelKey)}</option>)}
                </select>
              </label>
              <label className="block text-xs text-gray-400">
                {t('creator.typography')}
                <select
                  value={spec.fontChoice}
                  onChange={(e) => setSpec((prev) => ({ ...prev, fontChoice: e.target.value as CreatorSpec['fontChoice'] }))}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-2 py-1.5 text-xs text-white"
                >
                  <option value="sans">{t('creator.fontSans')}</option>
                  <option value="display">{t('creator.fontDisplay')}</option>
                  <option value="serif">{t('creator.fontSerif')}</option>
                  <option value="mono">{t('creator.fontMono')}</option>
                </select>
              </label>
              <label className="block text-xs text-gray-400">
                {t('creator.accentColor')}
                <input
                  type="color"
                  value={spec.accentColor}
                  onChange={(e) => setSpec((prev) => ({ ...prev, accentColor: e.target.value }))}
                  className="mt-1 h-8 w-full cursor-pointer rounded border border-gray-800 bg-gray-950 px-1"
                />
              </label>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-gray-400">{t('creator.bgArtwork')}</span>
                <button
                  type="button"
                  onClick={() => setShowAiBg(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/20"
                >
                  <SparkleIcon size={12} /> {t('aiMedia.openBgBtn')}
                </button>
              </div>
              {mediaImages.length > 0 && (
                <select
                  aria-label={t('creator.bgArtwork')}
                  value={selectedBgUrl}
                  onChange={(e) => setSelectedBgUrl(e.target.value)}
                  className="w-full rounded border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="">{t('creator.proceduralBackdrop')}</option>
                  {mediaImages.map((m) => (
                    <option key={m.id} value={m.publicUrl}>{m.filename}</option>
                  ))}
                </select>
              )}
            </div>
            {showAiBg && (
              <AiMediaGenerateDialog
                onClose={() => setShowAiBg(false)}
                allowVideo={false}
                defaultPreset={
                  spec.presetId === 'beat_artwork'
                    ? 'beat'
                    : spec.presetId === 'billboard_ad'
                      ? 'billboard'
                      : 'screen'
                }
                initialPrompt={spec.aiPrompt || spec.title}
                referenceImages={mediaImages}
                saveLabelMode="use"
                onSaved={(savedAssets, meta) => {
                  const first = savedAssets[0]
                  if (first?.publicUrl) {
                    setMediaImages((prev) => [
                      { id: first.id, filename: first.filename, publicUrl: first.publicUrl },
                      ...prev.filter((m) => m.id !== first.id),
                    ])
                    setSelectedBgUrl(first.publicUrl)
                    setSpec((prev) => ({ ...prev, aiGenerated: true, aiPrompt: meta.prompt, aiModel: meta.model }))
                    setNotice(t('aiMedia.savedNotice'))
                  }
                }}
              />
            )}

            <div className="space-y-2 pt-1">
              <label className="block text-xs text-gray-400">
                {t('creator.eyebrowBadge')}
                <input
                  type="text"
                  value={spec.eyebrow}
                  onChange={(e) => setSpec((prev) => ({ ...prev, eyebrow: e.target.value }))}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
                />
              </label>
              <label className="block text-xs text-gray-400">
                {t('creator.headline')}
                <input
                  type="text"
                  value={spec.title}
                  onChange={(e) => setSpec((prev) => ({ ...prev, title: e.target.value }))}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
                />
              </label>
              <label className="block text-xs text-gray-400">
                {t('creator.subtitleField')}
                <input
                  type="text"
                  value={spec.subtitle}
                  onChange={(e) => setSpec((prev) => ({ ...prev, subtitle: e.target.value }))}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
                />
              </label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block text-xs text-gray-400">
                  {t('creator.dateAndTime')}
                  <input
                    type="text"
                    value={spec.dateLine}
                    onChange={(e) => setSpec((prev) => ({ ...prev, dateLine: e.target.value }))}
                    className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
                  />
                </label>
                <label className="block text-xs text-gray-400">
                  {t('creator.location')}
                  <input
                    type="text"
                    value={spec.locationLine}
                    onChange={(e) => setSpec((prev) => ({ ...prev, locationLine: e.target.value }))}
                    className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
                  />
                </label>
              </div>
              <label className="block text-xs text-gray-400">
                {t('creator.hostCredit')}
                <input
                  type="text"
                  value={spec.hostLine}
                  onChange={(e) => setSpec((prev) => ({ ...prev, hostLine: e.target.value }))}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
                />
              </label>
              <label className="block text-xs text-gray-400">
                {t('creator.artDirectionPrompt')}
                <input
                  type="text"
                  placeholder={t('creator.artDirectionPlaceholder')}
                  value={spec.aiPrompt}
                  onChange={(e) => setSpec((prev) => ({ ...prev, aiPrompt: e.target.value }))}
                  className="mt-1 w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white"
                />
              </label>
            </div>
          </section>
        </div>

        {/* Live Preview & Actions Column */}
        <div className="space-y-4 lg:col-span-7">
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">{preset.label} · {size.width}×{size.height}</h2>
                <p className="text-xs text-gray-400">{preset.useCase}</p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="rounded bg-gray-800 px-2 py-0.5 text-gray-300">
                  {previewBytes > 0 ? `${Math.round(previewBytes / 1024)} KB` : '—'}
                </span>
                {size.maxBytes && (
                  <span
                    className={`rounded px-2 py-0.5 ${
                      previewBytes <= DCL_POSTER_MAX_BYTES ? 'bg-emerald-950 text-emerald-300' : 'bg-amber-950 text-amber-300'
                    }`}
                  >
                    DCL ≤500 KB
                  </span>
                )}
                <span className="rounded bg-purple-950/70 px-2 py-0.5 text-purple-200">{t('creator.aiProvenanceBadge')}</span>
              </div>
            </div>

            <div className="flex items-center justify-center rounded-lg border border-gray-800 bg-gray-950 p-4">
              <canvas
                ref={canvasRef}
                aria-label={altText}
                className="max-h-[540px] max-w-full rounded shadow-xl object-contain"
              />
            </div>

            {/* Primary Save / Apply Actions */}
            <div className="flex flex-wrap items-center gap-2">
              <PrimaryButton type="button" disabled={!!busyAction} onClick={handleSaveToMedia}>
                {busyAction === 'save' ? t('creator.saving') : t('creator.saveToMedia')}
              </PrimaryButton>
              {spec.presetId === 'event_flyer' && (
                <button
                  type="button"
                  disabled={!!busyAction}
                  onClick={handleSaveAllFlyerSizes}
                  className="rounded-md border border-blue-600/60 bg-blue-950/40 px-3 py-2 text-sm font-medium text-blue-200 hover:bg-blue-900/50 disabled:opacity-50"
                >
                  {busyAction === 'save_all' ? t('creator.saving3Sizes') : t('creator.saveAll3Sizes')}
                </button>
              )}
              {spec.presetId === 'scene_thumbnail' && (
                <button
                  type="button"
                  disabled={!!busyAction || !spec.sceneId}
                  onClick={handleSetSceneThumbnail}
                  className="rounded-md border border-emerald-600/60 bg-emerald-950/40 px-3 py-2 text-sm font-medium text-emerald-200 hover:bg-emerald-900/50 disabled:opacity-50"
                >
                  {busyAction === 'thumbnail' ? t('creator.updating') : t('creator.setAsSceneThumb')}
                </button>
              )}
              <button
                type="button"
                disabled={!!busyAction}
                onClick={handleDownload}
                className="rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50"
              >
                {t('creator.downloadFormat', { format: size.format.toUpperCase() })}
              </button>
            </div>

            {/* One-click Video Screen Off-Image picker for Screen Slates */}
            {spec.presetId === 'screen_slate' && (
              <div className="rounded-lg border border-gray-800 bg-gray-950 p-3 space-y-2">
                <p className="text-xs font-medium text-gray-300">{t('creator.useAsOffImageTitle')}</p>
                {!spec.sceneId ? (
                  <p className="text-xs text-gray-500">{t('creator.pickSceneForScreen')}</p>
                ) : screens.length === 0 ? (
                  <p className="text-xs text-gray-500">{t('creator.noScreensInPreset')}</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={t('creator.targetScreenAria')}
                      value={selectedScreenId}
                      onChange={(e) => setSelectedScreenId(e.target.value)}
                      className="rounded border border-gray-800 bg-gray-900 px-3 py-1.5 text-sm text-white"
                    >
                      {screens.map((sc) => (
                        <option key={sc.id} value={sc.id}>{sc.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!!busyAction}
                      onClick={handleSetScreenOffImage}
                      className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {busyAction === 'screen_off' ? t('creator.applying') : t('creator.setAsScreenOff')}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Accessible Alt Text & Provenance Summary */}
            <div className="rounded-lg border border-gray-800 bg-gray-950/70 p-3 text-xs text-gray-400 space-y-1">
              <p><strong className="text-gray-300">{t('creator.altTextLabel')}</strong> {altText}</p>
              <p>
                <strong className="text-gray-300">{t('creator.provenanceLabel')}</strong> {t('creator.provenanceBodyBefore')} <span className="text-purple-300">{t('creator.provenanceBadgeText')}</span> {t('creator.provenanceBodyAfter', { model: spec.aiModel })}
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
