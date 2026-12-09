'use client'
import { useEffect, useState } from 'react'
import { API_URL } from '@/lib/config'
import { useI18n } from '@/lib/i18n/context'
import { REPO_URL, agentPrompt, type ReleaseInfo } from '@/lib/transparency'
import { Contracts } from './Contracts'
import { ProofTransparencyLog } from './ProofTransparencyLog'

// Keep in step with apps/docs/src/content/docs/security/transparency.md
const code = 'rounded bg-gray-800 px-1.5 py-0.5 text-sm'
const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'

function Running({ info, error }: { info: ReleaseInfo | null; error: boolean }) {
  const { t } = useI18n()
  if (error) return <p className="text-amber-300" role="alert">{t('transparency.runningError')} <code className={code}>{API_URL}/api/transparency</code>.</p>
  if (!info) return <p className="text-gray-500" role="status">{t('transparency.runningLoading')}</p>
  if (!info.verified) {
    return (
      <p className="rounded-md border border-amber-700/60 bg-amber-900/20 p-3 text-amber-200" role="status">
        {t('transparency.unverified')} <code className={code}>{info.release}</code>.
      </p>
    )
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      <dt className="text-gray-500">{t('transparency.dtCommit')}</dt>
      <dd className="min-w-0 break-all"><a href={info.commitUrl!} className={link}>{info.commit}</a></dd>
      <dt className="text-gray-500">{t('transparency.dtBuiltBy')}</dt>
      <dd><a href={info.buildUrl!} className={link}>{t('transparency.ghRun')}</a></dd>
      <dt className="text-gray-500">{t('transparency.dtImage')}</dt>
      <dd className="min-w-0 break-all"><code className={code}>{info.image}</code></dd>
      {info.manifest && (
        <>
          <dt className="text-gray-500">{t('transparency.dtWebsiteFiles')}</dt>
          <dd className="min-w-0 break-all"><a href={info.manifest.url} className={link}>release-manifest.json</a> <span className="text-gray-500">sha256 {info.manifest.sha256}</span></dd>
        </>
      )}
    </dl>
  )
}

export default function TransparencyPage() {
  const { t } = useI18n()
  const [info, setInfo] = useState<ReleaseInfo | null>(null)
  const [error, setError] = useState(false)
  const [web, setWeb] = useState('https://virvi.io')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setWeb(window.location.origin)
    fetch(`${API_URL}/api/transparency`).then((r) => (r.ok ? r.json() : Promise.reject())).then(setInfo, () => setError(true))
  }, [])

  const prompt = agentPrompt({ web, api: API_URL })
  const copy = () => {
    navigator.clipboard.writeText(prompt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }, () => {})
  }

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <article className="mx-auto max-w-2xl text-gray-300 [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_li]:mt-2 [&_p]:leading-relaxed">
        <a href="/" className="text-sm text-gray-400 hover:text-white">{t('common.backToVirvi')}</a>
        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">{t('transparency.title')}</h1>
        <p className="mt-4">
          {t('transparency.introBeforeRepo')}{' '}
          <a href={REPO_URL} className={link}>github.com/virvi-xr/virvi</a>
          {t('transparency.introAfterRepo')}
        </p>

        <h2>{t('transparency.runningHeading')}</h2>
        <Running info={info} error={error} />

        <h2>{t('transparency.contractsHeading')}</h2>
        <p>{t('transparency.contractsIntro')}</p>
        <div className="mt-3">
          {info ? <Contracts contracts={info.contracts ?? []} /> : !error && <p className="text-gray-500">{t('common.loading')}</p>}
        </div>

        <h2>{t('transparency.merkleHeading')}</h2>
        <p>{t('transparency.merkleIntro')}</p>
        <ProofTransparencyLog />

        <h2>{t('transparency.agentHeading')}</h2>
        <p>{t('transparency.agentIntro')}</p>
        <div className="relative mt-3">
          <pre className="whitespace-pre-wrap rounded-lg border border-gray-800 bg-gray-900 p-4 pr-20 text-sm text-gray-200">{prompt}</pre>
          <button type="button" onClick={copy} className="absolute right-3 top-3 rounded-md bg-gray-800 px-3 py-1 text-xs hover:bg-gray-700">
            {copied ? t('transparency.copied') : t('transparency.copy')}
          </button>
        </div>

        <h2>{t('transparency.selfCheckHeading')}</h2>
        <p>{t('transparency.selfCheckIntro')}</p>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm text-gray-200">bash scripts/verify-release.sh</pre>
        <p className="mt-3">{t('transparency.selfCheckIt')}</p>
        <ul className="list-disc pl-5">
          <li>{t('transparency.selfCheckB1')}</li>
          <li>{t('transparency.selfCheckB2Before')}<code className={code}>gh attestation verify</code>);</li>
          <li>{t('transparency.selfCheckB3')}</li>
        </ul>
        <p className="mt-3">{t('transparency.selfCheckFooter')}</p>

        <h2>{t('transparency.provesHeading')}</h2>
        <ul className="list-disc pl-5">
          <li><strong>{t('transparency.provesB1Lead')}</strong> {t('transparency.provesB1Body')}</li>
          <li><strong>{t('transparency.provesB2Lead')}</strong> {t('transparency.provesB2Body')}</li>
        </ul>

        <h2>{t('transparency.notInRepoHeading')}</h2>
        <ul className="list-disc pl-5">
          <li><strong>{t('transparency.notInRepoB1Lead')}</strong> {t('transparency.notInRepoB1Body')}</li>
          <li><strong>{t('transparency.notInRepoB2Lead')}</strong> {t('transparency.notInRepoB2Body')}</li>
          <li><strong>{t('transparency.notInRepoB3Lead')}</strong> {t('transparency.notInRepoB3Before')} <a href="/privacy/" className={link}>{t('about.contactPrivacyLink')}</a>.</li>
        </ul>

        <h2>{t('transparency.securityHeading')}</h2>
        <p>
          {t('transparency.securityBeforeEmail')}{' '}
          <a href="mailto:support@virvi.io" className={link}>support@virvi.io</a>
          {t('transparency.securityBetween')}{' '}
          <a href="/.well-known/security.txt" className={link}>security.txt</a>{' '}
          {t('transparency.securityAfter')}
        </p>
      </article>
    </main>
  )
}
