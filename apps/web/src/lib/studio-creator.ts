/**
 * Studio Creator (LIV-255): preset-driven artwork & typeset graphics creator that knows your
 * Virvi events, scenes, and BEATs. Words are always typeset by Virvi (never baked into image-model
 * output) so fonts, colours, and copy stay cleanly editable and accessible.
 */

export type CreatorPresetId =
  | 'event_flyer'
  | 'dcl_poster'
  | 'whats_on_card'
  | 'scene_thumbnail'
  | 'beat_artwork'
  | 'screen_slate'
  | 'billboard_ad'

export type CreatorStyleId =
  | 'neon_club'
  | 'gallery'
  | 'festival'
  | 'minimal'
  | 'pixel'
  | 'match_scene'

export type CreatorLayoutId = 'spotlight' | 'editorial' | 'frame'

export type CreatorSlateVariant = 'starting_soon' | 'be_right_back' | 'thanks'

export interface CreatorSizeOption {
  id: string
  label: string
  width: number
  height: number
  /** Decentraland event poster requires <= 500 KB. */
  maxBytes?: number
  format: 'png' | 'jpeg'
}

export interface CreatorPresetDef {
  id: CreatorPresetId
  label: string
  shortLabel: string
  description: string
  useCase: string
  sizes: CreatorSizeOption[]
}

export interface CreatorStyleDef {
  id: CreatorStyleId
  label: string
  bgStart: string
  bgEnd: string
  accent: string
  accentSecondary: string
  text: string
  muted: string
  fontFamily: string
  grid: 'perspective' | 'dots' | 'rays' | 'none' | 'pixels'
}

export interface CreatorSpec {
  presetId: CreatorPresetId
  sizeId: string
  styleId: CreatorStyleId
  layoutId: CreatorLayoutId
  eyebrow: string
  title: string
  subtitle: string
  dateLine: string
  locationLine: string
  hostLine: string
  accentColor: string
  fontChoice: 'sans' | 'display' | 'mono' | 'serif'
  aiGenerated: boolean
  aiPrompt: string
  aiModel: string
  eventId: string | null
  sceneId: string | null
}

export const DCL_POSTER_MAX_BYTES = 500 * 1024

export const CREATOR_PRESETS: CreatorPresetDef[] = [
  {
    id: 'event_flyer',
    label: 'Event flyer',
    shortLabel: 'Flyer',
    description: 'Shareable flyer prefilled with your event title, time, location, and host.',
    useCase: 'Download or save all 3 social sizes to your Media Library',
    sizes: [
      { id: 'square', label: 'Square (1080×1080)', width: 1080, height: 1080, format: 'png' },
      { id: 'portrait', label: 'Portrait (1080×1350)', width: 1080, height: 1350, format: 'png' },
      { id: 'story', label: 'Story (1080×1920)', width: 1080, height: 1920, format: 'png' },
    ],
  },
  {
    id: 'dcl_poster',
    label: 'Decentraland event poster',
    shortLabel: 'DCL poster',
    description: 'Sized for Decentraland Events and automatically compressed under 500 KB.',
    useCase: 'Use when publishing your event to Decentraland',
    sizes: [
      { id: 'dcl_landscape', label: 'Standard poster (1024×512 · ≤500 KB)', width: 1024, height: 512, maxBytes: DCL_POSTER_MAX_BYTES, format: 'jpeg' },
      { id: 'dcl_vertical', label: 'Vertical poster (716×1814 · ≤500 KB)', width: 716, height: 1814, maxBytes: DCL_POSTER_MAX_BYTES, format: 'jpeg' },
    ],
  },
  {
    id: 'whats_on_card',
    label: "What's on / share card",
    shortLabel: 'Share card',
    description: 'Link-preview card for virvi.io/whats-on and social shares.',
    useCase: 'Event preview card (1200×630)',
    sizes: [
      { id: 'og', label: 'Share card (1200×630)', width: 1200, height: 630, format: 'png' },
    ],
  },
  {
    id: 'scene_thumbnail',
    label: 'Scene thumbnail',
    shortLabel: 'Thumbnail',
    description: '16:9 cover artwork for Decentraland scenes, Hyperfy worlds, and Virvi cards.',
    useCase: 'Set as your scene thumbnail in one click',
    sizes: [
      { id: 'thumb_16_9', label: '16:9 Thumbnail (1280×720)', width: 1280, height: 720, format: 'jpeg' },
    ],
  },
  {
    id: 'beat_artwork',
    label: 'BEAT artwork',
    shortLabel: 'BEAT',
    description: 'Token-ready square badge artwork for your Virvi BEAT attendance collectible.',
    useCase: 'Save to Media Library for your BEAT',
    sizes: [
      { id: 'beat_square', label: 'Token square (1024×1024)', width: 1024, height: 1024, format: 'png' },
    ],
  },
  {
    id: 'screen_slate',
    label: 'Screen slate',
    shortLabel: 'Slate',
    description: '16:9 off-air slate ("Starting soon", "Be right back", "Thanks for coming").',
    useCase: 'Set as a video screen off-image in one click',
    sizes: [
      { id: 'slate_hd', label: '16:9 HD Slate (1920×1080)', width: 1920, height: 1080, format: 'jpeg' },
    ],
  },
  {
    id: 'billboard_ad',
    label: 'Billboard / ad',
    shortLabel: 'Billboard',
    description: 'Exact Virvi ad space proportions with zero stretching or cropping.',
    useCase: 'Save to Media Library for in-world ad spaces',
    sizes: [
      { id: 'ad_16_9', label: '16:9 Landscape (1920×1080)', width: 1920, height: 1080, format: 'png' },
      { id: 'ad_1_1', label: '1:1 Square (1080×1080)', width: 1080, height: 1080, format: 'png' },
      { id: 'ad_9_16', label: '9:16 Portrait (1080×1920)', width: 1080, height: 1920, format: 'png' },
      { id: 'ad_2_5', label: '2:5 Tall Banner (800×2000)', width: 800, height: 2000, format: 'png' },
    ],
  },
]

