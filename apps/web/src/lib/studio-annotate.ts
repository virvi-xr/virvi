/**
 * Screen-space annotation geometry, rendering, and PNG flattening for Design Studio (LIV-179 Phase 0).
 *
 * All coordinates live in normalized [0..1] image space so the exact same stroke model and overlay
 * work identically over rendered spin/inspect/emote frames today and over a three.js canvas in Phase 1.
 */

export type AnnotatePoint = { x: number; y: number }

export type AnnotateTool = 'pen' | 'arrow' | 'ellipse' | 'text'

export type AnnotationStroke =
  | { kind: 'pen'; color: string; width: number; points: AnnotatePoint[] }
  | { kind: 'arrow'; color: string; width: number; from: AnnotatePoint; to: AnnotatePoint }
  | { kind: 'ellipse'; color: string; width: number; from: AnnotatePoint; to: AnnotatePoint }
  | { kind: 'text'; color: string; at: AnnotatePoint; text: string }

export type AnnotationContext = {
  /** Piece name or category (e.g. "Cyber Jacket", "upper_body", "Walk-through"). */
  subject: string
  /** Optional short view label (e.g. "male, default", "wave, female", "inspect"). */
  view?: string
  /** 0-based frame index if known. */
  frame?: number
  /** Total frames in the current strip/orbit if known. */
  totalFrames?: number
  /** Optional orbit row/col for InspectStage. */
  orbit?: { row: number; col: number }
}

export const ANNOTATE_COLORS = [
  { hex: '#ef4444', label: 'Red' },
  { hex: '#f59e0b', label: 'Amber' },
  { hex: '#22c55e', label: 'Green' },
  { hex: '#38bdf8', label: 'Cyan' },
  { hex: '#ffffff', label: 'White' },
] as const

export const DEFAULT_ANNOTATE_COLOR = ANNOTATE_COLORS[0].hex
/** Stroke thickness expressed as a fraction of the smaller image dimension. */
export const DEFAULT_STROKE_WIDTH = 0.0065
/** Minimum normalized drag distance for an arrow or ellipse to be kept. */
export const MIN_DRAG_DISTANCE = 0.012
/** Maximum callout label length. */
export const MAX_LABEL_LENGTH = 80

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}

export function normalizePoint(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): AnnotatePoint {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
  }
}

export function pointDistance(a: AnnotatePoint, b: AnnotatePoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

/** True when a finished stroke is meaningful enough to keep on the canvas. */
export function isMeaningfulStroke(stroke: AnnotationStroke): boolean {
  if (stroke.kind === 'text') return stroke.text.trim().length > 0
  if (stroke.kind === 'pen') {
    if (stroke.points.length === 0) return false
    if (stroke.points.length === 1) return true
    return stroke.points.some((p) => pointDistance(p, stroke.points[0]) > 0.001) || stroke.points.length >= 2
  }
  return pointDistance(stroke.from, stroke.to) >= MIN_DRAG_DISTANCE
}

function slugPart(raw: string, maxLen = 28): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return s.slice(0, maxLen).replace(/-+$/, '')
}

