import { resolveTxt as nodeResolveTxt } from 'node:dns/promises'
import { getAddress, verifyMessage } from 'ethers'
import { fetch as undiciFetch } from 'undici'
import { guardedAgent } from '../net/public-agent.js'
import { assertPublicHttpUrl, isPrivateHostname } from '../net/public-url.js'

/**
 * External account & domain proof verifiers for Virvi Proof (LIV-271).
 *
 * Supports:
 * - Ethereum wallets via SIWE (EIP-4361) domain-bound nonce signatures (ethers v6)
 * - DNS TXT records at `_virvi-proof.<domain>` (also anchors SHA-384 Genesis Fingerprint)
 * - Website `https://<domain>/.well-known/virvi-proof.json` (SSRF-safe via guardedAgent)
 * - GitHub public Gist owned by claimed username (SSRF-safe)
 * - X / Twitter public status post via oEmbed (SSRF-safe)
 * - Discord via verified OAuth link on the caller's Virvi account (checked in service.ts)
 */

export type BindingKind = 'ethereum' | 'dns' | 'website' | 'github' | 'discord' | 'x'

export interface BindingHttpFetchResult {
  status: number
  text: string
}

export interface BindingExternalIo {
  resolveTxt: (hostname: string) => Promise<string[][]>
  fetchPublicText: (url: string, maxBytes?: number) => Promise<BindingHttpFetchResult>
}

const DEFAULT_MAX_BYTES = 32_768
const FETCH_TIMEOUT_MS = 10_000

const bindingAgent = guardedAgent()

async function defaultFetchPublicText(url: string, maxBytes = DEFAULT_MAX_BYTES): Promise<BindingHttpFetchResult> {
  const parsed = await assertPublicHttpUrl(url)
  if (parsed.protocol !== 'https:') {
    throw new Error('External binding verification requires https://')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await undiciFetch(parsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      dispatcher: bindingAgent,
      signal: controller.signal,
      headers: {
        accept: 'application/json, text/plain, */*',
        'user-agent': 'Virvi-Proof-Verifier/1.0 (+https://virvi.io/proof)',
      },
    })
    const declaredLength = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await res.body?.cancel().catch(() => undefined)
      throw new Error(`External verification response exceeds ${maxBytes} bytes`)
    }
    if (!res.body) {
      return { status: res.status, text: '' }
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error(`External verification response exceeds ${maxBytes} bytes`)
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const buf = Buffer.concat(chunks, total)
    return { status: res.status, text: buf.toString('utf8') }
  } finally {
    clearTimeout(timer)
  }
}

const defaultIo: BindingExternalIo = {
  resolveTxt: (host) => nodeResolveTxt(host),
  fetchPublicText: defaultFetchPublicText,
}

let activeIo: BindingExternalIo = defaultIo

/** Tests: inject deterministic DNS/HTTP verifiers without making external network calls. */
export function setBindingExternalIo(io: Partial<BindingExternalIo> | null): void {
  activeIo = io ? { ...defaultIo, ...io } : defaultIo
}

export function normalizeEthereumAddress(raw: unknown): { externalId: string; displayLabel: string } {
  if (typeof raw !== 'string') throw new Error('Ethereum address must be a string')
  let checksummed: string
  try {
    checksummed = getAddress(raw.trim())
  } catch {
    throw new Error('Invalid Ethereum address')
  }
  return { externalId: checksummed.toLowerCase(), displayLabel: checksummed }
}

const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const BLOCKED_DOMAIN_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.arpa']

export function normalizeDomain(raw: unknown): { externalId: string; displayLabel: string } {
  if (typeof raw !== 'string') throw new Error('Domain must be a string')
  let cleaned = raw.trim().toLowerCase()
  cleaned = cleaned.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.+$/, '')
  if (
    !DOMAIN_RE.test(cleaned) ||
    BLOCKED_DOMAIN_SUFFIXES.some((s) => cleaned.endsWith(s)) ||
    isPrivateHostname(cleaned)
  ) {
    throw new Error('Invalid public domain name')
  }
  return { externalId: cleaned, displayLabel: cleaned }
}