export const CREATOR_STYLES: CreatorStyleDef[] = [
  {
    id: 'neon_club',
    label: 'Neon club',
    bgStart: '#09071a',
    bgEnd: '#1a0b2e',
    accent: '#22d3ee',
    accentSecondary: '#ec4899',
    text: '#f8fafc',
    muted: '#cbd5e1',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    grid: 'perspective',
  },
  {
    id: 'gallery',
    label: 'Gallery',
    bgStart: '#141311',
    bgEnd: '#26231e',
    accent: '#e5c07b',
    accentSecondary: '#a8a29e',
    text: '#fafaf9',
    muted: '#d6d3d1',
    fontFamily: 'Georgia, "Times New Roman", serif',
    grid: 'dots',
  },
  {
    id: 'festival',
    label: 'Festival',
    bgStart: '#1c0f24',
    bgEnd: '#4c1d3d',
    accent: '#fb923c',
    accentSecondary: '#f43f5e',
    text: '#fff7ed',
    muted: '#fed7aa',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    grid: 'rays',
  },
  {
    id: 'minimal',
    label: 'Minimal',
    bgStart: '#09090b',
    bgEnd: '#18181b',
    accent: '#60a5fa',
    accentSecondary: '#3f3f46',
    text: '#ffffff',
    muted: '#a1a1aa',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    grid: 'none',
  },
  {
    id: 'pixel',
    label: 'Pixel',
    bgStart: '#071510',
    bgEnd: '#102a20',
    accent: '#4ade80',
    accentSecondary: '#facc15',
    text: '#ecfdf5',
    muted: '#86efac',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    grid: 'pixels',
  },
  {
    id: 'match_scene',
    label: 'Match my scene',
    bgStart: '#0b1021',
    bgEnd: '#172554',
    accent: '#38bdf8',
    accentSecondary: '#818cf8',
    text: '#f8fafc',
    muted: '#cbd5e1',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    grid: 'dots',
  },
]

