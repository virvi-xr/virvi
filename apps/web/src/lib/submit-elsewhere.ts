/**
 * Prepared "Submit on <platform>" hand-off for platforms without a public create-event API (LIV-90).
 * Formats event details ready to copy, points to the platform's submission page, and lets the host paste back the URL.
 */

export interface SubmitLocationLike {
  platformSlug: string
  platformName: string
  label?: string | null
  joinUrl?: string | null
}

export interface SubmitTarget {
  slug: string
  name: string
  submitUrl: string
  note: string
}

export const CURATED_SUBMIT_TARGETS: SubmitTarget[] = [
  {
    slug: 'second-life',
    name: 'Second Life',
    submitUrl: 'https://secondlife.com/my/community/events/edit.php',
    note: 'Second Life requires sign-in and charges a small listing fee per event.',
  },
  {
    slug: 'vrchat',
    name: 'VRChat',
    submitUrl: 'https://vrchat.com/home',
    note: 'Open your VRChat group calendar, add the event, then paste the listing URL below.',
  },
  {
    slug: 'spatial',
    name: 'Spatial',
    submitUrl: 'https://www.spatial.io',
    note: 'Schedule the event in your Spatial space, then paste the event link below.',
  },
  {
    slug: 'roblox',
    name: 'Roblox',
    submitUrl: 'https://create.roblox.com/dashboard/creations',
    note: 'Create the event in Roblox Creator Hub, then paste the public event URL below.',
  },
  {
    slug: 'somnium-space',
    name: 'Somnium Space',
    submitUrl: 'https://somniumspace.com',
    note: 'Submit the event on Somnium Space, then paste the live listing URL below.',
  },
  {
    slug: 'the-sandbox',
    name: 'The Sandbox',
    submitUrl: 'https://www.sandbox.game',
    note: 'Submit on The Sandbox events calendar, then paste the link below.',
  },
  {
    slug: 'voxels',
    name: 'Voxels',
    submitUrl: 'https://www.voxels.com/events',
    note: 'Add your event to the Voxels calendar, then paste the listing URL below.',
  },
  {
    slug: 'resonite',
    name: 'Resonite',
    submitUrl: 'https://resonite.com',
    note: 'Post your session details in Resonite, then paste any web link below.',
  },
  {
    slug: 'mona',
    name: 'Mona',
    submitUrl: 'https://monaverse.com',
    note: 'Create your event on Mona, then paste the listing link below.',
  },
  {
    slug: 'cluster',
    name: 'Cluster',
    submitUrl: 'https://cluster.mu',
    note: 'Create your event on Cluster, then paste its public URL below.',
  },
]

const CURATED_BY_SLUG = new Map(CURATED_SUBMIT_TARGETS.map((t) => [t.slug, t]))

/**
 * Returns platforms to offer in the "Submit on another platform" selector:
 * non-Decentraland platforms from the event's locations come first, followed by the curated list.
 */
export function submitTargetsForEvent(
  locations: SubmitLocationLike[] = [],
  registry: Array<{ slug: string; name: string; homepageUrl?: string | null }> = [],
): SubmitTarget[] {
  const seen = new Set<string>(['decentraland'])
  const out: SubmitTarget[] = []
  const regBySlug = new Map(registry.map((p) => [p.slug, p]))

  for (const loc of locations) {
    const slug = loc.platformSlug === 'secondlife' ? 'second-life' : loc.platformSlug
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    const curated = CURATED_BY_SLUG.get(slug)
    if (curated) {
      out.push(curated)
      continue
    }
    const reg = regBySlug.get(slug)
    const submitUrl = reg?.homepageUrl || (loc.joinUrl && loc.joinUrl.startsWith('https://') ? loc.joinUrl : '')
    if (submitUrl) {
      out.push({
        slug,
        name: reg?.name || loc.platformName || slug,
        submitUrl,
        note: `Submit your event on ${reg?.name || loc.platformName || slug}, then paste the resulting listing URL below.`,
      })
    }
  }

  for (const curated of CURATED_SUBMIT_TARGETS) {
    if (!seen.has(curated.slug)) {
      seen.add(curated.slug)
      out.push(curated)
    }
  }
  return out
}

export interface SubmissionEventInput {
  name: string
  description?: string | null
  startTime?: string | null
  endTime?: string | null
  timezone?: string | null
  imageUrl?: string | null
}

function formatDuration(startMs: number, endMs: number): string | null {
  const mins = Math.round((endMs - startMs) / 60_000)
  if (mins <= 0) return null
  if (mins % 60 === 0) return `${mins / 60} h`
  if (mins > 60) return `${Math.floor(mins / 60)} h ${mins % 60} min`
  return `${mins} min`
}

/** Formats plain-text event details ready to paste into another platform's event form. */
export function formatEventSubmissionCopy(
  event: SubmissionEventInput,
  location?: Pick<SubmitLocationLike, 'label' | 'joinUrl' | 'platformName'> | null,
  locale = 'en-US',
): string {
  const lines: string[] = [`Title: ${event.name.trim()}`]
  const tz = event.timezone?.trim() || 'UTC'
  if (event.startTime) {
    const start = new Date(event.startTime)
    if (!Number.isNaN(start.getTime())) {
      const fmt = (d: Date, timeZone: string) =>
        d.toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
      let when = ''
      try {
        when = `${fmt(start, tz)} (${tz})`
      } catch {
        when = `${fmt(start, 'UTC')} (UTC)`
      }
      if (event.endTime) {
        const end = new Date(event.endTime)
        if (!Number.isNaN(end.getTime())) {
          const dur = formatDuration(start.getTime(), end.getTime())
          if (dur) when += ` · ${dur}`
        }
      }
      lines.push(`When: ${when}`)
      if (tz !== 'UTC') {
        lines.push(`UTC: ${fmt(start, 'UTC')} UTC`)
      }
    }
  }
  if (location) {
    const parts = [location.label?.trim() || location.platformName, location.joinUrl?.trim()].filter(Boolean)
    if (parts.length) lines.push(`Location: ${parts.join(' — ')}`)
  }
  if (event.imageUrl?.trim()) {
    lines.push(`Cover image: ${event.imageUrl.trim()}`)
  }
  if (event.description?.trim()) {
    lines.push('', event.description.trim())
  }
  return lines.join('\n')
}
