/**
 * Decentraland stream state (LIV-245 part 2), worked out in-world and told to Virvi. Pure (no @dcl/sdk), so it's
 * unit-tested; index.ts wires it to the runtime.
 *
 * - Whether the scene's stream is on: any visitor's scene sees the stream's track in the scene's room
 *   (getActiveVideoStreams). Detect both the RTMP ingress and Cast speakers, excluding audience participants. Sent on a change, and every couple of minutes while on.
 * - The stream key's times: only the scene's Decentraland owner or admins can read them (signed by the scene, as
 *   Decentraland's own admin tools do), so only Virvi staff's scenes ask, every half hour. Only the times are sent on,
 *   never the key.
 */
export const STREAM_CHECK_S = 20
export const STREAM_HEARTBEAT_S = 120
export const KEY_CHECK_S = 30 * 60

/** Whether the room has a native Cast speaker or RTMP ingress. */
export function streamerLive(streams: Array<{ identity?: unknown }> | null | undefined): boolean {
  return !!streams?.some((s) => typeof s?.identity === 'string' &&
    (s.identity.endsWith('-streamer') || /^stream:[^:]+:[0-9a-f-]{36}$/i.test(s.identity)))
}

const ZONE_REALM_HOST = /^https?:\/\/(?:[^/?#:@\s]+\.)?decentraland\.zone(?::\d{1,5})?(?:[/?#]|$)/i

/** Decentraland's comms gatekeeper for the realm: its .zone one for test realms, else .org. */
export function gatekeeperUrl(realmBaseUrl?: string | null): string {
  const zone = typeof realmBaseUrl === 'string' && ZONE_REALM_HOST.test(realmBaseUrl.trim())
  return `https://comms-gatekeeper.decentraland.${zone ? 'zone' : 'org'}/scene-stream-access`
}

/** The key's times from the gatekeeper's answer ({ created_at, ends_at }, milliseconds), or null. */
export function parseKeyTimes(body: string): { createdAt: number; endsAt: number } | null {
  try {
    const b = JSON.parse(body)
    const createdAt = Number(b?.created_at ?? b?.createdAt)
    const endsAt = Number(b?.ends_at ?? b?.endsAt)
    if (!Number.isFinite(createdAt) || !Number.isFinite(endsAt) || endsAt <= createdAt) return null
    return { createdAt, endsAt }
  } catch {
    return null
  }
}

export interface StreamWatchDeps {
  /** Whether the live preset has a screen on Decentraland's stream. */
  hasDclScreen(): boolean
  /** The room's active video streams, or null when the runtime can't say. */
  activeStreams(): Promise<Array<{ identity?: unknown }> | null>
  /** Sends to the scene room; false when not connected. */
  send(type: 'dcl_stream' | 'dcl_stream_key', message: Record<string, unknown>): boolean
  /** Whether this visitor is the scene's Virvi staff (host, co-host or editor). */
  isStaff(): boolean
  /** The key's times from Decentraland, or null (not an admin there, preview, failed). */
  fetchKeyTimes(): Promise<{ createdAt: number; endsAt: number } | null>
}

export class DclStreamWatch {
  private sinceCheck = STREAM_CHECK_S
  private sinceSent = 0
  private sinceKey = KEY_CHECK_S
  private last: boolean | null = null
  private checking = false
  private keyChecking = false

  constructor(private deps: StreamWatchDeps) {}

  /** Call every frame with seconds passed. */
  tick(dt: number): void {
    this.sinceCheck += dt
    this.sinceSent += dt
    this.sinceKey += dt
    if (this.sinceCheck >= STREAM_CHECK_S && !this.checking) {
      this.sinceCheck = 0
      if (this.deps.hasDclScreen()) void this.check()
    }
    if (this.sinceKey >= KEY_CHECK_S && !this.keyChecking && this.deps.isStaff() && this.deps.hasDclScreen()) {
      this.sinceKey = 0
      void this.checkKey()
    }
  }

  private async check(): Promise<void> {
    this.checking = true
    try {
      const streams = await this.deps.activeStreams()
      if (streams === null) return
      const live = streamerLive(streams)
      const due = live && this.sinceSent >= STREAM_HEARTBEAT_S
      if ((live !== this.last || due) && this.deps.send('dcl_stream', { live })) {
        this.last = live
        this.sinceSent = 0
      }
    } catch {
      /* the runtime can't say this time */
    } finally {
      this.checking = false
    }
  }

  private async checkKey(): Promise<void> {
    this.keyChecking = true
    try {
      const times = await this.deps.fetchKeyTimes()
      if (times) this.deps.send('dcl_stream_key', times)
    } catch {
      /* not an admin there, or Decentraland is unreachable */
    } finally {
      this.keyChecking = false
    }
  }
}
