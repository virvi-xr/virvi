'use client'
import { siteLinks } from '@/lib/site'
import { useI18n } from '@/lib/i18n/context'
import { LanguagePicker } from '@/components/LanguagePicker'

export function Footer({ onAdvertise }: { onAdvertise: () => void }) {
  const { docs, discord, privacy, terms, summit, ar } = siteLinks()
  const { t } = useI18n()
  return (
    <footer className="border-t border-gray-800">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-6 text-sm text-gray-500 sm:px-6">
        <span className="mr-auto text-gray-400">© {new Date().getFullYear()} Livication LLC</span>
        {docs && <a href={docs} className="hover:text-white">{t('nav.docs')}</a>}
        <a href={summit} className="hover:text-white">Summit</a>
        <a href={ar} className="hover:text-white">AR</a>
        <a href="/downloads/" className="hover:text-white">{t('landing.downloads')}</a>
        <button type="button" onClick={onAdvertise} className="hover:text-white">{t('landing.advertise')}</button>
        {discord && <a href={discord} className="hover:text-white">Discord</a>}
        {privacy && <a href={privacy} className="hover:text-white">{t('landing.privacy')}</a>}
        <a href={terms} className="hover:text-white">{t('landing.terms')}</a>
        <a href="/dmca/" className="hover:text-white">DMCA</a>
        <a href="/trust/" className="hover:text-white">Trust</a>
        <a href="/proof/" className="hover:text-white">Proof</a>
        <a href="/continuity/" className="hover:text-white">{t('landing.continuity')}</a>
        <a href="/transparency/" className="hover:text-white">{t('landing.transparency')}</a>
        <a href="/status/" className="hover:text-white">{t('landing.status')}</a>
        <a href="/about/" className="hover:text-white">{t('landing.about')}</a>
        <LanguagePicker compact placement="up" align="right" id="landing-language-select" />
      </div>
    </footer>
  )
}
