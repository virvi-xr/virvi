/**
 * Decentraland right-column Open Mic Visitor & Performer Card (LIV-288).
 * Stacks cleanly inside `CardColumn` alongside Raffle and BEAT cards.
 * - Audience sees who is live on stage, live server-synced countdown, Up Next, and 1-click Sign Up.
 * - Performers see their slot position/status, soundcheck badge, crew cues, backstage reply, OBS key link, and Drop Slot.
 */
import ReactEcs, { UiEntity, Label, Input } from '@dcl/sdk/react-ecs'
import { Color4 } from '@dcl/sdk/math'
import { formatOpenMicCountdown } from '@virvixr/shared'
import { addColumnCard, CARD_GAP, mountCardColumn } from '../card-column.js'
import { markHudPress } from '../hud/press.js'
import { plainText } from '../raffle/card.js'
import { initialOpenMicCard, openMicCardVisible, type OpenMicCardState } from './card.js'
import { SESSION_STATUS_LABEL, SLOT_STATUS_LABEL } from './host.js'

export type OpenMicOverlayAction =
  | { type: 'toggle_collapse' }
  | { type: 'set_view'; view: OpenMicCardState['view'] }
  | { type: 'draft_stage_name'; value: string }
  | { type: 'draft_set_title'; value: string }
  | { type: 'step_minutes'; delta: number }
  | { type: 'submit_signup' }
  | { type: 'drop_slot' }
  | { type: 'start_own_slot' }
  | { type: 'end_own_slot' }
  | { type: 'draft_reply'; value: string }
  | { type: 'send_reply' }
  | { type: 'open_backstage_url' }

const C = {
  bg: Color4.create(0.08, 0.08, 0.13, 0.94),
  panel: Color4.create(0.13, 0.13, 0.2, 0.95),
  btn: Color4.create(0.22, 0.23, 0.34, 1),
  accent: Color4.create(0.42, 0.34, 0.92, 1),
  live: Color4.create(0.86, 0.19, 0.28, 1),
  ok: Color4.create(0.16, 0.62, 0.38, 1),
  warn: Color4.create(0.82, 0.56, 0.1, 1),
  danger: Color4.create(0.75, 0.2, 0.22, 1),
  text: Color4.White(),
  dim: Color4.create(0.72, 0.75, 0.84, 1),
  warnText: Color4.create(1, 0.84, 0.4, 1),
  urgentText: Color4.create(1, 0.52, 0.52, 1),
  okText: Color4.create(0.45, 0.92, 0.66, 1),
}

let cardState: OpenMicCardState = initialOpenMicCard({ guest: true })
let onAction: ((action: OpenMicOverlayAction) => void) | null = null
let tickMs = Date.now()

export function setOpenMicCard(next: OpenMicCardState): void {
  cardState = next
}

export function setOpenMicCardHandler(handler: ((action: OpenMicOverlayAction) => void) | null): void {
  onAction = handler
}

export function tickOpenMicOverlay(nowMs: number): void {
  tickMs = nowMs
}

function fire(action: OpenMicOverlayAction): void {
  markHudPress()
  onAction?.(action)
}

function CardBtn(props: { label: string; onPress: () => void; color?: Color4; width?: number | `${number}%`; height?: number; disabled?: boolean }) {
  return (
    <UiEntity
      uiTransform={{
        width: props.width ?? 'auto',
        height: props.height ?? 26,
        padding: { left: 8, right: 8 },
        justifyContent: 'center',
        alignItems: 'center',
      }}
      uiBackground={{ color: props.disabled ? C.panel : (props.color ?? C.btn) }}
      onMouseDown={() => { if (!props.disabled) props.onPress() }}
    >
      <Label value={props.label} fontSize={10} color={props.disabled ? C.dim : C.text} textWrap="nowrap" />
    </UiEntity>
  )
}

function countdownColor(urgency: string): Color4 {
  if (urgency === 'urgent' || urgency === 'overtime') return C.urgentText
  if (urgency === 'warning') return C.warnText
  return C.okText
}

