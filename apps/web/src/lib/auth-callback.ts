import { signinPath } from './landing-route'
import { safeNextPath } from './next-path'

const CANCELLED = 'Sign-in was cancelled. You can try again.'
const FAILED = "We couldn't sign you in. Please try signing in again."

/** What the sign-in callback page says for the `?error=` the server (or the provider, through it) sent back. Never echoes the code. */
export function callbackErrorMessage(code: string | null): string {
  if (!code) return 'Missing authentication parameters. Please try signing in again.'
  switch (code) {
    case 'access_denied':
    case 'cancelled':
    case 'user_cancelled_authorize':
    case 'user_cancelled_login':
      return CANCELLED
    case 'oauth_failed':
      return FAILED
    case 'state_mismatch':
      return "This sign-in wasn't started in this browser, or it took too long. Please sign in again from here."
    case 'email_already_registered':
      return 'An account with this email already exists. Sign in with your passkey or original sign-in method first, then link this account in Settings.'
    case 'missing_code':
    case 'invalid_token':
    case 'token_exchange_failed':
    case 'user_fetch_failed':
      return "The sign-in didn't finish. Please try signing in again."
    default:
      return FAILED
  }
}

/** The "Back to login" link, keeping the safe `next` the person was heading to (the sign-in page stored it before leaving). */
export function callbackBackToLogin(storedNext: string | null): string {
  return signinPath(safeNextPath(storedNext))
}

const STATE_KEY = 'virvi.oauthState'
type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Before leaving for a social sign-in: this tab remembers the `state` it left with. */
export function rememberOAuthState(storage: KV, state: string): void {
  storage.setItem(STATE_KEY, state)
}

/**
 * Whether the callback's `state` is the one this tab left with (once: it is forgotten either way). A sign-in someone
 * else started and sent here as a link (a login CSRF) brings a state this tab never saw.
 */
export function takeOAuthState(storage: KV, returned: string | null): boolean {
  const expected = storage.getItem(STATE_KEY)
  storage.removeItem(STATE_KEY)
  return !!expected && !!returned && expected === returned
}
