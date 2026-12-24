'use client'

import { useEffect, useState } from 'react'
import { verifyProof, type VerificationResult } from '@virvixr/proof-verify'
import DuressRecipientBanner from '@/components/proof/DuressRecipientBanner'
import Phase2VerificationCard from '@/components/proof/Phase2VerificationCard'
import VerificationReport from '@/components/proof/VerificationReport'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import {
  detectPhase2ArtifactKind,
  verifyPhase2ArtifactInBrowser,
  type Phase2BrowserVerificationOutcome,
} from '@/lib/proof-phase2'
import {
  evaluateTrustBook,
  fetchProofArtifactByShortCode,
  fetchPublicManifest,
  type DuressRecipientAlertDto,
  type TrustBookAlert,
} from '@/lib/proof'

function extractShortCode(): string {
  if (typeof window === 'undefined') return ''
  const parts = window.location.pathname.replace(/^\/+|\/+$/g, '').split('/')
  if (parts[0] === 'proof' && parts[1] === 'v' && parts[2] && parts[2] !== '_') {
    try {
      return decodeURIComponent(parts[2])
    } catch {
      return parts[2]
    }
  }
  return ''
}

export default function ShortProofVerifyClient() {
  const { t } = useI18n()
  const { token, loading: authLoading } = useAuth()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<VerificationResult | null>(null)
  const [phase2Outcome, setPhase2Outcome] = useState<Phase2BrowserVerificationOutcome | null>(null)
  const [duressAlert, setDuressAlert] = useState<DuressRecipientAlertDto | null>(null)
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [incidentCount, setIncidentCount] = useState(0)
  const [disputedBindingCount, setDisputedBindingCount] = useState(0)
  const [compromisedBindingCount, setCompromisedBindingCount] = useState(0)
  const [trustPinned, setTrustPinned] = useState(false)
  const [trustAlerts, setTrustAlerts] = useState<TrustBookAlert[]>([])

  useEffect(() => {
    if (authLoading) return
    const code = extractShortCode()
    if (!code) {
      setLoading(false)
      setError(t('proof.short.missingCode'))
      return
    }
    let cancelled = false
    fetchProofArtifactByShortCode(code, token)
      .then(async (artifact) => {
        const rawJson = JSON.stringify(artifact.proof)
        if (detectPhase2ArtifactKind(rawJson)) {
          const outcome = await verifyPhase2ArtifactInBrowser(rawJson)
          if (cancelled) return
          setPhase2Outcome(outcome)
          setResult(null)
          return
        }
        const manifest = await fetchPublicManifest(artifact.proof.identity)
        const verified = await verifyProof(artifact.proof, {
          manifest,
          expectedOrigins:
            typeof window !== 'undefined'
              ? Array.from(new Set([manifest.issuer, window.location.origin]))
              : [manifest.issuer],
        })
        if (cancelled) return
        setResult(verified)
        setDuressAlert(artifact.duressAlert ?? null)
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
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : t('proof.short.loadError'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [t, token, authLoading])

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-10 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <a href="/proof/verify/" className="text-sm text-gray-400 hover:text-white">
            {t('proof.nav.fullVerifier')}
          </a>
          <a href="/proof/" className="text-sm text-blue-400 hover:text-blue-300">
            {t('proof.nav.proofHome')}
          </a>
        </div>

        <p className="mt-6 text-xs text-gray-400">
          {t('proof.short.note')}
        </p>

        {loading && (
          <div className="mt-6 rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            {t('proof.short.loading')}
          </div>
        )}

        {!loading && error && (
          <div role="alert" className="mt-6 rounded-2xl border border-red-900 bg-red-950/40 p-6 text-sm text-red-200">
            {error}
          </div>
        )}

        {!loading && phase2Outcome && (
          <div className="mt-6">
            <Phase2VerificationCard outcome={phase2Outcome} />
          </div>
        )}

        {!loading && result && (
          <div className="mt-6 space-y-4">
            {duressAlert && <DuressRecipientBanner alert={duressAlert} />}
            <VerificationReport
              result={result}
              registryFreshness="live"
              checkedAt={checkedAt}
              incidentCount={incidentCount}
              disputedBindingCount={disputedBindingCount}
              compromisedBindingCount={compromisedBindingCount}
              trustBookPinned={trustPinned}
              trustBookAlerts={trustAlerts}
            />
          </div>
        )}
      </div>
    </main>
  )
}
