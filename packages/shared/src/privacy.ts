/**
 * Privacy notices and the decisions people make on them (GDPR notice, 2026-11-24).
 *
 * Two notices, each with its own version: raise a version only when what the notice says changes enough that people
 * must decide again. Every decision is logged on the server with the version it was made on.
 */

/**
 * The scene visitor notice: Virvi records how visitors use a scene under a pseudonym. One decision covers every Virvi
 * scene; a visitor is asked again only when this goes up.
 */
export const ANALYTICS_CONSENT_VERSION = 1

/** A visitor's or an account's answer to a notice. */
export type PrivacyDecision = 'accept' | 'decline'

export const PRIVACY_DECISIONS: readonly PrivacyDecision[] = ['accept', 'decline']

export const isPrivacyDecision = (v: unknown): v is PrivacyDecision => v === 'accept' || v === 'decline'

/** Where the visitor notice's Privacy link goes. */
export const VISITOR_PRIVACY_URL = 'https://virvi.io/privacy/'

/** The visitor notice's words (the HUD card shows them above Accept and Decline). */
export const ANALYTICS_CONSENT_TEXT =
  'This scene uses Virvi, which records how visitors use it (where you walk, what you click, videos you play) under a ' +
  "pseudonym, to give the host statistics. No wallet address is stored unless the host turns that on, and you'll be " +
  'told if they do.'

/** GET/POST /api/analytics/consent: the visitor's decision on the notice in force, or null when they haven't made one. */
export interface AnalyticsConsentStatus {
  version: number
  decision: PrivacyDecision | null
  /** Effective in-scene Privacy button visibility & placement for this scene (optional for older servers). */
  privacyButton?: PrivacyButtonConfig
}

// ── In-Scene Privacy Button Configuration ───────────────────────────────────

export type PrivacyButtonAnchor =
  | 'column'
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'

export type PrivacyButtonOffsetUnit = 'px' | '%'

export interface PrivacyButtonConfig {
  /** Whether to show the persistent "Privacy" reopen button in-scene after a visitor has decided. */
  visible: boolean
  /** Pre-selected screen anchor (or 'column' inside the Virvi right-hand card column). */
  position: PrivacyButtonAnchor
  /** Horizontal offset from the anchor (positive = right, negative = left). */
  offsetX: number
  /** Vertical offset from the anchor (positive = down, negative = up). */
  offsetY: number
  /** Unit for offsetX and offsetY: pixels (on 1920x1080 virtual canvas) or viewport percentage. */
  unit: PrivacyButtonOffsetUnit
}

export const PRIVACY_BUTTON_ANCHORS: readonly PrivacyButtonAnchor[] = [
  'column',
  'top-left',
  'top-center',
  'top-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]

export const PRIVACY_BUTTON_ANCHOR_LABELS: Record<PrivacyButtonAnchor, string> = {
  column: 'Virvi Card Column (Default)',
  'top-left': 'Top Left',
  'top-center': 'Top Center',
  'top-right': 'Top Right',
  'bottom-left': 'Bottom Left',
  'bottom-center': 'Bottom Center',
  'bottom-right': 'Bottom Right',
}

export const DEFAULT_PRIVACY_BUTTON: PrivacyButtonConfig = {
  visible: true,
  position: 'column',
  offsetX: 0,
  offsetY: 0,
  unit: 'px',
}

export const PRIVACY_BUTTON_PX_LIMIT_X = 960
export const PRIVACY_BUTTON_PX_LIMIT_Y = 540
export const PRIVACY_BUTTON_PCT_LIMIT = 100

export function isPrivacyButtonAnchor(v: unknown): v is PrivacyButtonAnchor {
  return typeof v === 'string' && (PRIVACY_BUTTON_ANCHORS as readonly string[]).includes(v)
}

export function isPrivacyButtonOffsetUnit(v: unknown): v is PrivacyButtonOffsetUnit {
  return v === 'px' || v === '%'
}

/** Validate and normalize an untrusted PrivacyButtonConfig payload. Returns null if invalid. */
export function validatePrivacyButtonConfig(raw: unknown): PrivacyButtonConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.visible !== 'boolean') return null
  if (!isPrivacyButtonAnchor(r.position)) return null
  const unit: PrivacyButtonOffsetUnit = r.unit === undefined ? 'px' : (r.unit as PrivacyButtonOffsetUnit)
  if (!isPrivacyButtonOffsetUnit(unit)) return null
  const offsetX = r.offsetX === undefined ? 0 : r.offsetX
  const offsetY = r.offsetY === undefined ? 0 : r.offsetY
  if (typeof offsetX !== 'number' || !Number.isFinite(offsetX)) return null
  if (typeof offsetY !== 'number' || !Number.isFinite(offsetY)) return null
  const maxX = unit === '%' ? PRIVACY_BUTTON_PCT_LIMIT : PRIVACY_BUTTON_PX_LIMIT_X
  const maxY = unit === '%' ? PRIVACY_BUTTON_PCT_LIMIT : PRIVACY_BUTTON_PX_LIMIT_Y
  if (Math.abs(offsetX) > maxX || Math.abs(offsetY) > maxY) return null
  return {
    visible: r.visible,
    position: r.position,
    offsetX: Math.round(offsetX * 100) / 100,
    offsetY: Math.round(offsetY * 100) / 100,
    unit,
  }
}

