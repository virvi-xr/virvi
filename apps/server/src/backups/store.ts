/**
 * LIV-248: writing an account's backups to storage its owner runs (any S3-compatible bucket: AWS S3, Cloudflare R2,
 * Backblaze B2, MinIO). Virvi only ever puts objects there: it never lists, reads or deletes, so the key it's given
 * needs write access to one bucket and nothing more.
 *
 * The address is the customer's, so the connection is guarded: on virvi.io it must be https and resolve to a public
 * address, checked at connect time (no DNS rebinding). A self-hosted server may back up to its own network.
 * The secret key is sealed with AES-256-GCM under a key derived from JWT_SECRET (HKDF), as webhook secrets are.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns'
import { isIP } from 'node:net'
import https from 'node:https'
import http from 'node:http'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { config } from '../config.js'
import { isPrivateAddress, isPrivateHostname } from '../net/public-url.js'

export class BackupError extends Error {
  constructor(public code: string, message: string) { super(message) }
}

export interface BackupTarget {
  endpoint: string
  bucket: string
  region: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
}

// ── The sealed secret ──

const sealKey = () => Buffer.from(hkdfSync('sha256', config.jwtSecret, 'virvi', 'backup-credentials-v1', 32))

export function sealSecret(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', sealKey(), iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':')
}

/** The secret, or null when it can't be opened (JWT_SECRET changed): the owner enters it again. */
export function openSecret(sealed: string): string | null {
  const parts = sealed.split(':')
  if (parts.length !== 4) return null
  const [v, iv, tag, ct] = parts
  if (v !== 'v1' || !iv || !tag || !ct) return null
  try {
    const ivBuf = Buffer.from(iv, 'base64')
    const tagBuf = Buffer.from(tag, 'base64')
    if (ivBuf.length !== 12 || tagBuf.length !== 16) return null
    const d = createDecipheriv('aes-256-gcm', sealKey(), ivBuf, { authTagLength: 16 })
    d.setAuthTag(tagBuf)
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8')
  } catch {
    return null
  }
}

// ── Checking what the owner typed ──

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
const REGION = /^[a-z0-9-]{1,40}$/

/** The settings, tidied, or a BackupError saying what to fix. Never echoes the secret. */
export function checkTarget(t: Partial<Record<keyof BackupTarget, unknown>>): Omit<BackupTarget, 'secretAccessKey'> {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const rawEndpoint = s(t.endpoint)
  if (!rawEndpoint || rawEndpoint.length > 500 || /[\x00-\x1f\x7f]/.test(rawEndpoint)) {
    throw new BackupError('bad_endpoint', 'Enter the storage address, such as https://<account>.r2.cloudflarestorage.com.')
  }
  let endpoint: URL
  try { endpoint = new URL(rawEndpoint) } catch { throw new BackupError('bad_endpoint', 'Enter the storage address, such as https://<account>.r2.cloudflarestorage.com.') }
  const plainHttp = endpoint.protocol === 'http:' && config.mode !== 'cloud'
  if (endpoint.protocol !== 'https:' && !plainHttp) throw new BackupError('bad_endpoint', 'The storage address must start with https://.')
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new BackupError('bad_endpoint', 'Enter only the storage address, with no name, password or query in it.')
  // A typed-in private IP or reserved local/internal hostname is refused up front before any connect attempt
  const host = endpoint.hostname.replace(/^\[|\]$/g, '')
  if (config.mode === 'cloud' && (isPrivateHostname(host) || (isIP(host) && isPrivateAddress(host)))) {
    throw new BackupError('private_address', "That storage address isn't on the public internet.")
  }
  const bucket = s(t.bucket).toLowerCase()
  if (!BUCKET.test(bucket)) throw new BackupError('bad_bucket', 'Enter the bucket name: 3 to 63 lowercase letters, numbers, dots and dashes.')
  const region = s(t.region).toLowerCase() || 'auto'
  if (!REGION.test(region)) throw new BackupError('bad_region', 'Enter the region, such as us-east-1, or leave it empty.')
  let prefix = s(t.prefix).replace(/^\/+/, '')
  if (prefix && !prefix.endsWith('/')) prefix += '/'
  const prefixSegs = prefix ? prefix.slice(0, -1).split('/') : []
  if (
    prefix.length > 200 ||
    /[\\\x00-\x1f\x7f]/.test(prefix) ||
    prefixSegs.some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    throw new BackupError('bad_prefix', 'Enter a folder name of letters, numbers and slashes, or leave it empty.')
  }
  const accessKeyId = s(t.accessKeyId)
  if (!accessKeyId || accessKeyId.length > 200 || /[\x00-\x1f\x7f]/.test(accessKeyId)) {
    throw new BackupError('bad_key', 'Enter the access key ID.')
  }
  return { endpoint: endpoint.origin + endpoint.pathname.replace(/\/+$/, ''), bucket, region, prefix, accessKeyId }
}

