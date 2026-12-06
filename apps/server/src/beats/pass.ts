import { BEAT_PASS_PREFIX } from '@virvixr/shared'
import { same, sign } from './claim-code.js'

/**
 * A BEAT pass (LIV-181): the QR code an attendee without a wallet shows at the door, from their own virvi.io page.
 * It names their account, signed, and changes every minute (a screenshot shared on stops working within about two),
 * so staff scanning it claim for the account: to its first wallet, or waiting for one.
 */
export const PASS_SLOT_MS = 60_000
export const PASS_GRACE_SLOTS = 1
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CANONICAL_UINT = /^(0|[1-9]\d*)$/

export function passFor(userId: string, now = Date.now()): string {
  const slot = Math.floor(now / PASS_SLOT_MS)
  return `${BEAT_PASS_PREFIX}${userId}.${slot}.${sign(`pass:${userId}:${slot}`)}`
}

/** The account a fresh pass is for; null when it isn't a pass, is tampered with, or is too old. */
export function readPass(code: unknown, now = Date.now()): string | null {
  if (typeof code !== 'string' || !code.trim().startsWith(BEAT_PASS_PREFIX)) return null
  const parts = code.trim().slice(BEAT_PASS_PREFIX.length).split('.')
  if (parts.length !== 3) return null
  const [userId, slotText, sig] = parts
  if (!UUID.test(userId ?? '') || !slotText || !CANONICAL_UINT.test(slotText) || !sig) return null
  const slot = Number(slotText)
  if (!Number.isSafeInteger(slot)) return null
  const current = Math.floor(now / PASS_SLOT_MS)
  if (slot > current || current - slot > PASS_GRACE_SLOTS) return null
  return same(sig, sign(`pass:${userId}:${slot}`)) ? userId : null
}

/** The signed-in person's pass as a QR code. */
export async function passQr(userId: string, now = Date.now()): Promise<{ svg: string; refreshInMs: number }> {
  const QRCode = (await import('qrcode')).default
  const svg = await QRCode.toString(passFor(userId, now), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
  return { svg, refreshInMs: PASS_SLOT_MS - (now % PASS_SLOT_MS) }
}
