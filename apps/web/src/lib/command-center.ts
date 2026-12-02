// Which event the Live Console opens on, header shortcut rules, and Post-Event Report formatting (IA-4 / LIV-263).

export type PickableEvent = {
  id: string
  name?: string
  startTime?: string | null
  endTime?: string | null
  createdAt?: string | null
}

export type EventDetailTab = 'overview' | 'live' | 'report'

export interface EventReport {
  event: {
    id: string
    name: string
    description: string | null
    startTime: string | null
    endTime: string | null
    timezone: string | null
  }
  windowReady: boolean
  spaces: Array<{ id: string; name: string }>
  hasAdSpaces: boolean
  attendance: {
    locations: number
    visitors: number
    verifiedVisitors: number
    peakConcurrent: number
    avgSecondsPresent: number
    byLocation: Array<{ location: string; visitors: number }>
  }
  rewards: {
    beatClaims: number
    dropClaims: number
    rafflesDrawn: number
    raffleWinners: number
  }
  ads: {
    impressions: number
    verifiedImpressions: number
  }
}

/** An event with a start but no end counts as live only for its first day, so an old event nobody closed can't keep winning. */
export const OPEN_ENDED_LIVE_MS = 24 * 60 * 60 * 1000

/** Header "Live Now / Open Console" shortcut appears when an event starts within 2 hours. */
export const STARTING_SOON_MS = 2 * 60 * 60 * 1000

/** Live right now: its start has passed and its end hasn't (or it has no end and started within the last day). */
export function isOngoing(e: PickableEvent, now = Date.now()): boolean {
  const start = e.startTime ? Date.parse(e.startTime) : NaN
  if (Number.isNaN(start) || start > now) return false
  const end = e.endTime ? Date.parse(e.endTime) : NaN
  return Number.isNaN(end) ? now - start <= OPEN_ENDED_LIVE_MS : end >= now
}

/** Starting within the next 2 hours. */
export function isStartingSoon(e: PickableEvent, now = Date.now()): boolean {
  const start = e.startTime ? Date.parse(e.startTime) : NaN
  if (Number.isNaN(start)) return false
  return start > now && start - now <= STARTING_SOON_MS
}

/**
 * The event to open: the one the link names if the account has it, otherwise the longest-running live event
 * (earliest start, then earliest created), otherwise none ('').
 */
export function initialEventId(events: PickableEvent[], linked: string | null, now = Date.now()): string {
  if (linked && events.some((e) => e.id === linked)) return linked
  const time = (iso?: string | null) => (iso ? Date.parse(iso) : Infinity)
  const live = events.filter((e) => isOngoing(e, now))
    .sort((a, b) => time(a.startTime) - time(b.startTime) || time(a.createdAt) - time(b.createdAt))
  return live[0]?.id ?? ''
}

/**
 * Header shortcut event: prefers a live event right now, otherwise the soonest event starting within 2 hours.
 */
export function liveConsoleBannerEvent<T extends PickableEvent>(
  events: T[],
  now = Date.now(),
): { event: T; state: 'live' | 'starting_soon' } | null {
  const time = (iso?: string | null) => (iso ? Date.parse(iso) : Infinity)
  const live = events
    .filter((e) => isOngoing(e, now))
    .sort((a, b) => time(a.startTime) - time(b.startTime) || time(a.createdAt) - time(b.createdAt))
  if (live[0]) return { event: live[0], state: 'live' }

  const soon = events
    .filter((e) => isStartingSoon(e, now))
    .sort((a, b) => time(a.startTime) - time(b.startTime) || time(a.createdAt) - time(b.createdAt))
  if (soon[0]) return { event: soon[0], state: 'starting_soon' }

  return null
}

/** Canonical hrefs for an event's Overview, Live Console, and Post-Event Report tabs. */
export const eventOverviewHref = (eventId: string, prefix = '') =>
  `${prefix}/events?id=${encodeURIComponent(eventId)}`

export const eventLiveHref = (eventId: string, prefix = '') =>
  `${prefix}/events?id=${encodeURIComponent(eventId)}&tab=live`

export const eventReportHref = (eventId: string, prefix = '') =>
  `${prefix}/events?id=${encodeURIComponent(eventId)}&tab=report`

export function parseEventDetailTab(raw: string | null | undefined): EventDetailTab {
  if (raw === 'live' || raw === 'report') return raw
  return 'overview'
}

/** Format a shareable Markdown summary of a Post-Event Report for sponsors and collaborators. */
export function formatReportMarkdown(report: EventReport): string {
  const lines: string[] = [`# ${report.event.name} — Event Report`, '']
  if (report.event.startTime || report.event.endTime) {
    const start = report.event.startTime ? new Date(report.event.startTime).toUTCString() : 'TBD'
    const end = report.event.endTime ? new Date(report.event.endTime).toUTCString() : 'TBD'
    lines.push(`- **Window:** ${start} – ${end}`)
  }
  if (report.spaces.length > 0) {
    lines.push(`- **Linked spaces:** ${report.spaces.map((s) => s.name).join(', ')}`)
  }
  lines.push(
    '',
    '## Summary',
    `- **Unique visitors:** ${report.attendance.visitors} (${report.attendance.verifiedVisitors} verified wallets)`,
    `- **Peak concurrency:** ${report.attendance.peakConcurrent}`,
    `- **BEATs claimed:** ${report.rewards.beatClaims}`,
    `- **Drops claimed:** ${report.rewards.dropClaims}`,
    `- **Raffles drawn:** ${report.rewards.rafflesDrawn} (${report.rewards.raffleWinners} winners)`,
    `- **Ad impressions:** ${report.ads.impressions} (${report.ads.verifiedImpressions} verified)`,
  )
  if (report.attendance.byLocation.length > 0) {
    lines.push('', '## Visitors by space')
    for (const loc of report.attendance.byLocation) {
      lines.push(`- ${loc.location}: ${loc.visitors}`)
    }
  }
  return lines.join('\n')
}
