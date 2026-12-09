'use client'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { StudioVertexSelection } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { PencilIcon } from '@/components/icons'
import { Badge, type Tone } from '@/components/ui'
import { AnnotateCanvas, AnnotateToolbar, useAnnotateSession } from '@/components/studio/AnnotateOverlay'

const VertexSelectorStage = dynamic(() => import('@/components/studio/VertexSelectorStage'), { ssr: false })
import {
  ORBIT_FRAMES, categoryLabel, inspectNote, orbitKeyFor, pieceLabel, pieceTabStatus, refusalMessage, relativeTime, showsEmoteCheck, shownStep, stageFor, stageState, stepsFor,
  triangleWarning, viewButtonRendering, viewKey, wornDetail,
  type RenderView, type Step, type StudioDetail, type StudioPiece, type WornState,
} from '@/lib/studio'
import SpinStage, { type SpinFrameInfo } from './SpinStage'
import Steps from './Steps'
import InspectStage, { type InspectFrameInfo } from './InspectStage'
import EmotesStep, { type EmoteTarget } from './EmotesStep'
import TourStep from './TourStep'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const SHAPES: readonly (readonly ['male' | 'female', MessageKey])[] = [['male', 'studioWs.shapeMale'], ['female', 'studioWs.shapeFemale']]
const OUTFITS: readonly (readonly [RenderView['outfit'], MessageKey])[] = [
  ['default', 'studioWs.outfitDefault'],
  ['outfit-2', 'studioWs.outfit2'],
  ['outfit-3', 'studioWs.outfit3'],
]

function tabBadge(piece: StudioPiece, detail: StudioDetail): { labelKey: MessageKey; tone: Tone } | null {
  const status = pieceTabStatus(piece, detail)
  if (status === 'building') return { labelKey: 'studioWs.badgeWorking', tone: 'info' }
  if (piece.revision?.checker?.pass === false) return { labelKey: 'studioWs.badgeCheckerProblems', tone: 'warning' }
  if (triangleWarning(piece.name, piece.revision?.checker ?? null)) return { labelKey: 'studioWs.badgeOverBudget', tone: 'warning' }
  if (status === 'ready') return { labelKey: 'studioWs.badgeReady', tone: 'success' }
  return null
}

type Props = {
  designId: string
  detail: StudioDetail
  category: string | null
  onSelect: (category: string) => void
  onChanged: () => Promise<void>
  step: Step
  onStep: (step: Step) => void
  emoteTarget: EmoteTarget | null
  /** What the Finalize step shows: the emote checklist. */
  finalizeStep: React.ReactNode
  /** Finalize's selection, when only some pieces are ticked: the emote checks show that selection worn. */
  worn?: WornState
  /** A viewer (LIV-159): what is rendered, never a render asked for, and no Finalize step. */
  viewOnly?: boolean
  /** Called with a prompt starter after an annotated screenshot is attached (LIV-179 Phase 0). */
  onAnnotated?: (note: string) => void
  /** Active vertex selection attached to the next prompt (LIV-179 Phase 1, wearables only). */
  vertexSelection?: StudioVertexSelection | null
  /** Called when the user attaches a 3D clay vertex selection to their prompt. */
  onVertexSelection?: (selection: StudioVertexSelection) => void
  children?: React.ReactNode
}

/**
 * The right column: the steps, then the step's stage. On avatar is the piece tabs, the spin and the body and outfit
 * buttons; Inspect turns one piece alone any way; Emotes plays every piece worn. The finalize strip and paid revisions
 * sit under it.
 */