function OpenMicCard() {
  if (!openMicCardVisible(cardState) || !cardState.openMic) return null
  const { session, liveSlot, upNext, lineup, waitlistCount } = cardState.openMic
  const mySlot = cardState.backstage?.mySlot ?? null
  const cd = liveSlot ? formatOpenMicCountdown(liveSlot.liveEndsAt, liveSlot.pausedRemainingSeconds, tickMs + cardState.clockOffsetMs) : null
  const statusLabel = SESSION_STATUS_LABEL[session.status] ?? session.status

  if (cardState.collapsed) {
    const pillText = liveSlot
      ? `OPEN MIC · ${plainText(liveSlot.stageName).slice(0, 14)}${cd ? ` · ${cd.label}` : ''}`
      : `OPEN MIC · ${statusLabel} (${lineup.length})`
    return (
      <UiEntity
        uiTransform={{ width: 256, height: 32, padding: { left: 10, right: 10 }, margin: { top: CARD_GAP }, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
        uiBackground={{ color: C.bg }}
        onMouseDown={() => fire({ type: 'toggle_collapse' })}
      >
        <Label value={pillText} fontSize={10} color={liveSlot ? C.okText : C.text} textAlign="middle-left" uiTransform={{ width: '85%', height: 24 }} />
        <Label value="+" fontSize={12} color={C.dim} uiTransform={{ width: '15%', height: 24 }} />
      </UiEntity>
    )
  }

  const recentMsgs = (cardState.backstage?.messages ?? []).slice(-3)
  const latestCue = [...(cardState.backstage?.messages ?? [])].reverse().find((m) => m.kind === 'cue') ?? null

  return (
    <UiEntity
      uiTransform={{ width: 288, padding: 10, margin: { top: CARD_GAP }, flexDirection: 'column' }}
      uiBackground={{ color: C.bg }}
    >
      {/* Header */}
      <UiEntity uiTransform={{ width: '100%', height: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <UiEntity
            uiTransform={{ padding: { left: 6, right: 6 }, height: 18, justifyContent: 'center', alignItems: 'center', margin: { right: 6 } }}
            uiBackground={{ color: session.status === 'live' ? C.live : session.status === 'soundcheck' ? C.warn : C.accent }}
          >
            <Label value={statusLabel.toUpperCase()} fontSize={10} color={C.text} textWrap="nowrap" />
          </UiEntity>
          <Label value={plainText(session.title).slice(0, 22)} fontSize={11} color={C.text} textAlign="middle-left" uiTransform={{ width: 150, height: 20 }} />
        </UiEntity>
        <UiEntity
          uiTransform={{ width: 22, height: 20, justifyContent: 'center', alignItems: 'center' }}
          onMouseDown={() => fire({ type: 'toggle_collapse' })}
        >
          <Label value="—" fontSize={11} color={C.dim} />
        </UiEntity>
      </UiEntity>

      {/* Live on stage banner */}
      {liveSlot ? (
        <UiEntity uiTransform={{ width: '100%', padding: 6, margin: { top: 6 }, flexDirection: 'column' }} uiBackground={{ color: C.panel }}>
          <UiEntity uiTransform={{ width: '100%', height: 18, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Label value={`On stage: ${plainText(liveSlot.stageName).slice(0, 20)}`} fontSize={11} color={C.text} textAlign="middle-left" uiTransform={{ width: '65%', height: 18 }} />
            {cd && <Label value={cd.label} fontSize={11} color={countdownColor(cd.urgency)} textAlign="middle-right" uiTransform={{ width: '35%', height: 18 }} />}
          </UiEntity>
          {liveSlot.setTitle && (
            <Label value={plainText(liveSlot.setTitle).slice(0, 36)} fontSize={10} color={C.dim} textAlign="top-left" uiTransform={{ width: '100%', height: 16 }} />
          )}
        </UiEntity>
      ) : (
        <Label
          value={upNext ? `Up next: ${plainText(upNext.stageName)} (${upNext.requestedMinutes}m)` : `${lineup.length}/${session.maxSlots} slots filled${waitlistCount > 0 ? ` · ${waitlistCount} waitlist` : ''}`}
          fontSize={10}
          color={C.dim}
          textAlign="top-left"
          uiTransform={{ width: '100%', height: 18, margin: { top: 6 } }}
        />
      )}

      {liveSlot && upNext && upNext.id !== liveSlot.id && (
        <Label value={`Up next: ${plainText(upNext.stageName).slice(0, 26)}`} fontSize={10} color={C.dim} textAlign="top-left" uiTransform={{ width: '100%', height: 16, margin: { top: 4 } }} />
      )}

      {/* Performer slot summary banner if signed up */}
      {mySlot && (
        <UiEntity uiTransform={{ width: '100%', padding: 6, margin: { top: 6 }, flexDirection: 'column' }} uiBackground={{ color: C.panel }}>
          <Label
            value={`Your slot #${mySlot.position}: ${SLOT_STATUS_LABEL[mySlot.status] ?? mySlot.status}${mySlot.soundcheckPassed ? ' · SC OK' : ''}`}
            fontSize={10}
            color={mySlot.status === 'live' ? C.okText : mySlot.status === 'on_deck' ? C.warnText : C.text}
            textAlign="top-left"
            uiTransform={{ width: '100%', height: 16 }}
          />
          {latestCue && (
            <Label
              value={`CUE: ${plainText(latestCue.body).slice(0, 44)}`}
              fontSize={10}
              color={C.warnText}
              textAlign="top-left"
              uiTransform={{ width: '100%', height: 16, margin: { top: 2 } }}
            />
          )}
          {session.controlMode === 'self_service' && mySlot.canSelfStart && (
            <UiEntity uiTransform={{ width: '100%', height: 26, margin: { top: 6 } }}>
              <CardBtn
                label={cardState.busy ? 'Starting…' : 'Start My Set (Go Live)'}
                color={C.ok}
                width="100%"
                disabled={cardState.busy}
                onPress={() => fire({ type: 'start_own_slot' })}
              />
            </UiEntity>
          )}
          {session.controlMode === 'self_service' && mySlot.canSelfEnd && (
            <UiEntity uiTransform={{ width: '100%', height: 26, margin: { top: 6 } }}>
              <CardBtn
                label={cardState.busy ? 'Ending…' : 'End My Set'}
                color={C.danger}
                width="100%"
                disabled={cardState.busy}
                onPress={() => fire({ type: 'end_own_slot' })}
              />
            </UiEntity>
          )}
        </UiEntity>
      )}

      {/* Inline Sign-up form */}
      {cardState.view === 'signup' && !mySlot && (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 6 } }}>
          <Input
            placeholder="Stage name"
            value={cardState.stageName}
            onChange={(v) => fire({ type: 'draft_stage_name', value: v })}
            fontSize={10}
            color={C.text}
            placeholderColor={C.dim}
            uiTransform={{ width: '100%', height: 26, margin: { bottom: 4 } }}
            uiBackground={{ color: C.panel }}
          />
          <Input
            placeholder="Set title (optional)"
            value={cardState.setTitle}
            onChange={(v) => fire({ type: 'draft_set_title', value: v })}
            fontSize={10}
            color={C.text}
            placeholderColor={C.dim}
            uiTransform={{ width: '100%', height: 26, margin: { bottom: 4 } }}
            uiBackground={{ color: C.panel }}
          />
          <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 6 } }}>
            <Label value={`Set: ${cardState.requestedMinutes} min (${session.minSetMinutes}–${session.maxSetMinutes}m)`} fontSize={10} color={C.dim} textAlign="middle-left" uiTransform={{ width: '60%', height: 24 }} />
            <UiEntity uiTransform={{ flexDirection: 'row' }}>
              <CardBtn label="-" width={26} height={24} onPress={() => fire({ type: 'step_minutes', delta: -1 })} />
              <UiEntity uiTransform={{ width: 4 }} />
              <CardBtn label="+" width={26} height={24} onPress={() => fire({ type: 'step_minutes', delta: 1 })} />
            </UiEntity>
          </UiEntity>
          <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between' }}>
            <CardBtn label={cardState.busy ? 'Joining…' : 'Join Lineup'} color={C.accent} width="58%" disabled={cardState.busy} onPress={() => fire({ type: 'submit_signup' })} />
            <CardBtn label="Cancel" width="38%" disabled={cardState.busy} onPress={() => fire({ type: 'set_view', view: 'summary' })} />
          </UiEntity>
        </UiEntity>
      )}

      {/* Performer Backstage view */}
      {cardState.view === 'backstage' && mySlot && (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 6 } }}>
          {recentMsgs.length > 0 && (
            <UiEntity uiTransform={{ width: '100%', padding: 4, margin: { bottom: 4 }, flexDirection: 'column' }} uiBackground={{ color: C.panel }}>
              {recentMsgs.map((m) => (
                <Label
                  key={m.id}
                  value={`${m.senderName.slice(0, 10)}: ${plainText(m.body).slice(0, 34)}`}
                  fontSize={10}
                  color={m.kind === 'cue' ? C.warnText : C.dim}
                  textAlign="top-left"
                  uiTransform={{ width: '100%', height: 16 }}
                />
              ))}
            </UiEntity>
          )}
          <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between', margin: { bottom: 6 } }}>
            <Input
              placeholder="Message crew…"
              value={cardState.replyDraft}
              onChange={(v) => fire({ type: 'draft_reply', value: v })}
              fontSize={10}
              color={C.text}
              placeholderColor={C.dim}
              uiTransform={{ width: '74%', height: 26 }}
              uiBackground={{ color: C.panel }}
            />
            <CardBtn label="Send" color={C.accent} width="24%" height={26} disabled={cardState.busy} onPress={() => fire({ type: 'send_reply' })} />
          </UiEntity>
          <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between' }}>
            <CardBtn label="OBS Key / Web" color={C.ok} width="44%" onPress={() => fire({ type: 'open_backstage_url' })} />
            {mySlot.status !== 'live' && (
              <CardBtn label="Drop Slot" color={C.danger} width="32%" disabled={cardState.busy} onPress={() => fire({ type: 'drop_slot' })} />
            )}
            <CardBtn label="Back" width="20%" onPress={() => fire({ type: 'set_view', view: 'summary' })} />
          </UiEntity>
        </UiEntity>
      )}

      {/* Summary actions */}
      {cardState.view === 'summary' && (
        <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between', margin: { top: 8 } }}>
          {mySlot ? (
            <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between' }}>
              <CardBtn label="Backstage & Cues" color={C.accent} width="54%" onPress={() => fire({ type: 'set_view', view: 'backstage' })} />
              <CardBtn label="OBS Key" color={C.ok} width="42%" onPress={() => fire({ type: 'open_backstage_url' })} />
            </UiEntity>
          ) : session.signupOpen ? (
            cardState.guest ? (
              <CardBtn label="Sign up on virvi.io" color={C.accent} width="100%" onPress={() => fire({ type: 'open_backstage_url' })} />
            ) : (
              <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between' }}>
                <CardBtn label="Sign up to perform" color={C.accent} width="60%" onPress={() => fire({ type: 'set_view', view: 'signup' })} />
                <CardBtn label="Lineup Web" width="36%" onPress={() => fire({ type: 'open_backstage_url' })} />
              </UiEntity>
            )
          ) : (
            <CardBtn label="View Lineup on Web" width="100%" onPress={() => fire({ type: 'open_backstage_url' })} />
          )}
        </UiEntity>
      )}

      {cardState.note && (
        <Label
          value={plainText(cardState.note).slice(0, 64)}
          fontSize={10}
          color={cardState.noteError ? C.urgentText : C.okText}
          textAlign="top-left"
          uiTransform={{ width: '100%', height: 16, margin: { top: 4 } }}
        />
      )}
    </UiEntity>
  )
}

export function mountOpenMicOverlay(hud: { addOverlay(component: () => ReactEcs.JSX.Element | null): void } | null): void {
  addColumnCard(OpenMicCard, 25)
  mountCardColumn(hud)
}