/** Builds a safe, descriptive `.png` filename that passes Virvi studio upload validation. */
export function buildAnnotationFilename(ctx: AnnotationContext, now = new Date()): string {
  const parts = ['annotate']
  const subject = slugPart(ctx.subject, 24)
  if (subject) parts.push(subject)
  if (ctx.view) {
    const view = slugPart(ctx.view, 22)
    if (view) parts.push(view)
  }
  if (ctx.orbit) {
    parts.push(`r${ctx.orbit.row + 1}-c${ctx.orbit.col + 1}`)
  } else if (typeof ctx.frame === 'number' && Number.isFinite(ctx.frame) && ctx.frame >= 0) {
    parts.push(`f${String(ctx.frame + 1).padStart(2, '0')}`)
  }
  // Short timestamp suffix prevents filename collisions when annotating the same angle twice
  const stamp = `${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
  parts.push(stamp)
  return `${parts.join('-')}.png`
}

/** Concise human-readable context string describing the annotated frame. */
export function describeAnnotationContext(ctx: AnnotationContext): string {
  const bits: string[] = []
  if (ctx.subject.trim()) bits.push(ctx.subject.trim())
  if (ctx.view?.trim()) bits.push(ctx.view.trim())
  if (ctx.orbit) {
    bits.push(`angle row ${ctx.orbit.row + 1}, col ${ctx.orbit.col + 1}`)
  } else if (typeof ctx.frame === 'number' && ctx.frame >= 0) {
    const total = ctx.totalFrames && ctx.totalFrames > 0 ? `/${ctx.totalFrames}` : ''
    bits.push(`frame ${ctx.frame + 1}${total}`)
  }
  return bits.join(', ')
}

/** Builds a prompt starter referencing the attached annotated screenshot so the agent knows what to look at. */
export function buildAnnotationPromptNote(filename: string, ctx: AnnotationContext): string {
  const summary = describeAnnotationContext(ctx)
  return summary ? `See ${filename} (${summary}): ` : `See ${filename}: `
}

/** Appends a prompt note without clobbering existing draft text or duplicating the same filename note. */
export function appendAnnotationNote(currentText: string, note: string): string {
  const trimmed = currentText.trimEnd()
  if (!trimmed) return note
  if (trimmed.includes(note.trim())) return currentText
  return `${trimmed}\n${note}`
}

/** Draws all normalized strokes onto a 2D canvas of size `width × height`. */
export function renderAnnotations(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: readonly AnnotationStroke[],
): void {
  if (width <= 0 || height <= 0 || strokes.length === 0) return
  const base = Math.min(width, height)

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (const stroke of strokes) {
    if (stroke.kind === 'pen') {
      if (stroke.points.length === 0) continue
      const lineW = Math.max(2, stroke.width * base)
      const trace = () => {
        ctx.beginPath()
        const first = stroke.points[0]
        ctx.moveTo(first.x * width, first.y * height)
        if (stroke.points.length === 1) {
          ctx.lineTo(first.x * width + 0.1, first.y * height + 0.1)
          return
        }
        for (let i = 1; i < stroke.points.length - 1; i++) {
          const cur = stroke.points[i]
          const nxt = stroke.points[i + 1]
          const mx = ((cur.x + nxt.x) / 2) * width
          const my = ((cur.y + nxt.y) / 2) * height
          ctx.quadraticCurveTo(cur.x * width, cur.y * height, mx, my)
        }
        const last = stroke.points[stroke.points.length - 1]
        ctx.lineTo(last.x * width, last.y * height)
      }
      // Subtle dark halo keeps strokes legible over white/bright meshes
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)'
      ctx.lineWidth = lineW + Math.max(2, base * 0.004)
      trace()
      ctx.stroke()

      ctx.strokeStyle = stroke.color
      ctx.lineWidth = lineW
      trace()
      ctx.stroke()
    } else if (stroke.kind === 'ellipse') {
      const lineW = Math.max(2, stroke.width * base)
      const cx = ((stroke.from.x + stroke.to.x) / 2) * width
      const cy = ((stroke.from.y + stroke.to.y) / 2) * height
      const rx = Math.max(1, (Math.abs(stroke.to.x - stroke.from.x) / 2) * width)
      const ry = Math.max(1, (Math.abs(stroke.to.y - stroke.from.y) / 2) * height)

      ctx.beginPath()
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)'
      ctx.lineWidth = lineW + Math.max(2, base * 0.004)
      ctx.stroke()

      ctx.beginPath()
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = lineW
      ctx.stroke()
    } else if (stroke.kind === 'arrow') {
      const lineW = Math.max(2, stroke.width * base)
      const x1 = stroke.from.x * width
      const y1 = stroke.from.y * height
      const x2 = stroke.to.x * width
      const y2 = stroke.to.y * height
      const angle = Math.atan2(y2 - y1, x2 - x1)
      const headLen = Math.max(12, lineW * 4.2)
      const spread = Math.PI / 6
      const hx1 = x2 - headLen * Math.cos(angle - spread)
      const hy1 = y2 - headLen * Math.sin(angle - spread)
      const hx2 = x2 - headLen * Math.cos(angle + spread)
      const hy2 = y2 - headLen * Math.sin(angle + spread)
      // End shaft slightly before the tip so the arrowhead point stays sharp
      const sx2 = x2 - headLen * 0.65 * Math.cos(angle)
      const sy2 = y2 - headLen * 0.65 * Math.sin(angle)

      // Dark halo
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)'
      ctx.lineWidth = lineW + Math.max(2, base * 0.004)
      ctx.beginPath()
      ctx.moveTo(x1, y1)
      ctx.lineTo(sx2, sy2)
      ctx.stroke()

      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)'
      ctx.beginPath()
      ctx.moveTo(x2, y2)
      ctx.lineTo(hx1, hy1)
      ctx.lineTo(hx2, hy2)
      ctx.closePath()
      ctx.lineWidth = Math.max(2, base * 0.004)
      ctx.stroke()
      ctx.fill()

      // Foreground arrow
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = lineW
      ctx.beginPath()
      ctx.moveTo(x1, y1)
      ctx.lineTo(sx2, sy2)
      ctx.stroke()

      ctx.fillStyle = stroke.color
      ctx.beginPath()
      ctx.moveTo(x2, y2)
      ctx.lineTo(hx1, hy1)
      ctx.lineTo(hx2, hy2)
      ctx.closePath()
      ctx.fill()
    } else if (stroke.kind === 'text') {
      const label = stroke.text.trim()
      if (!label) continue
      const fontSize = Math.max(14, Math.round(base * 0.032))
      ctx.font = `600 ${fontSize}px ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif`
      ctx.textBaseline = 'middle'
      const padX = Math.round(fontSize * 0.5)
      const padY = Math.round(fontSize * 0.35)
      const textWidth = ctx.measureText(label).width
      const boxW = textWidth + padX * 2
      const boxH = fontSize + padY * 2
      const margin = Math.max(6, Math.round(base * 0.01))
      const rawX = stroke.at.x * width - boxW / 2
      const rawY = stroke.at.y * height - boxH / 2
      const x = Math.max(margin, Math.min(width - boxW - margin, rawX))
      const y = Math.max(margin, Math.min(height - boxH - margin, rawY))
      const r = Math.min(8, boxH / 2)

      // Pill background with colored border
      ctx.beginPath()
      ctx.moveTo(x + r, y)
      ctx.lineTo(x + boxW - r, y)
      ctx.quadraticCurveTo(x + boxW, y, x + boxW, y + r)
      ctx.lineTo(x + boxW, y + boxH - r)
      ctx.quadraticCurveTo(x + boxW, y + boxH, x + boxW - r, y + boxH)
      ctx.lineTo(x + r, y + boxH)
      ctx.quadraticCurveTo(x, y + boxH, x, y + boxH - r)
      ctx.lineTo(x, y + r)
      ctx.quadraticCurveTo(x, y, x + r, y)
      ctx.closePath()
      ctx.fillStyle = 'rgba(9, 11, 18, 0.88)'
      ctx.fill()
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = Math.max(1.5, base * 0.003)
      ctx.stroke()

      ctx.fillStyle = stroke.color
      ctx.fillText(label, x + padX, y + boxH / 2 + 0.5)
    }
  }

  ctx.restore()
}

async function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  // Fetch as a Blob first so same-origin / CORS-allowed frames never taint the canvas.
  let objectUrl: string | null = null
  try {
    const res = await fetch(url, { credentials: 'same-origin' })
    if (res.ok) {
      const blob = await res.blob()
      objectUrl = URL.createObjectURL(blob)
    }
  } catch {
    // Fall back to direct image load with anonymous CORS below
  }

  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    if (!objectUrl) img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      resolve(img)
    }
    img.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      reject(new Error('Could not load the render frame for annotation.'))
    }
    img.src = objectUrl ?? url
  })
}

/**
 * Composites the render frame and annotation strokes into a crisp PNG `File` ready for
 * `api.uploadStudioFile(designId, file)`.
 */
export async function flattenAnnotatedPng(
  frameUrl: string,
  strokes: readonly AnnotationStroke[],
  filename: string,
): Promise<File> {
  const img = await loadImageFromUrl(frameUrl)
  const natW = img.naturalWidth || 1024
  const natH = img.naturalHeight || 1024
  // Keep at least 1024px on the long edge for crisp text/arrows without bloating file size
  const scale = Math.max(1, Math.min(2, 1024 / Math.max(natW, natH)))
  const width = Math.round(natW * scale)
  const height = Math.round(natH * scale)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Your browser could not create a drawing surface.')

  ctx.fillStyle = '#030712'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)
  renderAnnotations(ctx, width, height, strokes)

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not export annotated image.'))), 'image/png')
  })
  return new File([blob], filename, { type: 'image/png' })
}
