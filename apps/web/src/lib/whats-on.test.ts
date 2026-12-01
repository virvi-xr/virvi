import { describe, expect, it } from 'vitest'
import { boardSections, boardTime, eventIcs, eventIdFromPath, filterEvents, whenLine, type PublicEvent } from './whats-on'

const NOW = Date.parse('2026-12-05T18:00:00Z')
const ev = (over: Partial<PublicEvent>): PublicEvent => ({ id: 'x', platform: 'decentraland', title: 'T', description: '', startsAt: '2026-12-05T20:00:00Z', endsAt: '2026-12-05T22:00:00Z', imageUrl: null, location: null, url: null, organiser: null, categories: [], attendees: null, source: 's', ...over })

describe("What's on board", () => {
  it('puts what is on now first, most going first, then a section per day', () => {
    const list = [
      ev({ id: 'a', startsAt: '2026-12-05T17:30:00Z', endsAt: '2026-12-05T19:00:00Z', attendees: 2 }),
      ev({ id: 'b', startsAt: '2026-12-05T17:00:00Z', endsAt: '2026-12-05T18:30:00Z', attendees: 9 }),
      ev({ id: 'c', startsAt: '2026-12-05T21:00:00Z' }),
      ev({ id: 'd', startsAt: '2026-12-06T12:00:00Z' }),
      ev({ id: 'e', startsAt: '2026-12-08T12:00:00Z' }),
    ]
    const s = boardSections(list, NOW, 'en-US', 'UTC')
    expect(s.map((x) => [x.title, x.events.map((e) => e.id)])).toEqual([
      ['On now', ['b', 'a']], ['Later today', ['c']], ['Tomorrow', ['d']], ['Tuesday, Dec 8', ['e']],
    ])
  })
  it('times: on now shows what is left; soon shows how soon', () => {
    expect(boardTime(ev({ startsAt: '2026-12-05T17:00:00Z', endsAt: '2026-12-05T18:20:00Z' }), NOW, 'en-US', 'UTC')).toEqual({ big: 'Now', small: '20 min left' })
    expect(boardTime(ev({ startsAt: '2026-12-05T17:00:00Z', endsAt: '2026-12-05T20:00:00Z' }), NOW, 'en-US', 'UTC')).toEqual({ big: 'Now', small: 'until 20:00' })
    expect(boardTime(ev({ startsAt: '2026-12-05T18:45:00Z' }), NOW, 'en-US', 'UTC')).toEqual({ big: '18:45', small: 'in 45 min' })
    expect(boardTime(ev({}), NOW, 'en-US', 'UTC')).toEqual({ big: '20:00', small: 'in 2 h' })
    expect(whenLine(ev({}), 'en-US', 'UTC')).toBe('Sat, Dec 5, 20:00–22:00')
  })
  it('searches title, organiser and place; filters platform', () => {
    const list = [ev({ id: 'a', title: 'Jazz night' }), ev({ id: 'b', organiser: 'DJ Jazzy', platform: 'secondlife' }), ev({ id: 'c', location: 'Club' })]
    expect(filterEvents(list, { q: 'jazz', platform: '' }).map((e) => e.id)).toEqual(['a', 'b'])
    expect(filterEvents(list, { q: 'jazz', platform: 'secondlife' }).map((e) => e.id)).toEqual(['b'])
  })
  it('makes a calendar file, escaped, and reads the id from the path', () => {
    const ics = eventIcs(ev({ id: 'abc', title: 'Rock, roll; more', url: 'https://decentraland.org/jump/?position=1,1', location: 'Mega City' }), 'https://virvi.io/whats-on/abc/', new Date('2026-12-01T00:00:00Z'))
    expect(ics).toContain('SUMMARY:Rock\\, roll\\; more')
    expect(ics).toContain('DTSTART:20261205T200000Z')
    expect(ics).toContain('DTEND:20261205T220000Z')
    expect(ics).toContain('LOCATION:Mega City')
    expect(ics.split('\r\n')[0]).toBe('BEGIN:VCALENDAR')
    expect(eventIdFromPath('/whats-on/0C9A4E5B-1234-4abc-8def-0123456789ab/')).toBe('0c9a4e5b-1234-4abc-8def-0123456789ab')
    expect(eventIdFromPath('/whats-on/_/')).toBeNull()
  })
})

describe('listing a Virvi event', () => {
  it('says where it will show and where Go there leads', async () => {
    const { listingWhere } = await import('./whats-on')
    expect(listingWhere({ platform: 'hyperfy', location: 'Club World', url: 'https://club.virvi.world/' })).toBe('Listed as Hyperfy, at Club World. Go there opens https://club.virvi.world/.')
    expect(listingWhere({ platform: 'other', location: null, url: null })).toBe('Listed as somewhere else. There is no Go there link yet.')
  })
})

describe("What's on spotlight", () => {
  it('lights the busiest event on now, a pictured one before a bare one, or else the next to start', async () => {
    const { spotlightOf } = await import('./whats-on')
    const on = [
      ev({ id: 'quiet', startsAt: '2026-12-05T17:00:00Z', attendees: 1, imageUrl: 'x' }),
      ev({ id: 'bare', startsAt: '2026-12-05T17:00:00Z', attendees: 9 }),
      ev({ id: 'busy', startsAt: '2026-12-05T17:30:00Z', attendees: 9, imageUrl: 'y' }),
    ]
    expect(spotlightOf([...on, ev({ id: 'later' })], NOW)).toEqual({ live: true, events: [on[2], on[1], on[0]] })
    const later = [ev({ id: 'b', startsAt: '2026-12-06T10:00:00Z' }), ev({ id: 'a', startsAt: '2026-12-05T20:00:00Z' })]
    expect(spotlightOf(later, NOW)).toEqual({ live: false, events: [later[1]] })
    expect(spotlightOf([], NOW)).toEqual({ live: false, events: [] })
  })
  it('says how long is left or how soon it starts', async () => {
    const { spotlightTime, progressOf } = await import('./whats-on')
    expect(spotlightTime(ev({ startsAt: '2026-12-05T17:00:00Z', endsAt: '2026-12-05T19:20:00Z' }), NOW)).toBe('1 h 20 min left')
    expect(spotlightTime(ev({ startsAt: '2026-12-05T17:00:00Z', endsAt: '2026-12-05T18:05:00Z' }), NOW)).toBe('Ends in 5 min')
    expect(spotlightTime(ev({ startsAt: '2026-12-05T18:25:00Z' }), NOW)).toBe('Starts in 25 min')
    expect(spotlightTime(ev({ startsAt: '2026-12-06T20:00:00Z' }), NOW, 'en-US', 'UTC')).toBe('Starts tomorrow at 20:00')
    expect(spotlightTime(ev({ startsAt: '2026-12-08T20:00:00Z' }), NOW, 'en-US', 'UTC')).toBe('Starts Tuesday at 20:00')
    expect(progressOf(ev({ startsAt: '2026-12-05T17:00:00Z', endsAt: '2026-12-05T19:00:00Z' }), NOW)).toBe(0.5)
    expect(progressOf(ev({}), NOW)).toBe(0)
    expect(progressOf(ev({ startsAt: '2026-12-05T10:00:00Z', endsAt: '2026-12-05T11:00:00Z' }), NOW)).toBe(1)
  })
  it('lists the facts it knows', async () => {
    const { eventMeta } = await import('./whats-on')
    expect(eventMeta({ location: 'Club Neon', organiser: 'DJ Ali', attendees: 12 })).toBe('Club Neon, by DJ Ali, 12 going')
    expect(eventMeta({ location: null, organiser: null, attendees: 0 })).toBe('')
  })
})
