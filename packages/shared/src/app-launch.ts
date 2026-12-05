/** The Virvi AR apps people can ask to hear about on virvi.io/downloads, until each is in its store. */
export const APP_LAUNCH_APPS = ['quest', 'iphone', 'vision_pro'] as const
export type AppLaunchApp = (typeof APP_LAUNCH_APPS)[number]

export interface AppLaunchSignupInput {
  email: string
  apps: AppLaunchApp[]
  /** The form's consent box: "Email me once when this app launches. You can ask us to delete this at any time." */
  consent: boolean
  /** Honeypot: left empty by people */
  nickname?: string
}

export type AppLaunchSignupError = 'invalid_email' | 'apps_required' | 'invalid_app' | 'consent_required'

export interface AdminAppLaunchSignup {
  id: string
  email: string
  apps: AppLaunchApp[]
  createdAt: string
  updatedAt: string
}

export interface AdminAppLaunchSignups {
  signups: AdminAppLaunchSignup[]
  totals: Record<AppLaunchApp, number>
}

/** The consent box's text, word for word, on the form and in the privacy policy. */
export const APP_LAUNCH_CONSENT_TEXT = 'Email me once when this app launches. You can ask us to delete this at any time.'
