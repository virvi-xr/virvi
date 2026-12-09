'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useApi } from '@/lib/api'
import { PencilIcon } from '@/components/icons'
import { AnnotateCanvas, AnnotateToolbar, useAnnotateSession } from '@/components/studio/AnnotateOverlay'
import { refusalMessage, type StudioDetail } from '@/lib/studio'
import SpinStage, { type SpinFrameInfo } from './SpinStage'

/** `viewOnly` (a viewer, LIV-159): the walk-through when it is rendered, never one asked for. */
type Props = { designId: string; detail: StudioDetail; onChanged: () => Promise<void>; viewOnly?: boolean; onAnnotated?: (note: string) => void }

/** Walk-through: the building at eye height, in through the door, round every room and up every stair, its furniture placed. */
export default function TourStep({ designId, detail, onChanged, viewOnly = false, onAnnotated }: Props) {
  const api = useApi()
  const shown = detail.set.views.tour
  const [asking, setAsking] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [annotating, setAnnotating] = useState(false)
  const [activeFrame, setActiveFrame] = useState<SpinFrameInfo | null>(null)
  const closeAnnotate = useCallback(() => setAnnotating(false), [])
  // The design says whether the walk-through is rendered; its frame urls come from asking for it
  const [frames, setFrames] = useState<{ id: string; urls: string[] } | null>(null)
  const framesId = `${detail.set.revisions}/${shown?.renderedAt}`
  useEffect(() => {
    if (shown?.status !== 'ready' || frames?.id === framesId) return
    ;(viewOnly ? api.getStudioSetFrames(designId) : api.requestStudioSetRender(designId))
      .then((r) => { if ('urls' in r) setFrames({ id: framesId, urls: r.urls }) })
      .catch((err) => setError(refusalMessage(err as never, new Date()).text))
  }, [framesId, shown?.status]) // eslint-disable-line react-hooks/exhaustive-deps
  const urls = frames?.id === framesId ? frames.urls : []

  // It renders after every prompt; asking covers a design opened before that, and a failed one waits for Try again
  useEffect(() => {
    if (viewOnly || shown || asking === detail.set.revisions) return
    setAsking(detail.set.revisions)
    api.requestStudioSetRender(designId).then(onChanged)
      .catch((err) => setError(refusalMessage(err as never, new Date()).text))
  }, [detail.set.revisions, shown]) // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async () => {
    setError(null)
    try { await api.requestStudioSetRender(designId); await onChanged() } catch (err) { setError(refusalMessage(err as never, new Date()).text) }
  }

  const ready = shown?.status === 'ready' && urls.length > 0
  const annotateFrameUrl = ready ? (activeFrame?.url ?? urls[0] ?? null) : null
  const annotateContext = useMemo(() => ({
    subject: detail.design.name,
    view: 'walk-through',
    frame: activeFrame?.frame,
    totalFrames: activeFrame?.total ?? urls.length,
  }), [detail.design.name, activeFrame, urls.length])
  const annotate = useAnnotateSession({
    active: annotating,
    designId,
    frameUrl: annotateFrameUrl,
    context: annotateContext,
    onChanged,
    onAttached: onAnnotated,
    onClose: closeAnnotate,
  })

  return (
    <>
      <div className="relative mx-auto aspect-square w-full max-w-[560px] bg-gray-950">
        {ready ? (
          <>
            <SpinStage view="tour" urls={urls} loop fps={shown!.fps ?? undefined} paused={annotating} onFrameChange={setActiveFrame} label="Walking through the building" />
            {annotating && <AnnotateCanvas session={annotate} />}
          </>
        ) : shown?.status === 'ready' ? (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-gray-400" aria-live="polite">Loading…</p>
        ) : shown?.status === 'failed' ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center text-sm text-gray-400">
            <p>The walk-through didn’t render.</p>
            {!viewOnly && <button type="button" onClick={retry} className="text-blue-300 underline">Try again</button>}
          </div>
        ) : viewOnly && shown?.status !== 'queued' ? (
          <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-gray-400">The walk-through hasn’t been rendered yet.</p>
        ) : (
          <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-gray-400" aria-live="polite">
            Walking through the building with its decor in place. It takes about a minute.
          </p>
        )}
      </div>
      <div className="space-y-2 border-t border-gray-800 p-3">
        {annotating && <AnnotateToolbar session={annotate} onCancel={closeAnnotate} />}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-gray-500">The way a visitor walks in: through the door, round the rooms and up the stairs. Drag to scrub.</p>
          {!viewOnly && annotateFrameUrl && !annotating && (
            <button type="button" onClick={() => setAnnotating(true)}
              className="flex items-center gap-1.5 rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-700 hover:text-white">
              <PencilIcon size={14} /> Annotate frame
            </button>
          )}
        </div>
        {error && <p className="text-sm text-amber-300" role="alert">{error}</p>}
      </div>
    </>
  )
}
