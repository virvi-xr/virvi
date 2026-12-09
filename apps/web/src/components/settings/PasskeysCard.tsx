'use client'

import { useEffect, useState } from 'react'
import { startRegistration } from '@simplewebauthn/browser'
import { useApi } from '@/lib/api'
import { browserSupportsPasskeys } from '@/lib/auth'
import { Badge, ConfirmAction, Skeleton } from '@/components/ui'

interface PasskeyItem {
  id: string
  label: string
  deviceType: 'singleDevice' | 'multiDevice'
  backedUp: boolean
  transports: string[]
  lastUsedAt: string | null
  createdAt: string
}

/** Account Passkeys & passwordless migration panel in Settings (LIV-293). */
export function PasskeysCard() {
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
      setError(err?.message ?? 'Could not load passkeys.')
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
          setError('Passkey setup was cancelled.')
          return
        }
        throw err
      }
      await api.finishAddPasskey({ challengeId, response: attestation, label: label.trim() || undefined })
      setLabel('')
      setNotice('Passkey added! You can now sign in with a single tap.')
      await load()
    } catch (err: any) {
      setError(err?.message ?? 'Could not add passkey.')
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
      setNotice('Passkey removed.')
      await load()
    } catch (err: any) {
      setError(err?.message ?? 'Could not remove passkey.')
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
      setNotice('Password removed — your account now signs in passwordlessly.')
      await load()
    } catch (err: any) {
      setError(err?.message ?? 'Could not remove password.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-white">Passkeys (Recommended)</h3>
          <p className="mt-0.5 text-xs text-gray-400">
            Sign in faster and safer with Touch ID, Face ID, Windows Hello, or a hardware security key — no password needed.
          </p>
        </div>
        {passkeys.length > 0 && <Badge tone="success">{passkeys.length} active</Badge>}
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}

      {loading ? (
        <Skeleton rows={1} className="h-14" />
      ) : (
        <>
          {passkeys.length === 0 ? (
            <p className="text-sm text-gray-400">
              No passkeys added yet. Add one from this device so you can sign in without typing a password.
            </p>
          ) : (
            <ul className="divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
              {passkeys.map((pk) => (
                <li key={pk.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">{pk.label}</span>
                      <Badge tone={pk.backedUp ? 'info' : 'neutral'}>
                        {pk.backedUp ? 'Synced passkey' : 'Device-bound'}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-gray-500">
                      Added {new Date(pk.createdAt).toLocaleDateString()}
                      {pk.lastUsedAt ? ` · Last used ${new Date(pk.lastUsedAt).toLocaleDateString()}` : ' · Not used yet'}
                    </p>
                  </div>
                  <ConfirmAction
                    prompt={`Remove "${pk.label}"? It will no longer be able to sign in to your Virvi account.`}
                    confirmLabel="Remove"
                    danger
                    disabled={busy}
                    onConfirm={() => void removePasskey(pk.id)}
                  >
                    Remove
                  </ConfirmAction>
                </li>
              ))}
            </ul>
          )}

          {supported ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Passkey label (optional)"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Label (optional, e.g. MacBook Touch ID)"
                maxLength={80}
                className="flex-1 min-w-[200px] rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500 outline-none focus:border-blue-400"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void addPasskey()}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {busy ? 'Working…' : '+ Add Passkey'}
              </button>
            </div>
          ) : (
            <p className="text-xs text-amber-300">
              This browser does not support WebAuthn passkeys. Try Chrome, Safari, Firefox, or Edge on a modern device.
            </p>
          )}

          {hasPassword && canRemovePassword && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-800 pt-3">
              <p className="text-xs text-gray-400">
                You already have a passkey (or linked sign-in) set up. You can remove your legacy password for stronger security.
              </p>
              <ConfirmAction
                prompt="Remove your password? You will sign in using your passkey (or linked wallet/OAuth) instead."
                confirmLabel="Remove password"
                danger
                disabled={busy}
                onConfirm={() => void removePassword()}
              >
                Remove password
              </ConfirmAction>
            </div>
          )}
        </>
      )}
    </div>
  )
}