export function normalizeSocialHandle(kind: 'github' | 'discord' | 'x', raw: unknown): { externalId: string; displayLabel: string } {
  if (typeof raw !== 'string') throw new Error(`${kind} handle must be a string`)
  const trimmed = raw.trim().replace(/^@/, '')
  if (kind === 'github') {
    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(trimmed)) {
      throw new Error('Invalid GitHub username')
    }
    return { externalId: trimmed.toLowerCase(), displayLabel: trimmed }
  }
  if (kind === 'x') {
    if (!/^[a-zA-Z0-9_]{1,15}$/.test(trimmed)) {
      throw new Error('Invalid X username')
    }
    return { externalId: trimmed.toLowerCase(), displayLabel: `@${trimmed}` }
  }
  // Discord username or numeric snowflake
  if (!/^[a-zA-Z0-9._-]{2,37}$/.test(trimmed)) {
    throw new Error('Invalid Discord identifier')
  }
  return { externalId: trimmed.toLowerCase(), displayLabel: trimmed }
}

/** Builds a strict EIP-4361 (Sign-In with Ethereum) binding message scoped to RP domain & identity URN. */
export function buildSiweBindingMessage(params: {
  domain: string
  address: string
  uri: string
  identityUrn: string
  shortGenesisFingerprint: string
  nonce: string
  issuedAtIso: string
  expirationTimeIso: string
}): string {
  return [
    `${params.domain} wants you to sign in with your Ethereum account:`,
    params.address,
    '',
    `Bind Ethereum wallet ${params.address} to Virvi Proof identity ${params.identityUrn} (Genesis: ${params.shortGenesisFingerprint}). Wallet signatures cannot authorize Virvi Proof operations on their own.`,
    '',
    `URI: ${params.uri}`,
    'Version: 1',
    'Chain ID: 1',
    `Nonce: ${params.nonce}`,
    `Issued At: ${params.issuedAtIso}`,
    `Expiration Time: ${params.expirationTimeIso}`,
  ].join('\n')
}

export function verifySiweBindingSignature(params: {
  expectedMessage: string
  expectedAddress: string
  submittedMessage?: string
  signature: string
}): { ok: true; recoveredAddress: string } | { ok: false; error: string } {
  if (params.submittedMessage !== undefined && params.submittedMessage !== params.expectedMessage) {
    return { ok: false, error: 'SIWE message does not match the server-issued binding challenge (domain, URN, or nonce mismatch)' }
  }
  if (typeof params.signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(params.signature.trim())) {
    return { ok: false, error: 'Invalid Ethereum signature format (expected 65-byte 0x hex signature)' }
  }
  let recovered: string
  try {
    recovered = getAddress(verifyMessage(params.expectedMessage, params.signature.trim()))
  } catch {
    return { ok: false, error: 'Ethereum signature verification failed' }
  }
  if (recovered.toLowerCase() !== params.expectedAddress.toLowerCase()) {
    return { ok: false, error: 'Recovered Ethereum signer does not match the target wallet address' }
  }
  return { ok: true, recoveredAddress: recovered }
}

export function expectedDnsTxtValue(params: {
  identityUrn: string
  genesisFingerprint: string
  nonce: string
}): string {
  return `virvi-proof=v1;id=${params.identityUrn};fp=${params.genesisFingerprint};nonce=${params.nonce}`
}

