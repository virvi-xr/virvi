/** Claiming with the door's code (LIV-181): where the ticket waits across sign-in, and what each answer says. */
export const TICKET_KEY = 'virvi-beat-claim-ticket'

export function claimCodeMessage(code: string | null | undefined, message?: string): string {
  switch (code) {
    case 'code_expired': return 'This code has expired. Scan the current code and try again.'
    case 'already_claimed': return "You've already claimed this BEAT."
    case 'wallet_has_it': return 'That wallet already has this BEAT.'
    case 'all_claimed': return 'All of these BEATs have been claimed.'
    case 'not_started': return "The event hasn't started yet."
    case 'too_late': return 'The time to claim this BEAT is over.'
    case 'wallet_required': return 'This BEAT needs a wallet. Link one to your account in Settings, then scan the code again.'
    case 'verify_email': return 'Confirm your email first (check your inbox), or sign in with a wallet, Google or Discord.'
    case 'beats_blocked': return "This wallet can't collect BEATs any more."
    default: return message || "Couldn't claim. Try again."
  }
}
