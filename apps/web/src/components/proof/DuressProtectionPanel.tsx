'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useI18n } from '@/lib/i18n/context'
import {
  disarmDuressWithStepUp,
  fetchDuressConfig,
  sendDuressTestDrill,
  updateDuressConfigWithStepUp,
  type DuressConfigDto,
  type DuressEmergencyContact,
  type ManagedProofIdentity,
} from '@/lib/proof'

interface Props {
  token: string
  identity: ManagedProofIdentity
  busy: boolean
  setBusy: (busy: boolean) => void
  onError: (msg: string | null) => void
  onNotice: (msg: string | null) => void
}

type GpsPermState = 'granted' | 'prompt' | 'denied' | 'unsupported'

export default function DuressProtectionPanel({
  token,
  identity,
  busy,
  setBusy,
  onError,
  onNotice,
}: Props) {
  const { t, formatDateTime } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [config, setConfig] = useState<DuressConfigDto | null>(null)

  const [enabled, setEnabled] = useState(false)
  const [duressCredentialId, setDuressCredentialId] = useState('')
  const [secretPhrase, setSecretPhrase] = useState('')
  const [clearPhrase, setClearPhrase] = useState(false)
  const [contacts, setContacts] = useState<DuressEmergencyContact[]>([])
  const [newEmail, setNewEmail] = useState('')
  const [newLabel, setNewLabel] = useState('')
  const [notifyGuardians, setNotifyGuardians] = useState(true)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [clearWebhook, setClearWebhook] = useState(false)
  const [customInstructions, setCustomInstructions] = useState('')
  const [includeLocation, setIncludeLocation] = useState(true)
  const [softLockOnTrigger, setSoftLockOnTrigger] = useState(true)
  const [sendAllClear, setSendAllClear] = useState(true)
  const [gpsState, setGpsState] = useState<GpsPermState>('unsupported')

  const activeWebAuthnCreds = (identity.credentials ?? []).filter(
    (c) => c.status === 'active' && (c.kind ?? 'webauthn') === 'webauthn',
  )

  const syncForm = useCallback((d: DuressConfigDto) => {
    setConfig(d)
    setEnabled(d.enabled)
    setDuressCredentialId(d.duressCredentialId ?? '')
    setSecretPhrase('')
    setClearPhrase(false)
    setContacts(d.emergencyContacts ?? [])
    setNotifyGuardians(d.notifyGuardians)
    setWebhookUrl('')
    setClearWebhook(false)
    setCustomInstructions(d.customInstructions ?? '')
    setIncludeLocation(d.includeLocation)
    setSoftLockOnTrigger(d.softLockOnTrigger)
  }, [])

  const loadConfig = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetchDuressConfig(token, identity.id)
      syncForm(res.duress)
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load Duress Protection settings')
    } finally {
      setLoading(false)
    }
  }, [token, identity.id, syncForm, onError])

  useEffect(() => {
    if (!expanded) return
    void loadConfig()
  }, [expanded, loadConfig])

  useEffect(() => {
    if (!expanded || typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsState('unsupported')
      return
    }
    if (!navigator.permissions?.query) {
      setGpsState('prompt')
      return
    }
    let cancelled = false
    navigator.permissions
      .query({ name: 'geolocation' as PermissionName })
      .then((s) => {
        if (!cancelled) {
          setGpsState(s.state === 'granted' ? 'granted' : s.state === 'denied' ? 'denied' : 'prompt')
        }
      })
      .catch(() => {
        if (!cancelled) setGpsState('prompt')
      })
    return () => {
      cancelled = true
    }
  }, [expanded])

  function handleAddContact() {
    const email = newEmail.trim().toLowerCase()
    if (!email || contacts.length >= 5) return
    if (contacts.some((c) => c.email.toLowerCase() === email)) {
      setNewEmail('')
      setNewLabel('')
      return
    }
    const label = newLabel.trim()
    setContacts((prev) => [...prev, label ? { email, label } : { email }])
    setNewEmail('')
    setNewLabel('')
  }

  function handlePreAuthGps() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return
    onError(null)
    onNotice(null)
    navigator.geolocation.getCurrentPosition(
      () => {
        setGpsState('granted')
        onNotice(t('identity.duress.preAuthGpsOk'))
      },
      () => {
        setGpsState('denied')
        onNotice(t('identity.duress.preAuthGpsDenied'))
      },
      { timeout: 10_000, maximumAge: 60_000 },
    )
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      const res = await updateDuressConfigWithStepUp(token, identity.id, {
        enabled,
        duressCredentialId: duressCredentialId || null,
        ...(clearPhrase ? { secretPhrase: '' } : secretPhrase.trim() ? { secretPhrase: secretPhrase.trim() } : {}),
        emergencyContacts: contacts,
        notifyGuardians,
        ...(clearWebhook ? { webhookUrl: '' } : webhookUrl.trim() ? { webhookUrl: webhookUrl.trim() } : {}),
        customInstructions: customInstructions.trim() || null,
        includeLocation,
        softLockOnTrigger,
      })
      syncForm(res.duress)
      onNotice(t('identity.duress.savedNotice'))
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save Duress Protection settings')
    } finally {
      setBusy(false)
    }
  }

  async function handleTestDrill() {
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      const res = await sendDuressTestDrill(token, identity.id)
      onNotice(
        t('identity.duress.testNotice', {
          emails: res.emailsSent,
          webhook: res.webhookSent ? t('identity.duress.testWebhookSuffix') : '',
        }),
      )
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to send test drill')
    } finally {
      setBusy(false)
    }
  }

  async function handleDisarm() {
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await disarmDuressWithStepUp(token, identity.id, sendAllClear)
      await loadConfig()
      onNotice(t('identity.duress.disarmedNotice'))
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to disarm duress alert')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-white">{t('identity.duress.cardTitle')}</h3>
          <p className="mt-1 text-xs text-gray-400">{t('identity.duress.cardSummary')}</p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white"
        >
          {expanded ? t('identity.duress.collapseBtn') : t('identity.duress.expandBtn')}
        </button>
      </div>

      {expanded && (
        <div className="mt-4 space-y-4 border-t border-gray-800 pt-4">
          <p className="rounded-lg border border-gray-800 bg-gray-950/80 px-3 py-2 text-xs leading-relaxed text-gray-300">
            {t('identity.duress.disclaimer')}
          </p>

          {loading && !config ? (
            <p className="text-xs text-gray-400">{t('identity.duress.loading')}</p>
          ) : (
            <>
              {config && config.activeEventCount > 0 && (
                <div className="space-y-2.5 rounded-xl border border-amber-700/70 bg-amber-950/30 p-4">
                  <h4 className="text-xs font-semibold text-amber-200">
                    {t('identity.duress.activeBoxTitle', { count: config.activeEventCount })}
                  </h4>
                  <p className="text-xs text-amber-100/90">
                    {t('identity.duress.activeBoxDesc', {
                      time: config.lastTriggeredAt ? formatDateTime(config.lastTriggeredAt) : '—',
                    })}
                  </p>
                  <label className="flex items-center gap-2 text-xs text-amber-100">
                    <input
                      type="checkbox"
                      checked={sendAllClear}
                      onChange={(e) => setSendAllClear(e.target.checked)}
                      className="rounded border-amber-600 bg-gray-950"
                    />
                    <span>{t('identity.duress.sendAllClearLabel')}</span>
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleDisarm}
                    className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {busy ? t('identity.duress.disarmingBtn') : t('identity.duress.disarmBtn')}
                  </button>
                </div>
              )}

              <form onSubmit={handleSave} className="space-y-4">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-white">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="rounded border-gray-600 bg-gray-950"
                  />
                  <span>{t('identity.duress.enableLabel')}</span>
                </label>

                <div className="grid gap-4 md:grid-cols-2">
                  {/* Duress Passkey selector */}
                  <div>
                    <label htmlFor={`duress-key-${identity.id}`} className="block text-xs font-medium text-gray-300">
                      {t('identity.duress.passkeyLabel')}
                    </label>
                    <select
                      id={`duress-key-${identity.id}`}
                      value={duressCredentialId}
                      disabled={activeWebAuthnCreds.length < 2}
                      onChange={(e) => setDuressCredentialId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white disabled:opacity-50"
                    >
                      <option value="">{t('identity.duress.passkeyNone')}</option>
                      {activeWebAuthnCreds.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label} ({c.keyFingerprint.slice(0, 8)}…)
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-gray-400">
                      {activeWebAuthnCreds.length < 2
                        ? t('identity.duress.passkeyNeedTwo')
                        : t('identity.duress.passkeyHint')}
                    </p>
                  </div>

                  {/* Optional Secret Safe-Word Phrase */}
                  <div>
                    <label htmlFor={`duress-phrase-${identity.id}`} className="block text-xs font-medium text-gray-300">
                      {t('identity.duress.phraseLabel')}
                    </label>
                    <input
                      id={`duress-phrase-${identity.id}`}
                      type="password"
                      autoComplete="new-password"
                      value={secretPhrase}
                      onChange={(e) => {
                        setSecretPhrase(e.target.value)
                        if (clearPhrase) setClearPhrase(false)
                      }}
                      placeholder={t('identity.duress.phrasePlaceholder')}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
                    />
                    {config?.hasSecretPhrase && !clearPhrase && (
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-gray-400">
                        <span>{t('identity.duress.phraseSaved')}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setClearPhrase(true)
                            setSecretPhrase('')
                          }}
                          className="text-red-300 underline hover:text-red-200"
                        >
                          {t('identity.duress.phraseClear')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Emergency Contacts */}
                <div className="space-y-2">
                  <label htmlFor={`duress-email-${identity.id}`} className="block text-xs font-medium text-gray-300">
                    {t('identity.duress.contactsLabel')}
                  </label>
                  {contacts.length > 0 && (
                    <ul className="space-y-1.5">
                      {contacts.map((c) => (
                        <li
                          key={c.email}
                          className="flex items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950 px-3 py-1.5 text-xs"
                        >
                          <span className="truncate text-gray-200">
                            {c.label ? `${c.label} · ` : ''}
                            <span className="font-mono">{c.email}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => setContacts((prev) => prev.filter((x) => x.email !== c.email))}
                            className="shrink-0 text-xs text-red-300 hover:text-red-200"
                          >
                            {t('identity.duress.removeContactBtn')}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {contacts.length < 5 && (
                    <div className="flex flex-wrap gap-2">
                      <input
                        id={`duress-email-${identity.id}`}
                        type="email"
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder={t('identity.duress.contactEmailPlaceholder')}
                        className="min-w-[180px] flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs text-white placeholder-gray-500"
                      />
                      <label htmlFor={`duress-label-${identity.id}`} className="sr-only">
                        {t('identity.duress.contactNamePlaceholder')}
                      </label>
                      <input
                        id={`duress-label-${identity.id}`}
                        type="text"
                        value={newLabel}
                        onChange={(e) => setNewLabel(e.target.value)}
                        placeholder={t('identity.duress.contactNamePlaceholder')}
                        className="w-44 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs text-white placeholder-gray-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddContact}
                        disabled={!newEmail.trim()}
                        className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40"
                      >
                        {t('identity.duress.addContactBtn')}
                      </button>
                    </div>
                  )}
                  <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-gray-300">
                    <input
                      type="checkbox"
                      checked={notifyGuardians}
                      onChange={(e) => setNotifyGuardians(e.target.checked)}
                      className="rounded border-gray-600 bg-gray-950"
                    />
                    <span>{t('identity.duress.notifyGuardiansLabel')}</span>
                  </label>
                </div>

                {/* Optional Webhook */}
                <div>
                  <label htmlFor={`duress-webhook-${identity.id}`} className="block text-xs font-medium text-gray-300">
                    {t('identity.duress.webhookLabel')}
                  </label>
                  <input
                    id={`duress-webhook-${identity.id}`}
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => {
                      setWebhookUrl(e.target.value)
                      if (clearWebhook) setClearWebhook(false)
                    }}
                    placeholder={t('identity.duress.webhookPlaceholder')}
                    className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
                  />
                  {config?.hasWebhook && !clearWebhook && (
                    <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-gray-400">
                      <span>{t('identity.duress.webhookSaved', { masked: config.webhookUrlMasked ?? 'https://…' })}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setClearWebhook(true)
                          setWebhookUrl('')
                        }}
                        className="text-red-300 underline hover:text-red-200"
                      >
                        {t('identity.duress.webhookClear')}
                      </button>
                    </div>
                  )}
                </div>

                {/* Custom Instructions */}
                <div>
                  <label htmlFor={`duress-instr-${identity.id}`} className="block text-xs font-medium text-gray-300">
                    {t('identity.duress.instructionsLabel')}
                  </label>
                  <textarea
                    id={`duress-instr-${identity.id}`}
                    rows={2}
                    maxLength={500}
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder={t('identity.duress.instructionsPlaceholder')}
                    className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
                  />
                </div>

                {/* Silent Location + Pre-authorize GPS */}
                <div className="space-y-2 rounded-xl border border-gray-800 bg-gray-950/60 p-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-gray-200">
                    <input
                      type="checkbox"
                      checked={includeLocation}
                      onChange={(e) => setIncludeLocation(e.target.checked)}
                      className="rounded border-gray-600 bg-gray-950"
                    />
                    <span>{t('identity.duress.locationLabel')}</span>
                  </label>
                  {includeLocation && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pl-5 text-[11px] text-gray-400">
                      <span>
                        {gpsState === 'granted'
                          ? t('identity.duress.gpsStatusGranted')
                          : gpsState === 'denied'
                            ? t('identity.duress.gpsStatusDenied')
                            : gpsState === 'prompt'
                              ? t('identity.duress.gpsStatusPrompt')
                              : t('identity.duress.gpsStatusUnsupported')}
                      </span>
                      {gpsState === 'prompt' && (
                        <button
                          type="button"
                          onClick={handlePreAuthGps}
                          className="rounded border border-gray-700 bg-gray-900 px-2.5 py-1 text-[11px] font-medium text-gray-200 hover:border-gray-500 hover:text-white"
                        >
                          {t('identity.duress.preAuthGpsBtn')}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Silent Soft-Lock */}
                <label className="flex cursor-pointer items-start gap-2 text-xs text-gray-300">
                  <input
                    type="checkbox"
                    checked={softLockOnTrigger}
                    onChange={(e) => setSoftLockOnTrigger(e.target.checked)}
                    className="mt-0.5 rounded border-gray-600 bg-gray-950"
                  />
                  <span>{t('identity.duress.softLockLabel')}</span>
                </label>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
                  >
                    {busy ? t('identity.duress.savingBtn') : t('identity.duress.saveBtn')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !config?.updatedAt}
                    onClick={handleTestDrill}
                    className="rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white disabled:opacity-40"
                  >
                    {busy ? t('identity.duress.testingBtn') : t('identity.duress.testBtn')}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      )}
    </section>
  )
}
