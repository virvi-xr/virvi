import { claimAllowed, type HyperfyBeat } from '@virvixr/shared'
import { config } from '../config.js'
import { CODE_SLOT_MS, claimUrlFor, codeFor, readCodeWay } from './claim-code.js'
import { sceneBeats } from './visitor.js'

/**
 * BEATs in Hyperfy (LIV-193). A Hyperfy world runs the owner's own server, so nothing the world reports can prove who
 * attended. Instead the world's Virvi app shows its visitors the BEAT's rotating code (a Hyperfy code: its own claim way,
 * signed apart from the door's), and a visitor claims on virvi.io with it, signed in there, like a code at the door.
 * The app shows the code to a visitor only after they've been in the world for the BEAT's minimum time; that is the
 * world's word, as the door code is the door's.
 */
export const qrUrlFor = (code: string) => `${config.publicUrl.replace(/\/+$/, '')}/api/hyperfy/beat-qr.png?c=${encodeURIComponent(code)}`

/** The world's scene's BEAT for its visitors now: running (started, not ended), allowing Hyperfy. */
export async function worldBeat(sceneId: string, now = Date.now()): Promise<HyperfyBeat | null> {
  if (!config.beats.enabled) return null
  const at = new Date(now)
  for (const b of await sceneBeats(sceneId, at, ['paid', 'live'], 0)) {
    if (!claimAllowed(b.allowedClaims, 'hyperfy')) continue
    if (now < b.startsAt.getTime() || now > b.endsAt.getTime()) continue
    const code = codeFor(b.id, now, 'hyperfy')
    return {
      id: b.id,
      name: b.name,
      imageUrl: b.imageUrl,
      minPresentSeconds: b.minPresentSeconds,
      endsAt: b.endsAt.toISOString(),
      code,
      claimUrl: claimUrlFor(code),
      qrUrl: qrUrlFor(code),
      refreshInMs: CODE_SLOT_MS - (now % CODE_SLOT_MS),
    }
  }
  return null
}

/** The QR image of a fresh Hyperfy code's claim link, or null (stale, tampered, or a door code). */
export async function worldBeatQr(code: unknown, now = Date.now()): Promise<Buffer | null> {
  const read = readCodeWay(code, now)
  if (!read || read.way !== 'hyperfy' || typeof code !== 'string') return null
  const QRCode = (await import('qrcode')).default
  return QRCode.toBuffer(claimUrlFor(code), { margin: 2, width: 384, errorCorrectionLevel: 'M' })
}