export function normalizePrivacyButtonConfig(raw: unknown): PrivacyButtonConfig {
  return validatePrivacyButtonConfig(raw) ?? { ...DEFAULT_PRIVACY_BUTTON }
}

/** Resolve effective config: per-scene override → account default → built-in default. */
export function resolvePrivacyButtonConfig(
  sceneOverride?: PrivacyButtonConfig | null,
  accountDefault?: PrivacyButtonConfig | null,
): PrivacyButtonConfig {
  return normalizePrivacyButtonConfig(sceneOverride ?? accountDefault ?? DEFAULT_PRIVACY_BUTTON)
}

export interface PrivacyButtonPlacement {
  mode: 'column' | 'floating'
  /** Pixel delta on the virtual canvas (positive right / positive down). */
  dx: number
  dy: number
  /** Absolute screen position for floating mode on virtualWidth x virtualHeight. */
  position?: { top?: number; bottom?: number; left?: number; right?: number }
}

const EDGE_MARGIN = 16
const CHIP_ESTIMATED_WIDTH = 56

/** Compute exact virtual-canvas placement for the in-scene Privacy button. */
export function privacyButtonPlacement(
  config: PrivacyButtonConfig,
  virtualWidth = 1920,
  virtualHeight = 1080,
): PrivacyButtonPlacement {
  const dx = config.unit === '%' ? Math.round((config.offsetX / 100) * virtualWidth) : Math.round(config.offsetX)
  const dy = config.unit === '%' ? Math.round((config.offsetY / 100) * virtualHeight) : Math.round(config.offsetY)

  if (config.position === 'column') {
    return { mode: 'column', dx, dy }
  }

  const centerLeft = Math.round(virtualWidth / 2 - CHIP_ESTIMATED_WIDTH / 2) + dx
  switch (config.position) {
    case 'top-left':
      return { mode: 'floating', dx, dy, position: { top: EDGE_MARGIN + dy, left: EDGE_MARGIN + dx } }
    case 'top-center':
      return { mode: 'floating', dx, dy, position: { top: EDGE_MARGIN + dy, left: centerLeft } }
    case 'top-right':
      return { mode: 'floating', dx, dy, position: { top: EDGE_MARGIN + dy, right: EDGE_MARGIN - dx } }
    case 'bottom-left':
      return { mode: 'floating', dx, dy, position: { bottom: EDGE_MARGIN - dy, left: EDGE_MARGIN + dx } }
    case 'bottom-center':
      return { mode: 'floating', dx, dy, position: { bottom: EDGE_MARGIN - dy, left: centerLeft } }
    case 'bottom-right':
      return { mode: 'floating', dx, dy, position: { bottom: EDGE_MARGIN - dy, right: EDGE_MARGIN - dx } }
  }
}

/** Human-readable summary of a PrivacyButtonConfig for Settings & Scene panels. */
export function formatPrivacyButtonSummary(config: PrivacyButtonConfig): string {
  if (!config.visible) return 'Hidden in scene'
  const anchor = PRIVACY_BUTTON_ANCHOR_LABELS[config.position]
  if (config.offsetX === 0 && config.offsetY === 0) return anchor
  const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n}${config.unit}`
  return `${anchor} (X ${fmt(config.offsetX)}, Y ${fmt(config.offsetY)})`
}

/**
 * The dashboard notice: Virvi stores account details and what people build, and, with their OK, records browser errors
 * and the pages visited just before them. Each account is asked once per version.
 */
export const PRIVACY_NOTICE_VERSION = 1

/** How an account's privacy decision was made: the dashboard prompt, or the Settings row. */
export type PrivacyDecisionVia = 'prompt' | 'settings'

/** GET/POST /api/auth/privacy: the account's decision on the notice in force (null: not made yet), and when. */
export interface PrivacyStatus {
  version: number
  decision: PrivacyDecision | null
  decidedAt: string | null
}
