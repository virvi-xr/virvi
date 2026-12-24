/**
 * Client for the Decentraland Worlds content server (config.worldsUrl).
 *
 * Endpoints, confirmed against worlds-content-server docs/openapi.yaml and live read-only GETs:
 * - GET  /world/{name}/scenes       -> { total, scenes: [{ worldName, entityId, entity, status }] }.
 *                                      /about only advertises the latest deployment for legacy clients.
 * - GET  /contents/{hash}           -> the content file; for an entity id, the entity JSON
 *                                      `{ version, type, pointers, timestamp, content: [{file, hash}], metadata }`.
 * - HEAD /contents/{hash}           -> 200 (with Content-Length) when the server holds the file, 404 when it doesn't.
 * - POST /entities                  -> multipart/form-data: `entityId`, `authChain[i][type|payload|signature]`,
 *                                      then one file part per content hash. Same form dcl-catalyst-client's
 *                                      ContentClient.deploy builds; we send it ourselves so the 4xx body reaches
 *                                      WorldsError verbatim. 200 = live (a 202 "missing files" is not success).
 * - GET  /world/{name}/permissions  -> { owner, permissions: { deployment: { type, wallets } } }.
 * - GET  /wallet/{address}/stats    -> { wallet, dclNames, ensNames, usedSpace: '<bytes>', maxAllowedSpace: '<bytes>' }
 *                                      (numbers are strings).
 * - Signed fetch (ADR-44) requests carry x-identity-auth-chain-N, x-identity-timestamp, x-identity-metadata.
 */
import { DCL_MAX_FILE_BYTES } from '@virvixr/shared'
import { config } from '../../config.js'
import type { AuthChain, ContentRef, SceneMetadata } from './entity.js'

export interface LiveEntity {
  id: string
  pointers: string[]
  content: ContentRef[]
  metadata: SceneMetadata
}

export class WorldsError extends Error {
  constructor(public status: number, public body: string, message?: string) {
    super(message ?? `Worlds server: HTTP ${status}${body ? `: ${body.slice(0, 300)}` : ''}`)
  }
}

export interface SignedRequest {
  method: 'PUT' | 'POST' | 'DELETE'
  path: string
  metadata: string
  timestamp: number
  body?: unknown
}

export interface WorldsClient {
  /** The World's live scene entities; [] when it has none. */
  getWorldEntities(world: string): Promise<LiveEntity[]>
  deploy(d: { entityId: string; authChain: AuthChain; files: Map<string, Uint8Array> }): Promise<void>
  /** `timeoutMs` defaults to the write timeout; callers cap it to what the signature has left. */
  sendSigned(req: SignedRequest, chain: AuthChain, timeoutMs?: number): Promise<void>
  /** Never cached: callers act on the answer right away. */
  getDeployers(world: string): Promise<{ owner: string | null; deployers: string[] }>
  getWalletStats(address: string): Promise<{ maxAllowedBytes: number; usedBytes: number } | null>
  /** Whether the server still holds the content file `hash`. */
  hasContent(hash: string): Promise<boolean>
  /** The content file `hash`, null when the server doesn't hold it. Not checked against the hash here. */
  getContent(hash: string): Promise<Uint8Array | null>
  /** The size of content file `hash` (HEAD Content-Length), null when the server doesn't hold it or doesn't say. */
  contentSize(hash: string): Promise<number | null>
}

const READ_TIMEOUT_MS = 10_000
/** A content file can be up to 50 MB. */
const CONTENT_TIMEOUT_MS = 120_000
const WRITE_TIMEOUT_MS = 120_000
const MAX_ERROR_BODY_BYTES = 16 * 1024
const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024
const MAX_WORLD_ENTITIES = 100

interface WorldScenePage {
  total: number
  scenes: Array<{
    worldName: string
    status?: string
    entityId: string
    entity: LiveEntity & { type: string }
  }>
}

