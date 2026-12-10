/**
 * Open Mic in-world visitor & performer controller for Decentraland (LIV-288).
 * Feeds `OpenMicOverlay` from real-time `open_mic_changed` room broadcasts, fetches performer
 * backstage state for signed-in visitors, ticks the live countdown clock, and handles inline
 * sign-ups, slot cancellation, and backstage replies.
 */
import type { Virvi } from '@virvixr/core'
import { initialOpenMicCard, openMicCardReducer, openMicPublicPageUrl, type OpenMicCardEvent } from './card.js'
import { mountOpenMicOverlay, setOpenMicCard, setOpenMicCardHandler, tickOpenMicOverlay } from './OpenMicOverlay.js'

type Systems = { registerSystem(fn: (dt: number) => void): void }
type Hud = Parameters<typeof mountOpenMicOverlay>[0]

const started = new WeakSet<Virvi>()

export function startSceneOpenMic(
  virvi: Virvi,
  systems: Systems,
  opts: {
    guest: boolean
    defaultStageName?: string
    publicBaseUrl?: string
    hud: Hud
    openUrl: (url: string) => void
  },
): void {
  if (started.has(virvi)) return
  started.add(virvi)

  let card = initialOpenMicCard({
    guest: opts.guest,
    defaultStageName: opts.defaultStageName,
    publicBaseUrl: opts.publicBaseUrl,
  })
  const dispatch = (e: OpenMicCardEvent) => {
    card = openMicCardReducer(card, e)
    setOpenMicCard(card)
  }

  let syncingBackstage = false
  const syncBackstage = () => {
    const sid = card.openMic?.session.id
    if (opts.guest || !sid || syncingBackstage) return
    syncingBackstage = true
    virvi
      .getOpenMicBackstage(sid)
      .then((bs) => dispatch({ type: 'backstage', backstage: bs, nowMs: Date.now() }))
      .catch(() => {})
      .finally(() => { syncingBackstage = false })
  }

  const syncActive = () => {
    virvi
      .getActiveOpenMic()
      .then(({ openMic }) => {
        dispatch({ type: 'snapshot', openMic, nowMs: Date.now() })
        if (openMic) syncBackstage()
      })
      .catch(() => {})
  }

  virvi.onOpenMicChanged((openMic) => {
    dispatch({ type: 'snapshot', openMic, nowMs: Date.now() })
    if (openMic) syncBackstage()
  })

  virvi.onStateChange((state) => {
    if (state === 'connected') syncActive()
  })

  // Drive live 1-second countdown redraws via DCL engine system (DCL has no native setInterval)
  let elapsed = 0
  systems.registerSystem((dt: number) => {
    elapsed += dt
    if (elapsed >= 0.5) {
      elapsed = 0
      if (card.openMic?.liveSlot) tickOpenMicOverlay(Date.now())
    }
  })

  setOpenMicCardHandler((action) => {
    if (action.type === 'toggle_collapse') return dispatch({ type: 'toggle_collapse' })
    if (action.type === 'set_view') {
      dispatch({ type: 'set_view', view: action.view })
      if (action.view === 'backstage') syncBackstage()
      return
    }
    if (action.type === 'draft_stage_name') return dispatch({ type: 'draft_stage_name', value: action.value })
    if (action.type === 'draft_set_title') return dispatch({ type: 'draft_set_title', value: action.value })
    if (action.type === 'step_minutes') return dispatch({ type: 'step_minutes', delta: action.delta })
    if (action.type === 'draft_reply') return dispatch({ type: 'draft_reply', value: action.value })
    if (action.type === 'open_backstage_url') {
      const url = openMicPublicPageUrl(card)
      if (url) opts.openUrl(url)
      return
    }

    const sid = card.openMic?.session.id
    if (!sid || card.busy) return

    if (action.type === 'submit_signup') {
      const stageName = card.stageName.trim()
      if (!stageName) return dispatch({ type: 'note', text: 'Enter a stage name first.', error: true })
      dispatch({ type: 'busy', busy: true })
      dispatch({ type: 'note', text: null })
      virvi
        .signUpOpenMic(sid, {
          stageName,
          setTitle: card.setTitle.trim() || undefined,
          requestedMinutes: card.requestedMinutes,
        })
        .then(() => {
          dispatch({ type: 'note', text: 'Signed up! Open Backstage for cues & OBS key.' })
          syncBackstage()
          syncActive()
        })
        .catch((err: any) => {
          const msg = err?.body?.message || err?.message || 'Could not sign up.'
          dispatch({ type: 'note', text: msg, error: true })
        })
        .finally(() => dispatch({ type: 'busy', busy: false }))
      return
    }

    if (action.type === 'drop_slot') {
      dispatch({ type: 'busy', busy: true })
      virvi
        .cancelOpenMicSlot(sid)
        .then(() => {
          dispatch({ type: 'backstage', backstage: null, nowMs: Date.now() })
          dispatch({ type: 'set_view', view: 'summary' })
          dispatch({ type: 'note', text: 'Slot dropped.' })
          syncActive()
        })
        .catch((err: any) => {
          dispatch({ type: 'note', text: err?.body?.message || err?.message || 'Could not drop slot.', error: true })
        })
        .finally(() => dispatch({ type: 'busy', busy: false }))
      return
    }

    if (action.type === 'start_own_slot') {
      dispatch({ type: 'busy', busy: true })
      dispatch({ type: 'note', text: null })
      virvi
        .startOwnOpenMicSlot(sid)
        .then(() => {
          dispatch({ type: 'note', text: 'You are live on stage!' })
          syncBackstage()
          syncActive()
        })
        .catch((err: any) => {
          dispatch({ type: 'note', text: err?.body?.message || err?.message || 'Could not start set.', error: true })
        })
        .finally(() => dispatch({ type: 'busy', busy: false }))
      return
    }

    if (action.type === 'end_own_slot') {
      dispatch({ type: 'busy', busy: true })
      dispatch({ type: 'note', text: null })
      virvi
        .endOwnOpenMicSlot(sid)
        .then(() => {
          dispatch({ type: 'note', text: 'Set ended. Next performer is up!' })
          syncBackstage()
          syncActive()
        })
        .catch((err: any) => {
          dispatch({ type: 'note', text: err?.body?.message || err?.message || 'Could not end set.', error: true })
        })
        .finally(() => dispatch({ type: 'busy', busy: false }))
      return
    }

    if (action.type === 'send_reply') {
      const text = card.replyDraft.trim()
      if (!text) return
      dispatch({ type: 'busy', busy: true })
      virvi
        .openMicSendMessage(sid, { kind: 'chat', body: text })
        .then(() => {
          dispatch({ type: 'draft_reply', value: '' })
          syncBackstage()
        })
        .catch((err: any) => {
          dispatch({ type: 'note', text: err?.body?.message || err?.message || 'Could not send message.', error: true })
        })
        .finally(() => dispatch({ type: 'busy', busy: false }))
    }
  })

  mountOpenMicOverlay(opts.hud)
  setOpenMicCard(card)
}