export async function verifyDnsTxtBinding(params: {
  domain: string
  identityUrn: string
  genesisFingerprint: string
  nonce: string
}): Promise<{ ok: true; record: string; anchorsGenesisFingerprint: boolean } | { ok: false; error: string }> {
  const host = `_virvi-proof.${params.domain}`
  let records: string[][]
  try {
    records = await activeIo.resolveTxt(host)
  } catch {
    return { ok: false, error: `No DNS TXT record found at ${host}` }
  }

  for (const chunks of records) {
    const joined = chunks.join('').trim()
    if (!joined.startsWith('virvi-proof=v1')) continue
    const pairs = new Map<string, string>()
    for (const part of joined.split(';')) {
      const idx = part.indexOf('=')
      if (idx > 0) pairs.set(part.slice(0, idx).trim().toLowerCase(), part.slice(idx + 1).trim())
    }
    if (pairs.get('id')?.toLowerCase() === params.identityUrn.toLowerCase() && pairs.get('nonce') === params.nonce) {
      const fp = pairs.get('fp')?.toLowerCase()
      const anchorsGenesisFingerprint = fp === params.genesisFingerprint.toLowerCase()
      return { ok: true, record: joined, anchorsGenesisFingerprint }
    }
  }
  return { ok: false, error: `DNS TXT record at ${host} did not contain matching Virvi Proof identity and nonce` }
}

export async function verifyWellKnownWebsiteBinding(params: {
  domain: string
  identityUrn: string
  genesisFingerprint: string
  nonce: string
}): Promise<{ ok: true; url: string; anchorsGenesisFingerprint: boolean } | { ok: false; error: string }> {
  const url = `https://${params.domain}/.well-known/virvi-proof.json`
  let res: BindingHttpFetchResult
  try {
    res = await activeIo.fetchPublicText(url)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : `Could not fetch ${url}` }
  }
  if (res.status !== 200) {
    return { ok: false, error: `Expected HTTP 200 from ${url}, received ${res.status}` }
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(res.text)
  } catch {
    return { ok: false, error: `${url} did not return valid JSON` }
  }
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return { ok: false, error: `${url} did not return a JSON object` }
  }
  const doc = parsedJson as Record<string, unknown>
  if (
    typeof doc.identity !== 'string' ||
    doc.identity.toLowerCase() !== params.identityUrn.toLowerCase() ||
    doc.challenge !== params.nonce
  ) {
    return { ok: false, error: `${url} JSON must include matching "identity" and "challenge" fields` }
  }
  const anchorsGenesisFingerprint =
    typeof doc.genesisFingerprint === 'string' &&
    doc.genesisFingerprint.toLowerCase() === params.genesisFingerprint.toLowerCase()
  return { ok: true, url, anchorsGenesisFingerprint }
}

export function expectedSocialProofToken(identityUrn: string, nonce: string): string {
  return `virvi-proof:v1:${identityUrn}:${nonce}`
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function parseXOembedAuthorAndHtml(text: string): { ok: true; authorUsername: string; html: string } | { ok: false; error: string } {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(text)
  } catch {
    return { ok: false, error: 'X oEmbed did not return valid JSON' }
  }
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return { ok: false, error: 'X oEmbed did not return a JSON object' }
  }
  const oembed = parsedJson as { author_url?: unknown; url?: unknown; html?: unknown }
  const authorSource =
    typeof oembed.author_url === 'string'
      ? oembed.author_url
      : typeof oembed.url === 'string'
        ? oembed.url
        : null
  if (!authorSource || hasControlChars(authorSource)) {
    return { ok: false, error: 'Unable to verify X post author from oEmbed response' }
  }
  let authorParsed: URL
  try {
    authorParsed = new URL(authorSource)
  } catch {
    return { ok: false, error: 'Unable to verify X post author from oEmbed response' }
  }
  const authorHost = authorParsed.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '')
  if (
    authorParsed.protocol !== 'https:' ||
    authorParsed.username ||
    authorParsed.password ||
    authorParsed.port ||
    (authorHost !== 'x.com' && authorHost !== 'twitter.com')
  ) {
    return { ok: false, error: 'Unable to verify X post author from oEmbed response' }
  }
  const authorSeg = authorParsed.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] ?? ''
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(authorSeg)) {
    return { ok: false, error: 'Unable to verify X post author from oEmbed response' }
  }
  if (typeof oembed.html !== 'string' || !oembed.html) {
    return { ok: false, error: 'X oEmbed response did not contain post content' }
  }
  return { ok: true, authorUsername: authorSeg, html: oembed.html }
}

