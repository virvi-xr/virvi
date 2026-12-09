'use client'
import { useI18n } from '@/lib/i18n/context'

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'
const DISCORD = 'https://discord.gg/cMAK5YCtSk'

export function AboutClient() {
  const { t } = useI18n()
  return (
    <article className="mx-auto max-w-2xl text-gray-300 [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_p]:leading-relaxed">
        <a href="/" className="text-sm text-gray-400 hover:text-white">{t('common.backToVirvi')}</a>
        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">{t('about.title')}</h1>
        <p className="mt-4">
          {t('about.introBeforeBeats')}
          <a href="/beat/" className={link}>BEATs</a>
          {t('about.introAfterBeats')}
          <a href="https://github.com/virvi-xr/virvi" className={link}>GitHub</a>.
        </p>

        <h2>{t('about.neverLockedHeading')}</h2>
        <p>{t('about.neverLockedIntro')}</p>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-gray-300">
          <li><strong className="text-white">{t('about.b1.label')}</strong> {t('about.b1.text')}</li>
          <li>
            <strong className="text-white">{t('about.b2.label')}</strong> {t('about.b2.beforeCode')}{' '}
            <code className="rounded bg-gray-900 px-1.5 py-0.5 font-mono text-xs text-blue-300">virvi-recover</code>{' '}
            {t('about.b2.afterCode')}
          </li>
          <li>
            <strong className="text-white">{t('about.b3.label')}</strong> {t('about.b3.beforeLink')}{' '}
            <a href="/transparency/" className={link}>{t('about.b3.link')}</a>.
          </li>
          <li>
            <strong className="text-white">{t('about.b4.label')}</strong> {t('about.b4.beforeLink')}{' '}
            <a href="https://github.com/virvi-xr/virvi" className={link}>GitHub</a>.
          </li>
          <li>
            <strong className="text-white">{t('about.b5.label')}</strong> {t('about.b5.beforeLink')}{' '}
            <a href="/continuity/" className={link}>{t('about.b5.link')}</a>.
          </li>
        </ul>

        <h2>{t('about.teamHeading')}</h2>
        <section aria-labelledby="founder" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <h3 id="founder" className="text-lg font-semibold text-white">Steven A. Williams</h3>
          <p className="text-sm text-gray-400">{t('about.founderRole')}</p>
          <p className="mt-3">{t('about.founderBio')}</p>
          <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
            <a href="https://www.linkedin.com/in/stevenwritescode" className={link} rel="me">LinkedIn</a>
            <a href="https://stevenawilliams.net" className={link} rel="me">stevenawilliams.net</a>
            <a href="https://unknower.io" className={link} rel="me">unknower.io</a>
          </p>
        </section>

        <h2>{t('about.contactHeading')}</h2>
        <p>
          {t('about.contactBeforeEmail')}{' '}
          <a href="mailto:support@virvi.io" className={link}>support@virvi.io</a>
          {t('about.contactBetweenEmailDiscord')}{' '}
          <a href={DISCORD} className={link}>Virvi XR Discord</a>
          {t('about.contactBetweenDiscordPrivacy')}{' '}
          <a href="/privacy/" className={link}>{t('about.contactPrivacyLink')}</a>
          {t('about.contactBetweenPrivacyTransparency')}{' '}
          <a href="/transparency/" className={link}>{t('about.contactTransparencyLink')}</a>.
        </p>
      </article>
  )
}
