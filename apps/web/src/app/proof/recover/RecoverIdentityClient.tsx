'use client'

import { useState, type ChangeEvent, type FormEvent } from 'react'
import {
  checkPublicRecoveryStatus,
  completePublicLockoutRecovery,
  initiatePublicLockoutRecovery,
  type OfflineRecoveryKitFile,
  type PublicRecoveryStatusResponse,
} from '@/lib/proof'
import { isValidRecoveryMnemonic } from '@/lib/proof-mnemonic'
import { AUTH_KEY } from '@/lib/auth-storage'
import FloatingToast from '@/components/FloatingToast'

export function RecoverIdentityClient() {
  const [handle, setHandle] = useState('')
  const [secretMode, setSecretMode] = useState<'phrase' | 'json'>('json')
  const [phraseText, setPhraseText] = useState('')
  const [kitText, setKitText] = useState('')
  const [reason, setReason] = useState('Lost access to all existing passkey devices')
  const [newDeviceLabel, setNewDeviceLabel] = useState('New Passkey Device')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [status, setStatus] = useState<PublicRecoveryStatusResponse | null>(null)
  const [recovered, setRecovered] = useState(false)

  function parseSecretInput(): { mnemonic?: string; kit?: OfflineRecoveryKitFile } {
    if (secretMode === 'phrase') {
      if (!isValidRecoveryMnemonic(phraseText)) {
        throw new Error('Please enter a valid 24-word BIP-39 recovery phrase.')
      }
      return { mnemonic: phraseText }
    }
    try {
      const parsed = JSON.parse(kitText) as OfflineRecoveryKitFile
      if (!parsed.privateKeyJwk || !parsed.publicKeyJwk || !parsed.algorithm) {
        throw new Error('Invalid JSON recovery kit file.')
      }
      return { kit: parsed }
    } catch {
      throw new Error('Could not parse JSON recovery kit. Upload or paste the full JSON file.')
    }
  }

  function handleKitUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then(setKitText).catch(() => setError('Could not read the uploaded JSON file.'))
  }

  async function handleCheckStatus(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const secret = parseSecretInput()
      const res = await checkPublicRecoveryStatus(handle.trim().replace(/^@/, ''), secret)
      setStatus(res)
      setNotice(
        res.recoveryRequest
          ? `Matched backup "${res.label}" for @${res.handle}. Current status: ${res.recoveryRequest.status}.`
          : `Matched backup "${res.label}" for @${res.handle}. Ready to start the time-delayed security hold.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify recovery backup')
    } finally {
      setBusy(false)
    }
  }

  async function handleInitiate() {
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const secret = parseSecretInput()
      const cleanHandle = handle.trim().replace(/^@/, '')
      const res = await initiatePublicLockoutRecovery(cleanHandle, secret, reason)
      const nextStatus = await checkPublicRecoveryStatus(cleanHandle, secret)
      setStatus(nextStatus)
      setNotice(
        `Recovery hold started (${res.recoveryRequest.holdHours}h). You can enroll a new passkey here after ${new Date(
          res.recoveryRequest.executableAt,
        ).toLocaleString()}. Alerts were sent to your account so you can veto unauthorized attempts.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initiate recovery')
    } finally {
      setBusy(false)
    }
  }

  async function handleComplete() {
    if (!status?.recoveryRequest) return
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const secret = parseSecretInput()
      const res = await completePublicLockoutRecovery(status, secret, newDeviceLabel)
      if (res.session && typeof window !== 'undefined') {
        localStorage.setItem(
          AUTH_KEY,
          JSON.stringify({
            token: res.session.accessToken,
            refreshToken: res.session.refreshToken,
            user: res.session.user,
          }),
        )
      }
      setPhraseText('')
      setKitText('')
      setRecovered(true)
      setNotice(
        `New device "${res.credential.label}" enrolled and identity continuity preserved! Redirecting you to Virvi Proof…`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete recovery enrollment')
    } finally {
      setBusy(false)
    }
  }

  const req = status?.recoveryRequest ?? null
  const holdPassed = req && req.status === 'pending_hold' && Date.now() >= new Date(req.executableAt).getTime()

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-400">
          <a href="/proof/" className="hover:text-white">
            ← Virvi Proof
          </a>
          <a href="/signin" className="hover:text-white">
            Back to Sign In
          </a>
        </div>

        <header className="rounded-2xl border border-blue-500/35 bg-gradient-to-b from-blue-950/35 to-gray-900/80 p-6 sm:p-8 space-y-2">
          <span className="inline-block rounded-full border border-blue-500/40 bg-blue-500/15 px-3 py-0.5 text-xs font-semibold uppercase tracking-wide text-blue-300">
            Total-Lockout Identity Recovery
          </span>
          <h1 className="text-2xl font-bold text-white sm:text-3xl">Recover Your Virvi Proof Identity</h1>
          <p className="text-sm leading-relaxed text-gray-300">
            Lost all of your passkey devices? Sign a recovery request locally in your browser using your{' '}
            <strong>Offline Recovery Kit (.json)</strong> or <strong>24-word Virvi Proof recovery phrase</strong> — no existing
            session required. Your secret never leaves this browser.
          </p>
        </header>

        <FloatingToast
          error={error}
          notice={notice}
          onDismissError={() => setError(null)}
          onDismissNotice={() => setNotice(null)}
        />

        {recovered ? (
          <section className="rounded-2xl border border-emerald-500/40 bg-emerald-950/20 p-6 space-y-4">
            <h2 className="text-xl font-semibold text-white">Identity Recovered &amp; Continuity Intact</h2>
            <p className="text-sm text-gray-300">
              Your new passkey is active on your Virvi Proof identity and recorded in your hash-chained continuity log.
              Open Virvi Proof to retire any lost devices.
            </p>
            <a
              href="/proof/manage/"
              className="inline-block rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-gray-950 hover:bg-emerald-400"
            >
              Open Virvi Proof Workspace →
            </a>
          </section>
        ) : (
          <form onSubmit={handleCheckStatus} className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-4">
            <div>
              <label htmlFor="recover-handle" className="block text-xs font-medium text-gray-300">
                Your Virvi Proof @handle
              </label>
              <input
                id="recover-handle"
                type="text"
                required
                value={handle}
                onChange={(e) => {
                  setHandle(e.target.value)
                  setStatus(null)
                }}
                placeholder="your-handle"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSecretMode('json')}
                aria-pressed={secretMode === 'json'}
                className={`rounded-lg border px-3.5 py-1.5 text-xs font-semibold ${
                  secretMode === 'json'
                    ? 'border-blue-500 bg-blue-500/20 text-blue-200'
                    : 'border-gray-700 bg-gray-950 text-gray-400 hover:text-white'
                }`}
              >
                Offline Recovery Kit (.json)
              </button>
              <button
                type="button"
                onClick={() => setSecretMode('phrase')}
                aria-pressed={secretMode === 'phrase'}
                className={`rounded-lg border px-3.5 py-1.5 text-xs font-semibold ${
                  secretMode === 'phrase'
                    ? 'border-blue-500 bg-blue-500/20 text-blue-200'
                    : 'border-gray-700 bg-gray-950 text-gray-400 hover:text-white'
                }`}
              >
                24-Word Recovery Phrase
              </button>
            </div>

            {secretMode === 'phrase' ? (
              <div>
                <p
                  id="recover-phrase-warning"
                  role="alert"
                  className="mb-3 rounded-lg border border-amber-500/50 bg-amber-950/40 p-3 text-sm leading-relaxed text-amber-100"
                >
                  <strong>Only enter the 24 words generated by Virvi Proof.</strong>{' '}
                  Never enter a recovery phrase from MetaMask, Ledger, Trust Wallet, or any other crypto wallet.
                  Virvi will never ask for your wallet’s recovery phrase.
                </p>
                <label htmlFor="recover-phrase" className="block text-xs font-medium text-gray-300">
                  24-word recovery phrase (space-separated — stays strictly in your browser)
                </label>
                <textarea
                  id="recover-phrase"
                  aria-describedby="recover-phrase-warning"
                  rows={3}
                  required
                  value={phraseText}
                  onChange={(e) => setPhraseText(e.target.value)}
                  placeholder="word1 word2 word3 ... word24"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 p-3 font-mono text-xs text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
            ) : (
              <div className="space-y-2">
                <label htmlFor="recover-kit-file" className="block text-xs font-medium text-gray-300">
                  Upload or paste your Offline Recovery Kit JSON
                </label>
                <input
                  id="recover-kit-file"
                  type="file"
                  accept=".json,application/json"
                  onChange={handleKitUpload}
                  className="block text-xs text-gray-300"
                />
                <textarea
                  aria-label="Offline Recovery Kit JSON contents"
                  rows={4}
                  value={kitText}
                  onChange={(e) => setKitText(e.target.value)}
                  placeholder='{"format":"virvi-proof-offline-recovery-kit-v2", ...}'
                  className="w-full rounded-lg border border-gray-700 bg-gray-950 p-3 font-mono text-xs text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !handle.trim()}
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
              >
                {busy ? 'Checking…' : 'Verify Backup & Check Hold Status'}
              </button>
            </div>
          </form>
        )}

        {/* Active Matched Recovery State */}
        {status && !recovered && (
          <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-white">
                @{status.handle} · {status.label}
              </h2>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                {status.algorithm}
                {status.pqAlgorithm ? ` + ${status.pqAlgorithm}` : ''}
              </span>
            </div>

            {!req || req.status === 'expired' || req.status === 'completed' || req.status === 'cancelled' ? (
              <div className="space-y-3">
                <p className="text-xs leading-relaxed text-gray-300">
                  No active recovery hold is running yet. Starting recovery triggers a mandatory security hold (default
                  48 hours) and emails your account immediately so any existing passkey can veto theft.
                </p>
                <div>
                  <label htmlFor="recover-reason" className="block text-xs text-gray-400">
                    Reason recorded in your public continuity log
                  </label>
                  <input
                    id="recover-reason"
                    type="text"
                    maxLength={400}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleInitiate()}
                  className="rounded-lg bg-emerald-500 px-5 py-2 text-sm font-semibold text-gray-950 hover:bg-emerald-400 disabled:opacity-40"
                >
                  {busy ? 'Signing locally…' : 'Start Time-Delayed Recovery Hold'}
                </button>
              </div>
            ) : req.status === 'frozen_objected' ? (
              <div className="rounded-xl border border-red-700/70 bg-red-950/35 p-4 text-xs text-red-200 space-y-1">
                <p className="font-semibold">Recovery Frozen by Owner Objection</p>
                <p>
                  An active passkey on @{status.handle} objected to this recovery request
                  {req.objectionReason ? `: "${req.objectionReason}"` : ''}.
                </p>
              </div>
            ) : !holdPassed ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 text-xs text-amber-100 space-y-2">
                <p className="font-semibold">Security Hold Window Active ({req.holdHours}h)</p>
                <p>
                  To protect your identity against stolen backups, new device enrollment unlocks at{' '}
                  <strong>{new Date(req.executableAt).toLocaleString()}</strong>. Come back to this page with your
                  Offline Recovery Kit or Virvi Proof recovery phrase after that time to enroll your new passkey.
                </p>
              </div>
            ) : (
              <div className="space-y-3 rounded-xl border border-emerald-500/45 bg-emerald-950/20 p-4">
                <p className="text-xs font-semibold text-emerald-200">
                  Security hold complete! Ready to enroll your new device passkey.
                </p>
                <div>
                  <label htmlFor="recover-device-label" className="block text-xs text-gray-300">
                    Label for your new device
                  </label>
                  <input
                    id="recover-device-label"
                    type="text"
                    maxLength={80}
                    value={newDeviceLabel}
                    onChange={(e) => setNewDeviceLabel(e.target.value)}
                    placeholder="e.g. MacBook Air Touch ID"
                    className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleComplete()}
                  className="rounded-lg bg-emerald-500 px-5 py-2 text-sm font-semibold text-gray-950 hover:bg-emerald-400 disabled:opacity-40"
                >
                  {busy ? 'Enrolling new passkey…' : 'Enroll New Passkey & Restore Access'}
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  )
}