export async function verifyGitHubGistBinding(params: {
  username: string
  gistUrl: string
  identityUrn: string
  nonce: string
}): Promise<{ ok: true; verifiedUrl: string } | { ok: false; error: string }> {
  const rawUrl = params.gistUrl.trim()
  if (!rawUrl || hasControlChars(rawUrl)) {
    return { ok: false, error: 'Valid https:// gist URL is required' }
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, error: 'Valid https:// gist URL is required' }
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    return { ok: false, error: 'GitHub gist URL must use standard https:// without credentials' }
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== 'gist.github.com' && host !== 'gist.githubusercontent.com') {
    return { ok: false, error: 'URL must be on gist.github.com or gist.githubusercontent.com' }
  }
  const segs = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')
  const minSegs = host === 'gist.githubusercontent.com' ? 3 : 2
  if (
    segs.length < minSegs ||
    segs[0].toLowerCase() !== params.username.toLowerCase() ||
    !/^[a-f0-9]{1,64}$/i.test(segs[1])
  ) {
    return { ok: false, error: `Gist URL must belong to GitHub user "${params.username}"` }
  }
  // Always verify via the GitHub Gist API so `owner.login` is authoritatively checked
  // (raw gist URLs do not reliably bind the username path segment to the gist owner).
  const gistId = segs[1]
  const canonicalGistUrl = `https://gist.github.com/${segs[0]}/${gistId}`
  const fetchUrl = `https://api.github.com/gists/${gistId}`

  let res: BindingHttpFetchResult
  try {
    res = await activeIo.fetchPublicText(fetchUrl, 65_536)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to fetch GitHub gist' }
  }
  if (res.status !== 200) {
    return { ok: false, error: `GitHub returned HTTP ${res.status}` }
  }
  const token = expectedSocialProofToken(params.identityUrn, params.nonce)
  try {
    const parsedJson = JSON.parse(res.text) as unknown
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      return { ok: false, error: 'Unable to parse GitHub gist API response' }
    }
    const json = parsedJson as { owner?: { login?: unknown }; files?: Record<string, { content?: unknown }> }
    if (typeof json.owner?.login !== 'string' || json.owner.login.toLowerCase() !== params.username.toLowerCase()) {
      return { ok: false, error: `Gist owner does not match GitHub username "${params.username}"` }
    }
    const contents = Object.values(json.files ?? {})
      .map((f) => (typeof f?.content === 'string' ? f.content : ''))
      .join('\n')
    if (!contents.includes(token)) {
      return { ok: false, error: 'Gist content did not contain the expected Virvi Proof verification token' }
    }
    return { ok: true, verifiedUrl: canonicalGistUrl }
  } catch {
    return { ok: false, error: 'Unable to parse GitHub gist API response' }
  }
}

