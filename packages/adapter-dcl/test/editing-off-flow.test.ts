import { describe, it, expect, vi } from 'vitest'
import { createEditingFlow, approvalRequestError, type EditingFlowDeps } from '../src/editing-off-flow.js'
import { hudPlan, offPanel, PREVIEW_POLL_MS, PREVIEW_POLL_FOR_MS } from '../src/editing-off.js'
import type { EditingStatus } from '@virvixr/shared'

const UNAPPROVED: EditingStatus = { state: 'off', reason: 'preview_unapproved', preview: true }
const APPROVED: EditingStatus = { state: 'on', role: 'host', editAreas: null, preview: { approvalId: 'a1', expiresAt: '2026-12-13T10:00:00Z' } }
const WAITING = offPanel('preview_unapproved', true)

function harness(start: EditingStatus) {
  let status = start
  let clock = 0
  const timers: { fn: () => void; at: number }[] = []
  const shown: string[] = []
  const d: EditingFlowDeps = {
    plan: () => hudPlan(status, status.state === 'on'),
    signInAgain: vi.fn(async () => {}),
    requestApproval: vi.fn(async () => ({ approveUrl: 'https://virvi.io/pair/preview/ABC' })),
    openUrl: vi.fn(),
    syncUrl: 'https://virvi.io/sync?scene=s1',
    showFull: vi.fn(() => { shown.push('full') }),
    showPanel: vi.fn((p) => { shown.push(p.heading) }),
    showNone: vi.fn(() => { shown.push('none') }),
    warn: vi.fn(),
    notify: vi.fn(),
    schedule: (fn, ms) => {
      const t = { fn, at: clock + ms }
      timers.push(t)
      return () => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1) }
    },
    now: () => clock,
  }
  /** Advance the clock and run due timers (and the promises they start). */
  const advance = async (ms: number) => {
    const until = clock + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > until) break
      timers.shift()
      clock = next.at
      next.fn()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
    clock = until
  }
  return { d, flow: createEditingFlow(d), set: (s: EditingStatus) => { status = s }, advance, shown, timers }
}

