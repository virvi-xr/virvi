'use client'
// virvi.io/beat/how-it-works: how BEATs work, for attendees, hosts and reviewers (explorer listings link it as the
// token's whitepaper). Every claim here must match the code and the privacy page (apps/docs/.../privacy.md): say what
// is live today and what is planned. Styles: .beat-world in styles/globals.css.
import { beatDisplay } from '@/lib/beat-fonts'
import { useI18n } from '@/lib/i18n/context'

const CONTRACT = '0x2ca6538745C5D611F14291631B16373B05F1F0d3'
const SAFE = '0xd119BDeA989C2816b412D8ECd7368f2C9C7F45b6'
const STANDARDS = 'https://github.com/virvi-xr/metaverse-standards/blob/main/analytics-and-data-collection.md'
const link = 'text-[var(--bw-cyan)] underline-offset-4 hover:underline'
const quiet = 'text-sm text-[var(--bw-dim)] hover:text-[var(--bw-chrome)]'

export function HowBeatsWork() {
  const { t } = useI18n()
  return (
    <div className={`beat-world ${beatDisplay.variable} min-h-screen overflow-x-hidden`}>
      <header className="mx-auto flex max-w-5xl items-center justify-between px-4 py-5 sm:px-6">
        <a href="/beat/" className="shrink-0"><img src="/virvi-logo-light.svg" alt="Virvi BEATs" className="h-7 w-auto" /></a>
        <a href="/beat/" className={quiet}>{t('beatHow.checkWallet')}</a>
      </header>

      <main>
      <article className="mx-auto max-w-3xl px-4 pb-24 pt-10 sm:px-6 [&_p]:leading-relaxed [&_p]:text-[var(--bw-dim)] [&_li]:leading-relaxed [&_li]:text-[var(--bw-dim)] [&_strong]:text-[var(--bw-chrome)]">
        <h1 className="bw-display text-[clamp(2.2rem,7vw,4.2rem)] font-black leading-[0.95] tracking-tight">{t('beatHow.title')}</h1>
        <p className="mt-6 text-lg">
          {t('beatHow.intro')}
        </p>

        <Section title={t('beatHow.tokenTitle')}>
          <ul className="list-disc space-y-2 pl-5 marker:text-[var(--bw-cyan)]">
            <li>{t('beatHow.token1Before')}
              <a href={`https://polygonscan.com/address/${CONTRACT}`} className={`${link} break-all font-mono text-sm`}>{CONTRACT}</a>{t('beatHow.token1After')}</li>
            <li>{t('beatHow.token2')}</li>
            <li>{t('beatHow.token3')}</li>
            <li>{t('beatHow.token4')}</li>
          </ul>
        </Section>

        <Section title={t('beatHow.whereTitle')}>
          <ul className="space-y-3">
            <li><strong>{t('beatHow.where1Lead')}</strong>{t('beatHow.where1Body')}</li>
            <li><strong>{t('beatHow.where2Lead')}</strong>{t('beatHow.where2Body')}</li>
            <li><strong>{t('beatHow.where3Lead')}</strong>{t('beatHow.where3Body')}</li>
            <li><strong>{t('beatHow.where4Lead')}</strong>{t('beatHow.where4Body')}</li>
            <li><strong>{t('beatHow.where5Lead')}</strong>{t('beatHow.where5Body')}</li>
          </ul>
          <p className="mt-4">{t('beatHow.whereOutro')}</p>
        </Section>

        <Section title={t('beatHow.openTitle')}>
          <ul className="list-disc space-y-2 pl-5 marker:text-[var(--bw-cyan)]">
            <li>{t('beatHow.open1Before')}
              <a href="https://github.com/virvi-xr/virvi" className={link}>GitHub</a>{t('beatHow.open1After')}</li>
            <li>{t('beatHow.open2Before')}<span className="break-all font-mono text-sm">{SAFE}</span>{t('beatHow.open2After')}</li>
            <li>{t('beatHow.open3Before')}<a href="/transparency/" className={link}>{t('beatHow.open3Link')}</a>{t('beatHow.open3After')}</li>
            <li><strong>{t('beatHow.open4Lead')}</strong>{t('beatHow.open4Body')}</li>
          </ul>
        </Section>

        <Section title={t('beatHow.privateTitle')}>
          <p>
            {t('beatHow.privateIntroBefore')}
            <a href={STANDARDS} className={link}>{t('beatHow.privateIntroLink')}</a>
            {t('beatHow.privateIntroAfter')}
          </p>
          <ul className="mt-4 list-disc space-y-2 pl-5 marker:text-[var(--bw-cyan)]">
            <li><strong>{t('beatHow.private1Lead')}</strong>{t('beatHow.private1Body')}</li>
            <li><strong>{t('beatHow.private2Lead')}</strong>{t('beatHow.private2Body')}</li>
            <li><strong>{t('beatHow.private3Lead')}</strong>{t('beatHow.private3Body')}</li>
            <li><strong>{t('beatHow.private4Lead')}</strong>{t('beatHow.private4Body')}</li>
          </ul>
          <p className="mt-4">{t('beatHow.privateOutroBefore')}<a href="/privacy/" className={link}>{t('beatHow.privateOutroLink')}</a>{t('beatHow.privateOutroAfter')}</p>
        </Section>

        <Section title={t('beatHow.compromisedTitle')}>
          <p>
            {t('beatHow.compromisedIntro')}
          </p>
          <ol className="mt-4 list-decimal space-y-2 pl-5 marker:text-[var(--bw-cyan)]">
            <li>{t('beatHow.compromised1')}</li>
            <li>{t('beatHow.compromised2')}</li>
            <li>{t('beatHow.compromised3')}</li>
            <li>{t('beatHow.compromised4')}</li>
          </ol>
          <p className="mt-4">{t('beatHow.compromisedOutro')}</p>
        </Section>

        <p className="mt-16 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <a href="/beat/" className={link}>{t('beatHow.footerCheck')}</a>
          <a href="/beat/custom/" className={link}>{t('beatHow.footerCustom')}</a>
          <a href="/about/" className={link}>{t('beatHow.footerAbout')}</a>
          <a href="mailto:support@virvi.io" className={link}>support@virvi.io</a>
        </p>
      </article>
      </main>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-14">
      <h2 className="bw-display mb-4 text-2xl font-bold text-[var(--bw-chrome)]">{title}</h2>
      {children}
    </section>
  )
}
