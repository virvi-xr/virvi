/**
 * The in-world notice card (LIV-30): the visitor's own notices (a stream warning, a BEAT in their wallet) in the
 * shared right-hand card column, above the BEAT card. Plain text, with a close button.
 */
import ReactEcs, { UiEntity, Label } from '@dcl/sdk/react-ecs'
import { Color4 } from '@dcl/sdk/math'
import type { Virvi } from '@virvixr/core'
import { markHudPress } from '../hud/press.js'
import { addColumnCard, CARD_GAP, mountCardColumn } from '../card-column.js'
import { plainText } from '../raffle/card.js'
import { NoticeQueue } from './queue.js'

const C = {
  bg: Color4.create(0.06, 0.06, 0.1, 0.94),
  row: Color4.create(0.1, 0.1, 0.16, 1),
  btn: Color4.create(0.14, 0.14, 0.2, 1),
  accent: Color4.create(0.35, 0.38, 0.92, 1),
  text: Color4.create(1, 1, 1, 1),
  textDim: Color4.create(0.65, 0.65, 0.7, 1),
  virvi: Color4.create(8 / 255, 221 / 255, 235 / 255, 1),
}

const queue = new NoticeQueue()
const CARD_W = 320
const BODY_FONT = 13

/** Rough height of wrapped text, as the other cards work it out. */
function textHeight(text: string, fontSize: number, width: number): number {
  const perLine = Math.max(1, Math.floor(width / (fontSize * 0.55)))
  const lines = text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0)
  return lines * fontSize * 1.45 + 8
}

function NoticeCard() {
  const n = queue.shown(Date.now())
  if (!n) return null
  return (
    <UiEntity uiTransform={{ width: CARD_W, flexDirection: 'column', padding: 12, margin: { bottom: CARD_GAP } }} uiBackground={{ color: C.bg }} onMouseDown={markHudPress}>
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', height: 20 }}>
        <Label value="Virvi" fontSize={11} color={C.virvi} textAlign="middle-left" />
        <UiEntity uiTransform={{ width: 56, height: 20, justifyContent: 'center', alignItems: 'center' }} uiBackground={{ color: C.btn }}
          onMouseDown={() => { markHudPress(); queue.dismiss() }}>
          <Label value="Close" fontSize={11} color={C.textDim} />
        </UiEntity>
      </UiEntity>
      <Label value={plainText(n.text)} fontSize={BODY_FONT} color={C.text} textAlign="top-left" textWrap="wrap" uiTransform={{ width: CARD_W - 24, height: textHeight(n.text, BODY_FONT, CARD_W - 24), margin: { top: 6 } }} />
    </UiEntity>
  )
}

const started = new WeakSet<object>()

/** Start once per Virvi: notices from the room join the queue; the card shows them. */
export function startSceneNotices(virvi: Virvi, hud: { addOverlay(component: () => ReactEcs.JSX.Element | null): void } | null): void {
  if (started.has(virvi)) return
  started.add(virvi)
  addColumnCard(NoticeCard, -1)
  mountCardColumn(hud)
  virvi.onNotice((n) => queue.add(n, Date.now()))
}