async function readBody(res: Response): Promise<string> {
  if (!res.body) return ''
  try {
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (total + value.byteLength > MAX_ERROR_BODY_BYTES) {
        const remaining = MAX_ERROR_BODY_BYTES - total
        if (remaining > 0) chunks.push(value.subarray(0, remaining))
        await reader.cancel().catch(() => {})
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
    return Buffer.concat(chunks).toString('utf8')
  } catch {
    return ''
  }
}

async function readJson<T>(res: Response): Promise<T> {
  const declared = res.headers.get('content-length')
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > MAX_JSON_BODY_BYTES) {
    await res.body?.cancel().catch(() => {})
    throw new WorldsError(0, '', `Worlds server: JSON response exceeds ${MAX_JSON_BODY_BYTES} bytes`)
  }
  if (!res.body) throw new WorldsError(0, '', 'Worlds server: empty JSON response')
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_JSON_BODY_BYTES) {
        await reader.cancel().catch(() => {})
        throw new WorldsError(0, '', `Worlds server: JSON response exceeds ${MAX_JSON_BODY_BYTES} bytes`)
      }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof WorldsError) throw err
    throw new WorldsError(0, '', `Worlds server: reading JSON failed: ${(err as Error).message}`)
  }
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as T
  } catch (err) {
    throw new WorldsError(0, '', `Worlds server: invalid JSON: ${(err as Error).message}`)
  }
}

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    throw new WorldsError(0, '', `Worlds server unreachable: ${(err as Error).message}`)
  }
}

const lower = (v: unknown) => (typeof v === 'string' && v ? v.toLowerCase() : null)

export class HttpWorldsClient implements WorldsClient {
  constructor(private base = config.worldsUrl) {}

  /** GET returning parsed JSON, or null on 404. Any other non-2xx throws. */
  private async getJson<T>(path: string): Promise<T | null> {
    const res = await request(`${this.base}${path}`, {}, READ_TIMEOUT_MS)
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    if (!res.ok) throw new WorldsError(res.status, await readBody(res))
    return await readJson<T>(res)
  }

  async getWorldEntities(world: string): Promise<LiveEntity[]> {
    const name = world.toLowerCase()
    // Each row includes the full entity. Even two large scenes can exceed the
    // per-response limit. Keep reads bounded and don't accept partial layouts.
    const page = (offset: number) =>
      this.getJson<WorldScenePage>(`/world/${encodeURIComponent(name)}/scenes?limit=1&offset=${offset}`)
    const first = await page(0)
    if (first === null) return []
    const { total } = first
    const invalid = () => new WorldsError(0, '', `Worlds server: incomplete or inconsistent scene listing for ${name}`)
    if (!Number.isSafeInteger(total) || total < 0) throw invalid()
    if (total > MAX_WORLD_ENTITIES) throw new WorldsError(0, '', `Worlds server: too many live entities (${total})`)
    if (total === 0 && Array.isArray(first.scenes) && first.scenes.length === 0) return []
    const ids = new Set<string>()
    const out: LiveEntity[] = []
    const append = (result: WorldScenePage | null) => {
      if (!total || result?.total !== total || !Array.isArray(result.scenes) || result.scenes.length !== 1) throw invalid()
      const row = result.scenes[0]
      const e = row?.entity
      if (lower(row?.worldName) !== name || (row.status !== undefined && row.status !== 'DEPLOYED') ||
          typeof row.entityId !== 'string' || !/^[a-zA-Z0-9]{1,128}$/.test(row.entityId) || ids.has(row.entityId) ||
          e?.id !== row.entityId || e.type !== 'scene' || !e.metadata?.scene?.base ||
          !Array.isArray(e.pointers) || !e.pointers.includes(e.metadata.scene.base) || !Array.isArray(e.content)) throw invalid()
      ids.add(e.id)
      out.push({ id: e.id, pointers: e.pointers, content: e.content, metadata: e.metadata })
    }
    append(first)
    const concurrency = 4
    for (let i = 1; i < total; i += concurrency) {
      const batch = Array.from({ length: Math.min(concurrency, total - i) }, (_, j) => page(i + j))
      for (const result of await Promise.all(batch)) append(result)
    }
    return out
  }

  async deploy(d: { entityId: string; authChain: AuthChain; files: Map<string, Uint8Array> }): Promise<void> {
    const form = new FormData()
    form.append('entityId', d.entityId)
    d.authChain.forEach((link, i) => {
      form.append(`authChain[${i}][type]`, link.type)
      form.append(`authChain[${i}][payload]`, link.payload)
      form.append(`authChain[${i}][signature]`, link.signature ?? '')
    })
    for (const [hash, bytes] of d.files) form.append(hash, new Blob([bytes as Uint8Array<ArrayBuffer>]), hash)
    const res = await request(`${this.base}/entities`, { method: 'POST', body: form }, WRITE_TIMEOUT_MS)
    const body = await readBody(res)
    // Only 200 means live; a 202 (files still missing) must not read as success.
    if (res.status !== 200) throw new WorldsError(res.status, body)
  }