export const SLATE_VARIANTS: Record<CreatorSlateVariant, { eyebrow: string; title: string; subtitle: string }> = {
  starting_soon: {
    eyebrow: 'LIVE STREAM',
    title: 'Starting Soon',
    subtitle: 'Grab a spot — the show begins in a few minutes.',
  },
  be_right_back: {
    eyebrow: 'INTERMISSION',
    title: 'Be Right Back',
    subtitle: 'Short break — stay right here, we will return shortly.',
  },
  thanks: {
    eyebrow: 'SHOW COMPLETE',
    title: 'Thanks for Coming',
    subtitle: 'See you at the next event on Virvi.',
  },
}

export const getPreset = (id: CreatorPresetId): CreatorPresetDef =>
  CREATOR_PRESETS.find((p) => p.id === id) ?? CREATOR_PRESETS[0]

export const getPresetSize = (presetId: CreatorPresetId, sizeId: string): CreatorSizeOption => {
  const preset = getPreset(presetId)
  return preset.sizes.find((s) => s.id === sizeId) ?? preset.sizes[0]
}

export const getStyle = (id: CreatorStyleId): CreatorStyleDef =>
  CREATOR_STYLES.find((s) => s.id === id) ?? CREATOR_STYLES[0]

/** Format an ISO event start timestamp cleanly in any IANA timezone (graceful fallback to UTC). */
export function formatEventDateLine(isoStart: string | null | undefined, timeZone: string): string {
  if (!isoStart) return ''
  const d = new Date(isoStart)
  if (Number.isNaN(d.getTime())) return ''
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    }).format(d)
  } catch {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
      timeZoneName: 'short',
    }).format(d)
  }
}

export interface CreatorEventInput {
  id: string
  name: string
  description?: string | null
  eventStart?: string | null
  eventEnd?: string | null
  hostName?: string | null
  sceneName?: string | null
  platform?: string | null
  locationLabel?: string | null
}

export interface CreatorSceneInput {
  id: string
  name: string
  platform?: string | null
  thumbnailUrl?: string | null
  world?: string | null
  baseParcel?: string | null
}

/** Prefill copy fields automatically from a Virvi event. */
export function prefillFromEvent(
  event: CreatorEventInput,
  timeZone: string,
  hostFallback?: string | null,
): Pick<CreatorSpec, 'eyebrow' | 'title' | 'subtitle' | 'dateLine' | 'locationLine' | 'hostLine' | 'eventId'> {
  const platformName =
    event.platform === 'hyperfy'
      ? 'Hyperfy'
      : event.platform === 'decentraland' || !event.platform
        ? 'Decentraland'
        : event.platform
  const locationParts = [platformName, event.locationLabel || event.sceneName].filter(Boolean)
  return {
    eyebrow: 'LIVE EVENT',
    title: event.name.trim() || 'Virvi Event',
    subtitle: (event.description ?? '').trim().slice(0, 110),
    dateLine: formatEventDateLine(event.eventStart, timeZone),
    locationLine: locationParts.join(' · '),
    hostLine: event.hostName || hostFallback ? `Hosted by ${event.hostName || hostFallback}` : '',
    eventId: event.id,
  }
}

/** Prefill copy fields automatically from a Virvi scene. */
export function prefillFromScene(
  scene: CreatorSceneInput,
  hostFallback?: string | null,
): Pick<CreatorSpec, 'eyebrow' | 'title' | 'subtitle' | 'dateLine' | 'locationLine' | 'hostLine' | 'sceneId'> {
  const platformName = scene.platform === 'hyperfy' ? 'Hyperfy' : 'Decentraland'
  const where = scene.world || scene.baseParcel || ''
  return {
    eyebrow: `${platformName.toUpperCase()} SCENE`,
    title: scene.name.trim() || 'Virvi Scene',
    subtitle: 'Interactive live space powered by Virvi',
    dateLine: '',
    locationLine: [platformName, where].filter(Boolean).join(' · '),
    hostLine: hostFallback ? `By ${hostFallback}` : '',
    sceneId: scene.id,
  }
}

/** Accessible alt text carrying every text detail from the generated graphic (LIV-255 a11y requirement). */
export function buildAccessibleAltText(spec: CreatorSpec): string {
  const preset = getPreset(spec.presetId)
  const parts = [
    `${preset.label}: ${spec.title.trim() || 'Untitled'}`,
    spec.dateLine.trim(),
    spec.locationLine.trim(),
    spec.hostLine.trim(),
    spec.subtitle.trim(),
  ].filter(Boolean)
  return parts.join(' — ').slice(0, 400)
}

