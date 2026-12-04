'use client'
import { useAuth } from '@/lib/auth'
import { useRouter, usePathname } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useApi } from '@/lib/api'
import { scenePassAllows, trialAllows } from '@/lib/session'
import { openSignUp, signedInNote, takeMovedHeadsetNotice, trialNav } from '@/lib/trial'
import { signinPath } from '@/lib/landing-route'
import { isInvitePath } from '@/lib/studio-people'
import { navActive } from '@/lib/nav'
import { useBeatAvailability } from '@/lib/use-beats'
import { useStudioAvailable } from '@/lib/use-studio'
import { beatsExplainerFor, beatsNavVisible } from '@/lib/beats'
import { GoToBeat } from '@/components/beats/GoToBeat'
import { VerifyEmailBanner } from '@/components/VerifyEmailBanner'
import { TermsGate } from '@/components/TermsGate'
import { PrivacyGate } from '@/components/PrivacyGate'
import { MobileNavDrawer } from '@/components/MobileNavDrawer'
import { PillarTabs } from '@/components/PillarTabs'
import { LiveEventPill } from '@/components/events/LiveEventPill'
import Link from 'next/link'
import { BrandMark } from '@/components/BrandMark'
import { NotificationBell } from '@/components/NotificationBell'
import { AssistantButton, useAssistantAccess, useAssistantOpenRequest, useAssistantShortcut } from '@/components/assistant/AssistantButton'
import { AssistantPanel } from '@/components/assistant/AssistantPanel'
import {
  ArrowUpRightIcon, BookIcon, BugIcon, CalendarIcon, ChartIcon, ContractsIcon, GearIcon, GiftIcon, HangerIcon, LayersIcon, LockIcon,
  MenuIcon, ScenesIcon, ShieldIcon, SparkleIcon,
} from '@/components/icons'
import { siteLinks } from '@/lib/site'
import { reporter } from '@/lib/errors/reporter'

/** `description` shows as the item's tooltip (what the page is for, where the label alone is ambiguous). */
type NavItem = { href: string; label: string; icon: (p: { size?: number }) => React.ReactElement; description?: string }
type NavSection = { label: string; items: NavItem[] }

const DESIGN_STUDIO_ITEM: NavItem = {
  href: '/studio',
  label: 'Design Studio',
  icon: SparkleIcon,
  description: 'AI wearables, emotes, buildings and decor',
}

const WORKSPACE_ITEMS: NavItem[] = [
  { href: '/scenes', label: 'Spaces', icon: ScenesIcon, description: 'Scenes, Hyperfy worlds, Sync and AR' },
  { href: '/events', label: 'Events', icon: CalendarIcon, description: 'Events, Live Console and Streaming' },
  { href: '/rewards', label: 'Rewards', icon: GiftIcon, description: 'Drops, BEATs and Live Raffles' },
  { href: '/contracts', label: 'Contracts', icon: ContractsIcon, description: 'Revenue-sharing split contracts and BEAT tokens' },
  { href: '/library', label: 'Library', icon: LayersIcon, description: 'My Library and the open-source Catalog' },
  { href: '/analytics', label: 'Analytics', icon: ChartIcon, description: 'Visitors, heatmaps and ad impressions' },
]

