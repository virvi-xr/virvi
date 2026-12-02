import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Service Continuity, Discontinuation & Migration Policy',
  description:
    'Clear notice targets, export and self-hosting migration procedures, retention and deletion rules, and independent offline recovery links for Virvi.',
}

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'
const code = 'rounded bg-gray-800 px-1.5 py-0.5 font-mono text-xs text-blue-300'
const REPO = 'https://github.com/virvi-xr/virvi'
const RECOVER_RELEASES = 'https://github.com/virvi-xr/virvi/releases'
const DISCORD = 'https://discord.gg/cMAK5YCtSk'

// Keep in step with apps/docs/src/content/docs/continuity.md (LIV-253).
export default function ContinuityPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <article className="mx-auto max-w-2xl text-gray-300 [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_h3]:mb-2 [&_h3]:mt-6 [&_h3]:font-semibold [&_h3]:text-white [&_li]:mt-2 [&_p]:mt-3 [&_p]:leading-relaxed">
        <a href="/" className="text-sm text-gray-400 hover:text-white">← Back to Virvi</a>
        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">
          Service Continuity, Discontinuation &amp; Migration Policy
        </h1>
        <p className="text-sm text-gray-400">Last updated: 2 December 2026</p>

        <p>
          Hosted platforms fail, change direction, or shut down. This page sets out what you can expect from{' '}
          <strong className="text-white">virvi.io</strong> (run by Livication LLC) for planned changes, outages, or
          discontinuation — and the concrete, independently hosted tools you can use to leave or recover without asking us.
        </p>

        <h2>1. Planned shutdown vs. sudden failure</h2>
        <p>
          A planned wind-down and an unexpected failure are very different situations. We plan for both and avoid making
          guarantees that no small software operator can honestly keep.
        </p>

        <h3>Planned service discontinuation</h3>
        <ul className="list-disc pl-5">
          <li>
            <strong>Notice target:</strong> at least <strong>90 days</strong> advance notice before shutting down hosted{' '}
            <code className={code}>virvi.io</code>, sent by email to registered account holders and posted on{' '}
            <a href="/status/" className={link}>virvi.io/status</a> and the{' '}
            <a href={DISCORD} className={link}>Virvi XR Discord</a>.
          </li>
          <li>
            <strong>Subscriptions:</strong> automatic renewals stop on the notice date. Existing active subscriptions keep
            access through the wind-down window without new recurring charges.
          </li>
          <li>
            <strong>Export &amp; migration window:</strong> self-service exports, automatic backups, standalone Decentraland
            scene downloads, and permission revocation stay available throughout the full notice period.
          </li>
        </ul>

        <h3>Pricing or plan changes</h3>
        <ul className="list-disc pl-5">
          <li>
            <strong>Notice target:</strong> at least <strong>30 days</strong> advance notice by email before any price
            increase or reduction in included limits applies to existing paid subscribers.
          </li>
        </ul>

        <h3>Sudden outage or unplanned failure</h3>
        <p>
          Hardware fails, upstream cloud providers go down, and unforeseen events can interrupt a hosted service without
          advance warning. We do not promise 100% uptime or offer a financial SLA on hosted{' '}
          <code className={code}>virvi.io</code>. Instead, Virvi is engineered so you can keep running independently if
          hosted <code className={code}>virvi.io</code> becomes unreachable:
        </p>
        <ul className="list-disc pl-5">
          <li>
            <strong>Customer-owned daily backups:</strong> connect your own S3, Cloudflare R2, or Backblaze B2 bucket in{' '}
            <strong>Settings → Automatic backups</strong>. Virvi writes a fresh dated zip every 24 hours (RPO ≤ 24 hours,
            or zero if you click <strong>Back up now</strong> before an event). Virvi only ever writes to your bucket;
            past backups remain yours even if Virvi goes offline.
          </li>
          <li>
            <strong>Offline verification &amp; inspection:</strong> download the standalone, open-source{' '}
            <code className={code}>virvi-recover</code> tool from{' '}
            <a href={RECOVER_RELEASES} className={link}>GitHub Releases</a> (hosted outside Virvi infrastructure) to check
            SHA-256 manifests and read events, scenes, and BEAT attendance with no Virvi account or internet access.
          </li>
          <li>
            <strong>Self-hosted recovery:</strong> boot your own Virvi server from{' '}
            <a href={REPO} className={link}>github.com/virvi-xr/virvi</a> (GPL-3.0) with Docker Compose and import your
            backup zip directly in <strong>Settings → Import a Virvi export</strong>.
          </li>
          <li>
            <strong>No-Virvi Decentraland scene backups:</strong> download any scene as a standalone Decentraland project
            (<strong>Download backup (no Virvi)</strong>) so it continues working in Decentraland even if Virvi is offline.
          </li>
        </ul>

        <h2>2. Export &amp; migration procedures</h2>
        <p>
          Leaving Virvi requires no support ticket or approval. Every account has self-service access to:
        </p>
        <ol className="list-decimal pl-5">
          <li>
            <strong>Full account export:</strong> in <strong>Settings → Export your data</strong>, download a zip with
            documented JSON/CSV files (scenes, presets, items, rules, scene code sources, events, BEATs, consented
            attendance, giveaways, and <code className={code}>assets.csv</code>) plus a SHA-256{' '}
            <code className={code}>manifest.json</code>. See the{' '}
            <a href="/docs/dashboard/export-your-data/" className={link}>Export Your Data guide</a>.
          </li>
          <li>
            <strong>Import into self-hosted Virvi:</strong> upload that zip into any self-hosted Virvi instance
            (<code className={code}>VIRVI_MODE=single</code> or <code className={code}>scalable</code>). The importer
            verifies every SHA-256 checksum first and restores scenes, presets, items, rules, schedules, scene code
            sources, and events atomically.
          </li>
          <li>
            <strong>Verified recovery drill:</strong> follow our reproducible{' '}
            <a href="/docs/self-hosting/disaster-recovery-drill/" className={link}>Disaster Recovery Drill runbook</a> to
            practice restoring from a backup without <code className={code}>virvi.io</code> before a major event.
          </li>
        </ol>

        <h3>Honest limits of what migrates automatically</h3>
        <ul className="list-disc pl-5">
          <li>
            <strong>Uploaded media files:</strong> <code className={code}>assets.csv</code> records every file&apos;s URL
            and metadata, not the binary blobs themselves. Keep your own copies of critical event media or download them
            from <code className={code}>assets.csv</code> before closing your account.
          </li>
          <li>
            <strong>Secrets &amp; platform links:</strong> API keys, Hyperfy world keys, Drop/Giveaway wallets, and
            Decentraland deploy connections never leave Virvi for security reasons; create fresh ones on your self-hosted
            server.
          </li>
          <li>
            <strong>On-chain BEATs:</strong> minted BEATs live permanently on Polygon (contracts verified on Polygonscan
            via <a href="/transparency/" className={link}>/transparency</a>). Unminted claims require an active minter.
          </li>
        </ul>

        <h2>3. Retention, deletion &amp; revoking permissions</h2>
        <ul className="list-disc pl-5">
          <li>
            <strong>Self-service deletion:</strong> you can delete your account anytime under{' '}
            <strong>Settings → Delete account</strong>. Export your data and media first — deletion cannot be undone.
          </li>
          <li>
            <strong>Immediate revocation:</strong> deleting your account removes your scenes, events, uploads, API keys,
            webhooks, and sign-in methods, and immediately invalidates connected API keys and AI agents.
          </li>
          <li>
            <strong>Delegated Decentraland permissions:</strong> deleting a Virvi account does not alter on-chain or
            Decentraland catalyst permissions. Before deleting, revoke Virvi&apos;s deploy permission on each Decentraland
            World or Genesis City parcel grant (one wallet signature each), drain/delete active Drops wallets, and stop
            any hosted Hyperfy worlds.
          </li>
          <li>
            <strong>What remains after deletion:</strong> minted BEAT records keep only the public blockchain wallet and
            transaction reference (names and account links are removed). Full retention details are in our{' '}
            <a href="/privacy/" className={link}>Privacy Policy</a>.
          </li>
        </ul>

        <h2>4. Status communications &amp; independent links</h2>
        <ul className="list-disc pl-5">
          <li>
            <strong>Live status &amp; incident history:</strong>{' '}
            <a href="/status/" className={link}>virvi.io/status</a>
          </li>
          <li>
            <strong>Verifiable production builds &amp; contracts:</strong>{' '}
            <a href="/transparency/" className={link}>virvi.io/transparency</a>
          </li>
          <li>
            <strong>Community updates (off-platform):</strong>{' '}
            <a href={DISCORD} className={link}>Virvi XR Discord</a>
          </li>
          <li>
            <strong>Source code &amp; Docker self-hosting (off-platform, GPL-3.0):</strong>{' '}
            <a href={REPO} className={link}>github.com/virvi-xr/virvi</a>
          </li>
          <li>
            <strong>Standalone <code className={code}>virvi-recover</code> downloads (off-platform):</strong>{' '}
            <a href={RECOVER_RELEASES} className={link}>GitHub Releases</a>
          </li>
          <li>
            <strong>Direct support:</strong>{' '}
            <a href="mailto:support@virvi.io" className={link}>support@virvi.io</a>
          </li>
        </ul>
      </article>
    </main>
  )
}
