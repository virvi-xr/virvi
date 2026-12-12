/** Helpers for the Preview editing list (approvals that let a local preview edit a scene for 24 hours). */

/** Whole hours until `expiresAt`, rounded up, at least 1. */
export function hoursLeft(expiresAt: string, now: Date): number {
  return Math.max(1, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / 3_600_000))
}

export const shortWallet = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a)
