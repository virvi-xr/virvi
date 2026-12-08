/** Decentraland's own stream for a scene (LIV-245), as GET /api/scenes/:id/dcl-stream reports it. */
export interface DclStreamState {
  known: boolean
  live: boolean | null
  liveSince: string | null
  endsBy: string | null
  keyEndsAt: string | null
  lastReportAt: string | null
}

const hm = (iso: string, locale?: string, timeZone?: string) => new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
const span = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** "Live for 2 h 10 min. Decentraland stops it at 23:40." / "Off." / "Not seen yet: …". */
export function dclStreamLine(s: DclStreamState | null, now = Date.now(), locale?: string, timeZone?: string): string {
  if (!s || !s.known || s.live === null) return "Virvi hears whether it's on from visitors' scenes in Decentraland: nobody has been there to see it lately."
  if (!s.live) return 'Off: this screen shows its off content or fallback list.'
  const ran = s.liveSince ? `Live for ${span(now - Date.parse(s.liveSince))}.` : 'Live.'
  return s.endsBy ? `${ran} Decentraland stops it at ${hm(s.endsBy, locale, timeZone)}.` : ran
}

/** "Stream key expires Thu, Dec 3, 14:00" (or that it has), or null when Virvi doesn't know. */
export function dclKeyLine(s: DclStreamState | null, now = Date.now(), locale?: string, timeZone?: string): string | null {
  if (!s?.keyEndsAt) return null
  const ends = Date.parse(s.keyEndsAt)
  if (ends <= now) return "The stream key has expired: open the Virvi HUD's Stream tab in-world to generate a new one for OBS."
  return `Stream key expires ${new Date(ends).toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone })}.`
}
