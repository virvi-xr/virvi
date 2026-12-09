'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { VerificationResult } from '@virvixr/proof-verify'
import { useI18n } from '@/lib/i18n/context'
import { hashFileSha256Hex, hashTextSha256Hex, type TrustBookAlert } from '@/lib/proof'

interface BadgeRow {
  label: string
  value: string
  tone: 'ok' | 'warn' | 'bad' | 'neutral'
}

function toneClasses(tone: BadgeRow['tone']): string {
  switch (tone) {
    case 'ok':
      return 'border-emerald-800/80 bg-emerald-950/50 text-emerald-200'
    case 'warn':
      return 'border-amber-800/80 bg-amber-950/50 text-amber-200'
    case 'bad':
      return 'border-red-800/80 bg-red-950/60 text-red-200'
    default:
      return 'border-gray-800 bg-gray-900/60 text-gray-300'
  }
}

export interface VerificationReportProps {
  result: VerificationResult
  registryFreshness: 'live' | 'offline_manifest' | 'unrecognized_identity'
  checkedAt?: string | null
  recipientMatch?: 'matched' | 'mismatch' | 'not_checked'
  challengeMatch?: 'matched' | 'mismatch' | 'not_checked'
  incidentCount?: number
  disputedBindingCount?: number
  compromisedBindingCount?: number
  trustBookPinned?: boolean
  trustBookAlerts?: TrustBookAlert[]
}

