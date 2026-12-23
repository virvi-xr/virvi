/**
 * Virvi Proof Duress Proof / Silent Alarm engine.
 *
 * Security & operational stealth guarantees:
 * 1. Duress configuration and events are strictly private server-side records — NEVER included
 *    in PublicKeyManifestV1, VirviProofArtifact, or unauthenticated responses.
 * 2. A duress proof is signed with a real credential in the identity's manifest and verifies as
 *    100% cryptographically VALID offline and on public verify pages, so an attacker watching
 *    the sender or checking the link sees nothing unusual.
 * 3. On `/proof/v/:code` and `/proof/challenge/:code`, the silent alert banner is returned ONLY
 *    to authenticated trusted recipients (configured emergency contacts or active Guardians) and
 *    NEVER to unauthenticated callers or the identity owner's own session.
 * 4. Out-of-band alerts (email + optional Discord/HTTPS webhook) dispatch asynchronously so
 *    signing responses and timing remain indistinguishable.
 * 5. A duress passkey can never disarm duress, edit duress settings, or perform destructive
 *    identity actions; while active with `softLockOnTrigger`, destructive mutations are paused
 *    until disarmed with a primary (non-duress) passkey.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { fetch as undiciFetch } from 'undici'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import {
  identities,
  identityCredentials,
  identityDuressConfigs,
  identityDuressEvents,
  identityGuardianSets,
  users,
} from '../db/schema.js'
import { guardedAgent } from '../net/public-agent.js'
import { sendEmail } from '../services/email.js'
import { ProofError } from './service.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const MAX_EMERGENCY_CONTACTS = 5
const MIN_PHRASE_LEN = 3
const MAX_PHRASE_LEN = 120
const MAX_INSTRUCTIONS_LEN = 500
const WEBHOOK_TIMEOUT_MS = 10_000

const webhookAgent = guardedAgent()

export interface DuressEmergencyContact {
  email: string
  label?: string
}

export interface DuressLocationData {
  ipCity?: string | null
  ipRegion?: string | null
  ipCountry?: string | null
  ipLat?: number | null
  ipLon?: number | null
  gpsLat?: number | null
  gpsLon?: number | null
  gpsAccuracyM?: number | null
  capturedAt?: string | null
}

export interface ClientGeoInput {
  lat?: unknown
  lon?: unknown
  accuracyM?: unknown
}

export interface DuressConfigDto {
  enabled: boolean
  duressCredentialId: string | null
  hasSecretPhrase: boolean
  emergencyContacts: DuressEmergencyContact[]
  notifyGuardians: boolean
  hasWebhook: boolean
  webhookUrlMasked: string | null
  customInstructions: string | null
  includeLocation: boolean
  softLockOnTrigger: boolean
  activeEventCount: number
  lastTriggeredAt: string | null
  updatedAt: string | null
}

export interface DuressRecipientAlertDto {
  eventId: string
  status: 'active' | 'resolved'
  handle: string
  displayName: string
  triggeredAt: string
  resolvedAt: string | null
  customInstructions: string | null
  locationSummary: string | null
  mapsUrl: string | null
  proofSummary: {
    mode?: string
    purpose?: string
    recipient?: string
    platform?: string
    description?: string
  }
}

export interface DuressDispatchDeps {
  sendEmailFn?: typeof sendEmail
  fetchFn?: typeof undiciFetch
}

// ── Encryption helpers for secret safe-word phrase ───────────────────────────

function derivePhraseKey(secret?: string): Buffer {
  const base = secret ?? config.jwtSecret
  return createHash('sha256').update(`virvi-proof-duress-phrase-v1:${base}`).digest()
}

export function encryptDuressPhrase(plain: string, secret?: string): string {
  const key = derivePhraseKey(secret)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ct.toString('base64url')}`
}

export function decryptDuressPhrase(encoded: string | null | undefined, secret?: string): string | null {
  if (!encoded || typeof encoded !== 'string') return null
  const parts = encoded.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') return null
  try {
    const key = derivePhraseKey(secret)
    const iv = Buffer.from(parts[1], 'base64url')
    const tag = Buffer.from(parts[2], 'base64url')
    const ct = Buffer.from(parts[3], 'base64url')
    if (iv.length !== 12 || tag.length !== 16) return null
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
    return plain || null
  } catch {
    return null
  }
}

function normalizePhraseText(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase()
}

export function matchesDuressPhrase(
  secretPhrase: string | null | undefined,
  candidateTexts: ReadonlyArray<string | null | undefined>,
): boolean {
  if (!secretPhrase) return false
  const needle = normalizePhraseText(secretPhrase)
  if (needle.length < MIN_PHRASE_LEN) return false
  for (const raw of candidateTexts) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    if (normalizePhraseText(raw).includes(needle)) return true
  }
  return false
}

// ── Validation & sanitization helpers ────────────────────────────────────────

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const cleanSingleLine = (raw: unknown, maxLen: number): string | null => {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
  return cleaned || null
}

const cleanMultiline = (raw: unknown, maxLen: number): string | null => {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maxLen)
  return cleaned || null
}

export function validateDuressWebhookUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw !== 'string') {
    throw new ProofError(400, 'invalid_webhook_url', 'Webhook URL must be a valid HTTPS URL.')
  }
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > 512 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new ProofError(400, 'invalid_webhook_url', 'Webhook URL contains invalid characters.')
  }
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    throw new ProofError(400, 'invalid_webhook_url', 'Webhook URL must be a valid HTTPS URL.')
  }
  if (u.protocol !== 'https:' || u.username || u.password) {
    throw new ProofError(400, 'invalid_webhook_url', 'Webhook URL must use HTTPS without embedded credentials.')
  }
  const host = u.hostname.toLowerCase()
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new ProofError(400, 'invalid_webhook_url', 'Webhook URL cannot target localhost or private network addresses.')
  }
  return u.toString()
}

export function maskWebhookUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const u = new URL(raw)
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts.length <= 1) return `${u.origin}/…`
    return `${u.origin}/${parts[0]}/…/${parts[parts.length - 1].slice(-4)}`
  } catch {
    return 'https://…'
  }
}

export function normalizeEmergencyContacts(raw: unknown): DuressEmergencyContact[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new ProofError(400, 'invalid_contacts', 'Emergency contacts must be a list.')
  }
  if (raw.length > MAX_EMERGENCY_CONTACTS) {
    throw new ProofError(400, 'too_many_contacts', `You can configure up to ${MAX_EMERGENCY_CONTACTS} emergency contacts.`)
  }
  const seen = new Set<string>()
  const out: DuressEmergencyContact[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const emailRaw = typeof rec.email === 'string' ? rec.email.trim().toLowerCase() : ''
    if (!emailRaw) continue
    if (emailRaw.length > 254 || !EMAIL_RE.test(emailRaw)) {
      throw new ProofError(400, 'invalid_contact_email', `Invalid emergency contact email: ${emailRaw.slice(0, 60)}`)
    }
    if (seen.has(emailRaw)) continue
    seen.add(emailRaw)
    const label = cleanSingleLine(rec.label, 60)
    out.push(label ? { email: emailRaw, label } : { email: emailRaw })
  }
  return out
}

// ── Silent location extraction (zero browser prompt) ─────────────────────────

function parseFiniteCoord(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(n) || n < min || n > max) return null
  return Math.round(n * 100_000) / 100_000
}

function headerStr(headers: Record<string, string | string[] | undefined> | undefined, name: string): string | null {
  if (!headers) return null
  const v = headers[name] ?? headers[name.toLowerCase()]
  const raw = Array.isArray(v) ? v[0] : v
  if (typeof raw !== 'string') return null
  try {
    return cleanSingleLine(decodeURIComponent(raw), 80)
  } catch {
    return cleanSingleLine(raw, 80)
  }
}

export function extractSilentLocation(params: {
  headers?: Record<string, string | string[] | undefined>
  clientGeo?: ClientGeoInput | null
  now?: Date
}): DuressLocationData | null {
  const h = params.headers
  const ipCity = headerStr(h, 'cf-ipcity') ?? headerStr(h, 'x-vercel-ip-city')
  const ipRegion = headerStr(h, 'cf-region') ?? headerStr(h, 'x-vercel-ip-country-region')
  const ipCountry = headerStr(h, 'cf-ipcountry') ?? headerStr(h, 'x-vercel-ip-country')
  const ipLat = parseFiniteCoord(headerStr(h, 'cf-iplatitude') ?? headerStr(h, 'x-vercel-ip-latitude'), -90, 90)
  const ipLon = parseFiniteCoord(headerStr(h, 'cf-iplongitude') ?? headerStr(h, 'x-vercel-ip-longitude'), -180, 180)

  const gpsLat = parseFiniteCoord(params.clientGeo?.lat, -90, 90)
  const gpsLon = parseFiniteCoord(params.clientGeo?.lon, -180, 180)
  const accRaw = parseFiniteCoord(params.clientGeo?.accuracyM, 0, 50_000)
  const gpsAccuracyM = accRaw !== null ? Math.round(accRaw) : null

  const hasIp = Boolean(ipCity || ipRegion || ipCountry || (ipLat !== null && ipLon !== null))
  const hasGps = gpsLat !== null && gpsLon !== null
  if (!hasIp && !hasGps) return null

  return {
    ...(ipCity ? { ipCity } : {}),
    ...(ipRegion ? { ipRegion } : {}),
    ...(ipCountry ? { ipCountry } : {}),
    ...(ipLat !== null ? { ipLat } : {}),
    ...(ipLon !== null ? { ipLon } : {}),
    ...(hasGps ? { gpsLat, gpsLon, ...(gpsAccuracyM !== null ? { gpsAccuracyM } : {}) } : {}),
    capturedAt: (params.now ?? new Date()).toISOString(),
  }
}

export function formatLocationForAlert(loc: DuressLocationData | null | undefined): {
  summary: string | null
  mapsUrl: string | null
} {
  if (!loc) return { summary: null, mapsUrl: null }
  const parts: string[] = []
  if (loc.gpsLat !== undefined && loc.gpsLat !== null && loc.gpsLon !== undefined && loc.gpsLon !== null) {
    const acc = loc.gpsAccuracyM ? ` (±${loc.gpsAccuracyM}m)` : ''
    parts.push(`GPS: ${loc.gpsLat}, ${loc.gpsLon}${acc}`)
  }
  const place = [loc.ipCity, loc.ipRegion, loc.ipCountry].filter(Boolean).join(', ')
  if (place) parts.push(`Approx. IP area: ${place}`)

  const lat = loc.gpsLat ?? loc.ipLat ?? null
  const lon = loc.gpsLon ?? loc.ipLon ?? null
  const mapsUrl =
    lat !== null && lon !== null
      ? `https://www.openstreetmap.org/?mlat=${encodeURIComponent(String(lat))}&mlon=${encodeURIComponent(String(lon))}#map=15/${encodeURIComponent(String(lat))}/${encodeURIComponent(String(lon))}`
      : null

  return {
    summary: parts.length > 0 ? parts.join(' · ') : null,
    mapsUrl,
  }
}

// ── Alert payload builders (Email + Discord/Custom Webhook) ──────────────────

export function buildDuressAlertEmail(opts: {
  isTest: boolean
  handle: string
  displayName: string
  triggeredAt: string
  customInstructions: string | null
  location: DuressLocationData | null
  proofSummary?: { mode?: string; purpose?: string; recipient?: string; platform?: string; description?: string }
  verifyUrl?: string | null
}): { subject: string; html: string } {
  const { summary: locSummary, mapsUrl } = formatLocationForAlert(opts.location)
  const prefix = opts.isTest ? '[TEST DRILL — NO EMERGENCY] ' : '[SILENT DURESS ALERT] '
  const subject = `${prefix}@${opts.handle} triggered a Virvi Proof silent alarm`

  const bannerBg = opts.isTest ? '#1e3a8a' : '#7f1d1d'
  const bannerTitle = opts.isTest
    ? 'TEST DRILL — No Emergency'
    : 'SILENT DURESS ALERT — Do NOT reply mentioning this message'
  const bannerSub = opts.isTest
    ? 'This is a test drill sent from Virvi Proof Duress Settings to confirm your alert channel works.'
    : 'The person who sent this proof may be coerced or watched. Keep any reply normal and follow their instructions below.'

  const rows: string[] = [
    `<li><strong>Identity:</strong> ${escapeHtml(opts.displayName)} (@${escapeHtml(opts.handle)})</li>`,
    `<li><strong>Time (UTC):</strong> ${escapeHtml(opts.triggeredAt)}</li>`,
  ]
  if (opts.proofSummary?.purpose) {
    rows.push(`<li><strong>Proof purpose:</strong> ${escapeHtml(opts.proofSummary.purpose)}</li>`)
  }
  if (opts.proofSummary?.recipient) {
    rows.push(`<li><strong>Named recipient:</strong> ${escapeHtml(opts.proofSummary.recipient)}</li>`)
  }
  if (opts.proofSummary?.description) {
    rows.push(`<li><strong>Statement / context:</strong> ${escapeHtml(opts.proofSummary.description)}</li>`)
  }
  if (locSummary) {
    const mapLink = mapsUrl
      ? ` (<a href="${escapeHtml(mapsUrl)}" style="color:#60a5fa">Open map</a>)`
      : ''
    rows.push(`<li><strong>Location:</strong> ${escapeHtml(locSummary)}${mapLink}</li>`)
  }

  const instructionsBlock = opts.customInstructions
    ? `<div style="margin:16px 0;padding:14px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d">
         <strong>Instructions from ${escapeHtml(opts.displayName)}:</strong>
         <p style="margin:6px 0 0;white-space:pre-wrap">${escapeHtml(opts.customInstructions)}</p>
       </div>`
    : ''

  const verifyBlock = opts.verifyUrl
    ? `<p style="margin-top:16px"><a href="${escapeHtml(opts.verifyUrl)}" style="background:#2563eb;color:#ffffff;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block">Inspect signed proof</a></p>`
    : ''

  const html = `<!doctype html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#111827">
  <div style="background:${bannerBg};color:#ffffff;padding:16px 20px;border-radius:10px">
    <h2 style="margin:0;font-size:18px">${escapeHtml(bannerTitle)}</h2>
    <p style="margin:6px 0 0;font-size:13px;opacity:0.95">${escapeHtml(bannerSub)}</p>
  </div>
  ${instructionsBlock}
  <ul style="line-height:1.6;padding-left:20px;margin:16px 0">${rows.join('')}</ul>
  ${verifyBlock}
  <p style="margin-top:24px;color:#6b7280;font-size:12px">
    Sent privately by Virvi Proof Duress Protection. You are receiving this because @${escapeHtml(opts.handle)} listed you as an emergency contact or active Guardian.
  </p>
</body></html>`

  return { subject, html }
}

export function buildDuressAllClearEmail(opts: {
  handle: string
  displayName: string
  resolvedAt: string
}): { subject: string; html: string } {
  const subject = `[ALL CLEAR] @${opts.handle} disarmed their Virvi Proof duress alert`
  const html = `<!doctype html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#111827">
  <div style="background:#065f46;color:#ffffff;padding:16px 20px;border-radius:10px">
    <h2 style="margin:0;font-size:18px">All Clear — Duress Alert Disarmed</h2>
    <p style="margin:6px 0 0;font-size:13px;opacity:0.95">${escapeHtml(opts.displayName)} (@${escapeHtml(opts.handle)}) verified with a primary non-duress passkey and marked the alert resolved at ${escapeHtml(opts.resolvedAt)}.</p>
  </div>
  <p style="margin-top:16px;color:#374151;font-size:14px">
    If you have any doubt, confirm directly via a trusted out-of-band channel.
  </p>
</body></html>`
  return { subject, html }
}

export function buildDuressWebhookPayload(
  webhookUrl: string,
  opts: {
    kind: 'alert' | 'test' | 'all_clear'
    handle: string
    displayName: string
    timestamp: string
    customInstructions?: string | null
    location?: DuressLocationData | null
    proofSummary?: { mode?: string; purpose?: string; recipient?: string; platform?: string; description?: string }
    verifyUrl?: string | null
  },
): Record<string, unknown> {
  const isDiscord = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(webhookUrl)
  const { summary: locSummary, mapsUrl } = formatLocationForAlert(opts.location)

  if (!isDiscord) {
    return {
      event:
        opts.kind === 'test'
          ? 'virvi.proof.duress.test'
          : opts.kind === 'all_clear'
            ? 'virvi.proof.duress.resolved'
            : 'virvi.proof.duress.triggered',
      identity: { handle: opts.handle, displayName: opts.displayName },
      timestamp: opts.timestamp,
      ...(opts.customInstructions ? { customInstructions: opts.customInstructions } : {}),
      ...(locSummary ? { location: { summary: locSummary, mapsUrl, raw: opts.location } } : {}),
      ...(opts.proofSummary ? { proofSummary: opts.proofSummary } : {}),
      ...(opts.verifyUrl ? { verifyUrl: opts.verifyUrl } : {}),
    }
  }

  if (opts.kind === 'all_clear') {
    return {
      content: `✅ **ALL CLEAR** — **${opts.displayName}** (@${opts.handle}) disarmed their Virvi Proof duress alert with a primary passkey.`,
      embeds: [
        {
          title: 'Virvi Proof — All Clear',
          color: 0x10b981,
          timestamp: opts.timestamp,
          description: `Disarmed by @${opts.handle} using a primary (non-duress) passkey.`,
        },
      ],
    }
  }

  const fields: Array<{ name: string; value: string; inline?: boolean }> = [
    { name: 'Identity', value: `${opts.displayName} (@${opts.handle})`, inline: true },
    { name: 'Time (UTC)', value: opts.timestamp, inline: true },
  ]
  if (opts.customInstructions) {
    fields.push({ name: 'Instructions', value: opts.customInstructions.slice(0, 1000) })
  }
  if (opts.proofSummary?.description || opts.proofSummary?.purpose) {
    fields.push({
      name: 'Proof context',
      value: [opts.proofSummary.purpose, opts.proofSummary.description].filter(Boolean).join(' — ').slice(0, 1000),
    })
  }
  if (locSummary) {
    fields.push({
      name: 'Location',
      value: mapsUrl ? `${locSummary}\n[Open map](${mapsUrl})` : locSummary,
    })
  }
  if (opts.verifyUrl) {
    fields.push({ name: 'Proof link', value: opts.verifyUrl })
  }

  return {
    content:
      opts.kind === 'test'
        ? `🔵 **[TEST DRILL — NO EMERGENCY]** Virvi Proof duress webhook test for **@${opts.handle}**.`
        : `🚨 **SILENT DURESS ALERT** — **${opts.displayName}** (@${opts.handle}) triggered a duress proof. **Do NOT mention this alert to them — they may be watched.**`,
    embeds: [
      {
        title: opts.kind === 'test' ? 'TEST DRILL — Virvi Proof Duress Alert' : 'SILENT DURESS ALERT',
        color: opts.kind === 'test' ? 0x3b82f6 : 0xdc2626,
        timestamp: opts.timestamp,
        fields,
      },
    ],
  }
}

// ── Guardian email & user resolution helpers ─────────────────────────────────

async function resolveActiveGuardianRecipients(identityId: string): Promise<Array<{ userId: string; email: string }>> {
  const [activeSet] = await db
    .select({ commitmentArtifact: identityGuardianSets.commitmentArtifact })
    .from(identityGuardianSets)
    .where(and(eq(identityGuardianSets.identityId, identityId), eq(identityGuardianSets.status, 'active')))
    .orderBy(desc(identityGuardianSets.policyVersion))
    .limit(1)

  const artifact = activeSet?.commitmentArtifact as { guardians?: Array<{ identityUrn?: string }> } | undefined
  const urns = Array.isArray(artifact?.guardians)
    ? artifact.guardians
        .map((g) => (typeof g?.identityUrn === 'string' ? g.identityUrn.trim() : ''))
        .filter(Boolean)
    : []
  if (urns.length === 0) return []

  const rows = await db
    .select({ ownerUserId: identities.ownerUserId, email: users.email })
    .from(identities)
    .innerJoin(users, eq(identities.ownerUserId, users.id))
    .where(inArray(identities.urn, urns))

  const seen = new Set<string>()
  const out: Array<{ userId: string; email: string }> = []
  for (const r of rows) {
    if (!r.ownerUserId || seen.has(r.ownerUserId)) continue
    seen.add(r.ownerUserId)
    if (r.email) out.push({ userId: r.ownerUserId, email: r.email.toLowerCase() })
  }
  return out
}

async function dispatchWebhook(
  webhookUrl: string,
  payload: Record<string, unknown>,
  fetchFn: typeof undiciFetch = undiciFetch,
): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS)
  try {
    const res = await fetchFn(webhookUrl, {
      method: 'POST',
      redirect: 'manual',
      dispatcher: webhookAgent,
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Virvi-Proof-Duress/1.0 (+https://virvi.io/proof)',
      },
      body: JSON.stringify(payload),
    })
    await res.body?.cancel().catch(() => {})
    return res.status >= 200 && res.status < 300
  } catch (err) {
    console.error('[proof-duress] webhook dispatch failed:', err instanceof Error ? err.message : err)
    return false
  } finally {
    clearTimeout(timer)
  }
}

async function dispatchAlertsForEvent(params: {
  isTest: boolean
  eventId?: string
  identity: { id: string; handle: string; displayName: string; ownerUserId: string }
  cfg: typeof identityDuressConfigs.$inferSelect
  location: DuressLocationData | null
  proofSummary?: { mode?: string; purpose?: string; recipient?: string; platform?: string; description?: string }
  verifyUrl?: string | null
  triggeredAt: Date
  deps?: DuressDispatchDeps
}): Promise<{ emailsSent: number; webhookSent: boolean; guardiansNotified: number }> {
  const sendMail = params.deps?.sendEmailFn ?? sendEmail
  const fetchFn = params.deps?.fetchFn ?? undiciFetch

  const recipientEmails = new Set<string>()
  for (const c of params.cfg.emergencyContacts ?? []) {
    if (c?.email) recipientEmails.add(c.email.toLowerCase())
  }

  let guardiansNotified = 0
  if (params.cfg.notifyGuardians) {
    const guardians = await resolveActiveGuardianRecipients(params.identity.id)
    for (const g of guardians) {
      if (g.userId === params.identity.ownerUserId) continue
      if (g.email && !recipientEmails.has(g.email)) {
        recipientEmails.add(g.email)
        guardiansNotified++
      }
    }
  }

  const { subject, html } = buildDuressAlertEmail({
    isTest: params.isTest,
    handle: params.identity.handle,
    displayName: params.identity.displayName,
    triggeredAt: params.triggeredAt.toISOString(),
    customInstructions: params.cfg.customInstructions ?? null,
    location: params.cfg.includeLocation ? params.location : null,
    proofSummary: params.proofSummary,
    verifyUrl: params.verifyUrl,
  })

  let emailsSent = 0
  for (const to of recipientEmails) {
    try {
      const ok = await sendMail(to, subject, html)
      if (ok) emailsSent++
    } catch (err) {
      console.error('[proof-duress] email dispatch failed:', err instanceof Error ? err.message : err)
    }
  }

  let webhookSent = false
  if (params.cfg.webhookUrl) {
    const payload = buildDuressWebhookPayload(params.cfg.webhookUrl, {
      kind: params.isTest ? 'test' : 'alert',
      handle: params.identity.handle,
      displayName: params.identity.displayName,
      timestamp: params.triggeredAt.toISOString(),
      customInstructions: params.cfg.customInstructions ?? null,
      location: params.cfg.includeLocation ? params.location : null,
      proofSummary: params.proofSummary,
      verifyUrl: params.verifyUrl,
    })
    webhookSent = await dispatchWebhook(params.cfg.webhookUrl, payload, fetchFn)
  }

  if (params.eventId) {
    await db
      .update(identityDuressEvents)
      .set({ alertsSent: { emailsSent, webhookSent, guardiansNotified } })
      .where(eq(identityDuressEvents.id, params.eventId))
      .catch(() => {})
  }

  return { emailsSent, webhookSent, guardiansNotified }
}

// ── Public Service API ───────────────────────────────────────────────────────

async function requireOwnedIdentity(userId: string, identityId: string) {
  if (!UUID_RE.test(identityId)) {
    throw new ProofError(404, 'identity_not_found', 'Identity not found')
  }
  const [identity] = await db
    .select()
    .from(identities)
    .where(and(eq(identities.id, identityId), eq(identities.ownerUserId, userId)))
    .limit(1)
  if (!identity) {
    throw new ProofError(404, 'identity_not_found', 'Identity not found')
  }
  return identity
}

export async function getDuressConfigForOwner(userId: string, identityId: string): Promise<DuressConfigDto> {
  const identity = await requireOwnedIdentity(userId, identityId)
  const [cfg] = await db
    .select()
    .from(identityDuressConfigs)
    .where(eq(identityDuressConfigs.identityId, identity.id))
    .limit(1)

  const activeEvents = await db
    .select({ id: identityDuressEvents.id, triggeredAt: identityDuressEvents.triggeredAt })
    .from(identityDuressEvents)
    .where(and(eq(identityDuressEvents.identityId, identity.id), eq(identityDuressEvents.status, 'active')))
    .orderBy(desc(identityDuressEvents.triggeredAt))

  if (!cfg) {
    return {
      enabled: false,
      duressCredentialId: null,
      hasSecretPhrase: false,
      emergencyContacts: [],
      notifyGuardians: true,
      hasWebhook: false,
      webhookUrlMasked: null,
      customInstructions: null,
      includeLocation: true,
      softLockOnTrigger: true,
      activeEventCount: activeEvents.length,
      lastTriggeredAt: activeEvents[0]?.triggeredAt?.toISOString() ?? null,
      updatedAt: null,
    }
  }

  return {
    enabled: cfg.enabled,
    duressCredentialId: cfg.duressCredentialId,
    hasSecretPhrase: Boolean(cfg.secretPhraseEnc),
    emergencyContacts: Array.isArray(cfg.emergencyContacts) ? cfg.emergencyContacts : [],
    notifyGuardians: cfg.notifyGuardians,
    hasWebhook: Boolean(cfg.webhookUrl),
    webhookUrlMasked: maskWebhookUrl(cfg.webhookUrl),
    customInstructions: cfg.customInstructions,
    includeLocation: cfg.includeLocation,
    softLockOnTrigger: cfg.softLockOnTrigger,
    activeEventCount: activeEvents.length,
    lastTriggeredAt: activeEvents[0]?.triggeredAt?.toISOString() ?? null,
    updatedAt: cfg.updatedAt.toISOString(),
  }
}

export interface UpsertDuressConfigInput {
  enabled?: unknown
  duressCredentialId?: unknown
  /** Pass a non-empty string to set/replace, `""` or `null` to clear, `undefined` to keep existing. */
  secretPhrase?: unknown
  emergencyContacts?: unknown
  notifyGuardians?: unknown
  /** Pass an HTTPS URL to set/replace, `""` or `null` to clear, `undefined` to keep existing. */
  webhookUrl?: unknown
  customInstructions?: unknown
  includeLocation?: unknown
  softLockOnTrigger?: unknown
}

