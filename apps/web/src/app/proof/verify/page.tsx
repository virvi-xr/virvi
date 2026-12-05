'use client'

import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import {
  decodeProofFragment,
  verifyProof,
  type PublicKeyManifestV1,
  type VerificationResult,
} from '@virvixr/proof-verify'
import VerificationReport from '@/components/proof/VerificationReport'
import Phase2VerificationCard from '@/components/proof/Phase2VerificationCard'
import {
  detectPhase2ArtifactKind,
  verifyPhase2ArtifactInBrowser,
  type Phase2BrowserVerificationOutcome,
} from '@/lib/proof-phase2'
import {
  evaluateTrustBook,
  fetchProofArtifactByShortCode,
  fetchPublicManifest,
  type TrustBookAlert,
} from '@/lib/proof'

export default function ProofVerifyPage() {
  const [proofText, setProofText] = useState('')
  const [manifestText, setManifestText] = useState('')
  const [useOfflineManifest, setUseOfflineManifest] = useState(false)
  const [requirePostQuantum, setRequirePostQuantum] = useState(false)
  const [expectedChallenge, setExpectedChallenge] = useState('')
  const [expectedRecipient, setExpectedRecipient] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [result, setResult] = useState<VerificationResult | null>(null)
  const [phase2Outcome, setPhase2Outcome] = useState<Phase2BrowserVerificationOutcome | null>(null)
  const [registryFreshness, setRegistryFreshness] = useState<'live' | 'offline_manifest' | 'unrecognized_identity'>('live')
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [incidentCount, setIncidentCount] = useState(0)
  const [disputedBindingCount, setDisputedBindingCount] = useState(0)
  const [compromisedBindingCount, setCompromisedBindingCount] = useState(0)
  const [recipientMatch, setRecipientMatch] = useState<'matched' | 'mismatch' | 'not_checked'>('not_checked')
  const [challengeMatch, setChallengeMatch] = useState<'matched' | 'mismatch' | 'not_checked'>('not_checked')
  const [trustPinned, setTrustPinned] = useState(false)
  const [trustAlerts, setTrustAlerts] = useState<TrustBookAlert[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [sourceNote, setSourceNote] = useState<string | null>(null)

  const runVerification = useCallback(
    async (
      rawProof: string,
      offlineMode: boolean,
      rawManifest: string,
      expChallenge: string,
      expRecipient: string,
      requirePq = false,
    ) => {
      const trimmed = rawProof.trim()
      if (!trimmed) {
        setResult(null)
        setPhase2Outcome(null)
        setLoadError('Paste or upload a Virvi Proof JSON artifact first.')
        return
      }
      setVerifying(true)
      setLoadError(null)
      setTrustAlerts([])
      setTrustPinned(false)
      setPhase2Outcome(null)
      try {
        const phase2Kind = detectPhase2ArtifactKind(trimmed)
        if (phase2Kind) {
          let offlineManifest: PublicKeyManifestV1 | undefined
          if (offlineMode) {
            if (!rawManifest.trim()) {
              setResult(null)
              setLoadError('Offline mode requires a downloaded Public Key Manifest JSON file.')
              setVerifying(false)
              return
            }
            try {
              offlineManifest = JSON.parse(rawManifest) as PublicKeyManifestV1
            } catch {
              setResult(null)
              setLoadError('The supplied Public Key Manifest is not valid JSON.')
              setVerifying(false)
              return
            }
          }
          const outcome = await verifyPhase2ArtifactInBrowser(trimmed, { offlineManifest })
          setResult(null)
          setPhase2Outcome(outcome)
          setVerifying(false)
          return
        }

        let parsedId: string | null = null
        try {
          const obj = JSON.parse(trimmed) as { identity?: unknown }
          if (typeof obj.identity === 'string') parsedId = obj.identity
        } catch {
          // Let verifyProof report INVALID_JSON cleanly
        }

        let manifest: PublicKeyManifestV1 | undefined
        if (offlineMode) {
          if (!rawManifest.trim()) {
            setResult(null)
            setLoadError('Offline mode requires a downloaded Public Key Manifest JSON file.')
            setVerifying(false)
            return
          }
          try {
            manifest = JSON.parse(rawManifest) as PublicKeyManifestV1
          } catch {
            setResult(null)
            setLoadError('The supplied Public Key Manifest is not valid JSON.')
            setVerifying(false)
            return
          }
          setRegistryFreshness('offline_manifest')
        } else if (parsedId) {
          try {
            manifest = await fetchPublicManifest(parsedId)
            setRegistryFreshness('live')
          } catch {
            setRegistryFreshness('unrecognized_identity')
            manifest = undefined
          }
        }

        const verified = await verifyProof(trimmed, {
          manifest,
          requirePostQuantum: requirePq,
          expectedChallenge: expChallenge.trim() || undefined,
          expectedOrigins:
            typeof window !== 'undefined' && manifest?.issuer
              ? Array.from(new Set([manifest.issuer, window.location.origin]))
              : undefined,
        })
        setResult(verified)
        setCheckedAt(new Date().toISOString())
        setIncidentCount(
          (manifest?.continuityLog ?? []).filter((e) => e.eventType === 'incident_notice').length,
        )
        setDisputedBindingCount(
          (manifest?.bindings ?? []).filter((b) => b.status === 'disputed').length,
        )
        setCompromisedBindingCount(
          (manifest?.bindings ?? []).filter((b) => b.status === 'compromised').length,
        )

        const cleanExpChal = expChallenge.trim()
        setChallengeMatch(
          !cleanExpChal
            ? 'not_checked'
            : verified.proof?.challenge === cleanExpChal
              ? 'matched'
              : 'mismatch',
        )
        const cleanExpRec = expRecipient.trim()
        const actualRec = verified.proof?.context?.recipient?.trim()
        setRecipientMatch(
          !cleanExpRec
            ? 'not_checked'
            : actualRec && actualRec.toLowerCase() === cleanExpRec.toLowerCase()
              ? 'matched'
              : 'mismatch',
        )

        if (verified.proof && manifest) {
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
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Verification failed unexpectedly')
      } finally {
        setVerifying(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (typeof window === 'undefined') return

    // 1. Self-contained `#proof=...` URL fragment (never sent to any server)
    if (window.location.hash.startsWith('#proof=')) {
      try {
        const decoded = decodeProofFragment(window.location.hash)
        const pretty = JSON.stringify(JSON.parse(decoded), null, 2)
        setProofText(pretty)
        setSourceNote('Loaded from self-contained #proof= URL fragment (never sent to Virvi servers).')
        void runVerification(pretty, false, '', '', '')
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Could not decode #proof= URL fragment')
      }
      return
    }

    // 2. Opt-in high-entropy `?code=...` short-link reference
    const code = new URLSearchParams(window.location.search).get('code')
    if (code) {
      setVerifying(true)
      fetchProofArtifactByShortCode(code)
        .then((data) => {
          const pretty = JSON.stringify(data.proof, null, 2)
          setProofText(pretty)
          setSourceNote(
            'Loaded full signed JSON artifact from short reference link. Cryptographic verification ran locally in your browser.',
          )
          return runVerification(pretty, false, '', '', '')
        })
        .catch((err) => {
          setLoadError(err instanceof Error ? err.message : 'Short verification link not found or expired')
          setVerifying(false)
        })
    }
  }, [runVerification])

  function handleProofFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then((text) => {
      setProofText(text)
      setSourceNote(`Loaded from local file: ${file.name}`)
    }).catch(() => setLoadError('Could not read proof file'))
  }

  function handleManifestFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then((text) => {
      setManifestText(text)
      setUseOfflineManifest(true)
    }).catch(() => setLoadError('Could not read manifest file'))
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    void runVerification(
      proofText,
      useOfflineManifest,
      manifestText,
      expectedChallenge,
      expectedRecipient,
      requirePostQuantum,
    )
  }

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-10 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/proof/" className="text-sm text-gray-400 hover:text-white">
            ← Virvi Proof
          </Link>
          <Link href="/proof/manage/" className="text-sm font-medium text-blue-400 hover:text-blue-300">
            Manage your identity
          </Link>
        </div>

        <header className="mt-6">
          <p className="text-xs font-semibold uppercase tracking-widest text-blue-400">
            Client-Side Web Crypto Verifier · @virvixr/proof-verify
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-white">Verify a Virvi Proof</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-400">
            Verification runs mathematically in your browser using Web Crypto + NIST FIPS 204 ML-DSA (RFC 8785 canonical
            JSON, SHA-384, WebAuthn assertions, and v2 post-quantum hybrid signatures). Supply a downloaded Public Key
            Manifest JSON to verify 100% offline with zero network requests.
          </p>
        </header>

        {sourceNote && (
          <div className="mt-4 rounded-xl border border-blue-900/70 bg-blue-950/40 px-4 py-3 text-xs text-blue-200">
            {sourceNote}
          </div>
        )}

        {loadError && (
          <div role="alert" className="mt-4 rounded-xl border border-red-800 bg-red-950/60 p-4 text-sm text-red-200">
            {loadError}
          </div>
        )}

        {phase2Outcome && (
          <div className="mt-6">
            <Phase2VerificationCard outcome={phase2Outcome} />
          </div>
        )}

        {result && (
          <div className="mt-6">
            <VerificationReport
              result={result}
              registryFreshness={registryFreshness}
              checkedAt={checkedAt}
              recipientMatch={recipientMatch}
              challengeMatch={challengeMatch}
              incidentCount={incidentCount}
              disputedBindingCount={disputedBindingCount}
              compromisedBindingCount={compromisedBindingCount}
              trustBookPinned={trustPinned}
              trustBookAlerts={trustAlerts}
            />
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-8 space-y-5 rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="proof-json-input" className="text-sm font-semibold text-white">
                Virvi Proof Artifact JSON (.virviproof.json)
              </label>
              <label className="cursor-pointer rounded-lg border border-gray-700 bg-gray-800 px-3 py-1 text-xs text-gray-200 hover:bg-gray-700">
                Upload .virviproof.json
                <input
                  type="file"
                  accept=".json,.virviproof.json,application/json"
                  onChange={handleProofFile}
                  className="hidden"
                />
              </label>
            </div>
            <textarea
              id="proof-json-input"
              rows={8}
              value={proofText}
              onChange={(e) => setProofText(e.target.value)}
              placeholder='Paste a Virvi Proof v1/v2 JSON, AI agent delegated statement, peer attestation, or org statement JSON here'
              className="mt-2 w-full rounded-xl border border-gray-700 bg-gray-950 p-3 font-mono text-xs text-white placeholder-gray-500"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="expected-challenge-input" className="block text-xs font-medium text-gray-300">
                Optional Expected Challenge Nonce
              </label>
              <input
                id="expected-challenge-input"
                type="text"
                value={expectedChallenge}
                onChange={(e) => setExpectedChallenge(e.target.value)}
                placeholder="Verify proof answers a specific challenge nonce"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-white placeholder-gray-500"
              />
            </div>
            <div>
              <label htmlFor="expected-recipient-input" className="block text-xs font-medium text-gray-300">
                Optional Expected Recipient
              </label>
              <input
                id="expected-recipient-input"
                type="text"
                value={expectedRecipient}
                onChange={(e) => setExpectedRecipient(e.target.value)}
                placeholder="e.g. @alice (flags recipient mismatch)"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
              />
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-950/60 p-4">
            <label className="flex items-center gap-2 text-xs font-medium text-purple-200">
              <input
                type="checkbox"
                checked={requirePostQuantum}
                onChange={(e) => setRequirePostQuantum(e.target.checked)}
                className="rounded border-purple-600"
              />
              Require Post-Quantum (Virvi Proof v2 ML-DSA — rejects classical-only v1 proofs)
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-gray-200">
              <input
                type="checkbox"
                checked={useOfflineManifest}
                onChange={(e) => setUseOfflineManifest(e.target.checked)}
                className="rounded border-gray-600"
              />
              Verify 100% offline using a local Public Key Manifest JSON (zero network requests)
            </label>

            {useOfflineManifest && (
              <div className="mt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="manifest-json-input" className="text-xs text-gray-300">
                    Public Key Manifest JSON
                  </label>
                  <label className="cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] text-gray-200 hover:bg-gray-700">
                    Upload manifest.json
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={handleManifestFile}
                      className="hidden"
                    />
                  </label>
                </div>
                <textarea
                  id="manifest-json-input"
                  rows={5}
                  value={manifestText}
                  onChange={(e) => setManifestText(e.target.value)}
                  placeholder='Paste downloaded virvi-proof-<handle>.manifest.json here'
                  className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 p-2.5 font-mono text-xs text-white placeholder-gray-500"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={verifying}
            className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {verifying ? 'Verifying cryptographic signature…' : 'Verify Proof'}
          </button>
        </form>
      </div>
    </main>
  )
}
