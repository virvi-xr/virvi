/** Scan attendees (LIV-181): what each answer from POST /api/beats/:id/scan looks like on the page. */
export type ScanTone = 'ok' | 'warn' | 'bad'

export function scanOutcome(res: { result?: string; wallet?: string | null; name?: string | null; waiting?: boolean } | null, error: { code?: string; message?: string } | null): { tone: ScanTone; title: string; detail: string } {
  if (res?.result === 'claimed') {
    return res.waiting
      ? { tone: 'ok', title: 'Claimed', detail: 'It waits on their Virvi account until they link a wallet.' }
      : { tone: 'ok', title: 'Claimed', detail: `Their BEAT is on its way to ${res.name ? `${res.name} (${res.wallet})` : (res.wallet ?? 'their wallet')}.` }
  }
  switch (error?.code) {
    case 'already_claimed': return { tone: 'warn', title: 'Already claimed', detail: 'This person already has this BEAT.' }
    case 'all_claimed': return { tone: 'bad', title: 'Sold out', detail: 'Every BEAT has been claimed.' }
    case 'not_started': return { tone: 'bad', title: 'Not open yet', detail: "The event hasn't started." }
    case 'too_late': return { tone: 'bad', title: 'Claims are closed', detail: 'The time to claim this BEAT is over.' }
    case 'bad_code': return { tone: 'bad', title: "That's not a wallet or a pass", detail: 'Ask for their wallet address as a QR code (or their .eth name), or their BEAT pass from virvi.io.' }
    case 'name_not_found': return { tone: 'bad', title: 'Name not found', detail: error.message || "That .eth name doesn't point to a wallet." }
    case 'ens_unavailable': return { tone: 'bad', title: "Couldn't look up that name", detail: 'Nothing was claimed. Try again in a moment, or use their wallet address.' }
    case 'pass_expired': return { tone: 'warn', title: 'Pass expired', detail: 'Ask them to refresh their BEAT pass and show it again.' }
    case 'verify_email': return { tone: 'bad', title: 'Account not confirmed', detail: 'They need to confirm their email (or link a wallet) before collecting BEATs.' }
    case 'wallet_required': return { tone: 'bad', title: 'Wallet needed', detail: 'This BEAT needs a wallet. They can link one to their account, then show their pass again.' }
    case 'beats_blocked': return { tone: 'bad', title: "This wallet can't collect BEATs", detail: 'Ask them for another wallet.' }
    case 'lost': return { tone: 'bad', title: 'No connection', detail: 'Nothing was saved. Retry when you have signal.' }
    default: return { tone: 'bad', title: 'Not claimed', detail: error?.message || 'Something went wrong.' }
  }
}

/** The same code seen again this soon is the same person still in front of the camera. */
export const SAME_CODE_MS = 4000