export async function upsertDuressConfig(params: {
  userId: string
  identityId: string
  input: UpsertDuressConfigInput
}): Promise<DuressConfigDto> {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  const [existing] = await db
    .select()
    .from(identityDuressConfigs)
    .where(eq(identityDuressConfigs.identityId, identity.id))
    .limit(1)

  const enabled = typeof params.input.enabled === 'boolean' ? params.input.enabled : existing?.enabled ?? false

  // Validate duressCredentialId if provided
  let duressCredentialId: string | null = existing?.duressCredentialId ?? null
  if (params.input.duressCredentialId !== undefined) {
    if (params.input.duressCredentialId === null || params.input.duressCredentialId === '') {
      duressCredentialId = null
    } else if (typeof params.input.duressCredentialId === 'string' && UUID_RE.test(params.input.duressCredentialId)) {
      const activeWebAuthn = await db
        .select({ id: identityCredentials.id })
        .from(identityCredentials)
        .where(
          and(
            eq(identityCredentials.identityId, identity.id),
            eq(identityCredentials.status, 'active'),
            eq(identityCredentials.kind, 'webauthn'),
          ),
        )
      const exists = activeWebAuthn.some((c) => c.id === params.input.duressCredentialId)
      if (!exists) {
        throw new ProofError(400, 'invalid_duress_credential', 'Selected duress passkey must be an active passkey on this identity.')
      }
      if (activeWebAuthn.length < 2) {
        throw new ProofError(
          400,
          'primary_passkey_required',
          'Enroll at least 2 active passkeys before designating one as a Duress Passkey so you always have a primary key to disarm.',
        )
      }
      duressCredentialId = params.input.duressCredentialId
    } else {
      throw new ProofError(400, 'invalid_duress_credential', 'Invalid duress credential ID.')
    }
  }

  // Secret phrase update
  let secretPhraseEnc: string | null = existing?.secretPhraseEnc ?? null
  if (params.input.secretPhrase !== undefined) {
    if (params.input.secretPhrase === null || params.input.secretPhrase === '') {
      secretPhraseEnc = null
    } else if (typeof params.input.secretPhrase === 'string') {
      const trimmed = params.input.secretPhrase.trim()
      if (trimmed.length < MIN_PHRASE_LEN || trimmed.length > MAX_PHRASE_LEN) {
        throw new ProofError(
          400,
          'invalid_duress_phrase',
          `Secret duress phrase must be between ${MIN_PHRASE_LEN} and ${MAX_PHRASE_LEN} characters.`,
        )
      }
      secretPhraseEnc = encryptDuressPhrase(trimmed)
    } else {
      throw new ProofError(400, 'invalid_duress_phrase', 'Invalid secret duress phrase.')
    }
  }

  const emergencyContacts =
    params.input.emergencyContacts !== undefined
      ? normalizeEmergencyContacts(params.input.emergencyContacts)
      : existing?.emergencyContacts ?? []

  const notifyGuardians =
    typeof params.input.notifyGuardians === 'boolean'
      ? params.input.notifyGuardians
      : existing?.notifyGuardians ?? true

  let webhookUrl: string | null = existing?.webhookUrl ?? null
  if (params.input.webhookUrl !== undefined) {
    webhookUrl = validateDuressWebhookUrl(params.input.webhookUrl)
  }

  const customInstructions =
    params.input.customInstructions !== undefined
      ? cleanMultiline(params.input.customInstructions, MAX_INSTRUCTIONS_LEN)
      : existing?.customInstructions ?? null

  const includeLocation =
    typeof params.input.includeLocation === 'boolean'
      ? params.input.includeLocation
      : existing?.includeLocation ?? true

  const softLockOnTrigger =
    typeof params.input.softLockOnTrigger === 'boolean'
      ? params.input.softLockOnTrigger
      : existing?.softLockOnTrigger ?? true

  if (enabled && !duressCredentialId && !secretPhraseEnc) {
    throw new ProofError(
      400,
      'duress_trigger_required',
      'Choose a Duress Passkey or set a secret safe-word phrase before enabling Duress Protection.',
    )
  }

  const now = new Date()
  await db
    .insert(identityDuressConfigs)
    .values({
      identityId: identity.id,
      enabled,
      duressCredentialId,
      secretPhraseEnc,
      emergencyContacts,
      notifyGuardians,
      webhookUrl,
      customInstructions,
      includeLocation,
      softLockOnTrigger,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: identityDuressConfigs.identityId,
      set: {
        enabled,
        duressCredentialId,
        secretPhraseEnc,
        emergencyContacts,
        notifyGuardians,
        webhookUrl,
        customInstructions,
        includeLocation,
        softLockOnTrigger,
        updatedAt: now,
      },
    })

  return getDuressConfigForOwner(params.userId, identity.id)
}

