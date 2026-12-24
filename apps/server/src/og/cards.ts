/**
 * Server-side 1200x630 Open Graph / Twitter / iMessage social card renderers & HTML meta injector
 * for Virvi public pages (Welcome Drop, Virvi Proof landing/verify/challenges, Holder Eligibility
 * snapshots, and the main Virvi site card).
 *
 * Uses pure SVG + Sharp (same proven font stack as `proof/og-card.ts`: DejaVu Sans / DejaVu Sans Mono,
 * vector icons only — zero emojis that could render as missing-glyph tofu boxes in Linux containers).
 */

import sharp from 'sharp'

export const OG_CARD_W = 1200
export const OG_CARD_H = 630

export interface SocialMetaTagsInput {
  pageTitle: string
  ogTitle: string
  description: string
  pageUrl: string
  ogImageUrl: string
  imageAlt: string
  siteName?: string
  ogType?: 'website' | 'profile' | 'article'
  themeColor?: string
}

export interface WelcomeDropOgInput {
  enabled: boolean
  amountMana: number
  maxClaims: number
  slotsClaimed: number
  slotsRemaining: number
  paused: boolean
}

export interface HolderSnapshotOgInput {
  title: string
  networkLabel: string
  itemLabel: string
  collectionName: string | null
  walletCount: number
  slug: string
}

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

