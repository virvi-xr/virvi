import { isDclStream } from './dcl-stream.js'

export const VENUE_SCOPES = [
  'screens',
  'playlist',
  'lights.cue',
  'lights.faders',
  'schedule',
  'presets',
  'audio',
  'moderation',
  'crew',
] as const
export type VenueScope = (typeof VENUE_SCOPES)[number]

export const VENUE_ROLES = ['host', 'cohost', 'sound', 'vj', 'lighting', 'performer', 'door'] as const
export type VenueRole = (typeof VENUE_ROLES)[number]

export const VENUE_ROLE_SCOPES: Record<VenueRole, readonly VenueScope[]> = {
  host: VENUE_SCOPES,
  cohost: VENUE_SCOPES,
  sound: ['audio', 'screens', 'schedule'],
  vj: ['screens', 'playlist', 'schedule'],
  lighting: ['lights.cue', 'lights.faders', 'schedule'],
  performer: ['lights.cue'],
  door: ['moderation'],
}

export interface VenueRules {
  minHours: number
  maxHours: number
  setupLeadMinutes: number
  graceMinutes: number
  bufferMinutes: number
}

export const DEFAULT_VENUE_RULES: VenueRules = {
  minHours: 1,
  maxHours: 12,
  setupLeadMinutes: 60,
  graceMinutes: 15,
  bufferMinutes: 30,
}

export type BookingWindow = 'setup' | 'live'

/** Server → client on join and whenever the client's venue access changes. */
export interface VenueAccessMessage {
  bookingId: string | null
  role: VenueRole | null
  scopes: VenueScope[]
  window: BookingWindow | null
  validUntil: string | null
}

/** Server → client when the client loses venue access. */
export interface AccessRevokedMessage {
  bookingId: string | null
  reason: 'expired' | 'revoked' | 'canceled'
}

/** Server → client on join. */
export interface AuthStatusMessage {
  authenticated: boolean
}

export function isVenueScope(s: unknown): s is VenueScope {
  return typeof s === 'string' && (VENUE_SCOPES as readonly string[]).includes(s)
}

export function isVenueRole(s: unknown): s is VenueRole {
  return typeof s === 'string' && (VENUE_ROLES as readonly string[]).includes(s)
}

// The shared package has no DOM or Node types. Both the dashboard and the API have WHATWG URL.
declare const URL: new (source: string) => { username: string; password: string }

/** Booking media is a public HTTPS URL, or Decentraland's built-in feed for a video screen. */
export function validBookingSource(type: 'video' | 'image', source: string): boolean {
  if (source.length > 4096) return false
  if (type === 'video' && isDclStream(source)) return true
  if (!/^https:\/\/[^/]/i.test(source) || /[\s\x00-\x1f\x7f\\]/.test(source)) return false
  try {
    const url = new URL(source)
    return !url.username && !url.password
  } catch {
    return false
  }
}
