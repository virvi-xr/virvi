'use client'

import { useEffect, useState } from 'react'
import {
  fetchPublicContinuityStatus,
  shouldShowContinuityWarning,
  type PublicContinuityStatus,
} from '@/lib/continuity'

const POLL_MS = 5 * 60_000

/**
 * Site-wide continuity alert banner ("dead man's switch").
 * Hidden when operator check-ins are current; appears across the website, dashboard,
 * /status, and /continuity whenever no admin has checked in for over 30 days.
 */
export function ContinuityWarningBanner() {
  const [status, setStatus] = useState<PublicContinuityStatus | null>(null)
  const [minimized, setMinimized] = useState(false)

  useEffect(() => {
    let active = true
    const load = () => {
      void fetchPublicContinuityStatus().then((next) => {
        if (active && next) setStatus(next)
      })
    }
    load()
    const timer = setInterval(load, POLL_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [])

  if (!shouldShowContinuityWarning(status)) return null
  const s = status!
  const lastDate = s.lastCheckInAt.slice(0, 10)

  if (minimized) {
    return (
      <div
        role="alert"
        className="sticky top-0 z-50 border-b border-amber-500/40 bg-amber-950/95 px-4 py-2 text-xs text-amber-100 backdrop-blur"
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="font-semibold text-amber-200">Virvi Continuity Warning:</strong>{' '}
            No admin check-in for {s.daysSinceCheckIn} days. Hosted Virvi may be at risk.
          </span>
          <div className="flex items-center gap-3">
            <a href="/settings/" className="underline underline-offset-2 hover:text-white">
              Export your data
            </a>
            <a href="/docs/self-hosting/overview/" className="underline underline-offset-2 hover:text-white">
              Self-host Virvi
            </a>
            <button
              type="button"
              onClick={() => setMinimized(false)}
              className="rounded border border-amber-400/40 px-2 py-0.5 text-amber-100 hover:bg-amber-900/60"
            >
              Details
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      role="alert"
      className="sticky top-0 z-50 border-b border-amber-500/50 bg-amber-950/95 px-4 py-3 text-sm text-amber-100 shadow-lg backdrop-blur"
    >
      <div className="mx-auto flex max-w-7xl flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <p className="font-semibold text-amber-200">
            Virvi Service Continuity Warning — No admin check-in for {s.daysSinceCheckIn} days (last check-in: {lastDate})
          </p>
          <p className="text-amber-100/90">
            This automated notice means Virvi&apos;s operator has not checked in for over {s.warningAfterDays} days and hosted{' '}
            <strong>virvi.io</strong> may be at risk of going unmaintained or offline. You can export all of your data now and
            re-host Virvi from open source at any time.
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs font-medium">
            <a
              href="/settings/"
              className="rounded bg-amber-400 px-2.5 py-1 font-semibold text-gray-950 hover:bg-amber-300"
            >
              Export your data (Settings)
            </a>
            <a href="/docs/dashboard/export-your-data/" className="underline underline-offset-2 hover:text-white">
              Export guide
            </a>
            <a href="/docs/self-hosting/overview/" className="underline underline-offset-2 hover:text-white">
              Self-host Virvi
            </a>
            <a href="/docs/self-hosting/disaster-recovery-drill/" className="underline underline-offset-2 hover:text-white">
              Disaster recovery drill
            </a>
            <a href="/continuity/" className="underline underline-offset-2 hover:text-white">
              Continuity policy
            </a>
            <a
              href={s.links.repository}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-white"
            >
              GitHub source
            </a>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMinimized(true)}
          className="self-start rounded border border-amber-400/40 px-2.5 py-1 text-xs text-amber-100 hover:bg-amber-900/60"
        >
          Minimize
        </button>
      </div>
    </div>
  )
}
