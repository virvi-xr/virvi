'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { GuardianDesignation } from '@virvixr/proof-verify'
import {
  fetchActiveGuardianSet,
  fetchGuardianDuties,
  fetchPublicProfile,
  saveGuardianSetSigned,
  type ActiveGuardianSetDto,
  type GuardianDutyDto,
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

export default function GuardianRecoveryPanel({
  token,
  identity,
  busy,
  setBusy,
  onError,
  onNotice,
}: Props) {
  const [guardianSet, setGuardianSet] = useState<ActiveGuardianSetDto | null>(null)
  const [duties, setDuties] = useState<GuardianDutyDto[]>([])
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)

  const [draftGuardians, setDraftGuardians] = useState<GuardianDesignation[]>([])
  const [handleInput, setHandleInput] = useState('')
  const [lookingUp, setLookingUp] = useState(false)
  const [threshold, setThreshold] = useState('2')
  const [minHoldHours, setMinHoldHours] = useState('48')
  const [pqPassphrase, setPqPassphrase] = useState('')

  const activePqCred = (identity.credentials ?? []).find(
    (c) => c.status === 'active' && c.kind === 'pq_mldsa',
  )
  const needsPqPassphrase = activePqCred && activePqCred.vaultKdf !== 'webauthn-prf-hkdf-sha384'

  const load = useCallback(async () => {
    try {
      const [setRes, dutiesRes] = await Promise.all([
        fetchActiveGuardianSet(token, identity.id),
        fetchGuardianDuties(token),
      ])
      setGuardianSet(setRes.guardianSet)
      setDuties(dutiesRes.duties ?? [])
      if (setRes.guardianSet) {
        setDraftGuardians(setRes.guardianSet.commitmentArtifact.guardians ?? [])
        setThreshold(String(setRes.guardianSet.threshold))
        setMinHoldHours(String(setRes.guardianSet.minHoldHours))
      }
    } catch {
      // Non-blocking
    } finally {
      setLoading(false)
    }
  }, [token, identity.id])

  useEffect(() => {
    void load()
  }, [load])

  async function handleAddGuardian() {
    const clean = handleInput.trim().toLowerCase().replace(/^@/, '')
    if (!clean) return
    if (clean === identity.handle.toLowerCase()) {
      onError('You cannot designate your own identity as its own guardian.')
      return
    }
    if (draftGuardians.length >= 7) {
      onError('You can designate up to 7 trusted guardians.')
      return
    }
    setLookingUp(true)
    onError(null)
    try {
      const prof = await fetchPublicProfile(clean)
      if (!prof) {
        onError(`Could not find an active Virvi Proof identity for @${clean}.`)
        return
      }
      if (draftGuardians.some((g) => g.guardianIdentity === prof.identity.urn)) {
        onError(`@${prof.identity.handle} is already in your guardian list.`)
        return
      }
      setDraftGuardians((prev) => [
        ...prev,
        {
          guardianIdentity: prof.identity.urn,
          guardianGenesisFingerprint: prof.identity.genesisFingerprint,
          label: `@${prof.identity.handle}`,
        },
      ])
      setHandleInput('')
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to look up guardian handle')
    } finally {
      setLookingUp(false)
    }
  }

  async function handleSaveSet(e: FormEvent) {
    e.preventDefault()
    const m = Number(threshold)
    const hold = Number(minHoldHours)
    if (draftGuardians.length < 2) {
      onError('Add at least 2 trusted Virvi Proof guardians (recommended: 3 guardians with a 2-of-3 quorum).')
      return
    }
    if (m < 2 || m > draftGuardians.length) {
      onError(`Quorum threshold must be between 2 and ${draftGuardians.length}.`)
      return
    }
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await saveGuardianSetSigned({
        token,
        identity,
        guardians: draftGuardians,
        threshold: m,
        minHoldHours: Math.max(48, Math.min(168, hold)),
        previousPolicyVersion: guardianSet?.policyVersion ?? 0,
        pqCredentialId: activePqCred?.id,
        pqPassphrase: pqPassphrase || undefined,
      })
      setPqPassphrase('')
      setEditing(false)
      onNotice(
        `Saved ${m}-of-${draftGuardians.length} Trusted Guardian recovery set (minimum ${Math.max(48, hold)}h hold window).`,
      )
      await load()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save guardian set')
    } finally {
      setBusy(false)
    }
  }

  const myDutiesForThisIdentity = duties.filter((d) => d.myGuardianIdentityId === identity.id)

  return (
    <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-white">Trusted Guardians (M-of-N Social Recovery)</h3>
            {guardianSet && (
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                {guardianSet.threshold} of {guardianSet.commitmentArtifact.guardians.length} active · v
                {guardianSet.policyVersion}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-gray-400">
            Last-resort backup if you ever lose both all devices and your 24-word phrase: name 2–7 trusted Virvi Proof
            friends or family who can co-sign a time-delayed recovery (48h+ hold, instant owner veto).
          </p>
        </div>
        <button
          type="button"
          disabled={busy || !activePqCred}
          onClick={() => setEditing((v) => !v)}
          className="rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-1.5 text-xs font-semibold text-gray-200 hover:border-gray-500 disabled:opacity-40"
        >
          {editing ? 'Close' : guardianSet ? 'Edit Guardians' : 'Set Up Guardians'}
        </button>
      </div>

      {!activePqCred && (
        <p className="text-xs text-amber-200/90">
          Enroll a Post-Quantum (ML-DSA) key on this identity above to cryptographically sign your Guardian Set
          commitment.
        </p>
      )}

      {/* Active Guardian Set Summary */}
      {!loading && guardianSet && !editing && (
        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-300">
            <span>
              Requires <strong>{guardianSet.threshold}</strong> of{' '}
              <strong>{guardianSet.commitmentArtifact.guardians.length}</strong> guardians +{' '}
              <strong>{guardianSet.minHoldHours}h</strong> security hold
            </span>
            <span className="font-mono text-[11px] text-gray-500">
              {guardianSet.guardianSetHash.slice(0, 12)}…
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {guardianSet.commitmentArtifact.guardians.map((g) => (
              <span
                key={g.guardianIdentity}
                className="rounded-full border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-gray-200"
              >
                {g.label ?? g.guardianIdentity.slice(-8)}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Configure / Edit Guardian Set Form */}
      {editing && activePqCred && (
        <form onSubmit={handleSaveSet} className="rounded-xl border border-gray-800 bg-gray-950/75 p-4 space-y-3">
          <div>
            <label htmlFor={`guardian-handle-${identity.id}`} className="block text-xs text-gray-300">
              Add a trusted friend&apos;s Virvi Proof @handle
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id={`guardian-handle-${identity.id}`}
                type="text"
                value={handleInput}
                onChange={(e) => setHandleInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleAddGuardian()
                  }
                }}
                placeholder="@friend-handle"
                className="flex-1 rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-xs text-white placeholder:text-gray-500"
              />
              <button
                type="button"
                disabled={lookingUp || !handleInput.trim()}
                onClick={() => void handleAddGuardian()}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
              >
                {lookingUp ? 'Looking up…' : 'Add'}
              </button>
            </div>
          </div>

          {draftGuardians.length > 0 && (
            <ul className="space-y-1.5">
              {draftGuardians.map((g) => (
                <li
                  key={g.guardianIdentity}
                  className="flex items-center justify-between rounded-lg border border-gray-800 bg-gray-900/70 px-3 py-1.5 text-xs text-gray-200"
                >
                  <span>
                    <strong>{g.label ?? g.guardianIdentity.slice(-8)}</strong>{' '}
                    <span className="font-mono text-[10px] text-gray-500">
                      ({g.guardianGenesisFingerprint.slice(0, 10)}…)
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftGuardians((prev) => prev.filter((item) => item.guardianIdentity !== g.guardianIdentity))
                    }
                    className="text-[11px] text-red-300 hover:text-red-200"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`guardian-threshold-${identity.id}`} className="block text-xs text-gray-300">
                Quorum required (M of {Math.max(2, draftGuardians.length)})
              </label>
              <input
                id={`guardian-threshold-${identity.id}`}
                type="number"
                min={2}
                max={Math.max(2, draftGuardians.length)}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white"
              />
            </div>
            <div>
              <label htmlFor={`guardian-hold-${identity.id}`} className="block text-xs text-gray-300">
                Minimum security hold (hours, 48–168)
              </label>
              <input
                id={`guardian-hold-${identity.id}`}
                type="number"
                min={48}
                max={168}
                value={minHoldHours}
                onChange={(e) => setMinHoldHours(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white"
              />
            </div>
          </div>

          {needsPqPassphrase && (
            <div>
              <label htmlFor={`guardian-pq-pass-${identity.id}`} className="block text-xs text-gray-300">
                Post-Quantum vault passphrase (to sign commitment with {activePqCred.label})
              </label>
              <input
                id={`guardian-pq-pass-${identity.id}`}
                type="password"
                required
                value={pqPassphrase}
                onChange={(e) => setPqPassphrase(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-lg border border-gray-700 bg-gray-900 px-3.5 py-1.5 text-xs text-gray-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || draftGuardians.length < 2}
              className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              Sign &amp; Save Guardian Set
            </button>
          </div>
        </form>
      )}

      {/* People Who Trust Me as a Guardian */}
      {myDutiesForThisIdentity.length > 0 && (
        <div className="border-t border-gray-800 pt-3 space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            People Who Trust @{identity.handle} as a Guardian ({myDutiesForThisIdentity.length})
          </h4>
          <ul className="space-y-1.5">
            {myDutiesForThisIdentity.map((duty) => (
              <li
                key={duty.guardianSetId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950/60 px-3 py-2 text-xs text-gray-200"
              >
                <span>
                  <a
                    href={`/proof/${encodeURIComponent(duty.subjectHandle)}/`}
                    className="font-semibold text-blue-300 underline underline-offset-2 hover:text-blue-200"
                  >
                    @{duty.subjectHandle}
                  </a>{' '}
                  <span className="text-gray-400">
                    ({duty.threshold}-guardian quorum · {duty.minHoldHours}h hold)
                  </span>
                </span>
                <span className="text-[11px] text-gray-400">
                  Always confirm by live voice/video before approving any recovery
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
