'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { PrimaryButton } from '@/components/ui'
import { refusalMessage } from '@/lib/studio'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import {
  ANNOTATE_COLORS,
  DEFAULT_ANNOTATE_COLOR,
  DEFAULT_STROKE_WIDTH,
  MAX_LABEL_LENGTH,
  buildAnnotationFilename,
  buildAnnotationPromptNote,
  flattenAnnotatedPng,
  isMeaningfulStroke,
  normalizePoint,
  renderAnnotations,
  type AnnotatePoint,
  type AnnotateTool,
  type AnnotationContext,
  type AnnotationStroke,
} from '@/lib/studio-annotate'

type PendingText = { at: AnnotatePoint; value: string }

type SessionArgs = {
  active: boolean
  designId: string
  frameUrl: string | null
  context: AnnotationContext
  onChanged: () => Promise<void>
  onAttached?: (note: string) => void
  onClose: () => void
}

export type AnnotateSession = ReturnType<typeof useAnnotateSession>

/**
 * Shared state + export controller for screen-space Design Studio annotations (LIV-179 Phase 0).
 * Keeps `<AnnotateCanvas>` (over the stage) and `<AnnotateToolbar>` (in the footer) cleanly decoupled
 * so the toolbar never obscures any part of the 3D render.
 */
export function useAnnotateSession({ active, designId, frameUrl, context, onChanged, onAttached, onClose }: SessionArgs) {
  const api = useApi()
  const [tool, setTool] = useState<AnnotateTool>('pen')
  const [color, setColor] = useState<string>(DEFAULT_ANNOTATE_COLOR)
  const [strokes, setStrokes] = useState<AnnotationStroke[]>([])
  const [draft, setDraft] = useState<AnnotationStroke | null>(null)
  const [pendingText, setPendingText] = useState<PendingText | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Reset strokes whenever annotation mode opens or closes
  useEffect(() => {
    if (!active) {
      setStrokes([])
      setDraft(null)
      setPendingText(null)
      setError(null)
      setSaving(false)
    }
  }, [active])

  const undo = useCallback(() => {
    setPendingText(null)
    setDraft(null)
    setStrokes((prev) => prev.slice(0, -1))
  }, [])

  const clear = useCallback(() => {
    setPendingText(null)
    setDraft(null)
    setStrokes([])
    setError(null)
  }, [])

  const commitText = useCallback(() => {
    setPendingText((cur) => {
      if (!cur) return null
      const trimmed = cur.value.trim()
      if (trimmed) {
        setStrokes((prev) => [...prev, { kind: 'text', color, at: cur.at, text: trimmed }])
      }
      return null
    })
  }, [color])

  const cancelText = useCallback(() => setPendingText(null), [])

  // Keyboard shortcuts while annotating: Cmd/Ctrl+Z undoes, Escape cancels text or exits
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingText) {
          e.preventDefault()
          setPendingText(null)
        } else if (!saving) {
          e.preventDefault()
          onClose()
        }
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !pendingText) {
        e.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, pendingText, saving, undo, onClose])

  const save = useCallback(async () => {
    if (!frameUrl || saving) return
    // Include an open text callout if the user typed one and clicked Attach directly
    const finalStrokes: AnnotationStroke[] = pendingText?.value.trim()
      ? [...strokes, { kind: 'text', color, at: pendingText.at, text: pendingText.value.trim() }]
      : strokes
    if (finalStrokes.length === 0) return

    setSaving(true)
    setError(null)
    try {
      const filename = buildAnnotationFilename(context)
      const file = await flattenAnnotatedPng(frameUrl, finalStrokes, filename)
      await api.uploadStudioFile(designId, file)
      await onChanged()
      const note = buildAnnotationPromptNote(filename, context)
      onAttached?.(note)
      onClose()
    } catch (err) {
      const msg = err instanceof Error && !('status' in err)
        ? err.message
        : refusalMessage(err as never, new Date()).text
      setError(msg)
    } finally {
      setSaving(false)
    }
  }, [api, color, context, designId, frameUrl, onAttached, onChanged, onClose, pendingText, saving, strokes])

  const hasContent = strokes.length > 0 || !!pendingText?.value.trim()

  return {
    active,
    tool,
    setTool,
    color,
    setColor,
    strokes,
    setStrokes,
    draft,
    setDraft,
    pendingText,
    setPendingText,
    commitText,
    cancelText,
    undo,
    clear,
    save,
    saving,
    error,
    hasContent,
  }
}

