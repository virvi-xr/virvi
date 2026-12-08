'use client'
// An event's picture (LIV-244 + LIV-289), or when it has none or it won't load, its world's colour with the world's name.
import { useState, type CSSProperties } from 'react'
import { eventWorldBadges, woPlatform, type PublicEvent } from '@/lib/whats-on'

export function Poster({ e, className = '', eager = false }: { e: Pick<PublicEvent, 'imageUrl' | 'platform' | 'platformName'>; className?: string; eager?: boolean }) {
  const [broken, setBroken] = useState(false)
  const p = woPlatform(e.platform, e.platformName)
  if (!e.imageUrl || broken) {
    return <div aria-hidden="true" className={`wo-poster-fallback text-sm ${className}`} style={{ '--tone': p.tone } as CSSProperties}>{p.name}</div>
  }
  return (
    <img src={e.imageUrl} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
      onError={() => setBroken(true)} className={`object-cover ${className}`} />
  )
}

/** The world's name with its colour bar (or multiple worlds for multi-location / simulcast events). */
export function WorldTag({
  platform,
  platformName,
  locations,
  className = '',
}: {
  platform: string
  platformName?: string | null
  locations?: PublicEvent['locations']
  className?: string
}) {
  const badges = eventWorldBadges({ platform, platformName, locations })
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium ${className}`}>
      {badges.map((b, idx) => (
        <span key={b.slug} className="inline-flex items-center gap-1.5" style={{ color: b.tone }}>
          {idx === 0 ? (
            <span aria-hidden="true" className="inline-block h-1.5 w-4 rounded-full" style={{ background: b.tone }} />
          ) : (
            <span aria-hidden="true" className="text-gray-500">·</span>
          )}
          {b.name}
        </span>
      ))}
    </span>
  )
}