  async sendSigned(req: SignedRequest, chain: AuthChain, timeoutMs = WRITE_TIMEOUT_MS): Promise<void> {
    if (!req.path.startsWith('/') || req.path.startsWith('//') || /[\x00-\x1f\x7f]/.test(req.path)) {
      throw new WorldsError(0, '', 'Worlds server: invalid signed request path')
    }
    const headers: Record<string, string> = {
      'x-identity-timestamp': String(req.timestamp),
      'x-identity-metadata': req.metadata,
    }
    chain.forEach((link, i) => {
      headers[`x-identity-auth-chain-${i}`] = JSON.stringify(link)
    })
    let body: string | undefined
    if (req.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(req.body)
    }
    const res = await request(`${this.base}${req.path}`, { method: req.method, headers, body }, Math.min(timeoutMs, WRITE_TIMEOUT_MS))
    if (!res.ok) throw new WorldsError(res.status, await readBody(res))
    await res.body?.cancel().catch(() => {})
  }

  async getDeployers(world: string) {
    const p = await this.getJson<{ owner?: string; permissions?: { deployment?: { type?: string; wallets?: unknown } } }>(
      `/world/${encodeURIComponent(world.toLowerCase())}/permissions`,
    )
    const d = p?.permissions?.deployment
    const wallets = d?.type === 'allow-list' && Array.isArray(d.wallets) ? d.wallets : []
    return { owner: lower(p?.owner), deployers: wallets.flatMap((w) => (typeof w === 'string' ? [w.toLowerCase()] : [])) }
  }

  async getWalletStats(address: string) {
    const s = await this.getJson<{ usedSpace?: string; maxAllowedSpace?: string }>(`/wallet/${encodeURIComponent(address.toLowerCase())}/stats`)
    if (!s) return null
    const used = Number(s.usedSpace)
    const max = Number(s.maxAllowedSpace)
    if (!Number.isFinite(used) || !Number.isFinite(max)) return null
    return { maxAllowedBytes: max, usedBytes: used }
  }

  async hasContent(hash: string) {
    const res = await request(`${this.base}/contents/${encodeURIComponent(hash)}`, { method: 'HEAD' }, READ_TIMEOUT_MS)
    await res.body?.cancel().catch(() => {})
    if (res.status === 404) return false
    if (!res.ok) throw new WorldsError(res.status, '')
    return true
  }

  async contentSize(hash: string) {
    const res = await request(`${this.base}/contents/${encodeURIComponent(hash)}`, { method: 'HEAD' }, READ_TIMEOUT_MS)
    await res.body?.cancel().catch(() => {})
    if (res.status === 404) return null
    if (!res.ok) throw new WorldsError(res.status, '')
    const len = res.headers.get('content-length')
    return len !== null && /^\d+$/.test(len.trim()) ? Number(len) : null
  }

  async getContent(hash: string) {
    const res = await request(`${this.base}/contents/${encodeURIComponent(hash)}`, {}, CONTENT_TIMEOUT_MS)
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    if (!res.ok) throw new WorldsError(res.status, await readBody(res))
    // No Decentraland file is over the limit, so a bigger body is never read in full
    const tooBig = () => new WorldsError(0, '', `Worlds server: ${hash} is over the ${DCL_MAX_FILE_BYTES} byte file limit`)
    if (Number(res.headers.get('content-length') ?? 0) > DCL_MAX_FILE_BYTES) {
      await res.body?.cancel().catch(() => {})
      throw tooBig()
    }
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for await (const chunk of res.body ?? []) {
        size += chunk.byteLength
        if (size > DCL_MAX_FILE_BYTES) break
        chunks.push(chunk)
      }
    } catch (err) {
      throw new WorldsError(0, '', `Worlds server: reading ${hash} failed: ${(err as Error).message}`)
    }
    if (size > DCL_MAX_FILE_BYTES) throw tooBig()
    return new Uint8Array(Buffer.concat(chunks))
  }
}

let current: WorldsClient | null = null

export function getWorldsClient(): WorldsClient {
  if (!current) current = new HttpWorldsClient()
  return current
}

/** Tests inject a fake; pass null to restore the HTTP implementation. */
export function setWorldsClient(c: WorldsClient | null): void {
  current = c
}