export async function verifyXPostBinding(params: {
  username: string
  postUrl: string
  identityUrn: string
  nonce: string
}): Promise<{ ok: true; verifiedUrl: string } | { ok: false; error: string }> {
  const rawUrl = params.postUrl.trim()
  if (!rawUrl || hasControlChars(rawUrl)) {
    return { ok: false, error: 'Valid https:// X post URL is required' }
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, error: 'Valid https:// X post URL is required' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '')
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    (host !== 'x.com' && host !== 'twitter.com')
  ) {
    return { ok: false, error: 'Post URL must be on https://x.com or https://twitter.com' }
  }
  const segs = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')
  if (segs.length < 3 || segs[0].toLowerCase() !== params.username.toLowerCase() || segs[1] !== 'status' || !/^\d+$/.test(segs[2])) {
    return { ok: false, error: `X post URL must be a public status post by @${params.username}` }
  }
  const canonicalPostUrl = `https://x.com/${segs[0]}/status/${segs[2]}`
  const oembedUrl = `https://publish.x.com/oembed?url=${encodeURIComponent(canonicalPostUrl)}`
  let res: BindingHttpFetchResult
  try {
    res = await activeIo.fetchPublicText(oembedUrl, 65_536)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to fetch X post oEmbed' }
  }
  if (res.status !== 200) {
    return { ok: false, error: `X oEmbed returned HTTP ${res.status}` }
  }

  // Strictly parse oEmbed JSON and verify the true post author (X resolves status IDs regardless of the username in the URL path)
  const oembed = parseXOembedAuthorAndHtml(res.text)
  if (!oembed.ok) {
    return oembed
  }
  if (oembed.authorUsername.toLowerCase() !== params.username.toLowerCase()) {
    return {
      ok: false,
      error: `X post author (@${oembed.authorUsername}) does not match claimed account @${params.username}`,
    }
  }

  const token = expectedSocialProofToken(params.identityUrn, params.nonce)
  if (!oembed.html.includes(token)) {
    return { ok: false, error: 'X post did not contain the expected Virvi Proof verification token' }
  }
  return { ok: true, verifiedUrl: `https://x.com/${oembed.authorUsername}/status/${segs[2]}` }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Verifies an already-published X post URL without requiring the caller to remember a ceremonyId.
 * Returns the verified X username (confirmed against oEmbed `author_url`), canonical post URL,
 * and every `virvi-proof:v1:<identityUrn>:<nonce>` nonce found in the post so the server can
 * match it against an uncompleted server-issued X binding ceremony for that identity.
 */
export async function verifyExistingXPostForIdentity(params: {
  postUrl: string
  identityUrn: string
}): Promise<
  | { ok: true; username: string; displayLabel: string; verifiedUrl: string; nonces: string[] }
  | { ok: false; error: string }
> {
  const rawUrl = params.postUrl.trim()
  if (!rawUrl || hasControlChars(rawUrl)) {
    return { ok: false, error: 'Valid https:// X post URL is required' }
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, error: 'Valid https:// X post URL is required' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '')
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    (host !== 'x.com' && host !== 'twitter.com')
  ) {
    return { ok: false, error: 'Post URL must be on https://x.com or https://twitter.com' }
  }
  const segs = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')
  if (segs.length < 3 || segs[1] !== 'status' || !/^\d+$/.test(segs[2])) {
    return { ok: false, error: 'X post URL must be a public status post (https://x.com/<username>/status/<id>)' }
  }
  const urlUsername = segs[0]
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(urlUsername)) {
    return { ok: false, error: 'Invalid X username in post URL' }
  }
  const canonicalPostUrl = `https://x.com/${urlUsername}/status/${segs[2]}`
  const oembedUrl = `https://publish.x.com/oembed?url=${encodeURIComponent(canonicalPostUrl)}`
  let res: BindingHttpFetchResult
  try {
    res = await activeIo.fetchPublicText(oembedUrl, 65_536)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to fetch X post oEmbed' }
  }
  if (res.status !== 200) {
    return { ok: false, error: `X oEmbed returned HTTP ${res.status}` }
  }

  const oembed = parseXOembedAuthorAndHtml(res.text)
  if (!oembed.ok) {
    return oembed
  }
  const trueUsername = oembed.authorUsername

  const tokenRe = new RegExp(`virvi-proof:v1:${escapeRegExp(params.identityUrn)}:([A-Za-z0-9_-]{16,128})`, 'gi')
  const nonces = new Set<string>()
  for (const match of oembed.html.matchAll(tokenRe)) {
    if (match[1]) nonces.add(match[1])
  }
  if (nonces.size === 0) {
    return {
      ok: false,
      error: `X post did not contain a Virvi Proof verification token for ${params.identityUrn}`,
    }
  }
  return {
    ok: true,
    username: trueUsername.toLowerCase(),
    displayLabel: `@${trueUsername}`,
    verifiedUrl: `https://x.com/${trueUsername}/status/${segs[2]}`,
    nonces: Array.from(nonces),
  }
}
