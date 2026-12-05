import {
  formatDurationLabel,
  WELCOME_BACK_DETAILS,
  type WelcomeBackCardFormat,
  type WelcomeBackCardStyle,
  type WelcomeBackInviteKind,
} from './welcome-back'

export interface CardRenderInput {
  recipientName: string
  recipientOrg?: string | null
  personalNote?: string | null
  code: string
  inviteKind?: WelcomeBackInviteKind
  tierLabel: string
  durationMonths: number
  summitVip: boolean
  travelReimbursementUsd: number
}

export interface CardRenderOptions {
  style: WelcomeBackCardStyle
  format: WelcomeBackCardFormat
  qrImage?: HTMLImageElement | null
}

export function cardDimensions(format: WelcomeBackCardFormat): { width: number; height: number } {
  return format === 'square' ? { width: 1200, height: 1200 } : { width: 1600, height: 900 }
}

/** Word-wrap helper returning lines constrained to maxWidth & maxLines. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const lines: string[] = []
  let current = words[0]
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate
    } else {
      lines.push(current)
      current = words[i]
      if (lines.length === maxLines - 1) {
        // Pack the rest on the final line with ellipsis if it overflows
        let tail = words.slice(i).join(' ')
        while (ctx.measureText(tail).width > maxWidth && tail.length > 4) {
          tail = tail.slice(0, -2).trimEnd() + '…'
        }
        lines.push(tail)
        return lines
      }
    }
  }
  lines.push(current)
  return lines
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function fitFontSize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxPx: number, minPx: number, weight = '700', family = 'Inter, system-ui, -apple-system, sans-serif'): number {
  for (let px = maxPx; px >= minPx; px -= 2) {
    ctx.font = `${weight} ${px}px ${family}`
    if (ctx.measureText(text).width <= maxWidth) return px
  }
  return minPx
}

function drawQrBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  qrImage: HTMLImageElement | null | undefined,
  darkBorder = 'rgba(255,255,255,0.18)',
) {
  roundRectPath(ctx, x, y, size, size, 18)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  ctx.strokeStyle = darkBorder
  ctx.lineWidth = 2
  ctx.stroke()

  if (qrImage) {
    const pad = Math.round(size * 0.06)
    ctx.drawImage(qrImage, x + pad, y + pad, size - pad * 2, size - pad * 2)
  } else {
    ctx.fillStyle = '#94a3b8'
    ctx.font = '600 18px Inter, system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('QR', x + size / 2, y + size / 2 + 6)
    ctx.textAlign = 'left'
  }
}

function renderVipPass(ctx: CanvasRenderingContext2D, W: number, H: number, data: CardRenderInput, opts: CardRenderOptions) {
  const isSquare = opts.format === 'square'
  const sans = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  const mono = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace'

  // Background: deep obsidian gradient
  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, '#070911')
  bg.addColorStop(0.55, '#0e1326')
  bg.addColorStop(1, '#090b12')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // Atmospheric violet glow (top-left) + warm gold foil glow (bottom-right)
  const g1 = ctx.createRadialGradient(W * 0.14, H * 0.12, 10, W * 0.14, H * 0.12, W * 0.55)
  g1.addColorStop(0, 'rgba(124, 58, 237, 0.28)')
  g1.addColorStop(1, 'rgba(124, 58, 237, 0)')
  ctx.fillStyle = g1
  ctx.fillRect(0, 0, W, H)

  const g2 = ctx.createRadialGradient(W * 0.88, H * 0.88, 10, W * 0.88, H * 0.88, W * 0.48)
  g2.addColorStop(0, 'rgba(245, 158, 11, 0.22)')
  g2.addColorStop(1, 'rgba(245, 158, 11, 0)')
  ctx.fillStyle = g2
  ctx.fillRect(0, 0, W, H)

  // Subtle geometric dot grid
  ctx.fillStyle = 'rgba(255,255,255,0.035)'
  for (let gx = 40; gx < W; gx += 44) {
    for (let gy = 40; gy < H; gy += 44) {
      ctx.fillRect(gx, gy, 2, 2)
    }
  }

  // Outer card frame with gold-to-violet gradient stroke
  const m = 36
  roundRectPath(ctx, m, m, W - m * 2, H - m * 2, 28)
  ctx.fillStyle = 'rgba(15, 20, 36, 0.58)'
  ctx.fill()
  const borderGrad = ctx.createLinearGradient(m, m, W - m, H - m)
  borderGrad.addColorStop(0, 'rgba(167, 139, 250, 0.55)')
  borderGrad.addColorStop(0.5, 'rgba(251, 191, 36, 0.45)')
  borderGrad.addColorStop(1, 'rgba(245, 158, 11, 0.65)')
  ctx.strokeStyle = borderGrad
  ctx.lineWidth = 2.5
  ctx.stroke()

  const duration = formatDurationLabel(data.durationMonths)
  const isVip = data.inviteKind === 'vip_invite'
  const defaultBody = isVip
    ? 'We built Virvi from the ground up — open-source, owner-backed, and designed for creators building across virtual worlds. I’d love to welcome you in early and host you in person at the Launch Summit.'
    : 'I disappeared without warning in 2025, and you deserved far better. Virvi is rebuilt open-source so you can never be locked out again — and I’d be honored to welcome you back in person.'
  const bodyCopy = data.personalNote?.trim() || defaultBody
  const redeemDisplayUrl = isVip ? 'virvi.io/vip' : 'virvi.io/welcome-back'
  const topBadgeLandscape = isVip ? 'FOUNDER VIP INVITATION' : 'FORMER VLM CLIENT · VIP INVITATION'
  const topBadgeSquare = isVip ? 'FOUNDER · VIP PASS' : 'FORMER VLM CLIENT · VIP PASS'
  const cardHeadline = isVip ? 'You’re personally invited to Virvi.' : 'I owe you an apology — and a fresh start.'

  if (!isSquare) {
    // ── Landscape 1600×900: Left content + Right VIP ticket stub ──
    const stubX = 1135
    const contentX = 96
    const contentW = stubX - contentX - 52

    // Ticket perforation line & notches
    ctx.save()
    ctx.setLineDash([8, 10])
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(stubX, m + 28)
    ctx.lineTo(stubX, H - m - 28)
    ctx.stroke()
    ctx.restore()

    // Top badges
    ctx.fillStyle = '#c4b5fd'
    ctx.font = `700 22px ${sans}`
    ctx.fillText('VIRVI', contentX, 114)
    ctx.fillStyle = 'rgba(255,255,255,0.35)'
    ctx.fillText('·', contentX + 78, 114)
    ctx.fillStyle = '#fcd34d'
    ctx.font = `600 18px ${mono}`
    ctx.fillText(topBadgeLandscape, contentX + 100, 113)

    // Recipient greeting
    const greeting = `For ${data.recipientName}`
    const greetPx = fitFontSize(ctx, greeting, contentW, 56, 32, '800', sans)
    ctx.fillStyle = '#ffffff'
    ctx.font = `800 ${greetPx}px ${sans}`
    ctx.fillText(greeting, contentX, 200)

    let cursorY = 236
    if (data.recipientOrg) {
      ctx.fillStyle = '#a5b4fc'
      ctx.font = `500 24px ${sans}`
      ctx.fillText(data.recipientOrg, contentX, cursorY)
      cursorY += 44
    } else {
      cursorY += 12
    }

    // Headline
    ctx.fillStyle = '#fde68a'
    ctx.font = `700 32px ${sans}`
    ctx.fillText(cardHeadline, contentX, cursorY + 24)
    cursorY += 72

    // Body copy
    ctx.fillStyle = '#cbd5e1'
    ctx.font = `400 23px ${sans}`
    const lines = wrapText(ctx, bodyCopy, contentW, 4)
    for (const line of lines) {
      ctx.fillText(line, contentX, cursorY)
      cursorY += 35
    }

    // Three perk cards
    const perks = [
      { k: `${duration.toUpperCase()} FREE`, v: `Virvi ${data.tierLabel} Plan`, s: '$0 · no card required' },
      ...(data.summitVip ? [{ k: 'SUMMIT VIP SEAT', v: 'May 5–6, 2027', s: 'Melbourne, FL' }] : []),
      ...(data.travelReimbursementUsd > 0
        ? [{ k: `$${data.travelReimbursementUsd} TRAVEL`, v: 'Reimbursement', s: 'Flights or hotel' }]
        : []),
    ]
    const cardGap = 18
    const perkW = (contentW - cardGap * (perks.length - 1)) / perks.length
    const perkY = 590
    const perkH = 148
    perks.forEach((p, idx) => {
      const px = contentX + idx * (perkW + cardGap)
      roundRectPath(ctx, px, perkY, perkW, perkH, 16)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.05)'
      ctx.fill()
      ctx.strokeStyle = idx === 0 ? 'rgba(167, 139, 250, 0.45)' : 'rgba(251, 191, 36, 0.35)'
      ctx.lineWidth = 1.5
      ctx.stroke()

      ctx.fillStyle = idx === 0 ? '#c4b5fd' : '#fcd34d'
      ctx.font = `700 15px ${mono}`
      ctx.fillText(p.k, px + 20, perkY + 38)

      ctx.fillStyle = '#ffffff'
      ctx.font = `700 24px ${sans}`
      ctx.fillText(p.v, px + 20, perkY + 80)

      ctx.fillStyle = '#94a3b8'
      ctx.font = `400 17px ${sans}`
      ctx.fillText(p.s, px + 20, perkY + 114)
    })

    // Signature footer
    ctx.fillStyle = '#f8fafc'
    ctx.font = `600 21px ${sans}`
    ctx.fillText(`— ${WELCOME_BACK_DETAILS.founderName}`, contentX, 795)
    ctx.fillStyle = '#94a3b8'
    ctx.font = `italic 18px ${sans}`
    ctx.fillText(`${WELCOME_BACK_DETAILS.founderAlias}  ·  ${WELCOME_BACK_DETAILS.founderRole}`, contentX, 826)

    // Right Ticket Stub
    const stubCenterX = stubX + (W - m - stubX) / 2
    ctx.textAlign = 'center'
    ctx.fillStyle = '#fcd34d'
    ctx.font = `700 16px ${mono}`
    ctx.fillText('SCAN TO REDEEM', stubCenterX, 152)

    const qrSize = 270
    drawQrBox(ctx, stubCenterX - qrSize / 2, 180, qrSize, opts.qrImage)

    ctx.fillStyle = '#94a3b8'
    ctx.font = `600 15px ${mono}`
    ctx.fillText('PERSONAL CODE', stubCenterX, 514)

    // Code pill
    const codeBoxW = 340
    const codeBoxH = 66
    roundRectPath(ctx, stubCenterX - codeBoxW / 2, 534, codeBoxW, codeBoxH, 14)
    ctx.fillStyle = 'rgba(251, 191, 36, 0.12)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)'
    ctx.lineWidth = 2
    ctx.stroke()

    const codePx = fitFontSize(ctx, data.code, codeBoxW - 28, 28, 17, '700', mono)
    ctx.fillStyle = '#fef3c7'
    ctx.font = `700 ${codePx}px ${mono}`
    ctx.fillText(data.code, stubCenterX, 577)

    ctx.fillStyle = '#e2e8f0'
    ctx.font = `600 20px ${sans}`
    ctx.fillText(redeemDisplayUrl, stubCenterX, 668)

    ctx.fillStyle = '#94a3b8'
    ctx.font = `400 16px ${sans}`
    ctx.fillText('Create your account & claim', stubCenterX, 702)
    ctx.fillText('your plan + Summit VIP seat', stubCenterX, 726)

    ctx.fillStyle = '#64748b'
    ctx.font = `500 15px ${mono}`
    ctx.fillText('MELBOURNE, FL · MAY 5–6, 2027', stubCenterX, 816)
    ctx.textAlign = 'left'
  } else {
    // ── Square 1200×1200: Top editorial + Bottom perforated ticket bar ──
    const padX = 88
    const innerW = W - padX * 2

    ctx.fillStyle = '#c4b5fd'
    ctx.font = `700 24px ${sans}`
    ctx.fillText('VIRVI', padX, 112)
    ctx.fillStyle = '#fcd34d'
    ctx.font = `600 18px ${mono}`
    ctx.textAlign = 'right'
    ctx.fillText(topBadgeSquare, W - padX, 111)
    ctx.textAlign = 'left'

    const greeting = `For ${data.recipientName}`
    const greetPx = fitFontSize(ctx, greeting, innerW, 58, 34, '800', sans)
    ctx.fillStyle = '#ffffff'
    ctx.font = `800 ${greetPx}px ${sans}`
    ctx.fillText(greeting, padX, 205)

    let y = 246
    if (data.recipientOrg) {
      ctx.fillStyle = '#a5b4fc'
      ctx.font = `500 25px ${sans}`
      ctx.fillText(data.recipientOrg, padX, y)
      y += 46
    } else {
      y += 12
    }

    ctx.fillStyle = '#fde68a'
    ctx.font = `700 32px ${sans}`
    ctx.fillText(cardHeadline, padX, y + 20)
    y += 72

    ctx.fillStyle = '#cbd5e1'
    ctx.font = `400 24px ${sans}`
    const lines = wrapText(ctx, bodyCopy, innerW, 4)
    for (const line of lines) {
      ctx.fillText(line, padX, y)
      y += 38
    }

    // Three perk cards
    const perks = [
      { k: `${duration.toUpperCase()} FREE`, v: `Virvi ${data.tierLabel}`, s: '$0 · no card' },
      ...(data.summitVip ? [{ k: 'SUMMIT VIP', v: 'May 5–6, 2027', s: 'Melbourne, FL' }] : []),
      ...(data.travelReimbursementUsd > 0
        ? [{ k: `$${data.travelReimbursementUsd} TRAVEL`, v: 'Reimbursed', s: 'Flights / hotel' }]
        : []),
    ]
    const gap = 18
    const perkW = (innerW - gap * (perks.length - 1)) / perks.length
    const perkY = 585
    perks.forEach((p, idx) => {
      const px = padX + idx * (perkW + gap)
      roundRectPath(ctx, px, perkY, perkW, 148, 16)
      ctx.fillStyle = 'rgba(255,255,255,0.05)'
      ctx.fill()
      ctx.strokeStyle = idx === 0 ? 'rgba(167, 139, 250, 0.45)' : 'rgba(251, 191, 36, 0.38)'
      ctx.lineWidth = 1.5
      ctx.stroke()

      ctx.fillStyle = idx === 0 ? '#c4b5fd' : '#fcd34d'
      ctx.font = `700 15px ${mono}`
      ctx.fillText(p.k, px + 20, perkY + 38)
      ctx.fillStyle = '#ffffff'
      ctx.font = `700 25px ${sans}`
      ctx.fillText(p.v, px + 20, perkY + 80)
      ctx.fillStyle = '#94a3b8'
      ctx.font = `400 18px ${sans}`
      ctx.fillText(p.s, px + 20, perkY + 114)
    })

    // Perforation line
    const sepY = 786
    ctx.save()
    ctx.setLineDash([8, 10])
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(m + 28, sepY)
    ctx.lineTo(W - m - 28, sepY)
    ctx.stroke()
    ctx.restore()

    // Bottom ticket strip: left code + signature, right QR
    const qrSize = 270
    drawQrBox(ctx, W - padX - qrSize, 838, qrSize, opts.qrImage)

    ctx.fillStyle = '#94a3b8'
    ctx.font = `600 15px ${mono}`
    ctx.fillText('PERSONAL REDEMPTION CODE', padX, 864)

    const codeBoxW = 540
    roundRectPath(ctx, padX, 882, codeBoxW, 74, 14)
    ctx.fillStyle = 'rgba(251, 191, 36, 0.12)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)'
    ctx.lineWidth = 2
    ctx.stroke()

    const codePx = fitFontSize(ctx, data.code, codeBoxW - 36, 32, 18, '700', mono)
    ctx.fillStyle = '#fef3c7'
    ctx.font = `700 ${codePx}px ${mono}`
    ctx.fillText(data.code, padX + 24, 930)

    ctx.fillStyle = '#e2e8f0'
    ctx.font = `600 22px ${sans}`
    ctx.fillText(redeemDisplayUrl, padX, 1004)

    ctx.fillStyle = '#f8fafc'
    ctx.font = `600 22px ${sans}`
    ctx.fillText(`— ${WELCOME_BACK_DETAILS.founderName}`, padX, 1068)
    ctx.fillStyle = '#94a3b8'
    ctx.font = `italic 19px ${sans}`
    ctx.fillText(`${WELCOME_BACK_DETAILS.founderAlias} · ${WELCOME_BACK_DETAILS.founderRole}`, padX, 1098)
  }
}

function renderNoteCard(ctx: CanvasRenderingContext2D, W: number, H: number, data: CardRenderInput, opts: CardRenderOptions) {
  const isSquare = opts.format === 'square'
  const serif = 'Georgia, "Times New Roman", serif'
  const sans = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  const mono = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace'

  // Warm paper background
  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, '#fbf8f3')
  bg.addColorStop(1, '#f3ede2')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // Subtle double stationary rule
  const m = 42
  roundRectPath(ctx, m, m, W - m * 2, H - m * 2, 18)
  ctx.strokeStyle = '#d6cbb8'
  ctx.lineWidth = 2
  ctx.stroke()

  roundRectPath(ctx, m + 12, m + 12, W - (m + 12) * 2, H - (m + 12) * 2, 12)
  ctx.strokeStyle = 'rgba(180, 155, 118, 0.35)'
  ctx.lineWidth = 1
  ctx.stroke()

  const padX = isSquare ? 96 : 112
  const innerW = W - padX * 2
  const duration = formatDurationLabel(data.durationMonths)
  const isVip = data.inviteKind === 'vip_invite'

  // Header line
  ctx.fillStyle = '#78695a'
  ctx.font = `600 16px ${mono}`
  ctx.fillText(isVip ? 'A PERSONAL VIP INVITATION' : 'A PERSONAL APOLOGY & INVITATION', padX, 118)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#4c1d95'
  ctx.font = `700 20px ${sans}`
  ctx.fillText('VIRVI', W - padX, 118)
  ctx.textAlign = 'left'

  ctx.strokeStyle = '#e2d9ca'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(padX, 142)
  ctx.lineTo(W - padX, 142)
  ctx.stroke()

  // Salutation
  const salutation = `Dear ${data.recipientName},`
  const salPx = fitFontSize(ctx, salutation, innerW, 48, 30, '700', serif)
  ctx.fillStyle = '#1c1917'
  ctx.font = `700 ${salPx}px ${serif}`
  ctx.fillText(salutation, padX, isSquare ? 228 : 216)

  let y = isSquare ? 270 : 254
  if (data.recipientOrg) {
    ctx.fillStyle = '#78716c'
    ctx.font = `italic 22px ${serif}`
    ctx.fillText(data.recipientOrg, padX, y)
    y += 42
  } else {
    y += 14
  }

  // Letter copy
  const letterText =
    data.personalNote?.trim() ||
    (isVip
      ? 'We built Virvi from the ground up — open-source, owner-backed, and engineered for creators running virtual spaces, live events, rewards, and on-chain splits. I’d be honored to welcome you early and host you at the Virvi Launch Summit.'
      : 'I’m genuinely sorry for our sudden disappearance in 2025. You trusted us with your projects and your community, and going quiet without warning was wrong. We rebuilt everything from the ground up as Virvi — open-source and owner-backed — so you can never be locked out again.')
  ctx.fillStyle = '#292524'
  ctx.font = `400 ${isSquare ? 27 : 25}px ${serif}`
  const letterLines = wrapText(ctx, letterText, innerW, isSquare ? 6 : 4)
  for (const line of letterLines) {
    ctx.fillText(line, padX, y)
    y += isSquare ? 42 : 38
  }

  // Enclosed gift box
  const boxY = isSquare ? 590 : 458
  const boxH = isSquare ? 182 : 148
  roundRectPath(ctx, padX, boxY, innerW, boxH, 14)
  ctx.fillStyle = '#ffffff'
  ctx.fill()
  ctx.strokeStyle = '#dfd5c3'
  ctx.lineWidth = 1.5
  ctx.stroke()

  ctx.fillStyle = '#92400e'
  ctx.font = `700 15px ${mono}`
  ctx.fillText('ENCLOSED FOR YOU — NO STRINGS ATTACHED', padX + 28, boxY + 38)

  const bullets = [
    `•  ${duration} of Virvi ${data.tierLabel} — completely free, no credit card needed`,
    ...(data.summitVip
      ? [
          `•  VIP confirmed seat at the Virvi Launch Summit (${WELCOME_BACK_DETAILS.summitDates} · Melbourne, FL)` +
            (data.travelReimbursementUsd > 0 ? ` + $${data.travelReimbursementUsd} travel reimbursement` : ''),
        ]
      : []),
  ]
  ctx.fillStyle = '#1c1917'
  ctx.font = `500 ${isSquare ? 22 : 21}px ${sans}`
  let by = boxY + 78
  for (const b of bullets) {
    const wrapped = wrapText(ctx, b, innerW - 56, 2)
    for (const wl of wrapped) {
      ctx.fillText(wl, padX + 28, by)
      by += 32
    }
  }

  // Bottom bar: Signature on left, QR + code on right
  const qrSize = isSquare ? 230 : 184
  const qrX = W - padX - qrSize
  const qrY = H - m - 44 - qrSize
  drawQrBox(ctx, qrX, qrY, qrSize, opts.qrImage, '#d6cbb8')

  const sigY = isSquare ? 878 : 694
  ctx.fillStyle = '#1c1917'
  ctx.font = `italic 700 34px ${serif}`
  ctx.fillText(WELCOME_BACK_DETAILS.founderName, padX, sigY)

  ctx.fillStyle = '#57534e'
  ctx.font = `italic 21px ${serif}`
  ctx.fillText(WELCOME_BACK_DETAILS.founderAlias, padX, sigY + 34)

  ctx.fillStyle = '#78716c'
  ctx.font = `500 18px ${sans}`
  ctx.fillText(`${WELCOME_BACK_DETAILS.founderRole}  ·  ${WELCOME_BACK_DETAILS.contactEmail}`, padX, sigY + 66)

  // Code block below signature (left of QR)
  const codeBlockY = isSquare ? 1002 : 784
  ctx.fillStyle = '#78716c'
  ctx.font = `600 14px ${mono}`
  ctx.fillText(isVip ? 'REDEEM AT VIRVI.IO/VIP' : 'REDEEM AT VIRVI.IO/WELCOME-BACK', padX, codeBlockY)

  const codePillW = Math.min(460, qrX - padX - 40)
  roundRectPath(ctx, padX, codeBlockY + 14, codePillW, 54, 10)
  ctx.fillStyle = '#1c1917'
  ctx.fill()

  const codePx = fitFontSize(ctx, data.code, codePillW - 32, 24, 15, '700', mono)
  ctx.fillStyle = '#fef3c7'
  ctx.font = `700 ${codePx}px ${mono}`
  ctx.fillText(data.code, padX + 18, codeBlockY + 49)
}

export function renderWelcomeBackCard(
  canvas: HTMLCanvasElement,
  data: CardRenderInput,
  opts: CardRenderOptions,
): void {
  const { width, height } = cardDimensions(opts.format)
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  if (opts.style === 'note_card') {
    renderNoteCard(ctx, width, height, data, opts)
  } else {
    renderVipPass(ctx, width, height, data, opts)
  }
}

export function loadImageFromSvg(svgText: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = (err) => {
      URL.revokeObjectURL(url)
      reject(err)
    }
    img.src = url
  })
}
