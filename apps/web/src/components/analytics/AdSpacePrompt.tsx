'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRightIcon } from '@/components/icons'
import { Badge } from '@/components/ui'
import { full } from '@/components/analytics/format'
import type { LayoutItem } from '@/lib/analytics/types'
import { adSpacePromptDismissKey, adSpaceSetupHref, shouldShowAdSpacePrompt } from '@/lib/conversion-bridges'

/**
 * Non-intrusive, dismissible Monetization bridge (IA-3 / LIV-262):
 * Shown on a manageable live space's Analytics dashboard once it has meaningful visitor
 * traffic and no Ad Spaces placed yet. Clearly labeled Partner / Early Access.
 */
export function AdSpacePrompt({
  virviSceneId,
  canManage,
  ended,
  uniqueVisitors,
  layoutStatus,
  layout,
}: {
  virviSceneId: string | null
  canManage: boolean
  ended: boolean
  uniqueVisitors: number | null | undefined
  layoutStatus: 'loading' | 'error' | 'ready'
  layout: LayoutItem[] | null | undefined
}) {
  // Start hidden until localStorage is checked on the client so dismissed prompts never flash.
  const [dismissed, setDismissed] = useState(true)

  useEffect(() => {
    if (!virviSceneId) {
      setDismissed(true)
      return
    }
    try {
      setDismissed(window.localStorage.getItem(adSpacePromptDismissKey(virviSceneId)) === '1')
    } catch {
      setDismissed(false)
    }
  }, [virviSceneId])

  const hasAdSpaces = (layout ?? []).some((item) => item.type === 'ad_space')
  const show = shouldShowAdSpacePrompt({
    virviSceneId,
    canManage,
    ended,
    uniqueVisitors,
    hasAdSpaces,
    layoutKnown: layoutStatus === 'ready',
    dismissed,
  })
  if (!show || !virviSceneId || uniqueVisitors == null) return null

  const dismiss = () => {
    setDismissed(true)
    try {
      window.localStorage.setItem(adSpacePromptDismissKey(virviSceneId), '1')
    } catch {
      // Storage unavailable (private mode); hidden for this session.
    }
  }

  return (
    <aside
      aria-label="Ad Spaces suggestion"
      className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-gray-800 bg-gray-900/90 px-4 py-3.5"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-white">Turn visitor traffic into Ad Spaces</p>
          <Badge tone="info">Partner · Early Access</Badge>
        </div>
        <p className="text-xs leading-relaxed text-gray-400">
          This space reached {full(uniqueVisitors)} visitors and doesn&apos;t have an Ad Space placed yet. Add one in your space so Virvi&apos;s team can connect partner campaigns while self-serve campaigns are in development.
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Link
          href={adSpaceSetupHref(virviSceneId)}
          className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-gray-700"
        >
          Add an Ad Space
          <ArrowUpRightIcon size={13} />
        </Link>
        <button
          type="button"
          onClick={dismiss}
          className="rounded-md px-2.5 py-1.5 text-xs text-gray-400 transition-colors hover:bg-gray-800 hover:text-white"
        >
          Dismiss
        </button>
      </div>
    </aside>
  )
}
