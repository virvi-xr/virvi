// virvi.io/beat/custom: explainer page for Custom BEATs — why organizers should run their own branded
// attendance tokens on Virvi's BEAT engine & VirviBrandedBeat template (or import an existing ERC-1155/ERC-721
// contract) instead of competing attendance token platforms. Styles: .beat-world in styles/globals.css.
import { signinPath } from '@/lib/landing-route'

const quiet = 'text-sm text-[var(--bw-dim)] hover:text-[var(--bw-chrome)]'

const ADVANTAGES = [
  {
    title: 'Real proof of attendance, not static link-farming',
    text: 'Verify actual time spent inside Decentraland and Hyperfy (with in-scene AR attendance planned) — or use rotating 30-second door QR codes and staff wallet/pass scanning in person. Per-network caps, new-wallet rate limits, profile checks, and optional host review help reduce automated claims before anything mints.',
  },
  {
    title: 'Zero friction for every attendee',
    text: 'Hosts cover the event cost; attendees never pay gas or sign a wallet transaction just to prove they showed up. Account-first claiming lets newcomers collect right away and link a wallet later when you allow it.',
  },
  {
    title: 'Your contract, your keys, zero lock-in',
    text: 'Deploy VirviBrandedBeat.sol straight from your own browser wallet on Polygon or Base. Your wallet holds DEFAULT_ADMIN_ROLE from block 0 — Virvi only holds a revocable MINTER_ROLE. Export a full IPFS metadata bundle and call setBaseURI anytime.',
  },
  {
    title: 'Smart-wallet safe batch delivery',
    text: 'The BEAT template includes an on-chain 1-per-wallet guard and receiver gas isolation (MintSkipped), so a reverting or gas-burning smart contract wallet never stalls a batch drop of up to 50 attendees per transaction.',
  },
  {
    title: 'Soulbound by choice, recoverable if stolen',
    text: 'Make tokens non-transferable on chain (ERC-6454) so attendance records cannot be flipped, while keeping compromised-wallet reissue built in so real attendees never lose their history.',
  },
  {
    title: 'One system across virtual and IRL events',
    text: 'Run Decentraland drops, Hyperfy check-ins, and physical door scans against the same contract, collection, and supply cap — with in-scene AR attendance planned on the same contract, without splintering your community’s collection.',
  },
] as const

const EXIT_STEPS = [
  {
    step: '01',
    title: 'Export your metadata bundle',
    detail: 'Download a self-hostable ERC-1155 JSON + artwork bundle for every event on your contract directly from the Rewards dashboard.',
    call: 'Export metadata bundle (JSON + artwork)',
  },
  {
    step: '02',
    title: 'Host it yourself and update the base URI',
    detail: 'Pin the exported folder to IPFS or serve it from your own domain, then call setBaseURI from your admin wallet so wallets and explorers resolve metadata without Virvi.',
    call: 'contract.setBaseURI("ipfs://<your-cid>/")',
  },
  {
    step: '03',
    title: 'Revoke Virvi’s minter role — keep full admin control',
    detail: 'Call revokeRole for MINTER_ROLE from your DEFAULT_ADMIN_ROLE wallet. Virvi can no longer mint on your contract, existing tokens stay untouched, and you can appoint any new minter you choose.',
    call: 'contract.revokeRole(MINTER_ROLE, virviMinter)',
  },
] as const

const STEPS = [
  {
    n: '1',
    title: 'Name your collection',
    text: 'Choose Polygon or Base, set your own collection name and symbol, and specify the admin wallet that will own the contract.',
  },
  {
    n: '2',
    title: 'Deploy from your wallet',
    text: 'Sign one deployment transaction for open-source VirviBrandedBeat.sol. Your wallet holds admin control from block 0; Virvi only receives revocable MINTER_ROLE.',
  },
  {
    n: '3',
    title: 'Run events anywhere',
    text: 'Pick your custom contract when creating any event. Configure minimum time present, supply cap, tradeability, and virtual or in-person claim methods.',
  },
  {
    n: '4',
    title: 'Stay independent forever',
    text: 'Export a self-hostable IPFS JSON metadata bundle, update setBaseURI, or revoke Virvi’s minter role whenever you choose.',
  },
] as const

