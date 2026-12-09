'use client'
import { AR_APPS_REPO } from '@virvixr/shared'
import { ArAppCards } from '@/components/ar/ArAppCards'
import { useI18n } from '@/lib/i18n/context'
import { siteLinks } from '@/lib/site'

const link = 'text-blue-300 underline underline-offset-2 hover:text-white'

/** virvi.io/ar's content: what AR Spaces are, the apps, setting up a space, and the source. */
export function ArSections() {
  const { t } = useI18n()
  const { docs } = siteLinks()
  return (
    <>
      <section className="mx-auto max-w-6xl px-4 pb-10 pt-14 sm:px-6 sm:pt-20">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-accent">Virvi AR</p>
          <span className="rounded-full bg-blue-400/15 px-2.5 py-0.5 text-xs font-medium text-blue-300">{t('ar.badge')}</span>
        </div>
        <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight text-white sm:text-5xl">{t('ar.title')}</h1>
        <div className="mt-6 max-w-2xl space-y-3 text-lg leading-relaxed text-gray-300">
          <p>{t('ar.p1')}</p>
          <p>{t('ar.p2')}</p>
          <p>{t('ar.p3')}</p>
        </div>
      </section>

      <section aria-labelledby="ar-apps" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <h2 id="ar-apps" className="text-2xl font-semibold tracking-tight text-white">{t('ar.appsHeading')}</h2>
        <p className="mt-2 max-w-2xl text-gray-400">{t('ar.appsSubtitle')}</p>
        <div className="mt-6"><ArAppCards /></div>
      </section>

      <section aria-labelledby="ar-setup" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <h2 id="ar-setup" className="text-2xl font-semibold tracking-tight text-white">{t('ar.setupHeading')}</h2>
        <p className="mt-2 max-w-2xl text-gray-400">{t('ar.setupSubtitle')}</p>
        <ol className="mt-6 grid gap-4 sm:grid-cols-3">
          <Step n="1" title={t('ar.step1Title')}>{t('ar.step1Body')}</Step>
          <Step n="2" title={t('ar.step2Title')}>{t('ar.step2Body')}</Step>
          <Step n="3" title={t('ar.step3Title')}>{t('ar.step3Body')}</Step>
        </ol>
        <p className="mt-6"><a href={docs} className={link}>{t('ar.readDocs')}</a></p>
      </section>

      <section aria-labelledby="ar-source" className="mx-auto max-w-6xl px-4 pb-16 pt-10 sm:px-6">
        <h2 id="ar-source" className="text-2xl font-semibold tracking-tight text-white">{t('ar.sourceHeading')}</h2>
        <p className="mt-2 max-w-2xl text-gray-400">
          {t('ar.sourceBefore')}{' '}
          <a href={AR_APPS_REPO} className={link}>GitHub</a>.
        </p>
      </section>
    </>
  )
}

function Step({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <li className="rounded-lg border border-gray-800 p-5">
      <span className="text-sm font-semibold text-accent">{n}</span>
      <h3 className="mt-1 font-semibold text-white">{title}</h3>
      <p className="mt-1 text-gray-400">{children}</p>
    </li>
  )
}
