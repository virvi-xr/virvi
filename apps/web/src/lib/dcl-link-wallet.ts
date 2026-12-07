import { shortAddress } from './wizard/helpers'

/**
 * What the deploy panel says after a wallet link went through. Linking a wallet that's already on the account succeeds
 * without changing anything, so it says so; otherwise the button looks like it did nothing.
 */
export function linkedWalletNote(linkedBefore: string[], address: string): string {
  const a = address.toLowerCase()
  if (linkedBefore.some((w) => w.toLowerCase() === a)) {
    return `${shortAddress(a)} is already linked to your account. To link a different wallet, switch to it in your wallet app first.`
  }
  return `Linked ${shortAddress(a)}.`
}
