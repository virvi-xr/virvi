'use client'
// The frame around What's on's pages (LIV-244, LIV-260): Public / Attendee Portal header with Creator Workspace handoff.
import type { ReactNode } from 'react'
import { useAuth } from '@/lib/auth'

export function WhatsOnShell({ children }: { children: ReactNode }) {
  const { user, scenePass } = useAuth()
  const signedIn = !!user && !user.trial && !scenePass
  return (
    <div className="wo-world min-h-screen overflow-x-clip">
      <header className="relative z-20 border-b border-gray-800/80 bg-gray-950/70 backdrop-blur">
        <nav aria-label="Public portal" className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3.5 sm:px-6">
          <a href="/" className="shrink-0"><img src="/virvi-logo-light.svg" alt="Virvi" className="h-6 w-auto" /></a>
          <a href="/whats-on/" aria-current="page" className="text-sm font-semibold text-white">What&apos;s on</a>
          <a href="/cities/" className="hidden text-sm text-gray-400 hover:text-white sm:inline">Virvi City</a>
          <a href="/beat/" className="hidden text-sm text-gray-400 hover:text-white sm:inline">BEATs</a>
          <a href="/ar/" className="hidden text-sm text-gray-400 hover:text-white md:inline">AR</a>
          <a href="/transparency/" className="hidden text-sm text-gray-400 hover:text-white md:inline">Transparency</a>
          <div className="ml-auto flex items-center gap-3">
            <a href="/whats-on/submit/" className="hidden text-sm text-gray-300 hover:text-white sm:inline">Submit an event</a>
            {signedIn ? (
              <>
                <a href="/collection" className="hidden text-sm text-gray-300 hover:text-white sm:inline">My Collection</a>
                <a href="/scenes" className="clip-corner bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">Creator Workspace</a>
              </>
            ) : (
              <a href="/whats-on/submit/" className="clip-corner bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">Host an event</a>
            )}
          </div>
        </nav>
      </header>
      <main>{children}</main>
      <footer className="mx-auto max-w-6xl px-4 pb-16 pt-10 sm:px-6">
        <div className="relative corner-notch overflow-hidden rounded-xl border border-blue-700 bg-gradient-to-br from-blue-950 via-gray-900 to-gray-900 p-6 sm:flex sm:items-end sm:justify-between sm:gap-8 sm:p-10">
          <div>
            <h2 className="text-3xl font-semibold tracking-tight text-white">Putting something on?</h2>
            <p className="mt-2 max-w-md text-gray-300">List your event across every world, or run it with Virvi: live video screens, rewards, and BEATs for everyone who comes.</p>
          </div>
          <a href="/whats-on/submit/" className="clip-corner mt-6 inline-block shrink-0 bg-accent px-6 py-3 text-sm font-semibold text-accent-ink hover:bg-accent-hover sm:mt-0">Submit your event</a>
        </div>
        <p className="mt-8 text-xs text-gray-500">Listings come from each world&apos;s public calendar and refresh every 15 minutes. Times are in your time zone.</p>
      </footer>
    </div>
  )
}
