import { describe, it, expect, vi } from 'vitest'
import type { OpenMicConsoleSnapshot } from '@virvixr/shared'
import { formatIsoTime, parseIsoTime } from '../src/iso-time.js'
import { hudModel, initialUi, moveOpenMicSlot, pickOpenMicSession } from '../src/hud/model.js'
import { HudView, type HudActions, type UiHost, type UiNode } from '../src/hud/view.js'
import { VirviApi } from '../src/virvi-api.js'

const sampleConsole = (nowIso = '2026-12-08T02:05:00.000Z'): OpenMicConsoleSnapshot => ({
  crewRole: 'host',
  session: {
    id: 'sess-1',
    seriesId: 'series-1',
    sceneId: 'scene-1',
    title: 'Club Open Mic',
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
  slots: [
    {
      id: 'slot-live',
      position: 1,
      stageName: 'MC Nova',
      setTitle: 'Live Set',
      requestedMinutes: 10,
      status: 'live',
      soundcheckPassed: true,
      liveStartedAt: '2026-12-08T02:00:00.000Z',
      liveEndsAt: '2026-12-08T02:06:30.000Z',
      pausedRemainingSeconds: null,
      walletAddress: '0x1',
      approved: true,
      ingestStatus: 'live',
      hasStreamKey: true,
      privatePreviewUrl: null,
    },
    {
      id: 'slot-2',
      position: 2,
      stageName: 'Aria',
      setTitle: null,
      requestedMinutes: 5,
      status: 'on_deck',
      soundcheckPassed: true,
      liveStartedAt: null,
      liveEndsAt: null,
      pausedRemainingSeconds: null,
      walletAddress: '0x2',
      approved: true,
      ingestStatus: 'testing',
      hasStreamKey: true,
      privatePreviewUrl: null,
    },
    {
      id: 'slot-3',
      position: 3,
      stageName: 'Kairo',
      setTitle: null,
      requestedMinutes: 8,
      status: 'waitlist',
      soundcheckPassed: false,
      liveStartedAt: null,
      liveEndsAt: null,
      pausedRemainingSeconds: null,
      walletAddress: '0x3',
      approved: false,
      ingestStatus: 'offline',
      hasStreamKey: false,
      privatePreviewUrl: null,
    },
  ],
  messages: [
    {
      id: 'msg-1',
      slotId: 'slot-2',
      senderName: 'Stage Crew',
      senderRole: 'host',
      kind: 'cue',
      cueCode: 'up_next',
      body: "You're up next",
      createdAt: '2026-12-08T02:04:00.000Z',
    },
  ],
  activeIngests: 2,
  maxIngests: 4,
  rtmpIngestUrl: 'rtmp://stream.virvi.io/live',
  serverNow: nowIso,
})

function fakeHost(): { host: UiHost; roots: UiNode[]; findButton: (label: string) => UiNode | undefined } {
  const roots: UiNode[] = []
  const host: UiHost = {
    create(_type, data = {}) {
      const node: UiNode = {
        ...data,
        children: [],
        add(c) { this.children!.push(c) },
        remove(c) { this.children = this.children!.filter((x) => x !== c) },
      }
      return node
    },
    add(n) { if (!roots.includes(n)) roots.push(n) },
    remove(n) { const i = roots.indexOf(n); if (i >= 0) roots.splice(i, 1) },
  }
  const walk = (nodes: UiNode[]): UiNode[] =>
    nodes.flatMap((n) => [n, ...walk(n.children ?? [])])
  return {
    host,
    roots,
    findButton: (label: string) =>
      walk(roots).find((n) => typeof n.onPointerDown === 'function' && n.children?.some((c) => c.value === label)),
  }
}

describe('Hyperfy Open Mic HUD', () => {
  it('round-trips formatIsoTime and parseIsoTime without Date', () => {
    for (const iso of [
      '1970-01-01T00:00:00.000Z',
      '2024-02-29T23:59:59.999Z',
      '2026-12-08T04:15:30.250Z',
    ]) {
      const ms = parseIsoTime(iso)
      expect(Number.isFinite(ms)).toBe(true)
      expect(formatIsoTime(ms)).toBe(iso)
    }
  })

  it('picks active Open Mic session and reorders movable slots', () => {
    const sess = [
      { id: '1', title: 'Old', status: 'ended', startsAt: '', endsAt: '', queuedCount: 0, waitlistCount: 0 },
      { id: '2', title: 'SC', status: 'soundcheck', startsAt: '', endsAt: '', queuedCount: 1, waitlistCount: 0 },
      { id: '3', title: 'Live', status: 'live', startsAt: '', endsAt: '', queuedCount: 2, waitlistCount: 0 },
    ]
    expect(pickOpenMicSession(sess)?.id).toBe('3')
    expect(moveOpenMicSlot(sampleConsole().slots, 'slot-3', -1)).toEqual(['slot-3', 'slot-2'])
    expect(moveOpenMicSlot(sampleConsole().slots, 'slot-2', -1)).toBeNull()
  })

  it('builds Open Mic view model and dispatches HudView actions', () => {
    const consoleData = sampleConsole()
    const vm = hudModel({
      pairing: { status: 'linked', sceneId: 'scene-1', displayName: 'Host' },
      edit: { mode: 'move', lock: 'free', snap: false, dragging: false, dirty: false, saving: false, prompt: false, selectedKey: null, selectedName: null, values: null },
      plan: [],
      scene: null,
      alerts: [],
      now: parseIsoTime('2026-12-08T02:05:00.000Z'),
      ui: {
        ...initialUi(),
        panel: 'open_mic',
        openMicSessions: [{ id: 'sess-1', title: 'Club Open Mic', status: 'live', startsAt: '', endsAt: '', queuedCount: 2, waitlistCount: 1 }],
        openMicConsole: consoleData,
        openMicCueTargetSlotId: 'slot-2',
      },
    })

    expect(vm.openMic.session?.title).toBe('Club Open Mic')
    expect(vm.openMic.live?.stageName).toBe('MC Nova')
    expect(vm.openMic.live?.countdown.label).toBe('01:30')
    expect(vm.openMic.live?.countdown.urgency).toBe('warning')
    expect(vm.openMic.lineup).toHaveLength(2)
    expect(vm.openMic.cueTargetLabel).toBe('Aria')

    const { host, findButton } = fakeHost()
    const calls: string[] = []
    const act = {
      openMicTimer: (a: string, m?: number) => calls.push(`timer:${a}:${m ?? ''}`),
      openMicGoLive: (id: string) => calls.push(`golive:${id}`),
      openMicSendCue: (code: string) => calls.push(`cue:${code}`),
      openMicSessionStatus: (st: string) => calls.push(`status:${st}`),
      openMicControlMode: (mode: string) => calls.push(`mode:${mode}`),
    } as unknown as HudActions
    const view = new HudView(host, act)
    view.render(vm)

    expect(vm.openMic.session?.controlMode).toBe('host_marshalled')
    expect(vm.openMic.session?.controlModeLabel).toBe('Host Mode')

    findButton('+2m')?.onPointerDown?.()
    findButton('Cut Live')?.onPointerDown?.()
    findButton('Audio OK')?.onPointerDown?.()
    findButton('Switch: Self-Service')?.onPointerDown?.()
    findButton('End Show')?.onPointerDown?.()
    expect(calls).toEqual(['timer:extend:2', 'golive:slot-2', 'cue:audio_good', 'mode:self_service', 'status:ended'])
  })

  it('calls Open Mic endpoints via VirviApi with scene pass', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = []
    const fakeFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      calls.push({ url, method: init?.method, body: init?.body })
      return { ok: true, status: 200, json: async () => ({ sessions: [], ok: true }) }
    })
    const api = new VirviApi({
      feedUrl: 'https://api.virvi.io',
      fetch: fakeFetch as any,
      getPass: () => 'pass-123',
      onAuthFailure: async () => false,
    })

    await api.listOpenMic('scene-1')
    await api.openMicGoLive('sess-1', 'slot-1')
    await api.openMicTimer('sess-1', 'extend', 5)
    await api.openMicSendMessage('sess-1', { kind: 'cue', cueCode: 'wrap_up', slotId: 'slot-1' })
    await api.setOpenMicControlMode('series-1', 'self_service')

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://api.virvi.io/api/scenes/scene-1/open-mic',
      'POST https://api.virvi.io/api/open-mic/sessions/sess-1/slots/slot-1/go-live',
      'POST https://api.virvi.io/api/open-mic/sessions/sess-1/timer',
      'POST https://api.virvi.io/api/open-mic/sessions/sess-1/messages',
      'PATCH https://api.virvi.io/api/open-mic/series/series-1',
    ])
    expect(JSON.parse(calls[2].body!)).toEqual({ action: 'extend', minutes: 5 })
    expect(JSON.parse(calls[4].body!)).toEqual({ controlMode: 'self_service' })
  })
})
