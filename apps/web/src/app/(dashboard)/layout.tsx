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
  BookIcon, BugIcon, CalendarIcon, ChartIcon, ContractsIcon, GearIcon, GiftIcon, HangerIcon, IdentityIcon, LayersIcon, LockIcon,
  MenuIcon, ScenesIcon, ShieldIcon, SparkleIcon, UsersIcon,
} from '@/components/icons'
import { siteLinks } from '@/lib/site'
import { reporter } from '@/lib/errors/reporter'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { LanguagePicker } from '@/components/LanguagePicker'

/** `descriptionKey` shows as the item's tooltip (what the page is for, where the label alone is ambiguous). */
type NavItem = { href: string; labelKey: MessageKey; icon: (p: { size?: number }) => React.ReactElement; descriptionKey?: MessageKey }
type NavSection = { id: string; labelKey: MessageKey; items: NavItem[] }

const DESIGN_STUDIO_ITEM: NavItem = {
  href: '/studio',
  labelKey: 'nav.studio',
  icon: SparkleIcon,
  descriptionKey: 'nav.studio.desc',
}

const WORKSPACE_ITEMS: NavItem[] = [
  { href: '/scenes', labelKey: 'nav.spaces', icon: ScenesIcon, descriptionKey: 'nav.spaces.desc' },
  { href: '/events', labelKey: 'nav.events', icon: CalendarIcon, descriptionKey: 'nav.events.desc' },
  { href: '/rewards', labelKey: 'nav.rewards', icon: GiftIcon, descriptionKey: 'nav.rewards.desc' },
  { href: '/contracts', labelKey: 'nav.contracts', icon: ContractsIcon, descriptionKey: 'nav.contracts.desc' },
  { href: '/identity', labelKey: 'nav.identity', icon: IdentityIcon, descriptionKey: 'nav.identity.desc' },
  { href: '/library', labelKey: 'nav.library', icon: LayersIcon, descriptionKey: 'nav.library.desc' },
  { href: '/analytics', labelKey: 'nav.analytics', icon: ChartIcon, descriptionKey: 'nav.analytics.desc' },
]

