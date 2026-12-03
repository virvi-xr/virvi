'use client'

import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import {
  decodeProofFragment,
  verifyProof,
  type PublicKeyManifestV1,
  type VerificationResult,
} from '@virvixr/proof-verify'
import {
  fetchProofArtifactByShortCode,
  fetchPublicManifest,
  loadPinnedIdentities,
} from '@/lib/proof'

export default function ProofVerifyPage() {
  const [proofText, setProofText] = useState('')
  const [manifestText, setManifestText] = useState('')
  const [useOfflineManifest, setUseOfflineManifest] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [result, setResult] = useState<VerificationResult | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pinWarning, setPinWarning] = useState<string | null>(null)
  const [sourceNote, setSourceNote] = useState<string | null>(null)

  const runVerification = useCallback(
    async (rawProof: string, offlineMode: boolean, rawManifest: string) => {
      const trimmed = rawProof.trim()
      if (!trimmed) {
        setResult(null)
        setLoadError('Paste or upload a Virvi Proof JSON artifact first.')
        return
      }
      setVerifying(true)
      setLoadError(null)
      setPinWarning(null)
      try {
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
        } else if (parsedId) {
          try {
            manifest = await fetchPublicManifest(parsedId)
          } catch (err) {
            setResult(null)
            setLoadError(
              err instanceof Error
                ? `Could not fetch identity public key manifest: ${err.message}`
                : 'Could not fetch identity public key manifest',
            )
            setVerifying(false)
            return
          }
        }

        const verified = await verifyProof(trimmed, {
          manifest,
          expectedOrigins:
            typeof window !== 'undefined' && manifest?.issuer
              ? Array.from(new Set([manifest.issuer, window.location.origin]))
              : undefined,
        })
        setResult(verified)

        if (verified.proof && manifest) {
          const pinned = loadPinnedIdentities().find((p) => p.urn === verified.proof!.identity)
          if (pinned && pinned.genesisFingerprint !== manifest.identity.genesisFingerprint) {
            setPinWarning(
              'Warning: The Genesis Fingerprint of this identity does not match the fingerprint you previously pinned in this browser!',
            )
          }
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
        void runVerification(pretty, false, '')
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
          return runVerification(pretty, false, '')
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
    void runVerification(proofText, useOfflineManifest, manifestText)
  }

  const badgeStyles =
    result?.overallStatus === 'valid'
      ? 'border-emerald-700 bg-emerald-950/60 text-emerald-200'
      : result?.overallStatus === 'valid_expired' || result?.overallStatus === 'valid_not_yet_valid'
        ? 'border-amber-700 bg-amber-950/60 text-amber-200'
        : 'border-red-800 bg-red-950/60 text-red-200'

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
            Verification runs mathematically in your browser using Web Crypto (RFC 8785 canonical JSON + SHA-384 +
            WebAuthn signature verification). Supply a downloaded Public Key Manifest JSON to verify 100% offline with
            zero network requests.
          </p>
        </header>

        {sourceNote && (
          <div className="mt-4 rounded-xl border border-blue-900/70 bg-blue-950/40 px-4 py-3 text-xs text-blue-200">
            {sourceNote}
          </div>
        )}

        {pinWarning && (
          <div role="alert" className="mt-4 rounded-xl border border-red-500 bg-red-950/70 p-4 text-sm text-red-100">
            <strong>{pinWarning}</strong>
          </div>
        )}

        {loadError && (
          <div role="alert" className="mt-4 rounded-xl border border-red-800 bg-red-950/60 p-4 text-sm text-red-200">
            {loadError}
          </div>
        )}

        {result && (
          <section className={`mt-6 rounded-2xl border p-6 ${badgeStyles}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-bold">{result.headline}</h2>
              <span className="rounded-full bg-black/30 px-3 py-1 font-mono text-xs">
                {result.cryptographicallyValid ? 'CRYPTOGRAPHICALLY AUTHENTIC' : result.errorCode || 'INVALID'}
              </span>
            </div>

            {result.errorMessage && (
              <p className="mt-2 text-sm opacity-90">{result.errorMessage}</p>
            )}

            {result.warnings.length > 0 && (
              <ul className="mt-3 list-disc space-y-1 pl-5 text-xs opacity-90">
                {result.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}

            {result.proof && (
              <dl className="mt-5 grid gap-3 rounded-xl bg-black/30 p-4 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-gray-400">Persistent Identity</dt>
                  <dd className="mt-0.5 font-mono text-white break-all">
                    <Link
                      href={`/proof/${encodeURIComponent(result.proof.identity)}/`}
                      className="underline hover:text-blue-300"
                    >
                      {result.proof.identity}
                    </Link>
                    {result.proof.handle ? ` (@${result.proof.handle})` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-gray-400">Proof Mode &amp; Purpose</dt>
                  <dd className="mt-0.5 text-white">
                    {result.proof.mode === 'live' ? 'Live Challenge Proof' : 'Quick Proof'} ·{' '}
                    <code className="text-blue-300">{result.proof.purpose}</code>
                  </dd>
                </div>
                <div>
                  <dt className="text-gray-400">Issued / Expires</dt>
                  <dd className="mt-0.5 text-white">
                    {new Date(result.proof.issuedAt * 1000).toLocaleString()} →{' '}
                    {new Date(result.proof.expiresAt * 1000).toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt className="text-gray-400">Signing Credential</dt>
                  <dd className="mt-0.5 font-mono text-white">
                    {result.details?.credentialLabel ? `${result.details.credentialLabel} · ` : ''}
                    {result.details?.algorithm ?? 'WebAuthn'} ·{' '}
                    {result.details?.storageClass === 'device_bound'
                      ? 'Device-Bound'
                      : result.details?.storageClass === 'synced'
                        ? 'Synced Passkey'
                        : 'Unknown'}
                  </dd>
                </div>
                {result.proof.context?.recipient && (
                  <div>
                    <dt className="text-gray-400">Recipient</dt>
                    <dd className="mt-0.5 text-white">{result.proof.context.recipient}</dd>
                  </div>
                )}
                {result.proof.context?.platform && (
                  <div>
                    <dt className="text-gray-400">Platform</dt>
                    <dd className="mt-0.5 text-white">{result.proof.context.platform}</dd>
                  </div>
                )}
                {result.proof.context?.description && (
                  <div className="sm:col-span-2">
                    <dt className="text-gray-400">Bound Context Description</dt>
                    <dd className="mt-0.5 text-white">{result.proof.context.description}</dd>
                  </div>
                )}
              </dl>
            )}
          </section>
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
              placeholder='Paste Virvi Proof v1 JSON here ({"version":1,"mode":"quick",...})'
              className="mt-2 w-full rounded-xl border border-gray-700 bg-gray-950 p-3 font-mono text-xs text-white placeholder-gray-500"
            />
          </div>

          <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4">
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
