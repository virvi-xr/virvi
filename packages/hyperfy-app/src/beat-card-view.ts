/**
 * Draws a visitor's BEAT card (LIV-193) as Hyperfy screen UI, bottom left: out of the HUD's way (top bar, right panel,
 * bottom-centre alerts). Shown to every visitor while the world's scene has a BEAT they can earn here; Hide puts it
 * away until another BEAT comes.
 */
import { beatCardLayout, beatCardText, type BeatCard } from './beats.js'
import type { UiHost, UiNode } from './hud/view.js'

const C = { bg: 'rgba(15, 17, 26, 0.88)', text: '#ffffff', dim: 'rgba(255, 255, 255, 0.7)', button: 'rgba(255, 255, 255, 0.12)', on: '#6e56cf' }
const WIDTH = 260
const QR = 150

export class BeatCardView {
  private root: UiNode | null = null
  private layout = ''
  private qr: UiNode | null = null
  private card: BeatCard | null = null
  private hiddenBeat: string | null = null

  constructor(
    private readonly host: UiHost,
    private readonly open: (url: string) => void,
  ) {}

  render(card: BeatCard | null): void {
    this.card = card
    if (!card || card.beatId === this.hiddenBeat) return this.clear()
    const layout = beatCardLayout(card)
    if (this.root && layout === this.layout) {
      // Only the code moved on: swap the QR in place
      if (card.status === 'ready' && this.qr) this.qr.src = card.qrUrl
      return
    }
    this.clear()
    this.layout = layout
    const { title, body } = beatCardText(card)
    const root = this.host.create('ui', {
      space: 'screen',
      pivot: 'bottom-left',
      position: [0, 1, 0],
      offset: [16, -16, 0],
      width: WIDTH,
      height: card.status === 'ready' ? 150 + QR : 130,
      backgroundColor: C.bg,
      borderRadius: 10,
      padding: 12,
      gap: 8,
      flexDirection: 'column',
    })
    root.add(this.host.create('uitext', { value: title, color: C.text, fontSize: 15, fontWeight: 'bold' }))
    root.add(this.host.create('uitext', { value: body, color: C.dim, fontSize: 13 }))
    if (card.status === 'ready') {
      this.qr = this.host.create('uiimage', { src: card.qrUrl, width: QR, height: QR, objectFit: 'contain', backgroundColor: '#ffffff' })
      root.add(this.qr)
    }
    const row = this.host.create('uiview', { flexDirection: 'row', gap: 6 })
    if (card.status === 'ready') row.add(this.button('Claim on virvi.io', () => this.card?.status === 'ready' && this.open(this.card.claimUrl), true))
    row.add(this.button('Hide', () => this.hide()))
    root.add(row)
    this.host.add(root)
    this.root = root
  }

  private hide(): void {
    this.hiddenBeat = this.card?.beatId ?? null
    this.clear()
  }

  private clear(): void {
    if (this.root) this.host.remove(this.root)
    this.root = null
    this.qr = null
    this.layout = ''
  }

  private button(text: string, onPress: () => void, on = false): UiNode {
    const n = this.host.create('uiview', { backgroundColor: on ? C.on : C.button, borderRadius: 6, padding: 6, cursor: 'pointer' })
    n.onPointerDown = onPress
    n.add(this.host.create('uitext', { value: text, color: C.text, fontSize: 13 }))
    return n
  }
}