/**
 * Evaluates whether a newly completed Quick Proof or Live Challenge triggered duress.
 * ALWAYS fire-and-forget safe — never throws into the signing flow and never modifies
 * the proof artifact or response returned to the sender.
 */
export async function evaluateAndRecordDuressTrigger(params: {
  identityId: string
  credentialId: string | null
  proofId: string
  proofShortCode: string | null
  challengeCode: string | null
  mode: 'quick' | 'live'
  purpose?: string
  recipient?: string
  platform?: string
  description?: string
  headers?: Record<string, string | string[] | undefined>
  clientGeo?: ClientGeoInput | null
  deps?: DuressDispatchDeps
}): Promise<{ triggered: boolean; eventId?: string }> {
  try {
    const [cfg] = await db
      .select()
      .from(identityDuressConfigs)
      .where(eq(identityDuressConfigs.identityId, params.identityId))
      .limit(1)

    if (!cfg || !cfg.enabled) return { triggered: false }

    const passkeyMatch = Boolean(
      cfg.duressCredentialId && params.credentialId && cfg.duressCredentialId === params.credentialId,
    )
    const decryptedPhrase = cfg.secretPhraseEnc ? decryptDuressPhrase(cfg.secretPhraseEnc) : null
    const phraseMatch = matchesDuressPhrase(decryptedPhrase, [
      params.description,
      params.purpose,
      params.recipient,
      params.platform,
    ])

    if (!passkeyMatch && !phraseMatch) return { triggered: false }

    const triggerType: 'duress_passkey' | 'secret_phrase' | 'both' =
      passkeyMatch && phraseMatch ? 'both' : passkeyMatch ? 'duress_passkey' : 'secret_phrase'

    const now = new Date()
    const locationData = cfg.includeLocation
      ? extractSilentLocation({ headers: params.headers, clientGeo: params.clientGeo, now })
      : null

    const proofSummary = {
      mode: params.mode,
      ...(params.purpose ? { purpose: params.purpose } : {}),
      ...(params.recipient ? { recipient: params.recipient } : {}),
      ...(params.platform ? { platform: params.platform } : {}),
      ...(params.description ? { description: params.description } : {}),
    }

    const [event] = await db
      .insert(identityDuressEvents)
      .values({
        identityId: params.identityId,
        status: 'active',
        triggerType,
        credentialId: params.credentialId,
        proofId: params.proofId,
        proofShortCode: params.proofShortCode,
        challengeCode: params.challengeCode,
        proofSummary,
        locationData,
        triggeredAt: now,
      })
      .returning()

    const [identity] = await db
      .select({
        id: identities.id,
        handle: identities.handle,
        displayName: identities.displayName,
        ownerUserId: identities.ownerUserId,
      })
      .from(identities)
      .where(eq(identities.id, params.identityId))
      .limit(1)

    if (identity && event) {
      const verifyUrl = params.challengeCode
        ? `${config.proof.issuer}/proof/challenge/${encodeURIComponent(params.challengeCode)}`
        : params.proofShortCode
          ? `${config.proof.issuer}/proof/v/${encodeURIComponent(params.proofShortCode)}`
          : null

      // Dispatch asynchronously so signing response timing is unaffected
      void dispatchAlertsForEvent({
        isTest: false,
        eventId: event.id,
        identity,
        cfg,
        location: locationData,
        proofSummary,
        verifyUrl,
        triggeredAt: now,
        deps: params.deps,
      }).catch((err) => {
        console.error('[proof-duress] async dispatch error:', err instanceof Error ? err.message : err)
      })
    }

    return { triggered: true, eventId: event?.id }
  } catch (err) {
    console.error('[proof-duress] trigger evaluation error:', err instanceof Error ? err.message : err)
    return { triggered: false }
  }
}

