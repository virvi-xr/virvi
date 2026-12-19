'use client'
import { useEffect, useState } from 'react'
import { useI18n } from '@/lib/i18n/context'
import { fetchPublicContinuityStatus, type PublicContinuityStatus } from '@/lib/continuity'

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'
const REPO = 'https://github.com/virvi-xr/virvi'
const RECOVER_RELEASES = 'https://github.com/virvi-xr/virvi/releases'
const DISCORD = 'https://discord.gg/cMAK5YCtSk'

export function ContinuityClient() {
  const { t, formatDate } = useI18n()
  const [heartbeat, setHeartbeat] = useState<PublicContinuityStatus | null>(null)

  useEffect(() => {
    void fetchPublicContinuityStatus().then((s) => { if (s) setHeartbeat(s) })
  }, [])

  return (
    <article className="mx-auto max-w-2xl text-gray-300 [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_h3]:mb-2 [&_h3]:mt-6 [&_h3]:font-semibold [&_h3]:text-white [&_li]:mt-2 [&_p]:mt-3 [&_p]:leading-relaxed">
      <a href="/" className="text-sm text-gray-400 hover:text-white">{t('common.backToVirvi')}</a>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">
        {t('continuity.title')}
      </h1>
      <p className="text-sm text-gray-400">{t('continuity.updated')}</p>

      <p>
        {t('continuity.introBefore')}{' '}
        <strong className="text-white">virvi.io</strong>{' '}
        {t('continuity.introAfter')}
      </p>

      <section
        aria-label="Operator continuity check-in"
        className={`mt-6 rounded-lg border p-4 ${
          heartbeat?.warningActive
            ? 'border-amber-500/50 bg-amber-950/30 text-amber-100'
            : 'border-gray-800 bg-gray-900 text-gray-300'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className={`h-2.5 w-2.5 rounded-full ${
                heartbeat?.warningActive ? 'bg-amber-400' : heartbeat ? 'bg-emerald-400' : 'bg-gray-500'
              }`}
            />
            <strong className="text-sm text-white">
              {heartbeat?.warningActive
                ? `Automated Dead Man's Switch Active (${heartbeat.daysSinceCheckIn} days since last admin check-in)`
                : "Automated Operator Check-in (Dead Man's Switch)"}
            </strong>
          </div>
          {heartbeat && (
            <span className="text-xs text-gray-400">
              Last check-in: {formatDate(heartbeat.lastCheckInAt, { month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
          )}
        </div>
        <p className="mt-2 text-sm">
          Virvi runs an automated continuity check-in. Administrators receive a weekly reminder to sign in or check in. If no admin checks in for{' '}
          <strong className="text-white">{heartbeat?.warningAfterDays ?? 30} days</strong>, Virvi automatically posts a site-wide banner, updates{' '}
          <a href="/status/" className={link}>virvi.io/status</a>, notifies verified account holders by email, and alerts scene owners in-world with export and self-hosting steps.
          An independent GitHub Actions watchdog also monitors <strong className="text-white">api.virvi.io</strong> in case the hosted server goes offline.
        </p>
      </section>

      <h2>{t('continuity.s1Title')}</h2>
      <p>{t('continuity.s1Intro')}</p>

      <h3>{t('continuity.s1PlannedTitle')}</h3>
      <ul className="list-disc pl-5">
        <li>
          <strong>{t('continuity.s1NoticeLead')}</strong> {t('continuity.s1NoticeBody')}{' '}
          <a href="/status/" className={link}>virvi.io/status</a> {t('continuity.andThe')}{' '}
          <a href={DISCORD} className={link}>Virvi XR Discord</a>.
        </li>
        <li><strong>{t('continuity.s1SubsLead')}</strong> {t('continuity.s1SubsBody')}</li>
        <li><strong>{t('continuity.s1ExportLead')}</strong> {t('continuity.s1ExportBody')}</li>
      </ul>

      <h3>{t('continuity.s1PricingTitle')}</h3>
      <ul className="list-disc pl-5">
        <li><strong>{t('continuity.s1NoticeLead')}</strong> {t('continuity.s1PricingBody')}</li>
      </ul>

      <h3>{t('continuity.s1OutageTitle')}</h3>
      <p>{t('continuity.s1OutageIntro')}</p>
      <ul className="list-disc pl-5">
        <li><strong>{t('continuity.s1OutageB1Lead')}</strong> {t('continuity.s1OutageB1Body')}</li>
        <li>
          <strong>{t('continuity.s1OutageB2Lead')}</strong> {t('continuity.s1OutageB2Before')}{' '}
          <a href={RECOVER_RELEASES} className={link}>GitHub Releases</a> {t('continuity.s1OutageB2After')}
        </li>
        <li>
          <strong>{t('continuity.s1OutageB3Lead')}</strong> {t('continuity.s1OutageB3Before')}{' '}
          <a href={REPO} className={link}>github.com/virvi-xr/virvi</a> {t('continuity.s1OutageB3After')}
        </li>
        <li><strong>{t('continuity.s1OutageB4Lead')}</strong> {t('continuity.s1OutageB4Body')}</li>
      </ul>

      <h2>{t('continuity.s2Title')}</h2>
      <p>{t('continuity.s2Intro')}</p>
      <ol className="list-decimal pl-5">
        <li>
          <strong>{t('continuity.s2Step1Lead')}</strong> {t('continuity.s2Step1Body')}{' '}
          <a href="/docs/dashboard/export-your-data/" className={link}>{t('continuity.s2Step1Link')}</a>.
        </li>
        <li><strong>{t('continuity.s2Step2Lead')}</strong> {t('continuity.s2Step2Body')}</li>
        <li>
          <strong>{t('continuity.s2Step3Lead')}</strong> {t('continuity.s2Step3Before')}{' '}
          <a href="/docs/self-hosting/disaster-recovery-drill/" className={link}>{t('continuity.s2Step3Link')}</a>{' '}
          {t('continuity.s2Step3After')}
        </li>
      </ol>

      <h3>{t('continuity.s2LimitsTitle')}</h3>
      <ul className="list-disc pl-5">
        <li><strong>{t('continuity.s2Limit1Lead')}</strong> {t('continuity.s2Limit1Body')}</li>
        <li><strong>{t('continuity.s2Limit2Lead')}</strong> {t('continuity.s2Limit2Body')}</li>
        <li>
          <strong>{t('continuity.s2Limit3Lead')}</strong> {t('continuity.s2Limit3Before')}{' '}
          <a href="/transparency/" className={link}>/transparency</a>
          {t('continuity.s2Limit3After')}
        </li>
      </ul>

      <h2>{t('continuity.s3Title')}</h2>
      <ul className="list-disc pl-5">
        <li><strong>{t('continuity.s3B1Lead')}</strong> {t('continuity.s3B1Body')}</li>
        <li><strong>{t('continuity.s3B2Lead')}</strong> {t('continuity.s3B2Body')}</li>
        <li><strong>{t('continuity.s3B3Lead')}</strong> {t('continuity.s3B3Body')}</li>
        <li>
          <strong>{t('continuity.s3B4Lead')}</strong> {t('continuity.s3B4Before')}{' '}
          <a href="/privacy/" className={link}>{t('terms.privacyLink')}</a>.
        </li>
      </ul>

      <h2>{t('continuity.s4Title')}</h2>
      <ul className="list-disc pl-5">
        <li><strong>{t('continuity.s4L1')}</strong> <a href="/status/" className={link}>virvi.io/status</a></li>
        <li><strong>{t('continuity.s4L2')}</strong> <a href="/transparency/" className={link}>virvi.io/transparency</a></li>
        <li><strong>{t('continuity.s4L3')}</strong> <a href={DISCORD} className={link}>Virvi XR Discord</a></li>
        <li><strong>{t('continuity.s4L4')}</strong> <a href={REPO} className={link}>github.com/virvi-xr/virvi</a></li>
        <li><strong>{t('continuity.s4L5')}</strong> <a href={RECOVER_RELEASES} className={link}>GitHub Releases</a></li>
        <li><strong>{t('continuity.s4L6')}</strong> <a href="mailto:support@virvi.io" className={link}>support@virvi.io</a></li>
      </ul>
    </article>
  )
}
