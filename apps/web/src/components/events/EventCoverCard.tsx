'use client'
/**
 * Event Cover Picture uploader & picker (LIV-289).
 * Matches Decentraland's exact Event Calendar specs: 2:1 landscape, 1340 x 670 px recommended.
 * Supports direct upload with interactive 2:1 zoom/pan cropper, picking from My Library,
 * and an optional vertical/portrait poster variant.
 */
import { useEffect, useRef, useState } from 'react'
import { fileToBase64, type useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { Badge, ConfirmAction } from '@/components/ui'
import { MediaPicker } from '@/components/MediaPicker'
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

const PREVIEW = { width: 520, height: 260 }

interface Picked {
  img: HTMLImageElement
  type: string
  objectUrl: string
}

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

function cropCanvas(p: Picked, pos: CoverCropPosition, type: 'image/jpeg' | 'image/png'): HTMLCanvasElement {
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
  return canvas
}

async function renderCoverCrop(p: Picked, pos: CoverCropPosition): Promise<Blob> {
  const type = coverOutputType(p.type)
  let blob = await toBlob(cropCanvas(p, pos, type), type, type === 'image/jpeg' ? 0.9 : undefined)
  if (blob && blob.size > EVENT_COVER_MAX_BYTES && type === 'image/png') {
    blob = await toBlob(cropCanvas(p, pos, 'image/jpeg'), 'image/jpeg', 0.9)
  }
  if (!blob) throw new Error('no_canvas')
  if (blob.size > EVENT_COVER_MAX_BYTES) throw Object.assign(new Error('too_large'), { status: 413 })
  return blob
}

export function EventCoverCard({
  eventId,
  imageUrl,
  imageWidth,
  imageHeight,
  imageVerticalUrl,
  api,
  onUpdated,
}: {
  eventId: string
  imageUrl: string | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageVerticalUrl?: string | null
  api: ReturnType<typeof useApi>
  onUpdated: (updatedEvent: any) => void
}) {
  const { t } = useI18n()
  const [picked, setPicked] = useState<Picked | null>(null)
  const [pos, setPos] = useState<CoverCropPosition>(COVER_CENTRED)
  const [showLibrary, setShowLibrary] = useState<'primary' | 'vertical' | null>(null)
  const [showVertical, setShowVertical] = useState(!!imageVerticalUrl)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const verticalFileRef = useRef<HTMLInputElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => () => { if (picked) URL.revokeObjectURL(picked.objectUrl) }, [picked])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!picked || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const r = coverCropRect(picked.img.naturalWidth, picked.img.naturalHeight, pos)
    ctx.clearRect(0, 0, PREVIEW.width, PREVIEW.height)
    ctx.drawImage(picked.img, r.sx, r.sy, r.sw, r.sh, 0, 0, PREVIEW.width, PREVIEW.height)
  }, [picked, pos])

  const choosePrimaryFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = ''
    if (!file) return
    setError('')
    const why = coverPickedFileError(file)
    if (why) return setError(why)
    const objectUrl = URL.createObjectURL(file)
    try {
      const img = await loadImage(objectUrl)
      if (coverSourceTooSmall(img.naturalWidth, img.naturalHeight)) {
        URL.revokeObjectURL(objectUrl)
        return setError(t('eventCover.errTooSmall', {
          minW: EVENT_COVER_MIN.width,
          minH: EVENT_COVER_MIN.height,
          recW: EVENT_COVER_RECOMMENDED.width,
          recH: EVENT_COVER_RECOMMENDED.height,
        }))
      }
      setPos(COVER_CENTRED)
      setPicked({ img, type: file.type, objectUrl })
    } catch {
      URL.revokeObjectURL(objectUrl)
      setError(t('eventCover.errUnreadable'))
    }
  }

  const saveCroppedPrimary = async () => {
    if (!picked) return
    setBusy(true)
    setError('')
    try {
      const blob = await renderCoverCrop(picked, pos)
      const base64 = await fileToBase64(new File([blob], 'cover', { type: blob.type }))
      const { event } = await api.uploadEventImage(eventId, { data: base64, variant: 'primary' })
      onUpdated(event)
      setPicked(null)
    } catch (err) {
      setError(coverErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const uploadVerticalFile = async (file: File | undefined) => {
    if (verticalFileRef.current) verticalFileRef.current.value = ''
    if (!file) return
    setError('')
    const why = coverPickedFileError(file)
    if (why) return setError(why)
    setBusy(true)
    try {
      const base64 = await fileToBase64(file)
      const { event } = await api.uploadEventImage(eventId, { data: base64, variant: 'vertical' })
      onUpdated(event)
    } catch (err) {
      setError(coverErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const selectFromLibrary = async (_url: string, asset: any) => {
    const variant = showLibrary ?? 'primary'
    setShowLibrary(null)
    if (!asset?.id) return
    setBusy(true)
    setError('')
    try {
      const { event } = await api.uploadEventImage(eventId, { mediaAssetId: asset.id, variant })
      onUpdated(event)
    } catch (err) {
      setError(coverErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const removeCover = async (variant: 'primary' | 'vertical') => {
    setBusy(true)
    setError('')
    try {
      const { event } = await api.deleteEventImage(eventId, variant)
      onUpdated(event)
    } catch (err) {
      setError(coverErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const w = picked?.img.naturalWidth ?? 0
  const h = picked?.img.naturalHeight ?? 0
  const maxZ = picked ? coverMaxZoom(w, h) : 1
  const crop = picked ? coverCropRect(w, h, pos) : null
  const outSize = crop ? coverOutputSize(crop) : null
  const slackX = !!crop && w - crop.sw > 0.5
  const slackY = !!crop && h - crop.sh > 0.5
  const slider = 'w-full accent-blue-500'

  return (
    <section aria-labelledby="event-cover-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="event-cover-heading" className="text-lg font-semibold">{t('eventCover.title')}</h2>
            <Badge tone="info">2:1 · {EVENT_COVER_RECOMMENDED.width} × {EVENT_COVER_RECOMMENDED.height} px</Badge>
          </div>
          <p className="mt-1 text-sm text-gray-400">
            {t('eventCover.subtitle')}
          </p>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        aria-label={t('eventCover.uploadCoverAria')}
        onChange={(e) => void choosePrimaryFile(e.target.files?.[0])}
      />
      <input
        ref={verticalFileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        aria-label={t('eventCover.uploadVerticalAria')}
        onChange={(e) => void uploadVerticalFile(e.target.files?.[0])}
      />

      {picked ? (
        <div className="space-y-3">
          <canvas
            ref={canvasRef}
            width={PREVIEW.width}
            height={PREVIEW.height}
            className="aspect-[2/1] w-full max-w-[520px] rounded-md border border-gray-700 bg-gray-950"
            aria-label={t('eventCover.previewAria')}
          />
          {outSize && (
            <p className="text-xs text-gray-400">
              {t('eventCover.savingAt', { w: outSize.width, h: outSize.height })}
            </p>
          )}
          <div className="grid max-w-[520px] gap-2 text-xs text-gray-400">
            <label className="grid gap-1">
              {t('eventCover.zoom')}
              <input
                type="range"
                className={slider}
                min={1}
                max={maxZ}
                step={0.01}
                value={pos.zoom}
                disabled={maxZ <= 1}
                onChange={(e) => setPos((p) => ({ ...p, zoom: Number(e.target.value) }))}
              />
            </label>
            <label className="grid gap-1">
              {t('eventCover.leftToRight')}
              <input
                type="range"
                className={slider}
                min={0}
                max={1}
                step={0.01}
                value={pos.x}
                disabled={!slackX}
                onChange={(e) => setPos((p) => ({ ...p, x: Number(e.target.value) }))}
              />
            </label>
            <label className="grid gap-1">
              {t('eventCover.topToBottom')}
              <input
                type="range"
                className={slider}
                min={0}
                max={1}
                step={0.01}
                value={pos.y}
                disabled={!slackY}
                onChange={(e) => setPos((p) => ({ ...p, y: Number(e.target.value) }))}
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveCroppedPrimary()}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy ? t('eventCover.savingBtn') : t('eventCover.saveBtn')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPicked(null)}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm text-gray-200 hover:bg-gray-700"
            >
              {t('eventCover.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {imageUrl ? (
            <div className="space-y-2">
              <div className="relative aspect-[2/1] w-full max-w-[520px] overflow-hidden rounded-md border border-gray-800 bg-gray-950">
                <img
                  src={imageUrl}
                  alt={t('eventCover.coverAlt')}
                  className="h-full w-full object-cover"
                />
              </div>
              {imageWidth && imageHeight && (
                <p className="text-xs text-gray-400">
                  {t('eventCover.savedAt', { w: imageWidth, h: imageHeight })}
                </p>
              )}
            </div>
          ) : (
            <div className="flex aspect-[2/1] w-full max-w-[520px] flex-col items-center justify-center rounded-md border border-dashed border-gray-700 bg-gray-950/50 p-4 text-center">
              <p className="text-sm font-medium text-gray-300">{t('eventCover.emptyTitle')}</p>
              <p className="mt-1 text-xs text-gray-500">{t('eventCover.emptyHint', { w: EVENT_COVER_RECOMMENDED.width, h: EVENT_COVER_RECOMMENDED.height })}</p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="rounded-md bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {imageUrl ? t('eventCover.uploadNewBtn') : t('eventCover.uploadBtn')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowLibrary('primary')}
              className="rounded-md border border-gray-700 px-3.5 py-2 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50"
            >
              {t('eventCover.pickLibrary')}
            </button>
            {imageUrl && (
              <ConfirmAction
                prompt={t('eventCover.removePrompt')}
                confirmLabel={t('eventCover.remove')}
                danger
                disabled={busy}
                onConfirm={() => void removeCover('primary')}
                className="rounded-md border border-red-800/60 px-3 py-2 text-sm text-red-300 hover:bg-red-950/40 disabled:opacity-50"
              >
                {t('eventCover.remove')}
              </ConfirmAction>
            )}
          </div>
        </div>
      )}

      {/* Optional portrait/vertical cover variant */}
      <div className="border-t border-gray-800 pt-3">
        <button
          type="button"
          onClick={() => setShowVertical((v) => !v)}
          className="text-xs font-medium text-gray-400 hover:text-gray-200"
        >
          {showVertical ? t('eventCover.hideVertical') : t('eventCover.addVertical')}
        </button>
        {showVertical && (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-gray-400">
              {t('eventCover.verticalHint')}
            </p>
            {imageVerticalUrl && (
              <img
                src={imageVerticalUrl}
                alt={t('eventCover.verticalAlt')}
                className="h-44 w-auto rounded-md border border-gray-800 object-cover"
              />
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => verticalFileRef.current?.click()}
                className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 disabled:opacity-50"
              >
                {imageVerticalUrl ? t('eventCover.replaceVertical') : t('eventCover.uploadVertical')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowLibrary('vertical')}
                className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 disabled:opacity-50"
              >
                {t('eventCover.pickLibrary')}
              </button>
              {imageVerticalUrl && (
                <ConfirmAction
                  prompt={t('eventCover.removeVerticalPrompt')}
                  confirmLabel={t('eventCover.remove')}
                  danger
                  disabled={busy}
                  onConfirm={() => void removeCover('vertical')}
                  className="rounded-md border border-red-800/60 px-3 py-1.5 text-xs text-red-300 hover:bg-red-950/40 disabled:opacity-50"
                >
                  {t('eventCover.removeVerticalBtn')}
                </ConfirmAction>
              )}
            </div>
          </div>
        )}
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

      {showLibrary && (
        <MediaPicker
          api={api}
          accept="image/png,image/jpeg,image/webp,image/*"
          onSelect={(url, asset) => void selectFromLibrary(url, asset)}
          onClose={() => setShowLibrary(null)}
        />
      )}
    </section>
  )
}