/**
 * Checks whether the signed-in viewer of `/proof/v/:shortCode` or `/proof/challenge/:challengeCode`
 * is an authorized trusted recipient (emergency contact or active Guardian) for a duress proof.
 *
 * CRITICAL STEALTH RULE:
 * - Unauthenticated callers ALWAYS receive `null`.
 * - The identity owner (`viewerUserId === identity.ownerUserId`) ALWAYS receives `null` so an
 *   attacker watching the victim's screen after forcing them to sign NEVER sees any duress banner.
 */
export async function resolveTrustedRecipientDuressAlert(params: {
  viewerUserId: string | null | undefined
  identityId: string
  proofShortCode?: string | null
  challengeCode?: string | null
}): Promise<DuressRecipientAlertDto | null> {
  if (!params.viewerUserId || !UUID_RE.test(params.viewerUserId)) return null
  if (!params.proofShortCode && !params.challengeCode) return null

  const [identity] = await db
    .select({
      id: identities.id,
      handle: identities.handle,
      displayName: identities.displayName,
      ownerUserId: identities.ownerUserId,
    })
    .from(identities)
    .where(eq(identities.id, params.identityId))
    .limit(1)

  if (!identity || identity.ownerUserId === params.viewerUserId) return null

  const cond = params.challengeCode
    ? and(
        eq(identityDuressEvents.identityId, identity.id),
        eq(identityDuressEvents.challengeCode, params.challengeCode),
      )
    : and(
        eq(identityDuressEvents.identityId, identity.id),
        eq(identityDuressEvents.proofShortCode, params.proofShortCode!),
      )

  const [event] = await db
    .select()
    .from(identityDuressEvents)
    .where(cond)
    .orderBy(desc(identityDuressEvents.triggeredAt))
    .limit(1)

  if (!event) return null

  const [cfg] = await db
    .select()
    .from(identityDuressConfigs)
    .where(eq(identityDuressConfigs.identityId, identity.id))
    .limit(1)

  if (!cfg) return null

  // Authorize viewer: either email matches configured emergency contacts, OR viewer owns an active Guardian identity
  let authorized = false
  const [viewer] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, params.viewerUserId))
    .limit(1)

  const viewerEmail = viewer?.email?.trim().toLowerCase() ?? null
  if (viewerEmail && Array.isArray(cfg.emergencyContacts)) {
    if (cfg.emergencyContacts.some((c) => c.email.toLowerCase() === viewerEmail)) {
      authorized = true
    }
  }

  if (!authorized && cfg.notifyGuardians) {
    const guardians = await resolveActiveGuardianRecipients(identity.id)
    if (guardians.some((g) => g.userId === params.viewerUserId)) {
      authorized = true
    }
  }

  if (!authorized) return null

  const { summary: locationSummary, mapsUrl } = formatLocationForAlert(
    cfg.includeLocation ? event.locationData : null,
  )

  return {
    eventId: event.id,
    status: event.status,
    handle: identity.handle,
    displayName: identity.displayName,
    triggeredAt: event.triggeredAt.toISOString(),
    resolvedAt: event.resolvedAt ? event.resolvedAt.toISOString() : null,
    customInstructions: cfg.customInstructions ?? null,
    locationSummary,
    mapsUrl,
    proofSummary: event.proofSummary ?? {},
  }
}

