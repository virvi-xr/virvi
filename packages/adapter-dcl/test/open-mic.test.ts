import { describe, it, expect } from 'vitest'
import type { OpenMicConsoleSlot, OpenMicConsoleSnapshot, PublicOpenMicSnapshot } from '@virvixr/shared'
import {
  consoleLiveCountdown,
  HUD_CUES,
  moveSlotInLineup,
  openMicHostError,
  pickActiveOpenMicSession,
  serverClockOffset,
} from '../src/open-mic/host.js'
import {
  initialOpenMicCard,
  openMicCardReducer,
  openMicCardVisible,
  openMicPublicPageUrl,
} from '../src/open-mic/card.js'

const makeSlot = (overrides: Partial<OpenMicConsoleSlot> = {}): OpenMicConsoleSlot => ({
  id: 'slot-1',
  position: 1,
  stageName: 'Luna',
  setTitle: 'Acoustic Set',
  requestedMinutes: 10,
  status: 'queued',
  soundcheckPassed: false,
  liveStartedAt: null,
  liveEndsAt: null,
  pausedRemainingSeconds: null,
  walletAddress: '0xabc',
  approved: true,
  ingestStatus: 'offline',
  hasStreamKey: false,
  privatePreviewUrl: null,
  ...overrides,
})

const makeSnapshot = (overrides: Partial<PublicOpenMicSnapshot> = {}): PublicOpenMicSnapshot => ({
  session: {
    id: 'sess-1',
    seriesId: 'series-1',
    sceneId: 'scene-1',
    title: 'Friday Open Mic',
    description: null,
    status: 'live',
    startsAt: '2026-12-08T02:00:00.000Z',
    endsAt: '2026-12-08T04:00:00.000Z',
    timezone: 'UTC',
    maxSetMinutes: 15,
    minSetMinutes: 3,
    defaultSetMinutes: 10,
    maxSlots: 12,
    requireApproval: false,
    controlMode: 'host_marshalled',
    autoAdvanceGraceSeconds: 60,
    signupOpen: true,
    signupReason: null,
  },
  liveSlot: null,
  upNext: null,
  lineup: [],
  waitlistCount: 0,
  serverNow: '2026-12-08T02:05:00.000Z',
  ...overrides,
})

describe('DCL Open Mic host helpers', () => {
  it('picks live -> soundcheck -> scheduled -> first session', () => {
    expect(pickActiveOpenMicSession([])).toBeNull()
    const ended = { id: 'e', title: 'Old', status: 'ended', startsAt: '', endsAt: '', queuedCount: 0, waitlistCount: 0 }
    const sched = { id: 's', title: 'Next', status: 'scheduled', startsAt: '', endsAt: '', queuedCount: 0, waitlistCount: 0 }
    const sc = { id: 'sc', title: 'SC', status: 'soundcheck', startsAt: '', endsAt: '', queuedCount: 1, waitlistCount: 0 }
    const live = { id: 'l', title: 'Now', status: 'live', startsAt: '', endsAt: '', queuedCount: 2, waitlistCount: 0 }
    expect(pickActiveOpenMicSession([ended, sched, sc, live])?.id).toBe('l')
    expect(pickActiveOpenMicSession([ended, sched, sc])?.id).toBe('sc')
    expect(pickActiveOpenMicSession([ended, sched])?.id).toBe('s')
    expect(pickActiveOpenMicSession([ended])?.id).toBe('e')
  })

  it('reorders active lineup slots cleanly and ignores out-of-bounds moves', () => {
    const slots = [
      makeSlot({ id: 'live', status: 'live', position: 0 }),
      makeSlot({ id: 'a', status: 'on_deck', position: 1 }),
      makeSlot({ id: 'b', status: 'queued', position: 2 }),
      makeSlot({ id: 'c', status: 'waitlist', position: 3 }),
      makeSlot({ id: 'done', status: 'completed', position: 4 }),
    ]
    expect(moveSlotInLineup(slots, 'a', -1)).toBeNull()
    expect(moveSlotInLineup(slots, 'c', 1)).toBeNull()
    expect(moveSlotInLineup(slots, 'live', 1)).toBeNull()
    expect(moveSlotInLineup(slots, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveSlotInLineup(slots, 'b', 1)).toEqual(['a', 'c', 'b'])
  })

  it('computes live countdown aligned with server clock offset', () => {
    const localNow = Date.parse('2026-12-08T02:05:00.000Z')
    const offset = serverClockOffset('2026-12-08T02:05:10.000Z', localNow)
    expect(offset).toBe(10_000)

    const consoleData: OpenMicConsoleSnapshot = {
      crewRole: 'host',
      session: {
        id: 'sess-1',
        seriesId: 'series-1',
        sceneId: 'scene-1',
        title: 'Friday Open Mic',
        status: 'live',
        startsAt: '2026-12-08T02:00:00.000Z',
        endsAt: '2026-12-08T04:00:00.000Z',
        timezone: 'UTC',
        maxSetMinutes: 15,
        minSetMinutes: 3,
        defaultSetMinutes: 10,
        maxSlots: 12,
        requireApproval: false,
      },
      slots: [makeSlot({ id: 'live', status: 'live', liveEndsAt: '2026-12-08T02:05:35.000Z' })],
      messages: [],
      activeIngests: 1,
      maxIngests: 4,
      rtmpIngestUrl: 'rtmp://stream.virvi.io/live',
      serverNow: '2026-12-08T02:05:10.000Z',
    }
    const cd = consoleLiveCountdown(consoleData, offset, localNow)
    expect(cd?.countdown.remainingSeconds).toBe(25)
    expect(cd?.countdown.urgency).toBe('urgent')
    expect(cd?.countdown.label).toBe('00:25')
  })

  it('maps crew errors and exposes all 6 HUD cues', () => {
    expect(HUD_CUES).toHaveLength(6)
    expect(openMicHostError(new Error('HTTP 403 crew_required'), { connected: true })).toContain('Stage crew')
    expect(openMicHostError(new Error('HTTP 401 unauthorized'), { connected: true })).toContain('expired')
    expect(openMicHostError(new Error('network'), { connected: false })).toContain('Disconnected')
  })
})

describe('DCL Open Mic visitor & performer card reducer', () => {
  it('shows card only for active sessions, clamps signup minutes, and builds public URL', () => {
    let s = initialOpenMicCard({ guest: false, defaultStageName: 'DJ Sol', publicBaseUrl: 'https://virvi.io' })
    expect(openMicCardVisible(s)).toBe(false)

    const snap = makeSnapshot()
    s = openMicCardReducer(s, { type: 'snapshot', openMic: snap, nowMs: Date.parse('2026-12-08T02:04:55.000Z') })
    expect(openMicCardVisible(s)).toBe(true)
    expect(s.clockOffsetMs).toBe(5_000)
    expect(s.requestedMinutes).toBe(10)
    expect(openMicPublicPageUrl(s)).toBe('https://virvi.io/open-mic/sess-1')

    s = openMicCardReducer(s, { type: 'step_minutes', delta: 100 })
    expect(s.requestedMinutes).toBe(15)
    s = openMicCardReducer(s, { type: 'step_minutes', delta: -100 })
    expect(s.requestedMinutes).toBe(3)

    s = openMicCardReducer(s, { type: 'toggle_collapse' })
    expect(s.collapsed).toBe(true)

    const ended = makeSnapshot({ session: { ...snap.session, status: 'ended' } })
    s = openMicCardReducer(s, { type: 'snapshot', openMic: ended, nowMs: Date.now() })
    expect(openMicCardVisible(s)).toBe(false)
  })
})
