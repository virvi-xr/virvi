'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { verifyProof, type VerificationResult } from '@virvixr/proof-verify'
import { useAuth } from '@/lib/auth'
import VerificationReport from '@/components/proof/VerificationReport'
import {
  evaluateTrustBook,
  fetchLiveChallenge,
  fetchPublicManifest,
  listMyIdentities,
  respondToLiveChallenge,
  type LiveChallengeData,
  type ManagedProofIdentity,
  type TrustBookAlert,
} from '@/lib/proof'

function extractChallengeCode(): string {
  if (typeof window === 'undefined') return ''
  const parts = window.location.pathname.replace(/^\/+|\/+$/g, '').split('/')
  if (parts[0] === 'proof' && parts[1] === 'challenge' && parts[2] && parts[2] !== '_') {
    try {
      return decodeURIComponent(parts[2])
    } catch {
      return parts[2]
    }
  }
  return ''
}

export default function LiveChallengeClient() {
  const { user, token, loading: authLoading } = useAuth()
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<LiveChallengeData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [ownsTarget, setOwnsTarget] = useState(false)
  const [ownedIdentity, setOwnedIdentity] = useState<ManagedProofIdentity | null>(null)
  const [pqPassphrase, setPqPassphrase] = useState('')
  const [antiRelayChecked, setAntiRelayChecked] = useState(false)
  const [signing, setSigning] = useState(false)
  const [copied, setCopied] = useState(false)

  // Client-side independent verification state once fulfilled
  const [verification, setVerification] = useState<VerificationResult | null>(null)
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [incidentCount, setIncidentCount] = useState(0)
  const [disputedBindingCount, setDisputedBindingCount] = useState(0)
  const [compromisedBindingCount, setCompromisedBindingCount] = useState(0)
  const [trustPinned, setTrustPinned] = useState(false)
  const [trustAlerts, setTrustAlerts] = useState<TrustBookAlert[]>([])

  const verifyFulfilledProof = useCallback(async (data: LiveChallengeData) => {
    if (!data.proof) return
    try {
      const manifest = await fetchPublicManifest(data.target.urn)
      const res = await verifyProof(data.proof, {
        manifest,
        requirePostQuantum: data.requirePostQuantum === true,
        expectedChallenge: data.nonce,
        expectedIdentity: data.target.urn,
        expectedOrigins:
          typeof window !== 'undefined'
            ? Array.from(new Set([manifest.issuer, window.location.origin]))
            : [manifest.issuer],
      })
      setVerification(res)
      setCheckedAt(new Date().toISOString())
      setIncidentCount(
        (manifest.continuityLog ?? []).filter((e) => e.eventType === 'incident_notice').length,
      )
      setDisputedBindingCount(
        (manifest.bindings ?? []).filter((b) => b.status === 'disputed').length,
      )
      setCompromisedBindingCount(
        (manifest.bindings ?? []).filter((b) => b.status === 'compromised').length,
      )
      const tb = evaluateTrustBook({
        urn: manifest.identity.urn,
        handle: manifest.identity.handle,
        genesisFingerprint: manifest.identity.genesisFingerprint,
        activeKeyFingerprints: manifest.credentials
          .filter((c) => c.status === 'active')
          .map((c) => c.keyFingerprint),
      })
      setTrustPinned(tb.pinned !== null)
      setTrustAlerts(tb.alerts)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify returned proof')
    }
  }, [])

  const load = useCallback(
    async (challengeCode: string, silent = false) => {
      if (!silent) setLoading(true)
      try {
        const data = await fetchLiveChallenge(challengeCode)
        setChallenge(data)
        setError(null)
        if (data.status === 'fulfilled' && data.proof) {
          await verifyFulfilledProof(data)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Challenge not found or expired')
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [verifyFulfilledProof],
  )

  useEffect(() => {
    const c = extractChallengeCode()
    setCode(c)
    if (!c) {
      setLoading(false)
      setError('Missing challenge code in URL.')
      return
    }
    void load(c)
  }, [load])

  // Auto-poll every 3s while pending so recipients see fulfillment automatically
  useEffect(() => {
    if (!code || !challenge || challenge.status !== 'pending') return
    const timer = setInterval(() => {
      void load(code, true)
    }, 3000)
    return () => clearInterval(timer)
  }, [code, challenge, load])

  // Check whether the signed-in user controls the target identity
  useEffect(() => {
    if (authLoading || !token || !user || user.trial || !challenge) {
      setOwnsTarget(false)
      setOwnedIdentity(null)
      return
    }
    listMyIdentities(token)
      .then((res) => {
        const match = res.identities.find((i) => i.urn === challenge.target.urn) ?? null
        setOwnedIdentity(match)
        setOwnsTarget(match !== null)
      })
      .catch(() => {
        setOwnsTarget(false)
        setOwnedIdentity(null)
      })
  }, [authLoading, token, user, challenge])

  const activePqCred =
    ownedIdentity?.credentials.filter((c) => c.status === 'active' && c.kind === 'pq_mldsa').slice(-1)[0] ?? null
  const willSignV2Hybrid = Boolean(
    activePqCred &&
      (challenge?.requirePostQuantum || ownedIdentity?.policy?.requirePostQuantumProofs || Boolean(activePqCred)),
  )
  const needsPqPassphrase = Boolean(
    willSignV2Hybrid && activePqCred && activePqCred.vaultKdf !== 'webauthn-prf-hkdf-sha384',
  )

  async function handleSignLiveProof() {
    if (!token || !code || !antiRelayChecked) return
    setSigning(true)
    setError(null)
    try {
      await respondToLiveChallenge(token, code, {
        identityId: ownedIdentity?.id ?? challenge?.target.id,
        ...(willSignV2Hybrid
          ? {
              version: 2,
              signatureType: 'hybrid',
              pqCredentialId: activePqCred?.id,
              pqPassphrase: pqPassphrase || undefined,
            }
          : {}),
      })
      setPqPassphrase('')
      await load(code, true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign live proof')
    } finally {
      setSigning(false)
    }
  }

  function copyChallengeUrl() {
    if (typeof window === 'undefined' || !navigator.clipboard) return
    navigator.clipboard.writeText(window.location.href).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }).catch(() => {})
  }

  function downloadProof() {
    if (!challenge?.proof) return
    const blob = new Blob([JSON.stringify(challenge.proof, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `virvi-live-proof-${challenge.target.handle}.virviproof.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-10 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-3xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/proof/" className="text-sm text-gray-400 hover:text-white">
            ← Virvi Proof
          </Link>
          {challenge && (
            <Link
              href={`/proof/${encodeURIComponent(challenge.target.handle)}/`}
              className="text-sm text-blue-400 hover:text-blue-300"
            >
              View @{challenge.target.handle} profile
            </Link>
          )}
        </div>

        {loading && (
          <div className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            Loading live identity challenge…
          </div>
        )}

        {!loading && error && (
          <div role="alert" className="mt-8 rounded-2xl border border-red-900 bg-red-950/40 p-6 text-sm text-red-200">
            {error}
          </div>
        )}

        {!loading && challenge && (
          <div className="mt-6 space-y-6">
            <header className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-400">
                  Live Challenge-Response Request
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {challenge.requirePostQuantum && (
                    <span className="rounded-full border border-purple-700 bg-purple-950 px-3 py-1 text-xs font-semibold text-purple-200">
                      Post-Quantum Required (v2)
                    </span>
                  )}
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      challenge.status === 'fulfilled'
                        ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                        : challenge.status === 'expired'
                          ? 'bg-red-950 text-red-300 border border-red-800'
                          : 'bg-blue-950 text-blue-300 border border-blue-800'
                    }`}
                  >
                    {challenge.status === 'fulfilled'
                      ? 'Fulfilled'
                      : challenge.status === 'expired'
                        ? 'Expired'
                        : 'Awaiting Signer'}
                  </span>
                </div>
              </div>

              <h1 className="mt-3 text-2xl font-bold text-white">
                Confirm live control of {challenge.target.displayName}{' '}
                <span className="font-normal text-gray-400">@{challenge.target.handle}</span>
              </h1>

              <dl className="mt-5 grid gap-3 rounded-xl border border-gray-800 bg-gray-950/80 p-4 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-gray-400">Target Persistent Identity</dt>
                  <dd className="mt-0.5 font-mono text-white break-all">{challenge.target.urn}</dd>
                </div>
                <div>
                  <dt className="text-gray-400">Genesis Fingerprint (SHA-384)</dt>
                  <dd className="mt-0.5 font-mono text-blue-300">{challenge.target.shortGenesisFingerprint}</dd>
                </div>
                <div>
                  <dt className="text-gray-400">Purpose</dt>
                  <dd className="mt-0.5 font-mono text-white">{challenge.purpose}</dd>
                </div>
                <div>
                  <dt className="text-gray-400">Expires At</dt>
                  <dd className="mt-0.5 text-white">{new Date(challenge.expiresAt).toLocaleString()}</dd>
                </div>
                {challenge.context?.recipient && (
                  <div>
                    <dt className="text-gray-400">Recipient</dt>
                    <dd className="mt-0.5 font-semibold text-white">{challenge.context.recipient}</dd>
                  </div>
                )}
                {challenge.context?.platform && (
                  <div>
                    <dt className="text-gray-400">Platform</dt>
                    <dd className="mt-0.5 font-semibold text-white">{challenge.context.platform}</dd>
                  </div>
                )}
                {challenge.context?.description && (
                  <div className="sm:col-span-2">
                    <dt className="text-gray-400">Conversation Context</dt>
                    <dd className="mt-0.5 text-white">{challenge.context.description}</dd>
                  </div>
                )}
              </dl>
            </header>

            {/* Signer Anti-Relay Confirmation Flow */}
            {challenge.status === 'pending' && ownsTarget && (
              <section className="rounded-2xl border-2 border-amber-600/80 bg-amber-950/30 p-6">
                <h2 className="text-lg font-bold text-amber-200">
                  Stop &amp; Check Before Signing (Anti-Relay Protection)
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-amber-100">
                  If you are <strong>NOT</strong> actively communicating right now with{' '}
                  <strong>{challenge.context?.recipient || 'this recipient'}</strong>
                  {challenge.context?.platform ? (
                    <>
                      {' '}
                      on <strong>{challenge.context.platform}</strong>
                    </>
                  ) : null}
                  {challenge.context?.description ? (
                    <>
                      {' '}
                      about <strong>&ldquo;{challenge.context.description}&rdquo;</strong>
                    </>
                  ) : null}
                  , <strong>STOP — do not sign</strong>. An attacker may be relaying this live challenge in real time.
                </p>
                <p className="mt-2 text-xs text-amber-200/80">
                  Challenge-response prevents reuse of past proofs, but cannot prevent real-time relay attacks or
                  coercion if you approve a deceptive request.
                </p>

                <label className="mt-4 flex items-start gap-2.5 text-xs text-white">
                  <input
                    type="checkbox"
                    checked={antiRelayChecked}
                    onChange={(e) => setAntiRelayChecked(e.target.checked)}
                    className="mt-0.5 rounded border-amber-500"
                  />
                  <span>
                    I confirm that I am actively communicating with this recipient right now and want to sign this
                    single-use live proof for <strong>@{challenge.target.handle}</strong>.
                  </span>
                </label>

                {willSignV2Hybrid && activePqCred && (
                  <div className="mt-4 rounded-xl border border-purple-800/80 bg-purple-950/40 p-3 text-xs text-purple-100">
                    <p className="font-semibold">
                      Hybrid Post-Quantum Signing Active (WebAuthn + {activePqCred.algorithm})
                    </p>
                    <p className="mt-1 text-[11px] text-purple-200/80">
                      {needsPqPassphrase
                        ? `Enter your passphrase to unwrap "${activePqCred.label}" locally in your browser.`
                        : `Your passkey PRF will unwrap "${activePqCred.label}" automatically during the single biometric/security-key tap.`}
                    </p>
                    {needsPqPassphrase && (
                      <input
                        type="password"
                        aria-label="Post-quantum vault passphrase"
                        value={pqPassphrase}
                        onChange={(e) => setPqPassphrase(e.target.value)}
                        placeholder="Post-quantum vault passphrase"
                        className="mt-2 w-full rounded-lg border border-purple-700 bg-gray-950 px-3 py-1.5 text-xs text-white"
                      />
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={!antiRelayChecked || signing}
                  onClick={handleSignLiveProof}
                  className="mt-4 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {signing
                    ? 'Follow authenticator prompt…'
                    : willSignV2Hybrid
                      ? 'Sign Hybrid Post-Quantum Live Proof (v2)'
                      : 'Sign Live Proof with Passkey / Security Key'}
                </button>
              </section>
            )}

            {/* Recipient Waiting Panel or Sign-in Prompt */}
            {challenge.status === 'pending' && !ownsTarget && (
              <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
                <h2 className="text-base font-semibold text-white">
                  Waiting for @{challenge.target.handle} to sign…
                </h2>
                <p className="mt-2 text-sm text-gray-400">
                  Send this challenge URL to the person claiming to be <strong>@{challenge.target.handle}</strong>. This
                  page automatically updates and independently verifies their WebAuthn signature in your browser the
                  moment they sign.
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={copyChallengeUrl}
                    className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-gray-950 hover:bg-gray-200"
                  >
                    {copied ? 'Copied Challenge URL' : 'Copy Challenge URL'}
                  </button>
                  {!user && (
                    <Link
                      href={`/signin/?next=${encodeURIComponent(`/proof/challenge/${code}/`)}`}
                      className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700"
                    >
                      Are you @{challenge.target.handle}? Sign in to respond
                    </Link>
                  )}
                </div>
              </section>
            )}

            {/* Fulfilled Independent Client-Side Verification */}
            {challenge.status === 'fulfilled' && verification && (
              <>
                <VerificationReport
                  result={verification}
                  registryFreshness="live"
                  checkedAt={checkedAt}
                  challengeMatch={challenge.proof?.challenge === challenge.nonce ? 'matched' : 'mismatch'}
                  recipientMatch={challenge.context?.recipient ? 'matched' : 'not_checked'}
                  incidentCount={incidentCount}
                  disputedBindingCount={disputedBindingCount}
                  compromisedBindingCount={compromisedBindingCount}
                  trustBookPinned={trustPinned}
                  trustBookAlerts={trustAlerts}
                />
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={downloadProof}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700"
                  >
                    Download Signed .virviproof.json
                  </button>
                  {challenge.verifyUrl && (
                    <Link
                      href={`/proof/v/${encodeURIComponent(challenge.proofShortCode || '')}/`}
                      className="rounded-lg border border-blue-700 bg-blue-950/60 px-4 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-900/60"
                    >
                      Open Permanent Verification Link
                    </Link>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