const SYSTEM_ITEMS: NavItem[] = [{ href: '/settings', label: 'Settings', icon: GearIcon }]
const ADMIN_ITEM: NavItem = { href: '/admin', label: 'Admin', icon: ShieldIcon }

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout, signOut, scenePass } = useAuth()
  const apiNow = useApi()
  const [sceneTitle, setSceneTitle] = useState('this scene')
  const [signedIn, setSignedIn] = useState<string | null>(null)
  const [headsetMoved, setHeadsetMoved] = useState<string | null>(null)
  // The account whose Terms agreement is known, so the privacy notice may follow it
  const [termsAgreedFor, setTermsAgreedFor] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const router = useRouter()
  const pathname = usePathname()

  // A trial has Design Studio and Spaces; Analytics, Events and Rewards open their demos; everything else stays visible
  // but locked. It calls no account-only route from here (no scene title, org or notification fetches), and the studio probe
  // is on a route trials may use.
  const trial = !!user?.trial
  const { access: assistantAccess, refresh: refreshAssistant } = useAssistantAccess(!!user && !trial && !scenePass)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const toggleAssistant = useCallback(() => setAssistantOpen((v) => !v), [])
  useAssistantShortcut(assistantAccess.state !== 'hidden', toggleAssistant)
  useAssistantOpenRequest(assistantAccess.state !== 'hidden', useCallback(() => setAssistantOpen(true), []))
  const studioOn = useStudioAvailable()
  const beatsOn = beatsNavVisible(useBeatAvailability(), { trial, scenePass: !!scenePass })
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])

  // Close mobile drawer whenever navigation completes
  useEffect(() => { setDrawerOpen(false) }, [pathname])

  const navSections = useMemo<NavSection[]>(() => {
    if (scenePass) return []
    const workspace = studioOn !== false || trial ? [DESIGN_STUDIO_ITEM, ...WORKSPACE_ITEMS] : WORKSPACE_ITEMS
    const system = user?.role === 'admin' ? [...SYSTEM_ITEMS, ADMIN_ITEM] : SYSTEM_ITEMS
    return [
      { label: 'Workspace', items: workspace },
      { label: 'System', items: system },
    ]
  }, [user?.role, scenePass, studioOn, trial])

  useEffect(() => {
    if (!loading && !user) {
      // The bare /beats page sends anyone signed out to the BEAT landing page (/beat) instead of sign-in
      if (beatsExplainerFor(window.location.pathname, window.location.search)) return
      const here = window.location.pathname + window.location.search
      // A design's invite link is often someone's first visit: it opens on sign-up (sign in is beside it)
      router.push(signinPath(here, isInvitePath(window.location.pathname) ? 'register' : undefined))
    }
  }, [user, loading, router])

  // Back from Google or Discord sign-in: say so once, naming the action that was blocked
  useEffect(() => {
    if (!user || user.trial) return
    try {
      const from = sessionStorage.getItem('virvi.signedInFrom')
      if (from === null) return
      sessionStorage.removeItem('virvi.signedInFrom')
      setSignedIn(signedInNote(from))
    } catch {}
  }, [user])

  // A sign-in that moved the trial's paired headset onto the account: say so once
  useEffect(() => {
    if (!user || user.trial) return
    try {
      const note = takeMovedHeadsetNotice(localStorage)
      if (note) setHeadsetMoved(note)
    } catch {}
  }, [user])

  // A scene pass may only open its own scene's analytics; anything else goes to sign-in.
  useEffect(() => {
    if (!loading && user && scenePass && !scenePassAllows(window.location.pathname, window.location.search, scenePass)) {
      router.push(signinPath(window.location.pathname + window.location.search))
    }
  }, [user, loading, scenePass, pathname, router])

  // The pass's only scene is the one it was minted for; its name goes in the banner.
  const passSceneId = scenePass?.sceneId
  useEffect(() => {
    if (!passSceneId) return
    let cancelled = false
    apiNow.getScenes()
      .then((r) => { if (!cancelled) setSceneTitle(r.scenes?.[0]?.name ?? 'this scene') })
      .catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passSceneId])

  if (loading) return <div className="flex h-screen items-center justify-center"><p>Loading...</p></div>
  if (!user) return typeof window !== 'undefined' && beatsExplainerFor(window.location.pathname, window.location.search) ? <GoToBeat /> : null

  const here = typeof window === 'undefined' ? pathname : window.location.pathname + window.location.search
  const locked = trial && !trialAllows(pathname)
  const askSignUp = (action: string, label?: string, tab?: 'create' | 'signin') => { openSignUp({ action, ctx: { label }, tab }).catch(() => {}) }
  const brandHref = trial ? '/studio' : '/scenes'

  const renderSidebarBody = (onNavigate?: () => void) => (
    <>
      <nav aria-label="Workspace" className="flex-1 overflow-y-auto px-3 py-4">
        {navSections.map((section, i) => (
          <div key={section.label} className={i > 0 ? 'mt-4 border-t border-gray-800 pt-4' : ''}>
            <p className="px-3 pb-2 text-[11px] font-medium uppercase tracking-[0.2em] text-gray-500">{section.label}</p>
            {section.items.map(({ href, label, icon: NavIcon, description }) => {
              const open = trial ? trialNav(href) : { href, demo: false }
              if (!open) {
                return (
                  <button key={href} type="button" title={description} onClick={() => { onNavigate?.(); askSignUp(`nav:${href}`, label) }}
                    className="relative mb-0.5 flex w-full items-center gap-3 whitespace-nowrap rounded-md px-3 py-2 text-left text-sm text-gray-500 transition-colors hover:bg-white/[0.03] hover:text-gray-300">
                    <span className="text-gray-600"><NavIcon size={18} /></span>
                    {label}
                    <span className="ml-auto text-gray-600"><LockIcon size={14} /></span>
                    <span className="sr-only">(needs a free account)</span>
                  </button>
                )
              }
              const active = navActive(pathname, open.href)
              return (
                <Link key={href} href={open.href} title={description} aria-current={active ? 'page' : undefined} onClick={onNavigate}
                  className={`relative mb-0.5 flex items-center gap-3 whitespace-nowrap rounded-md px-3 py-2 text-sm transition-colors ${active ? 'bg-white/[0.05] text-white' : 'text-gray-400 hover:bg-white/[0.03] hover:text-white'}`}>
                  {active && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent" />}
                  <span className={active ? 'text-accent' : 'text-gray-500'}><NavIcon size={18} /></span>
                  {label}
                  {open.demo && <span className="ml-auto rounded border border-gray-700 px-1.5 py-px text-[10px] font-medium uppercase tracking-wider text-gray-400">Demo</span>}
                </Link>
              )
            })}
          </div>
        ))}

        {/* Trust & Identity: Virvi Proof, upcoming split contracts, transparency & continuity */}
        {!scenePass && (
          <div className="mt-4 border-t border-gray-800 pt-4">
            <p className="px-3 pb-2 text-[11px] font-medium uppercase tracking-[0.2em] text-gray-500">Trust</p>
            <Link
              href={trial ? '/proof/' : '/proof/manage/'}
              onClick={onNavigate}
              title="Free cryptographic identity, passkeys, security keys & external account proofs"
              className="mb-0.5 flex items-center gap-3 rounded-md px-3 py-1.5 text-sm text-gray-400 transition-colors hover:bg-white/[0.03] hover:text-white"
            >
              <span className="text-gray-500"><ShieldIcon size={16} /></span>
              Virvi Proof
            </Link>
            <a
              href="/trust/reputation/"
              title="Cross-world Dharma & Karma community reputation anchored to Virvi Proof"
              className="mb-0.5 flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-sm text-gray-400 transition-colors hover:bg-white/[0.03] hover:text-white"
            >
              <span>Reputation</span>
              <span className="text-gray-600"><ArrowUpRightIcon size={14} /></span>
            </a>
            <a
              href="/trust/"
              title="Virvi Proof, reputation, upcoming revenue-sharing split contracts, build transparency & continuity"
              className="mb-0.5 flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-sm text-gray-400 transition-colors hover:bg-white/[0.03] hover:text-white"
            >
              <span>Trust &amp; Contracts</span>
              <span className="text-gray-600"><ArrowUpRightIcon size={14} /></span>
            </a>
          </div>
        )}

        {/* Public / Attendee Portal links: kept handy without cluttering primary Creator Workspace */}
        {!scenePass && (
          <div className="mt-4 border-t border-gray-800 pt-4">
            <p className="px-3 pb-2 text-[11px] font-medium uppercase tracking-[0.2em] text-gray-500">Portal</p>
            {!trial && (
              <Link href="/collection" aria-current={navActive(pathname, '/collection') ? 'page' : undefined} onClick={onNavigate}
                className={`mb-0.5 flex items-center gap-3 rounded-md px-3 py-1.5 text-sm transition-colors ${navActive(pathname, '/collection') ? 'bg-white/[0.05] text-white' : 'text-gray-400 hover:bg-white/[0.03] hover:text-white'}`}>
                <span className={navActive(pathname, '/collection') ? 'text-accent' : 'text-gray-500'}><HangerIcon size={16} /></span>
                My Collection
              </Link>
            )}
            <a href="/whats-on/" className="mb-0.5 flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-sm text-gray-400 transition-colors hover:bg-white/[0.03] hover:text-white">
              <span>What&apos;s on</span>
              <span className="text-gray-600"><ArrowUpRightIcon size={14} /></span>
            </a>
            <a href="/cities/" className="mb-0.5 flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-sm text-gray-400 transition-colors hover:bg-white/[0.03] hover:text-white">
              <span>Virvi City</span>
              <span className="text-gray-600"><ArrowUpRightIcon size={14} /></span>
            </a>
          </div>
        )}
      </nav>

      {/* Help: always here, whatever the session (LIV-66 §4) */}
      <div className="border-t border-gray-800 px-3 py-2">
        <p className="px-3 pb-1 pt-1 text-[11px] font-medium uppercase tracking-[0.2em] text-gray-500">Help</p>
        <a href={siteLinks().docs} target="_blank" rel="noopener"
          className="flex w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm text-gray-400 transition-colors hover:bg-white/[0.03] hover:text-white">
          <span className="text-gray-500"><BookIcon size={17} /></span>
          Docs
        </a>
        <button type="button" onClick={() => { onNavigate?.(); reporter.openReport() }}
          className="flex w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm text-gray-400 transition-colors hover:bg-white/[0.03] hover:text-white">
          <span className="text-gray-500"><BugIcon size={17} /></span>
          Report a bug
        </button>
      </div>
      <div className="flex items-center gap-3 border-t border-gray-800 px-4 py-3 md:px-6">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-gray-800 text-sm font-semibold text-gray-200">
          {(user.displayName || '?').trim().charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-gray-100">{user.displayName}</p>
          {trial ? (
            <p className="text-xs text-gray-500">
              <button type="button" onClick={() => { onNavigate?.(); askSignUp('signup') }} className="hover:text-white">Sign up</button>
              {' · '}
              <button type="button" onClick={() => { onNavigate?.(); askSignUp('signin', undefined, 'signin') }} className="hover:text-white">Sign in</button>
            </p>
          ) : (
            <button type="button" onClick={signOut} className="text-xs text-gray-500 hover:text-white">Sign out</button>
          )}
        </div>
      </div>
    </>
  )

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      {/* Compact sticky mobile top bar (< md); navigation opens in MobileNavDrawer */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-gray-800 bg-gray-950/95 px-4 py-3 backdrop-blur md:hidden">
        <div className="flex items-center gap-2.5">
          {!scenePass && (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation"
              aria-expanded={drawerOpen}
              className="rounded-md p-1.5 text-gray-300 hover:bg-white/[0.05] hover:text-white"
            >
              <MenuIcon size={20} />
            </button>
          )}
          <BrandMark href={brandHref} />
        </div>
        {!trial && !scenePass && (
          <div className="flex items-center gap-1">
            <AssistantButton access={assistantAccess} open={assistantOpen} onToggle={toggleAssistant} />
            <NotificationBell />
          </div>
        )}
      </header>

      <MobileNavDrawer open={drawerOpen} onClose={closeDrawer} brandHref={brandHref}>
        {renderSidebarBody(closeDrawer)}
      </MobileNavDrawer>

      {/* Desktop sticky sidebar (md+) */}
      <aside className="hidden shrink-0 flex-col border-r border-gray-800 bg-gray-950 md:sticky md:top-0 md:flex md:h-screen md:w-64">
        <div className="flex items-center justify-between gap-3 px-6 pt-5">
          <BrandMark href={brandHref} />
          {/* The bell: signed-in accounts only (a trial has no notifications, and a scene pass may call nothing else) */}
          {!trial && !scenePass && (
            <div className="flex items-center gap-1">
              <AssistantButton access={assistantAccess} open={assistantOpen} onToggle={toggleAssistant} />
              <NotificationBell />
            </div>
          )}
        </div>
        {renderSidebarBody()}
      </aside>

      <AssistantPanel access={assistantAccess} open={assistantOpen} onClose={() => setAssistantOpen(false)} onRefresh={refreshAssistant} />
      <main className="min-w-0 flex-1 px-4 py-5 md:px-10 md:py-8">
        {scenePass && (
          <div className="mb-4 rounded-md border border-gray-800 bg-gray-900 px-4 py-2 text-sm text-gray-300">
            Signed in from {sceneTitle} — <Link className="underline" href={signinPath(here)} onClick={logout}>sign in for full access</Link>
          </div>
        )}
        {trial && (
          <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-4 py-2 text-sm text-blue-100" role="status">
            <span>You're trying Virvi. Create an account to save your work</span>
            {user.expiresAt && <span className="text-blue-200/70">Your trial is kept until {new Date(user.expiresAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</span>}
            <span className="ml-auto flex items-center gap-3">
              <button type="button" onClick={() => askSignUp('signin', undefined, 'signin')} className="text-blue-200/80 underline underline-offset-2 hover:text-white">Sign in</button>
              <button type="button" onClick={() => askSignUp('signup')} className="clip-corner bg-accent px-3 py-1 font-semibold text-accent-ink hover:bg-accent-hover">Sign up</button>
            </span>
          </div>
        )}
        {!trial && !scenePass && user?.id && <VerifyEmailBanner userId={user.id} />}
        {!trial && !scenePass && user?.id && <TermsGate key={`terms-${user.id}`} onSignOut={signOut} onAgreed={() => setTermsAgreedFor(user.id)} />}
        {/* The privacy notice comes after the Terms, never on top of them */}
        {!trial && !scenePass && user?.id && termsAgreedFor === user.id && <PrivacyGate key={`privacy-${user.id}`} userId={user.id} onSignOut={signOut} />}
        {signedIn && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-emerald-500/40 px-4 py-2 text-sm text-emerald-200" role="status">
            <span>{signedIn}</span>
            <button type="button" onClick={() => setSignedIn(null)} aria-label="Dismiss" className="text-emerald-300 hover:text-white">✕</button>
          </div>
        )}
        {headsetMoved && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-emerald-500/40 px-4 py-2 text-sm text-emerald-200" role="status">
            <span>{headsetMoved}</span>
            <button type="button" onClick={() => setHeadsetMoved(null)} aria-label="Dismiss" className="text-emerald-300 hover:text-white">✕</button>
          </div>
        )}
        {!scenePass && !locked && (
          <>
            <LiveEventPill />
            <PillarTabs pathname={pathname} beatsOn={beatsOn} trial={trial} onLocked={(href, label) => askSignUp(`nav:${href}`, label)} />
          </>
        )}
        {locked ? (
          <div className="mx-auto mt-10 max-w-md text-center">
            <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-gray-900 text-gray-400"><LockIcon size={22} /></span>
            <h1 className="text-xl font-semibold">This needs a free account</h1>
            <p className="mt-2 text-sm text-gray-400">You're trying Virvi. Create an account to open the rest of it. Your trial designs and scenes come with you.</p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button type="button" onClick={() => askSignUp(`nav:${pathname}`, 'this page')}
                className="clip-corner bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-hover">Sign up</button>
              <Link href="/scenes" className="text-sm text-blue-300 underline">Back to your spaces</Link>
            </div>
          </div>
        ) : children}
      </main>
    </div>
  )
}