export async function sendDuressTestDrill(
  userId: string,
  identityId: string,
  headers?: Record<string, string | string[] | undefined>,
  clientGeo?: ClientGeoInput | null,
  deps?: DuressDispatchDeps,
): Promise<{ emailsSent: number; webhookSent: boolean; guardiansNotified: number }> {
  const identity = await requireOwnedIdentity(userId, identityId)
  const [cfg] = await db
    .select()
    .from(identityDuressConfigs)
    .where(eq(identityDuressConfigs.identityId, identity.id))
    .limit(1)

  if (!cfg) {
    throw new ProofError(400, 'duress_not_configured', 'Save your Duress Protection settings before sending a test drill.')
  }
  const hasChannel =
    (cfg.emergencyContacts?.length ?? 0) > 0 || Boolean(cfg.webhookUrl) || cfg.notifyGuardians
  if (!hasChannel) {
    throw new ProofError(400, 'no_alert_channels', 'Add at least one emergency contact, webhook, or Guardian alert option first.')
  }

  const now = new Date()
  const location = cfg.includeLocation ? extractSilentLocation({ headers, clientGeo, now }) : null

  return dispatchAlertsForEvent({
    isTest: true,
    identity: {
      id: identity.id,
      handle: identity.handle,
      displayName: identity.displayName,
      ownerUserId: identity.ownerUserId,
    },
    cfg,
    location,
    proofSummary: { mode: 'quick', purpose: 'test-drill', description: 'Scheduled Duress Protection test drill' },
    verifyUrl: `${config.proof.issuer}/proof/${encodeURIComponent(identity.handle)}`,
    triggeredAt: now,
    deps,
  })
}

