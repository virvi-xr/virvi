'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useApi } from '@/lib/api'
import { PencilIcon } from '@/components/icons'
import { Badge, type Tone } from '@/components/ui'
import { AnnotateCanvas, AnnotateToolbar, useAnnotateSession } from '@/components/studio/AnnotateOverlay'
import {
  checkedEmotes, emoteSoundOf, emoteState, refusalMessage, setViewKey, OWN_EMOTE,
  type EmoteState, type RenderView, type StudioDetail,
} from '@/lib/studio'
import SpinStage, { type SpinFrameInfo } from './SpinStage'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const SHAPES: readonly (readonly ['male' | 'female', MessageKey])[] = [['male', 'studioWs.shapeMale'], ['female', 'studioWs.shapeFemale']]
const OUTFITS: readonly (readonly [RenderView['outfit'], MessageKey])[] = [
  ['default', 'studioWs.outfitDefault'],
  ['outfit-2', 'studioWs.outfit2'],
  ['outfit-3', 'studioWs.outfit3'],
]
export const STATE_BADGE: Record<EmoteState, { label: string; tone: Tone } | null> = {
  unchecked: null,
  fine: { label: 'Looks fine', tone: 'success' },
  clipping: { label: 'Clipping reported', tone: 'warning' },
  fixing: { label: 'Being fixed…', tone: 'info' },
}
export const STATE_BADGE_KEYS: Record<EmoteState, { labelKey: MessageKey; tone: Tone } | null> = {
  unchecked: null,
  fine: { labelKey: 'studioWs.emoteStateFine', tone: 'success' },
  clipping: { labelKey: 'studioWs.emoteStateClipping', tone: 'warning' },
  fixing: { labelKey: 'studioWs.emoteStateFixing', tone: 'info' },
}
export const emoteName = (emote: string, ownLabel = 'Your emote') => emote === OWN_EMOTE ? ownLabel : emote[0].toUpperCase() + emote.slice(1)

export type EmoteTarget = { emote: string; bodyShape: 'male' | 'female' }

/** Said when Finalize has nothing ticked: there are no pieces to check together. */
export const NONE_TICKED = 'No pieces are ticked in Finalize, so there’s nothing to check. Tick a piece to see its emotes.'

/** Said while the emotes are Finalize's selection rather than every piece. */
export const WORN_NOTE = 'Showing the pieces you’re finalizing, with any you’ve finalized before. Pieces you didn’t tick aren’t worn.'

/**
 * `categories`: Finalize's selection, when only some pieces are ticked. `detail.set` is then that selection's (the
 * chosen and finalized pieces worn together), and every view, check and clipping report is for it.
 */
type Props = { designId: string; detail: StudioDetail; target: EmoteTarget | null; onChanged: () => Promise<void>; categories?: string[] | null; viewOnly?: boolean; onAnnotated?: (note: string) => void }