const COLLECTION_ITEM: NavItem = { href: '/collection', labelKey: 'nav.collection', icon: HangerIcon, descriptionKey: 'nav.collection.desc' }
const ITEM_HOLDERS_ITEM: NavItem = { href: '/item-holders', labelKey: 'nav.itemHolders', icon: UsersIcon, descriptionKey: 'nav.itemHolders.desc' }
const SYSTEM_ITEMS: NavItem[] = [{ href: '/settings', labelKey: 'nav.settings', icon: GearIcon }]
const ADMIN_ITEM: NavItem = { href: '/admin', labelKey: 'nav.admin', icon: ShieldIcon }

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout, signOut, scenePass } = useAuth()
  const { t, formatDate } = useI18n()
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
    const systemBase = trial ? SYSTEM_ITEMS : [COLLECTION_ITEM, ITEM_HOLDERS_ITEM, ...SYSTEM_ITEMS]
    const system = user?.role === 'admin' ? [...systemBase, ADMIN_ITEM] : systemBase
    return [
      { id: 'workspace', labelKey: 'nav.section.workspace', items: workspace },
      { id: 'system', labelKey: 'nav.section.system', items: system },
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

  if (loading) return <div className="flex h-screen items-center justify-center"><p>{t('common.loading')}</p></div>
  if (!user) return typeof window !== 'undefined' && beatsExplainerFor(window.location.pathname, window.location.search) ? <GoToBeat /> : null

  const here = typeof window === 'undefined' ? pathname : window.location.pathname + window.location.search
  const locked = trial && !trialAllows(pathname)
  const askSignUp = (action: string, label?: string, tab?: 'create' | 'signin') => { openSignUp({ action, ctx: { label }, tab }).catch(() => {}) }
  const brandHref = trial ? '/studio' : '/scenes'

  const renderSidebarBody = (surface: 'desktop' | 'mobile', onNavigate?: () => void) => (
    <>
      <nav aria-label={t('nav.section.workspace')} className="flex-1 overflow-y-auto px-3 py-3">
        {navSections.map((section, i) => (
          <div key={section.id} className={i > 0 ? 'mt-3 border-t border-gray-800 pt-3' : ''}>
            <p className="px-3 pb-1.5 text-[11px] font-medium uppercase tracking-[0.2em] text-gray-500">{t(section.labelKey)}</p>
            {section.items.map(({ href, labelKey, icon: NavIcon, descriptionKey }) => {
              const label = t(labelKey)
              const description = descriptionKey ? t(descriptionKey) : undefined
              const open = trial ? trialNav(href) : { href, demo: false }
              if (!open) {
                return (
                  <button key={href} type="button" title={description} onClick={() => { onNavigate?.(); askSignUp(`nav:${href}`, label) }}
                    className="relative mb-0.5 flex w-full items-center gap-3 whitespace-nowrap rounded-md px-3 py-1.5 text-left text-sm text-gray-500 transition-colors hover:bg-white/[0.03] hover:text-gray-300">
                    <span className="text-gray-600"><NavIcon size={17} /></span>
                    <span className="truncate">{label}</span>
                    <span className="ml-auto text-gray-600"><LockIcon size={14} /></span>
                    <span className="sr-only">{t('nav.needsAccountSr')}</span>
                  </button>
                )
              }
              const active = navActive(pathname, open.href)
              return (
                <Link key={href} href={open.href} title={description} aria-current={active ? 'page' : undefined} onClick={onNavigate}
                  className={`relative mb-0.5 flex items-center gap-3 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${active ? 'bg-white/[0.05] text-white' : 'text-gray-400 hover:bg-white/[0.03] hover:text-white'}`}>
                  {active && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent" />}
                  <span className={active ? 'text-accent' : 'text-gray-500'}><NavIcon size={17} /></span>
                  <span className="truncate">{label}</span>
                  {open.demo && <span className="ml-auto rounded border border-gray-700 px-1.5 py-px text-[10px] font-medium uppercase tracking-wider text-gray-400">{t('nav.demo')}</span>}
                </Link>
              )
            })}
          </div>
        ))}
      </nav>

      {/* Compact public portal & help utility footer (always visible, whatever the session: LIV-66 §4) */}
      <div className="border-t border-gray-800 px-4 py-2.5 text-xs text-gray-400 space-y-2">
        {!scenePass && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <a href="/whats-on/" className="hover:text-white">{t('nav.whatsOn')}</a>
            <span className="text-gray-700" aria-hidden="true">·</span>
            <a href="/cities/" className="hover:text-white">{t('nav.virviCity')}</a>
            <span className="text-gray-700" aria-hidden="true">·</span>
            <a href="/trust/" title={t('nav.virviTrustTitle')} className="hover:text-white">{t('nav.virviTrust')}</a>
          </div>
        )}
        <div className="flex items-center gap-4">
          <a href={siteLinks().docs} target="_blank" rel="noopener"
            className="inline-flex items-center gap-1.5 text-gray-400 transition-colors hover:text-white">
            <BookIcon size={14} />
            {t('nav.docs')}
          </a>
          <button type="button" onClick={() => { onNavigate?.(); reporter.openReport() }}
            className="inline-flex items-center gap-1.5 text-gray-400 transition-colors hover:text-white">
            <BugIcon size={14} />
            {t('nav.reportBug')}
          </button>
        </div>
        <LanguagePicker variant="footer" placement="up" id={`sidebar-language-${surface}`} />
      </div>
      <div className="flex items-center gap-3 border-t border-gray-800 px-4 py-2.5 md:px-5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-gray-800 text-sm font-semibold text-gray-200">
          {(user.displayName || '?').trim().charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-gray-100">{user.displayName}</p>
          {trial ? (
            <p className="text-xs text-gray-500">
              <button type="button" onClick={() => { onNavigate?.(); askSignUp('signup') }} className="hover:text-white">{t('auth.signUp')}</button>
              {' · '}
              <button type="button" onClick={() => { onNavigate?.(); askSignUp('signin', undefined, 'signin') }} className="hover:text-white">{t('auth.signIn')}</button>
            </p>
          ) : (
            <button type="button" onClick={signOut} className="text-xs text-gray-500 hover:text-white">{t('auth.signOut')}</button>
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
              aria-label={t('nav.openNavigation')}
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
        {renderSidebarBody('mobile', closeDrawer)}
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
        {renderSidebarBody('desktop')}
      </aside>

      <AssistantPanel access={assistantAccess} open={assistantOpen} onClose={() => setAssistantOpen(false)} onRefresh={refreshAssistant} />
      <main className="min-w-0 flex-1 px-4 py-5 md:px-10 md:py-8">
        {scenePass && (
          <div className="mb-4 rounded-md border border-gray-800 bg-gray-900 px-4 py-2 text-sm text-gray-300">
            {t('scenePass.banner', { scene: sceneTitle })} <Link className="underline" href={signinPath(here)} onClick={logout}>{t('scenePass.signInFull')}</Link>
          </div>
        )}
        {trial && (
          <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-4 py-2 text-sm text-blue-100" role="status">
            <span>{t('trial.banner')}</span>
            {user.expiresAt && <span className="text-blue-200/70">{t('trial.keptUntil', { date: formatDate(user.expiresAt, { dateStyle: 'medium' }) })}</span>}
            <span className="ml-auto flex items-center gap-3">
              <button type="button" onClick={() => askSignUp('signin', undefined, 'signin')} className="text-blue-200/80 underline underline-offset-2 hover:text-white">{t('auth.signIn')}</button>
              <button type="button" onClick={() => askSignUp('signup')} className="clip-corner bg-accent px-3 py-1 font-semibold text-accent-ink hover:bg-accent-hover">{t('auth.signUp')}</button>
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
            <button type="button" onClick={() => setSignedIn(null)} aria-label={t('common.dismiss')} className="text-emerald-300 hover:text-white">✕</button>
          </div>
        )}
        {headsetMoved && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-emerald-500/40 px-4 py-2 text-sm text-emerald-200" role="status">
            <span>{headsetMoved}</span>
            <button type="button" onClick={() => setHeadsetMoved(null)} aria-label={t('common.dismiss')} className="text-emerald-300 hover:text-white">✕</button>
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
            <h1 className="text-xl font-semibold">{t('trial.lockedTitle')}</h1>
            <p className="mt-2 text-sm text-gray-400">{t('trial.lockedBody')}</p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button type="button" onClick={() => askSignUp(`nav:${pathname}`, 'this page')}
                className="clip-corner bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-hover">{t('auth.signUp')}</button>
              <Link href="/scenes" className="text-sm text-blue-300 underline">{t('trial.backToSpaces')}</Link>
            </div>
          </div>
        ) : children}
      </main>
    </div>
  )
}