// ── Writing ──

/** Refuses private addresses at connect time (virvi.io only). */
function guardedLookup(hostname: string, options: any, cb?: any) {
  if (typeof options === 'function') {
    cb = options
    options = {}
  }
  if (config.mode === 'cloud' && isPrivateHostname(hostname)) {
    return cb(new BackupError('private_address', "That storage address isn't on the public internet."))
  }
  dnsLookup(hostname, { all: true }, (err, addresses) => {
    if (err) return cb(err)
    const list = addresses.map((a) => a.address)
    if (config.mode === 'cloud' && (list.length === 0 || list.some(isPrivateAddress))) return cb(new BackupError('private_address', "That storage address isn't on the public internet."))
    if (options?.all) cb(null, addresses)
    else cb(null, addresses[0].address, addresses[0].family)
  })
}

function blockHttpInCloudLookup(hostname: string, options: any, cb?: any) {
  if (typeof options === 'function') {
    cb = options
    options = {}
  }
  if (config.mode === 'cloud') {
    return cb(new BackupError('bad_endpoint', 'The storage address must start with https://.'))
  }
  return guardedLookup(hostname, options, cb)
}

export type BackupWriter = (t: BackupTarget, key: string, body: Uint8Array, contentType: string) => Promise<void>

const s3Writer: BackupWriter = async (t, key, body, contentType) => {
  // Defense-in-depth at write time (e.g. if mode changed or a stored row predates stricter checks)
  checkTarget(t)
  if (!t.secretAccessKey || /[\x00-\x1f\x7f]/.test(t.secretAccessKey)) {
    throw new BackupError('bad_secret', 'Enter the secret access key.')
  }
  const httpsAgent = new https.Agent({ lookup: guardedLookup as never })
  const httpAgent = new http.Agent({ lookup: blockHttpInCloudLookup as never })
  const client = new S3Client({
    endpoint: t.endpoint, region: t.region, forcePathStyle: true, maxAttempts: 2,
    credentials: { accessKeyId: t.accessKeyId, secretAccessKey: t.secretAccessKey },
    requestHandler: { httpsAgent, httpAgent, requestTimeout: 120_000 },
  })
  try {
    await client.send(new PutObjectCommand({ Bucket: t.bucket, Key: key, Body: body, ContentType: contentType }))
  } catch (e) {
    throw new BackupError('write_failed', plainS3Error(e))
  } finally {
    client.destroy()
    httpsAgent.destroy()
    httpAgent.destroy()
  }
}

/** What went wrong, for the owner: never the secret, never a stack. */
export function plainS3Error(e: unknown): string {
  const err = e as { name?: string; message?: string; code?: string; $metadata?: { httpStatusCode?: number } }
  if (err instanceof BackupError) return err.message
  const status = err?.$metadata?.httpStatusCode
  const name = err?.name ?? err?.code ?? ''
  if (name === 'NoSuchBucket' || status === 404) return "The bucket wasn't found. Check its name and the storage address."
  if (name === 'InvalidAccessKeyId' || name === 'SignatureDoesNotMatch' || status === 401) return 'The storage refused the key. Check the access key ID and secret.'
  if (name === 'AccessDenied' || status === 403) return 'The key may not write to this bucket. Give it permission to put objects there.'
  if (/ENOTFOUND|EAI_AGAIN/.test(String(err?.code ?? err?.message))) return "The storage address couldn't be found."
  if (/public internet/.test(String(err?.message))) return "That storage address isn't on the public internet."
  if (/ETIMEDOUT|ECONNREFUSED|ECONNRESET|timeout/i.test(String(err?.code ?? err?.message))) return "The storage didn't answer in time. Virvi will try again."
  return `The storage refused the backup${status ? ` (HTTP ${status})` : ''}.`
}

let writer: BackupWriter = s3Writer
/** Tests: write somewhere else (null puts the real one back). */
export function setBackupWriter(w: BackupWriter | null): void { writer = w ?? s3Writer }
export const writeBackupObject: BackupWriter = (...a) => writer(...a)
