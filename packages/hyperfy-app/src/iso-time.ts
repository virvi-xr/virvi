/**
 * Milliseconds since the epoch for the server's timestamps, without Date: Hyperfy's script sandbox gives Date only
 * `now`. Accepts exactly the shape `toISOString` emits, 'YYYY-MM-DDTHH:MM:SS.sssZ' (the millis are optional);
 * anything else, including an impossible date, is NaN.
 */
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/

const DAY_MS = 86_400_000

/** Days from 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's days_from_civil). */
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y
  const era = Math.floor(yy / 400)
  const yoe = yy - era * 400
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146_097 + doe - 719_468
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

export function parseIsoTime(s: unknown): number {
  if (typeof s !== 'string') return NaN
  const m = ISO.exec(s)
  if (!m) return NaN
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number)
  const ms = m[7] ? Number(m[7]) : 0
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || sec > 59) return NaN
  const days = mo === 2 && isLeap(y) ? 29 : MONTH_DAYS[mo - 1]
  if (d < 1 || d > days) return NaN
  return daysFromCivil(y, mo, d) * DAY_MS + ((h * 60 + mi) * 60 + sec) * 1000 + ms
}

/** Formats epoch ms as 'YYYY-MM-DDTHH:MM:SS.sssZ' without `new Date` (safe in Hyperfy's SES sandbox). */
export function formatIsoTime(ms: number): string {
  const total = Math.floor(ms)
  const z = Math.floor(total / DAY_MS) + 719_468
  const era = Math.floor((z >= 0 ? z : z - 146_096) / 146_097)
  const doe = z - era * 146_097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365)
  const y = yoe + era * 400
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const mo = mp + (mp < 10 ? 3 : -9)
  const year = y + (mo <= 2 ? 1 : 0)
  const rem = ((total % DAY_MS) + DAY_MS) % DAY_MS
  const h = Math.floor(rem / 3_600_000)
  const mi = Math.floor((rem % 3_600_000) / 60_000)
  const sec = Math.floor((rem % 60_000) / 1000)
  const frac = rem % 1000
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  return `${pad(year, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(sec)}.${pad(frac, 3)}Z`
}
