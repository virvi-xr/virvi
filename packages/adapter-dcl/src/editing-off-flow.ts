import { offPanel, PREVIEW_POLL_FOR_MS, PREVIEW_POLL_MS, type HudKind, type HudPlan, type OffPanel } from './editing-off.js'

/**
 * The `sceneId` path once signed in: shows the plan (full HUD, the "Editing is off" panel, or nothing), runs the
 * panel's buttons, and re-plans after every fresh sign-in. No engine here: index.ts supplies the effects.
 */
export type EditingFlowDeps = {
  /** The plan for the current sign-in (hudPlan of virvi.editingStatus). */
  plan: () => HudPlan
  /** virvi.signInAgain(), plus rejoining the room for content when the sign-in left it. Rejects leaving state as it was. */
  signInAgain: () => Promise<void>
  /** POST /api/preview/requests: the dashboard page that approves this preview. */
  requestApproval: () => Promise<{ approveUrl: string }>
  openUrl: (url: string) => void
  /** The dashboard page where this scene's World or parcels are linked. */
  publishUrl: string
  showFull: (plan: HudPlan) => void
  showPanel: (panel: OffPanel) => void
  showNone: () => void
  /** The console line and the one Alerts warning, once per session. */
  warn: (panel: OffPanel) => void
  /** Asking for approval failed: say so (the panel stays). */
  notify: (message: string) => void
  schedule: (fn: () => void, ms: number) => () => void
  now: () => number
}

export type EditingFlow = {
  apply: (plan: HudPlan) => void
  onAction: (action: string) => Promise<void>
  /** A re-sign no longer binds the scene (an approval ended): sign in again once and re-plan. */
  passEnded: () => void
  readonly current: HudKind | null
}

/** Why asking for approval failed, for the Alerts toast. */
export function approvalRequestError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (/^HTTP 429\b/.test(msg)) return 'Too many requests. Try again in a minute.'
  return "Couldn't ask for approval. Try again."
}

export function createEditingFlow(d: EditingFlowDeps): EditingFlow {
  let current: HudKind | null = null
  let warned = false
  let waiting = false
  let approveUrl: string | null = null
  let pollUntil = 0
  let cancelPoll: (() => void) | null = null
  let ending = false

  const stopPoll = () => {
    cancelPoll?.()
    cancelPoll = null
  }

  const apply = (plan: HudPlan) => {
    if (plan.hud === 'full') {
      waiting = false
      stopPoll()
      if (current !== 'full') d.showFull(plan)
      current = 'full'
      return
    }
    if (plan.hud === 'off-panel' && plan.panel) {
      // Still waiting only while the server still says "approval possible"
      const stillWaiting = waiting && plan.panel.button?.action === 'preview_allow'
      if (!stillWaiting) {
        waiting = false
        stopPoll()
      }
      d.showPanel(stillWaiting ? offPanel('preview_unapproved', true) : plan.panel)
      current = 'off-panel'
      if (!warned) {
        warned = true
        d.warn(plan.panel)
      }
      return
    }
    if (plan.hud === 'none') {
      waiting = false
      stopPoll()
      if (current !== 'none') d.showNone()
      current = 'none'
    }
    // 'legacy' never comes from a re-plan of a server that names the editing state: keep what shows
  }

  const recheck = async () => {
    try {
      await d.signInAgain()
    } catch {
      return // nothing changed: keep what shows
    }
    apply(d.plan())
  }

  const tick = () => {
    cancelPoll = d.schedule(() => {
      cancelPoll = null
      if (!waiting) return
      if (d.now() >= pollUntil) {
        // The approval code has expired: back to "Allow editing"
        waiting = false
        apply(d.plan())
        return
      }
      void recheck().then(() => { if (waiting && current === 'off-panel' && !cancelPoll) tick() })
    }, PREVIEW_POLL_MS)
  }

  const onAction = async (action: string) => {
    if (action === 'preview_allow') {
      let url: string
      try {
        url = (await d.requestApproval()).approveUrl
      } catch (err) {
        d.notify(approvalRequestError(err))
        return
      }
      approveUrl = url
      d.openUrl(url)
      waiting = true
      d.showPanel(offPanel('preview_unapproved', true))
      stopPoll()
      pollUntil = d.now() + PREVIEW_POLL_FOR_MS
      tick()
      return
    }
    if (action === 'preview_reopen') {
      if (approveUrl) d.openUrl(approveUrl)
      return
    }
    if (action === 'open_publish') {
      d.openUrl(d.publishUrl)
      return
    }
    if (action === 'editing_recheck') await recheck()
  }

  const passEnded = () => {
    if (ending) return
    ending = true
    void recheck().finally(() => { ending = false })
  }

  return {
    apply,
    onAction,
    passEnded,
    get current() { return current },
  }
}
