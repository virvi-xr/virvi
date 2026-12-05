'use client'

import { useState, type ChangeEvent, type FormEvent } from 'react'
import {
  downloadIdentityExportZip,
  generateAndRegisterOfflineRecoveryKit,
  initiateTimeDelayedRecoveryWithKit,
  objectToRecoveryRequestWithStepUp,
  publishIncidentNoticeWithStepUp,
  revokeRecoveryMethodWithStepUp,
  updateSecurityPolicyWithStepUp,
  type ManagedProofIdentity,
  type OfflineRecoveryKitFile,
} from '@/lib/proof'

interface Props {
  token: string
  identity: ManagedProofIdentity
  busy: boolean
  setBusy: (busy: boolean) => void
  onError: (msg: string | null) => void
  onNotice: (msg: string | null) => void
  onReload: () => Promise<void>
}

export default function SecurityPolicyPanel({
  token,
  identity,
  busy,
  setBusy,
  onError,
  onNotice,
  onReload,
}: Props) {
  const policy = identity.policy ?? {
    requireMultiFactorForPolicyChanges: false,
    requireMultiFactorForHighAssurance: false,
    recoveryHoldHours: 48,
    notifyOnSecurityEvents: true,
    requirePostQuantumProofs: false,
    updatedAt: null,
  }
  const factors = identity.factorIndependence
  const recoveryMethods = identity.recoveryMethods ?? []
  const recoveryRequests = identity.recoveryRequests ?? []
  const pendingRecovery = recoveryRequests.find((r) => r.status === 'pending_hold') ?? null

  const [holdHours, setHoldHours] = useState(String(policy.recoveryHoldHours))
  const [mfaPolicy, setMfaPolicy] = useState(policy.requireMultiFactorForPolicyChanges)
  const [mfaHighAssurance, setMfaHighAssurance] = useState(policy.requireMultiFactorForHighAssurance)
  const [notifyAlerts, setNotifyAlerts] = useState(policy.notifyOnSecurityEvents)
  const [requirePq, setRequirePq] = useState(Boolean(policy.requirePostQuantumProofs))

  const [kitLabel, setKitLabel] = useState('Offline Paper / Vault Recovery Kit')
  const [lastGeneratedKit, setLastGeneratedKit] = useState<OfflineRecoveryKitFile | null>(null)

  const [uploadedKitText, setUploadedKitText] = useState('')
  const [recoveryReason, setRecoveryReason] = useState('')
  const [objectionReason, setObjectionReason] = useState('')

  const [incidentTitle, setIncidentTitle] = useState('')
  const [incidentDesc, setIncidentDesc] = useState('')

  function triggerKitDownload(kit: OfflineRecoveryKitFile) {
    const blob = new Blob([JSON.stringify(kit, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `virvi-recovery-kit-${kit.handle}-${kit.keyFingerprint.slice(0, 8)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  async function handleSavePolicy(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      const hours = Number(holdHours)
      await updateSecurityPolicyWithStepUp(token, identity, {
        requireMultiFactorForPolicyChanges: mfaPolicy,
        requireMultiFactorForHighAssurance: mfaHighAssurance,
        recoveryHoldHours: hours,
        notifyOnSecurityEvents: notifyAlerts,
        requirePostQuantumProofs: requirePq,
      })
      onNotice('Security policy updated and recorded in the SHA-384 continuity log.')
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to update security policy')
    } finally {
      setBusy(false)
    }
  }

  async function handleGenerateKit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      const { kitFile } = await generateAndRegisterOfflineRecoveryKit(
        token,
        identity,
        kitLabel.trim() || 'Offline Recovery Kit',
      )
      setLastGeneratedKit(kitFile)
      triggerKitDownload(kitFile)
      onNotice(
        'Offline Recovery Kit generated locally in your browser and downloaded. Virvi NEVER received your private recovery key — store this file safely offline!',
      )
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to generate Offline Recovery Kit')
    } finally {
      setBusy(false)
    }
  }

  async function handleRevokeKit(methodId: string) {
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await revokeRecoveryMethodWithStepUp(token, identity, methodId, 'Revoked by identity controller')
      onNotice('Offline Recovery Kit revoked and recorded in the continuity log.')
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to revoke Offline Recovery Kit')
    } finally {
      setBusy(false)
    }
  }

  function handleKitFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then(setUploadedKitText).catch(() => onError('Unable to read recovery kit file'))
  }

  async function handleInitiateRecovery(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      const kit = JSON.parse(uploadedKitText) as OfflineRecoveryKitFile
      if (
        (kit.format !== 'virvi-proof-offline-recovery-kit-v1' &&
          kit.format !== 'virvi-proof-offline-recovery-kit-v2') ||
        !kit.privateKeyJwk ||
        !kit.recoveryMethodId
      ) {
        throw new Error('File is not a valid virvi-proof-offline-recovery-kit JSON kit')
      }
      const res = await initiateTimeDelayedRecoveryWithKit(token, identity.id, kit, recoveryReason)
      setUploadedKitText('')
      setRecoveryReason('')
      onNotice(
        `Time-delayed recovery initiated (${res.recoveryRequest.holdHours}h security hold until ${new Date(res.recoveryRequest.executableAt).toLocaleString()}). Security alerts were dispatched.`,
      )
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to initiate recovery')
    } finally {
      setBusy(false)
    }
  }

  async function handleObjectRecovery(requestId: string) {
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await objectToRecoveryRequestWithStepUp(
        token,
        identity.id,
        requestId,
        objectionReason.trim() || 'Frozen by authorized identity controller',
      )
      setObjectionReason('')
      onNotice('Pending recovery request FROZEN and aborted immediately. Logged to public continuity history.')
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to freeze recovery request')
    } finally {
      setBusy(false)
    }
  }

  async function handlePublishIncident(e: FormEvent) {
    e.preventDefault()
    if (!incidentTitle.trim() || !incidentDesc.trim()) return
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await publishIncidentNoticeWithStepUp(token, identity.id, incidentTitle.trim(), incidentDesc.trim())
      setIncidentTitle('')
      setIncidentDesc('')
      onNotice('Signed security incident notice published to your public profile and SHA-384 continuity log.')
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to publish incident notice')
    } finally {
      setBusy(false)
    }
  }

  async function handleDownloadExport() {
    setBusy(true)
    onError(null)
    try {
      await downloadIdentityExportZip(token, identity.id, identity.handle)
      onNotice('Downloaded self-contained Virvi Proof portability archive (.zip), verifiable offline with @virvixr/proof-verify.')
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to download portability archive')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Pending Recovery Hold Alert */}
      {pendingRecovery && (
        <section className="rounded-2xl border-2 border-red-600 bg-red-950/50 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold uppercase tracking-wider text-red-200">
              Active Time-Delayed Recovery Hold ({pendingRecovery.holdHours}h)
            </h3>
            <span className="rounded-full border border-red-700 bg-red-900/60 px-2.5 py-0.5 text-[11px] font-semibold text-red-100">
              Executable after {new Date(pendingRecovery.executableAt).toLocaleString()}
            </span>
          </div>
          <p className="mt-2 text-xs text-red-100">
            Reason: <strong>{pendingRecovery.reason}</strong>. If you did NOT initiate this recovery, freeze and abort it
            immediately using any existing passkey or hardware security key:
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="text"
              aria-label="Reason for freezing pending recovery"
              value={objectionReason}
              onChange={(e) => setObjectionReason(e.target.value)}
              placeholder="Optional freeze note (e.g. Offline kit was stolen)"
              className="flex-1 min-w-[220px] rounded-lg border border-red-700 bg-gray-950 px-3 py-1.5 text-xs text-white placeholder-red-300/60"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => handleObjectRecovery(pendingRecovery.id)}
              className="rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
            >
              Freeze &amp; Abort Recovery Now
            </button>
          </div>
        </section>
      )}

      {/* Factor Independence & Security Policy */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Security Policy &amp; Factor Independence</h3>
            <p className="mt-1 text-xs text-gray-400">
              Two devices sharing the same synced passkey provider (matching AAGUID) count as <strong>1 factor</strong>,
              not 2 independent factors.
            </p>
          </div>
          {factors && (
            <span
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                factors.independentFactorCount >= 2
                  ? 'border-emerald-800 bg-emerald-950/60 text-emerald-300'
                  : 'border-amber-800 bg-amber-950/60 text-amber-200'
              }`}
            >
              {factors.independentFactorCount} independent factor{factors.independentFactorCount === 1 ? '' : 's'}
            </span>
          )}
        </div>

        {factors?.collapsedSyncedWarning && (
          <div className="mt-3 rounded-lg border border-amber-800 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
            {factors.collapsedSyncedWarning}
          </div>
        )}
        {factors?.bootstrapRecommendation && (
          <div className="mt-3 rounded-lg border border-blue-900 bg-blue-950/40 px-3 py-2 text-xs text-blue-200">
            {factors.bootstrapRecommendation}
          </div>
        )}

        <form onSubmit={handleSavePolicy} className="mt-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`hold-hours-${identity.id}`} className="block text-xs font-medium text-gray-300">
                Recovery Security Hold Window (24–168 hours)
              </label>
              <input
                id={`hold-hours-${identity.id}`}
                type="number"
                min={24}
                max={168}
                value={holdHours}
                onChange={(e) => setHoldHours(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="flex flex-col justify-end gap-2">
              <label className="flex items-center gap-2 text-xs text-gray-200">
                <input
                  type="checkbox"
                  checked={mfaPolicy}
                  disabled={!factors?.canEnableMultiFactor && !mfaPolicy}
                  onChange={(e) => setMfaPolicy(e.target.checked)}
                  className="rounded border-gray-600"
                />
                Require 2 independent signing credentials for policy &amp; recovery changes
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-200">
                <input
                  type="checkbox"
                  checked={mfaHighAssurance}
                  disabled={!factors?.canEnableMultiFactor && !mfaHighAssurance}
                  onChange={(e) => setMfaHighAssurance(e.target.checked)}
                  className="rounded border-gray-600"
                />
                Mark identity as requiring multi-factor high-assurance proofs
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-200">
                <input
                  type="checkbox"
                  checked={notifyAlerts}
                  onChange={(e) => setNotifyAlerts(e.target.checked)}
                  className="rounded border-gray-600"
                />
                Send immediate in-app &amp; email security alerts on policy/recovery changes
              </label>
              <label className="flex items-center gap-2 text-xs text-purple-200">
                <input
                  type="checkbox"
                  checked={requirePq}
                  disabled={!factors?.hasPostQuantumKey && !requirePq}
                  onChange={(e) => setRequirePq(e.target.checked)}
                  className="rounded border-purple-600"
                />
                Require Post-Quantum (Virvi Proof v2 ML-DSA) for all new Quick Proofs &amp; Live Challenges
                {!factors?.hasPostQuantumKey && !requirePq ? ' (enroll a PQ key first)' : ''}
              </label>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            Save Security Policy (Requires Fresh UV)
          </button>
        </form>
      </section>

      {/* Domain-Independent Offline Recovery Kit */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
        <h3 className="text-sm font-semibold text-white">
          Domain-Independent Offline Recovery Kit (ECDSA P-384 + FIPS 204 ML-DSA-87)
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-gray-400">
          Generated 100% locally in your browser. Virvi stores <strong>only the public key</strong> and binds it to your
          SHA-384 continuity log. Ordinary email password resets, wallet signatures, or Virvi support tickets can{' '}
          <strong>never</strong> recover or transfer your identity. Losing all signing credentials{' '}
          <strong>and</strong> your Offline Recovery Kit permanently ends identity continuity.
        </p>

        {recoveryMethods.length > 0 && (
          <div className="mt-4 space-y-2">
            {recoveryMethods.map((m) => (
              <div
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-800 bg-gray-950/70 px-3 py-2.5 text-xs"
              >
                <div>
                  <span className="font-semibold text-white">{m.label}</span>
                  <span className="ml-2 rounded border border-gray-700 bg-gray-900 px-1.5 py-0.5 font-mono text-[10px] text-blue-300">
                    {m.algorithm}
                    {m.pqAlgorithm ? ` + ${m.pqAlgorithm}` : ''}
                  </span>
                  <span
                    className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      m.status === 'active'
                        ? 'bg-emerald-950 text-emerald-300'
                        : 'bg-gray-800 text-gray-400'
                    }`}
                  >
                    {m.status}
                  </span>
                  <p className="mt-1 font-mono text-[11px] text-gray-400">
                    SHA-384: {m.shortKeyFingerprint}
                  </p>
                </div>
                {m.status === 'active' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRevokeKit(m.id)}
                    className="rounded-lg border border-red-800 px-3 py-1 text-[11px] font-semibold text-red-300 hover:bg-red-950/60 disabled:opacity-50"
                  >
                    Revoke Kit
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleGenerateKit} className="mt-4 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor={`kit-label-${identity.id}`} className="block text-xs font-medium text-gray-300">
              Recovery Kit Label
            </label>
            <input
              id={`kit-label-${identity.id}`}
              type="text"
              value={kitLabel}
              onChange={(e) => setKitLabel(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            Generate &amp; Download Offline Recovery Kit
          </button>
        </form>

        {lastGeneratedKit && (
          <div className="mt-3 rounded-xl border border-emerald-800 bg-emerald-950/40 p-3 text-xs text-emerald-200">
            <p className="font-semibold">Offline Recovery Kit downloaded — save it in a fireproof/offline vault.</p>
            <button
              type="button"
              onClick={() => triggerKitDownload(lastGeneratedKit)}
              className="mt-2 rounded border border-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-900/50"
            >
              Download Recovery Kit JSON Again
            </button>
          </div>
        )}

        {/* Initiate Time-Delayed Recovery Using Local Recovery Kit */}
        {recoveryMethods.some((m) => m.status === 'active') && !pendingRecovery && (
          <form onSubmit={handleInitiateRecovery} className="mt-5 border-t border-gray-800 pt-4 space-y-3">
            <p className="text-xs font-semibold text-gray-200">
              Lost Your Passkeys? Initiate Time-Delayed Recovery ({policy.recoveryHoldHours}h Hold)
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <label className="cursor-pointer rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700">
                Load .json Recovery Kit (Stays Local)
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleKitFileUpload}
                  className="hidden"
                />
              </label>
              <span className="text-[11px] text-gray-400">
                {uploadedKitText ? 'Recovery kit loaded locally in memory.' : 'Private key never leaves your browser.'}
              </span>
            </div>
            <input
              type="text"
              aria-label="Reason for initiating time-delayed recovery"
              value={recoveryReason}
              onChange={(e) => setRecoveryReason(e.target.value)}
              placeholder="Reason (e.g. Lost phone and YubiKey)"
              className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
            />
            <button
              type="submit"
              disabled={busy || !uploadedKitText}
              className="rounded-lg border border-amber-700 bg-amber-950/60 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/60 disabled:opacity-50"
            >
              Sign &amp; Start {policy.recoveryHoldHours}h Recovery Hold
            </button>
          </form>
        )}
      </section>

      {/* Signed Incident Notice + Offline Portability Export */}
      <section className="grid gap-4 md:grid-cols-2">
        <form onSubmit={handlePublishIncident} className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Publish Signed Security Incident Notice</h3>
          <p className="text-xs text-gray-400">
            Warn verifiers about a compromised external account, impersonation attempt, or security event on your public
            profile.
          </p>
          <div>
            <label htmlFor={`inc-title-${identity.id}`} className="block text-xs text-gray-300">
              Incident Headline
            </label>
            <input
              id={`inc-title-${identity.id}`}
              type="text"
              value={incidentTitle}
              onChange={(e) => setIncidentTitle(e.target.value)}
              placeholder="e.g. Discord account compromised — ignore DMs"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
            />
          </div>
          <div>
            <label htmlFor={`inc-desc-${identity.id}`} className="block text-xs text-gray-300">
              Details
            </label>
            <textarea
              id={`inc-desc-${identity.id}`}
              rows={2}
              value={incidentDesc}
              onChange={(e) => setIncidentDesc(e.target.value)}
              placeholder="Describe what happened and how people should verify you."
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !incidentTitle.trim() || !incidentDesc.trim()}
            className="rounded-lg border border-amber-700 bg-amber-950/50 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/50 disabled:opacity-50"
          >
            Publish Incident Notice (Fresh UV)
          </button>
        </form>

        <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">Identity Portability &amp; Offboarding Export</h3>
            <p className="mt-1 text-xs leading-relaxed text-gray-400">
              Download a complete, self-contained <code>.zip</code> archive containing your Public Key Manifest, full
              SHA-384 continuity log with preserved assertions, external binding history, registered recovery public
              keys, retained signed proofs, and SHA-384 file checksums — verifiable 100% offline with{' '}
              <code>@virvixr/proof-verify</code> and zero Virvi API calls.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleDownloadExport}
            className="mt-4 self-start rounded-lg bg-white px-4 py-2 text-xs font-semibold text-gray-950 hover:bg-gray-200 disabled:opacity-50"
          >
            Download Portability Archive (.zip)
          </button>
        </div>
      </section>
    </div>
  )
}
