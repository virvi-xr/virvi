'use client'

import { useState, type ChangeEvent, type FormEvent } from 'react'
import { useI18n } from '@/lib/i18n/context'
import DuressProtectionPanel from './DuressProtectionPanel'
import RecoveryPhrasePanel from './RecoveryPhrasePanel'
import GuardianRecoveryPanel from './GuardianRecoveryPanel'
import AgentDelegationsPanel from './AgentDelegationsPanel'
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
  const { t } = useI18n()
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

  const [kitLabel, setKitLabel] = useState(() => t('identity.secDefaultKitLabel'))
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
      onNotice(t('identity.secPolicySaved'))
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : t('identity.secPolicyErr'))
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
        kitLabel.trim() || t('identity.secFallbackKitLabel'),
      )
      setLastGeneratedKit(kitFile)
      triggerKitDownload(kitFile)
      onNotice(t('identity.secKitGenerated'))
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : t('identity.secKitGenErr'))
    } finally {
      setBusy(false)
    }
  }

  async function handleRevokeKit(methodId: string) {
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await revokeRecoveryMethodWithStepUp(token, identity, methodId, t('identity.secKitRevokeReason'))
      onNotice(t('identity.secKitRevoked'))
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : t('identity.secKitRevokeErr'))
    } finally {
      setBusy(false)
    }
  }

  function handleKitFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then(setUploadedKitText).catch(() => onError(t('identity.secKitReadErr')))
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
        throw new Error(t('identity.secKitInvalid'))
      }
      const res = await initiateTimeDelayedRecoveryWithKit(token, identity.id, kit, recoveryReason)
      setUploadedKitText('')
      setRecoveryReason('')
      onNotice(
        t('identity.secRecoveryStarted', {
          hours: String(res.recoveryRequest.holdHours),
          until: new Date(res.recoveryRequest.executableAt).toLocaleString(),
        }),
      )
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : t('identity.secRecoveryStartErr'))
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
        objectionReason.trim() || t('identity.secObjectFallback'),
      )
      setObjectionReason('')
      onNotice(t('identity.secRecoveryFrozen'))
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : t('identity.secRecoveryFreezeErr'))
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
      onNotice(t('identity.secIncidentPublished'))
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : t('identity.secIncidentErr'))
    } finally {
      setBusy(false)
    }
  }

  async function handleDownloadExport() {
    setBusy(true)
    onError(null)
    try {
      await downloadIdentityExportZip(token, identity.id, identity.handle)
      onNotice(t('identity.secExportDownloaded'))
    } catch (err) {
      onError(err instanceof Error ? err.message : t('identity.secExportErr'))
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
              {t('identity.secHoldTitle', { hours: String(pendingRecovery.holdHours) })}
            </h3>
            <span className="rounded-full border border-red-700 bg-red-900/60 px-2.5 py-0.5 text-[11px] font-semibold text-red-100">
              {t('identity.secHoldExecutable', { time: new Date(pendingRecovery.executableAt).toLocaleString() })}
            </span>
          </div>
          <p className="mt-2 text-xs text-red-100">
            {t('identity.secHoldReasonPrefix')} <strong>{pendingRecovery.reason}</strong>
            {t('identity.secHoldWarning')}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="text"
              aria-label={t('identity.secHoldReasonAria')}
              value={objectionReason}
              onChange={(e) => setObjectionReason(e.target.value)}
              placeholder={t('identity.secHoldReasonPlaceholder')}
              className="flex-1 min-w-[220px] rounded-lg border border-red-700 bg-gray-950 px-3 py-1.5 text-xs text-white placeholder-red-300/60"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => handleObjectRecovery(pendingRecovery.id)}
              className="rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
            >
              {t('identity.secHoldFreezeBtn')}
            </button>
          </div>
        </section>
      )}

      {/* Resilience Score, 24-Word Recovery Phrase, Printable Paper Card & Backup Test Drill */}
      <RecoveryPhrasePanel
        token={token}
        identity={identity}
        busy={busy}
        setBusy={setBusy}
        onError={onError}
        onNotice={onNotice}
        onReload={onReload}
      />

      {/* Factor Independence & Security Policy */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">{t('identity.secPolicyTitle')}</h3>
            <p className="mt-1 text-xs text-gray-400">
              {t('identity.secPolicyDescPrefix')} <strong>{t('identity.secPolicyDescStrong')}</strong>
              {t('identity.secPolicyDescSuffix')}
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
              {factors.independentFactorCount === 1
                ? t('identity.secFactorOne', { count: '1' })
                : t('identity.secFactorMany', { count: String(factors.independentFactorCount) })}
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
                {t('identity.secHoldWindowLabel')}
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
                {t('identity.secMfaPolicy')}
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-200">
                <input
                  type="checkbox"
                  checked={mfaHighAssurance}
                  disabled={!factors?.canEnableMultiFactor && !mfaHighAssurance}
                  onChange={(e) => setMfaHighAssurance(e.target.checked)}
                  className="rounded border-gray-600"
                />
                {t('identity.secMfaHighAssurance')}
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-200">
                <input
                  type="checkbox"
                  checked={notifyAlerts}
                  onChange={(e) => setNotifyAlerts(e.target.checked)}
                  className="rounded border-gray-600"
                />
                {t('identity.secNotifyAlerts')}
              </label>
              <label className="flex items-center gap-2 text-xs text-purple-200">
                <input
                  type="checkbox"
                  checked={requirePq}
                  disabled={!factors?.hasPostQuantumKey && !requirePq}
                  onChange={(e) => setRequirePq(e.target.checked)}
                  className="rounded border-purple-600"
                />
                {t('identity.secRequirePq')}
                {!factors?.hasPostQuantumKey && !requirePq ? t('identity.secEnrollPqFirst') : ''}
              </label>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {t('identity.secSavePolicy')}
          </button>
        </form>
      </section>

      {/* Domain-Independent Offline Recovery Kit */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
        <h3 className="text-sm font-semibold text-white">
          {t('identity.secRecoveryTitle')}
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-gray-400">
          {t('identity.secRecoveryDesc1')} <strong>{t('identity.secRecoveryDesc2')}</strong>{' '}
          {t('identity.secRecoveryDesc3')}{' '}
          <strong>{t('identity.secRecoveryDesc4')}</strong> {t('identity.secRecoveryDesc5')}{' '}
          <strong>{t('identity.secRecoveryDesc6')}</strong> {t('identity.secRecoveryDesc7')}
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
                    {m.status === 'active' ? t('identity.secStatusActive') : t('identity.secStatusRevoked')}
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
                    {t('identity.secRevokeKit')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleGenerateKit} className="mt-4 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor={`kit-label-${identity.id}`} className="block text-xs font-medium text-gray-300">
              {t('identity.secKitLabel')}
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
            {t('identity.secGenerateKit')}
          </button>
        </form>

        {lastGeneratedKit && (
          <div className="mt-3 rounded-xl border border-emerald-800 bg-emerald-950/40 p-3 text-xs text-emerald-200">
            <p className="font-semibold">{t('identity.secKitDownloadedBanner')}</p>
            <button
              type="button"
              onClick={() => triggerKitDownload(lastGeneratedKit)}
              className="mt-2 rounded border border-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-900/50"
            >
              {t('identity.secKitDownloadAgain')}
            </button>
          </div>
        )}

        {/* Initiate Time-Delayed Recovery Using Local Recovery Kit */}
        {recoveryMethods.some((m) => m.status === 'active') && !pendingRecovery && (
          <form onSubmit={handleInitiateRecovery} className="mt-5 border-t border-gray-800 pt-4 space-y-3">
            <p className="text-xs font-semibold text-gray-200">
              {t('identity.secLostPasskeys', { hours: String(policy.recoveryHoldHours) })}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <label className="cursor-pointer rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700">
                {t('identity.secLoadKit')}
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleKitFileUpload}
                  className="hidden"
                />
              </label>
              <span className="text-[11px] text-gray-400">
                {uploadedKitText ? t('identity.secKitLoaded') : t('identity.secKitLocalNote')}
              </span>
            </div>
            <input
              type="text"
              aria-label={t('identity.secRecoveryReasonAria')}
              value={recoveryReason}
              onChange={(e) => setRecoveryReason(e.target.value)}
              placeholder={t('identity.secRecoveryReasonPlaceholder')}
              className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
            />
            <button
              type="submit"
              disabled={busy || !uploadedKitText}
              className="rounded-lg border border-amber-700 bg-amber-950/60 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/60 disabled:opacity-50"
            >
              {t('identity.secStartRecovery', { hours: String(policy.recoveryHoldHours) })}
            </button>
          </form>
        )}
      </section>

      {/* Signed Incident Notice + Offline Portability Export */}
      <section className="grid gap-4 md:grid-cols-2">
        <form onSubmit={handlePublishIncident} className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">{t('identity.secIncidentTitle')}</h3>
          <p className="text-xs text-gray-400">
            {t('identity.secIncidentDesc')}
          </p>
          <div>
            <label htmlFor={`inc-title-${identity.id}`} className="block text-xs text-gray-300">
              {t('identity.secIncidentHeadline')}
            </label>
            <input
              id={`inc-title-${identity.id}`}
              type="text"
              value={incidentTitle}
              onChange={(e) => setIncidentTitle(e.target.value)}
              placeholder={t('identity.secIncidentHeadlinePlaceholder')}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
            />
          </div>
          <div>
            <label htmlFor={`inc-desc-${identity.id}`} className="block text-xs text-gray-300">
              {t('identity.secIncidentDetails')}
            </label>
            <textarea
              id={`inc-desc-${identity.id}`}
              rows={2}
              value={incidentDesc}
              onChange={(e) => setIncidentDesc(e.target.value)}
              placeholder={t('identity.secIncidentDetailsPlaceholder')}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !incidentTitle.trim() || !incidentDesc.trim()}
            className="rounded-lg border border-amber-700 bg-amber-950/50 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/50 disabled:opacity-50"
          >
            {t('identity.secPublishIncident')}
          </button>
        </form>

        <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">{t('identity.secExportTitle')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-gray-400">
              {t('identity.secExportDesc1')} <code>.zip</code> {t('identity.secExportDesc2')}{' '}
              <code>@virvixr/proof-verify</code> {t('identity.secExportDesc3')}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleDownloadExport}
            className="mt-4 self-start rounded-lg bg-white px-4 py-2 text-xs font-semibold text-gray-950 hover:bg-gray-200 disabled:opacity-50"
          >
            {t('identity.secExportBtn')}
          </button>
        </div>
      </section>

      <GuardianRecoveryPanel
        token={token}
        identity={identity}
        busy={busy}
        setBusy={setBusy}
        onError={onError}
        onNotice={onNotice}
      />

      <AgentDelegationsPanel
        token={token}
        identity={identity}
        busy={busy}
        setBusy={setBusy}
        onError={onError}
        onNotice={onNotice}
      />

      <DuressProtectionPanel
        token={token}
        identity={identity}
        busy={busy}
        setBusy={setBusy}
        onError={onError}
        onNotice={onNotice}
      />
    </div>
  )
}