/** Transparent drawing layer that mounts directly over any Design Studio render stage (`relative` container). */
export function AnnotateCanvas({ session }: { session: AnnotateSession }) {
  const { t } = useI18n()
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Focus text box automatically when placed
  useEffect(() => {
    if (session.pendingText) inputRef.current?.focus()
  }, [session.pendingText?.at.x, session.pendingText?.at.y]) // eslint-disable-line react-hooks/exhaustive-deps

  // Re-render vector annotations on canvas whenever strokes or container size change
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || size.width <= 0 || size.height <= 0) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.width, size.height)
    const list = session.draft ? [...session.strokes, session.draft] : session.strokes
    renderAnnotations(ctx, size.width, size.height, list)
  }, [size.width, size.height, session.strokes, session.draft])

  const pointFrom = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return normalizePoint(e.clientX, e.clientY, rect)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (session.saving) return
    e.stopPropagation()
    const pt = pointFrom(e)
    if (session.tool === 'text') {
      if (session.pendingText?.value.trim()) session.commitText()
      session.setPendingText({ at: pt, value: '' })
      return
    }
    if (session.pendingText) session.commitText()
    e.currentTarget.setPointerCapture(e.pointerId)
    if (session.tool === 'pen') {
      session.setDraft({ kind: 'pen', color: session.color, width: DEFAULT_STROKE_WIDTH, points: [pt] })
    } else if (session.tool === 'arrow') {
      session.setDraft({ kind: 'arrow', color: session.color, width: DEFAULT_STROKE_WIDTH, from: pt, to: pt })
    } else if (session.tool === 'ellipse') {
      session.setDraft({ kind: 'ellipse', color: session.color, width: DEFAULT_STROKE_WIDTH, from: pt, to: pt })
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!session.draft) return
    e.stopPropagation()
    const pt = pointFrom(e)
    session.setDraft((cur) => {
      if (!cur) return null
      if (cur.kind === 'pen') return { ...cur, points: [...cur.points, pt] }
      if (cur.kind === 'arrow' || cur.kind === 'ellipse') return { ...cur, to: pt }
      return cur
    })
  }

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!session.draft) return
    e.stopPropagation()
    const completed = session.draft
    session.setDraft(null)
    if (isMeaningfulStroke(completed)) {
      session.setStrokes((prev) => [...prev, completed])
    }
  }

  const textPosStyle = session.pendingText
    ? {
        left: `${Math.max(12, Math.min(88, session.pendingText.at.x * 100))}%`,
        top: `${Math.max(10, Math.min(88, session.pendingText.at.y * 100))}%`,
      }
    : undefined

  return (
    <div ref={wrapRef} className="absolute inset-0 z-20 select-none" aria-label={t('studio.annotateOverlayAria')}>
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
        className={`h-full w-full touch-none ${session.tool === 'text' ? 'cursor-text' : 'cursor-crosshair'}`}
      />
      {session.strokes.length === 0 && !session.draft && !session.pendingText && (
        <span className="pointer-events-none absolute left-2.5 top-2.5 rounded bg-black/75 px-2.5 py-1 text-xs text-gray-200 ring-1 ring-white/10">
          {session.tool === 'text' ? t('studio.annotateHintText') : t('studio.annotateHintDraw')}
        </span>
      )}
      {session.pendingText && (
        <form
          style={textPosStyle}
          onSubmit={(e) => { e.preventDefault(); session.commitText() }}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute z-30 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-md border border-gray-700 bg-gray-950/95 p-1 shadow-lg"
        >
          <input
            ref={inputRef}
            type="text"
            value={session.pendingText.value}
            maxLength={MAX_LABEL_LENGTH}
            onChange={(e) => session.setPendingText((cur) => (cur ? { ...cur, value: e.target.value } : null))}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); session.cancelText() } }}
            placeholder={t('studio.annotateLabelPlaceholder')}
            aria-label={t('studio.annotateLabelAria')}
            className="w-40 rounded bg-gray-900 px-2 py-1 text-xs text-white placeholder-gray-500 outline-none focus:ring-1 focus:ring-blue-400"
          />
          <button type="submit" className="rounded bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-500">
            {t('studio.annotateAdd')}
          </button>
        </form>
      )}
    </div>
  )
}

