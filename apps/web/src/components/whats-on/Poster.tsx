'use client'
// An event's picture (LIV-244), or when it has none or it won't load, its world's colour with the world's name.
import { useState, type CSSProperties } from 'react'
import { woPlatform, type PublicEvent } from '@/lib/whats-on'

export function Poster({ e, className = '', eager = false }: { e: Pick<PublicEvent, 'imageUrl' | 'platform'>; className?: string; eager?: boolean }) {
  const [broken, setBroken] = useState(false)
  const p = woPlatform(e.platform)
  if (!e.imageUrl || broken) {
    return <div aria-hidden="true" className={`wo-poster-fallback text-sm ${className}`} style={{ '--tone': p.tone } as CSSProperties}>{p.name}</div>
  }
  return (
    <img src={e.imageUrl} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
      onError={() => setBroken(true)} className={`object-cover ${className}`} />
  )
}

/** The world's name with its colour bar. */
export function WorldTag({ platform, className = '' }: { platform: string; className?: string }) {
  const p = woPlatform(platform)
  return (
    <span className={`inline-flex items-center gap-2 text-xs font-medium ${className}`} style={{ color: p.tone }}>
      <span aria-hidden="true" className="inline-block h-1.5 w-4 rounded-full" style={{ background: p.tone }} />{p.name}
    </span>
  )
}
