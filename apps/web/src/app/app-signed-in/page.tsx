import type { Metadata } from 'next'
import { AppSignedInClient } from './AppSignedInClient'

// The address carries a one-time sign-in code: never pass it on as a Referer
export const metadata: Metadata = { title: 'Signed in', referrer: 'no-referrer', robots: { index: false } }

/** Where the Virvi app's sign-in lands. The app claims this address, so it normally opens straight away; this page only
 *  shows when it didn't. It never shows or uses the code in the address. */
export default function AppSignedInPage() {
  return <AppSignedInClient />
}