/** Provenance & accessibility metadata stored alongside the Media Library asset (LIV-255). */
export function buildCreatorMetadata(spec: CreatorSpec): Record<string, unknown> {
  const size = getPresetSize(spec.presetId, spec.sizeId)
  const meta: Record<string, unknown> = {
    source: 'studio-creator',
    preset: spec.presetId,
    sizeId: size.id,
    style: spec.styleId,
    aiGenerated: spec.aiGenerated,
    model: spec.aiModel.trim() || 'virvi-creator-typesetter-v1',
    altText: buildAccessibleAltText(spec),
    width: size.width,
    height: size.height,
  }
  if (spec.aiPrompt.trim()) meta.prompt = spec.aiPrompt.trim().slice(0, 500)
  if (spec.eventId) meta.eventId = spec.eventId
  if (spec.sceneId) meta.sceneId = spec.sceneId
  return meta
}

export function buildCreatorFilename(spec: CreatorSpec): string {
  const size = getPresetSize(spec.presetId, spec.sizeId)
  const slug = (spec.title || spec.presetId)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'virvi-graphic'
  const ext = size.format === 'jpeg' ? 'jpg' : 'png'
  return `${slug}-${spec.presetId}-${size.id}.${ext}`
}

function fontStack(choice: CreatorSpec['fontChoice'], styleFont: string): string {
  switch (choice) {
    case 'display':
      return '"Trebuchet MS", "Segoe UI", system-ui, sans-serif'
    case 'mono':
      return 'ui-monospace, SFMono-Regular, Menlo, monospace'
    case 'serif':
      return 'Georgia, "Times New Roman", serif'
    default:
      return styleFont
  }
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    const candidate = line ? `${line} ${w}` : w
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate
    } else {
      if (line) lines.push(line)
      line = w
      if (lines.length === maxLines - 1) break
    }
  }
  if (line && lines.length < maxLines) lines.push(line)
  return lines
}