describe('editing-off flow', () => {
  it('shows the panel for an off plan and warns once', () => {
    const h = harness(UNAPPROVED)
    h.flow.apply(h.d.plan())
    h.flow.apply(h.d.plan())
    expect(h.d.showPanel).toHaveBeenLastCalledWith(offPanel('preview_unapproved', false))
    expect(h.d.warn).toHaveBeenCalledTimes(1)
  })

  it('Allow editing: asks, opens the approve page, waits, and polls a sign-in every 5 s', async () => {
    const h = harness(UNAPPROVED)
    h.flow.apply(h.d.plan())
    await h.flow.onAction('preview_allow')
    expect(h.d.openUrl).toHaveBeenCalledWith('https://virvi.io/pair/preview/ABC')
    expect(h.d.showPanel).toHaveBeenLastCalledWith(WAITING)
    await h.advance(PREVIEW_POLL_MS - 1)
    expect(h.d.signInAgain).not.toHaveBeenCalled()
    await h.advance(1)
    expect(h.d.signInAgain).toHaveBeenCalledTimes(1)
    // Still unapproved: the waiting panel stays
    expect(h.d.showPanel).toHaveBeenLastCalledWith(WAITING)
    await h.advance(PREVIEW_POLL_MS)
    expect(h.d.signInAgain).toHaveBeenCalledTimes(2)
  })

  it('swaps to the full HUD without a reload once the approval lands, and stops polling', async () => {
    const h = harness(UNAPPROVED)
    h.flow.apply(h.d.plan())
    await h.flow.onAction('preview_allow')
    h.set(APPROVED)
    await h.advance(PREVIEW_POLL_MS)
    expect(h.d.showFull).toHaveBeenCalledWith({ hud: 'full', panel: null, hideRoles: true })
    expect(h.flow.current).toBe('full')
    const calls = (h.d.signInAgain as any).mock.calls.length
    await h.advance(PREVIEW_POLL_MS * 3)
    expect((h.d.signInAgain as any).mock.calls.length).toBe(calls)
  })

  it('gives up after 10 minutes and offers Allow editing again', async () => {
    const h = harness(UNAPPROVED)
    h.flow.apply(h.d.plan())
    await h.flow.onAction('preview_allow')
    await h.advance(PREVIEW_POLL_FOR_MS + PREVIEW_POLL_MS)
    expect(h.d.showPanel).toHaveBeenLastCalledWith(offPanel('preview_unapproved', false))
    expect(h.timers).toHaveLength(0)
    const n = (h.d.signInAgain as any).mock.calls.length
    expect(n).toBeLessThanOrEqual(PREVIEW_POLL_FOR_MS / PREVIEW_POLL_MS)
  })

  it('Open the page again reopens the same approve page', async () => {
    const h = harness(UNAPPROVED)
    h.flow.apply(h.d.plan())
    await h.flow.onAction('preview_allow')
    await h.flow.onAction('preview_reopen')
    expect(h.d.openUrl).toHaveBeenCalledTimes(2)
    expect(h.d.openUrl).toHaveBeenLastCalledWith('https://virvi.io/pair/preview/ABC')
  })

  it('a refused request keeps the panel and says why', async () => {
    const h = harness(UNAPPROVED)
    h.flow.apply(h.d.plan())
    ;(h.d.requestApproval as any).mockRejectedValueOnce(new Error('HTTP 429: {"error":"rate_limited"}'))
    await h.flow.onAction('preview_allow')
    expect(h.d.notify).toHaveBeenCalledWith('Too many requests. Try again in a minute.')
    expect(h.d.openUrl).not.toHaveBeenCalled()
    expect(h.timers).toHaveLength(0)
    expect(approvalRequestError(new Error('HTTP 403: {"error":"guest"}'))).toBe("Couldn't ask for approval. Try again.")
  })

  it('Open Sync & Worlds opens the scene\'s link page; Check again signs in again and re-plans', async () => {
    const h = harness({ state: 'off', reason: 'directory_down', preview: false })
    h.flow.apply(h.d.plan())
    await h.flow.onAction('open_sync')
    expect(h.d.openUrl).toHaveBeenCalledWith('https://virvi.io/sync?scene=s1')
    // The connected handler's open_publish (a placed model's World publish link) is not a panel action
    await h.flow.onAction('open_publish')
    expect(h.d.openUrl).toHaveBeenCalledTimes(1)
    h.set({ state: 'on', role: 'editor', editAreas: null })
    await h.flow.onAction('editing_recheck')
    expect(h.d.signInAgain).toHaveBeenCalledTimes(1)
    expect(h.d.showFull).toHaveBeenCalledWith({ hud: 'full', panel: null, hideRoles: false })
  })

  it('a failed sign-in leaves what shows untouched', async () => {
    const h = harness({ state: 'off', reason: 'directory_down', preview: false })
    h.flow.apply(h.d.plan())
    ;(h.d.signInAgain as any).mockRejectedValueOnce(new Error('offline'))
    await h.flow.onAction('editing_recheck')
    expect(h.d.showPanel).toHaveBeenCalledTimes(1)
    expect(h.flow.current).toBe('off-panel')
  })

  it('an ended approval: signs in again once (overlapping reports share it) and lands on the panel', async () => {
    const h = harness(APPROVED)
    h.flow.apply(h.d.plan())
    expect(h.flow.current).toBe('full')
    h.set(UNAPPROVED)
    h.flow.passEnded()
    h.flow.passEnded()
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(h.d.signInAgain).toHaveBeenCalledTimes(1)
    expect(h.d.showPanel).toHaveBeenLastCalledWith(offPanel('preview_unapproved', false))
    expect(h.flow.current).toBe('off-panel')
  })

  it('a role taken away at a deployed place: the HUD goes', async () => {
    const h = harness({ state: 'on', role: 'editor', editAreas: null })
    h.flow.apply(h.d.plan())
    h.set({ state: 'off', reason: 'no_role', preview: false })
    await h.flow.onAction('editing_recheck')
    expect(h.d.showNone).toHaveBeenCalledTimes(1)
  })
})
