/**
 * Decentraland low-latency stream credentials & DCL Cast client (in-world HUD).
 *
 * Calls Decentraland's comms-gatekeeper directly via the scene's signedFetch so
 * hosts and admins can generate, copy, reset, and revoke their RTMP server URL,
 * stream key, and browser Cast links right from the Virvi HUD — without needing
 * Decentraland's separate Admin Tools smart item installed.
 *
 * Security: credentials stay strictly in-memory in the client HUD and are NEVER
 * sent to Virvi's server. Only the non-secret expiry timestamps (createdAt / endsAt)
 * are shared with Virvi for expiry warnings.
 */

import { gatekeeperUrl } from './dcl-stream-watch.js'

export interface DclStreamAccess {
  streamingUrl: string
  streamingKey: string
  createdAt: number
  endsAt: number
}

export interface DclCastLinks {
  streamLink: string
  watcherLink: string
}

export interface DclSignedRequester {
  signedRequest(
    url: string,
    init: { method: string; body: string; headers?: Record<string, string> },
  ): Promise<{ status: number; body: string }>
}

/** Decentraland's comms-gatekeeper URL for browser Cast links (.zone for test realms, else .org). */
export function castLinkUrl(realmBaseUrl?: string | null): string {
  return gatekeeperUrl(realmBaseUrl).replace(/\/scene-stream-access$/, '/cast/generate-stream-link')
}

/** Parse `{ streaming_url, streaming_key, created_at, ends_at }` (snake_case or camelCase). */
export function parseStreamAccess(body: string): DclStreamAccess | null {
  try {
    const b = JSON.parse(body)
    const streamingUrl = typeof b?.streaming_url === 'string' ? b.streaming_url : typeof b?.streamingUrl === 'string' ? b.streamingUrl : ''
    const streamingKey = typeof b?.streaming_key === 'string' ? b.streaming_key : typeof b?.streamingKey === 'string' ? b.streamingKey : ''
    const createdAt = Number(b?.created_at ?? b?.createdAt)
    const endsAt = Number(b?.ends_at ?? b?.endsAt)
    if (!streamingUrl || !streamingKey || !Number.isFinite(createdAt) || !Number.isFinite(endsAt) || endsAt <= createdAt) {
      return null
    }
    return { streamingUrl, streamingKey, createdAt, endsAt }
  } catch {
    return null
  }
}

/** Parse `{ stream_link, watcher_link }` (snake_case or camelCase). */
export function parseCastLinks(body: string): DclCastLinks | null {
  try {
    const b = JSON.parse(body)
    const streamLink = typeof b?.stream_link === 'string' ? b.stream_link : typeof b?.streamLink === 'string' ? b.streamLink : ''
    const watcherLink = typeof b?.watcher_link === 'string' ? b.watcher_link : typeof b?.watcherLink === 'string' ? b.watcherLink : ''
    if (!streamLink && !watcherLink) return null
    return { streamLink, watcherLink }
  } catch {
    return null
  }
}

/** Human-readable remaining key lifetime for the HUD. */
export function formatKeyExpiry(endsAt: number, now = Date.now()): string {
  const remainingMs = endsAt - now
  if (remainingMs <= 0) return 'Expired'
  const totalMinutes = Math.floor(remainingMs / 60_000)
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `Expires in ${days}d ${hours}h`
  if (hours > 0) return `Expires in ${hours}h ${minutes}m`
  return `Expires in ${Math.max(1, minutes)}m`
}

/** Friendly error message for comms-gatekeeper status codes. */
export function streamAccessError(status: number, body?: string): string {
  if (status === 401 || status === 403) {
    return 'Only this Decentraland scene owner or admin can view or create its stream key.'
  }
  if (status === 409) {
    return 'A broadcast is currently live — stop OBS before generating a replacement key.'
  }
  if (status === 404) {
    return 'No active stream key yet.'
  }
  try {
    const parsed = body ? JSON.parse(body) : null
    if (typeof parsed?.error === 'string' && parsed.error.trim()) return parsed.error.trim().slice(0, 140)
    if (typeof parsed?.message === 'string' && parsed.message.trim()) return parsed.message.trim().slice(0, 140)
  } catch {}
  return `Decentraland streaming service returned HTTP ${status}.`
}

export interface DclStreamAccessClient {
  getAccess(): Promise<DclStreamAccess | null>
  generateAccess(): Promise<DclStreamAccess>
  resetAccess(): Promise<DclStreamAccess>
  revokeAccess(): Promise<void>
  getCastLinks(): Promise<DclCastLinks>
}

export function createDclStreamAccessClient(
  requester: DclSignedRequester,
  getRealmBaseUrl: () => Promise<string | undefined>,
): DclStreamAccessClient {
  const urlFor = async () => gatekeeperUrl(await getRealmBaseUrl())

  return {
    async getAccess() {
      const res = await requester.signedRequest(await urlFor(), { method: 'GET', body: '' })
      if (res.status === 404) return null
      if (res.status < 200 || res.status >= 300) throw new Error(streamAccessError(res.status, res.body))
      const parsed = parseStreamAccess(res.body)
      if (!parsed) throw new Error('Unexpected response from Decentraland streaming service.')
      return parsed
    },

    async generateAccess() {
      const res = await requester.signedRequest(await urlFor(), { method: 'POST', body: '' })
      if (res.status < 200 || res.status >= 300) throw new Error(streamAccessError(res.status, res.body))
      const parsed = parseStreamAccess(res.body)
      if (!parsed) throw new Error('Unexpected response from Decentraland streaming service.')
      return parsed
    },

    async resetAccess() {
      const res = await requester.signedRequest(await urlFor(), { method: 'PUT', body: '' })
      if (res.status < 200 || res.status >= 300) throw new Error(streamAccessError(res.status, res.body))
      const parsed = parseStreamAccess(res.body)
      if (!parsed) throw new Error('Unexpected response from Decentraland streaming service.')
      return parsed
    },

    async revokeAccess() {
      const res = await requester.signedRequest(await urlFor(), { method: 'DELETE', body: '' })
      if (res.status === 404) return
      if (res.status < 200 || res.status >= 300) throw new Error(streamAccessError(res.status, res.body))
    },

    async getCastLinks() {
      const res = await requester.signedRequest(castLinkUrl(await getRealmBaseUrl()), { method: 'GET', body: '' })
      if (res.status < 200 || res.status >= 300) throw new Error(streamAccessError(res.status, res.body))
      const parsed = parseCastLinks(res.body)
      if (!parsed) throw new Error('Unexpected Cast response from Decentraland streaming service.')
      return parsed
    },
  }
}
