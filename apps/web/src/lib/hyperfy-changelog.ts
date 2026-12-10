import { compareHudVersions } from '@virvixr/shared'

/**
 * LIV-33: the headline of each Virvi app release for Hyperfy, newest first, from the public changelog
 * (apps/docs/.../sdk/hyperfy/changelog.md; a test keeps the two in step). The Sync page lists what a world that's
 * behind is missing.
 */
export const HYPERFY_CHANGELOG: readonly { version: string; highlights: readonly string[] }[] = [
  { version: '1.10.0', highlights: ['Hidden model colliders'] },
  { version: '1.9.0', highlights: ['Rules just for the person who clicks'] },
  { version: '1.8.0', highlights: ['Fallback streams in the HUD'] },
  { version: '1.7.0', highlights: ['Captions on scheduled showings'] },
  { version: '1.6.0', highlights: ['Readable alerts'] },
  { version: '1.5.0', highlights: ['Captions'] },
  { version: '1.4.0', highlights: ['BEATs'] },
  { version: '1.3.0', highlights: ['Widgets for your apps'] },
  { version: '1.2.0', highlights: ['Click rules'] },
  { version: '1.1.0', highlights: ['Click actions in the HUD'] },
  { version: '1.0.0', highlights: ['Release reporting'] },
]

export const HYPERFY_CHANGELOG_URL = '/docs/sdk/hyperfy/changelog/'

/** "New since 1.3.0: BEATs, Captions and Readable alerts." for a world that's behind; null when it isn't or its release is unknown. */
export function appMissingNote(app: { version: string | null; latest: string; behind: boolean } | null | undefined, max = 5): string | null {
  if (!app?.behind || !app.version) return null
  const all = [...new Set(HYPERFY_CHANGELOG
    .filter((r) => compareHudVersions(r.version, app.version!) > 0 && compareHudVersions(r.version, app.latest) <= 0)
    .flatMap((r) => r.highlights))]
  if (!all.length) return null
  const more = Math.max(0, all.length - max)
  const items = more ? [...all.slice(0, max), `${more} more`] : all
  const list = items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]
  return `New since ${app.version}: ${list}.`
}
