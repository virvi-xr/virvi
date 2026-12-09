import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_ANNOTATE_COLOR,
  DEFAULT_STROKE_WIDTH,
  appendAnnotationNote,
  buildAnnotationFilename,
  buildAnnotationPromptNote,
  clamp01,
  describeAnnotationContext,
  isMeaningfulStroke,
  normalizePoint,
  renderAnnotations,
  type AnnotationStroke,
} from './studio-annotate'
import { uploadProblem } from './studio'

describe('studio-annotate', () => {
  it('clamps and normalizes pointer coordinates into [0..1]', () => {
    expect(clamp01(-0.5)).toBe(0)
    expect(clamp01(1.8)).toBe(1)
    expect(clamp01(Number.NaN)).toBe(0)

    const rect = { left: 100, top: 50, width: 400, height: 200 }
    expect(normalizePoint(300, 150, rect)).toEqual({ x: 0.5, y: 0.5 })
    expect(normalizePoint(0, 500, rect)).toEqual({ x: 0, y: 1 })
    expect(normalizePoint(100, 50, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0, y: 0 })
  })

  it('filters out empty or tiny accidental drags while keeping real strokes', () => {
    expect(isMeaningfulStroke({ kind: 'text', color: '#fff', at: { x: 0.5, y: 0.5 }, text: '   ' })).toBe(false)
    expect(isMeaningfulStroke({ kind: 'text', color: '#fff', at: { x: 0.5, y: 0.5 }, text: 'Fix collar' })).toBe(true)
    expect(isMeaningfulStroke({ kind: 'arrow', color: '#ef4444', width: DEFAULT_STROKE_WIDTH, from: { x: 0.2, y: 0.2 }, to: { x: 0.201, y: 0.201 } })).toBe(false)
    expect(isMeaningfulStroke({ kind: 'arrow', color: '#ef4444', width: DEFAULT_STROKE_WIDTH, from: { x: 0.2, y: 0.2 }, to: { x: 0.4, y: 0.4 } })).toBe(true)
    expect(isMeaningfulStroke({ kind: 'ellipse', color: '#ef4444', width: DEFAULT_STROKE_WIDTH, from: { x: 0.1, y: 0.1 }, to: { x: 0.3, y: 0.25 } })).toBe(true)
    expect(isMeaningfulStroke({ kind: 'pen', color: '#ef4444', width: DEFAULT_STROKE_WIDTH, points: [] })).toBe(false)
    expect(isMeaningfulStroke({ kind: 'pen', color: '#ef4444', width: DEFAULT_STROKE_WIDTH, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] })).toBe(true)
  })

  it('builds safe, studio-upload-valid PNG filenames for spin, emote, and inspect views', () => {
    const fixed = new Date('2026-12-08T12:04:09Z')
    const spinName = buildAnnotationFilename({ subject: 'Cyber Jacket!', view: 'male, default', frame: 3, totalFrames: 16 }, fixed)
    expect(spinName).toBe('annotate-cyber-jacket-male-default-f04-0409.png')
    expect(uploadProblem({ name: spinName, size: 120_000 })).toBeNull()

    const inspectName = buildAnnotationFilename({ subject: 'Upper Body', view: 'inspect, female', orbit: { row: 2, col: 7 } }, fixed)
    expect(inspectName).toBe('annotate-upper-body-inspect-female-r3-c8-0409.png')
    expect(uploadProblem({ name: inspectName, size: 120_000 })).toBeNull()
  })

  it('builds concise context summaries and appends prompt notes without clobbering user drafts', () => {
    const ctx = { subject: 'Neon Hoodie', view: 'female, wave', frame: 11, totalFrames: 24 }
    expect(describeAnnotationContext(ctx)).toBe('Neon Hoodie, female, wave, frame 12/24')
    const note = buildAnnotationPromptNote('annotate-neon-hoodie-f12-0409.png', ctx)
    expect(note).toBe('See annotate-neon-hoodie-f12-0409.png (Neon Hoodie, female, wave, frame 12/24): ')

    expect(appendAnnotationNote('', note)).toBe(note)
    expect(appendAnnotationNote('Tighten the sleeve here.', note)).toBe(`Tighten the sleeve here.\n${note}`)
    expect(appendAnnotationNote(note, note)).toBe(note)
  })

  it('renders pen, arrow, ellipse, and text strokes onto a 2D canvas context without throwing', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      ellipse: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn(() => ({ width: 80 })),
      lineCap: 'butt',
      lineJoin: 'miter',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      font: '',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D

    const strokes: AnnotationStroke[] = [
      { kind: 'pen', color: DEFAULT_ANNOTATE_COLOR, width: DEFAULT_STROKE_WIDTH, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.15 }, { x: 0.3, y: 0.25 }] },
      { kind: 'arrow', color: '#22c55e', width: DEFAULT_STROKE_WIDTH, from: { x: 0.2, y: 0.8 }, to: { x: 0.5, y: 0.5 } },
      { kind: 'ellipse', color: '#38bdf8', width: DEFAULT_STROKE_WIDTH, from: { x: 0.3, y: 0.3 }, to: { x: 0.7, y: 0.6 } },
      { kind: 'text', color: '#f59e0b', at: { x: 0.02, y: 0.02 }, text: 'Clipped elbow' },
    ]

    renderAnnotations(ctx, 1024, 1024, strokes)
    expect(ctx.save).toHaveBeenCalledTimes(1)
    expect(ctx.restore).toHaveBeenCalledTimes(1)
    expect(ctx.ellipse).toHaveBeenCalled()
    expect(ctx.fillText).toHaveBeenCalledWith('Clipped elbow', expect.any(Number), expect.any(Number))
  })
})
