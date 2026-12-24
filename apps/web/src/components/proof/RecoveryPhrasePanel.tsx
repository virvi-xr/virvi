'use client'

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import {
  registerMnemonicRecoveryPhraseWithStepUp,
  verifyRecoveryBackupLocally,
  type ManagedProofIdentity,
} from '@/lib/proof'
import {
  buildPaperRecoveryQrString,
  generateRecoveryMnemonic,
  normalizeRecoveryMnemonic,
  pickVerificationWordIndices,
  renderPaperRecoveryQrSvg,
} from '@/lib/proof-mnemonic'

interface Props {
  token: string
  identity: ManagedProofIdentity
  busy: boolean
  setBusy: (busy: boolean) => void
  onError: (msg: string | null) => void
  onNotice: (msg: string | null) => void
  onReload: () => Promise<void>
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export default function RecoveryPhrasePanel({
  token,
  identity,
  busy,
  setBusy,
  onError,
  onNotice,
  onReload,
}: Props) {
  const factors = identity.factorIndependence
  const activeRecoveryCount = (identity.recoveryMethods ?? []).filter((m) => m.status === 'active').length
  const independentCount = factors?.independentFactorCount ?? 1
  const hasOfflineBackup = activeRecoveryCount > 0

  const resilience =
    independentCount >= 3 || (independentCount >= 2 && hasOfflineBackup && factors?.hasPostQuantumKey)
      ? {
          tier: 'Hardened',
          badgeCls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
          boxCls: 'border-emerald-500/30 bg-emerald-950/20',
          desc: 'Multiple independent factors plus offline post-quantum recovery protect you against losing devices.',
        }
      : independentCount >= 2 || hasOfflineBackup
        ? {
            tier: 'Protected',
            badgeCls: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
            boxCls: 'border-blue-500/30 bg-blue-950/20',
            desc: 'You have backup protection. Adding a hardware key or Trusted Guardians hardens against losing all devices.',
          }
        : {
            tier: 'Needs Backup',
            badgeCls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
            boxCls: 'border-amber-500/35 bg-amber-950/20',
            desc: 'All your signing keys currently share one failure point. Generate a 24-word recovery phrase so losing a phone or laptop never locks you out.',
          }

  // Creation ceremony state
  const [creating, setCreating] = useState(false)
  const [label, setLabel] = useState('Paper Recovery Phrase (24 words)')
  const [mnemonic, setMnemonic] = useState<string | null>(null)
  const [quizIndices, setQuizIndices] = useState<[number, number]>([4, 17])
  const [quizAnswer1, setQuizAnswer1] = useState('')
  const [quizAnswer2, setQuizAnswer2] = useState('')
  const [includeQr, setIncludeQr] = useState(false)
  const [qrSvg, setQrSvg] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  // Backup test drill state
  const [drillOpen, setDrillOpen] = useState(false)
  const [drillInput, setDrillInput] = useState('')
  const [drillResult, setDrillResult] = useState<{ ok: boolean; message: string } | null>(null)

  useEffect(() => {
    if (!mnemonic || !includeQr) {
      setQrSvg(null)
      return
    }
    let cancelled = false
    const qrPayload = buildPaperRecoveryQrString({ handle: identity.handle, mnemonic })
    void renderPaperRecoveryQrSvg(qrPayload)
      .then((svg) => {
        if (!cancelled) setQrSvg(svg)
      })
      .catch(() => {
        if (!cancelled) setQrSvg(null)
      })
    return () => {
      cancelled = true
    }
  }, [mnemonic, includeQr, identity.handle])

  function startNewPhrase() {
    onError(null)
    onNotice(null)
    setMnemonic(generateRecoveryMnemonic())
    setQuizIndices(pickVerificationWordIndices())
    setQuizAnswer1('')
    setQuizAnswer2('')
    setIncludeQr(false)
    setCopied(false)
    setCreating(true)
  }

  function cancelCreation() {
    setCreating(false)
    setMnemonic(null)
    setQuizAnswer1('')
    setQuizAnswer2('')
    setQrSvg(null)
  }

  const words = mnemonic ? mnemonic.split(' ') : []
  const quiz1Ok = Boolean(mnemonic) && normalizeRecoveryMnemonic(quizAnswer1) === words[quizIndices[0] - 1]
  const quiz2Ok = Boolean(mnemonic) && normalizeRecoveryMnemonic(quizAnswer2) === words[quizIndices[1] - 1]
  const quizPassed = quiz1Ok && quiz2Ok

  function handlePrintPaperCard() {
    if (!mnemonic || typeof window === 'undefined') return
    const wordList = mnemonic.split(' ')
    const gridHtml = wordList
      .map(
        (w, i) =>
          `<div class="cell"><span class="num">${i + 1}.</span> <span class="word">${escapeHtml(w)}</span></div>`,
      )
      .join('')
    const win = window.open('', '_blank', 'width=820,height=920')
    if (!win) {
      onError('Pop-up blocked — allow pop-ups briefly to print your paper recovery card.')
      return
    }
    win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>Virvi Proof Recovery Card — @${escapeHtml(identity.handle)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; padding: 32px; max-width: 720px; margin: 0 auto; }
    .card { border: 2px solid #111827; border-radius: 14px; padding: 28px; }
    h1 { margin: 0 0 6px; font-size: 22px; }
    .meta { font-size: 12px; color: #4b5563; font-family: ui-monospace, monospace; margin-bottom: 16px; line-height: 1.5; }
    .warn { background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 10px 14px; font-size: 12px; margin-bottom: 18px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 20px; }
    .cell { border: 1px solid #d1d5db; border-radius: 6px; padding: 8px 10px; font-family: ui-monospace, monospace; font-size: 14px; }
    .num { color: #6b7280; font-size: 11px; }
    .word { font-weight: 700; }
    .qr { display: flex; align-items: center; gap: 16px; border-top: 1px dashed #d1d5db; padding-top: 16px; }
    .footer { margin-top: 16px; font-size: 11px; color: #6b7280; }
    @media print { body { padding: 0; } }
  </style>
</head>
<body>
  <div class="card">
    <h1>Virvi Proof · Offline Recovery Phrase</h1>
    <div class="meta">
      Handle: <strong>@${escapeHtml(identity.handle)}</strong><br/>
      Identity URN: ${escapeHtml(identity.urn)}<br/>
      Genesis Fingerprint: ${escapeHtml(identity.shortGenesisFingerprint)}<br/>
      Algorithms: Ed25519 + NIST FIPS 204 ML-DSA-87 · Created ${escapeHtml(new Date().toISOString().slice(0, 10))}
    </div>
    <div class="warn">
      <strong>KEEP THIS SHEET PRIVATE AND OFFLINE.</strong> Anyone holding these 24 words can initiate a time-delayed recovery of your Virvi Proof identity at <strong>virvi.io/proof/recover</strong>. Virvi never stores these words.
    </div>
    <div class="grid">${gridHtml}</div>
    ${includeQr && qrSvg ? `<div class="qr">${qrSvg}<div style="font-size:12px;color:#374151"><strong>Optional Recovery QR</strong><br/>Contains the same 256-bit entropy as the 24 words above. Do not photograph or share online.</div></div>` : ''}
    <div class="footer">Recover if all devices are lost: https://virvi.io/proof/recover/</div>
  </div>
  <script>window.onload = function(){ window.print(); }</script>
</body>
</html>`)
    win.document.close()
  }

  async function handleRegisterPhrase(e: FormEvent) {
    e.preventDefault()
    if (!mnemonic || !quizPassed) return
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await registerMnemonicRecoveryPhraseWithStepUp(
        token,
        identity,
        mnemonic,
        label.trim() || 'Paper Recovery Phrase (24 words)',
      )
      cancelCreation()
      onNotice(
        '24-word hybrid Post-Quantum recovery phrase registered! Your words were never sent to Virvi and have been cleared from memory.',
      )
      await onReload()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to register recovery phrase')
    } finally {
      setBusy(false)
    }
  }

  async function handleRunDrill(e: FormEvent) {
    e.preventDefault()
    const res = await verifyRecoveryBackupLocally(drillInput, identity.recoveryMethods ?? [])
    setDrillResult({ ok: res.ok, message: res.message })
  }

  function handleDrillFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then(setDrillInput).catch(() => setDrillResult({ ok: false, message: 'Failed to read file.' }))
  }

  return (
    <div className="space-y-4">
      {/* Identity Resilience Score */}
      <div className={`rounded-xl border p-4 space-y-2 ${resilience.boxCls}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-gray-300">
              Device Loss Resilience
            </span>
            <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${resilience.badgeCls}`}>
              {resilience.tier}
            </span>
          </div>
          <span className="text-xs text-gray-400">
            {independentCount} independent {independentCount === 1 ? 'factor' : 'factors'} · {activeRecoveryCount}{' '}
            offline {activeRecoveryCount === 1 ? 'backup' : 'backups'}
          </span>
        </div>
        <p className="text-xs leading-relaxed text-gray-300">{resilience.desc}</p>
        {factors?.collapsedSyncedWarning && (
          <p className="text-[11px] text-amber-200/90">{factors.collapsedSyncedWarning}</p>
        )}
      </div>

      {/* 24-Word Seed Phrase Recovery Card */}
      <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-white">24-Word Identity Recovery Phrase (Paper / Seed Backup)</h4>
            <p className="mt-1 text-xs text-gray-400">
              Like a crypto seed phrase, but for your Virvi Proof identity. One 24-word phrase deterministically
              derives both an Ed25519 and post-quantum ML-DSA-87 recovery key locally in your browser — and works
              even if you lose every device via{' '}
              <a href="/proof/recover/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">
                /proof/recover
              </a>
              .
            </p>
          </div>
          {!creating && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={startNewPhrase}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                Create 24-Word Phrase
              </button>
              {hasOfflineBackup && (
                <button
                  type="button"
                  onClick={() => {
                    setDrillOpen((v) => !v)
                    setDrillResult(null)
                  }}
                  className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500"
                >
                  {drillOpen ? 'Hide Backup Drill' : 'Test My Backup'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Creation Ceremony */}
        {creating && mnemonic && (
          <form onSubmit={handleRegisterPhrase} className="space-y-4 border-t border-gray-800 pt-4">
            <div>
              <label htmlFor={`phrase-label-${identity.id}`} className="block text-xs text-gray-400">
                Backup label
              </label>
              <input
                id={`phrase-label-${identity.id}`}
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={80}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-3 text-xs text-amber-100">
              Write these 24 words down in order or print the paper card below. Virvi <strong>never</strong> sees or
              stores these words — once you close this screen, they cannot be shown again.
            </div>

            <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {words.map((word, idx) => (
                <li
                  key={idx}
                  className="rounded-md border border-gray-800 bg-gray-900/90 px-2.5 py-1.5 font-mono text-xs text-white"
                >
                  <span className="mr-1.5 text-[10px] text-gray-500">{idx + 1}.</span>
                  {word}
                </li>
              ))}
            </ol>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(mnemonic).then(() => setCopied(true))
                }}
                className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500"
              >
                {copied ? 'Copied 24 words ✓' : 'Copy 24 words'}
              </button>
              <button
                type="button"
                onClick={handlePrintPaperCard}
                className="rounded-lg border border-blue-500/40 bg-blue-950/30 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-950/50"
              >
                Print Paper Recovery Card
              </button>
              <label className="inline-flex items-center gap-2 text-xs text-gray-400">
                <input
                  type="checkbox"
                  checked={includeQr}
                  onChange={(e) => setIncludeQr(e.target.checked)}
                  className="rounded border-gray-700 bg-gray-900"
                />
                Include scannable QR code on printed card (keep extra private)
              </label>
            </div>

            {/* 2-word confirmation quiz */}
            <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-3.5 space-y-2.5">
              <p className="text-xs font-semibold text-white">
                Confirm you saved your phrase (enter 2 words below to unlock registration):
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={`quiz-1-${identity.id}`} className="block text-[11px] text-gray-400">
                    Word #{quizIndices[0]}
                  </label>
                  <input
                    id={`quiz-1-${identity.id}`}
                    type="text"
                    autoComplete="off"
                    value={quizAnswer1}
                    onChange={(e) => setQuizAnswer1(e.target.value)}
                    placeholder={`Enter word #${quizIndices[0]}`}
                    className={`mt-1 w-full rounded-lg border bg-gray-950 px-3 py-1.5 font-mono text-xs text-white focus:outline-none ${
                      quizAnswer1 ? (quiz1Ok ? 'border-emerald-500' : 'border-amber-500/70') : 'border-gray-700'
                    }`}
                  />
                </div>
                <div>
                  <label htmlFor={`quiz-2-${identity.id}`} className="block text-[11px] text-gray-400">
                    Word #{quizIndices[1]}
                  </label>
                  <input
                    id={`quiz-2-${identity.id}`}
                    type="text"
                    autoComplete="off"
                    value={quizAnswer2}
                    onChange={(e) => setQuizAnswer2(e.target.value)}
                    placeholder={`Enter word #${quizIndices[1]}`}
                    className={`mt-1 w-full rounded-lg border bg-gray-950 px-3 py-1.5 font-mono text-xs text-white focus:outline-none ${
                      quizAnswer2 ? (quiz2Ok ? 'border-emerald-500' : 'border-amber-500/70') : 'border-gray-700'
                    }`}
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={cancelCreation}
                className="rounded-lg border border-gray-700 bg-gray-900 px-3.5 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-500"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !quizPassed}
                className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                Register Recovery Phrase (Passkey Step-Up)
              </button>
            </div>
          </form>
        )}

        {/* Safe Backup Test Drill */}
        {drillOpen && (
          <form onSubmit={handleRunDrill} className="space-y-3 border-t border-gray-800 pt-3">
            <p className="text-xs text-gray-300">
              <strong>Safe Backup Test Drill:</strong> Paste your 24-word recovery phrase or upload your JSON kit to
              confirm it matches an active backup on this identity. Checked 100% locally in your browser — nothing is
              sent to Virvi and no recovery hold is triggered.
            </p>
            <textarea
              aria-label="Recovery phrase or JSON kit for local backup test"
              rows={3}
              value={drillInput}
              onChange={(e) => {
                setDrillInput(e.target.value)
                setDrillResult(null)
              }}
              placeholder="Paste your 24 words (separated by spaces) or upload your JSON recovery kit below..."
              className="w-full rounded-lg border border-gray-700 bg-gray-900 p-2.5 font-mono text-xs text-white placeholder:text-gray-500 focus:border-emerald-500 focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs text-gray-400">
                Or load JSON file:{' '}
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleDrillFile}
                  className="ml-1 text-xs text-gray-300"
                />
              </label>
              <button
                type="submit"
                disabled={!drillInput.trim()}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
              >
                Verify Backup Locally
              </button>
            </div>
            {drillResult && (
              <p
                className={`rounded-lg border px-3 py-2 text-xs ${
                  drillResult.ok
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                    : 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                }`}
              >
                {drillResult.message}
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  )
}
