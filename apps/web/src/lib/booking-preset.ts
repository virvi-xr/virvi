export type BookingElement = { id: string; name: string } & (
  | { type: 'video'; liveSrc: string; enableLiveStream: boolean }
  | { type: 'image'; textureSrc: string }
)

export interface BookingPreset {
  id: string
  title: string
  venueName: string
  startsAt: string
  endsAt: string
  liveFrom: string
  liveUntil: string
  active: boolean
  elements: BookingElement[]
}

export type BookingElementPatch = { textureSrc: string } | { liveSrc?: string; enableLiveStream?: boolean }

export function bookingPresetHref(bookingId: string): string {
  return `/virvi-cities/?booking=${encodeURIComponent(bookingId)}`
}

/** Only send fields the renter changed. A feed toggle must leave another crew member's URL alone. */
export function bookingChanges(element: BookingElement, source: string, enabled: boolean): BookingElementPatch | null {
  const url = source.trim()
  if (element.type === 'image') return url === element.textureSrc ? null : { textureSrc: url }
  const patch: BookingElementPatch = {}
  if (url !== element.liveSrc) patch.liveSrc = url
  if (enabled !== element.enableLiveStream) patch.enableLiveStream = enabled
  return Object.keys(patch).length ? patch : null
}
