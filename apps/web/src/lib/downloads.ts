import type { AppLaunchApp, AppLaunchSignupError, AppLaunchSignupInput } from '@virvixr/shared'
import { API_URL } from './config'

/** What /api/downloads/info says: the files on virvi.io/downloads and their versions. */
export interface DownloadsInfo {
  virviManager: { version: string; url: string }
  hyperfyApp: { version: string; url: string }
}

/** The Virvi AR apps on virvi.io/downloads. Add each one's store link here when it's live. */
export const AR_APPS: ReadonlyArray<{ id: AppLaunchApp; name: string; line: string; storeUrl: string | null }> = [
  { id: 'quest', name: 'Virvi for Meta Quest', line: 'Build and edit your Virvi scenes in your room, in mixed reality.', storeUrl: null },
  { id: 'iphone', name: 'Virvi for iPhone', line: 'See Virvi AR spaces and earn BEATs at events.', storeUrl: null },
  { id: 'vision_pro', name: 'Virvi for Apple Vision Pro', line: 'Build Virvi scenes in your space with your hands.', storeUrl: null },
]

/** The server's absolute address for a download path. */
export const downloadUrl = (path: string) => `${API_URL}${path}`

export async function fetchDownloadsInfo(fetchImpl: typeof fetch = fetch): Promise<DownloadsInfo | null> {
  try {
    const res = await fetchImpl(`${API_URL}/api/downloads/info`)
    return res.ok ? ((await res.json()) as DownloadsInfo) : null
  } catch {
    return null
  }
}

/** What to tell someone whose launch-news sign-up was refused. */
export function appLaunchErrorMessage(status: number | null, error?: AppLaunchSignupError | string): string {
  if (status === 429) return 'Too many sign-ups from here. Please try again in an hour.'
  if (error === 'invalid_email') return 'Please enter a valid email address.'
  if (error === 'apps_required' || error === 'invalid_app') return 'Choose at least one app.'
  if (error === 'consent_required') return 'Please tick the box so we can email you.'
  return 'Something went wrong. Please try again.'
}

export async function submitAppLaunchSignup(input: AppLaunchSignupInput, fetchImpl: typeof fetch = fetch): Promise<void> {
  let res: Response
  try {
    res = await fetchImpl(`${API_URL}/api/app-launch-signups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  } catch {
    throw new Error(appLaunchErrorMessage(null))
  }
  if (res.ok) return
  const body = await res.json().catch(() => null)
  throw new Error(appLaunchErrorMessage(res.status, body?.error))
}
