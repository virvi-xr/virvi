'use client'
import { signinPath } from '@/lib/landing-route'
import { siteLinks } from '@/lib/site'
import { useI18n } from '@/lib/i18n/context'

export function Nav({ onAdvertise, onTry }: { onAdvertise: () => void; onTry: () => void }) {
  const { docs } = siteLinks()
  const { t } = useI18n()
  return (
    <header className="border-b border-gray-800">
      <nav className="mx-auto flex max-w-6xl items-center gap-5 px-4 py-4 sm:px-6">
        <a href="/" className="shrink-0"><img src="/virvi-logo-light.svg" alt="Virvi" className="h-7 w-auto" /></a>
        <div className="hidden flex-1 items-center gap-5 text-sm text-gray-400 md:flex">
          <a href="/whats-on/" className="hover:text-white">{t('nav.whatsOn')}</a>
          <a href="/cities/" className="hover:text-white">{t('nav.virviCity')}</a>
          <a href="/beat/" className="hover:text-white">BEATs</a>
          <a href="/ar/" className="hover:text-white">AR</a>
          <a href="/proof/" className="hover:text-white">Proof</a>
          <a href="/trust/" className="hover:text-white">Trust</a>
          <button type="button" onClick={onAdvertise} className="hover:text-white">{t('landing.advertise')}</button>
          {docs && <a href={docs} className="hover:text-white">{t('nav.docs')}</a>}
        </div>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          {/* The desktop links are hidden on phones; Docs stays reachable without signing in */}
          {docs && <a href={docs} className="hidden rounded-lg px-2 py-2 text-sm text-gray-300 hover:bg-gray-800 hover:text-white min-[340px]:inline-block md:hidden">{t('nav.docs')}</a>}
          <button type="button" onClick={onTry} className="whitespace-nowrap rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-200 hover:bg-blue-950 hover:text-white sm:px-4">
            {t('landing.tryNow')}
          </button>
          <a href={signinPath()} className="whitespace-nowrap rounded-lg px-3 py-2 text-sm text-gray-300 hover:bg-gray-800 hover:text-white">{t('auth.signIn')}</a>
          <a href={signinPath(null, 'register')} className="clip-corner hidden bg-accent sm:inline-block px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">{t('landing.getStarted')}</a>
        </div>
      </nav>
    </header>
  )
}
