'use client'
import { AR_APPS, downloadUrl, type DownloadsInfo } from '@/lib/downloads'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { LaunchSignupForm } from './LaunchSignupForm'

const eyebrow = 'text-sm font-medium uppercase tracking-wider text-accent'
const h2 = 'text-3xl font-semibold tracking-tight text-white sm:text-4xl'
const button = 'clip-corner inline-block bg-accent px-6 py-3 font-semibold text-accent-ink hover:bg-accent-hover'
const code = 'rounded bg-gray-800 px-1.5 py-0.5 font-mono text-sm text-gray-200'

const AR_LINE_KEYS: Record<string, MessageKey> = {
  quest: 'downloads.ar.questLine',
  iphone: 'downloads.ar.iphoneLine',
  vision_pro: 'downloads.ar.visionProLine',
}

/** virvi.io/downloads: Virvi for Creator Hub and Hyperfy, and the AR apps to come. `info` null: versions unknown yet. */
export function DownloadsSections({ info }: { info: DownloadsInfo | null }) {
  const { t } = useI18n()
  const version = (v?: string) => (v ? <p className="mt-3 text-sm text-gray-400">{t('downloads.version', { version: v })}</p> : null)
  return (
    <>
      <section className="mx-auto max-w-6xl px-4 pb-8 pt-10 sm:px-6 md:pt-16">
        <p className={eyebrow}>{t('downloads.eyebrow')}</p>
        <h1 className="mt-4 max-w-3xl text-4xl font-semibold leading-[1.05] tracking-tight text-white sm:text-6xl">{t('downloads.title')}</h1>
        <p className="mt-6 max-w-xl leading-relaxed text-gray-300">
          {t('downloads.subtitle')}
        </p>
      </section>

      <section aria-labelledby="dl-creator-hub" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="relative corner-notch rounded-xl border border-blue-700 bg-gradient-to-br from-blue-950 via-gray-900 to-gray-900 p-6 sm:p-10">
          <p className={eyebrow}>Decentraland</p>
          <h2 id="dl-creator-hub" className={`mt-2 ${h2}`}>{t('downloads.dcl.title')}</h2>
          <p className="mt-3 max-w-2xl text-gray-300">
            {t('downloads.dcl.body')}
          </p>
          <ol className="mt-6 max-w-2xl list-decimal space-y-2 pl-5 text-gray-300">
            <li>
              {t('downloads.dcl.step1BeforeMac')} <span className={code}>~/Library/Application Support/creator-hub/Custom Items</span> {t('downloads.dcl.step1Between')}{' '}
              <span className={code}>%APPDATA%\creator-hub\Custom Items</span> {t('downloads.dcl.step1AfterWin')}
            </li>
            <li>{t('downloads.dcl.step2')}</li>
            <li>{t('downloads.dcl.step3')}</li>
          </ol>
          <div className="mt-8">
            <a href={downloadUrl(info?.virviManager.url ?? '/api/downloads/virvi-manager.zip')} className={button} download>{t('downloads.dcl.downloadCta')}</a>
            {version(info?.virviManager.version)}
          </div>
          <p className="mt-6 max-w-2xl text-sm text-gray-400">
            {t('downloads.dcl.devBefore')} <span className={code}>npm install @virvixr/dcl</span> {t('downloads.dcl.devAfter')}{' '}
            <a href="/docs/sdk/decentraland/install/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('downloads.dcl.setupLink')}</a>.
          </p>
        </div>
      </section>

      <section aria-labelledby="dl-hyperfy" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-6 sm:p-10">
          <p className={eyebrow}>Hyperfy</p>
          <h2 id="dl-hyperfy" className={`mt-2 ${h2}`}>Hyperfy</h2>
          <p className="mt-3 max-w-2xl text-gray-300">
            {t('downloads.hyperfy.bodyBefore')} <span className={code}>virvi.hyp</span> {t('downloads.hyperfy.bodyAfter')}
          </p>
          <div className="mt-8">
            <a href={downloadUrl(info?.hyperfyApp.url ?? '/api/hyperfy/app.hyp')} className={button} download>{t('downloads.hyperfy.downloadCta')}</a>
            {version(info?.hyperfyApp.version)}
          </div>
          <p className="mt-6 text-sm text-gray-400">
            {t('downloads.hyperfy.see')}{' '}
            <a href="/docs/sdk/hyperfy/install/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('downloads.hyperfy.setupLink')}</a>.
          </p>
        </div>
      </section>

      <section aria-labelledby="dl-ar" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <p className={eyebrow}>{t('downloads.ar.eyebrow')}</p>
        <h2 id="dl-ar" className={`mt-2 ${h2}`}>Virvi AR</h2>
        <div className="mt-8 grid gap-5 md:grid-cols-3">
          {AR_APPS.map((a) => (
            <div key={a.id} className="rounded-xl border border-gray-800 bg-gray-900 p-6">
              <h3 className="text-lg font-semibold text-white">{a.name}</h3>
              <p className="mt-2 leading-relaxed text-gray-400">{AR_LINE_KEYS[a.id] ? t(AR_LINE_KEYS[a.id]) : a.line}</p>
              {a.storeUrl ? (
                <a href={a.storeUrl} className="mt-4 inline-block font-semibold text-accent hover:text-accent-hover">{t('downloads.ar.getIt')}</a>
              ) : (
                <p className="mt-4 text-sm font-medium text-gray-300">{t('downloads.ar.comingSoon')}</p>
              )}
            </div>
          ))}
        </div>
        <div className="mt-8 max-w-2xl">
          <LaunchSignupForm />
        </div>
      </section>
    </>
  )
}
