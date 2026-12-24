'use client'

import { useI18n } from '@/lib/i18n/context'
import type { Phase2BrowserVerificationOutcome } from '@/lib/proof-phase2'

interface Props {
  outcome: Phase2BrowserVerificationOutcome
}

export default function Phase2VerificationCard({ outcome }: Props) {
  const { t } = useI18n()

  if (outcome.kind === 'agent_delegated_statement') {
    const { result, statementText, issuerHandle, registryFreshness, serverStatus, checkedAt } = outcome
    const valid = result.valid

    return (
      <section
        aria-label={t('proof.phase2.agentAria')}
        className={`rounded-2xl border p-6 ${
          valid
            ? 'border-amber-500/60 bg-amber-950/25 text-amber-100'
            : 'border-red-700/70 bg-red-950/35 text-red-100'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center rounded-full border border-amber-400/50 bg-amber-500/20 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-amber-200">
            {t('proof.phase2.agentBadge')}
          </span>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              valid ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'
            }`}
          >
            {valid ? t('proof.phase2.validBadge') : t('proof.phase2.invalidBadge', { code: result.errorCode ?? 'ERROR' })}
          </span>
        </div>

        <h2 className="mt-3 text-lg font-bold text-white">{result.headline}</h2>

        <p className="mt-2 rounded-lg border border-amber-500/40 bg-black/30 px-3 py-2 text-xs text-amber-200">
          {t('proof.phase2.agentBoundary')}
        </p>

        {statementText && (
          <blockquote className="mt-4 rounded-xl border border-amber-500/35 bg-black/40 p-4 text-sm leading-relaxed text-white whitespace-pre-wrap">
            {statementText}
          </blockquote>
        )}

        {!valid && result.errorMessage && (
          <p role="alert" className="mt-3 text-sm text-red-200">
            {result.errorMessage}
          </p>
        )}

        <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtAuthorizingHuman')}</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">
              {issuerHandle ? (
                <a
                  href={`/proof/${encodeURIComponent(issuerHandle)}/`}
                  className="font-semibold text-amber-200 underline underline-offset-2 hover:text-white"
                >
                  @{issuerHandle}
                </a>
              ) : (
                result.issuerIdentity ?? '—'
              )}
              {issuerHandle && result.issuerIdentity && (
                <span className="mt-0.5 block text-[11px] text-gray-400">{result.issuerIdentity}</span>
              )}
            </dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtDelegateLabel')}</dt>
            <dd className="mt-1 font-medium text-gray-100">{result.delegateLabel ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtScope')}</dt>
            <dd className="mt-1 font-mono text-gray-100">{result.scope ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtAudience')}</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">{result.audience ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtDelegationRevocation')}</dt>
            <dd className="mt-1 font-mono text-gray-100">
              {result.delegationId ?? '—'} ·{' '}
              {serverStatus
                ? serverStatus.revoked
                  ? t('proof.phase2.revoked')
                  : serverStatus.status
                : registryFreshness === 'offline_manifest'
                  ? t('proof.phase2.offlineCheckFull')
                  : t('proof.phase2.notTracked')}
            </dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtVerifiedBrowser')}</dt>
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
        aria-label={t('proof.phase2.orgAria')}
        className={`rounded-2xl border p-6 ${
          valid
            ? 'border-cyan-500/60 bg-cyan-950/25 text-cyan-100'
            : 'border-red-700/70 bg-red-950/35 text-red-100'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center rounded-full border border-cyan-400/50 bg-cyan-500/20 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-cyan-200">
            {t('proof.phase2.orgBadge')}
          </span>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              valid ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'
            }`}
          >
            {valid ? t('proof.phase2.validBadge') : t('proof.phase2.invalidBadge', { code: result.errorCode ?? 'ERROR' })}
          </span>
        </div>

        <h2 className="mt-3 text-lg font-bold text-white">{result.headline}</h2>

        <p className="mt-2 rounded-lg border border-cyan-500/40 bg-black/30 px-3 py-2 text-xs text-cyan-200">
          {t('proof.phase2.orgBoundary')}
        </p>

        {!valid && result.errorMessage && (
          <p role="alert" className="mt-3 text-sm text-red-200">
            {result.errorMessage}
          </p>
        )}

        <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtOrgIdentity')}</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">{result.orgIdentity ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtMemberIdentity')}</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">{result.memberIdentity ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtRoleScope')}</dt>
            <dd className="mt-1 font-mono text-gray-100">
              {result.role ?? '—'} · {result.scope ?? '—'}
            </dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3">
            <dt className="text-gray-400">{t('proof.phase2.dtAudienceAuth')}</dt>
            <dd className="mt-1 break-all font-mono text-gray-100">
              {result.audience ?? '—'} · {result.authorizationId ?? '—'} ·{' '}
              {serverStatus
                ? serverStatus.revoked
                  ? t('proof.phase2.revoked')
                  : serverStatus.status
                : registryFreshness === 'offline_manifest'
                  ? t('proof.phase2.offlineCheckShort')
                  : t('proof.phase2.notTracked')}
            </dd>
          </div>
          <div className="rounded-lg bg-black/30 p-3 sm:col-span-2">
            <dt className="text-gray-400">{t('proof.phase2.dtVerifiedBrowser')}</dt>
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
      aria-label={t('proof.phase2.peerAria')}
      className={`rounded-2xl border p-6 ${
        valid
          ? 'border-indigo-500/60 bg-indigo-950/25 text-indigo-100'
          : 'border-red-700/70 bg-red-950/35 text-red-100'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center rounded-full border border-indigo-400/50 bg-indigo-500/20 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-indigo-200">
          {t('proof.phase2.peerBadge')}
        </span>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${
            valid ? 'bg-emerald-500/20 text-emerald-200' : 'bg-red-500/20 text-red-200'
          }`}
        >
          {valid ? t('proof.phase2.peerValidBadge') : t('proof.phase2.invalidBadge', { code: result.errorCode ?? 'ERROR' })}
        </span>
      </div>

      <h2 className="mt-3 text-lg font-bold text-white">{result.headline}</h2>

      <p className="mt-2 rounded-lg border border-indigo-500/40 bg-black/30 px-3 py-2 text-xs text-indigo-200">
        {t('proof.phase2.peerBoundary')}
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
          <dt className="text-gray-400">{t('proof.phase2.dtAttester')}</dt>
          <dd className="mt-1 break-all font-mono text-gray-100">{result.attesterIdentity ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">{t('proof.phase2.dtSubject')}</dt>
          <dd className="mt-1 break-all font-mono text-gray-100">{result.subjectIdentity ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">{t('proof.phase2.dtCategory')}</dt>
          <dd className="mt-1 font-mono text-gray-100">{result.category ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">{t('proof.phase2.dtSubjectGenesis')}</dt>
          <dd className="mt-1 break-all font-mono text-gray-200">{result.subjectGenesisFingerprint ?? '—'}</dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">{t('proof.phase2.dtLifecycle')}</dt>
          <dd className="mt-1 font-mono text-gray-100">
            temporal: {result.temporalStatus} · cred: {result.attesterCredentialStatus}
            {serverStatus ? ` · server: ${serverStatus.status}` : ''}
          </dd>
        </div>
        <div className="rounded-lg bg-black/30 p-3">
          <dt className="text-gray-400">{t('proof.phase2.dtVerifiedBrowser')}</dt>
          <dd className="mt-1 font-mono text-gray-300">
            {registryFreshness} · {checkedAt}
          </dd>
        </div>
      </dl>
    </section>
  )
}