const TOOLS: { id: AnnotateTool; labelKey: MessageKey }[] = [
  { id: 'pen', labelKey: 'studio.annotateToolPen' },
  { id: 'arrow', labelKey: 'studio.annotateToolArrow' },
  { id: 'ellipse', labelKey: 'studio.annotateToolEllipse' },
  { id: 'text', labelKey: 'studio.annotateToolText' },
]

/** Compact annotation toolbar rendered in the stage footer while annotating. */
export function AnnotateToolbar({ session, onCancel }: { session: AnnotateSession; onCancel: () => void }) {
  const { t } = useI18n()
  return (
    <div className="space-y-2 rounded-md border border-blue-500/30 bg-blue-500/[0.06] p-2.5" role="region" aria-label={t('studio.annotateToolsAria')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('studio.annotateDrawingToolAria')}>
          {TOOLS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              aria-pressed={session.tool === tool.id}
              onClick={() => session.setTool(tool.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                session.tool === tool.id ? 'bg-blue-500/25 text-white ring-1 ring-blue-400/50' : 'text-gray-300 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              {t(tool.labelKey)}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5" role="group" aria-label={t('studio.annotateColorAria')}>
          {ANNOTATE_COLORS.map((c) => (
            <button
              key={c.hex}
              type="button"
              aria-label={c.label}
              aria-pressed={session.color === c.hex}
              onClick={() => session.setColor(c.hex)}
              style={{ backgroundColor: c.hex }}
              className={`h-5 w-5 rounded-full border border-black/50 transition ${
                session.color === c.hex ? 'scale-110 ring-2 ring-blue-400 ring-offset-1 ring-offset-gray-900' : 'opacity-80 hover:opacity-100'
              }`}
            />
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={session.strokes.length === 0 || session.saving}
            onClick={session.undo}
            className="rounded border border-gray-800 bg-gray-900 px-2.5 py-1 text-xs text-gray-300 hover:text-white disabled:opacity-40"
          >
            {t('studio.annotateUndo')}
          </button>
          <button
            type="button"
            disabled={!session.hasContent || session.saving}
            onClick={session.clear}
            className="rounded border border-gray-800 bg-gray-900 px-2.5 py-1 text-xs text-gray-300 hover:text-white disabled:opacity-40"
          >
            {t('studio.annotateClear')}
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={session.saving}
            onClick={onCancel}
            className="rounded px-2.5 py-1 text-xs text-gray-400 hover:text-white disabled:opacity-40"
          >
            {t('studio.cancel')}
          </button>
          <PrimaryButton
            type="button"
            disabled={!session.hasContent || session.saving}
            onClick={session.save}
            className="!px-3 !py-1 !text-xs"
          >
            {session.saving ? t('studio.annotateAttaching') : t('studio.annotateAttach')}
          </PrimaryButton>
        </div>
      </div>

      {session.error && <p className="text-xs text-amber-300" role="alert">{session.error}</p>}
    </div>
  )
}