/** Emotes: every piece worn together, one emote at a time, and the person says whether it looks fine or clips. */
export default function EmotesStep({ designId, detail, target, onChanged, categories = null, viewOnly = false, onAnnotated }: Props) {
  const { t } = useI18n()
  const api = useApi()
  const kind = detail.design.kind
  const emotes = checkedEmotes(kind)
  const [emote, setEmote] = useState(target?.emote ?? emotes[0])
  const [bodyShape, setBodyShape] = useState<'male' | 'female'>(target?.bodyShape ?? 'male')
  const [outfit, setOutfit] = useState<RenderView['outfit']>('default')
  const [asking, setAsking] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [annotating, setAnnotating] = useState(false)
  const [activeFrame, setActiveFrame] = useState<SpinFrameInfo | null>(null)
  const closeAnnotate = useCallback(() => setAnnotating(false), [])

  useEffect(() => {
    setAnnotating(false)
  }, [emote, bodyShape, outfit])

  useEffect(() => {
    if (target) { setEmote(target.emote); setBodyShape(target.bodyShape) }
  }, [target])

  const view: RenderView = { bodyShape, outfit, emote: kind === 'emote' ? null : emote }
  const key = setViewKey(kind, view)
  const shown = detail.set.views[key]
  // The design says which views are rendered; a rendered view's frame urls come from asking for it
  const [frames, setFrames] = useState<{ id: string; urls: string[] } | null>(null)
  const framesId = `${detail.set.revisions}/${key}/${shown?.renderedAt}`
  useEffect(() => {
    if (shown?.status !== 'ready' || frames?.id === framesId) return
    ;(viewOnly ? api.getStudioSetFrames(designId, view, categories) : api.requestStudioSetRender(designId, view, categories))
      .then((r) => { if ('urls' in r) setFrames({ id: framesId, urls: r.urls }) })
      .catch((err) => setError(refusalMessage(err as never, new Date()).text))
  }, [framesId, shown?.status]) // eslint-disable-line react-hooks/exhaustive-deps
  const urls = frames?.id === framesId ? frames.urls : []
  const hasPieces = detail.pieces.some((p) => p.revision)

  // An emote renders the first time someone opens it; a failed one waits for the person to ask again
  useEffect(() => {
    if (viewOnly || !hasPieces || shown || asking === `${detail.set.revisions}/${key}`) return
    setAsking(`${detail.set.revisions}/${key}`)
    api.requestStudioSetRender(designId, view, categories).then(onChanged)
      .catch((err) => setError(refusalMessage(err as never, new Date()).text))
  }, [key, detail.set.revisions, hasPieces, shown]) // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async () => {
    setError(null)
    try { await api.requestStudioSetRender(designId, view, categories); await onChanged() } catch (err) { setError(refusalMessage(err as never, new Date()).text) }
  }
  const act = async (fn: () => Promise<unknown>) => {
    setSending(true)
    setError(null)
    try {
      await fn()
      await onChanged()
    } catch (err) {
      const e = err as { status?: number; body?: Record<string, unknown> }
      setError(refusalMessage({ ...e, body: { ...e.body, emote } } as never, new Date()).text)
    } finally {
      setSending(false)
    }
  }

  const state = emoteState(detail, emote, bodyShape)
  const busy = detail.activeJob?.type === 'prompt'
  const ready = shown?.status === 'ready' && urls.length > 0
  const fixes = detail.set.freeFixesLeft[emote] ?? 0
  const annotateFrameUrl = ready ? (activeFrame?.url ?? urls[0] ?? null) : null
  const annotateContext = useMemo(() => ({
    subject: kind === 'emote' ? detail.design.name : emoteName(emote),
    view: `${bodyShape}, ${outfit}`,
    frame: activeFrame?.frame,
    totalFrames: activeFrame?.total ?? urls.length,
  }), [kind, detail.design.name, emote, bodyShape, outfit, activeFrame, urls.length])
  const annotate = useAnnotateSession({
    active: annotating,
    designId,
    frameUrl: annotateFrameUrl,
    context: annotateContext,
    onChanged,
    onAttached: onAnnotated,
    onClose: closeAnnotate,
  })
  const toggle = (on: boolean, label: string, onClick: () => void) => (
    <button key={label} type="button" aria-pressed={on} onClick={onClick}
      className={`rounded px-2.5 py-1 text-sm ${on ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}>{label}</button>
  )

  return (
    <>
      {kind !== 'emote' && (
        <div className="flex flex-wrap gap-1 border-b border-gray-800 p-2" role="group" aria-label={t('studioWs.emoteGroupAria')}>
          {emotes.map((e) => {
            const b = STATE_BADGE_KEYS[emoteState(detail, e, bodyShape)]
            return (
              <button key={e} type="button" aria-pressed={emote === e} onClick={() => { setEmote(e); setError(null) }}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-sm ${emote === e ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}>
                {emoteName(e, t('studioWs.yourEmote'))}
                {b && <Badge tone={b.tone}>{t(b.labelKey)}</Badge>}
              </button>
            )
          })}
        </div>
      )}
      <div className="relative mx-auto aspect-square w-full max-w-[560px] bg-gray-950">
        {!hasPieces ? (
          <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-gray-400">{t('studioWs.nothingBuiltYet')}</p>
        ) : ready ? (
          <>
            <SpinStage view={key} urls={urls} loop fps={shown!.fps ?? undefined} sound={emoteSoundOf(detail)}
              paused={annotating} onFrameChange={setActiveFrame}
              label={categories
                ? t('studioWs.emoteSpinLabelSelected', { name: emoteName(emote, t('studioWs.yourEmote')), shape: bodyShape === 'male' ? t('studioWs.shapeMale') : t('studioWs.shapeFemale') })
                : t('studioWs.emoteSpinLabelAll', { name: emoteName(emote, t('studioWs.yourEmote')), shape: bodyShape === 'male' ? t('studioWs.shapeMale') : t('studioWs.shapeFemale') })} />
            {annotating && <AnnotateCanvas session={annotate} />}
          </>
        ) : shown?.status === 'ready' ? (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-gray-400" aria-live="polite">{t('studioWs.loading')}</p>
        ) : shown?.status === 'failed' ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center text-sm text-gray-400">
            <p>{t('studioWs.emoteFailed')}</p>
            {!viewOnly && <button type="button" onClick={retry} className="text-blue-300 underline">{t('studioWs.tryAgain')}</button>}
          </div>
        ) : viewOnly && shown?.status !== 'queued' ? (
          <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-gray-400">{t('studioWs.emoteNotRendered')}</p>
        ) : (
          <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-gray-400" aria-live="polite">
            {categories ? t('studioWs.emoteRenderingSelected') : t('studioWs.emoteRenderingAll')}
          </p>
        )}
      </div>
      <div className="space-y-3 border-t border-gray-800 p-3">
        {annotating && <AnnotateToolbar session={annotate} onCancel={closeAnnotate} />}
        {categories && <p className="text-xs text-gray-400">{t('studioWs.wornNote')}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('studioWs.avatarGroupAria')}>
            {SHAPES.map(([s, labelKey]) => toggle(bodyShape === s, t(labelKey), () => { setBodyShape(s); setError(null) }))}
            <span className="mx-1 h-4 w-px bg-gray-800" aria-hidden="true" />
            {OUTFITS.map(([o, labelKey]) => toggle(outfit === o, t(labelKey), () => { setOutfit(o); setError(null) }))}
          </div>
          {!viewOnly && annotateFrameUrl && !annotating && (
            <button type="button" onClick={() => setAnnotating(true)}
              className="flex items-center gap-1.5 rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-700 hover:text-white">
              <PencilIcon size={14} /> {t('studioWs.annotateFrame')}
            </button>
          )}
        </div>
        {viewOnly ? null : state === 'fixing' ? (
          <p className="text-sm text-blue-200" aria-live="polite">{t('studioWs.fixingNote')}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!ready || sending} onClick={() => act(() => api.checkStudioEmote(designId, { emote, bodyShape }, categories))}
              className="rounded-md bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700 disabled:opacity-40">{t('studioWs.looksFine')}</button>
            <button type="button" disabled={!ready || sending || busy} onClick={() => act(() => api.reportStudioClipping(designId, { emote, bodyShape, outfit }, categories))}
              className="rounded-md bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700 disabled:opacity-40">{t('studioWs.iSeeClipping')}</button>
            <span className="text-xs text-gray-500">{fixes === 1 ? t('studioWs.freeFixOne') : t('studioWs.freeFixMany', { count: fixes })}</span>
          </div>
        )}
        {!viewOnly && busy && state !== 'fixing' && ready && <p className="text-xs text-gray-500">{t('studioWs.clippingBusyHint')}</p>}
        {error && <p className="text-sm text-amber-300" role="alert">{error}</p>}
      </div>
    </>
  )
}
