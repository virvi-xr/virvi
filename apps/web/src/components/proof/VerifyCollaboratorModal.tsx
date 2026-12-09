'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  createLiveChallenge,
  fetchLiveChallenge,
  verifyProofWithServer,
  type LiveChallengeData,
  type ServerAssistedVerifyResponse,
} from '@/lib/proof'
import {
  normalizeProofTargetInput,
  type HostVerificationSummary,
} from '@/lib/proof-host-check'
import { useI18n } from '@/lib/i18n/context'
import { useDialog } from '@/lib/use-dialog'
import VerificationReport from './VerificationReport'

export interface VerifyCollaboratorModalProps {
  open: boolean
  onClose: () => void
  /** Context label shown in the modal & bound into the challenge recipient (e.g. "Event Live Stage" or "Space Roles"). */
  contextLabel: string
  /** Optional platform hint bound into the challenge (e.g. "decentraland", "virvi-events", "virvi-spaces"). */
  platform?: string
  /** Optional default description bound into the signed challenge. */
  defaultDescription?: string
  /** Called when a collaborator's live proof is received and cryptographically verified. */
  onVerified?: (summary: HostVerificationSummary) => void
}

/**
 * 1-tap "Verify Host / VIP / Collaborator" Live Challenge modal (LIV-273).
 * Creates a fresh single-use Virvi Proof Live Challenge, polls until signed, and verifies
 * the returned proof (classical v1 or post-quantum v2) against live revocation status.
 */
