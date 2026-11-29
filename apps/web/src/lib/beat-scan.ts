/** Scan attendees (LIV-181): what each answer from POST /api/beats/:id/scan looks like on the page. */
export type ScanTone = 'ok' | 'warn' | 'bad'

export function scanOutcome(res: { result?: string; wallet?: string } | null, error: { code?: string; message?: string } | null): { tone: ScanTone; title: string; detail: string } {
  if (res?.result === 'claimed') return { tone: 'ok', title: 'Claimed', detail: `Their BEAT is on its way to ${res.wallet ?? 'their wallet'}.` }
  switch (error?.code) {
    case 'already_claimed': return { tone: 'warn', title: 'Already claimed', detail: 'This person already has this BEAT.' }
    case 'all_claimed': return { tone: 'bad', title: 'Sold out', detail: 'Every BEAT has been claimed.' }
    case 'not_started': return { tone: 'bad', title: 'Not open yet', detail: "The event hasn't started." }
    case 'too_late': return { tone: 'bad', title: 'Claims are closed', detail: 'The time to claim this BEAT is over.' }
    case 'bad_code': return { tone: 'bad', title: "That's not a wallet", detail: 'Ask them to show their wallet address as a QR code.' }
    case 'beats_blocked': return { tone: 'bad', title: "This wallet can't collect BEATs", detail: 'Ask them for another wallet.' }
    case 'lost': return { tone: 'bad', title: 'No connection', detail: 'Nothing was saved. Retry when you have signal.' }
    default: return { tone: 'bad', title: 'Not claimed', detail: error?.message || 'Something went wrong.' }
  }
}

/** The same code seen again this soon is the same person still in front of the camera. */
export const SAME_CODE_MS = 4000
