'use client'
// virvi.io/beat/custom: explainer page for Custom BEATs — why organizers should run their own branded
// attendance tokens on Virvi's BEAT engine & VirviBrandedBeat template (or import an existing ERC-1155/ERC-721
// contract) instead of competing attendance token platforms. Styles: .beat-world in styles/globals.css.
import { signinPath } from '@/lib/landing-route'
import { useI18n } from '@/lib/i18n/context'

const quiet = 'text-sm text-[var(--bw-dim)] hover:text-[var(--bw-chrome)]'

export function CustomBeatsExplainer({ fontClassName = '' }: { fontClassName?: string }) {
  const { t } = useI18n()
  const deployHref = signinPath('/rewards')

  const advantages = [
    { title: t('beatCustom.adv1Title'), text: t('beatCustom.adv1Text') },
    { title: t('beatCustom.adv2Title'), text: t('beatCustom.adv2Text') },
    { title: t('beatCustom.adv3Title'), text: t('beatCustom.adv3Text') },
    { title: t('beatCustom.adv4Title'), text: t('beatCustom.adv4Text') },
    { title: t('beatCustom.adv5Title'), text: t('beatCustom.adv5Text') },
    { title: t('beatCustom.adv6Title'), text: t('beatCustom.adv6Text') },
  ]

  const exitSteps = [
    {
      step: '01',
      title: t('beatCustom.exit1Title'),
      detail: t('beatCustom.exit1Detail'),
      call: t('beatCustom.exit1Call'),
    },
    {
      step: '02',
      title: t('beatCustom.exit2Title'),
      detail: t('beatCustom.exit2Detail'),
      call: 'contract.setBaseURI("ipfs://<your-cid>/")',
    },
    {
      step: '03',
      title: t('beatCustom.exit3Title'),
      detail: t('beatCustom.exit3Detail'),
      call: 'contract.revokeRole(MINTER_ROLE, virviMinter)',
    },
  ]

  const steps = [
    { n: '1', title: t('beatCustom.step1Title'), text: t('beatCustom.step1Text') },
    { n: '2', title: t('beatCustom.step2Title'), text: t('beatCustom.step2Text') },
    { n: '3', title: t('beatCustom.step3Title'), text: t('beatCustom.step3Text') },
    { n: '4', title: t('beatCustom.step4Title'), text: t('beatCustom.step4Text') },
  ]

  return (
    <div className={`beat-world ${fontClassName} min-h-screen overflow-x-hidden`}>
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-5 sm:px-6">
        <a href="/beat/" className="shrink-0">
          <img src="/virvi-logo-light.svg" alt="Virvi BEATs" className="h-7 w-auto" />
        </a>
        <nav aria-label={t('beatCustom.navAria')} className="flex flex-wrap items-center gap-5">
          <a href="/beat/how-it-works/" className={quiet}>{t('beatCustom.navHow')}</a>
          <a href="/beat/" className={quiet}>{t('beatCustom.navCheck')}</a>
          <a
            href={deployHref}
            className="rounded-full bg-[var(--bw-pink)] px-4 py-2 text-xs font-semibold text-[var(--bw-night)] hover:brightness-110"
          >
            {t('beatCustom.navDeploy')}
          </a>
        </nav>
      </header>

      <main>
        {/* Hero */}
        <section className="mx-auto max-w-5xl px-4 pb-16 pt-12 sm:px-6 sm:pt-16">
          <p className="inline-block rounded-full border border-[var(--bw-cyan)]/40 bg-[rgb(8_221_235/0.08)] px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--bw-cyan)]">
            {t('beatCustom.badge')}
          </p>
          <h1 className="bw-display mt-5 max-w-4xl text-[clamp(2.2rem,7vw,4.5rem)] font-black leading-[0.95] tracking-tight">
            {t('beatCustom.heroLine1')}<br />{t('beatCustom.heroLine2')}
          </h1>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed text-[var(--bw-dim)]">
            {t('beatCustom.heroLeadBefore')}
            <strong className="text-[var(--bw-chrome)]">{t('beatCustom.heroLeadStrong')}</strong>
            {t('beatCustom.heroLeadAfter')}
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <a
              href={deployHref}
              className="rounded-full bg-[var(--bw-pink)] px-6 py-3 text-sm font-semibold text-[var(--bw-night)] hover:brightness-110"
            >
              {t('beatCustom.ctaDeploy')}
            </a>
            <a
              href="/beat/how-it-works/"
              className="rounded-full border border-[var(--bw-cyan)] px-6 py-3 text-sm font-semibold text-[var(--bw-cyan)] hover:bg-[rgb(8_221_235/0.1)]"
            >
              {t('beatCustom.ctaHow')}
            </a>
          </div>
        </section>

        {/* Two Paths */}
        <section className="mx-auto max-w-5xl px-4 pb-20 sm:px-6" aria-labelledby="paths-heading">
          <h2 id="paths-heading" className="bw-display text-2xl font-bold sm:text-3xl">
            {t('beatCustom.pathsTitle')}
          </h2>
          <p className="mt-3 max-w-2xl leading-relaxed text-[var(--bw-dim)]">
            {t('beatCustom.pathsSub')}
          </p>

          <div className="mt-8 grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-[var(--bw-cyan)]/40 bg-[rgb(18_12_43/0.75)] p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--bw-cyan)]">
                {t('beatCustom.path1Eyebrow')}
              </p>
              <h3 className="bw-display mt-2 text-xl font-bold text-[var(--bw-chrome)]">
                {t('beatCustom.path1Title')}
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-[var(--bw-dim)]">
                {t('beatCustom.path1Lead')}
              </p>
              <ul className="mt-5 list-disc space-y-2 pl-5 text-sm leading-relaxed text-[var(--bw-dim)] marker:text-[var(--bw-cyan)]">
                <li>{t('beatCustom.path1Li1')}</li>
                <li>{t('beatCustom.path1Li2')}</li>
                <li>{t('beatCustom.path1Li3')}</li>
                <li>{t('beatCustom.path1Li4')}</li>
              </ul>
            </div>

            <div className="rounded-2xl border border-[var(--bw-grid)] bg-[rgb(18_12_43/0.55)] p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--bw-dim)]">
                {t('beatCustom.path2Eyebrow')}
              </p>
              <h3 className="bw-display mt-2 text-xl font-bold text-[var(--bw-chrome)]">
                {t('beatCustom.path2Title')}
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-[var(--bw-dim)]">
                {t('beatCustom.path2Lead')}
              </p>
              <ul className="mt-5 list-disc space-y-2 pl-5 text-sm leading-relaxed text-[var(--bw-dim)] marker:text-[var(--bw-pink)]">
                <li>{t('beatCustom.path2Li1')}</li>
                <li>{t('beatCustom.path2Li2')}</li>
                <li>{t('beatCustom.path2Li3')}</li>
                <li>{t('beatCustom.path2Li4')}</li>
              </ul>
            </div>
          </div>
        </section>

        {/* Advantages Grid */}
        <section className="mx-auto max-w-5xl border-t border-[var(--bw-grid)] px-4 py-20 sm:px-6" aria-labelledby="why-heading">
          <h2 id="why-heading" className="bw-display text-2xl font-bold sm:text-3xl">
            {t('beatCustom.whyTitle')}
          </h2>
          <p className="mt-3 max-w-2xl leading-relaxed text-[var(--bw-dim)]">
            {t('beatCustom.whySub')}
          </p>

          <div className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
            {advantages.map((item) => (
              <div key={item.title} className="border-t-2 border-[var(--bw-cyan)] pt-4">
                <h3 className="font-semibold text-[var(--bw-chrome)]">{item.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--bw-dim)]">{item.text}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Organizer Control / If Virvi Goes Offline */}
        <section className="mx-auto max-w-5xl border-t border-[var(--bw-grid)] px-4 py-20 sm:px-6" aria-labelledby="control-heading">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--bw-cyan)]">
            {t('beatCustom.exitEyebrow')}
          </p>
          <h2 id="control-heading" className="bw-display mt-2 text-2xl font-bold sm:text-3xl">
            {t('beatCustom.exitTitle')}
          </h2>
          <p className="mt-3 max-w-2xl leading-relaxed text-[var(--bw-dim)]">
            {t('beatCustom.exitSub')}
          </p>

          <ol className="mt-8 grid gap-6 md:grid-cols-3">
            {exitSteps.map((item) => (
              <li
                key={item.step}
                className="flex flex-col justify-between rounded-2xl border border-[var(--bw-grid)] bg-[rgb(18_12_43/0.65)] p-6"
              >
                <div>
                  <span className="font-mono text-xs font-semibold tracking-[0.14em] text-[var(--bw-cyan)]">
                    {t('beatCustom.exitStepLabel', { step: item.step })}
                  </span>
                  <h3 className="mt-2 font-semibold text-[var(--bw-chrome)]">{item.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--bw-dim)]">{item.detail}</p>
                </div>
                <p className="mt-5 rounded-lg border border-[var(--bw-grid)] bg-[rgb(8_6_24/0.8)] px-3 py-2 font-mono text-xs text-[var(--bw-chrome)] break-all">
                  {item.call}
                </p>
              </li>
            ))}
          </ol>
        </section>

        {/* 4-Step Launch Flow */}
        <section className="mx-auto max-w-5xl border-t border-[var(--bw-grid)] px-4 py-20 sm:px-6" aria-labelledby="steps-heading">
          <h2 id="steps-heading" className="bw-display text-2xl font-bold sm:text-3xl">
            {t('beatCustom.stepsTitle')}
          </h2>
          <ol className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((s) => (
              <li key={s.n} className="list-none">
                <span
                  className="bw-display text-5xl font-black text-transparent [-webkit-text-stroke:1px_var(--bw-cyan)]"
                  aria-hidden="true"
                >
                  {s.n}
                </span>
                <h3 className="bw-display mt-3 text-lg font-bold text-[var(--bw-chrome)]">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--bw-dim)]">{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Bottom CTA */}
        <section className="mx-auto max-w-5xl px-4 pb-24 sm:px-6">
          <div className="flex flex-col items-start gap-6 rounded-2xl border border-[var(--bw-cyan)]/35 bg-[rgb(18_12_43/0.8)] p-8 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="bw-display text-2xl font-bold text-[var(--bw-chrome)]">
                {t('beatCustom.bottomTitle')}
              </h2>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-[var(--bw-dim)]">
                {t('beatCustom.bottomSub')}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              <a
                href={deployHref}
                className="rounded-full bg-[var(--bw-pink)] px-6 py-3 text-sm font-semibold text-[var(--bw-night)] hover:brightness-110"
              >
                {t('beatCustom.bottomCta')}
              </a>
              <a
                href="/transparency/"
                className="rounded-full border border-[var(--bw-grid)] px-5 py-3 text-sm font-semibold text-[var(--bw-chrome)] hover:border-[var(--bw-cyan)]"
              >
                {t('beatCustom.bottomVerify')}
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="mx-auto flex max-w-5xl flex-wrap gap-x-6 gap-y-2 px-4 pb-10 sm:px-6">
        <span className="mr-auto text-sm text-[var(--bw-dim)]">© {new Date().getFullYear()} Livication LLC</span>
        <a href="/beat/" className={quiet}>BEATs</a>
        <a href="/beat/how-it-works/" className={quiet}>{t('beatCustom.navHow')}</a>
        <a href="/transparency/" className={quiet}>{t('beatCustom.footerTransparency')}</a>
        <a href="/privacy/" className={quiet}>{t('beatLanding.footerPrivacy')}</a>
        <a href="mailto:support@virvi.io" className={quiet}>support@virvi.io</a>
      </footer>
    </div>
  )
}