export async function disarmDuressEvents(params: {
  userId: string
  identityId: string
  resolvedByCredentialId: string
  sendAllClear: boolean
  deps?: DuressDispatchDeps
}): Promise<{ resolvedCount: number; allClearEmailsSent: number; allClearWebhookSent: boolean }> {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  const now = new Date()

  const resolved = await db
    .update(identityDuressEvents)
    .set({
      status: 'resolved',
      resolvedAt: now,
      resolvedByCredentialId: params.resolvedByCredentialId,
    })
    .where(and(eq(identityDuressEvents.identityId, identity.id), eq(identityDuressEvents.status, 'active')))
    .returning({ id: identityDuressEvents.id })

  let allClearEmailsSent = 0
  let allClearWebhookSent = false

  if (params.sendAllClear && resolved.length > 0) {
    const [cfg] = await db
      .select()
      .from(identityDuressConfigs)
      .where(eq(identityDuressConfigs.identityId, identity.id))
      .limit(1)

    if (cfg) {
      const sendMail = params.deps?.sendEmailFn ?? sendEmail
      const fetchFn = params.deps?.fetchFn ?? undiciFetch
      const recipients = new Set<string>()
      for (const c of cfg.emergencyContacts ?? []) {
        if (c?.email) recipients.add(c.email.toLowerCase())
      }
      if (cfg.notifyGuardians) {
        const guardians = await resolveActiveGuardianRecipients(identity.id)
        for (const g of guardians) {
          if (g.userId !== identity.ownerUserId && g.email) recipients.add(g.email)
        }
      }

      const { subject, html } = buildDuressAllClearEmail({
        handle: identity.handle,
        displayName: identity.displayName,
        resolvedAt: now.toISOString(),
      })

      for (const to of recipients) {
        try {
          if (await sendMail(to, subject, html)) allClearEmailsSent++
        } catch {
          // Best-effort
        }
      }

      if (cfg.webhookUrl) {
        const payload = buildDuressWebhookPayload(cfg.webhookUrl, {
          kind: 'all_clear',
          handle: identity.handle,
          displayName: identity.displayName,
          timestamp: now.toISOString(),
        })
        allClearWebhookSent = await dispatchWebhook(cfg.webhookUrl, payload, fetchFn)
      }
    }
  }

  return {
    resolvedCount: resolved.length,
    allClearEmailsSent,
    allClearWebhookSent,
  }
}

