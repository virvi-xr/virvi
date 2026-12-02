import { describe, it, expect } from 'vitest'
import {
  eventLiveHref,
  eventReportHref,
  formatReportMarkdown,
  initialEventId,
  isOngoing,
  isStartingSoon,
  liveConsoleBannerEvent,
  parseEventDetailTab,
  type EventReport,
} from './command-center'

const now = Date.parse('2026-11-17T12:00:00Z')
const ev = (id: string, startTime: string | null, endTime: string | null, createdAt = '2026-11-01T00:00:00Z') => ({
  id,
  name: `Event ${id}`,
  startTime,
  endTime,
  createdAt,
})

describe('Command Center opening event', () => {
  it('counts an event as live between its start and end', () => {
    expect(isOngoing(ev('a', '2026-11-17T11:00:00Z', '2026-11-17T13:00:00Z'), now)).toBe(true)
    expect(isOngoing(ev('b', '2026-11-17T13:00:00Z', '2026-11-17T14:00:00Z'), now)).toBe(false)
    expect(isOngoing(ev('c', '2026-11-17T09:00:00Z', '2026-11-17T11:00:00Z'), now)).toBe(false)
    expect(isOngoing(ev('d', null, null), now)).toBe(false)
  })

  it('counts an event with no end as live only for its first day', () => {
    expect(isOngoing(ev('a', '2026-11-17T02:00:00Z', null), now)).toBe(true)
    expect(isOngoing(ev('b', '2026-11-15T12:00:00Z', null), now)).toBe(false)
  })

  it('opens the longest-running live event, earliest created on a tie', () => {
    const events = [
      ev('later', '2026-11-17T11:00:00Z', '2026-11-17T20:00:00Z'),
      ev('tie-newer', '2026-11-17T10:00:00Z', '2026-11-17T20:00:00Z', '2026-11-05T00:00:00Z'),
      ev('tie-older', '2026-11-17T10:00:00Z', '2026-11-17T20:00:00Z', '2026-11-02T00:00:00Z'),
      ev('ended', '2026-11-17T01:00:00Z', '2026-11-17T02:00:00Z'),
    ]
    expect(initialEventId(events, null, now)).toBe('tie-older')
  })

  it('opens nothing when no event is live', () => {
    expect(initialEventId([ev('soon', '2026-11-18T00:00:00Z', null)], null, now)).toBe('')
    expect(initialEventId([], null, now)).toBe('')
  })

  it('opens the event the link names, over the live one, if the account has it', () => {
    const events = [ev('live', '2026-11-17T11:00:00Z', '2026-11-17T13:00:00Z'), ev('past', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z')]
    expect(initialEventId(events, 'past', now)).toBe('past')
    expect(initialEventId(events, 'someone-elses', now)).toBe('live')
  })
})

describe('Live Console header shortcut & tabs (IA-4)', () => {
  it('detects events starting within 2 hours', () => {
    expect(isStartingSoon(ev('soon', '2026-11-17T13:30:00Z', '2026-11-17T15:00:00Z'), now)).toBe(true)
    expect(isStartingSoon(ev('exact', '2026-11-17T14:00:00Z', '2026-11-17T15:00:00Z'), now)).toBe(true)
    expect(isStartingSoon(ev('later', '2026-11-17T14:01:00Z', '2026-11-17T15:00:00Z'), now)).toBe(false)
    expect(isStartingSoon(ev('live', '2026-11-17T11:30:00Z', '2026-11-17T13:00:00Z'), now)).toBe(false)
  })

  it('prefers live events over starting-soon events in the header shortcut', () => {
    const soon = ev('soon', '2026-11-17T12:30:00Z', '2026-11-17T14:00:00Z')
    const live = ev('live', '2026-11-17T11:30:00Z', '2026-11-17T13:00:00Z')
    expect(liveConsoleBannerEvent([soon, live], now)).toEqual({ event: live, state: 'live' })
    expect(liveConsoleBannerEvent([soon], now)).toEqual({ event: soon, state: 'starting_soon' })
    expect(liveConsoleBannerEvent([ev('far', '2026-11-18T12:00:00Z', null)], now)).toBeNull()
  })

  it('parses event detail tabs and formats canonical hrefs', () => {
    expect(parseEventDetailTab('live')).toBe('live')
    expect(parseEventDetailTab('report')).toBe('report')
    expect(parseEventDetailTab('other')).toBe('overview')
    expect(eventLiveHref('e1')).toBe('/events?id=e1&tab=live')
    expect(eventReportHref('e1', '/demo')).toBe('/demo/events?id=e1&tab=report')
  })

  it('formats a clean shareable Markdown post-event report', () => {
    const report: EventReport = {
      event: { id: 'e1', name: 'Neon Launch', description: null, startTime: '2026-11-17T10:00:00Z', endTime: '2026-11-17T12:00:00Z', timezone: 'UTC' },
      windowReady: true,
      spaces: [{ id: 's1', name: 'Main Gallery' }],
      hasAdSpaces: false,
      attendance: { locations: 1, visitors: 42, verifiedVisitors: 30, peakConcurrent: 18, avgSecondsPresent: 600, byLocation: [{ location: 'Main Gallery', visitors: 42 }] },
      rewards: { beatClaims: 25, dropClaims: 14, rafflesDrawn: 1, raffleWinners: 3 },
      ads: { impressions: 120, verifiedImpressions: 90 },
    }
    const md = formatReportMarkdown(report)
    expect(md).toContain('# Neon Launch — Event Report')
    expect(md).toContain('Unique visitors:** 42 (30 verified wallets)')
    expect(md).toContain('BEATs claimed:** 25')
    expect(md).toContain('Drops claimed:** 14')
    expect(md).toContain('Raffles drawn:** 1 (3 winners)')
    expect(md).toContain('Ad impressions:** 120 (90 verified)')
  })
})
