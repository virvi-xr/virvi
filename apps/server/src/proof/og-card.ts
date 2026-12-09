import sharp, { type OverlayOptions } from 'sharp'
import { lstatSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { fetch as undiciFetch } from 'undici'
import { config } from '../config.js'
import { assertPublicHttpUrl } from '../net/public-url.js'
import { guardedAgent } from '../net/public-agent.js'
import { getPublicProfile } from './service.js'
import { getTrustProfile } from '../trust/service.js'

export interface ProofOgCardInput {
  handle: string
  displayName: string
  bio: string
  avatarUrl: string | null
  bannerUrl: string | null
  shortGenesisFingerprint: string
  chainValid: boolean
  activeKeyCount: number
  independentFactorCount: number
  activeBindingCount: number
  activeBindingKinds: string[]
  hasOfflineRecoveryKit: boolean
  karma?: number | null
  trustTierLabel?: string | null
  updatedAt?: string
}

const CARD_W = 1200
const CARD_H = 630
const BANNER_H = 236
const AVATAR_SIZE = 164
const AVATAR_X = 64
const AVATAR_Y = 148
const MAX_MEDIA_BYTES = 5 * 1024 * 1024

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function escHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Strips emojis/control characters that minimal Linux font stacks render as missing-glyph tofu boxes. */
function cleanCardText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function truncateText(str: string, max: number): string {
  if (str.length <= max) return str
  return `${str.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

function wrapLines(raw: string, maxCharsPerLine: number, maxLines: number): string[] {
  const cleaned = cleanCardText(raw)
  if (!cleaned) return []
  const words = cleaned.split(' ')
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (candidate.length <= maxCharsPerLine) {
      current = candidate
    } else {
      if (current) lines.push(current)
      current = word.length > maxCharsPerLine ? truncateText(word, maxCharsPerLine) : word
      if (lines.length >= maxLines) break
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current)
  }
  if (lines.length === maxLines) {
    const joined = lines.join(' ')
    if (joined.length < cleaned.length && !lines[maxLines - 1].endsWith('…')) {
      lines[maxLines - 1] = truncateText(lines[maxLines - 1], maxCharsPerLine)
    }
  }
  return lines
}

function initialsOf(name: string, handle: string): string {
  const parts = cleanCardText(name).split(' ').filter(Boolean)
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  if (parts.length === 1 && parts[0].length >= 2) return parts[0].slice(0, 2).toUpperCase()
  return (handle.slice(0, 2) || 'VP').toUpperCase()
}

const ogMediaAgent = guardedAgent()

async function loadProfileMediaBuffer(url: string | null): Promise<Buffer | null> {
  if (!url) return null
  const trimmed = url.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null

  // Local /uploads/... file (single-instance or dev storage)
  if (trimmed.startsWith('/uploads/')) {
    const rel = trimmed.slice('/uploads/'.length)
    if (!rel || rel.includes('\\') || rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return null
    const uploadsRoot = resolve(config.localStoragePath)
    const target = resolve(uploadsRoot, rel)
    if (!target.startsWith(`${uploadsRoot}${sep}`)) return null
    try {
      const st = lstatSync(target)
      if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_MEDIA_BYTES) return null
      const buf = readFileSync(target)
      return buf.byteLength > 0 && buf.byteLength <= MAX_MEDIA_BYTES ? buf : null
    } catch {
      return null
    }
  }

  // Public HTTPS image (e.g. Cloudflare R2 / CDN) fetched safely through SSRF-guarded agent
  if (!/^https:\/\//i.test(trimmed)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3500)
  try {
    const parsed = await assertPublicHttpUrl(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    const res = await undiciFetch(trimmed, {
      method: 'GET',
      redirect: 'manual',
      dispatcher: ogMediaAgent,
      signal: controller.signal,
      headers: {
        accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
        'user-agent': 'Virvi-Proof-OG/1.0 (+https://virvi.io/proof)',
      },
    })
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const lenHeader = res.headers.get('content-length')
    if (lenHeader !== null) {
      const declared = Number(lenHeader.trim())
      if (!/^\d+$/.test(lenHeader.trim()) || !Number.isFinite(declared) || declared > MAX_MEDIA_BYTES) {
        await res.body.cancel().catch(() => {})
        return null
      }
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > MAX_MEDIA_BYTES) {
          await reader.cancel().catch(() => {})
          return null
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    if (total === 0) return null
    return Buffer.concat(chunks, total)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function bindingKindShortLabel(kind: string): string {
  switch (kind) {
    case 'ethereum':
      return 'ETH'
    case 'dns':
      return 'DNS'
    case 'website':
      return 'Web'
    case 'github':
      return 'GitHub'
    case 'discord':
      return 'Discord'
    case 'x':
      return 'X'
    default:
      return kind
  }
}

export function buildProofProfileCacheVersion(input: ProofOgCardInput): string {
  const hash = createHash('sha256')
    .update(
      JSON.stringify({
        d: input.displayName,
        b: input.bio,
        a: input.avatarUrl,
        n: input.bannerUrl,
        k: input.activeKeyCount,
        x: input.activeBindingCount,
        r: input.karma != null ? Math.round(input.karma * 10) : null,
        t: input.trustTierLabel ?? null,
      }),
    )
    .digest('hex')
  return hash.slice(0, 10)
}

export function buildProofProfileDescription(input: ProofOgCardInput): string {
  const stats: string[] = []
  stats.push(`${input.activeKeyCount} active key${input.activeKeyCount === 1 ? '' : 's'}`)
  if (input.activeBindingCount > 0) {
    const uniqueKinds = Array.from(new Set(input.activeBindingKinds.map(bindingKindShortLabel))).slice(0, 4)
    const kindHint = uniqueKinds.length > 0 ? ` (${uniqueKinds.join(', ')})` : ''
    stats.push(`${input.activeBindingCount} verified account${input.activeBindingCount === 1 ? '' : 's'}${kindHint}`)
  }
  if (typeof input.karma === 'number' && input.karma > 0) {
    stats.push(`${input.karma.toFixed(1)} Karma`)
  }
  stats.push(`Genesis SHA-384: ${input.shortGenesisFingerprint}`)

  const summary = stats.join(' · ')
  const bioClean = cleanCardText(input.bio)
  if (bioClean) {
    return truncateText(`${bioClean} — ${summary}`, 240)
  }
  return truncateText(`Verified Virvi Proof cryptographic identity · ${summary}`, 240)
}

/**
 * Injects rich Open Graph, Twitter Card, and iMessage/Discord embed metadata into the exported
 * `/proof/_/index.html` shell for a specific Virvi Proof profile.
 */
export function withProofProfileMeta(
  html: string,
  input: ProofOgCardInput,
  pageUrl: string,
  ogImageUrl: string,
): string {
  const pageTitle = `${input.displayName} (@${input.handle}) · Virvi Proof`
  const ogTitle = `${input.displayName} (@${input.handle}) — Virvi Proof`
  const desc = buildProofProfileDescription(input)
  const imageAlt = `${input.displayName} (@${input.handle}) Virvi Proof cryptographic identity card`

  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(
      /<meta (?:name|property)="(?:description|theme-color|og:title|og:description|og:url|og:site_name|og:image[^"]*|og:type|twitter:card|twitter:title|twitter:description|twitter:image[^"]*)"[^>]*>/g,
      '',
    )

  const tags = [
    `<title>${escHtmlAttr(pageTitle)}</title>`,
    `<meta name="description" content="${escHtmlAttr(desc)}"/>`,
    `<meta name="theme-color" content="#2563eb"/>`,
    `<meta property="og:site_name" content="Virvi Proof"/>`,
    `<meta property="og:type" content="profile"/>`,
    `<meta property="og:title" content="${escHtmlAttr(ogTitle)}"/>`,
    `<meta property="og:description" content="${escHtmlAttr(desc)}"/>`,
    `<meta property="og:url" content="${escHtmlAttr(pageUrl)}"/>`,
    `<meta property="og:image" content="${escHtmlAttr(ogImageUrl)}"/>`,
    `<meta property="og:image:type" content="image/png"/>`,
    `<meta property="og:image:width" content="${CARD_W}"/>`,
    `<meta property="og:image:height" content="${CARD_H}"/>`,
    `<meta property="og:image:alt" content="${escHtmlAttr(imageAlt)}"/>`,
    `<meta name="twitter:card" content="summary_large_image"/>`,
    `<meta name="twitter:title" content="${escHtmlAttr(ogTitle)}"/>`,
    `<meta name="twitter:description" content="${escHtmlAttr(desc)}"/>`,
    `<meta name="twitter:image" content="${escHtmlAttr(ogImageUrl)}"/>`,
    `<meta name="twitter:image:alt" content="${escHtmlAttr(imageAlt)}"/>`,
  ].join('')

  return stripped.replace(/<head([^>]*)>/, (_match, attrs: string) => `<head${attrs}>${tags}`)
}

/**
 * Renders a crisp 1200×630 PNG social card for Discord, iMessage, X, and Slack link embeds,
 * compositing the identity's real uploaded banner and avatar (when set) with live cryptographic
 * verification badges and Virvi Trust Karma.
 */
export async function renderProofOgCardPng(input: ProofOgCardInput): Promise<Buffer> {
  const [bannerBuf, avatarBuf] = await Promise.all([
    loadProfileMediaBuffer(input.bannerUrl),
    loadProfileMediaBuffer(input.avatarUrl),
  ])

  const displayName = truncateText(cleanCardText(input.displayName) || `@${input.handle}`, 28)
  const handleText = `@${truncateText(input.handle, 26)}`
  const bioLines = wrapLines(
    input.bio || 'Cryptographically verifiable cross-world identity anchored to user-owned passkeys and hardware keys.',
    64,
    2,
  )

  const uniqueKinds = Array.from(new Set(input.activeBindingKinds.map(bindingKindShortLabel))).slice(0, 4)
  const keysLabel = `${input.activeKeyCount} Active Key${input.activeKeyCount === 1 ? '' : 's'}`
  const bindingsLabel =
    input.activeBindingCount > 0
      ? `${input.activeBindingCount} Linked (${uniqueKinds.join(', ')})`
      : 'Free Cryptographic ID'
  const karmaLabel =
    typeof input.karma === 'number'
      ? `${input.karma.toFixed(1)} Karma${input.trustTierLabel ? ` · ${input.trustTierLabel}` : ''}`
      : 'Virvi Trust Ready'
  const fpLabel = `SHA-384  ${truncateText(input.shortGenesisFingerprint, 22)}`
  const urlLabel = truncateText(`virvi.io/proof/${input.handle}`, 34)
  const initials = initialsOf(input.displayName, input.handle)

  // Base canvas
  const base = sharp({
    create: {
      width: CARD_W,
      height: CARD_H,
      channels: 4,
      background: { r: 9, g: 13, b: 22, alpha: 1 },
    },
  })

  const composites: OverlayOptions[] = []

  // 1. Banner (real uploaded banner or crisp dark gradient mesh)
  if (bannerBuf) {
    try {
      const bannerResized = await sharp(bannerBuf, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(CARD_W, BANNER_H, { fit: 'cover', position: 'centre' })
        .png()
        .toBuffer()
      composites.push({ input: bannerResized, top: 0, left: 0 })
    } catch {
      // Fall back to default gradient in SVG overlay
    }
  }

  const hasCustomBanner = composites.length > 0

  // 2. Backdrop & Banner Fade SVG
  const backdropSvg = `<svg width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="defaultBanner" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#172554"/>
        <stop offset="50%" stop-color="#1e1b4b"/>
        <stop offset="100%" stop-color="#064e3b"/>
      </linearGradient>
      <linearGradient id="bannerFade" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#090d16" stop-opacity="${hasCustomBanner ? '0.25' : '0.05'}"/>
        <stop offset="65%" stop-color="#090d16" stop-opacity="${hasCustomBanner ? '0.60' : '0.35'}"/>
        <stop offset="100%" stop-color="#090d16" stop-opacity="1"/>
      </linearGradient>
      <linearGradient id="avatarGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#2563eb"/>
        <stop offset="100%" stop-color="#10b981"/>
      </linearGradient>
      <radialGradient id="glow" cx="85%" cy="15%" r="55%">
        <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#3b82f6" stop-opacity="0"/>
      </radialGradient>
    </defs>
    ${hasCustomBanner ? '' : `<rect x="0" y="0" width="${CARD_W}" height="${BANNER_H}" fill="url(#defaultBanner)"/>`}
    <rect x="0" y="0" width="${CARD_W}" height="${BANNER_H}" fill="url(#bannerFade)"/>
    <rect x="0" y="0" width="${CARD_W}" height="${CARD_H}" fill="url(#glow)"/>
    <rect x="1" y="1" width="${CARD_W - 2}" height="${CARD_H - 2}" rx="0" fill="none" stroke="#1e293b" stroke-width="2"/>
    <!-- Avatar border halo -->
    <circle cx="${AVATAR_X + AVATAR_SIZE / 2}" cy="${AVATAR_Y + AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2 + 8}" fill="#090d16" stroke="#1d4ed8" stroke-width="3"/>
    ${
      avatarBuf
        ? ''
        : `<circle cx="${AVATAR_X + AVATAR_SIZE / 2}" cy="${AVATAR_Y + AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2}" fill="url(#avatarGrad)"/>
           <text x="${AVATAR_X + AVATAR_SIZE / 2}" y="${AVATAR_Y + AVATAR_SIZE / 2 + 20}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="56" font-weight="700" fill="#ffffff">${escXml(initials)}</text>`
    }
  </svg>`

  composites.push({ input: Buffer.from(backdropSvg), top: 0, left: 0 })

  // 3. Circular-masked user avatar photo (if uploaded)
  if (avatarBuf) {
    try {
      const circleMask = Buffer.from(
        `<svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" xmlns="http://www.w3.org/2000/svg"><circle cx="${AVATAR_SIZE / 2}" cy="${AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2}" fill="#ffffff"/></svg>`,
      )
      const avatarCircle = await sharp(avatarBuf, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'centre' })
        .composite([{ input: circleMask, blend: 'dest-in' }])
        .png()
        .toBuffer()
      composites.push({ input: avatarCircle, top: AVATAR_Y, left: AVATAR_X })
    } catch {
      // Fallback monogram already behind if avatar fails decode
    }
  }

  // 4. Typography, Badges & Bottom Metadata Bar SVG
  const verifiedBadgeFill = input.chainValid ? '#064e3b' : '#7f1d1d'
  const verifiedBadgeStroke = input.chainValid ? '#10b981' : '#ef4444'
  const verifiedBadgeText = input.chainValid ? '#6ee7b7' : '#fca5a5'
  const verifiedLabel = input.chainValid ? 'SHA-384 VERIFIED' : 'LOG WARNING'

  const bioSvg = bioLines
    .map(
      (line, idx) =>
        `<text x="64" y="${418 + idx * 32}" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" fill="#cbd5e1">${escXml(line)}</text>`,
    )
    .join('')

  const textOverlaySvg = `<svg width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <!-- Top-right Virvi Proof Brand Pill -->
    <rect x="854" y="34" width="282" height="46" rx="23" fill="#0f172a" fill-opacity="0.88" stroke="#334155" stroke-width="1.5"/>
    <path d="M884 46 L898 51 V59 C898 66 892 71 884 74 C876 71 870 66 870 59 V51 Z" fill="#2563eb" stroke="#93c5fd" stroke-width="1.5"/>
    <path d="M879 59 L883 63 L890 55" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="912" y="64" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="1.4" fill="#f8fafc">VIRVI PROOF</text>

    <!-- Verified Status Pill beside Avatar -->
    <rect x="256" y="256" width="196" height="34" rx="17" fill="${verifiedBadgeFill}" stroke="${verifiedBadgeStroke}" stroke-width="1.5"/>
    <text x="354" y="278" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="${verifiedBadgeText}">${escXml(verifiedLabel)}</text>

    <!-- Karma / Trust Pill beside Verified Pill -->
    <rect x="466" y="256" width="320" height="34" rx="17" fill="#1e1b4b" stroke="#6366f1" stroke-width="1.5"/>
    <text x="626" y="278" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="700" fill="#c7d2fe">${escXml(truncateText(karmaLabel, 32))}</text>

    <!-- Display Name & @handle -->
    <text x="64" y="366" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="700" fill="#ffffff">${escXml(displayName)}</text>
    <text x="1136" y="362" text-anchor="end" font-family="DejaVu Sans Mono, monospace" font-size="24" font-weight="600" fill="#60a5fa">${escXml(handleText)}</text>

    <!-- Bio Lines -->
    ${bioSvg}

    <!-- Bottom Cryptographic Footer Bar -->
    <rect x="64" y="504" width="1072" height="82" rx="16" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>

    <!-- Column 1: Genesis Fingerprint -->
    <text x="90" y="532" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">GENESIS FINGERPRINT</text>
    <text x="90" y="564" font-family="DejaVu Sans Mono, monospace" font-size="18" font-weight="600" fill="#93c5fd">${escXml(fpLabel)}</text>

    <line x1="418" y1="520" x2="418" y2="570" stroke="#1e293b" stroke-width="1.5"/>

    <!-- Column 2: Signing Keys -->
    <text x="444" y="532" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">SECURITY</text>
    <text x="444" y="564" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="#f8fafc">${escXml(keysLabel)}${input.hasOfflineRecoveryKit ? ' · Recovery Kit' : ''}</text>

    <line x1="744" y1="520" x2="744" y2="570" stroke="#1e293b" stroke-width="1.5"/>

    <!-- Column 3: External Proofs / URL -->
    <text x="770" y="532" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">${escXml(truncateText(bindingsLabel.toUpperCase(), 30))}</text>
    <text x="770" y="564" font-family="DejaVu Sans Mono, monospace" font-size="17" font-weight="600" fill="#34d399">${escXml(urlLabel)}</text>
  </svg>`

  composites.push({ input: Buffer.from(textOverlaySvg), top: 0, left: 0 })

  return base.composite(composites).png({ compressionLevel: 8 }).toBuffer()
}

export async function loadProofOgCardInput(handleOrUrn: string): Promise<ProofOgCardInput | null> {
  const [profile, trust] = await Promise.all([
    getPublicProfile(handleOrUrn),
    getTrustProfile(handleOrUrn).catch(() => null),
  ])
  if (!profile) return null
  const activeBindings = profile.bindings.filter((b) => b.status === 'active')
  return {
    handle: profile.identity.handle,
    displayName: profile.identity.displayName,
    bio: profile.identity.bio,
    avatarUrl: profile.identity.avatarUrl,
    bannerUrl: profile.identity.bannerUrl,
    shortGenesisFingerprint: profile.identity.shortGenesisFingerprint,
    chainValid: profile.continuity.chainValid,
    activeKeyCount: profile.continuity.activeCredentialCount,
    independentFactorCount: profile.continuity.independentFactorCount,
    activeBindingCount: activeBindings.length,
    activeBindingKinds: activeBindings.map((b) => b.kind),
    hasOfflineRecoveryKit: profile.continuity.hasOfflineRecoveryKit,
    karma: trust?.karma ?? null,
    trustTierLabel: trust?.tier?.label ?? null,
  }
}
