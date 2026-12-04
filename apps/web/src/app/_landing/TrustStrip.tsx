import { ShieldIcon } from '@/components/icons'

const PILLARS = [
  {
    title: 'Free cryptographic identity (Virvi Proof)',
    text: 'Anchor your identity to your own passkeys and hardware security keys, verify live conversations, and check proofs 100% offline.',
  },
  {
    title: 'Daily backups to your own storage',
    text: 'Point Virvi at your own S3 or R2 bucket and receive automatic daily snapshots of your scenes, presets, and media.',
  },
  {
    title: 'Offline recovery with virvi-recover',
    text: 'Restore your entire scene archive independently using the open-source recovery CLI — even if virvi.io is offline.',
  },
  {
    title: 'Verifiable builds & GPL-3.0 self-hosting',
    text: 'Check exactly what is running on our servers at /transparency, or self-host the entire stack on your own Docker host.',
  },
] as const

/**
 * Concise "Never get locked out again" trust strip on the landing page (IA-7 / LIV-266).
 * Directly addresses creator ownership and platform independence.
 */
export function TrustStrip() {
  return (
    <section aria-labelledby="trust-strip-heading" className="border-y border-gray-800 bg-gray-900/50">
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-2 text-xs font-medium uppercase tracking-[0.2em] text-accent">
              <ShieldIcon size={15} /> Own your world
            </p>
            <h2 id="trust-strip-heading" className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              Never get locked out again
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-gray-300">
              Your spaces and events shouldn&apos;t vanish if a host goes down. Virvi is built from day one so you keep your data, verify what&apos;s running, and can self-host anytime.
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            <a href="/trust/" className="rounded-md border border-accent/60 bg-accent/10 px-3.5 py-2 font-medium text-white hover:border-accent hover:bg-accent/20">
              Virvi Trust hub
            </a>
            <a href="/proof/" className="rounded-md border border-gray-700 px-3.5 py-2 font-medium text-gray-200 hover:border-accent hover:text-white">
              Claim free Virvi Proof
            </a>
            <a href="/transparency/" className="rounded-md border border-gray-700 px-3.5 py-2 font-medium text-gray-200 hover:border-accent hover:text-white">
              Verify live builds
            </a>
            <a href="/continuity/" className="rounded-md border border-gray-700 px-3.5 py-2 font-medium text-gray-200 hover:border-accent hover:text-white">
              Continuity &amp; exit policy
            </a>
          </div>
        </div>

        <ul className="mt-8 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((p) => (
            <li key={p.title} className="rounded-lg border border-gray-800 bg-gray-950/70 p-5">
              <h3 className="text-sm font-semibold text-white">{p.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-400">{p.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
