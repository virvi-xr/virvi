'use client'

import { useEffect, useState } from 'react'
import { startRegistration } from '@simplewebauthn/browser'
import { useApi } from '@/lib/api'
import { browserSupportsPasskeys } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { Badge, ConfirmAction, Skeleton } from '@/components/ui'

interface PasskeyItem {
  id: string
  label: string
  deviceType: 'singleDevice' | 'multiDevice'
  backedUp: boolean
  transports: string[]
  lastUsedAt: string | null
  createdAt: string
  proofIdentities?: Array<{ identityId: string; handle: string }>
}

/** Account Passkeys & passwordless migration panel in Settings (LIV-293). */
export function PasskeysCard() {
  const { t } = useI18n()
  const api = useApi()
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>([])
  const [hasPassword, setHasPassword] = useState(false)
  const [canRemovePassword, setCanRemovePassword] = useState(false)
  const [loading, setLoading] = useState(true)
  const [supported, setSupported] = useState(true)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = async () => {
    try {
      const res = await api.getPasskeys()
      setPasskeys(res.passkeys)
      setHasPassword(res.hasPassword)
      setCanRemovePassword(res.canRemovePassword)
    } catch (err: any) {
      setError(err?.message ?? t('settings.pkLoadErr'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setSupported(browserSupportsPasskeys())
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const addPasskey = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { challengeId, options } = await api.startAddPasskey()
      let attestation
      try {
        attestation = await startRegistration({ optionsJSON: options })
      } catch (err: any) {
        if (err?.name === 'NotAllowedError') {
          setError(t('settings.pkCancelled'))
          return
        }
        throw err
      }
      await api.finishAddPasskey({ challengeId, response: attestation, label: label.trim() || undefined })
      setLabel('')
      setNotice(t('settings.pkAdded'))
      await load()
    } catch (err: any) {
      setError(err?.message ?? t('settings.pkAddErr'))
    } finally {
      setBusy(false)
    }
  }

  const removePasskey = async (id: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api.deletePasskey(id)
      setNotice(t('settings.pkRemoved'))
      await load()
    } catch (err: any) {
      setError(err?.message ?? t('settings.pkRemoveErr'))
    } finally {
      setBusy(false)
    }
  }

  const removePassword = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api.removePassword()
      setNotice(t('settings.pkPwRemoved'))
      await load()
    } catch (err: any) {
      setError(err?.message ?? t('settings.pkPwRemoveErr'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-white">{t('settings.pkTitle')}</h3>
          <p className="mt-0.5 text-xs text-gray-400">{t('settings.pkDesc')}</p>
        </div>
        {passkeys.length > 0 && <Badge tone="success">{t('settings.pkActiveCount', { count: passkeys.length })}</Badge>}
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}

      {loading ? (
        <Skeleton rows={1} className="h-14" />
      ) : (
        <>
          {passkeys.length === 0 ? (
            <p className="text-sm text-gray-400">{t('settings.pkEmpty')}</p>
          ) : (
            <ul className="divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
              {passkeys.map((pk) => (
                <li key={pk.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">{pk.label}</span>
                      <Badge tone={pk.backedUp ? 'info' : 'neutral'}>
                        {pk.backedUp ? t('settings.pkSynced') : t('settings.pkDeviceBound')}
                      </Badge>
                      {pk.proofIdentities && pk.proofIdentities.length > 0 && (
                        <Badge tone="success">
                          Virvi Proof ({pk.proofIdentities.map((p) => `@${p.handle}`).join(', ')})
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-gray-500">
                      {t('settings.pkAddedDate', { date: new Date(pk.createdAt).toLocaleDateString() })}
                      {pk.lastUsedAt
                        ? t('settings.pkLastUsed', { date: new Date(pk.lastUsedAt).toLocaleDateString() })
                        : t('settings.pkNotUsed')}
                    </p>
                  </div>
                  <ConfirmAction
                    prompt={
                      pk.proofIdentities && pk.proofIdentities.length > 0
                        ? `${t('settings.pkRemovePrompt', { label: pk.label })} Note: this passkey is also active in Virvi Proof (${pk.proofIdentities.map((p) => `@${p.handle}`).join(', ')}) — if this device was lost or stolen, revoke it in Virvi Proof too.`
                        : t('settings.pkRemovePrompt', { label: pk.label })
                    }
                    confirmLabel={t('settings.remove')}
                    danger
                    disabled={busy}
                    onConfirm={() => void removePasskey(pk.id)}
                  >
                    {t('settings.remove')}
                  </ConfirmAction>
                </li>
              ))}
            </ul>
          )}

          {supported ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label={t('settings.pkLabelAria')}
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t('settings.pkLabelPlaceholder')}
                maxLength={80}
                className="flex-1 min-w-[200px] rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500 outline-none focus:border-blue-400"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void addPasskey()}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {busy ? t('settings.pkWorking') : t('settings.pkAddBtn')}
              </button>
            </div>
          ) : (
            <p className="text-xs text-amber-300">{t('settings.pkUnsupported')}</p>
          )}

          {hasPassword && canRemovePassword && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-800 pt-3">
              <p className="text-xs text-gray-400">{t('settings.pkRemovePwHint')}</p>
              <ConfirmAction
                prompt={t('settings.pkRemovePwPrompt')}
                confirmLabel={t('settings.pkRemovePwBtn')}
                danger
                disabled={busy}
                onConfirm={() => void removePassword()}
              >
                {t('settings.pkRemovePwBtn')}
              </ConfirmAction>
            </div>
          )}
        </>
      )}
    </div>
  )
}