export default function Preview({ designId, detail, category, onSelect, onChanged, step: picked, onStep, emoteTarget, finalizeStep, worn = null, viewOnly = false, onAnnotated, vertexSelection = null, onVertexSelection, children }: Props) {
  const { t } = useI18n()
  const api = useApi()
  const kind = detail.design.kind
  const categories = detail.pieces.map((p) => p.category)
  const step = shownStep(picked, kind, categories, viewOnly)
  const stage = stageFor(step, kind)
  const [view, setView] = useState<RenderView>({ bodyShape: 'male', outfit: 'default', emote: null })
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [lastPicked, setLastPicked] = useState<keyof RenderView | null>(null)

  const selected = detail.pieces.find((p) => p.category === category) ?? detail.pieces[0]
  // Scale is furniture's: on that step a selected building gives way to the first furniture piece
  const piece = step === 'scale' && selected?.category === 'building'
    ? detail.pieces.find((p) => p.category.startsWith('furniture_')) ?? selected : selected
  const [inspectShape, setInspectShape] = useState<'male' | 'female'>('male')
  const [inspectAsked, setInspectAsked] = useState<string | null>(null)
  const inspect = piece?.renders[orbitKeyFor(kind, inspectShape)]
  const [annotating, setAnnotating] = useState(false)
  const [selectingVertices, setSelectingVertices] = useState(false)
  const [spinFrame, setSpinFrame] = useState<SpinFrameInfo | null>(null)
  const [inspectFrame, setInspectFrame] = useState<InspectFrameInfo | null>(null)
  const closeAnnotate = useCallback(() => setAnnotating(false), [])

  // Close annotation and vertex selection modes whenever the active stage, piece, or render variant changes
  useEffect(() => {
    setAnnotating(false)
    setSelectingVertices(false)
  }, [step, stage, piece?.category, view.bodyShape, view.outfit, view.emote, inspectShape])

  // Inspect asks for the rest of the sphere when it isn't there, once per piece revision and body shape
  useEffect(() => {
    if (viewOnly || stage !== 'inspect' || !piece?.revision || kind === 'emote') return
    const asked = `${piece.category}/${piece.revision.number}/${inspectShape}`
    if (inspectAsked === asked || inspect?.status === 'queued' || (inspect?.status === 'ready' && (inspect.frames >= ORBIT_FRAMES || inspect.pending))) return
    setInspectAsked(asked)
    api.requestStudioRender(designId, kind === 'scene' ? { category: piece.category, mode: 'orbit' }
      : { category: piece.category, bodyShape: inspectShape, mode: 'orbit' }).then(onChanged)
      .catch((err) => setError(refusalMessage(err as never, new Date()).text))
  }, [stage, piece?.category, piece?.revision?.number, inspectShape, inspect?.status, inspectAsked]) // eslint-disable-line react-hooks/exhaustive-deps

  const pickStep = (s: Step) => {
    if (s === 'design') {
      const box = document.getElementById('studio-prompt')
      box?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      box?.focus({ preventScroll: true })
    }
    onStep(s)
  }
  const key = viewKey(kind, view)
  const spin = stageState(piece, key, pending)

  const annotateFrameUrl = stage === 'inspect'
    ? (inspect?.status === 'ready' ? (inspectFrame?.url ?? inspect.urls[0] ?? null) : null)
    : (spin.kind === 'frames' ? (spinFrame?.url ?? spin.urls[0] ?? null) : null)
  const annotateContext = useMemo(() => {
    const subject = piece ? (kind === 'scene' ? pieceLabel(piece.category) : piece.name) : detail.design.name
    if (stage === 'inspect') {
      return {
        subject,
        view: kind === 'scene' ? 'inspect' : `inspect, ${inspectShape}`,
        orbit: inspectFrame ? { row: inspectFrame.row, col: inspectFrame.col } : undefined,
      }
    }
    return {
      subject,
      view: kind === 'scene' ? 'scale' : `${view.bodyShape}, ${view.outfit}${view.emote ? `, ${view.emote}` : ''}`,
      frame: spinFrame?.frame,
      totalFrames: spinFrame?.total,
    }
  }, [piece, kind, detail.design.name, stage, inspectShape, inspectFrame, view.bodyShape, view.outfit, view.emote, spinFrame])
  const annotate = useAnnotateSession({
    active: annotating,
    designId,
    frameUrl: annotateFrameUrl,
    context: annotateContext,
    onChanged,
    onAttached: onAnnotated,
    onClose: closeAnnotate,
  })

  // `pending` covers the request in flight; after it the design's own `queued` status says the view is rendering,
  // and the room's job event re-reads the design when it is done
  const pick = async (next: RenderView) => {
    setView(next)
    setError(null)
    if (!piece || viewOnly) return
    const k = viewKey(kind, next)
    if (piece.renders[k]?.status === 'ready' || piece.renders[k]?.status === 'queued' || pending.has(k)) return
    setPending((prev) => new Set(prev).add(k))
    try {
      await api.requestStudioRender(designId, kind === 'scene' ? { category: piece.category, mode: 'scale' } : { category: piece.category, ...next })
      await onChanged()
    } catch (err) {
      setError(refusalMessage(err as never, new Date()).text)
    } finally {
      setPending((prev) => new Set([...prev].filter((x) => x !== k)))
    }
  }

  const rendering = (v: RenderView) => !!piece && (pending.has(viewKey(kind, v)) || piece.renders[viewKey(kind, v)]?.status === 'queued')
  const button = <K extends keyof RenderView>(label: string, dim: K, value: RenderView[K]) => (
    <button key={label} type="button" aria-pressed={view[dim] === value} disabled={!piece}
      onClick={() => { setLastPicked(dim); pick({ ...view, [dim]: value }) }}
      className={`rounded px-2.5 py-1 text-sm disabled:opacity-40 ${view[dim] === value ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}>
      {label}{viewButtonRendering(dim, value, view, lastPicked, rendering) ? t('studioWs.renderingSuffix') : ''}
    </button>
  )

  const pieceTabs = detail.pieces.length > 0 && (step === 'design' || step === 'avatar' || step === 'inspect' || step === 'scale')
  const tabs = step === 'scale' ? detail.pieces.filter((p) => p.category.startsWith('furniture_')) : detail.pieces
  return (
    <section aria-label={t('studioWs.previewAria')} className="flex min-w-0 flex-col gap-4">
      <div className="rounded-lg border border-gray-800 bg-gray-900">
        <Steps steps={stepsFor(kind, categories, viewOnly)} current={step} onPick={pickStep} />
        {pieceTabs && (
          <div role="tablist" aria-label={t('studioWs.piecesAria')} onKeyDown={rovingKeys} className="flex flex-wrap gap-1 border-b border-gray-800 p-2">
            {tabs.map((p, i) => {
              const b = tabBadge(p, detail)
              const selected = p.category === piece?.category
              return (
                <button key={p.id} role="tab" aria-selected={selected} tabIndex={rovingTabIndex(selected, i, tabs.some((tabItem) => tabItem.category === piece?.category))} type="button" onClick={() => onSelect(p.category)}
                  className={`flex items-center gap-2 rounded px-3 py-1.5 text-sm ${selected ? 'bg-white/[0.06] text-white' : 'text-gray-400 hover:text-white'}`}>
                  <span className="capitalize">{kind === 'emote' ? p.name : kind === 'scene' ? pieceLabel(p.category) : categoryLabel(p.category)}</span>
                  {b && <Badge tone={b.tone}>{t(b.labelKey)}</Badge>}
                </button>
              )
            })}
          </div>
        )}

        {showsEmoteCheck(step, kind) ? (
          // An emote design's On avatar is its emote check (LIV-182): sound, both bodies, outfits, Looks fine and clipping
          worn === 'loading' || worn === 'none' ? (
            // Never the whole set while a selection waits: a check would land on the wrong pieces
            <p className="p-8 text-center text-sm text-gray-400" aria-live="polite">{worn === 'none' ? t('studioWs.noneTicked') : t('studioWs.loadingEmotesTicked')}</p>
          ) : (
            <EmotesStep designId={designId} detail={wornDetail(detail, worn)} target={emoteTarget} onChanged={onChanged} categories={worn?.categories ?? null} viewOnly={viewOnly} onAnnotated={onAnnotated} />
          )
        ) : step === 'tour' ? (
          <TourStep designId={designId} detail={detail} onChanged={onChanged} viewOnly={viewOnly} onAnnotated={onAnnotated} />
        ) : step === 'finalize' ? (
          finalizeStep
        ) : stage === 'inspect' ? (
          selectingVertices && kind === 'wearable' && piece?.previewMeshes?.[inspectShape] ? (
            <VertexSelectorStage
              designId={designId}
              meshUrl={piece.previewMeshes[inspectShape]!}
              category={piece.category}
              bodyShape={inspectShape}
              revision={piece.revision?.number}
              disabled={detail.activeJob?.type === 'prompt'}
              initialSelection={vertexSelection}
              onAttachSelection={(sel) => {
                onVertexSelection?.(sel)
                setSelectingVertices(false)
              }}
              onRefreshMesh={onChanged}
              onClose={() => setSelectingVertices(false)}
            />
          ) : (
          <>
            <div className="relative mx-auto aspect-square w-full max-w-[560px] bg-gray-950">
              {!piece ? (
                <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-gray-400">{t('studioWs.nothingBuiltYet')}</p>
              ) : inspect?.status === 'ready' && inspect.urls.length > 0 ? (
                <>
                  <InspectStage key={`${piece.category}/${inspectShape}`} urls={inspect.urls} label={t('studioWs.inspectLabel', { name: piece.name, shape: inspectShape === 'male' ? t('studioWs.shapeMale') : t('studioWs.shapeFemale') })}
                    note={inspectNote(inspect)} onRetry={() => setInspectAsked(null)} onFrameChange={setInspectFrame} />
                  {annotating && <AnnotateCanvas session={annotate} />}
                </>
              ) : viewOnly && inspect?.status !== 'queued' ? (
                <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm text-gray-400">{t('studioWs.viewNotRendered')}</p>
              ) : inspect?.status === 'failed' ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center text-sm text-gray-400">
                  <p>{t('studioWs.viewFailed')}</p>
                  <button type="button" onClick={() => setInspectAsked(null)} className="text-blue-300 underline">{t('studioWs.tryAgain')}</button>
                </div>
              ) : (
                <p className="absolute inset-0 flex items-center justify-center text-sm text-gray-400" aria-live="polite">{t('studioWs.renderingEveryAngle')}</p>
              )}
            </div>
            <div className="space-y-2 border-t border-gray-800 p-3">
              {annotating && <AnnotateToolbar session={annotate} onCancel={closeAnnotate} />}
              <p className="text-xs text-gray-500">{t('studioWs.inspectHint')}</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {kind !== 'scene' ? <div className="flex flex-wrap gap-1" role="group" aria-label={t('studioWs.bodyShapeAria')}>
                  {SHAPES.map(([s, labelKey]) => (
                    <button key={s} type="button" aria-pressed={inspectShape === s} onClick={() => setInspectShape(s)}
                      className={`rounded px-2.5 py-1 text-sm ${inspectShape === s ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}>{t(labelKey)}</button>
                  ))}
                </div> : <span />}
                <div className="flex flex-wrap items-center gap-2">
                  {!viewOnly && kind === 'wearable' && piece?.previewMeshes?.[inspectShape] && !annotating && (
                    <button type="button" onClick={() => setSelectingVertices(true)}
                      className="rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20">
                      {t('studioWs.selectVertices3d')}
                    </button>
                  )}
                  {!viewOnly && annotateFrameUrl && !annotating && (
                    <button type="button" onClick={() => setAnnotating(true)}
                      className="flex items-center gap-1.5 rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-700 hover:text-white">
                      <PencilIcon size={14} /> {t('studioWs.annotateFrame')}
                    </button>
                  )}
                </div>
              </div>
              {error && <p className="text-sm text-amber-300" role="alert">{error}</p>}
            </div>
          </>
          )
        ) : (<>
        <div className="relative mx-auto aspect-square w-full max-w-[560px] bg-gray-950">
          {spin.kind === 'frames' ? (
            <>
              <SpinStage view={`${piece!.category}/${key}`} urls={spin.urls} loop={kind === 'emote' || !!view.emote} fps={spin.fps ?? undefined}
                paused={annotating} onFrameChange={setSpinFrame}
                label={`${piece!.name}, ${view.bodyShape === 'male' ? t('studioWs.shapeMale') : t('studioWs.shapeFemale')}${view.emote ? `, ${view.emote}` : ''}`} />
              {annotating && <AnnotateCanvas session={annotate} />}
            </>
          ) : spin.kind === 'rendering' ? (
            <p className="absolute inset-0 flex items-center justify-center text-sm text-gray-400" aria-live="polite">{t('studioWs.renderingView')}</p>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center text-sm text-gray-400">
              {/* a viewer can't ask for a render, so can't retry one either */}
              <p>{viewOnly && piece ? t('studioWs.viewNotRendered') : spin.text}</p>
              {piece && !viewOnly && <button type="button" onClick={() => pick({ ...view })} className="text-blue-300 underline">{t('studioWs.renderThisView')}</button>}
            </div>
          )}
        </div>

        <div className="space-y-2 border-t border-gray-800 p-3">
          {annotating && <AnnotateToolbar session={annotate} onCancel={closeAnnotate} />}
          {piece?.revision && (
            <p className="text-xs text-gray-500">
              {t('studioWs.revisionMeta', { rev: piece.revision.number })}
              {spin.kind === 'frames' && t('studioWs.renderedAgo', { when: relativeTime(spin.renderedAt, new Date()) })}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {kind === 'scene' ? (
              <p className="text-xs text-gray-500">{t('studioWs.scaleHint')}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('studioWs.avatarGroupAria')}>
                {SHAPES.map(([bodyShape, labelKey]) => button(t(labelKey), 'bodyShape', bodyShape))}
                <span className="mx-1 h-4 w-px bg-gray-800" aria-hidden="true" />
                {OUTFITS.map(([outfit, labelKey]) => button(t(labelKey), 'outfit', outfit))}
              </div>
            )}
            {!viewOnly && annotateFrameUrl && !annotating && (
              <button type="button" onClick={() => setAnnotating(true)}
                className="flex items-center gap-1.5 rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-700 hover:text-white">
                <PencilIcon size={14} /> {t('studioWs.annotateFrame')}
              </button>
            )}
          </div>
          {error && <p className="text-sm text-amber-300" role="alert">{error}</p>}
        </div>
        </>)}
      </div>
      {children}
    </section>
  )
}
