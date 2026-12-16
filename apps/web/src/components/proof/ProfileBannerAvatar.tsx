'use client'

import { useI18n } from '@/lib/i18n/context'

interface Props {
  displayName: string
  handle: string
  avatarUrl?: string | null
  bannerUrl?: string | null
  compact?: boolean
}

export function initialsOf(displayName: string, handle: string): string {
  const src = (displayName || handle || '?').trim()
  const words = src.split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase()
  }
  return src.slice(0, 2).toUpperCase()
}

/**
 * Full-bleed profile banner with overlapping circular avatar (with clean cryptographic gradient
 * and initials monogram fallbacks when no banner or avatar has been set yet).
 */
export default function ProfileBannerAvatar({ displayName, handle, avatarUrl, bannerUrl, compact = false }: Props) {
  const { t } = useI18n()
  const bannerHeight = compact ? 'h-28 sm:h-32' : 'h-36 sm:h-48'
  const avatarSize = compact ? 'h-16 w-16 sm:h-20 sm:w-20 text-xl' : 'h-20 w-20 sm:h-24 sm:w-24 text-2xl'
  const avatarOverlap = compact ? '-mt-8 sm:-mt-10' : '-mt-10 sm:-mt-12'

  return (
    <div>
      {/* Profile Banner */}
      <div
        className={`relative w-full overflow-hidden rounded-t-2xl border-b border-gray-800/80 ${bannerHeight}`}
      >
        {bannerUrl ? (
          <img
            src={bannerUrl}
            alt={t('identity.bannerAlt', { name: displayName })}
            className="h-full w-full object-cover"
          />
        ) : (
          <div
            aria-hidden="true"
            className="h-full w-full bg-gradient-to-br from-blue-950 via-slate-900 to-indigo-950"
          >
            <div className="h-full w-full bg-[radial-gradient(circle_at_25%_30%,rgba(59,130,246,0.28),transparent_55%),radial-gradient(circle_at_80%_70%,rgba(99,102,241,0.22),transparent_50%)]" />
          </div>
        )}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-gray-900/90 to-transparent"
        />
      </div>

      {/* Overlapping Avatar Circle */}
      <div className={`relative z-10 px-6 ${avatarOverlap}`}>
        <div
          className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full border-4 border-gray-900 bg-gradient-to-br from-blue-600 to-indigo-700 font-bold tracking-tight text-white shadow-xl ${avatarSize}`}
        >
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={t('identity.avatarAlt', { name: displayName })}
              className="h-full w-full object-cover"
            />
          ) : (
            <span aria-hidden="true">{initialsOf(displayName, handle)}</span>
          )}
        </div>
      </div>
    </div>
  )
}