export function CustomBeatsExplainer({ fontClassName = '' }: { fontClassName?: string }) {
  const deployHref = signinPath('/rewards')
  return (
    <div className={`beat-world ${fontClassName} min-h-screen overflow-x-hidden`}>
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-5 sm:px-6">
        <a href="/beat/" className="shrink-0">
          <img src="/virvi-logo-light.svg" alt="Virvi BEATs" className="h-7 w-auto" />
        </a>
        <nav aria-label="BEAT navigation" className="flex flex-wrap items-center gap-5">
          <a href="/beat/how-it-works/" className={quiet}>How BEATs work</a>
          <a href="/beat/" className={quiet}>Check a wallet</a>
          <a
            href={deployHref}
            className="rounded-full bg-[var(--bw-pink)] px-4 py-2 text-xs font-semibold text-[var(--bw-night)] hover:brightness-110"
          >
            Deploy yours
          </a>
        </nav>
      </header>

      <main>
        {/* Hero */}
        <section className="mx-auto max-w-5xl px-4 pb-16 pt-12 sm:px-6 sm:pt-16">
          <p className="inline-block rounded-full border border-[var(--bw-cyan)]/40 bg-[rgb(8_221_235/0.08)] px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--bw-cyan)]">
            Custom Attendance Tokens
          </p>
          <h1 className="bw-display mt-5 max-w-4xl text-[clamp(2.2rem,7vw,4.5rem)] font-black leading-[0.95] tracking-tight">
            Your brand. Your contract.<br />Powered by BEAT.
          </h1>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed text-[var(--bw-dim)]">
            You don’t have to call your token a “BEAT” — or share a contract with anyone else — to get Virvi’s
            attendance verification, gasless delivery, and anti-farming engine. Use Virvi’s open-source{' '}
            <strong className="text-[var(--bw-chrome)]">BEAT contract template</strong> to launch your own branded
            attendance token under your own name, or connect a contract you already own.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <a
              href={deployHref}
              className="rounded-full bg-[var(--bw-pink)] px-6 py-3 text-sm font-semibold text-[var(--bw-night)] hover:brightness-110"
            >
              Deploy a custom contract
            </a>
            <a
              href="/beat/how-it-works/"
              className="rounded-full border border-[var(--bw-cyan)] px-6 py-3 text-sm font-semibold text-[var(--bw-cyan)] hover:bg-[rgb(8_221_235/0.1)]"
            >
              How BEATs work
            </a>
          </div>
        </section>

        {/* Two Paths */}
        <section className="mx-auto max-w-5xl px-4 pb-20 sm:px-6" aria-labelledby="paths-heading">
          <h2 id="paths-heading" className="bw-display text-2xl font-bold sm:text-3xl">
            Two ways to run your own attendance token
          </h2>
          <p className="mt-3 max-w-2xl leading-relaxed text-[var(--bw-dim)]">
            Start fresh with the battle-tested BEAT template, or bring an existing collection without rebuilding your
            contract from scratch.
          </p>

          <div className="mt-8 grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-[var(--bw-cyan)]/40 bg-[rgb(18_12_43/0.75)] p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--bw-cyan)]">
                Recommended · Full BEAT Safety
              </p>
              <h3 className="bw-display mt-2 text-xl font-bold text-[var(--bw-chrome)]">
                Deploy from the BEAT template
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-[var(--bw-dim)]">
                Launch open-source <code className="font-mono text-[var(--bw-chrome)]">VirviBrandedBeat.sol</code>{' '}
                directly from your own wallet on <strong className="text-[var(--bw-chrome)]">Polygon</strong> or{' '}
                <strong className="text-[var(--bw-chrome)]">Base</strong>. Call your collection whatever you want —
                memberships, show passes, festival badges, or studio collectibles.
              </p>
              <ul className="mt-5 list-disc space-y-2 pl-5 text-sm leading-relaxed text-[var(--bw-dim)] marker:text-[var(--bw-cyan)]">
                <li>Your wallet holds <strong className="text-[var(--bw-chrome)]">DEFAULT_ADMIN_ROLE</strong>; Virvi never holds admin keys.</li>
                <li>Built-in 1-per-wallet guard, receiver gas isolation (<code className="font-mono text-xs text-[var(--bw-chrome)]">MintSkipped</code>), and 50-recipient batch minting.</li>
                <li>Optional ERC-6454 soulbound enforcement, on-chain event closing, and compromised-wallet reissue.</li>
                <li>Contract-scoped metadata from block 0, plus 1-click IPFS metadata export and <code className="font-mono text-xs text-[var(--bw-chrome)]">setBaseURI</code>.</li>
              </ul>
            </div>

            <div className="rounded-2xl border border-[var(--bw-grid)] bg-[rgb(18_12_43/0.55)] p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--bw-dim)]">
                Existing Collection · ERC-1155 or ERC-721
              </p>
              <h3 className="bw-display mt-2 text-xl font-bold text-[var(--bw-chrome)]">
                Import a contract you already own
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-[var(--bw-dim)]">
                Already deployed a collection elsewhere? Connect it via{' '}
                <strong className="text-[var(--bw-chrome)]">Delegated Mint</strong> or{' '}
                <strong className="text-[var(--bw-chrome)]">Pre-Minted Vault Transfer</strong>. Virvi inspects your
                contract on chain and automatically fills in missing BEAT safeguards.
              </p>
              <ul className="mt-5 list-disc space-y-2 pl-5 text-sm leading-relaxed text-[var(--bw-dim)] marker:text-[var(--bw-pink)]">
                <li>Pre-flight <code className="font-mono text-xs text-[var(--bw-chrome)]">balanceOf</code> check prevents duplicate sends even without an on-chain guard.</li>
                <li>Per-recipient <code className="font-mono text-xs text-[var(--bw-chrome)]">estimateGas</code> isolation and strict gas ceilings skip broken smart wallets safely.</li>
                <li>Fallback metadata traits (name, description, artwork, external link) cover incomplete token URIs.</li>
                <li>Ownership proof via linked wallet or EIP-191 signature blocks unauthorized cross-account claims.</li>
              </ul>
            </div>
          </div>
        </section>

        {/* Advantages Grid */}
        <section className="mx-auto max-w-5xl border-t border-[var(--bw-grid)] px-4 py-20 sm:px-6" aria-labelledby="why-heading">
          <h2 id="why-heading" className="bw-display text-2xl font-bold sm:text-3xl">
            Why run your custom token through Virvi’s BEAT system
          </h2>
          <p className="mt-3 max-w-2xl leading-relaxed text-[var(--bw-dim)]">
            Most attendance token tools force a trade-off: accept their shared branding and leaky claim links, or build
            your own minting backend, Sybil defenses, and gas relayer from scratch. Virvi gives you both sovereignty
            and infrastructure.
          </p>

          <div className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
            {ADVANTAGES.map((item) => (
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
            Organizer Control · Verifiable Exit Path
          </p>
          <h2 id="control-heading" className="bw-display mt-2 text-2xl font-bold sm:text-3xl">
            What happens if Virvi goes offline?
          </h2>
          <p className="mt-3 max-w-2xl leading-relaxed text-[var(--bw-dim)]">
            No lock-in shouldn’t be a marketing promise — it should be something you can test on chain today. Because
            your wallet holds <code className="font-mono text-xs text-[var(--bw-chrome)]">DEFAULT_ADMIN_ROLE</code>{' '}
            and Virvi only holds a revocable{' '}
            <code className="font-mono text-xs text-[var(--bw-chrome)]">MINTER_ROLE</code>, you can move metadata off
            Virvi and remove Virvi’s minting access in three steps while keeping full control of your contract:
          </p>

          <ol className="mt-8 grid gap-6 md:grid-cols-3">
            {EXIT_STEPS.map((item) => (
              <li
                key={item.step}
                className="flex flex-col justify-between rounded-2xl border border-[var(--bw-grid)] bg-[rgb(18_12_43/0.65)] p-6"
              >
                <div>
                  <span className="font-mono text-xs font-semibold tracking-[0.14em] text-[var(--bw-cyan)]">
                    STEP {item.step}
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
            From zero to your own branded contract in minutes
          </h2>
          <ol className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((s) => (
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
                Ready to launch your own attendance token?
              </h2>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-[var(--bw-dim)]">
                Deploy <code className="font-mono text-[var(--bw-chrome)]">VirviBrandedBeat.sol</code> from your wallet
                or inspect an existing contract in the Rewards dashboard — open-source, auditable, and yours from day one.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              <a
                href={deployHref}
                className="rounded-full bg-[var(--bw-pink)] px-6 py-3 text-sm font-semibold text-[var(--bw-night)] hover:brightness-110"
              >
                Open Custom Contracts
              </a>
              <a
                href="/transparency/"
                className="rounded-full border border-[var(--bw-grid)] px-5 py-3 text-sm font-semibold text-[var(--bw-chrome)] hover:border-[var(--bw-cyan)]"
              >
                Verify the source
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="mx-auto flex max-w-5xl flex-wrap gap-x-6 gap-y-2 px-4 pb-10 sm:px-6">
        <span className="mr-auto text-sm text-[var(--bw-dim)]">© {new Date().getFullYear()} Livication LLC</span>
        <a href="/beat/" className={quiet}>BEATs</a>
        <a href="/beat/how-it-works/" className={quiet}>How BEATs work</a>
        <a href="/transparency/" className={quiet}>Transparency</a>
        <a href="/privacy/" className={quiet}>Privacy</a>
        <a href="mailto:support@virvi.io" className={quiet}>support@virvi.io</a>
      </footer>
    </div>
  )
}
