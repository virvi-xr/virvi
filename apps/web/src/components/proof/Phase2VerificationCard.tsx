'use client'

import type { Phase2BrowserVerificationOutcome } from '@/lib/proof-phase2'

interface Props {
  outcome: Phase2BrowserVerificationOutcome
}

export default function Phase2VerificationCard({ outcome }: Props) {
  if (outcome.kind === 'agent_delegated_statement') {
    const { result, registryFreshness, serverStatus, checkedAt } = outcome
    const valid = result.valid

    return (
      <section
        aria-label="Delegated AI Agent Statement Verification"
        className={`rounded-2xl border p-6 ${
          valid
            ? 'border-amber-500/60 bg-amber-950/25 text-amber-100'
            : 'border-red-700/70 bg-red-950/35 text-red-100'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center rounded-full border border-amber-400/50 bg-amber-500/20 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-amber-200">
            AI Agent Statement (Delegated — Not a Human Identity Proof)
          </span>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              valid ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'
            }`}
          >
            {valid ? 'Cryptographically Valid' : `Invalid (${result.errorCode ?? 'ERROR'})`}
          </span>
        </div>

        <h2 className="mt-3 text-lg font-bold text-white">{result.headline}</h2>

        <p className="mt-2 rounded-lg border border-amber-500/40 bg-black/30 px-3 py-2 text-xs text-amber-200">
          Security boundary enforced offline: this artifact was signed by a scoped AI agent key (
          <code className="font-mono">actorType: delegated_agent</code>). It cannot authorize human identity
          verification, credential changes, security policy updates, or recovery.
        </p>

        {!valid && result.errorMessage && (
          <p role="alert" className="mt-3 text-sm text-red-200">
            {result.errorMessage}
          </p>
        )}

        <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Authorizing Human Identity</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">{result.issuerIdentity ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Delegated Agent Label</dt>
            <dd className="mt-1 font-medium text-gray-100">{result.delegateLabel ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Granted Scope</dt>
            <dd className="mt-1 font-mono text-gray-100">{result.scope ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Audience</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">{result.audience ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Delegation ID &amp; Revocation</dt>
            <dd className="mt-1 font-mono text-gray-100">
              {result.delegationId ?? '—'} ·{' '}
              {serverStatus
                ? serverStatus.revoked
                  ? 'revoked'
                  : serverStatus.status
                : registryFreshness === 'offline_manifest'
                  ? 'offline check (no live revocation query)'
                  : 'not tracked on server'}
            </dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Verified In Browser</dt>
            <dd className="mt-1 font-mono text-gray-300">
              {registryFreshness} · {checkedAt}
            </dd>
          </div>
        </dl>
      </section>
    )
  }

  if (outcome.kind === 'org_signed_statement') {
    const { result, registryFreshness, serverStatus, checkedAt } = outcome
    const valid = result.valid

    return (
      <section
        aria-label="Organizational Member Statement Verification"
        className={`rounded-2xl border p-6 ${
          valid
            ? 'border-cyan-500/60 bg-cyan-950/25 text-cyan-100'
            : 'border-red-700/70 bg-red-950/35 text-red-100'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center rounded-full border border-cyan-400/50 bg-cyan-500/20 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-cyan-200">
            Org Member Statement (Role-Scoped — Independent Member Signature)
          </span>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              valid ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'
            }`}
          >
            {valid ? 'Cryptographically Valid' : `Invalid (${result.errorCode ?? 'ERROR'})`}
          </span>
        </div>

        <h2 className="mt-3 text-lg font-bold text-white">{result.headline}</h2>

        <p className="mt-2 rounded-lg border border-cyan-500/40 bg-black/30 px-3 py-2 text-xs text-cyan-200">
          Role-scoped organizational signature (<code className="font-mono">actorType: org_member</code>). Signed
          with the member&apos;s own personal PQ key under an org authorization — cannot impersonate the org root
          key or substitute for a personal identity proof.
        </p>

        {!valid && result.errorMessage && (
          <p role="alert" className="mt-3 text-sm text-red-200">
            {result.errorMessage}
          </p>
        )}

        <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Organization Identity</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">{result.orgIdentity ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Signing Member Identity</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">{result.memberIdentity ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Role &amp; Scope</dt>
            <dd className="mt-1 font-mono text-gray-100">
              {result.role ?? '—'} · {result.scope ?? '—'}
            </dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">Audience &amp; Authorization Revocation</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">
              {result.audience ?? '—'} · {result.authorizationId ?? '—'} ·{' '}
              {serverStatus
                ? serverStatus.revoked
                  ? 'revoked'
                  : serverStatus.status
                : registryFreshness === 'offline_manifest'
                  ? 'offline check'
                  : 'not tracked on server'}
            </dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3 sm:col-span-2">
            <dt className="text-gray-400">Verified In Browser</dt>
            <dd className="mt-1 font-mono text-gray-300">
              {registryFreshness} · {checkedAt}
            </dd>
          </div>
        </dl>
      </section>
    )
  }

  // kind === 'peer_attestation'
  const { result, registryFreshness, serverStatus, checkedAt } = outcome
  const valid = result.valid

  return (
    <section
      aria-label="Community Peer Attestation Verification"
      className={`rounded-2xl border p-6 ${
        valid
          ? 'border-indigo-500/60 bg-indigo-950/25 text-indigo-100'
          : 'border-red-700/70 bg-red-950/35 text-red-100'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center rounded-full border border-indigo-400/50 bg-indigo-500/20 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-indigo-200">
          Community Peer Attestation (Specific Claim — Not a Score)
        </span>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${
            valid ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'
          }`}
        >
          {valid ? 'Verified Peer Vouch' : `Invalid (${result.errorCode ?? 'ERROR'})`}
        </span>
      </div>

      <h2 className="mt-3 text-lg font-bold text-white">{result.headline}</h2>

      <p className="mt-2 rounded-lg border border-indigo-500/40 bg-black/30 px-3 py-2 text-xs text-indigo-200">
        Specific signed peer claim (<code className="font-mono">isReputationScore: false</code>). A peer
        attestation is not a numeric social-credit score and cannot substitute for the subject&apos;s own Virvi
        Proof.
      </p>

      {result.statement && (
        <blockquote className="mt-3 rounded-lg border-l-2 border-indigo-400 bg-black/30 px-4 py-2.5 text-sm text-white">
          &ldquo;{result.statement}&rdquo;
        </blockquote>
      )}

      {!valid && result.errorMessage && (
        <p role="alert" className="mt-3 text-sm text-red-200">
          {result.errorMessage}
        </p>
      )}

      <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">Attester Identity</dt>
          <dd className="mt-1 break-all font-mono text-gray-100">{result.attesterIdentity ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">Subject Identity</dt>
          <dd className="mt-1 break-all font-mono text-gray-100">{result.subjectIdentity ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">Claim Category</dt>
          <dd className="mt-1 font-mono text-gray-100">{result.category ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">Subject Genesis Fingerprint (SHA-384)</dt>
          <dd className="mt-1 break-all font-mono text-gray-200">{result.subjectGenesisFingerprint ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">Lifecycle &amp; Revocation</dt>
          <dd className="mt-1 font-mono text-gray-100">
            temporal: {result.temporalStatus} · cred: {result.attesterCredentialStatus}
            {serverStatus ? ` · server: ${serverStatus.status}` : ''}
          </dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">Verified In Browser</dt>
          <dd className="mt-1 font-mono text-gray-300">
            {registryFreshness} · {checkedAt}
          </dd>
        </div>
      </dl>
    </section>
  )
}
