'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { API_URL } from '@/lib/config'
import {
  auditCheckpointWithWitness,
  clearPinnedCheckpoint,
  loadPinnedCheckpoint,
  savePinnedCheckpoint,
  verifyInclusionPayloadLocally,
  type TransparencyCheckpoint,
  type WitnessAuditResult,
} from '@/lib/proof-transparency'
import type { MerkleConsistencyProof, MerkleInclusionProof, TransparencyLeafEntry } from '@virvixr/proof-verify'

export function ProofTransparencyLog() {
  const [audit, setAudit] = useState<WitnessAuditResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [eventId, setEventId] = useState('')
  const [checkingEvent, setCheckingEvent] = useState(false)
  const [eventResult, setEventResult] = useState<{ ok: boolean; reason: string; rootHash?: string } | null>(null)

  const checkLog = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`${API_URL}/api/v1/proof/transparency/checkpoint`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const current = (await res.json()) as TransparencyCheckpoint
      const previous = loadPinnedCheckpoint()
      const result = await auditCheckpointWithWitness({
        current,
        previous,
        fetchConsistency: async (first, second) => {
          const cRes = await fetch(
            `${API_URL}/api/v1/proof/transparency/consistency?first=${first}&second=${second}`,
            { cache: 'no-store' },
          )
          if (!cRes.ok) throw new Error(`HTTP ${cRes.status}`)
          const data = (await cRes.json()) as { proof: MerkleConsistencyProof }
          return data.proof
        },
      })
      if (result.shouldAdvancePin) {
        savePinnedCheckpoint(current)
      }
      setAudit(result)
    } catch {
      setError('Could not fetch the live Merkle transparency checkpoint just now.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void checkLog()
  }, [checkLog])

  const handleCheckEvent = async (e: FormEvent) => {
    e.preventDefault()
    const clean = eventId.trim()
    if (!clean) return
    setCheckingEvent(true)
    setEventResult(null)
    try {
      const res = await fetch(
        `${API_URL}/api/v1/proof/transparency/inclusion/${encodeURIComponent(clean)}`,
        { cache: 'no-store' },
      )
      if (!res.ok) {
        setEventResult({ ok: false, reason: 'Event ID not found in the transparency log.' })
        return
      }
      const data = (await res.json()) as { entry: TransparencyLeafEntry; proof: MerkleInclusionProof }
      const verified = await verifyInclusionPayloadLocally(data)
      setEventResult({ ...verified, rootHash: data.proof.rootHash })
    } catch {
      setEventResult({ ok: false, reason: 'Failed to verify inclusion proof.' })
    } finally {
      setCheckingEvent(false)
    }
  }

  const isAlert =
    audit?.status === 'rollback_alert' ||
    audit?.status === 'equivocation_alert' ||
    audit?.status === 'consistency_failed'

  return (
    <div className="mt-3 space-y-4 rounded-xl border border-gray-800 bg-gray-900/70 p-4 text-sm">
      {loading && !audit && <p className="text-gray-400" role="status">Verifying SHA-384 Merkle checkpoint…</p>}
      {error && <p className="text-amber-300" role="alert">{error}</p>}

      {audit && (
        <>
          <div
            role={isAlert ? 'alert' : 'status'}
            className={`rounded-lg border px-3 py-2 text-xs ${
              isAlert
                ? 'border-red-600 bg-red-950/70 text-red-100'
                : 'border-emerald-700/80 bg-emerald-950/40 text-emerald-200'
            }`}
          >
            {audit.message}
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
            <dt className="text-gray-400">Algorithm</dt>
            <dd className="font-mono text-gray-200">{audit.checkpoint.algorithm}</dd>
            <dt className="text-gray-400">Tree size</dt>
            <dd className="font-mono text-white">{audit.checkpoint.treeSize.toLocaleString()} event(s)</dd>
            <dt className="text-gray-400">SHA-384 root</dt>
            <dd className="min-w-0 break-all font-mono text-[11px] text-blue-200">{audit.checkpoint.rootHash}</dd>
            {audit.checkpoint.latestOccurredAt && (
              <>
                <dt className="text-gray-400">Latest event</dt>
                <dd className="text-gray-300">{new Date(audit.checkpoint.latestOccurredAt).toLocaleString()}</dd>
              </>
            )}
          </dl>

          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              disabled={loading}
              onClick={() => void checkLog()}
              className="rounded-md bg-gray-800 px-3 py-1.5 text-gray-200 hover:bg-gray-700 disabled:opacity-50"
            >
              {loading ? 'Checking…' : 'Re-verify consistency'}
            </button>
            <button
              type="button"
              onClick={() => {
                clearPinnedCheckpoint()
                void checkLog()
              }}
              className="rounded-md border border-gray-700 px-3 py-1.5 text-gray-400 hover:text-white"
            >
              Reset browser pin
            </button>
          </div>
        </>
      )}

      <form onSubmit={handleCheckEvent} className="border-t border-gray-800 pt-3 space-y-2">
        <label htmlFor="tl-event-id" className="block text-xs font-medium text-gray-300">
          Verify an identity security event’s RFC 6962 inclusion proof locally
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="tl-event-id"
            type="text"
            value={eventId}
            onChange={(e) => setEventId(e.target.value)}
            placeholder="Paste Virvi Proof event UUID…"
            className="min-w-56 flex-1 rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            disabled={checkingEvent || !eventId.trim()}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {checkingEvent ? 'Verifying…' : 'Check inclusion'}
          </button>
        </div>
        {eventResult && (
          <p
            role={eventResult.ok ? 'status' : 'alert'}
            className={`text-xs ${eventResult.ok ? 'text-emerald-300' : 'text-red-300'}`}
          >
            {eventResult.reason}
          </p>
        )}
      </form>
    </div>
  )
}