const DURESS_PROTECTED_STEP_UP_ACTIONS = new Set([
  'credential_revoke',
  'policy_update',
  'recovery_method_revoke',
  'recovery_object',
  'duress_update',
  'duress_disarm',
])

const SOFT_LOCK_BLOCKED_ACTIONS = new Set([
  'credential_revoke',
  'policy_update',
  'recovery_method_revoke',
  'duress_update',
])

/**
 * Enforces two invariants on every sensitive Virvi Proof step-up authorization:
 * 1. A designated Duress Passkey can NEVER authorize destructive or duress-management actions.
 * 2. While an active duress incident exists and `softLockOnTrigger` is enabled, destructive
 *    changes are quietly paused with a neutral `security_hold` message until disarmed using
 *    a primary (non-duress) passkey.
 */
export async function assertStepUpAllowedUnderDuress(
  tx: Pick<typeof db, 'select'>,
  params: {
    identityId: string
    stepUpCredentialId: string
    action: string
  },
): Promise<void> {
  if (!DURESS_PROTECTED_STEP_UP_ACTIONS.has(params.action)) return

  const [cfg] = await tx
    .select({
      enabled: identityDuressConfigs.enabled,
      duressCredentialId: identityDuressConfigs.duressCredentialId,
      softLockOnTrigger: identityDuressConfigs.softLockOnTrigger,
    })
    .from(identityDuressConfigs)
    .where(eq(identityDuressConfigs.identityId, params.identityId))
    .limit(1)

  if (!cfg) return

  if (cfg.duressCredentialId && params.stepUpCredentialId === cfg.duressCredentialId) {
    throw new ProofError(
      403,
      'security_hold',
      params.action === 'duress_disarm' || params.action === 'duress_update'
        ? 'Use a primary (non-duress) passkey to manage or disarm Duress Protection.'
        : 'This security setting is temporarily paused for verification. Please use a primary passkey or try again later.',
    )
  }

  if (cfg.softLockOnTrigger && SOFT_LOCK_BLOCKED_ACTIONS.has(params.action)) {
    const [active] = await tx
      .select({ id: identityDuressEvents.id })
      .from(identityDuressEvents)
      .where(and(eq(identityDuressEvents.identityId, params.identityId), eq(identityDuressEvents.status, 'active')))
      .limit(1)

    if (active) {
      throw new ProofError(
        403,
        'security_hold',
        'This security setting is temporarily paused for verification. Please try again later.',
      )
    }
  }
}

export async function isIdentityDuressSoftLocked(identityId: string): Promise<boolean> {
  const [cfg] = await db
    .select({ softLockOnTrigger: identityDuressConfigs.softLockOnTrigger })
    .from(identityDuressConfigs)
    .where(eq(identityDuressConfigs.identityId, identityId))
    .limit(1)
  if (!cfg?.softLockOnTrigger) return false
  const [active] = await db
    .select({ id: identityDuressEvents.id })
    .from(identityDuressEvents)
    .where(and(eq(identityDuressEvents.identityId, identityId), eq(identityDuressEvents.status, 'active')))
    .limit(1)
  return Boolean(active)
}