function cleanText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function truncateText(str: string, max: number): string {
  const cleaned = cleanText(str)
  if (cleaned.length <= max) return cleaned
  return `${cleaned.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

function wrapLines(raw: string, maxChars: number, maxLines: number): string[] {
  const cleaned = cleanText(raw)
  if (!cleaned) return []
  const words = cleaned.split(' ')
  const lines: string[] = []
  let current = ''
  for (const w of words) {
    const cand = current ? `${current} ${w}` : w
    if (cand.length <= maxChars) {
      current = cand
    } else {
      if (current) lines.push(current)
      current = w.length > maxChars ? truncateText(w, maxChars) : w
      if (lines.length >= maxLines) break
    }
  }
  if (current && lines.length < maxLines) lines.push(current)
  if (lines.length === maxLines && lines.join(' ').length < cleaned.length && !lines[maxLines - 1].endsWith('…')) {
    lines[maxLines - 1] = truncateText(lines[maxLines - 1], maxChars)
  }
  return lines
}

/**
 * Strips any static/fallback `<title>` and OG/Twitter `<meta>` tags from exported HTML and
 * prepends crisp page-specific Open Graph, Twitter Card, and iMessage metadata into `<head>`.
 */
export function injectSocialMeta(html: string, meta: SocialMetaTagsInput): string {
  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(
      /<meta (?:name|property)="(?:description|theme-color|og:title|og:description|og:url|og:site_name|og:image[^"]*|og:type|twitter:card|twitter:title|twitter:description|twitter:image[^"]*)"[^>]*>/g,
      '',
    )

  const siteName = meta.siteName ?? 'Virvi'
  const ogType = meta.ogType ?? 'website'
  const themeColor = meta.themeColor ?? '#0f172a'

  const tags = [
    `<title>${escHtmlAttr(meta.pageTitle)}</title>`,
    `<meta name="description" content="${escHtmlAttr(meta.description)}"/>`,
    `<meta name="theme-color" content="${escHtmlAttr(themeColor)}"/>`,
    `<meta property="og:site_name" content="${escHtmlAttr(siteName)}"/>`,
    `<meta property="og:type" content="${escHtmlAttr(ogType)}"/>`,
    `<meta property="og:title" content="${escHtmlAttr(meta.ogTitle)}"/>`,
    `<meta property="og:description" content="${escHtmlAttr(meta.description)}"/>`,
    `<meta property="og:url" content="${escHtmlAttr(meta.pageUrl)}"/>`,
    `<meta property="og:image" content="${escHtmlAttr(meta.ogImageUrl)}"/>`,
    `<meta property="og:image:type" content="image/png"/>`,
    `<meta property="og:image:width" content="${OG_CARD_W}"/>`,
    `<meta property="og:image:height" content="${OG_CARD_H}"/>`,
    `<meta property="og:image:alt" content="${escHtmlAttr(meta.imageAlt)}"/>`,
    `<meta name="twitter:card" content="summary_large_image"/>`,
    `<meta name="twitter:title" content="${escHtmlAttr(meta.ogTitle)}"/>`,
    `<meta name="twitter:description" content="${escHtmlAttr(meta.description)}"/>`,
    `<meta name="twitter:image" content="${escHtmlAttr(meta.ogImageUrl)}"/>`,
    `<meta name="twitter:image:alt" content="${escHtmlAttr(meta.imageAlt)}"/>`,
  ].join('')

  return stripped.replace(/<head([^>]*)>/, (_match, attrs: string) => `<head${attrs}>${tags}`)
}

async function svgToPng(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg)).png({ compressionLevel: 8 }).toBuffer()
}

// ── 1. Virvi Proof Welcome Drop Card (1200x630, live spots counter) ──────────

export function buildWelcomeDropMetaCopy(input: WelcomeDropOgInput): {
  pageTitle: string
  ogTitle: string
  description: string
  imageAlt: string
  cacheVersion: string
} {
  const amount = input.amountMana
  const max = input.maxClaims
  const rem = input.slotsRemaining
  const statusTag = !input.enabled
    ? 'Program Info'
    : input.paused
      ? 'Paused'
      : rem > 0
        ? `${rem} of ${max} spots left`
        : `All ${max} spots claimed`

  return {
    pageTitle: `Claim ${amount} MANA · Virvi Proof Welcome Drop`,
    ogTitle: `Claim ${amount} MANA — Virvi Proof Welcome Drop (${statusTag})`,
    description: `First ${max} verified Virvi Proof accounts automatically receive ${amount} Polygon MANA — gasless and on-chain. Verify an ETH/Polygon wallet + 1 proof (Discord 90d+, GitHub 90d+, custom domain, or 90d+ wallet/DCL NFT).`,
    imageAlt: `Virvi Proof Welcome Drop: Claim ${amount} Polygon MANA for the first ${max} verified accounts (${statusTag})`,
    cacheVersion: `wd-${input.enabled ? 1 : 0}-${input.paused ? 1 : 0}-${rem}-${max}-${amount}`,
  }
}

export async function renderWelcomeDropOgCardPng(input: WelcomeDropOgInput): Promise<Buffer> {
  const amount = input.amountMana
  const max = input.maxClaims
  const rem = input.slotsRemaining
  const totalPool = (amount * max).toLocaleString('en-US')

  let statusText = `LIVE ON POLYGON  ·  ${rem} OF ${max} SPOTS LEFT`
  let statusFill = '#064e3b'
  let statusStroke = '#10b981'
  let statusColor = '#a7f3d0'
  let dotColor = '#34d399'

  if (!input.enabled) {
    statusText = 'POLYGON WELCOME DROP  ·  PROGRAM DETAILS'
    statusFill = '#1e293b'
    statusStroke = '#475569'
    statusColor = '#cbd5e1'
    dotColor = '#94a3b8'
  } else if (input.paused) {
    statusText = `TEMPORARILY PAUSED  ·  ${rem} OF ${max} SPOTS LEFT`
    statusFill = '#451a03'
    statusStroke = '#f59e0b'
    statusColor = '#fde68a'
    dotColor = '#fbbf24'
  } else if (rem <= 0) {
    statusText = `ALL ${max} SPOTS CLAIMED  ·  POOL COMPLETE`
    statusFill = '#1e1b4b'
    statusStroke = '#6366f1'
    statusColor = '#c7d2fe'
    dotColor = '#818cf8'
  }

  const svg = `<svg width="${OG_CARD_W}" height="${OG_CARD_H}" viewBox="0 0 ${OG_CARD_W} ${OG_CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#050816"/>
        <stop offset="55%" stop-color="#0c1530"/>
        <stop offset="100%" stop-color="#111033"/>
      </linearGradient>
      <radialGradient id="glowL" cx="15%" cy="18%" r="48%">
        <stop offset="0%" stop-color="#10b981" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#10b981" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="glowR" cx="88%" cy="24%" r="45%">
        <stop offset="0%" stop-color="#6366f1" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="accentBar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#10b981"/>
        <stop offset="50%" stop-color="#06b6d4"/>
        <stop offset="100%" stop-color="#8b5cf6"/>
      </linearGradient>
      <linearGradient id="manaGrad" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="65%" stop-color="#a7f3d0"/>
        <stop offset="100%" stop-color="#38bdf8"/>
      </linearGradient>
    </defs>

    <!-- Background & Ambient Glows -->
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#bg)"/>
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#glowL)"/>
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#glowR)"/>
    <rect x="0" y="0" width="${OG_CARD_W}" height="6" fill="url(#accentBar)"/>

    <!-- Top Brand Pill (Left) -->
    <rect x="56" y="42" width="286" height="44" rx="22" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <circle cx="82" cy="64" r="13" fill="#2563eb"/>
    <path d="M76 64 L80.5 68.5 L88.5 59.5" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="106" y="70" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700" letter-spacing="1.4" fill="#f8fafc">VIRVI PROOF</text>
    <text x="235" y="70" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="600" fill="#64748b">·</text>
    <text x="250" y="70" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="#34d399">DROP</text>

    <!-- Top Live Status Pill (Right) -->
    ${(() => {
      const pillW = Math.min(500, Math.max(300, Math.round(statusText.length * 9.8 + 68)))
      const pillX = 1144 - pillW
      return `<rect x="${pillX}" y="42" width="${pillW}" height="44" rx="22" fill="${statusFill}" stroke="${statusStroke}" stroke-width="1.5"/>
    <circle cx="${pillX + 26}" cy="64" r="6" fill="${dotColor}"/>
    <text x="${pillX + 44}" y="70" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.9" fill="${statusColor}">${escXml(statusText)}</text>`
    })()}

    <!-- Main Hero Headline -->
    <text x="56" y="168" font-family="DejaVu Sans, Arial, sans-serif" font-size="64" font-weight="700" fill="url(#manaGrad)">Claim ${escXml(String(amount))} MANA</text>
    <text x="56" y="212" font-family="DejaVu Sans, Arial, sans-serif" font-size="25" font-weight="500" fill="#cbd5e1">Verify your free Virvi Proof identity — sent automatically &amp; gasless on Polygon.</text>

    <!-- Program How-To-Qualify Card (2 Columns) -->
    <rect x="56" y="246" width="1088" height="218" rx="20" fill="#0b1224" fill-opacity="0.92" stroke="#1e293b" stroke-width="1.5"/>

    <!-- Left Column: Step 1 -->
    <rect x="84" y="272" width="146" height="28" rx="14" fill="#172554" stroke="#3b82f6" stroke-width="1.2"/>
    <text x="157" y="291" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#93c5fd">STEP 1 · REQUIRED</text>
    <text x="84" y="336" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700" fill="#ffffff">Verify an ETH / Polygon Wallet</text>
    <text x="84" y="370" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="#94a3b8">Sign a free message in Virvi Proof.</text>
    <text x="84" y="396" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="#94a3b8">Your ${escXml(String(amount))} MANA sends straight to this</text>
    <text x="84" y="422" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="#94a3b8">wallet automatically — no gas required.</text>

    <!-- Divider -->
    <line x1="538" y1="274" x2="538" y2="436" stroke="#1e293b" stroke-width="1.5"/>

    <!-- Right Column: Step 2 -->
    <rect x="570" y="272" width="166" height="28" rx="14" fill="#064e3b" stroke="#10b981" stroke-width="1.2"/>
    <text x="653" y="291" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#a7f3d0">STEP 2 · PICK ANY 1</text>
    <text x="570" y="336" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700" fill="#ffffff">Add One Qualifying Second Proof</text>

    <!-- 2x2 Proof Chips -->
    <rect x="570" y="356" width="262" height="38" rx="10" fill="#0f172a" stroke="#334155" stroke-width="1.2"/>
    <text x="588" y="381" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="#e2e8f0">Discord account (90+ days)</text>

    <rect x="846" y="356" width="270" height="38" rx="10" fill="#0f172a" stroke="#334155" stroke-width="1.2"/>
    <text x="864" y="381" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="#e2e8f0">GitHub account (90+ days)</text>

    <rect x="570" y="406" width="262" height="38" rx="10" fill="#0f172a" stroke="#334155" stroke-width="1.2"/>
    <text x="588" y="431" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="#e2e8f0">Your own custom domain</text>

    <rect x="846" y="406" width="270" height="38" rx="10" fill="#0f172a" stroke="#334155" stroke-width="1.2"/>
    <text x="864" y="431" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="#e2e8f0">90d+ wallet or DCL NFT</text>

    <!-- Bottom Metrics / URL Bar -->
    <rect x="56" y="492" width="1088" height="92" rx="18" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>

    <text x="86" y="524" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">REWARD POOL</text>
    <text x="86" y="558" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="#ffffff">${escXml(totalPool)} MANA  ·  First ${escXml(String(max))}</text>

    <line x1="444" y1="510" x2="444" y2="566" stroke="#1e293b" stroke-width="1.5"/>

    <text x="472" y="524" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">DELIVERY</text>
    <text x="472" y="558" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="#34d399">Automatic &amp; Gasless</text>

    <line x1="770" y1="510" x2="770" y2="566" stroke="#1e293b" stroke-width="1.5"/>

    <text x="798" y="524" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">JOIN IN ~2 MINUTES</text>
    <text x="798" y="558" font-family="DejaVu Sans Mono, monospace" font-size="17" font-weight="600" fill="#60a5fa">virvi.io/proof/welcome-drop</text>
  </svg>`

  return svgToPng(svg)
}

// ── 2. Virvi Proof Landing & Verify Cards (1200x630) ─────────────────────────

export async function renderProofLandingOgCardPng(): Promise<Buffer> {
  const svg = `<svg width="${OG_CARD_W}" height="${OG_CARD_H}" viewBox="0 0 ${OG_CARD_W} ${OG_CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#050816"/>
        <stop offset="55%" stop-color="#0c1733"/>
        <stop offset="100%" stop-color="#091124"/>
      </linearGradient>
      <radialGradient id="glow" cx="82%" cy="18%" r="50%">
        <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#3b82f6" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="bar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#3b82f6"/>
        <stop offset="50%" stop-color="#06b6d4"/>
        <stop offset="100%" stop-color="#10b981"/>
      </linearGradient>
    </defs>

    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#bg)"/>
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#glow)"/>
    <rect x="0" y="0" width="${OG_CARD_W}" height="6" fill="url(#bar)"/>

    <!-- Brand Badge -->
    <rect x="64" y="54" width="224" height="46" rx="23" fill="#0f172a" stroke="#1e3a8a" stroke-width="1.5"/>
    <circle cx="92" cy="77" r="13" fill="#2563eb"/>
    <path d="M86 77 L90.5 81.5 L98.5 72.5" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="118" y="83" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="700" letter-spacing="1.4" fill="#f8fafc">VIRVI PROOF</text>

    <rect x="860" y="54" width="276" height="46" rx="23" fill="#064e3b" stroke="#10b981" stroke-width="1.5"/>
    <text x="998" y="83" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="#a7f3d0">FREE &amp; OPEN SOURCE</text>

    <!-- Headline -->
    <text x="64" y="190" font-family="DejaVu Sans, Arial, sans-serif" font-size="56" font-weight="700" fill="#ffffff">Cryptographic Identity</text>
    <text x="64" y="254" font-family="DejaVu Sans, Arial, sans-serif" font-size="56" font-weight="700" fill="#60a5fa">Anyone Can Verify</text>
    <text x="64" y="308" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" fill="#cbd5e1">Anchor your wallet, Discord, GitHub, X, and custom domain to passkeys</text>
    <text x="64" y="340" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" fill="#cbd5e1">and hardware keys — with post-quantum signing and offline verification.</text>

    <!-- 4 Feature Cards -->
    <rect x="64" y="388" width="256" height="104" rx="16" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <text x="86" y="424" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="#60a5fa">HARDWARE-ANCHORED</text>
    <text x="86" y="454" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="#ffffff">Passkeys &amp; YubiKeys</text>
    <text x="86" y="478" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" fill="#94a3b8">Multi-device WebAuthn</text>

    <rect x="336" y="388" width="256" height="104" rx="16" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <text x="358" y="424" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="#a78bfa">FIPS 204 ML-DSA</text>
    <text x="358" y="454" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="#ffffff">Post-Quantum Ready</text>
    <text x="358" y="478" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" fill="#94a3b8">Hybrid v2 co-signatures</text>

    <rect x="608" y="388" width="256" height="104" rx="16" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <text x="630" y="424" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="#34d399">LIVE CHALLENGES</text>
    <text x="630" y="454" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="#ffffff">Prove It Is Really You</text>
    <text x="630" y="478" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" fill="#94a3b8">Zero impersonation</text>

    <rect x="880" y="388" width="256" height="104" rx="16" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <text x="902" y="424" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="#fbbf24">REAL-WORLD SAFETY</text>
    <text x="902" y="454" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="#ffffff">Silent Duress Alarm</text>
    <text x="902" y="478" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" fill="#94a3b8">Trusted Guardian alerts</text>

    <!-- Footer -->
    <text x="64" y="566" font-family="DejaVu Sans Mono, monospace" font-size="20" font-weight="600" fill="#34d399">virvi.io/proof</text>
    <text x="1136" y="566" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" fill="#94a3b8">Independent offline verifier: @virvixr/proof-verify</text>
  </svg>`

  return svgToPng(svg)
}

export async function renderProofVerifyOgCardPng(subtitle?: string | null): Promise<Buffer> {
  const sub = truncateText(
    subtitle || 'Independently verify signed Virvi Proof statements, live challenges, and post-quantum signatures.',
    78,
  )
  const svg = `<svg width="${OG_CARD_W}" height="${OG_CARD_H}" viewBox="0 0 ${OG_CARD_W} ${OG_CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#050816"/>
        <stop offset="100%" stop-color="#0f1d3a"/>
      </linearGradient>
      <linearGradient id="bar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#2563eb"/>
        <stop offset="100%" stop-color="#10b981"/>
      </linearGradient>
    </defs>

    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#bg)"/>
    <rect x="0" y="0" width="${OG_CARD_W}" height="6" fill="url(#bar)"/>

    <rect x="64" y="56" width="234" height="46" rx="23" fill="#0f172a" stroke="#1e3a8a" stroke-width="1.5"/>
    <circle cx="92" cy="79" r="13" fill="#2563eb"/>
    <path d="M86 79 L90.5 83.5 L98.5 74.5" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="118" y="85" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="700" letter-spacing="1.4" fill="#f8fafc">VIRVI PROOF</text>

    <text x="64" y="220" font-family="DejaVu Sans, Arial, sans-serif" font-size="56" font-weight="700" fill="#ffffff">Verify Cryptographic Proof</text>
    <text x="64" y="280" font-family="DejaVu Sans, Arial, sans-serif" font-size="25" fill="#cbd5e1">${escXml(sub)}</text>

    <rect x="64" y="346" width="1072" height="148" rx="18" fill="#0b1224" stroke="#1e293b" stroke-width="1.5"/>
    <text x="96" y="396" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="1.2" fill="#34d399">CLIENT-SIDE CRYPTOGRAPHIC VERIFICATION</text>
    <text x="96" y="434" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="600" fill="#f8fafc">WebAuthn ECDSA / Ed25519 + NIST FIPS 204 ML-DSA-65 / ML-DSA-87</text>
    <text x="96" y="468" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="#94a3b8">Verifies against the signer’s hash-chained continuity log and public key manifest.</text>

    <text x="64" y="566" font-family="DejaVu Sans Mono, monospace" font-size="20" font-weight="600" fill="#60a5fa">virvi.io/proof/verify</text>
  </svg>`

  return svgToPng(svg)
}

// ── 3. Holder Eligibility Snapshot Card (/holders/:slug) ─────────────────────

export async function renderHolderSnapshotOgCardPng(input: HolderSnapshotOgInput): Promise<Buffer> {
  const titleLines = wrapLines(input.title, 34, 2)
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="64" y="${214 + idx * 60}" font-family="DejaVu Sans, Arial, sans-serif" font-size="50" font-weight="700" fill="#ffffff">${escXml(line)}</text>`,
    )
    .join('')

  const itemDesc = truncateText(
    input.collectionName && input.collectionName !== input.itemLabel
      ? `${input.itemLabel} · ${input.collectionName}`
      : input.itemLabel,
    68,
  )

  const svg = `<svg width="${OG_CARD_W}" height="${OG_CARD_H}" viewBox="0 0 ${OG_CARD_W} ${OG_CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#050816"/>
        <stop offset="100%" stop-color="#111834"/>
      </linearGradient>
      <linearGradient id="bar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#6366f1"/>
        <stop offset="100%" stop-color="#10b981"/>
      </linearGradient>
    </defs>

    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#bg)"/>
    <rect x="0" y="0" width="${OG_CARD_W}" height="6" fill="url(#bar)"/>

    <!-- Top Pills -->
    <rect x="64" y="52" width="322" height="44" rx="22" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>
    <text x="225" y="79" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="1.2" fill="#e2e8f0">VIRVI · ELIGIBILITY CHECK</text>

    <rect x="920" y="52" width="216" height="44" rx="22" fill="#1e1b4b" stroke="#6366f1" stroke-width="1.5"/>
    <text x="1028" y="79" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.8" fill="#c7d2fe">${escXml(truncateText(input.networkLabel.toUpperCase(), 18))}</text>

    <!-- Snapshot Title -->
    ${titleSvg}
    <text x="64" y="${titleLines.length > 1 ? 336 : 284}" font-family="DejaVu Sans, Arial, sans-serif" font-size="25" fill="#94a3b8">${escXml(itemDesc)}</text>

    <!-- Bottom Summary Bar -->
    <rect x="64" y="456" width="1072" height="114" rx="18" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>

    <text x="96" y="494" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">QUALIFYING WALLETS</text>
    <text x="96" y="534" font-family="DejaVu Sans, Arial, sans-serif" font-size="30" font-weight="700" fill="#34d399">${escXml(input.walletCount.toLocaleString('en-US'))} Wallets</text>

    <line x1="420" y1="478" x2="420" y2="548" stroke="#1e293b" stroke-width="1.5"/>

    <text x="454" y="494" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#64748b">PRIVACY-PRESERVING CHECKER</text>
    <text x="454" y="532" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="600" fill="#f8fafc">Enter your 0x wallet to check eligibility</text>
  </svg>`

  return svgToPng(svg)
}