/** Deterministic high-resolution Canvas renderer for all Studio Creator presets, styles, and layouts. */
export function renderCreatorCanvas(
  canvas: HTMLCanvasElement,
  spec: CreatorSpec,
  bgImage: HTMLImageElement | null = null,
): void {
  const size = getPresetSize(spec.presetId, spec.sizeId)
  const style = getStyle(spec.styleId)
  const w = size.width
  const h = size.height
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const accent = spec.accentColor || style.accent
  const minDim = Math.min(w, h)
  const pad = Math.round(minDim * 0.08)

  // 1. Background gradient
  const grad = ctx.createLinearGradient(0, 0, w, h)
  grad.addColorStop(0, style.bgStart)
  grad.addColorStop(1, style.bgEnd)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  // 2. Optional background artwork image (cover crop + legibility scrim)
  if (bgImage && bgImage.naturalWidth > 0 && bgImage.naturalHeight > 0) {
    const scale = Math.max(w / bgImage.naturalWidth, h / bgImage.naturalHeight)
    const dw = bgImage.naturalWidth * scale
    const dh = bgImage.naturalHeight * scale
    ctx.save()
    ctx.globalAlpha = 0.55
    ctx.drawImage(bgImage, (w - dw) / 2, (h - dh) / 2, dw, dh)
    ctx.restore()
    const scrim = ctx.createLinearGradient(0, 0, 0, h)
    scrim.addColorStop(0, 'rgba(6,8,16,0.35)')
    scrim.addColorStop(0.55, 'rgba(6,8,16,0.58)')
    scrim.addColorStop(1, 'rgba(6,8,16,0.88)')
    ctx.fillStyle = scrim
    ctx.fillRect(0, 0, w, h)
  }

  // 3. Ambient glow orbs
  const orb1 = ctx.createRadialGradient(w * 0.82, h * 0.18, 0, w * 0.82, h * 0.18, minDim * 0.65)
  orb1.addColorStop(0, `${accent}44`)
  orb1.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = orb1
  ctx.fillRect(0, 0, w, h)

  const orb2 = ctx.createRadialGradient(w * 0.16, h * 0.84, 0, w * 0.16, h * 0.84, minDim * 0.6)
  orb2.addColorStop(0, `${style.accentSecondary}38`)
  orb2.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = orb2
  ctx.fillRect(0, 0, w, h)

  // 4. Procedural style motif
  ctx.save()
  ctx.strokeStyle = `${accent}30`
  ctx.fillStyle = `${accent}26`
  if (style.grid === 'perspective') {
    const horizon = h * 0.68
    ctx.lineWidth = Math.max(1, minDim * 0.002)
    for (let i = 0; i <= 8; i++) {
      const y = horizon + ((h - horizon) * (i * i)) / 64
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(w, y)
      ctx.stroke()
    }
    for (let i = -6; i <= 6; i++) {
      ctx.beginPath()
      ctx.moveTo(w / 2 + i * (w * 0.06), horizon)
      ctx.lineTo(w / 2 + i * (w * 0.24), h)
      ctx.stroke()
    }
  } else if (style.grid === 'dots') {
    const step = Math.max(24, Math.round(minDim * 0.045))
    const r = Math.max(1.5, minDim * 0.0025)
    for (let x = pad; x < w - pad; x += step) {
      for (let y = pad; y < h - pad; y += step) {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  } else if (style.grid === 'rays') {
    ctx.lineWidth = Math.max(1.5, minDim * 0.003)
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2
      ctx.beginPath()
      ctx.moveTo(w * 0.5, h * 0.5)
      ctx.lineTo(w * 0.5 + Math.cos(a) * Math.max(w, h), h * 0.5 + Math.sin(a) * Math.max(w, h))
      ctx.stroke()
    }
  } else if (style.grid === 'pixels') {
    const block = Math.max(18, Math.round(minDim * 0.032))
    for (let i = 0; i < 24; i++) {
      const px = ((i * 197) % Math.max(1, Math.floor(w / block))) * block
      const py = ((i * 113) % Math.max(1, Math.floor(h / block))) * block
      ctx.fillRect(px, py, block - 4, block - 4)
    }
  }
  ctx.restore()

  // 5. Layout frame / border accent
  if (spec.layoutId === 'frame') {
    ctx.save()
    ctx.strokeStyle = `${accent}99`
    ctx.lineWidth = Math.max(3, Math.round(minDim * 0.005))
    ctx.strokeRect(pad * 0.55, pad * 0.55, w - pad * 1.1, h - pad * 1.1)
    ctx.restore()
  } else if (spec.layoutId === 'editorial') {
    ctx.save()
    ctx.fillStyle = accent
    ctx.fillRect(pad, pad, Math.max(6, Math.round(minDim * 0.01)), h - pad * 2)
    ctx.restore()
  }

  // 6. Typeset Virvi copy
  const ff = fontStack(spec.fontChoice, style.fontFamily)
  const isCentered = spec.layoutId === 'spotlight'
  const textX = isCentered ? w / 2 : spec.layoutId === 'editorial' ? pad + Math.round(minDim * 0.045) : pad
  const maxTextW = isCentered ? w - pad * 2 : w - textX - pad
  ctx.textAlign = isCentered ? 'center' : 'left'
  ctx.textBaseline = 'top'

  let cursorY = spec.presetId === 'beat_artwork' ? h * 0.24 : pad * 1.15

  // Eyebrow pill
  if (spec.eyebrow.trim()) {
    const eyebrowSize = Math.max(16, Math.round(minDim * 0.028))
    ctx.font = `700 ${eyebrowSize}px ${ff}`
    const label = spec.eyebrow.trim().toUpperCase()
    const tw = ctx.measureText(label).width
    const pillPadX = Math.round(eyebrowSize * 0.9)
    const pillH = Math.round(eyebrowSize * 1.9)
    const pillW = tw + pillPadX * 2
    const pillX = isCentered ? w / 2 - pillW / 2 : textX
    ctx.fillStyle = `${accent}26`
    ctx.strokeStyle = `${accent}aa`
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.roundRect(pillX, cursorY, pillW, pillH, pillH / 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = accent
    ctx.fillText(label, isCentered ? w / 2 : pillX + pillPadX, cursorY + Math.round(eyebrowSize * 0.42))
    cursorY += pillH + Math.round(minDim * 0.04)
  }

  // Title
  const titleSize = Math.max(34, Math.round(minDim * (w / h > 1.7 ? 0.11 : 0.088)))
  ctx.font = `800 ${titleSize}px ${ff}`
  ctx.fillStyle = style.text
  const titleLines = wrapLines(ctx, spec.title || 'Untitled', maxTextW, 3)
  for (const line of titleLines) {
    ctx.fillText(line, textX, cursorY)
    cursorY += Math.round(titleSize * 1.14)
  }

  // Subtitle
  if (spec.subtitle.trim()) {
    cursorY += Math.round(minDim * 0.018)
    const subSize = Math.max(18, Math.round(minDim * 0.034))
    ctx.font = `400 ${subSize}px ${ff}`
    ctx.fillStyle = style.muted
    const subLines = wrapLines(ctx, spec.subtitle, maxTextW, 2)
    for (const line of subLines) {
      ctx.fillText(line, textX, cursorY)
      cursorY += Math.round(subSize * 1.32)
    }
  }

  // Footer details band (Date, Location, Host + Virvi mark)
  const detailLines = [spec.dateLine.trim(), spec.locationLine.trim(), spec.hostLine.trim()].filter(Boolean)
  const detailSize = Math.max(18, Math.round(minDim * 0.033))
  const footerLineH = Math.round(detailSize * 1.4)
  const footerH = detailLines.length * footerLineH
  let footerY = h - pad - footerH - Math.round(minDim * 0.025)
  if (footerY < cursorY + 24) footerY = cursorY + 24

  if (detailLines.length > 0) {
    ctx.save()
    ctx.fillStyle = `${accent}aa`
    const ruleW = Math.min(maxTextW, Math.round(minDim * 0.24))
    ctx.fillRect(isCentered ? w / 2 - ruleW / 2 : textX, footerY - Math.round(minDim * 0.025), ruleW, 3)
    ctx.restore()

    detailLines.forEach((line, idx) => {
      ctx.font = `${idx === 0 ? '700' : '500'} ${detailSize}px ${ff}`
      ctx.fillStyle = idx === 0 ? style.text : style.muted
      ctx.fillText(line, textX, footerY + idx * footerLineH)
    })
  }

  // Subtle Virvi badge in bottom-right corner
  const markSize = Math.max(14, Math.round(minDim * 0.022))
  ctx.font = `700 ${markSize}px system-ui, sans-serif`
  ctx.textAlign = 'right'
  ctx.fillStyle = `${style.muted}99`
  ctx.fillText('VIRVI', w - pad * 0.75, h - pad * 0.65 - markSize)
}

/**
 * Exports a rendered Studio Creator canvas as base64 + contentType, automatically stepping JPEG quality
 * to respect strict byte budgets like Decentraland's 500 KB event poster limit.
 */
export function exportCreatorCanvas(
  canvas: HTMLCanvasElement,
  size: CreatorSizeOption,
): { base64: string; contentType: string; bytes: number; dataUrl: string } {
  const mime = size.format === 'jpeg' ? 'image/jpeg' : 'image/png'
  const byteLen = (b64: string) => Math.floor((b64.length * 3) / 4)

  if (mime === 'image/png' && !size.maxBytes) {
    const dataUrl = canvas.toDataURL('image/png')
    const base64 = dataUrl.split(',')[1] ?? ''
    return { base64, contentType: 'image/png', bytes: byteLen(base64), dataUrl }
  }

  let quality = 0.92
  let dataUrl = canvas.toDataURL('image/jpeg', quality)
  let base64 = dataUrl.split(',')[1] ?? ''
  let bytes = byteLen(base64)
  if (size.maxBytes) {
    while (bytes > size.maxBytes && quality > 0.35) {
      quality = Math.max(0.35, Number((quality - 0.1).toFixed(2)))
      dataUrl = canvas.toDataURL('image/jpeg', quality)
      base64 = dataUrl.split(',')[1] ?? ''
      bytes = byteLen(base64)
    }
  }
  return { base64, contentType: 'image/jpeg', bytes, dataUrl }
}
