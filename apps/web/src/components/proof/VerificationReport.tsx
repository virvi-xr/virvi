'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { VerificationResult } from '@virvixr/proof-verify'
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
      label: 'Cryptographic Signature',
      value: result.cryptographicallyValid
        ? result.securityLevel === 'hybrid_pq'
          ? `Authentic Hybrid (${result.details?.algorithm ?? 'WebAuthn'} + ${pqAlgSummary || 'ML-DSA'})`
          : result.securityLevel === 'pq_only'
            ? `Authentic Post-Quantum (${pqAlgSummary || result.details?.algorithm || 'ML-DSA'})`
            : `Authentic (${result.details?.algorithm ?? 'WebAuthn'})`
        : `Invalid (${result.errorCode ?? 'FAILED'})`,
      tone: result.cryptographicallyValid ? 'ok' : 'bad',
    },
    {
      label: 'Post-Quantum Protection (FIPS 204)',
      value:
        result.securityLevel === 'hybrid_pq'
          ? `Verified Hybrid PQ · ${pqAlgSummary} (Virvi Proof v2)`
          : result.securityLevel === 'pq_only'
            ? `Verified Post-Quantum · ${pqAlgSummary} (Virvi Proof v2)`
            : result.errorCode === 'POST_QUANTUM_REQUIRED'
              ? 'Rejected — Classical v1 proof (Post-Quantum required)'
              : result.errorCode === 'PQ_SIGNATURE_INVALID' || result.errorCode === 'PQ_KEY_INVALID'
                ? `Failed (${result.errorCode})`
                : 'Classical WebAuthn only (Virvi Proof v1)',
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
      label: 'Credential Authorization',
      value:
        result.credentialStatus === 'active'
          ? 'Authorized active key'
          : result.credentialStatus === 'pinned_key'
            ? 'Matched pinned key'
            : result.credentialStatus === 'revoked_after_issuance'
              ? 'Authorized at signing · Now revoked'
              : result.errorCode === 'CREDENTIAL_REVOKED_BEFORE_ISSUANCE'
                ? 'Revoked BEFORE issuance'
                : 'Not verified',
      tone:
        result.credentialStatus === 'active' || result.credentialStatus === 'pinned_key'
          ? 'ok'
          : result.credentialStatus === 'revoked_after_issuance'
            ? 'warn'
            : 'bad',
    },
    {
      label: 'Temporal Validity',
      value:
        result.temporalStatus === 'valid'
          ? 'Within validity window'
          : result.temporalStatus === 'expired'
            ? 'Expired (signature still authentic)'
            : result.temporalStatus === 'not_yet_valid'
              ? 'Not yet valid'
              : 'Not evaluated',
      tone:
        result.temporalStatus === 'valid'
          ? 'ok'
          : result.temporalStatus === 'expired' || result.temporalStatus === 'not_yet_valid'
            ? 'warn'
            : 'neutral',
    },
    {
      label: 'Fresh User Verification (UV)',
      value: result.details?.flags?.userVerified
        ? 'Biometric / PIN verified (UV=1)'
        : result.securityLevel === 'pq_only'
          ? 'Standalone PQ key (no WebAuthn ceremony)'
          : result.errorCode === 'USER_VERIFICATION_MISSING'
            ? 'Missing (UV=0)'
            : 'Not verified',
      tone: result.details?.flags?.userVerified
        ? 'ok'
        : result.securityLevel === 'pq_only'
          ? 'neutral'
          : 'bad',
    },
    {
      label: 'Authenticator Storage',
      value:
        result.details?.storageClass === 'device_bound'
          ? 'Device-Bound Key'
          : result.details?.storageClass === 'synced'
            ? 'Synced Passkey (multi-device)'
            : 'Unknown',
      tone:
        result.details?.storageClass === 'device_bound'
          ? 'ok'
          : result.details?.storageClass === 'synced'
            ? 'warn'
            : 'neutral',
    },
    {
      label: 'Proof Mode & Challenge',
      value:
        challengeMatch === 'mismatch'
          ? 'Challenge MISMATCH'
          : proof?.mode === 'live'
            ? challengeMatch === 'matched'
              ? 'Live Challenge · Nonce Matched'
              : 'Live Challenge Proof'
            : proof?.mode === 'quick'
              ? 'Quick Proof (Replayable in window)'
              : 'Unknown',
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
      label: 'Recipient Binding',
      value:
        recipientMatch === 'matched'
          ? `Matched (${proof?.context?.recipient})`
          : recipientMatch === 'mismatch'
            ? `MISMATCH (proof names "${proof?.context?.recipient || 'none'}")`
            : proof?.context?.recipient
              ? `Bound to "${proof.context.recipient}"`
              : 'No recipient specified',
      tone:
        recipientMatch === 'matched'
          ? 'ok'
          : recipientMatch === 'mismatch'
            ? 'bad'
            : 'neutral',
    },
    {
      label: 'Continuity, Incidents & Bindings',
      value:
        result.details?.manifestChainValid === false
          ? 'SHA-384 Log Chain Broken'
          : incidentCount > 0 || disputedBindingCount > 0 || compromisedBindingCount > 0
            ? [
                incidentCount > 0 ? `${incidentCount} incident(s)` : null,
                compromisedBindingCount > 0 ? `${compromisedBindingCount} compromised wallet/account(s)` : null,
                disputedBindingCount > 0 ? `${disputedBindingCount} disputed binding(s)` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : result.details?.manifestChainValid === true
              ? 'SHA-384 Log Verified · 0 incidents'
              : 'No continuity log attached',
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
      label: 'Registry Data Freshness',
      value:
        registryFreshness === 'live'
          ? `Live registry checked${checkedAt ? ` (${new Date(checkedAt).toLocaleTimeString()})` : ''}`
          : registryFreshness === 'offline_manifest'
            ? 'Offline local manifest (revocation status may be stale)'
            : 'Identity not found in live registry',
      tone:
        registryFreshness === 'live'
          ? 'ok'
          : registryFreshness === 'offline_manifest'
            ? 'warn'
            : 'bad',
    },
    {
      label: 'Browser Trust Book',
      value:
        trustBookAlerts.some((a) => a.severity === 'critical')
          ? 'PIN ALERT — Mismatch detected'
          : trustBookAlerts.length > 0
            ? 'Pinned · Key change notice'
            : trustBookPinned
              ? 'Matches pinned Genesis Fingerprint'
              : 'Not yet pinned in this browser',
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
              HYBRID POST-QUANTUM · v2
            </span>
          )}
          {result.securityLevel === 'pq_only' && (
            <span className="rounded-full border border-purple-500/70 bg-purple-950/80 px-3 py-1 font-mono text-xs font-semibold text-purple-200">
              POST-QUANTUM · v2
            </span>
          )}
          {result.securityLevel === 'classical' && (
            <span className="rounded-full border border-gray-600 bg-black/40 px-3 py-1 font-mono text-xs text-gray-300">
              CLASSICAL · v1
            </span>
          )}
          <span className="rounded-full bg-black/30 px-3 py-1 font-mono text-xs">
            {result.cryptographicallyValid ? 'SIGNATURE AUTHENTIC' : result.errorCode ?? 'INVALID'}
          </span>
        </div>
      </div>

      {result.errorMessage && <p className="mt-2 text-sm opacity-90">{result.errorMessage}</p>}

      {result.cryptographicallyValid && result.temporalStatus === 'expired' && proof && (
        <div className="mt-4 rounded-xl border border-amber-700/80 bg-black/30 p-4 text-xs leading-relaxed text-amber-100">
          <p className="font-semibold text-white">
            What &ldquo;Expired&rdquo; means for this {proof.mode === 'quick' ? 'Quick Proof' : 'Proof'}
          </p>
          {proof.mode === 'quick' ? (
            <p className="mt-1">
              The cryptographic signature is authentic. A message sent between{' '}
              <strong className="text-white">{new Date(proof.issuedAt * 1000).toLocaleString()}</strong> and{' '}
              <strong className="text-white">{new Date(proof.expiresAt * 1000).toLocaleString()}</strong> (matching the
              bound platform, recipient, and context below) can be trusted as coming from this identity during that
              window. Because that window has ended, ask for a new proof or start a Live Challenge to confirm live
              control right now.
            </p>
          ) : (
            <p className="mt-1">
              The cryptographic signature is authentic and confirms this identity controlled its signing key between{' '}
              <strong className="text-white">{new Date(proof.issuedAt * 1000).toLocaleString()}</strong> and{' '}
              <strong className="text-white">{new Date(proof.expiresAt * 1000).toLocaleString()}</strong> for the
              conversation context below. Because that window has ended, start a new Live Challenge if you need to
              confirm live control right now.
            </p>
          )}
          {result.credentialStatus === 'revoked_after_issuance' && (
            <p className="mt-1.5 text-amber-200/90">
              Note: the signing key was authorized during that window, though it has since been revoked.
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
              <strong>{a.severity === 'critical' ? 'Trust Book Alert: ' : 'Notice: '}</strong>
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
            <dt className="text-gray-400">Persistent Identity (Immutable)</dt>
            <dd className="mt-0.5 font-mono text-white break-all">
              <Link href={`/proof/${encodeURIComponent(proof.identity)}/`} className="underline hover:text-blue-300">
                {proof.identity}
              </Link>
              {proof.handle ? ` (@${proof.handle})` : ''}
            </dd>
          </div>
          <div>
            <dt className="text-gray-400">Purpose &amp; Proof ID</dt>
            <dd className="mt-0.5 font-mono text-white break-all">
              {proof.purpose} · {proof.proofId}
            </dd>
          </div>
          <div>
            <dt className="text-gray-400">Issued At</dt>
            <dd className="mt-0.5 text-white">{new Date(proof.issuedAt * 1000).toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-gray-400">Expires At</dt>
            <dd className="mt-0.5 text-white">{new Date(proof.expiresAt * 1000).toLocaleString()}</dd>
          </div>
          {proof.context?.platform && (
            <div>
              <dt className="text-gray-400">Bound Platform</dt>
              <dd className="mt-0.5 text-white">{proof.context.platform}</dd>
            </div>
          )}
          {proof.context?.recipient && (
            <div>
              <dt className="text-gray-400">Bound Recipient</dt>
              <dd className="mt-0.5 text-white">{proof.context.recipient}</dd>
            </div>
          )}
          {proof.context?.description && (
            <div className="sm:col-span-2">
              <dt className="text-gray-400">Bound Conversation Context</dt>
              <dd className="mt-0.5 text-white">{proof.context.description}</dd>
            </div>
          )}
          {proof.context?.contentSha256 && (
            <div className="sm:col-span-2 rounded-xl border border-cyan-800/70 bg-cyan-950/30 p-3 space-y-2">
              <dt className="text-cyan-200 font-semibold">
                Bound Content Artifact (SHA-256 Content Authenticity)
              </dt>
              <dd className="space-y-1.5 text-xs">
                {(proof.context.contentName || proof.context.contentType || proof.context.contentBytes !== undefined) && (
                  <div className="text-gray-200">
                    {[
                      proof.context.contentName,
                      proof.context.contentBytes !== undefined
                        ? `${proof.context.contentBytes.toLocaleString()} bytes`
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
                      Verify a local file against this hash (never uploaded)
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
                      Or paste exact text statement to verify SHA-256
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
                          label: 'pasted text',
                          computed,
                          matched: computed.toLowerCase() === proof.context.contentSha256.toLowerCase(),
                        })
                      }}
                      placeholder="Paste exact text to compare SHA-256…"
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
                      ? `EXACT SHA-256 MATCH — "${localHashCheck.label}" matches the signed digest.`
                      : `HASH MISMATCH — "${localHashCheck.label}" does NOT match (computed ${localHashCheck.computed.slice(0, 16)}…).`}
                  </div>
                )}
                <p className="text-[11px] leading-relaxed text-gray-400">
                  Content signing proves an authorized credential of this identity signed this exact SHA-256 hash. It
                  does not prove human vs. AI authorship or independently establish copyright.
                </p>
              </dd>
            </div>
          )}
          {pqSigs.length > 0 && (
            <div className="sm:col-span-2">
              <dt className="text-gray-400">Verified Post-Quantum Signatures (NIST FIPS 204)</dt>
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
        A valid Virvi Proof demonstrates cryptographic control of an enrolled signing key under the stated conditions.
        It does not by itself verify legal identity, guarantee trustworthiness, or prevent real-time social-engineering
        relay attacks if the signer approved a deceptive prompt.
      </p>
    </section>
  )
}
