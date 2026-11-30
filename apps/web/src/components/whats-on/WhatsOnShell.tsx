'use client'
// The frame around What's on's pages (LIV-244): its own header and footer, not the dashboard's.
import type { ReactNode } from 'react'
import { signinPath } from '@/lib/landing-route'
import { woDisplay } from '@/lib/whats-on-fonts'

export function WhatsOnShell({ children }: { children: ReactNode }) {
  return (
    <div className={`wo-world ${woDisplay.variable} min-h-screen overflow-x-hidden`}>
      <header className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-5 sm:px-6">
        <a href="/whats-on/" className="flex items-center gap-3">
          <img src="/virvi-logo-light.svg" alt="Virvi" className="h-6 w-auto" />
          <span className="wo-display text-xl font-bold text-[var(--wo-amber)]">What's on</span>
        </a>
        <a href={signinPath('/events')} className="text-sm text-[var(--wo-mist)] hover:text-[var(--wo-paper)]">Host an event</a>
      </header>
      <main>{children}</main>
      <footer className="mx-auto max-w-5xl px-4 pb-16 pt-6 sm:px-6">
        <div className="flex flex-col gap-5 border-t border-[var(--wo-rule)] pt-10 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="wo-display text-3xl font-bold">Putting something on?</h2>
            <p className="mt-2 max-w-md text-[var(--wo-mist)]">Run your event with Virvi: screens, giveaways and BEATs for everyone who comes, and a listing on Decentraland's calendar.</p>
          </div>
          <a href={signinPath('/events', 'register')} className="shrink-0 rounded-full bg-[var(--wo-amber)] px-6 py-3 text-sm font-semibold text-[var(--wo-ink)] hover:brightness-110">Host your event</a>
        </div>
        <p className="mt-8 text-xs text-[var(--wo-mist)]">Listings come from each platform's public calendar and refresh every 15 minutes. Times are in your time zone.</p>
      </footer>
    </div>
  )
}
