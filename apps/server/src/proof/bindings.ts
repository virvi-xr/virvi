import { resolveTxt as nodeResolveTxt } from 'node:dns/promises'
import { getAddress, verifyMessage } from 'ethers'
import { fetch as undiciFetch } from 'undici'
import { guardedAgent } from '../net/public-agent.js'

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

async function defaultFetchPublicText(url: string, maxBytes = DEFAULT_MAX_BYTES): Promise<BindingHttpFetchResult> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:') {
    throw new Error('External binding verification requires https://')
  }
  const agent = guardedAgent()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await undiciFetch(parsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      dispatcher: agent,
      signal: controller.signal,
      headers: {
        accept: 'application/json, text/plain, */*',
        'user-agent': 'Virvi-Proof-Verifier/1.0 (+https://virvi.io/proof)',
      },
    })
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new Error(`External verification response exceeds ${maxBytes} bytes`)
    }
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
  cleaned = cleaned.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '')
  if (!DOMAIN_RE.test(cleaned) || BLOCKED_DOMAIN_SUFFIXES.some((s) => cleaned.endsWith(s))) {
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
  let doc: Record<string, unknown>
  try {
    doc = JSON.parse(res.text) as Record<string, unknown>
  } catch {
    return { ok: false, error: `${url} did not return valid JSON` }
  }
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

export async function verifyGitHubGistBinding(params: {
  username: string
  gistUrl: string
  identityUrn: string
  nonce: string
}): Promise<{ ok: true; verifiedUrl: string } | { ok: false; error: string }> {
  let parsed: URL
  try {
    parsed = new URL(params.gistUrl.trim())
  } catch {
    return { ok: false, error: 'Valid https:// gist URL is required' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'GitHub gist URL must use https://' }
  }
  const host = parsed.hostname.toLowerCase()
  let fetchUrl: string
  if (host === 'gist.github.com') {
    // https://gist.github.com/<username>/<gistId> → verify via GitHub Gist API
    const segs = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')
    if (segs.length < 2 || segs[0].toLowerCase() !== params.username.toLowerCase() || !/^[a-f0-9]+$/i.test(segs[1])) {
      return { ok: false, error: `Gist URL must belong to GitHub user "${params.username}"` }
    }
    fetchUrl = `https://api.github.com/gists/${segs[1]}`
  } else if (host === 'gist.githubusercontent.com') {
    const segs = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')
    if (segs.length < 3 || segs[0].toLowerCase() !== params.username.toLowerCase()) {
      return { ok: false, error: `Raw gist URL must belong to GitHub user "${params.username}"` }
    }
    fetchUrl = parsed.toString()
  } else {
    return { ok: false, error: 'URL must be on gist.github.com or gist.githubusercontent.com' }
  }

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
  if (fetchUrl.startsWith('https://api.github.com/gists/')) {
    try {
      const json = JSON.parse(res.text) as { owner?: { login?: string }; files?: Record<string, { content?: string }> }
      if (json.owner?.login?.toLowerCase() !== params.username.toLowerCase()) {
        return { ok: false, error: `Gist owner does not match GitHub username "${params.username}"` }
      }
      const contents = Object.values(json.files ?? {}).map((f) => f.content ?? '').join('\n')
      if (!contents.includes(token)) {
        return { ok: false, error: 'Gist content did not contain the expected Virvi Proof verification token' }
      }
      return { ok: true, verifiedUrl: parsed.toString() }
    } catch {
      return { ok: false, error: 'Unable to parse GitHub gist API response' }
    }
  }
  if (!res.text.includes(token)) {
    return { ok: false, error: 'Raw gist content did not contain the expected Virvi Proof verification token' }
  }
  return { ok: true, verifiedUrl: parsed.toString() }
}

export async function verifyXPostBinding(params: {
  username: string
  postUrl: string
  identityUrn: string
  nonce: string
}): Promise<{ ok: true; verifiedUrl: string } | { ok: false; error: string }> {
  let parsed: URL
  try {
    parsed = new URL(params.postUrl.trim())
  } catch {
    return { ok: false, error: 'Valid https:// X post URL is required' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '')
  if (parsed.protocol !== 'https:' || (host !== 'x.com' && host !== 'twitter.com')) {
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

  // Parse oEmbed JSON so we verify the true post author (X resolves status IDs regardless of the username in the URL path)
  let bodyToSearch = res.text
  try {
    const oembed = JSON.parse(res.text) as { author_url?: unknown; url?: unknown; html?: unknown }
    const authorSource = typeof oembed.author_url === 'string'
      ? oembed.author_url
      : typeof oembed.url === 'string'
        ? oembed.url
        : null
    if (authorSource) {
      try {
        const authorParsed = new URL(authorSource)
        const authorSeg = authorParsed.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] ?? ''
        if (authorSeg.toLowerCase() !== params.username.toLowerCase()) {
          return {
            ok: false,
            error: `X post author (@${authorSeg || 'unknown'}) does not match claimed account @${params.username}`,
          }
        }
      } catch {
        return { ok: false, error: 'Unable to verify X post author from oEmbed response' }
      }
    }
    if (typeof oembed.html === 'string') {
      bodyToSearch = `${oembed.html}\n${res.text}`
    }
  } catch {
    // Non-JSON fixture fallback
  }

  const token = expectedSocialProofToken(params.identityUrn, params.nonce)
  if (!bodyToSearch.includes(token)) {
    return { ok: false, error: 'X post did not contain the expected Virvi Proof verification token' }
  }
  return { ok: true, verifiedUrl: canonicalPostUrl }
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
  let parsed: URL
  try {
    parsed = new URL(params.postUrl.trim())
  } catch {
    return { ok: false, error: 'Valid https:// X post URL is required' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '')
  if (parsed.protocol !== 'https:' || (host !== 'x.com' && host !== 'twitter.com')) {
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

  let trueUsername = urlUsername
  let bodyToSearch = res.text
  try {
    const oembed = JSON.parse(res.text) as { author_url?: unknown; url?: unknown; html?: unknown }
    const authorSource = typeof oembed.author_url === 'string'
      ? oembed.author_url
      : typeof oembed.url === 'string'
        ? oembed.url
        : null
    if (authorSource) {
      try {
        const authorParsed = new URL(authorSource)
        const authorSeg = authorParsed.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] ?? ''
        if (!/^[a-zA-Z0-9_]{1,15}$/.test(authorSeg)) {
          return { ok: false, error: 'Unable to verify X post author from oEmbed response' }
        }
        trueUsername = authorSeg
      } catch {
        return { ok: false, error: 'Unable to verify X post author from oEmbed response' }
      }
    }
    if (typeof oembed.html === 'string') {
      bodyToSearch = `${oembed.html}\n${res.text}`
    }
  } catch {
    // Non-JSON fixture fallback
  }

  const tokenRe = new RegExp(`virvi-proof:v1:${escapeRegExp(params.identityUrn)}:([A-Za-z0-9_-]{16,128})`, 'gi')
  const nonces = new Set<string>()
  for (const match of bodyToSearch.matchAll(tokenRe)) {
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