export function VerifyCollaboratorModal({
  open,
  onClose,
  contextLabel,
  platform = 'virvi',
  defaultDescription,
  onVerified,
}: VerifyCollaboratorModalProps) {
  const { t } = useI18n()
  const resolvedDefaultDesc = defaultDescription ?? t('identity.vcDefaultDesc')
  const dialogRef = useDialog(open, onClose)
  const [targetInput, setTargetInput] = useState('')
  const [note, setNote] = useState(resolvedDefaultDesc)
  const [requirePq, setRequirePq] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [challenge, setChallenge] = useState<LiveChallengeData | null>(null)
  const [verified, setVerified] = useState<ServerAssistedVerifyResponse | null>(null)
  const [copied, setCopied] = useState(false)
  const verifiedNotifiedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!open) {
      setError(null)
      setCopied(false)
    }
  }, [open])

  // Poll pending live challenge every 2.5s until fulfilled or expired
  useEffect(() => {
    if (!open || !challenge || challenge.status !== 'pending') return
    let active = true
    const timer = setInterval(async () => {
      try {
        const latest = await fetchLiveChallenge(challenge.challengeCode)
        if (!active) return
        setChallenge(latest)
        if (latest.status === 'fulfilled' && latest.proof) {
          const check = await verifyProofWithServer({
            proof: latest.proof,
            expectedChallenge: latest.nonce,
            expectedIdentity: latest.target.urn,
            expectedRecipient: contextLabel,
            requirePostQuantum: latest.requirePostQuantum,
          })
          if (!active) return
          setVerified(check)
          if (
            check.verification.overallStatus === 'valid' &&
            verifiedNotifiedRef.current !== latest.challengeCode
          ) {
            verifiedNotifiedRef.current = latest.challengeCode
            onVerified?.({
              handle: latest.target.handle,
              urn: latest.target.urn,
              displayName: latest.target.displayName,
              overallStatus: check.verification.overallStatus,
              securityLevel: check.verification.securityLevel,
              verifiedAt: check.checkedAt,
            })
          }
        }
      } catch {
        // Keep polling on transient network hiccups
      }
    }, 2500)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [open, challenge, contextLabel, onVerified])

  if (!open) return null

  const handleStart = async (e: FormEvent) => {
    e.preventDefault()
    const target = normalizeProofTargetInput(targetInput)
    if (!target) {
      setError(t('identity.vcErrTarget'))
      return
    }
    setSubmitting(true)
    setError(null)
    setVerified(null)
    verifiedNotifiedRef.current = null
    try {
      const created = await createLiveChallenge({
        target,
        purpose: 'host-verification',
        platform,
        recipient: contextLabel,
        description: note.trim() || resolvedDefaultDesc,
        ttlSeconds: 300,
        requirePostQuantum: requirePq,
      })
      setChallenge(created)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.vcErrStart'))
    } finally {
      setSubmitting(false)
    }
  }

  const reset = () => {
    setChallenge(null)
    setVerified(null)
    setError(null)
    setCopied(false)
    verifiedNotifiedRef.current = null
  }

  const copyLink = async () => {
    if (!challenge?.challengeUrl) return
    try {
      await navigator.clipboard.writeText(challenge.challengeUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(t('identity.vcErrCopy'))
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="verify-collab-title"
        className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-gray-700 bg-gray-950 p-6 text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t('identity.vcCloseAria')}
          className="absolute right-4 top-4 rounded px-2 py-1 text-gray-400 hover:bg-gray-800 hover:text-white"
        >
          ✕
        </button>

        <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
          {t('identity.vcEyebrow')}
        </p>
        <h2 id="verify-collab-title" className="mt-1 text-xl font-bold">
          {t('identity.vcTitle')}
        </h2>
        <p className="mt-1 text-xs text-gray-400">
          {t('identity.vcSubtitle')}{' '}
          <span className="text-gray-200">{contextLabel}</span>.
        </p>

        {error && (
          <div role="alert" className="mt-4 rounded-lg border border-red-800 bg-red-950/60 px-3 py-2 text-xs text-red-200">
            {error}
          </div>
        )}

        {!challenge ? (
          <form onSubmit={handleStart} className="mt-5 space-y-4">
            <div>
              <label htmlFor="vc-target" className="block text-xs font-medium text-gray-300">
                {t('identity.vcTargetLabel')}
              </label>
              <input
                id="vc-target"
                data-autofocus
                type="text"
                required
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                placeholder={t('identity.vcTargetPlaceholder')}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label htmlFor="vc-note" className="block text-xs font-medium text-gray-300">
                {t('identity.vcNoteLabel')}
              </label>
              <input
                id="vc-note"
                type="text"
                maxLength={240}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white outline-none focus:border-blue-500"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={requirePq}
                onChange={(e) => setRequirePq(e.target.checked)}
                className="rounded border-gray-600"
              />
              {t('identity.vcRequirePq')}
            </label>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-gray-700 px-4 py-2 text-xs font-medium text-gray-300 hover:bg-gray-800"
              >
                {t('identity.vcCancel')}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {submitting ? t('identity.vcCreating') : t('identity.vcStart')}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-gray-800 bg-gray-900 p-4 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-white">
                    {challenge.target.displayName} (@{challenge.target.handle})
                  </span>
                  <div className="font-mono text-[11px] text-gray-400">
                    {t('identity.vcGenesis', { fp: challenge.target.shortGenesisFingerprint })}
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                    challenge.status === 'fulfilled'
                      ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                      : challenge.status === 'expired'
                        ? 'bg-red-950 text-red-300 border border-red-800'
                        : 'bg-blue-950 text-blue-200 border border-blue-700'
                  }`}
                >
                  {challenge.status === 'pending'
                    ? t('identity.vcStatusPending')
                    : challenge.status === 'fulfilled'
                      ? t('identity.vcStatusSigned')
                      : t('identity.vcStatusExpired')}
                </span>
              </div>

              {challenge.challengeUrl && challenge.status === 'pending' && (
                <div className="pt-2 space-y-2">
                  <p className="text-gray-300">
                    {t('identity.vcSendLinkPrefix')} <strong>@{challenge.target.handle}</strong>{' '}
                    {t('identity.vcSendLinkExpires', { time: new Date(challenge.expiresAt).toLocaleTimeString() })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <code className="flex-1 break-all rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 font-mono text-[11px] text-blue-200">
                      {challenge.challengeUrl}
                    </code>
                    <button
                      type="button"
                      onClick={copyLink}
                      className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                    >
                      {copied ? t('identity.vcCopied') : t('identity.vcCopyLink')}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {verified && (
              <VerificationReport
                result={verified.verification}
                registryFreshness={verified.registryFreshness}
                checkedAt={verified.checkedAt}
                recipientMatch={verified.recipientMatch}
                challengeMatch={verified.challengeMatch}
                incidentCount={verified.identity?.incidentCount ?? 0}
                disputedBindingCount={verified.identity?.disputedBindingCount ?? 0}
                compromisedBindingCount={verified.identity?.compromisedBindingCount ?? 0}
              />
            )}

            <div className="flex flex-wrap justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={reset}
                className="rounded-lg border border-gray-700 px-3 py-2 text-xs text-gray-300 hover:bg-gray-800"
              >
                {t('identity.vcVerifyAnother')}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700"
              >
                {t('identity.vcDone')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
