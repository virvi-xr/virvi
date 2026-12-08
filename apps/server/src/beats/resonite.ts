import { claimAllowed, type ResoniteBeat } from '@virvixr/shared'
import { config } from '../config.js'
import { CODE_SLOT_MS, claimUrlFor, codeFor, readCodeWay } from './claim-code.js'
import { sceneBeats } from './visitor.js'

/**
 * BEATs in Resonite (LIV-210). Resonite sessions are user-hosted, so worlds cannot be trusted to attest visitor
 * identity directly. Instead the world's Virvi ProtoFlux object polls `/api/resonite/world/state` with its world key,
 * enforces the BEAT's `minPresentSeconds` opt-in attendance timer locally, and displays the rotating 30-second claim
 * code / QR texture (`qrUrl`, loadable directly into a Resonite StaticTexture2D) for the visitor to claim on virvi.io
 * (using their linked wallet or a waiting claim until they link one).
 */
export const resoniteQrUrlFor = (code: string) =>
  `${config.publicUrl.replace(/\/+$/, '')}/api/resonite/beat-qr.png?c=${encodeURIComponent(code)}`

/** The Resonite world's scene's active BEAT right now (running and allowing Resonite claims), or null. */
export async function resoniteWorldBeat(sceneId: string, now = Date.now()): Promise<ResoniteBeat | null> {
  if (!config.beats.enabled) return null
  const at = new Date(now)
  for (const b of await sceneBeats(sceneId, at, ['paid', 'live'], 0)) {
    if (!claimAllowed(b.allowedClaims, 'resonite')) continue
    if (now < b.startsAt.getTime() || now > b.endsAt.getTime()) continue
    const code = codeFor(b.id, now, 'resonite')
    return {
      id: b.id,
      name: b.name,
      imageUrl: b.imageUrl,
      minPresentSeconds: b.minPresentSeconds,
      endsAt: b.endsAt.toISOString(),
      code,
      claimUrl: claimUrlFor(code),
      qrUrl: resoniteQrUrlFor(code),
      refreshInMs: CODE_SLOT_MS - (now % CODE_SLOT_MS),
    }
  }
  return null
}

/** The QR PNG of a fresh Resonite BEAT code's claim link, or null (stale, tampered, or non-Resonite code). */
export async function resoniteBeatQr(code: unknown, now = Date.now()): Promise<Buffer | null> {
  const read = readCodeWay(code, now)
  if (!read || read.way !== 'resonite' || typeof code !== 'string') return null
  const QRCode = (await import('qrcode')).default
  return QRCode.toBuffer(claimUrlFor(code), { margin: 2, width: 384, errorCorrectionLevel: 'M' })
}