export default function VerificationReport({
  result,
  registryFreshness,
  checkedAt,
  recipientMatch = 'not_checked',
  challengeMatch = 'not_checked',
  incidentCount = 0,
  disputedBindingCount = 0,
  compromisedBindingCount = 0,
  trustBookPinned = false,
  trustBookAlerts = [],
}: VerificationReportProps) {
  const { t, formatDateTime, formatNumber } = useI18n()
  const proof = result.proof
  const [localHashCheck, setLocalHashCheck] = useState<{
    label: string
    computed: string
    matched: boolean
  } | null>(null)
  const [localCheckText, setLocalCheckText] = useState('')

  const bannerTone =
    result.overallStatus === 'valid' &&
    recipientMatch !== 'mismatch' &&
    challengeMatch !== 'mismatch' &&
    trustBookAlerts.every((a) => a.severity !== 'critical')
      ? 'border-emerald-700 bg-emerald-950/50 text-emerald-100'
      : result.cryptographicallyValid
        ? 'border-amber-700 bg-amber-950/50 text-amber-100'
        : 'border-red-800 bg-red-950/60 text-red-100'

  const pqSigs = result.details?.pqSignatures ?? []
  const pqAlgSummary = pqSigs.map((s) => s.algorithm).join(' + ')

  const badges: BadgeRow[] = [
    {
      label: t('proof.report.sigLabel'),
      value: result.cryptographicallyValid
        ? result.securityLevel === 'hybrid_pq'
          ? t('proof.report.sigHybrid', { alg: result.details?.algorithm ?? 'WebAuthn', pq: pqAlgSummary || 'ML-DSA' })
          : result.securityLevel === 'pq_only'
            ? t('proof.report.sigPqOnly', { pq: pqAlgSummary || result.details?.algorithm || 'ML-DSA' })
            : t('proof.report.sigClassic', { alg: result.details?.algorithm ?? 'WebAuthn' })
        : t('proof.report.sigInvalid', { code: result.errorCode ?? 'FAILED' }),
      tone: result.cryptographicallyValid ? 'ok' : 'bad',
    },
    {
      label: t('proof.report.pqLabel'),
      value:
        result.securityLevel === 'hybrid_pq'
          ? t('proof.report.pqHybrid', { pq: pqAlgSummary })
          : result.securityLevel === 'pq_only'
            ? t('proof.report.pqOnly', { pq: pqAlgSummary })
            : result.errorCode === 'POST_QUANTUM_REQUIRED'
              ? t('proof.report.pqRequiredRejected')
              : result.errorCode === 'PQ_SIGNATURE_INVALID' || result.errorCode === 'PQ_KEY_INVALID'
                ? t('proof.report.pqFailed', { code: result.errorCode })
                : t('proof.report.pqClassicalOnly'),
      tone:
        result.securityLevel === 'hybrid_pq' || result.securityLevel === 'pq_only'
          ? 'ok'
          : result.errorCode === 'POST_QUANTUM_REQUIRED' ||
              result.errorCode === 'PQ_SIGNATURE_INVALID' ||
              result.errorCode === 'PQ_KEY_INVALID'
            ? 'bad'
            : 'neutral',
    },
    {
      label: t('proof.report.credLabel'),
      value:
        result.credentialStatus === 'active'
          ? t('proof.report.credActive')
          : result.credentialStatus === 'pinned_key'
            ? t('proof.report.credPinned')
            : result.credentialStatus === 'revoked_after_issuance'
              ? t('proof.report.credRevokedAfter')
              : result.errorCode === 'CREDENTIAL_REVOKED_BEFORE_ISSUANCE'
                ? t('proof.report.credRevokedBefore')
                : t('proof.report.notVerified'),
      tone:
        result.credentialStatus === 'active' || result.credentialStatus === 'pinned_key'
          ? 'ok'
          : result.credentialStatus === 'revoked_after_issuance'
            ? 'warn'
            : 'bad',
    },
    {
      label: t('proof.report.temporalLabel'),
      value:
        result.temporalStatus === 'valid'
          ? t('proof.report.temporalValid')
          : result.temporalStatus === 'expired'
            ? t('proof.report.temporalExpired')
            : result.temporalStatus === 'not_yet_valid'
              ? t('proof.report.temporalNotYet')
              : t('proof.report.notEvaluated'),
      tone:
        result.temporalStatus === 'valid'
          ? 'ok'
          : result.temporalStatus === 'expired' || result.temporalStatus === 'not_yet_valid'
            ? 'warn'
            : 'neutral',
    },
    {
      label: t('proof.report.uvLabel'),
      value: result.details?.flags?.userVerified
        ? t('proof.report.uvOk')
        : result.securityLevel === 'pq_only'
          ? t('proof.report.uvPqOnly')
          : result.errorCode === 'USER_VERIFICATION_MISSING'
            ? t('proof.report.uvMissing')
            : t('proof.report.notVerified'),
      tone: result.details?.flags?.userVerified
        ? 'ok'
        : result.securityLevel === 'pq_only'
          ? 'neutral'
          : 'bad',
    },
    {
      label: t('proof.report.storageLabel'),
      value:
        result.details?.storageClass === 'device_bound'
          ? t('proof.report.storageDevice')
          : result.details?.storageClass === 'synced'
            ? t('proof.report.storageSynced')
            : t('proof.report.unknown'),
      tone:
        result.details?.storageClass === 'device_bound'
          ? 'ok'
          : result.details?.storageClass === 'synced'
            ? 'warn'
            : 'neutral',
    },
    {
      label: t('proof.report.modeLabel'),
      value:
        challengeMatch === 'mismatch'
          ? t('proof.report.modeMismatch')
          : proof?.mode === 'live'
            ? challengeMatch === 'matched'
              ? t('proof.report.modeLiveMatched')
              : t('proof.report.modeLive')
            : proof?.mode === 'quick'
              ? t('proof.report.modeQuick')
              : t('proof.report.unknown'),
      tone:
        challengeMatch === 'mismatch'
          ? 'bad'
          : proof?.mode === 'live'
            ? 'ok'
            : proof?.mode === 'quick'
              ? 'warn'
              : 'neutral',
    },
    {
      label: t('proof.report.recipientLabel'),
      value:
        recipientMatch === 'matched'
          ? t('proof.report.recipientMatched', { recipient: proof?.context?.recipient ?? '' })
          : recipientMatch === 'mismatch'
            ? t('proof.report.recipientMismatch', { recipient: proof?.context?.recipient || t('proof.report.recipientNone') })
            : proof?.context?.recipient
              ? t('proof.report.recipientBound', { recipient: proof.context.recipient })
              : t('proof.report.recipientUnspecified'),
      tone:
        recipientMatch === 'matched'
          ? 'ok'
          : recipientMatch === 'mismatch'
            ? 'bad'
            : 'neutral',
    },
    {
      label: t('proof.report.continuityLabel'),
      value:
        result.details?.manifestChainValid === false
          ? t('proof.report.chainBroken')
          : incidentCount > 0 || disputedBindingCount > 0 || compromisedBindingCount > 0
            ? [
                incidentCount > 0 ? t('proof.report.incidentsCount', { count: incidentCount }) : null,
                compromisedBindingCount > 0 ? t('proof.report.compromisedCount', { count: compromisedBindingCount }) : null,
                disputedBindingCount > 0 ? t('proof.report.disputedCount', { count: disputedBindingCount }) : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : result.details?.manifestChainValid === true
              ? t('proof.report.chainOk')
              : t('proof.report.noLog'),
      tone:
        result.details?.manifestChainValid === false
          ? 'bad'
          : incidentCount > 0 || disputedBindingCount > 0 || compromisedBindingCount > 0
            ? 'warn'
            : result.details?.manifestChainValid === true
              ? 'ok'
              : 'neutral',
    },
    {
      label: t('proof.report.freshnessLabel'),
      value:
        registryFreshness === 'live'
          ? t('proof.report.freshnessLive', { time: checkedAt ? ` (${formatDateTime(checkedAt, { hour: 'numeric', minute: '2-digit' })})` : '' })
          : registryFreshness === 'offline_manifest'
            ? t('proof.report.freshnessOffline')
            : t('proof.report.freshnessMissing'),
      tone:
        registryFreshness === 'live'
          ? 'ok'
          : registryFreshness === 'offline_manifest'
            ? 'warn'
            : 'bad',
    },
    {
      label: t('proof.report.trustBookLabel'),
      value:
        trustBookAlerts.some((a) => a.severity === 'critical')
          ? t('proof.report.trustBookCritical')
          : trustBookAlerts.length > 0
            ? t('proof.report.trustBookWarn')
            : trustBookPinned
              ? t('proof.report.trustBookOk')
              : t('proof.report.trustBookUnpinned'),
      tone:
        trustBookAlerts.some((a) => a.severity === 'critical')
          ? 'bad'
          : trustBookAlerts.length > 0
            ? 'warn'
            : trustBookPinned
              ? 'ok'
              : 'neutral',
    },
  ]

  return (
    <section className={`rounded-2xl border p-6 ${bannerTone}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold">{result.headline}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {result.securityLevel === 'hybrid_pq' && (
            <span className="rounded-full border border-purple-500/70 bg-purple-950/80 px-3 py-1 font-mono text-xs font-semibold text-purple-200">
              {t('proof.report.badgeHybrid')}
            </span>
          )}
          {result.securityLevel === 'pq_only' && (
            <span className="rounded-full border border-purple-500/70 bg-purple-950/80 px-3 py-1 font-mono text-xs font-semibold text-purple-200">
              {t('proof.report.badgePq')}
            </span>
          )}
          {result.securityLevel === 'classical' && (
            <span className="rounded-full border border-gray-600 bg-black/40 px-3 py-1 font-mono text-xs text-gray-300">
              {t('proof.report.badgeClassical')}
            </span>
          )}
          <span className="rounded-full bg-black/30 px-3 py-1 font-mono text-xs">
            {result.cryptographicallyValid ? t('proof.report.badgeAuthentic') : result.errorCode ?? 'INVALID'}
          </span>
        </div>
      </div>

      {result.errorMessage && <p className="mt-2 text-sm opacity-90">{result.errorMessage}</p>}

      {result.cryptographicallyValid && result.temporalStatus === 'expired' && proof && (
        <div className="mt-4 rounded-xl border border-amber-700/80 bg-black/30 p-4 text-xs leading-relaxed text-amber-100">
          <p className="font-semibold text-white">
            {proof.mode === 'quick' ? t('proof.report.expiredHeadingQuick') : t('proof.report.expiredHeadingProof')}
          </p>
          <p className="mt-1">
            {t(proof.mode === 'quick' ? 'proof.report.expiredBodyQuick' : 'proof.report.expiredBodyLive', {
              issued: formatDateTime(proof.issuedAt * 1000),
              expires: formatDateTime(proof.expiresAt * 1000),
            })}
          </p>
          {result.credentialStatus === 'revoked_after_issuance' && (
            <p className="mt-1.5 text-amber-200/90">
              {t('proof.report.expiredRevokedNote')}
            </p>
          )}
        </div>
      )}

      {trustBookAlerts.length > 0 && (
        <div role="alert" className="mt-4 space-y-2">
          {trustBookAlerts.map((a, i) => (
            <div
              key={i}
              className={`rounded-xl border p-3 text-xs ${
                a.severity === 'critical'
                  ? 'border-red-500 bg-red-950/80 text-red-100'
                  : 'border-amber-600 bg-amber-950/70 text-amber-100'
              }`}
            >
              <strong>{a.severity === 'critical' ? t('proof.report.trustAlertPrefix') : t('proof.report.noticePrefix')}</strong>
              {a.message}
            </div>
          ))}
        </div>
      )}

      {/* Granular Verification Matrix */}
      <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
        {badges.map((b) => (
          <div key={b.label} className={`rounded-xl border px-3.5 py-2.5 text-xs ${toneClasses(b.tone)}`}>
            <div className="text-[10px] font-semibold uppercase tracking-wider opacity-75">{b.label}</div>
            <div className="mt-0.5 font-medium">{b.value}</div>
          </div>
        ))}
      </div>

      {result.warnings.length > 0 && (
        <ul className="mt-4 list-disc space-y-1 pl-5 text-xs opacity-90">
          {result.warnings.map((w, idx) => (
            <li key={idx}>{w}</li>
          ))}
        </ul>
      )}

      {proof && (
        <dl className="mt-5 grid gap-3 rounded-xl bg-black/30 p-4 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-gray-400">{t('proof.report.dtIdentity')}</dt>
            <dd className="mt-0.5 font-mono text-white break-all">
              <Link href={`/proof/${encodeURIComponent(proof.identity)}/`} className="underline hover:text-blue-300">
                {proof.identity}
              </Link>
              {proof.handle ? ` (@${proof.handle})` : ''}
            </dd>
          </div>
          <div>
            <dt className="text-gray-400">{t('proof.report.dtPurposeId')}</dt>
            <dd className="mt-0.5 font-mono text-white break-all">
              {proof.purpose} · {proof.proofId}
            </dd>
          </div>
          <div>
            <dt className="text-gray-400">{t('proof.report.dtIssued')}</dt>
            <dd className="mt-0.5 text-white">{formatDateTime(proof.issuedAt * 1000)}</dd>
          </div>
          <div>
            <dt className="text-gray-400">{t('proof.report.dtExpires')}</dt>
            <dd className="mt-0.5 text-white">{formatDateTime(proof.expiresAt * 1000)}</dd>
          </div>
          {proof.context?.platform && (
            <div>
              <dt className="text-gray-400">{t('proof.report.dtPlatform')}</dt>
              <dd className="mt-0.5 text-white">{proof.context.platform}</dd>
            </div>
          )}
          {proof.context?.recipient && (
            <div>
              <dt className="text-gray-400">{t('proof.report.dtRecipient')}</dt>
              <dd className="mt-0.5 text-white">{proof.context.recipient}</dd>
            </div>
          )}
          {proof.context?.description && (
            <div className="sm:col-span-2">
              <dt className="text-gray-400">{t('proof.report.dtContext')}</dt>
              <dd className="mt-0.5 text-white">{proof.context.description}</dd>
            </div>
          )}
          {proof.context?.contentSha256 && (
            <div className="sm:col-span-2 rounded-xl border border-cyan-800/70 bg-cyan-950/30 p-3 space-y-2">
              <dt className="text-cyan-200 font-semibold">
                {t('proof.report.contentTitle')}
              </dt>
              <dd className="space-y-1.5 text-xs">
                {(proof.context.contentName || proof.context.contentType || proof.context.contentBytes !== undefined) && (
                  <div className="text-gray-200">
                    {[
                      proof.context.contentName,
                      proof.context.contentBytes !== undefined
                        ? t('proof.report.contentBytes', { count: formatNumber(proof.context.contentBytes) })
                        : null,
                      proof.context.contentType,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
                <div className="font-mono text-[11px] text-cyan-100 break-all">
                  SHA-256: {proof.context.contentSha256}
                </div>
                <div className="grid gap-2 pt-1 sm:grid-cols-2">
                  <div>
                    <label htmlFor="vr-check-file" className="block text-[11px] text-gray-300">
                      {t('proof.report.contentFileLabel')}
                    </label>
                    <input
                      id="vr-check-file"
                      type="file"
                      onChange={async (e) => {
                        const file = e.target.files?.[0]
                        if (!file || !proof.context?.contentSha256) return
                        const computed = await hashFileSha256Hex(file)
                        setLocalCheckText('')
                        setLocalHashCheck({
                          label: file.name,
                          computed,
                          matched: computed.toLowerCase() === proof.context.contentSha256.toLowerCase(),
                        })
                      }}
                      className="mt-1 block w-full text-[11px] text-gray-300 file:mr-2 file:rounded file:border-0 file:bg-gray-800 file:px-2.5 file:py-1 file:text-[11px] file:text-white hover:file:bg-gray-700"
                    />
                  </div>
                  <div>
                    <label htmlFor="vr-check-text" className="block text-[11px] text-gray-300">
                      {t('proof.report.contentTextLabel')}
                    </label>
                    <input
                      id="vr-check-text"
                      type="text"
                      value={localCheckText}
                      onChange={async (e) => {
                        const val = e.target.value
                        setLocalCheckText(val)
                        if (!val || !proof.context?.contentSha256) {
                          setLocalHashCheck(null)
                          return
                        }
                        const computed = await hashTextSha256Hex(val)
                        setLocalHashCheck({
                          label: t('proof.report.contentPastedText'),
                          computed,
                          matched: computed.toLowerCase() === proof.context.contentSha256.toLowerCase(),
                        })
                      }}
                      placeholder={t('proof.report.contentTextPlaceholder')}
                      className="mt-1 w-full rounded border border-gray-700 bg-gray-950 px-2.5 py-1 text-xs text-white"
                    />
                  </div>
                </div>
                {localHashCheck && (
                  <div
                    role="status"
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${
                      localHashCheck.matched
                        ? 'border-emerald-600 bg-emerald-950/70 text-emerald-200'
                        : 'border-red-600 bg-red-950/80 text-red-200'
                    }`}
                  >
                    {localHashCheck.matched
                      ? t('proof.report.contentMatch', { label: localHashCheck.label })
                      : t('proof.report.contentMismatch', { label: localHashCheck.label, hash: localHashCheck.computed.slice(0, 16) })}
                  </div>
                )}
                <p className="text-[11px] leading-relaxed text-gray-400">
                  {t('proof.report.contentDisclaimer')}
                </p>
              </dd>
            </div>
          )}
          {pqSigs.length > 0 && (
            <div className="sm:col-span-2">
              <dt className="text-gray-400">{t('proof.report.dtPqSigs')}</dt>
              <dd className="mt-1 space-y-1 font-mono text-[11px] text-purple-200">
                {pqSigs.map((s) => (
                  <div key={s.credentialId} className="break-all">
                    {s.algorithm} · {s.credentialLabel || s.credentialId} · SHA-384:{' '}
                    {s.keyFingerprint.slice(0, 16)}…
                  </div>
                ))}
              </dd>
            </div>
          )}
        </dl>
      )}

      <p className="mt-4 text-[11px] leading-relaxed opacity-75">
        {t('proof.report.disclaimer')}
      </p>
    </section>
  )
}