// ── 4. Main Virvi Brand Card (1200x630 — replaces bare logo og.png) ──────────

export async function renderVirviHomeOgCardPng(): Promise<Buffer> {
  const svg = `<svg width="${OG_CARD_W}" height="${OG_CARD_H}" viewBox="0 0 ${OG_CARD_W} ${OG_CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#050811"/>
        <stop offset="55%" stop-color="#0b1329"/>
        <stop offset="100%" stop-color="#07121f"/>
      </linearGradient>
      <radialGradient id="cyanGlow" cx="22%" cy="22%" r="52%">
        <stop offset="0%" stop-color="#00e5ff" stop-opacity="0.18"/>
        <stop offset="100%" stop-color="#00e5ff" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="indigoGlow" cx="85%" cy="75%" r="48%">
        <stop offset="0%" stop-color="#6366f1" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="bar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#00e5ff"/>
        <stop offset="50%" stop-color="#3b82f6"/>
        <stop offset="100%" stop-color="#8b5cf6"/>
      </linearGradient>
    </defs>

    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#bg)"/>
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#cyanGlow)"/>
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#indigoGlow)"/>
    <rect x="0" y="0" width="${OG_CARD_W}" height="6" fill="url(#bar)"/>

    <!-- Virvi Wordmark -->
    <text x="68" y="168" font-family="DejaVu Sans, Arial, sans-serif" font-size="84" font-weight="700" letter-spacing="-2" fill="#ffffff">virvi<tspan fill="#00e5ff">.</tspan></text>

    <!-- Tagline -->
    <text x="68" y="254" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="700" fill="#f8fafc">Spatial Worlds, Live Venues</text>
    <text x="68" y="306" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="700" fill="#38bdf8">&amp; Cryptographic Identity</text>

    <text x="68" y="362" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" fill="#94a3b8">Manage Decentraland scenes live, run giveaways &amp; NFT allowlists, host events,</text>
    <text x="68" y="394" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" fill="#94a3b8">and verify identities with passkey + post-quantum Virvi Proof.</text>

    <!-- 3 Feature Pills -->
    <rect x="68" y="446" width="336" height="72" rx="14" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <text x="90" y="476" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700" letter-spacing="1" fill="#38bdf8">VIRTUAL WORLDS</text>
    <text x="90" y="502" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="600" fill="#ffffff">Live 3D Scenes, AI &amp; HUD</text>

    <rect x="424" y="446" width="336" height="72" rx="14" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <text x="446" y="476" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700" letter-spacing="1" fill="#34d399">IDENTITY &amp; TRUST</text>
    <text x="446" y="502" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="600" fill="#ffffff">Virvi Proof &amp; Duress Guard</text>

    <rect x="780" y="446" width="352" height="72" rx="14" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
    <text x="802" y="476" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700" letter-spacing="1" fill="#a78bfa">CREATOR TOOLS</text>
    <text x="802" y="502" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="600" fill="#ffffff">NFT Holders, Drops &amp; Venues</text>

    <text x="68" y="578" font-family="DejaVu Sans Mono, monospace" font-size="20" font-weight="600" fill="#00e5ff">virvi.io</text>
    <text x="1132" y="578" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" fill="#64748b">@VirviXR</text>
  </svg>`

  return svgToPng(svg)
}

// ── 5. Delegated AI Agent Statement Card (1200x630 — X / iMessage / Discord) ─

export interface AgentStatementOgInput {
  delegateLabel: string
  issuerHandle: string
  issuerDisplayName?: string | null
  scope: string
  statementPreview: string
}

export async function renderAgentStatementOgCardPng(input: AgentStatementOgInput): Promise<Buffer> {
  const agentName = truncateText(input.delegateLabel || 'AI Agent', 42)
  const handle = truncateText(input.issuerHandle.replace(/^@/, ''), 26)
  const authPillText = `AUTHORIZED BY @${handle.toUpperCase()}`
  const pillW = Math.min(480, Math.max(260, Math.round(authPillText.length * 9.5 + 48)))
  const pillX = 1136 - pillW

  const quoteLines = wrapLines(input.statementPreview || 'Signed statement verifiable on Virvi Proof.', 62, 3)
  const quoteSvg = quoteLines
    .map(
      (line, idx) =>
        `<text x="92" y="${332 + idx * 36}" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" fill="#f1f5f9">${escXml(line)}</text>`,
    )
    .join('')

  const svg = `<svg width="${OG_CARD_W}" height="${OG_CARD_H}" viewBox="0 0 ${OG_CARD_W} ${OG_CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#070815"/>
        <stop offset="55%" stop-color="#13112b"/>
        <stop offset="100%" stop-color="#0b1326"/>
      </linearGradient>
      <radialGradient id="glowA" cx="15%" cy="20%" r="48%">
        <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="glowB" cx="88%" cy="78%" r="48%">
        <stop offset="0%" stop-color="#6366f1" stop-opacity="0.24"/>
        <stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="bar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#f59e0b"/>
        <stop offset="50%" stop-color="#8b5cf6"/>
        <stop offset="100%" stop-color="#3b82f6"/>
      </linearGradient>
    </defs>

    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#bg)"/>
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#glowA)"/>
    <rect width="${OG_CARD_W}" height="${OG_CARD_H}" fill="url(#glowB)"/>
    <rect x="0" y="0" width="${OG_CARD_W}" height="6" fill="url(#bar)"/>

    <!-- Left Badge: AI AGENT -->
    <rect x="64" y="48" width="290" height="44" rx="22" fill="#2e1a05" stroke="#f59e0b" stroke-width="1.5"/>
    <circle cx="90" cy="70" r="6" fill="#fbbf24"/>
    <text x="108" y="76" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="1.1" fill="#fde68a">VIRVI PROOF · AI AGENT</text>

    <!-- Right Badge: Authorized By -->
    <rect x="${pillX}" y="48" width="${pillW}" height="44" rx="22" fill="#1e1b4b" stroke="#6366f1" stroke-width="1.5"/>
    <text x="${pillX + Math.round(pillW / 2)}" y="76" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="0.9" fill="#c7d2fe">${escXml(authPillText)}</text>

    <!-- Agent Name -->
    <text x="64" y="172" font-family="DejaVu Sans, Arial, sans-serif" font-size="52" font-weight="700" fill="#ffffff">${escXml(agentName)}</text>
    <text x="64" y="212" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" fill="#cbd5e1">Cryptographically signed delegated AI agent statement · Not a human passkey proof</text>

    <!-- Statement Quote Card -->
    <rect x="64" y="252" width="1072" height="224" rx="18" fill="#0f172a" fill-opacity="0.9" stroke="#334155" stroke-width="1.5"/>
    <text x="92" y="288" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700" letter-spacing="1.2" fill="#fbbf24">SIGNED STATEMENT</text>
    ${quoteSvg}

    <!-- Footer -->
    <text x="64" y="544" font-family="DejaVu Sans Mono, monospace" font-size="19" font-weight="600" fill="#a78bfa">virvi.io/proof/verify</text>
    <text x="1136" y="544" text-anchor="end" font-family="DejaVu Sans Mono, monospace" font-size="17" fill="#94a3b8">Scope: ${escXml(truncateText(input.scope, 32))}</text>
  </svg>`

  return svgToPng(svg)
}
